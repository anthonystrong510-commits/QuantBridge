import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';
import firebaseConfig from '../firebase-applet-config.json';
import { db, createNotification, logAudit, syncSupabaseRead, syncSupabaseWrite } from './db';

function resolveFirebaseProjectId(): string {
  if (process.env.FIREBASE_PROJECT_ID) return process.env.FIREBASE_PROJECT_ID;
  const cfgId = (firebaseConfig as { projectId?: string })?.projectId;
  if (cfgId && cfgId !== 'remixed-project-id') {
    return cfgId;
  }
  return 'gen-lang-client-0630044990';
}

const SESSION_SECRET =
  process.env.SESSION_SECRET ||
  (process.env.VERCEL === '1'
    ? crypto
        .createHash('sha256')
        .update(
          [
            process.env.CREDENTIAL_ENCRYPTION_KEY,
            process.env.GEMINI_API_KEY,
            process.env.VERCEL_PROJECT_ID,
            resolveFirebaseProjectId(),
            'quantbridge-mt5',
          ]
            .filter(Boolean)
            .join('|')
        )
        .digest('hex')
    : crypto.randomBytes(32).toString('hex'));

export const CREDENTIAL_KEY = crypto
  .createHash('sha256')
  .update(process.env.CREDENTIAL_ENCRYPTION_KEY || SESSION_SECRET)
  .digest();

export const SESSION_COOKIE_NAME = 'qb_session';

interface CachedFirebaseCerts {
  certs: Record<string, string>;
  expiresAt: number;
}

let cachedCerts: CachedFirebaseCerts | null = null;

async function getFirebasePublicCerts(): Promise<Record<string, string>> {
  if (cachedCerts && Date.now() < cachedCerts.expiresAt) {
    return cachedCerts.certs;
  }
  const res = await fetch(
    'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com',
    { signal: AbortSignal.timeout(4000) }
  );
  if (!res.ok) {
    throw new Error(`Failed to fetch Firebase public keys (${res.status}).`);
  }
  const cacheControl = res.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeMs = maxAgeMatch ? Number(maxAgeMatch[1]) * 1000 : 3600_000;
  const certs = (await res.json()) as Record<string, string>;
  cachedCerts = { certs, expiresAt: Date.now() + Math.max(60_000, maxAgeMs) };
  return certs;
}

interface DecodedFirebaseJwt {
  sub: string;
  aud: string;
  iss: string;
  exp: number;
  iat: number;
  email?: string;
  email_verified?: boolean;
  name?: string;
  picture?: string;
  firebase?: { sign_in_provider?: string };
}

async function verifyFirebaseJwtPure(idToken: string, projectId: string): Promise<DecodedFirebaseJwt> {
  const parts = idToken.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed Firebase ID token.');
  }
  const [headerB64, payloadB64, sigB64] = parts;
  const header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8')) as {
    alg?: string;
    kid?: string;
  };
  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Unsupported Firebase token signature algorithm.');
  }

  const certs = await getFirebasePublicCerts();
  const certPem = certs[header.kid];
  if (!certPem) {
    cachedCerts = null;
    const freshCerts = await getFirebasePublicCerts();
    if (!freshCerts[header.kid]) {
      throw new Error('Unknown Firebase signing key ID.');
    }
    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${headerB64}.${payloadB64}`);
    if (!verifier.verify(freshCerts[header.kid], Buffer.from(sigB64, 'base64url'))) {
      throw new Error('Invalid Firebase ID token signature.');
    }
  } else {
    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${headerB64}.${payloadB64}`);
    if (!verifier.verify(certPem, Buffer.from(sigB64, 'base64url'))) {
      throw new Error('Invalid Firebase ID token signature.');
    }
  }

  const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as DecodedFirebaseJwt;
  const nowSec = Math.floor(Date.now() / 1000);
  if (payload.aud !== projectId) {
    throw new Error('Firebase token audience mismatch.');
  }
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) {
    throw new Error('Firebase token issuer mismatch.');
  }
  if (!payload.sub || typeof payload.sub !== 'string') {
    throw new Error('Firebase token missing subject.');
  }
  if (!payload.exp || payload.exp <= nowSec) {
    throw new Error('Firebase ID token has expired.');
  }
  return payload;
}

export async function verifyFirebaseIdTokenAndResolveUser(
  idToken: string,
  requireVerifiedEmail = false
): Promise<AuthUser> {
  const projectId = resolveFirebaseProjectId();
  if (!projectId) {
    throw new Error('Firebase project configuration not found on server.');
  }
  const decoded = await verifyFirebaseJwtPure(idToken, projectId);
  if (!decoded.email) {
    throw new Error('Firebase account must provide an email address.');
  }
  if (requireVerifiedEmail && decoded.email_verified !== true) {
    throw new Error('Verified email required.');
  }

  await syncSupabaseRead();
  const cleanEmail = decoded.email.toLowerCase();
  let existing = db.prepare(`SELECT id, role, is_suspended FROM users WHERE email = ?`).get(cleanEmail) as
    | { id: string; role: string; is_suspended: number }
    | undefined;

  if (!existing) {
    const id = `usr_${crypto.randomUUID()}`;
    const adminCount = (db.prepare(`SELECT COUNT(*) as c FROM users WHERE role = 'admin'`).get() as { c: number }).c;
    const role = adminCount === 0 || cleanEmail === 'muokltd@gmail.com' ? 'admin' : 'trader';
    const subStatus = role === 'admin' ? 'active' : 'pending_payment';
    const displayName = (decoded.name as string | undefined) || cleanEmail.split('@')[0];
    const provider = decoded.firebase?.sign_in_provider === 'google.com' ? 'google' : 'firebase';

    db.prepare(
      `INSERT INTO users (id, email, name, role, auth_provider, avatar_url, subscription_status, auto_renew, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`
    ).run(id, cleanEmail, displayName, role, provider, decoded.picture || null, subStatus, new Date().toISOString());

    createNotification(
      id,
      'security',
      'Firebase Account Connected',
      `Authenticated via Firebase (${cleanEmail}).`
    );
    logAudit(id, 'FIREBASE_AUTH_REGISTER', 'user', id, `Authenticated via Firebase (${cleanEmail})`);
    await syncSupabaseWrite();
    existing = { id, role, is_suspended: 0 };
  } else if (existing.is_suspended) {
    throw new Error('This account is currently suspended.');
  }

  const user = loadUserById(existing.id);
  if (!user) {
    throw new Error('Failed to load authenticated user.');
  }
  return user;
}

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: 'admin' | 'trader';
  auth_provider: string;
  avatar_url: string | null;
  subscription_status: 'active' | 'pending_payment' | 'expired';
  subscription_tier_id: string | null;
  subscription_expires_at: string | null;
  auto_renew: number;
  is_suspended: number;
  created_at: string;
}

export interface AuthedRequest extends Request {
  user?: AuthUser;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string | null): boolean {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derivedBuf = crypto.scryptSync(password, salt, 64);
  if (keyBuf.length !== derivedBuf.length) return false;
  return crypto.timingSafeEqual(keyBuf, derivedBuf);
}

export function encryptSecret(plaintext: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', CREDENTIAL_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptSecret(payload: string | null): string | null {
  if (!payload) return null;
  const parts = payload.split(':');
  if (parts.length !== 3) return null;
  try {
    const [ivHex, tagHex, dataHex] = parts;
    const decipher = crypto.createDecipheriv('aes-256-gcm', CREDENTIAL_KEY, Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const decrypted = Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}

export interface SessionClaims {
  email?: string;
  name?: string;
  sub?: 'active' | 'pending_payment' | 'expired';
}

export function signSessionToken(userId: string, role: string, claims?: SessionClaims): string {
  const payload = Buffer.from(
    JSON.stringify({
      uid: userId,
      role,
      ...(claims?.email ? { email: claims.email } : {}),
      ...(claims?.name ? { name: claims.name } : {}),
      ...(claims?.sub ? { sub: claims.sub } : {}),
      exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
    })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifySessionToken(
  token: string
): { uid: string; role: string; email?: string; name?: string; sub?: 'active' | 'pending_payment' | 'expired'; exp: number } | null {
  if (!token || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!parsed.uid || !parsed.exp || Date.now() > parsed.exp) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx > -1) {
      const k = part.slice(0, idx).trim();
      const v = decodeURIComponent(part.slice(idx + 1).trim());
      out[k] = v;
    }
  }
  return out;
}

export function setSessionCookie(res: Response, token: string): void {
  const cookieParts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'Secure',
    'SameSite=None',
    'Partitioned',
    `Max-Age=${7 * 24 * 60 * 60}`,
  ];
  res.setHeader('Set-Cookie', cookieParts.join('; '));
}

export function clearSessionCookie(res: Response): void {
  const cookieParts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Secure',
    'SameSite=None',
    'Partitioned',
    'Max-Age=0',
  ];
  res.setHeader('Set-Cookie', cookieParts.join('; '));
}

export function extractTokenFromRequest(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const cookies = parseCookies(req.headers.cookie);
  return cookies[SESSION_COOKIE_NAME] || null;
}

export function loadUserById(userId: string): AuthUser | null {
  const user = db
    .prepare(
      `SELECT id, email, name, role, auth_provider, avatar_url, subscription_status, subscription_tier_id, subscription_expires_at, auto_renew, is_suspended, created_at FROM users WHERE id = ?`
    )
    .get(userId) as AuthUser | undefined;
  if (!user) return null;

  // Check subscription expiry and handle automated renewal flag if active
  if (user.role !== 'admin' && user.subscription_status === 'active' && user.subscription_expires_at) {
    const expiresAtMs = new Date(user.subscription_expires_at).getTime();
    if (Date.now() > expiresAtMs) {
      db.prepare(`UPDATE users SET subscription_status = 'expired' WHERE id = ?`).run(user.id);
      user.subscription_status = 'expired';
    }
  }
  return user;
}

export async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    // CSRF origin guard when relying on cookies for mutating calls without Bearer/Firebase token
    if (!req.headers.authorization && !req.headers['x-firebase-token'] && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      const origin = req.headers.origin;
      const host = (req.headers['x-forwarded-host'] as string) || req.headers.host || '';
      if (origin && host) {
        try {
          const originUrl = new URL(origin);
          const originHost = originUrl.host;
          const isTrustedOrigin =
            originHost === host ||
            (req.headers['x-requested-with'] === 'QuantBridgeSPA' &&
              (originUrl.hostname.endsWith('.vercel.app') || originUrl.hostname.endsWith('.run.app')));
          if (!isTrustedOrigin) {
            res.status(403).json({ error: 'Cross-origin mutation blocked' });
            return;
          }
        } catch {
          res.status(403).json({ error: 'Invalid origin header' });
          return;
        }
      }
    }

    if (process.env.VERCEL === '1') {
      await syncSupabaseRead();
    }

    const token = extractTokenFromRequest(req);
    if (token) {
      const decoded = verifySessionToken(token);
      if (decoded) {
        let user = loadUserById(decoded.uid);
        if (!user) {
          await syncSupabaseRead(true);
          user = loadUserById(decoded.uid);
        }
        if (!user && process.env.VERCEL === '1' && decoded.email) {
          const cleanEmail = decoded.email.toLowerCase();
          const role = decoded.role === 'admin' ? 'admin' : 'trader';
          const subStatus =
            role === 'admin'
              ? 'active'
              : decoded.sub === 'active' || decoded.sub === 'expired'
              ? decoded.sub
              : 'pending_payment';
          const displayName = decoded.name || cleanEmail.split('@')[0];
          db.prepare(
            `INSERT OR IGNORE INTO users (id, email, name, role, auth_provider, subscription_status, auto_renew, created_at)
             VALUES (?, ?, ?, ?, 'password', ?, 1, ?)`
          ).run(decoded.uid, cleanEmail, displayName, role, subStatus, new Date().toISOString());
          await syncSupabaseWrite();
          user = loadUserById(decoded.uid);
        }
        if (user) {
          if (user.is_suspended) {
            res.status(403).json({ error: 'Account suspended by administrator' });
            return;
          }
          req.user = user;
          next();
          return;
        }
      }
    }

    // Fallback for stateless / serverless restarts (e.g. Vercel): verify cryptographic Firebase ID token
    const fbHeader = req.headers['x-firebase-token'];
    const fbToken = typeof fbHeader === 'string' ? fbHeader.trim() : '';
    if (fbToken) {
      try {
        const user = await verifyFirebaseIdTokenAndResolveUser(fbToken, false);
        req.user = user;
        next();
        return;
      } catch {
        // fall through to 401
      }
    }

    res.status(401).json({ error: token ? 'Session invalid or expired' : 'Authentication required' });
  } catch (err) {
    if (!res.headersSent) {
      res.status(401).json({ error: err instanceof Error ? err.message : 'Authentication required' });
    }
  }
}

export function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (!req.user || req.user.role !== 'admin') {
    res.status(403).json({ error: 'Administrator privileges required' });
    return;
  }
  next();
}

export function requireActiveSubscription(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  if (req.user.role === 'admin' || req.user.subscription_status === 'active') {
    next();
    return;
  }
  res.status(402).json({
    error: 'Active USDT or BTC subscription required to unlock real-time algorithmic execution and backtesting.',
    subscriptionStatus: req.user.subscription_status,
  });
}
