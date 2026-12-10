import zlib from 'zlib';
import type { Request, Response, NextFunction } from 'express';
import { db } from './db';
import { decryptSecret, encryptSecret, extractTokenFromRequest, verifySessionToken } from './security';

interface VaultPayload {
  v: 1;
  ts: number;
  uid: string;
  user?: Record<string, unknown>;
  accounts?: Array<Record<string, unknown>>;
  bots?: Array<Record<string, unknown>>;
  trades?: Array<Record<string, unknown>>;
  tiers?: Array<Record<string, unknown>>;
  wallets?: Array<Record<string, unknown>>;
}

const lastStateTsByUser = new Map<string, number>();

export function markUserStateUpdated(userId: string, ts = Date.now()): void {
  const prev = lastStateTsByUser.get(userId) || 0;
  if (ts > prev) {
    lastStateTsByUser.set(userId, ts);
  }
}

export function exportEncryptedUserVault(userId: string): string | null {
  try {
    const user = db.prepare(`SELECT * FROM users WHERE id = ?`).get(userId) as Record<string, unknown> | undefined;
    if (!user) return null;

    const accounts = db
      .prepare(`SELECT * FROM mt5_accounts WHERE user_id = ? ORDER BY created_at DESC LIMIT 12`)
      .all(userId) as Array<Record<string, unknown>>;

    const bots = db
      .prepare(`SELECT * FROM bot_configs WHERE user_id = ? ORDER BY created_at DESC LIMIT 25`)
      .all(userId) as Array<Record<string, unknown>>;

    const trades = db
      .prepare(`SELECT * FROM trades WHERE user_id = ? ORDER BY opened_at DESC LIMIT 50`)
      .all(userId) as Array<Record<string, unknown>>;

    const tiers = db.prepare(`SELECT * FROM subscription_tiers`).all() as Array<Record<string, unknown>>;
    const wallets = db.prepare(`SELECT * FROM crypto_wallets`).all() as Array<Record<string, unknown>>;

    const ts = Math.max(Date.now(), (lastStateTsByUser.get(userId) || 0) + 1);
    lastStateTsByUser.set(userId, ts);

    const payload: VaultPayload = {
      v: 1,
      ts,
      uid: userId,
      user,
      accounts,
      bots,
      trades,
      tiers,
      wallets,
    };

    const deflated = zlib.deflateRawSync(Buffer.from(JSON.stringify(payload), 'utf8')).toString('base64url');
    const encrypted = encryptSecret(deflated);
    if (encrypted.length > 28_000) {
      // Trim trades if vault approaches header limits
      payload.trades = trades.slice(0, 15);
      const compact = zlib.deflateRawSync(Buffer.from(JSON.stringify(payload), 'utf8')).toString('base64url');
      const compactEnc = encryptSecret(compact);
      return compactEnc.length <= 28_000 ? compactEnc : null;
    }
    return encrypted;
  } catch {
    return null;
  }
}

export function hydrateUserFromEncryptedVault(vaultToken: string, expectedUserId?: string): boolean {
  if (!vaultToken) return false;
  try {
    const deflatedB64 = decryptSecret(vaultToken);
    if (!deflatedB64) return false;
    const rawJson = zlib.inflateRawSync(Buffer.from(deflatedB64, 'base64url')).toString('utf8');
    const payload = JSON.parse(rawJson) as VaultPayload;
    if (!payload || payload.v !== 1 || !payload.uid) return false;
    if (expectedUserId && payload.uid !== expectedUserId) return false;

    const currentTs = lastStateTsByUser.get(payload.uid) || 0;
    const userExists = Boolean(db.prepare(`SELECT id FROM users WHERE id = ?`).get(payload.uid));
    if (userExists && payload.ts <= currentTs) {
      return false;
    }

    const applyTx = db.transaction(() => {
      if (payload.user) {
        const u = payload.user;
        db.prepare(
          `INSERT INTO users (
            id, email, name, password_hash, role, auth_provider, avatar_url,
            subscription_status, subscription_tier_id, subscription_expires_at,
            auto_renew, is_suspended, added_by_admin_id, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            name = excluded.name,
            role = excluded.role,
            avatar_url = excluded.avatar_url,
            subscription_status = excluded.subscription_status,
            subscription_tier_id = excluded.subscription_tier_id,
            subscription_expires_at = excluded.subscription_expires_at,
            auto_renew = excluded.auto_renew,
            is_suspended = excluded.is_suspended`
        ).run(
          u.id,
          u.email,
          u.name,
          u.password_hash ?? null,
          u.role ?? 'trader',
          u.auth_provider ?? 'password',
          u.avatar_url ?? null,
          u.subscription_status ?? 'pending_payment',
          u.subscription_tier_id ?? null,
          u.subscription_expires_at ?? null,
          u.auto_renew ?? 1,
          u.is_suspended ?? 0,
          u.added_by_admin_id ?? null,
          u.created_at ?? new Date().toISOString()
        );
      }

      for (const acc of payload.accounts || []) {
        db.prepare(
          `INSERT INTO mt5_accounts (
            id, user_id, broker_name, server, login, bridge_mode, metaapi_account_id,
            encrypted_credentials, balance, equity, margin, free_margin, leverage, currency,
            connection_status, admin_managed_granted, admin_granted_at, symbols_json, last_sync_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            balance = excluded.balance,
            equity = excluded.equity,
            margin = excluded.margin,
            free_margin = excluded.free_margin,
            connection_status = excluded.connection_status,
            admin_managed_granted = excluded.admin_managed_granted,
            admin_granted_at = excluded.admin_granted_at,
            symbols_json = excluded.symbols_json,
            last_sync_at = excluded.last_sync_at`
        ).run(
          acc.id,
          acc.user_id,
          acc.broker_name,
          acc.server,
          acc.login,
          acc.bridge_mode ?? 'mt5_bridge',
          acc.metaapi_account_id ?? null,
          acc.encrypted_credentials ?? null,
          acc.balance ?? 0,
          acc.equity ?? 0,
          acc.margin ?? 0,
          acc.free_margin ?? 0,
          acc.leverage ?? 100,
          acc.currency ?? 'USD',
          acc.connection_status ?? 'connected',
          acc.admin_managed_granted ?? 0,
          acc.admin_granted_at ?? null,
          acc.symbols_json ?? '[]',
          acc.last_sync_at ?? new Date().toISOString(),
          acc.created_at ?? new Date().toISOString()
        );
      }

      for (const bot of payload.bots || []) {
        db.prepare(
          `INSERT INTO bot_configs (
            id, user_id, mt5_account_id, symbol, strategy_id, is_enabled, is_global,
            risk_percent, lot_size, stop_loss_pips, take_profit_pips, max_open_trades,
            timeframe, last_signal, last_run_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            is_enabled = excluded.is_enabled,
            is_global = excluded.is_global,
            strategy_id = excluded.strategy_id,
            last_signal = excluded.last_signal,
            last_run_at = excluded.last_run_at`
        ).run(
          bot.id,
          bot.user_id,
          bot.mt5_account_id,
          bot.symbol,
          bot.strategy_id ?? 'auto_ai',
          bot.is_enabled ?? 0,
          bot.is_global ?? 0,
          bot.risk_percent ?? 1,
          bot.lot_size ?? 0.01,
          bot.stop_loss_pips ?? 25,
          bot.take_profit_pips ?? 50,
          bot.max_open_trades ?? 3,
          bot.timeframe ?? 'Adaptive',
          bot.last_signal ?? null,
          bot.last_run_at ?? null,
          bot.created_at ?? new Date().toISOString()
        );
      }

      for (const tr of payload.trades || []) {
        db.prepare(
          `INSERT INTO trades (
            id, user_id, mt5_account_id, bot_id, ticket_id, symbol, side, volume,
            open_price, current_price, close_price, sl, tp, profit, commission, swap,
            strategy_id, signal_reason, status, opened_at, closed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            current_price = excluded.current_price,
            close_price = excluded.close_price,
            profit = excluded.profit,
            status = excluded.status,
            closed_at = excluded.closed_at`
        ).run(
          tr.id,
          tr.user_id,
          tr.mt5_account_id,
          tr.bot_id ?? null,
          tr.ticket_id,
          tr.symbol,
          tr.side,
          tr.volume,
          tr.open_price,
          tr.current_price,
          tr.close_price ?? null,
          tr.sl ?? null,
          tr.tp ?? null,
          tr.profit ?? 0,
          tr.commission ?? 0,
          tr.swap ?? 0,
          tr.strategy_id ?? 'manual',
          tr.signal_reason ?? null,
          tr.status ?? 'OPEN',
          tr.opened_at ?? new Date().toISOString(),
          tr.closed_at ?? null
        );
      }

      for (const tier of payload.tiers || []) {
        db.prepare(
          `INSERT OR IGNORE INTO subscription_tiers (
            id, name, timeframe, duration_days, price_usd, max_bots, max_mt5_accounts,
            description, features_json, is_active, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          tier.id,
          tier.name,
          tier.timeframe,
          tier.duration_days,
          tier.price_usd,
          tier.max_bots,
          tier.max_mt5_accounts,
          tier.description,
          tier.features_json,
          tier.is_active ?? 1,
          tier.updated_at ?? new Date().toISOString()
        );
      }

      for (const w of payload.wallets || []) {
        db.prepare(
          `INSERT OR IGNORE INTO crypto_wallets (
            id, asset, network, address, label, is_active, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(w.id, w.asset, w.network, w.address, w.label, w.is_active ?? 1, w.updated_at ?? new Date().toISOString());
      }
    });

    applyTx();
    lastStateTsByUser.set(payload.uid, payload.ts);
    return true;
  } catch {
    return false;
  }
}

export function serverlessVaultMiddleware(req: Request, res: Response, next: NextFunction): void {
  const vaultHeader = req.headers['x-qb-vault'];
  if (typeof vaultHeader === 'string' && vaultHeader.trim()) {
    const token = extractTokenFromRequest(req);
    const decoded = token ? verifySessionToken(token) : null;
    hydrateUserFromEncryptedVault(vaultHeader.trim(), decoded?.uid);
  }

  const origJson = res.json.bind(res);
  res.json = ((body: unknown) => {
    try {
      const authedReq = req as Request & { user?: { id: string } };
      let targetUid = authedReq.user?.id;
      if (!targetUid && body && typeof body === 'object') {
        const maybeUser = (body as { user?: { id?: unknown } }).user;
        if (maybeUser && typeof maybeUser.id === 'string') {
          targetUid = maybeUser.id;
        }
      }
      if (targetUid && res.statusCode >= 200 && res.statusCode < 300) {
        const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method);
        if (isMutation || req.path === '/api/auth/me' || req.path === '/api/trades' || req.path === '/api/mt5/accounts') {
          const encryptedVault = exportEncryptedUserVault(targetUid);
          if (encryptedVault) {
            res.setHeader('X-QB-Vault', encryptedVault);
          }
        }
      }
    } catch {
      // Never block JSON responses on vault serialization
    }
    return origJson(body);
  }) as typeof res.json;

  next();
}
