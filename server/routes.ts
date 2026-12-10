import crypto from 'crypto';
import express, { type Express } from 'express';
import { db, enqueueDb, createNotification, logAudit, syncSupabaseRead } from './db';
import {
  clearSessionCookie,
  hashPassword,
  loadUserById,
  requireActiveSubscription,
  requireAdmin,
  requireAuth,
  setSessionCookie,
  signSessionToken,
  verifyFirebaseIdTokenAndResolveUser,
  verifyPassword,
  type AuthedRequest,
} from './security';
import { marketFeed } from './marketFeed';
import { mt5Engine, type Mt5AccountRow } from './mt5Bridge';
import { lookupMt5ServersDirectory } from './mt5Servers';
import { TRADING_STRATEGIES } from './strategies';
import { runHistoricalBacktest } from './backtester';
import { archiveJsonToSupabaseStorage } from './supabaseStore';

type WsEmitter = (userId: string, event: string, payload: unknown) => void;

function getAppBaseUrl(): string {
  return (process.env.APP_URL || 'http://localhost:3000').replace(/\/+$/, '');
}

export function registerApiRoutes(app: Express, emitToUser: WsEmitter): void {
  // ---------------- AUTH & BOOTSTRAP ----------------

  app.get('/api/auth/bootstrap-status', async (_req, res) => {
    try {
      await syncSupabaseRead();
      const adminCount = (db.prepare(`SELECT COUNT(*) as c FROM users WHERE role = 'admin'`).get() as { c: number }).c;
      const googleConfigured = Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
      res.json({
        needsAdminSetup: adminCount === 0,
        googleOAuthConfigured: googleConfigured,
        callbackUrl: `${getAppBaseUrl()}/auth/google/callback`,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to inspect bootstrap status.' });
    }
  });

  app.post('/api/auth/bootstrap-admin', async (req, res) => {
    try {
      await syncSupabaseRead(true);
      const { name, email, password, passcode } = req.body as {
        name?: string;
        email?: string;
        password?: string;
        passcode?: string;
      };
      if (!name?.trim() || !email?.trim() || !password || password.length < 8) {
        res.status(400).json({ error: 'Name, valid email, and password (min 8 chars) are required.' });
        return;
      }

      const envPasscode = process.env.ADMIN_BOOTSTRAP_PASSCODE;
      if (envPasscode && passcode !== envPasscode) {
        res.status(403).json({ error: 'Invalid admin bootstrap passcode.' });
        return;
      }

      const adminExists = (db.prepare(`SELECT COUNT(*) as c FROM users WHERE role = 'admin'`).get() as { c: number }).c;
      if (adminExists > 0) {
        res.status(409).json({ error: 'Primary administrator has already been claimed.' });
        return;
      }

      const cleanEmail = email.trim().toLowerCase();
      const id = `usr_${crypto.randomUUID()}`;
      const now = new Date().toISOString();
      const hash = hashPassword(password);

      await enqueueDb(() => {
        db.prepare(
          `INSERT INTO users (id, email, name, password_hash, role, auth_provider, subscription_status, auto_renew, created_at)
           VALUES (?, ?, ?, ?, 'admin', 'password', 'active', 1, ?)`
        ).run(id, cleanEmail, name.trim(), hash, now);
        createNotification(
          id,
          'security',
          'Administrator Console Initialized',
          'Primary admin role claimed. Configure USDT/BTC treasury wallets and subscription tiers.'
        );
        logAudit(id, 'ADMIN_BOOTSTRAP', 'user', id, `Claimed primary admin (${cleanEmail})`);
      });

      const user = loadUserById(id);
      const token = signSessionToken(id, 'admin', {
        email: cleanEmail,
        name: name.trim(),
        sub: 'active',
      });
      setSessionCookie(res, token);
      res.status(201).json({ token, user });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to initialize admin.' });
    }
  });

  app.post('/api/auth/register', async (req, res) => {
    try {
      const { name, email, password } = req.body as { name?: string; email?: string; password?: string };
      if (!name?.trim() || !email?.trim() || !password || password.length < 6) {
        res.status(400).json({ error: 'Name, email, and password (min 6 characters) are required.' });
        return;
      }
      await syncSupabaseRead();
      const cleanEmail = email.trim().toLowerCase();
      const existing = db.prepare(`SELECT id FROM users WHERE email = ?`).get(cleanEmail);
      if (existing) {
        res.status(409).json({ error: 'An account with this email already exists.' });
        return;
      }

      const id = `usr_${crypto.randomUUID()}`;
      const hash = hashPassword(password);
      const now = new Date().toISOString();

      await enqueueDb(() => {
        db.prepare(
          `INSERT INTO users (id, email, name, password_hash, role, auth_provider, subscription_status, auto_renew, created_at)
           VALUES (?, ?, ?, ?, 'trader', 'password', 'pending_payment', 1, ?)`
        ).run(id, cleanEmail, name.trim(), hash, now);
        createNotification(
          id,
          'payment',
          'Complete Subscription Activation',
          'Select a Monthly, Quarterly, or Yearly tier and settle via USDT or BTC to unlock live execution.'
        );
        logAudit(id, 'USER_REGISTER', 'user', id, `Registered trader account ${cleanEmail}`);
      });

      const user = loadUserById(id);
      const token = signSessionToken(id, 'trader', {
        email: cleanEmail,
        name: name.trim(),
        sub: 'pending_payment',
      });
      setSessionCookie(res, token);
      res.status(201).json({ token, user });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Registration failed.' });
    }
  });

  app.post('/api/auth/login', async (req, res) => {
    try {
      const { email, password } = req.body as { email?: string; password?: string };
      if (!email?.trim() || !password) {
        res.status(400).json({ error: 'Email and password are required.' });
        return;
      }
      await syncSupabaseRead();
      const cleanEmail = email.trim().toLowerCase();
      const row = db.prepare(`SELECT * FROM users WHERE email = ?`).get(cleanEmail) as
        | { id: string; password_hash: string | null; role: string; is_suspended: number; auth_provider: string }
        | undefined;

      if (!row || !row.password_hash || !verifyPassword(password, row.password_hash)) {
        res.status(401).json({ error: 'Invalid email or password.' });
        return;
      }
      if (row.is_suspended) {
        res.status(403).json({ error: 'Your account has been suspended by an administrator.' });
        return;
      }

      const user = loadUserById(row.id);
      const token = signSessionToken(
        row.id,
        row.role,
        user ? { email: user.email, name: user.name, sub: user.subscription_status } : undefined
      );
      setSessionCookie(res, token);

      await enqueueDb(() => {
        createNotification(row.id, 'security', 'New Sign-In Detected', 'Authenticated via email & password.');
      });

      res.json({ token, user });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Sign-in failed.' });
    }
  });

  app.post('/api/auth/logout', (_req, res) => {
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
    const unread = (
      db
        .prepare(`SELECT COUNT(*) as c FROM notifications WHERE user_id = ? AND is_read = 0`)
        .get(req.user!.id) as { c: number }
    ).c;
    const token = signSessionToken(req.user!.id, req.user!.role, {
      email: req.user!.email,
      name: req.user!.name,
      sub: req.user!.subscription_status,
    });
    res.json({ user: req.user, unreadNotifications: unread, token });
  });

  // Firebase Google Sign-In Verification (verifyIdToken needs zero IAM on any project)
  app.post('/api/auth/firebase-google', async (req, res) => {
    try {
      const { idToken } = req.body as { idToken?: string };
      if (!idToken) {
        res.status(400).json({ error: 'Firebase ID token is required.' });
        return;
      }

      const user = await verifyFirebaseIdTokenAndResolveUser(idToken, true);
      const token = signSessionToken(user.id, user.role, {
        email: user.email,
        name: user.name,
        sub: user.subscription_status,
      });
      setSessionCookie(res, token);
      res.json({ token, user });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Firebase Google verification failed.';
      const status = msg.includes('suspended') ? 403 : 401;
      res.status(status).json({ error: msg });
    }
  });

  // Google OAuth 2.0 Popup Flow (per oauth-integration skill)
  app.get('/api/auth/google/url', (_req, res) => {
    const clientId = process.env.GOOGLE_CLIENT_ID;
    const redirectUri = `${getAppBaseUrl()}/auth/google/callback`;
    if (!clientId || !process.env.GOOGLE_CLIENT_SECRET) {
      res.json({
        configured: false,
        redirectUri,
        message: 'Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in AI Studio Secrets to enable Sign in with Google.',
      });
      return;
    }
    const state = crypto.randomBytes(16).toString('hex');
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      access_type: 'online',
      prompt: 'select_account',
      state,
    });
    res.json({
      configured: true,
      url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`,
      redirectUri,
    });
  });

  const handleGoogleCallback = async (req: express.Request, res: express.Response) => {
    const code = String(req.query.code || '');
    const clientId = process.env.GOOGLE_CLIENT_ID;
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
    const redirectUri = `${getAppBaseUrl()}/auth/google/callback`;

    if (!code || !clientId || !clientSecret) {
      res.status(400).send('<p>Google OAuth callback missing authorization code or client configuration.</p>');
      return;
    }

    try {
      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
        }),
      });
      if (!tokenRes.ok) {
        res.status(400).send('<p>Failed to exchange Google authorization code.</p>');
        return;
      }
      const tokenJson = (await tokenRes.json()) as { access_token?: string };
      const profileRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
        headers: { Authorization: `Bearer ${tokenJson.access_token}` },
      });
      if (!profileRes.ok) {
        res.status(400).send('<p>Failed to fetch Google user profile.</p>');
        return;
      }
      const profile = (await profileRes.json()) as { email?: string; name?: string; picture?: string };
      if (!profile.email) {
        res.status(400).send('<p>Google account did not return an email address.</p>');
        return;
      }

      const cleanEmail = profile.email.toLowerCase();
      let existing = db.prepare(`SELECT id, role, is_suspended FROM users WHERE email = ?`).get(cleanEmail) as
        | { id: string; role: string; is_suspended: number }
        | undefined;

      if (!existing) {
        const id = `usr_${crypto.randomUUID()}`;
        const adminCount = (db.prepare(`SELECT COUNT(*) as c FROM users WHERE role = 'admin'`).get() as { c: number }).c;
        const role = adminCount === 0 ? 'admin' : 'trader';
        const subStatus = role === 'admin' ? 'active' : 'pending_payment';

        await enqueueDb(() => {
          db.prepare(
            `INSERT INTO users (id, email, name, role, auth_provider, avatar_url, subscription_status, auto_renew, created_at)
             VALUES (?, ?, ?, ?, 'google', ?, ?, 1, ?)`
          ).run(id, cleanEmail, profile.name || cleanEmail.split('@')[0], role, profile.picture || null, subStatus, new Date().toISOString());
          createNotification(
            id,
            'security',
            'Google Account Connected',
            `Signed in via Google OAuth as ${cleanEmail}.`
          );
          logAudit(id, 'GOOGLE_OAUTH_REGISTER', 'user', id, `Registered via Google OAuth (${cleanEmail})`);
        });
        existing = { id, role, is_suspended: 0 };
      } else if (existing.is_suspended) {
        res.status(403).send('<p>This account is currently suspended.</p>');
        return;
      }

      const token = signSessionToken(existing.id, existing.role);
      setSessionCookie(res, token);

      res.send(`
        <!doctype html>
        <html>
          <body style="background:#0b0f17;color:#f1f5f9;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;">
            <div style="text-align:center;">
              <p>Google Sign-In verified. Returning to QuantBridge MT5...</p>
            </div>
            <script>
              if (window.opener) {
                window.opener.postMessage({ type: 'OAUTH_AUTH_SUCCESS', token: ${JSON.stringify(token)} }, '*');
                window.close();
              } else {
                window.location.href = '/';
              }
            </script>
          </body>
        </html>
      `);
    } catch {
      res.status(500).send('<p>Google OAuth verification failed.</p>');
    }
  };

  app.get(['/auth/google/callback', '/auth/google/callback/'], handleGoogleCallback);

  // ---------------- MARKET DATA & STRATEGIES ----------------

  app.get('/api/market/ticks', requireAuth, async (_req, res) => {
    try {
      await marketFeed.refreshIfStale();
      res.json({
        ticks: marketFeed.getAllTicks(),
        symbols: marketFeed.getAvailableSymbols(),
        strategies: TRADING_STRATEGIES,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load market ticks.' });
    }
  });

  app.get('/api/market/candles/:symbol', requireAuth, async (req, res) => {
    try {
      await marketFeed.refreshIfStale();
      const symbol = String(req.params.symbol || 'BTCUSDT').toUpperCase();
      res.json({
        symbol,
        candles: marketFeed.getCandles(symbol),
        tick: marketFeed.getTick(symbol) || null,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load candles.' });
    }
  });

  // ---------------- MT5 BROKER ACCOUNTS & WALLET DELEGATION ----------------

  app.get('/api/mt5/servers', requireAuth, async (req, res) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q : undefined;
      const result = await lookupMt5ServersDirectory(q);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load MT5 servers.' });
    }
  });

  app.get('/api/mt5/accounts', requireAuth, async (req: AuthedRequest, res) => {
    try {
      await marketFeed.refreshIfStale();
      await mt5Engine.syncLiveAccountsForUser(req.user!.id);
      await mt5Engine.reconcileNow();
      const rows = db
        .prepare(
          `SELECT id, user_id, broker_name, server, login, bridge_mode, metaapi_account_id, balance, equity, margin, free_margin, leverage, currency, connection_status, admin_managed_granted, admin_granted_at, symbols_json, last_sync_at, created_at
           FROM mt5_accounts WHERE user_id = ? ORDER BY created_at DESC`
        )
        .all(req.user!.id);
      res.json({ accounts: rows });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load MT5 accounts.' });
    }
  });

  app.post('/api/mt5/connect', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const { brokerName, server, login, password, bridgeMode, metaapiToken, metaapiAccountId, mt5BridgeUrl } =
        req.body as {
          brokerName?: string;
          server?: string;
          login?: string;
          password?: string;
          bridgeMode?: 'metaapi' | 'mt5_bridge';
          metaapiToken?: string;
          metaapiAccountId?: string;
          mt5BridgeUrl?: string;
        };

      if (!brokerName?.trim() || !server?.trim() || !login?.trim() || !password?.trim()) {
        res.status(400).json({ error: 'Broker name, MT5 server, login ID, and trading password are required.' });
        return;
      }

      const effectiveMode =
        bridgeMode === 'metaapi' || (metaapiToken && metaapiToken.trim().length > 0) ? 'metaapi' : 'mt5_bridge';

      const result = await mt5Engine.connectBrokerAccount({
        userId: req.user!.id,
        brokerName,
        server,
        login,
        password,
        bridgeMode: effectiveMode,
        metaapiToken,
        metaapiAccountId,
        mt5BridgeUrl,
      });

      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to connect MT5 account.' });
    }
  });

  app.post('/api/mt5/:id/sync-symbols', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const result = await mt5Engine.syncAccountSymbols(String(req.params.id), req.user!.id);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to sync broker symbols.' });
    }
  });

  app.post('/api/mt5/:id/toggle-connection', requireAuth, async (req: AuthedRequest, res) => {
    const acc = db.prepare(`SELECT * FROM mt5_accounts WHERE id = ?`).get(req.params.id) as Mt5AccountRow | undefined;
    if (!acc || (acc.user_id !== req.user!.id && req.user!.role !== 'admin')) {
      res.status(404).json({ error: 'MT5 account not found.' });
      return;
    }
    const nextStatus = acc.connection_status === 'connected' ? 'disconnected' : 'connected';
    await enqueueDb(() => {
      db.prepare(`UPDATE mt5_accounts SET connection_status = ?, last_sync_at = ? WHERE id = ?`).run(
        nextStatus,
        new Date().toISOString(),
        acc.id
      );
      createNotification(
        acc.user_id,
        'mt5',
        `MT5 Bridge ${nextStatus === 'connected' ? 'Reconnected' : 'Disconnected'}`,
        `${acc.broker_name} #${acc.login} status changed to ${nextStatus}.`
      );
    });
    res.json({ connection_status: nextStatus });
  });

  app.post('/api/mt5/:id/toggle-admin-access', requireAuth, async (req: AuthedRequest, res) => {
    const acc = db.prepare(`SELECT * FROM mt5_accounts WHERE id = ?`).get(req.params.id) as Mt5AccountRow | undefined;
    if (!acc || acc.user_id !== req.user!.id) {
      res.status(404).json({ error: 'MT5 account not found or unauthorized.' });
      return;
    }
    const nextGranted = acc.admin_managed_granted === 1 ? 0 : 1;
    const now = new Date().toISOString();

    await enqueueDb(() => {
      db.prepare(`UPDATE mt5_accounts SET admin_managed_granted = ?, admin_granted_at = ? WHERE id = ?`).run(
        nextGranted,
        nextGranted ? now : null,
        acc.id
      );
      const notif = createNotification(
        req.user!.id,
        'security',
        nextGranted ? 'Admin Wallet Access Granted' : 'Admin Wallet Access Revoked',
        `${acc.broker_name} (#${acc.login}) ${
          nextGranted ? 'can now be managed by platform administrators.' : 'admin delegation has been revoked.'
        }`
      );
      emitToUser(req.user!.id, 'notification', notif);
      logAudit(
        req.user!.id,
        nextGranted ? 'GRANT_ADMIN_WALLET_ACCESS' : 'REVOKE_ADMIN_WALLET_ACCESS',
        'mt5_account',
        acc.id,
        `${acc.broker_name} #${acc.login}`
      );
    });

    res.json({ admin_managed_granted: nextGranted, admin_granted_at: nextGranted ? now : null });
  });

  // ---------------- TRADES & BOTS ----------------

  app.get('/api/trades', requireAuth, async (req: AuthedRequest, res) => {
    try {
      await marketFeed.refreshIfStale();
      await mt5Engine.syncLiveAccountsForUser(req.user!.id);
      await mt5Engine.reconcileNow();
      const rows = db
        .prepare(`SELECT * FROM trades WHERE user_id = ? ORDER BY opened_at DESC LIMIT 150`)
        .all(req.user!.id);
      res.json({ trades: rows });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load trades.' });
    }
  });

  app.post('/api/trades/execute', requireAuth, requireActiveSubscription, async (req: AuthedRequest, res) => {
    try {
      const { mt5AccountId, symbol, side, volume, riskPercent, stopLossPips, takeProfitPips, strategyId } = req.body as {
        mt5AccountId?: string;
        symbol?: string;
        side?: 'BUY' | 'SELL';
        volume?: number;
        riskPercent?: number;
        stopLossPips?: number;
        takeProfitPips?: number;
        strategyId?: string;
      };
      if (!mt5AccountId || !symbol || (side !== 'BUY' && side !== 'SELL')) {
        res.status(400).json({ error: 'Valid MT5 account, symbol, and BUY/SELL side are required.' });
        return;
      }

      const acc = db.prepare(`SELECT * FROM mt5_accounts WHERE id = ?`).get(mt5AccountId) as Mt5AccountRow | undefined;
      if (!acc || (acc.user_id !== req.user!.id && !(req.user!.role === 'admin' && acc.admin_managed_granted === 1))) {
        res.status(403).json({ error: 'Unauthorized to trade on this MT5 account.' });
        return;
      }

      const trade = await mt5Engine.executeOrder({
        userId: acc.user_id,
        mt5AccountId,
        symbol,
        side,
        volume: volume ? Number(volume) : 0.01,
        riskPercent: riskPercent ? Number(riskPercent) : 1.0,
        stopLossPips: stopLossPips !== undefined ? Number(stopLossPips) : 0,
        takeProfitPips: takeProfitPips !== undefined ? Number(takeProfitPips) : 0,
        strategyId: strategyId || 'manual',
        signalReason:
          req.user!.id !== acc.user_id ? 'Delegated Admin Order Execution' : 'Direct MT5 Web Execution',
      });

      res.status(201).json({ trade });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Order execution failed.' });
    }
  });

  app.post('/api/trades/close-all', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const { mt5AccountId } = (req.body || {}) as { mt5AccountId?: string };
      if (mt5AccountId) {
        const acc = db.prepare(`SELECT * FROM mt5_accounts WHERE id = ?`).get(mt5AccountId) as Mt5AccountRow | undefined;
        if (!acc || (acc.user_id !== req.user!.id && !(req.user!.role === 'admin' && acc.admin_managed_granted === 1))) {
          res.status(403).json({ error: 'Unauthorized MT5 account.' });
          return;
        }
      }
      const closedCount = await mt5Engine.closeAllOpenTrades(
        req.user!.id,
        req.user!.role === 'admin',
        mt5AccountId
      );
      res.json({ closedCount });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to close open positions.' });
    }
  });

  app.post('/api/trades/:id/close', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const closed = await mt5Engine.closeTrade(String(req.params.id), req.user!.id, req.user!.role === 'admin');
      res.json({ trade: closed });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to close trade.' });
    }
  });

  app.get('/api/bots', requireAuth, (req: AuthedRequest, res) => {
    const bots = db.prepare(`SELECT * FROM bot_configs WHERE user_id = ? ORDER BY created_at DESC`).all(req.user!.id);
    res.json({ bots });
  });

  // One-click Run / Stop Autonomous AI Trading (AI independently decides best algorithm, lot size, SL, and TP)
  app.post('/api/bots/auto-toggle', requireAuth, requireActiveSubscription, async (req: AuthedRequest, res) => {
    try {
      const { mt5AccountId, symbol, isGlobal } = req.body as {
        mt5AccountId?: string;
        symbol?: string;
        isGlobal?: boolean;
      };
      if (!mt5AccountId) {
        res.status(400).json({ error: 'MT5 account is required.' });
        return;
      }

      const acc = db.prepare(`SELECT * FROM mt5_accounts WHERE id = ?`).get(mt5AccountId) as Mt5AccountRow | undefined;
      if (!acc || (acc.user_id !== req.user!.id && !(req.user!.role === 'admin' && acc.admin_managed_granted === 1))) {
        res.status(403).json({ error: 'Unauthorized MT5 account.' });
        return;
      }

      const targetSymbol = isGlobal ? '*' : (symbol || 'BTCUSDT').toUpperCase();
      const existing = db
        .prepare(
          `SELECT * FROM bot_configs WHERE mt5_account_id = ? AND symbol = ? AND strategy_id = 'auto_ai' LIMIT 1`
        )
        .get(mt5AccountId, targetSymbol) as { id: string; is_enabled: number } | undefined;

      if (existing) {
        const next = existing.is_enabled === 1 ? 0 : 1;
        await enqueueDb(() => {
          db.prepare(`UPDATE bot_configs SET is_enabled = ? WHERE id = ?`).run(next, existing.id);
          const notif = createNotification(
            acc.user_id,
            'trade',
            `Autonomous AI ${next ? 'Started' : 'Stopped'}`,
            `${isGlobal ? 'All broker symbols' : targetSymbol} on ${acc.broker_name} #${acc.login} is now ${
              next ? 'running autonomously (auto lot, SL & TP)' : 'stopped'
            }.`
          );
          emitToUser(acc.user_id, 'notification', notif);
        });
        let tradesOpened = 0;
        if (next === 1) {
          await marketFeed.refreshIfStale();
          tradesOpened = await mt5Engine.evaluateActiveBots(acc.id);
        }
        const updatedBot = db.prepare(`SELECT * FROM bot_configs WHERE id = ?`).get(existing.id);
        res.json({ is_enabled: next, id: existing.id, bot: updatedBot, tradesOpened });
        return;
      }

      const id = `bot_${crypto.randomUUID()}`;
      const now = new Date().toISOString();
      await enqueueDb(() => {
        db.prepare(
          `INSERT INTO bot_configs (
            id, user_id, mt5_account_id, symbol, strategy_id, is_enabled, is_global,
            risk_percent, lot_size, stop_loss_pips, take_profit_pips, max_open_trades, timeframe, created_at
          ) VALUES (?, ?, ?, ?, 'auto_ai', 1, ?, 1.0, 0.01, 25, 50, 3, 'Adaptive', ?)`
        ).run(id, acc.user_id, mt5AccountId, targetSymbol, isGlobal ? 1 : 0, now);

        const notif = createNotification(
          acc.user_id,
          'trade',
          `Autonomous AI Started (${isGlobal ? 'All Broker Symbols' : targetSymbol})`,
          `AI Engine is independently selecting the best algorithm, lot size, SL, and TP on ${acc.broker_name} #${acc.login}.`
        );
        emitToUser(acc.user_id, 'notification', notif);
      });

      await marketFeed.refreshIfStale();
      const tradesOpened = await mt5Engine.evaluateActiveBots(acc.id);
      const bot = db.prepare(`SELECT * FROM bot_configs WHERE id = ?`).get(id);
      res.status(201).json({ is_enabled: 1, id, bot, tradesOpened });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to toggle AI trading.' });
    }
  });

  // Deploy & execute up to 3 independent AI symbol-pair agents separately
  app.post('/api/bots/multi-agent', requireAuth, requireActiveSubscription, async (req: AuthedRequest, res) => {
    try {
      const { mt5AccountId, symbols, stopOthers } = req.body as {
        mt5AccountId?: string;
        symbols?: string[];
        stopOthers?: boolean;
      };
      if (!mt5AccountId || !Array.isArray(symbols) || symbols.length === 0) {
        res.status(400).json({ error: 'MT5 account and at least one symbol are required.' });
        return;
      }

      const acc = db.prepare(`SELECT * FROM mt5_accounts WHERE id = ?`).get(mt5AccountId) as Mt5AccountRow | undefined;
      if (!acc || (acc.user_id !== req.user!.id && !(req.user!.role === 'admin' && acc.admin_managed_granted === 1))) {
        res.status(403).json({ error: 'Unauthorized MT5 account.' });
        return;
      }

      const uniqueSymbols = Array.from(
        new Set(
          symbols
            .map((s) => String(s || '').trim().toUpperCase())
            .filter((s) => s.length >= 3 && s !== '*')
        )
      ).slice(0, 3);

      if (uniqueSymbols.length === 0) {
        res.status(400).json({ error: 'Provide up to 3 valid broker symbol pairs.' });
        return;
      }

      const now = new Date().toISOString();
      const botIds: string[] = [];

      await enqueueDb(() => {
        if (stopOthers) {
          db.prepare(`UPDATE bot_configs SET is_enabled = 0 WHERE mt5_account_id = ? AND strategy_id = 'auto_ai'`).run(
            mt5AccountId
          );
        }

        for (const sym of uniqueSymbols) {
          const existing = db
            .prepare(
              `SELECT id FROM bot_configs WHERE mt5_account_id = ? AND symbol = ? AND strategy_id = 'auto_ai' LIMIT 1`
            )
            .get(mt5AccountId, sym) as { id: string } | undefined;

          if (existing) {
            db.prepare(`UPDATE bot_configs SET is_enabled = 1, is_global = 0 WHERE id = ?`).run(existing.id);
            botIds.push(existing.id);
          } else {
            const newBotId = `bot_${crypto.randomUUID()}`;
            db.prepare(
              `INSERT INTO bot_configs (
                id, user_id, mt5_account_id, symbol, strategy_id, is_enabled, is_global,
                risk_percent, lot_size, stop_loss_pips, take_profit_pips, max_open_trades, timeframe, created_at
              ) VALUES (?, ?, ?, ?, 'auto_ai', 1, 0, 1.0, 0.01, 25, 50, 3, 'Adaptive', ?)`
            ).run(newBotId, acc.user_id, mt5AccountId, sym, now);
            botIds.push(newBotId);
          }
        }

        const notif = createNotification(
          acc.user_id,
          'trade',
          `Multi-Agent Fleet Launched (${uniqueSymbols.length} Pairs)`,
          `Independent AI agents running separately on ${uniqueSymbols.join(', ')} (${acc.broker_name} #${acc.login}).`
        );
        emitToUser(acc.user_id, 'notification', notif);
      });

      await marketFeed.refreshIfStale();
      const executions = [];
      for (const bId of botIds) {
        const outcome = await mt5Engine.executeSingleBotAgent(bId);
        executions.push(outcome);
      }
      const tradesOpened = executions.filter((e) => e.opened).length;
      const bots = db.prepare(`SELECT * FROM bot_configs WHERE mt5_account_id = ? ORDER BY created_at DESC`).all(acc.id);
      res.status(201).json({ bots, tradesOpened, symbols: uniqueSymbols, executions });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to launch multi-agent fleet.' });
    }
  });

  // Execute one single symbol agent independently
  app.post('/api/bots/:id/execute-now', requireAuth, requireActiveSubscription, async (req: AuthedRequest, res) => {
    try {
      const bot = db.prepare(`SELECT id, user_id, mt5_account_id FROM bot_configs WHERE id = ?`).get(req.params.id) as
        | { id: string; user_id: string; mt5_account_id: string }
        | undefined;
      if (!bot) {
        res.status(404).json({ error: 'Agent not found.' });
        return;
      }
      const acc = db.prepare(`SELECT admin_managed_granted FROM mt5_accounts WHERE id = ?`).get(bot.mt5_account_id) as
        | { admin_managed_granted: number }
        | undefined;
      if (bot.user_id !== req.user!.id && !(req.user!.role === 'admin' && acc?.admin_managed_granted === 1)) {
        res.status(403).json({ error: 'Unauthorized.' });
        return;
      }
      await enqueueDb(() => {
        db.prepare(`UPDATE bot_configs SET is_enabled = 1 WHERE id = ?`).run(bot.id);
      });
      await marketFeed.refreshIfStale();
      const execution = await mt5Engine.executeSingleBotAgent(bot.id);
      res.json({ execution });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Agent execution failed.' });
    }
  });

  app.post('/api/bots', requireAuth, requireActiveSubscription, async (req: AuthedRequest, res) => {
    try {
      const { mt5AccountId, symbol, strategyId, riskPercent, stopLossPips, takeProfitPips, maxOpenTrades, timeframe, isGlobal } =
        req.body as {
          mt5AccountId?: string;
          symbol?: string;
          strategyId?: string;
          riskPercent?: number;
          stopLossPips?: number;
          takeProfitPips?: number;
          maxOpenTrades?: number;
          timeframe?: string;
          isGlobal?: boolean;
        };

      if (!mt5AccountId) {
        res.status(400).json({ error: 'MT5 account is required.' });
        return;
      }

      const acc = db.prepare(`SELECT * FROM mt5_accounts WHERE id = ?`).get(mt5AccountId) as Mt5AccountRow | undefined;
      if (!acc || (acc.user_id !== req.user!.id && !(req.user!.role === 'admin' && acc.admin_managed_granted === 1))) {
        res.status(403).json({ error: 'Unauthorized MT5 account.' });
        return;
      }

      const id = `bot_${crypto.randomUUID()}`;
      const targetSymbol = isGlobal ? '*' : (symbol || 'BTCUSDT').toUpperCase();
      const effectiveStrategy = strategyId || 'auto_ai';
      const now = new Date().toISOString();

      await enqueueDb(() => {
        db.prepare(
          `INSERT INTO bot_configs (
            id, user_id, mt5_account_id, symbol, strategy_id, is_enabled, is_global,
            risk_percent, lot_size, stop_loss_pips, take_profit_pips, max_open_trades, timeframe, created_at
          ) VALUES (?, ?, ?, ?, ?, 1, ?, ?, 0.01, ?, ?, ?, ?, ?)`
        ).run(
          id,
          acc.user_id,
          mt5AccountId,
          targetSymbol,
          effectiveStrategy,
          isGlobal ? 1 : 0,
          Number(riskPercent) || 1.0,
          Number(stopLossPips) || 35,
          Number(takeProfitPips) || 75,
          Number(maxOpenTrades) || 3,
          timeframe || (effectiveStrategy === 'auto_ai' ? 'Adaptive' : '15m'),
          now
        );
        const notif = createNotification(
          acc.user_id,
          'trade',
          `Bot Deployed: ${isGlobal ? 'Global Multi-Asset' : targetSymbol}`,
          `Strategy ${effectiveStrategy} activated on ${acc.broker_name} #${acc.login}.`
        );
        emitToUser(acc.user_id, 'notification', notif);
      });

      await marketFeed.refreshIfStale();
      const tradesOpened = await mt5Engine.evaluateActiveBots(acc.id);
      const bot = db.prepare(`SELECT * FROM bot_configs WHERE id = ?`).get(id);
      res.status(201).json({ bot, tradesOpened });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create bot.' });
    }
  });

  app.post('/api/bots/:id/toggle', requireAuth, requireActiveSubscription, async (req: AuthedRequest, res) => {
    try {
      const bot = db.prepare(`SELECT * FROM bot_configs WHERE id = ?`).get(req.params.id) as
        | { id: string; user_id: string; mt5_account_id: string; symbol: string; is_enabled: number }
        | undefined;
      if (!bot) {
        res.status(404).json({ error: 'Bot not found.' });
        return;
      }
      const acc = db.prepare(`SELECT admin_managed_granted FROM mt5_accounts WHERE id = ?`).get(bot.mt5_account_id) as
        | { admin_managed_granted: number }
        | undefined;
      if (bot.user_id !== req.user!.id && !(req.user!.role === 'admin' && acc?.admin_managed_granted === 1)) {
        res.status(403).json({ error: 'Unauthorized.' });
        return;
      }
      const next = bot.is_enabled === 1 ? 0 : 1;
      await enqueueDb(() => {
        db.prepare(`UPDATE bot_configs SET is_enabled = ? WHERE id = ?`).run(next, bot.id);
        const notif = createNotification(
          bot.user_id,
          'trade',
          `Bot ${next ? 'Activated' : 'Paused'}: ${bot.symbol === '*' ? 'Global Mode' : bot.symbol}`,
          `Automated execution is now ${next ? 'running' : 'paused'}.`
        );
        emitToUser(bot.user_id, 'notification', notif);
      });
      let tradesOpened = 0;
      if (next === 1) {
        await marketFeed.refreshIfStale();
        tradesOpened = await mt5Engine.evaluateActiveBots(bot.mt5_account_id);
      }
      res.json({ is_enabled: next, tradesOpened });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to toggle bot.' });
    }
  });

  app.delete('/api/bots/:id', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const bot = db.prepare(`SELECT id, user_id FROM bot_configs WHERE id = ?`).get(req.params.id) as
        | { id: string; user_id: string }
        | undefined;
      if (!bot || (bot.user_id !== req.user!.id && req.user!.role !== 'admin')) {
        res.status(404).json({ error: 'Bot not found.' });
        return;
      }
      await enqueueDb(() => {
        db.prepare(`DELETE FROM bot_configs WHERE id = ?`).run(bot.id);
      });
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to delete bot.' });
    }
  });

  // ---------------- HISTORICAL BACKTESTING ----------------

  app.get('/api/backtests', requireAuth, (req: AuthedRequest, res) => {
    const rows = db
      .prepare(`SELECT * FROM backtests WHERE user_id = ? ORDER BY created_at DESC LIMIT 20`)
      .all(req.user!.id);
    res.json({ backtests: rows });
  });

  app.post('/api/backtests/run', requireAuth, requireActiveSubscription, async (req: AuthedRequest, res) => {
    try {
      const { symbol, strategyId, timeframe, days, initialCapital, riskPercent, stopLossPips, takeProfitPips } = req.body as {
        symbol?: string;
        strategyId?: string;
        timeframe?: string;
        days?: number;
        initialCapital?: number;
        riskPercent?: number;
        stopLossPips?: number;
        takeProfitPips?: number;
      };
      const result = await runHistoricalBacktest({
        userId: req.user!.id,
        symbol: symbol || 'BTCUSDT',
        strategyId: strategyId || 'vcp_breakout',
        timeframe: timeframe || '1h',
        days: Math.min(90, Math.max(7, Number(days) || 30)),
        initialCapital: Math.max(500, Number(initialCapital) || 10000),
        riskPercent: Math.min(5, Math.max(0.2, Number(riskPercent) || 1.0)),
        stopLossPips: Math.max(10, Number(stopLossPips) || 35),
        takeProfitPips: Math.max(15, Number(takeProfitPips) || 75),
      });
      await archiveJsonToSupabaseStorage(`backtests/${req.user!.id}/${result.id}.json`, result).catch(() => false);
      res.json({ result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Backtest failed.' });
    }
  });

  // ---------------- SUBSCRIPTION PAYWALL (USDT & BTC) ----------------

  app.get('/api/subscriptions/catalog', requireAuth, (_req, res) => {
    const tiers = db.prepare(`SELECT * FROM subscription_tiers WHERE is_active = 1 ORDER BY price_usd ASC`).all();
    const wallets = db.prepare(`SELECT * FROM crypto_wallets WHERE is_active = 1 ORDER BY asset ASC`).all();
    const btcPrice = marketFeed.getTick('BTCUSDT')?.price || 94250;
    res.json({ tiers, wallets, btcPriceUsd: btcPrice });
  });

  app.get('/api/subscriptions/my-payments', requireAuth, (req: AuthedRequest, res) => {
    const payments = db
      .prepare(
        `SELECT p.*, t.name as tier_name, t.timeframe as tier_timeframe
         FROM crypto_payments p
         LEFT JOIN subscription_tiers t ON t.id = p.tier_id
         WHERE p.user_id = ? ORDER BY p.created_at DESC`
      )
      .all(req.user!.id);
    res.json({ payments });
  });

  app.post('/api/subscriptions/submit-payment', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const { tierId, walletId, txHash } = req.body as { tierId?: string; walletId?: string; txHash?: string };
      if (!tierId || !walletId || !txHash?.trim() || txHash.trim().length < 10) {
        res.status(400).json({ error: 'Select a subscription tier, crypto wallet, and enter a valid transaction hash (TxID).' });
        return;
      }

      const tier = db.prepare(`SELECT * FROM subscription_tiers WHERE id = ? AND is_active = 1`).get(tierId) as
        | { id: string; name: string; price_usd: number; duration_days: number }
        | undefined;
      const wallet = db.prepare(`SELECT * FROM crypto_wallets WHERE id = ? AND is_active = 1`).get(walletId) as
        | { id: string; asset: 'USDT' | 'BTC'; network: string; address: string }
        | undefined;

      if (!tier || !wallet) {
        res.status(404).json({ error: 'Selected tier or payment wallet is no longer active.' });
        return;
      }

      const btcPrice = marketFeed.getTick('BTCUSDT')?.price || 94250;
      const amountCrypto =
        wallet.asset === 'USDT' ? tier.price_usd : Number((tier.price_usd / btcPrice).toFixed(6));

      const id = `pay_${crypto.randomUUID()}`;
      const now = new Date().toISOString();

      await enqueueDb(() => {
        db.prepare(
          `INSERT INTO crypto_payments (
            id, user_id, tier_id, asset, network, deposit_address, amount_usd, amount_crypto, tx_hash, status, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
        ).run(id, req.user!.id, tier.id, wallet.asset, wallet.network, wallet.address, tier.price_usd, amountCrypto, txHash.trim(), now);

        const userNotif = createNotification(
          req.user!.id,
          'payment',
          `Payment Submitted (${amountCrypto} ${wallet.asset})`,
          `TxID ${txHash.trim().slice(0, 14)}... for ${tier.name} is awaiting admin confirmation.`
        );
        emitToUser(req.user!.id, 'notification', userNotif);

        // Notify all admins of incoming crypto payment
        const admins = db.prepare(`SELECT id FROM users WHERE role = 'admin'`).all() as Array<{ id: string }>;
        for (const admin of admins) {
          const adminNotif = createNotification(
            admin.id,
            'payment',
            `New ${wallet.asset} Payment Pending Review`,
            `${req.user!.email} submitted ${amountCrypto} ${wallet.asset} (${wallet.network}) for ${tier.name}.`
          );
          emitToUser(admin.id, 'notification', adminNotif);
        }
        logAudit(req.user!.id, 'SUBMIT_CRYPTO_PAYMENT', 'crypto_payment', id, `${amountCrypto} ${wallet.asset}`);
      });

      const payment = db.prepare(`SELECT * FROM crypto_payments WHERE id = ?`).get(id);
      res.status(201).json({ payment });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to submit payment.' });
    }
  });

  app.post('/api/subscriptions/toggle-auto-renew', requireAuth, async (req: AuthedRequest, res) => {
    const next = req.user!.auto_renew === 1 ? 0 : 1;
    await enqueueDb(() => {
      db.prepare(`UPDATE users SET auto_renew = ? WHERE id = ?`).run(next, req.user!.id);
    });
    res.json({ auto_renew: next });
  });

  // ---------------- NOTIFICATIONS ----------------

  app.get('/api/notifications', requireAuth, (req: AuthedRequest, res) => {
    const items = db
      .prepare(`SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 40`)
      .all(req.user!.id);
    res.json({ notifications: items });
  });

  app.post('/api/notifications/mark-read', requireAuth, async (req: AuthedRequest, res) => {
    const { id } = req.body as { id?: string };
    await enqueueDb(() => {
      if (id) {
        db.prepare(`UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?`).run(id, req.user!.id);
      } else {
        db.prepare(`UPDATE notifications SET is_read = 1 WHERE user_id = ?`).run(req.user!.id);
      }
    });
    res.json({ ok: true });
  });

  // ---------------- ADMIN CONSOLE (RBAC PROTECTED) ----------------

  app.get('/api/admin/overview', requireAuth, requireAdmin, (_req, res) => {
    const totalUsers = (db.prepare(`SELECT COUNT(*) as c FROM users`).get() as { c: number }).c;
    const activeSubscribers = (
      db.prepare(`SELECT COUNT(*) as c FROM users WHERE subscription_status = 'active' AND role != 'admin'`).get() as {
        c: number;
      }
    ).c;
    const pendingPayments = (
      db.prepare(`SELECT COUNT(*) as c FROM crypto_payments WHERE status = 'pending'`).get() as { c: number }
    ).c;
    const totalRevenueUsd = (
      db.prepare(`SELECT COALESCE(SUM(amount_usd), 0) as s FROM crypto_payments WHERE status = 'confirmed'`).get() as {
        s: number;
      }
    ).s;
    const totalMt5Equity = (
      db.prepare(`SELECT COALESCE(SUM(equity), 0) as s FROM mt5_accounts`).get() as { s: number }
    ).s;
    const delegatedAccounts = (
      db.prepare(`SELECT COUNT(*) as c FROM mt5_accounts WHERE admin_managed_granted = 1`).get() as { c: number }
    ).c;
    const activeBots = (db.prepare(`SELECT COUNT(*) as c FROM bot_configs WHERE is_enabled = 1`).get() as { c: number }).c;
    const openTrades = (db.prepare(`SELECT COUNT(*) as c FROM trades WHERE status = 'OPEN'`).get() as { c: number }).c;
    const auditLogs = db.prepare(`SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 30`).all();

    res.json({
      metrics: {
        totalUsers,
        activeSubscribers,
        pendingPayments,
        totalRevenueUsd,
        totalMt5Equity,
        delegatedAccounts,
        activeBots,
        openTrades,
      },
      auditLogs,
    });
  });

  app.get('/api/admin/users', requireAuth, requireAdmin, (_req, res) => {
    const users = db
      .prepare(
        `SELECT u.id, u.email, u.name, u.role, u.auth_provider, u.subscription_status, u.subscription_tier_id, u.subscription_expires_at, u.auto_renew, u.is_suspended, u.created_at,
                (SELECT COUNT(*) FROM mt5_accounts a WHERE a.user_id = u.id) as mt5_count,
                (SELECT COALESCE(SUM(a.equity), 0) FROM mt5_accounts a WHERE a.user_id = u.id) as total_equity
         FROM users u ORDER BY u.created_at DESC`
      )
      .all();
    res.json({ users });
  });

  app.post('/api/admin/users', requireAuth, requireAdmin, async (req: AuthedRequest, res) => {
    try {
      const { name, email, password, role, subscriptionStatus, tierId } = req.body as {
        name?: string;
        email?: string;
        password?: string;
        role?: 'admin' | 'trader';
        subscriptionStatus?: 'active' | 'pending_payment';
        tierId?: string;
      };
      if (!name?.trim() || !email?.trim() || !password || password.length < 6) {
        res.status(400).json({ error: 'Name, email, and password (min 6 chars) are required.' });
        return;
      }
      const cleanEmail = email.trim().toLowerCase();
      const exists = db.prepare(`SELECT id FROM users WHERE email = ?`).get(cleanEmail);
      if (exists) {
        res.status(409).json({ error: 'User with this email already exists.' });
        return;
      }

      const id = `usr_${crypto.randomUUID()}`;
      const hash = hashPassword(password);
      const now = new Date();
      const status = role === 'admin' ? 'active' : subscriptionStatus === 'active' ? 'active' : 'pending_payment';
      let expiresAt: string | null = null;
      if (status === 'active' && tierId) {
        const tier = db.prepare(`SELECT duration_days FROM subscription_tiers WHERE id = ?`).get(tierId) as
          | { duration_days: number }
          | undefined;
        const days = tier?.duration_days || 30;
        expiresAt = new Date(now.getTime() + days * 86_400_000).toISOString();
      }

      await enqueueDb(() => {
        db.prepare(
          `INSERT INTO users (id, email, name, password_hash, role, auth_provider, subscription_status, subscription_tier_id, subscription_expires_at, auto_renew, added_by_admin_id, created_at)
           VALUES (?, ?, ?, ?, ?, 'password', ?, ?, ?, 1, ?, ?)`
        ).run(
          id,
          cleanEmail,
          name.trim(),
          hash,
          role === 'admin' ? 'admin' : 'trader',
          status,
          tierId || null,
          expiresAt,
          req.user!.id,
          now.toISOString()
        );
        createNotification(
          id,
          'admin',
          'Software Account Provisioned',
          status === 'active'
            ? 'Your QuantBridge MT5 account is active and ready for broker connection.'
            : 'Your account was created by an administrator. Please settle the subscription fee via USDT or BTC to begin trading.'
        );
        logAudit(req.user!.id, 'ADMIN_ADD_USER', 'user', id, `Added ${cleanEmail} (${status})`);
      });

      const created = loadUserById(id);
      res.status(201).json({ user: created });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create user.' });
    }
  });

  app.patch('/api/admin/users/:id', requireAuth, requireAdmin, async (req: AuthedRequest, res) => {
    const target = db.prepare(`SELECT * FROM users WHERE id = ?`).get(req.params.id) as { id: string; email: string } | undefined;
    if (!target) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }
    const { role, subscription_status, is_suspended, subscription_tier_id, extendDays } = req.body as {
      role?: 'admin' | 'trader';
      subscription_status?: 'active' | 'pending_payment' | 'expired';
      is_suspended?: number;
      subscription_tier_id?: string;
      extendDays?: number;
    };

    await enqueueDb(() => {
      if (role === 'admin' || role === 'trader') {
        db.prepare(`UPDATE users SET role = ? WHERE id = ?`).run(role, target.id);
      }
      if (subscription_status) {
        const exp =
          subscription_status === 'active'
            ? new Date(Date.now() + (extendDays || 30) * 86_400_000).toISOString()
            : null;
        db.prepare(`UPDATE users SET subscription_status = ?, subscription_expires_at = COALESCE(?, subscription_expires_at) WHERE id = ?`).run(
          subscription_status,
          exp,
          target.id
        );
      }
      if (typeof is_suspended === 'number') {
        db.prepare(`UPDATE users SET is_suspended = ? WHERE id = ?`).run(is_suspended ? 1 : 0, target.id);
      }
      if (subscription_tier_id) {
        db.prepare(`UPDATE users SET subscription_tier_id = ? WHERE id = ?`).run(subscription_tier_id, target.id);
      }
      const notif = createNotification(
        target.id,
        'admin',
        'Account Updated by Administrator',
        `Your subscription or role configuration has been updated.`
      );
      emitToUser(target.id, 'notification', notif);
      logAudit(req.user!.id, 'ADMIN_UPDATE_USER', 'user', target.id, `Updated ${target.email}`);
    });

    res.json({ user: loadUserById(target.id) });
  });

  // Admin Subscription Tiers Management
  app.get('/api/admin/tiers', requireAuth, requireAdmin, (_req, res) => {
    res.json({ tiers: db.prepare(`SELECT * FROM subscription_tiers ORDER BY price_usd ASC`).all() });
  });

  app.post('/api/admin/tiers', requireAuth, requireAdmin, async (req: AuthedRequest, res) => {
    const { name, timeframe, duration_days, price_usd, max_bots, max_mt5_accounts, description } = req.body as {
      name?: string;
      timeframe?: 'monthly' | 'quarterly' | 'yearly';
      duration_days?: number;
      price_usd?: number;
      max_bots?: number;
      max_mt5_accounts?: number;
      description?: string;
    };
    if (!name?.trim() || !timeframe || !price_usd) {
      res.status(400).json({ error: 'Tier name, timeframe, and USD fee are required.' });
      return;
    }
    const id = `tier_${crypto.randomUUID().slice(0, 8)}`;
    const days = duration_days || (timeframe === 'yearly' ? 365 : timeframe === 'quarterly' ? 90 : 30);
    await enqueueDb(() => {
      db.prepare(
        `INSERT INTO subscription_tiers (id, name, timeframe, duration_days, price_usd, max_bots, max_mt5_accounts, description, features_json, is_active, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
      ).run(
        id,
        name.trim(),
        timeframe,
        days,
        Number(price_usd),
        Number(max_bots) || 10,
        Number(max_mt5_accounts) || 3,
        description?.trim() || 'Full algorithmic execution and backtesting tier.',
        JSON.stringify([`${max_bots || 10} Algorithmic Bots`, `${max_mt5_accounts || 3} MT5 Connections`, 'Real-Time Order Matching']),
        new Date().toISOString()
      );
      logAudit(req.user!.id, 'CREATE_TIER', 'subscription_tier', id, `${name} ($${price_usd})`);
    });
    res.status(201).json({ tier: db.prepare(`SELECT * FROM subscription_tiers WHERE id = ?`).get(id) });
  });

  app.patch('/api/admin/tiers/:id', requireAuth, requireAdmin, async (req: AuthedRequest, res) => {
    const { name, price_usd, duration_days, max_bots, max_mt5_accounts, is_active, description } = req.body as {
      name?: string;
      price_usd?: number;
      duration_days?: number;
      max_bots?: number;
      max_mt5_accounts?: number;
      is_active?: number;
      description?: string;
    };
    await enqueueDb(() => {
      db.prepare(
        `UPDATE subscription_tiers
         SET name = COALESCE(?, name),
             price_usd = COALESCE(?, price_usd),
             duration_days = COALESCE(?, duration_days),
             max_bots = COALESCE(?, max_bots),
             max_mt5_accounts = COALESCE(?, max_mt5_accounts),
             is_active = COALESCE(?, is_active),
             description = COALESCE(?, description),
             updated_at = ?
         WHERE id = ?`
      ).run(
        name ?? null,
        price_usd !== undefined ? Number(price_usd) : null,
        duration_days !== undefined ? Number(duration_days) : null,
        max_bots !== undefined ? Number(max_bots) : null,
        max_mt5_accounts !== undefined ? Number(max_mt5_accounts) : null,
        is_active !== undefined ? Number(is_active) : null,
        description ?? null,
        new Date().toISOString(),
        req.params.id
      );
      logAudit(req.user!.id, 'UPDATE_TIER', 'subscription_tier', String(req.params.id), `Updated tier pricing/limits`);
    });
    res.json({ tier: db.prepare(`SELECT * FROM subscription_tiers WHERE id = ?`).get(req.params.id) });
  });

  // Admin Crypto Wallets Management (USDT & BTC Addresses / Networks)
  app.get('/api/admin/wallets', requireAuth, requireAdmin, (_req, res) => {
    res.json({ wallets: db.prepare(`SELECT * FROM crypto_wallets ORDER BY asset ASC, updated_at DESC`).all() });
  });

  app.post('/api/admin/wallets', requireAuth, requireAdmin, async (req: AuthedRequest, res) => {
    const { asset, network, address, label } = req.body as {
      asset?: 'USDT' | 'BTC';
      network?: string;
      address?: string;
      label?: string;
    };
    if ((asset !== 'USDT' && asset !== 'BTC') || !network?.trim() || !address?.trim()) {
      res.status(400).json({ error: 'Asset (USDT or BTC), network, and deposit address are required.' });
      return;
    }
    const id = `wal_${crypto.randomUUID().slice(0, 8)}`;
    await enqueueDb(() => {
      db.prepare(
        `INSERT INTO crypto_wallets (id, asset, network, address, label, is_active, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?)`
      ).run(id, asset, network.trim(), address.trim(), label?.trim() || `${asset} (${network.trim()})`, new Date().toISOString());
      logAudit(req.user!.id, 'ADD_CRYPTO_WALLET', 'crypto_wallet', id, `${asset} ${network}`);
    });
    res.status(201).json({ wallet: db.prepare(`SELECT * FROM crypto_wallets WHERE id = ?`).get(id) });
  });

  app.patch('/api/admin/wallets/:id', requireAuth, requireAdmin, async (req: AuthedRequest, res) => {
    const { address, network, label, is_active } = req.body as {
      address?: string;
      network?: string;
      label?: string;
      is_active?: number;
    };
    await enqueueDb(() => {
      db.prepare(
        `UPDATE crypto_wallets
         SET address = COALESCE(?, address),
             network = COALESCE(?, network),
             label = COALESCE(?, label),
             is_active = COALESCE(?, is_active),
             updated_at = ?
         WHERE id = ?`
      ).run(
        address?.trim() ?? null,
        network?.trim() ?? null,
        label?.trim() ?? null,
        is_active !== undefined ? Number(is_active) : null,
        new Date().toISOString(),
        req.params.id
      );
      logAudit(req.user!.id, 'UPDATE_CRYPTO_WALLET', 'crypto_wallet', String(req.params.id), `Updated wallet config`);
    });
    res.json({ wallet: db.prepare(`SELECT * FROM crypto_wallets WHERE id = ?`).get(req.params.id) });
  });

  app.delete('/api/admin/wallets/:id', requireAuth, requireAdmin, async (req: AuthedRequest, res) => {
    await enqueueDb(() => {
      db.prepare(`DELETE FROM crypto_wallets WHERE id = ?`).run(req.params.id);
      logAudit(req.user!.id, 'DELETE_CRYPTO_WALLET', 'crypto_wallet', String(req.params.id), 'Removed crypto wallet');
    });
    res.json({ ok: true });
  });

  // Admin Crypto Payments Verification
  app.get('/api/admin/payments', requireAuth, requireAdmin, (_req, res) => {
    const payments = db
      .prepare(
        `SELECT p.*, u.email as user_email, u.name as user_name, t.name as tier_name, t.duration_days, t.timeframe
         FROM crypto_payments p
         JOIN users u ON u.id = p.user_id
         JOIN subscription_tiers t ON t.id = p.tier_id
         ORDER BY CASE WHEN p.status = 'pending' THEN 0 ELSE 1 END, p.created_at DESC`
      )
      .all();
    res.json({ payments });
  });

  app.post('/api/admin/payments/:id/review', requireAuth, requireAdmin, async (req: AuthedRequest, res) => {
    const { decision, notes } = req.body as { decision?: 'confirmed' | 'rejected'; notes?: string };
    if (decision !== 'confirmed' && decision !== 'rejected') {
      res.status(400).json({ error: 'Decision must be confirmed or rejected.' });
      return;
    }

    const pay = db
      .prepare(
        `SELECT p.*, t.duration_days, t.name as tier_name FROM crypto_payments p JOIN subscription_tiers t ON t.id = p.tier_id WHERE p.id = ?`
      )
      .get(req.params.id) as
      | {
          id: string;
          user_id: string;
          tier_id: string;
          asset: string;
          amount_crypto: number;
          status: string;
          duration_days: number;
          tier_name: string;
        }
      | undefined;

    if (!pay) {
      res.status(404).json({ error: 'Payment record not found.' });
      return;
    }

    const now = new Date();
    await enqueueDb(() => {
      db.prepare(`UPDATE crypto_payments SET status = ?, notes = ?, reviewed_by = ?, confirmed_at = ? WHERE id = ?`).run(
        decision,
        notes?.trim() || null,
        req.user!.id,
        now.toISOString(),
        pay.id
      );

      if (decision === 'confirmed') {
        const expiresAt = new Date(now.getTime() + pay.duration_days * 86_400_000).toISOString();
        db.prepare(
          `UPDATE users SET subscription_status = 'active', subscription_tier_id = ?, subscription_expires_at = ? WHERE id = ?`
        ).run(pay.tier_id, expiresAt, pay.user_id);

        const notif = createNotification(
          pay.user_id,
          'payment',
          'Subscription Activated!',
          `Your ${pay.amount_crypto} ${pay.asset} payment for ${pay.tier_name} was confirmed. Algorithmic trading & backtesting unlocked.`
        );
        emitToUser(pay.user_id, 'notification', notif);
        emitToUser(pay.user_id, 'subscription_updated', { status: 'active', expiresAt });
      } else {
        const notif = createNotification(
          pay.user_id,
          'payment',
          'Payment Verification Declined',
          `Your ${pay.asset} payment (${notes || 'TxID could not be verified on-chain'}) was declined.`
        );
        emitToUser(pay.user_id, 'notification', notif);
      }
      logAudit(req.user!.id, `PAYMENT_${decision.toUpperCase()}`, 'crypto_payment', pay.id, `User ${pay.user_id}`);
    });

    res.json({ ok: true, status: decision });
  });

  // Admin Delegated Wallet Management (Only accounts where user explicitly granted Admin access!)
  app.get('/api/admin/delegated-accounts', requireAuth, requireAdmin, (_req, res) => {
    const accounts = db
      .prepare(
        `SELECT a.id, a.user_id, a.broker_name, a.server, a.login, a.bridge_mode, a.balance, a.equity, a.margin, a.free_margin, a.leverage, a.currency, a.connection_status, a.admin_managed_granted, a.admin_granted_at, a.last_sync_at,
                u.name as owner_name, u.email as owner_email
         FROM mt5_accounts a
         JOIN users u ON u.id = a.user_id
         WHERE a.admin_managed_granted = 1
         ORDER BY a.admin_granted_at DESC`
      )
      .all();

    const openTrades = db
      .prepare(
        `SELECT t.*, a.broker_name, a.login as account_login, u.email as owner_email
         FROM trades t
         JOIN mt5_accounts a ON a.id = t.mt5_account_id
         JOIN users u ON u.id = t.user_id
         WHERE a.admin_managed_granted = 1 AND t.status = 'OPEN'
         ORDER BY t.opened_at DESC`
      )
      .all();

    const bots = db
      .prepare(
        `SELECT b.*, a.broker_name, u.email as owner_email
         FROM bot_configs b
         JOIN mt5_accounts a ON a.id = b.mt5_account_id
         JOIN users u ON u.id = b.user_id
         WHERE a.admin_managed_granted = 1
         ORDER BY b.created_at DESC`
      )
      .all();

    res.json({ accounts, openTrades, bots });
  });
}
