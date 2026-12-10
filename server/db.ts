import { createRequire } from 'module';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import {
  captureDeletesBeforeRun,
  flushSupabaseSync,
  hydrateFromSupabase,
  isSupabaseConfigured,
  seedAllTablesToSupabaseIfEmpty,
  trackSqliteMutation,
} from './supabaseStore';

function getRuntimeRequire(): NodeRequire {
  if (typeof require === 'function') {
    return require;
  }
  return createRequire(path.resolve(process.cwd(), 'package.json'));
}

export interface SqliteStatementLike {
  run: (...params: unknown[]) => unknown;
  get: (...params: unknown[]) => unknown;
  all: (...params: unknown[]) => unknown[];
}

export interface SqliteDatabaseLike {
  exec: (sql: string) => void;
  pragma: (pragmaSql: string) => unknown;
  prepare: (sql: string) => SqliteStatementLike;
  transaction: <T extends (...args: never[]) => unknown>(fn: T) => T;
}

function resolveDataDir(): string {
  if (process.env.VERCEL === '1') {
    const tmpDir = path.join(os.tmpdir(), 'quantbridge-data');
    if (!fs.existsSync(tmpDir)) {
      fs.mkdirSync(tmpDir, { recursive: true });
    }
    return tmpDir;
  }
  const localDir = path.resolve(process.cwd(), 'data');
  try {
    if (!fs.existsSync(localDir)) {
      fs.mkdirSync(localDir, { recursive: true });
    }
    fs.accessSync(localDir, fs.constants.W_OK);
    return localDir;
  } catch {
    const tmpDir = path.join(os.tmpdir(), 'quantbridge-data');
    if (!fs.existsSync(tmpDir)) {
      fs.mkdirSync(tmpDir, { recursive: true });
    }
    return tmpDir;
  }
}

function normalizeRow(row: unknown): unknown {
  if (!row || typeof row !== 'object') return row;
  return { ...(row as Record<string, unknown>) };
}

function createBuiltinNodeSqliteAdapter(dbFilePath: string): SqliteDatabaseLike {
  const req = getRuntimeRequire();
  const { DatabaseSync } = req('node:sqlite') as {
    DatabaseSync: new (path: string) => {
      exec: (sql: string) => void;
      prepare: (sql: string) => {
        run: (...params: unknown[]) => unknown;
        get: (...params: unknown[]) => unknown;
        all: (...params: unknown[]) => unknown[];
      };
    };
  };
  const raw = new DatabaseSync(dbFilePath);

  return {
    exec(sql: string) {
      raw.exec(sql);
    },
    pragma(pragmaSql: string) {
      try {
        raw.exec(`PRAGMA ${pragmaSql}`);
      } catch {
        // ignore unsupported pragma on serverless tmp
      }
      return undefined;
    },
    prepare(sql: string) {
      const stmt = raw.prepare(sql);
      return {
        run(...params: unknown[]) {
          const clean = params.map((p) => (p === undefined ? null : p));
          return stmt.run(...clean);
        },
        get(...params: unknown[]) {
          const clean = params.map((p) => (p === undefined ? null : p));
          return normalizeRow(stmt.get(...clean));
        },
        all(...params: unknown[]) {
          const clean = params.map((p) => (p === undefined ? null : p));
          return stmt.all(...clean).map(normalizeRow);
        },
      };
    },
    transaction<T extends (...args: never[]) => unknown>(fn: T): T {
      return ((...args: Parameters<T>) => {
        raw.exec('BEGIN IMMEDIATE');
        try {
          const result = fn(...args);
          raw.exec('COMMIT');
          return result;
        } catch (err) {
          try {
            raw.exec('ROLLBACK');
          } catch {
            // ignore rollback errors
          }
          throw err;
        }
      }) as T;
    },
  };
}

async function createSqlJsInlineAdapter(dbFilePath: string): Promise<SqliteDatabaseLike> {
  const initSqlJs = (typeof require === 'function'
    ? require('sql.js/dist/sql-wasm-inline.js')
    : getRuntimeRequire()('sql.js/dist/sql-wasm-inline.js')) as () => Promise<{
    Database: new (data?: Uint8Array) => {
      run: (sql: string, params?: unknown[]) => void;
      exec: (sql: string) => unknown[];
      prepare: (sql: string) => {
        run: (params?: unknown[]) => void;
        bind: (params?: unknown[]) => boolean;
        step: () => boolean;
        getAsObject: () => Record<string, unknown>;
        free: () => void;
      };
      export: () => Uint8Array;
    };
  }>;
  const SQL = await initSqlJs();
  let initialBytes: Uint8Array | undefined;
  try {
    if (fs.existsSync(dbFilePath)) {
      initialBytes = new Uint8Array(fs.readFileSync(dbFilePath));
    }
  } catch {
    initialBytes = undefined;
  }
  const raw = initialBytes ? new SQL.Database(initialBytes) : new SQL.Database();
  let inTx = false;

  const persist = () => {
    if (inTx) return;
    try {
      const data = raw.export();
      fs.writeFileSync(dbFilePath, Buffer.from(data));
    } catch {
      // Ignore disk write failure on read-only paths
    }
  };

  return {
    exec(sql: string) {
      raw.exec(sql);
      persist();
    },
    pragma(pragmaSql: string) {
      try {
        raw.exec(`PRAGMA ${pragmaSql}`);
      } catch {
        // ignore unsupported pragma
      }
      return undefined;
    },
    prepare(sql: string) {
      return {
        run(...params: unknown[]) {
          const clean = params.map((p) => (p === undefined ? null : p));
          const stmt = raw.prepare(sql);
          try {
            stmt.run(clean);
          } finally {
            stmt.free();
          }
          persist();
          return { changes: 1 };
        },
        get(...params: unknown[]) {
          const clean = params.map((p) => (p === undefined ? null : p));
          const stmt = raw.prepare(sql);
          try {
            if (clean.length > 0) stmt.bind(clean);
            if (!stmt.step()) return undefined;
            return stmt.getAsObject();
          } finally {
            stmt.free();
          }
        },
        all(...params: unknown[]) {
          const clean = params.map((p) => (p === undefined ? null : p));
          const stmt = raw.prepare(sql);
          try {
            if (clean.length > 0) stmt.bind(clean);
            const rows: unknown[] = [];
            while (stmt.step()) {
              rows.push(stmt.getAsObject());
            }
            return rows;
          } finally {
            stmt.free();
          }
        },
      };
    },
    transaction<T extends (...args: never[]) => unknown>(fn: T): T {
      return ((...args: Parameters<T>) => {
        inTx = true;
        raw.exec('BEGIN');
        try {
          const result = fn(...args);
          raw.exec('COMMIT');
          inTx = false;
          persist();
          return result;
        } catch (err) {
          inTx = false;
          try {
            raw.exec('ROLLBACK');
          } catch {
            // ignore rollback errors
          }
          throw err;
        }
      }) as T;
    },
  };
}

let activeDb: SqliteDatabaseLike | null = null;
let openPromise: Promise<SqliteDatabaseLike> | null = null;
let initDone = false;

async function openSqliteAtPath(dbPath: string): Promise<SqliteDatabaseLike> {
  let instance: SqliteDatabaseLike | null = null;
  if (process.env.VERCEL === '1') {
    instance = await createSqlJsInlineAdapter(dbPath);
  } else {
    const req = getRuntimeRequire();
    try {
      const BetterSqlite3 = req('better-sqlite3') as new (file: string) => SqliteDatabaseLike;
      instance = new BetterSqlite3(dbPath);
    } catch {
      try {
        instance = createBuiltinNodeSqliteAdapter(dbPath);
      } catch {
        instance = await createSqlJsInlineAdapter(dbPath);
      }
    }
  }

  try {
    instance.pragma('journal_mode = WAL');
    instance.pragma('synchronous = NORMAL');
    instance.pragma('foreign_keys = ON');
    instance.pragma('busy_timeout = 5000');
  } catch {
    // Continue gracefully if pragma is restricted
  }
  return instance;
}

function resetCorruptSqliteFiles(dbPath: string): void {
  const stamp = Date.now();
  for (const suffix of ['', '-wal', '-shm']) {
    const target = `${dbPath}${suffix}`;
    try {
      if (fs.existsSync(target)) {
        if (suffix === '') {
          fs.renameSync(target, `${target}.corrupt-${stamp}`);
        } else {
          fs.unlinkSync(target);
        }
      }
    } catch {
      try {
        if (fs.existsSync(target)) fs.unlinkSync(target);
      } catch {
        // ignore cleanup error
      }
    }
  }
}

async function ensureDbOpen(): Promise<SqliteDatabaseLike> {
  if (activeDb) return activeDb;
  if (!openPromise) {
    openPromise = (async () => {
      const dataDir = resolveDataDir();
      const dbPath = path.join(dataDir, 'quantbridge.sqlite');
      let instance: SqliteDatabaseLike;
      try {
        instance = await openSqliteAtPath(dbPath);
        instance.prepare(`SELECT name FROM sqlite_master LIMIT 1`).get();
        const integrity = instance.prepare(`PRAGMA integrity_check(1)`).get() as Record<string, unknown> | undefined;
        const firstVal = integrity ? Object.values(integrity)[0] : undefined;
        const integrityVal = firstVal !== undefined ? String(firstVal).toLowerCase() : 'ok';
        if (integrityVal !== 'ok') {
          throw new Error(`SQLite integrity check failed: database disk image is malformed (${integrityVal})`);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message.toLowerCase() : '';
        if (msg.includes('malformed') || msg.includes('corrupt') || msg.includes('not a database')) {
          console.warn('[QuantBridge DB] Detected corrupted SQLite database file; resetting cleanly.');
          resetCorruptSqliteFiles(dbPath);
          instance = await openSqliteAtPath(dbPath);
        } else {
          throw err;
        }
      }

      activeDb = instance;
      return instance;
    })();
  }
  return openPromise;
}

function getActiveDbSync(): SqliteDatabaseLike {
  if (!activeDb) {
    throw new Error('Database not yet initialized. Call await initDatabase() first.');
  }
  return activeDb;
}

export const db: SqliteDatabaseLike = {
  exec(sql: string) {
    return getActiveDbSync().exec(sql);
  },
  pragma(pragmaSql: string) {
    return getActiveDbSync().pragma(pragmaSql);
  },
  prepare(sql: string) {
    const raw = getActiveDbSync();
    const stmt = raw.prepare(sql);
    return {
      run(...params: unknown[]) {
        captureDeletesBeforeRun(raw, sql, params);
        const res = stmt.run(...params);
        trackSqliteMutation(sql);
        return res;
      },
      get(...params: unknown[]) {
        return stmt.get(...params);
      },
      all(...params: unknown[]) {
        return stmt.all(...params);
      },
    };
  },
  transaction<T extends (...args: never[]) => unknown>(fn: T): T {
    return ((...args: Parameters<T>) => getActiveDbSync().transaction(fn)(...args)) as T;
  },
};

export async function syncSupabaseRead(force = false): Promise<void> {
  if (!isSupabaseConfigured()) return;
  const conn = await ensureDbOpen();
  await hydrateFromSupabase(conn, force);
}

export async function syncSupabaseWrite(): Promise<void> {
  if (!isSupabaseConfigured()) return;
  const conn = await ensureDbOpen();
  await flushSupabaseSync(conn);
}

// Non-blocking async queue wrapper so DB operations serialize safely and yield to the event loop
let dbQueue: Promise<unknown> = Promise.resolve();

export function enqueueDb<T>(task: () => T): Promise<T> {
  const run = dbQueue.then(
    () =>
      new Promise<T>((resolve, reject) => {
        setImmediate(() => {
          try {
            const result = task();
            if (isSupabaseConfigured()) {
              void syncSupabaseWrite()
                .then(() => resolve(result))
                .catch(() => resolve(result));
            } else {
              resolve(result);
            }
          } catch (err) {
            reject(err);
          }
        });
      })
  );
  dbQueue = run.catch(() => undefined);
  return run;
}

const SCHEMA_SQL = `
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      password_hash TEXT,
      role TEXT NOT NULL DEFAULT 'trader' CHECK (role IN ('admin', 'trader')),
      auth_provider TEXT NOT NULL DEFAULT 'password',
      avatar_url TEXT,
      subscription_status TEXT NOT NULL DEFAULT 'pending_payment' CHECK (subscription_status IN ('active', 'pending_payment', 'expired')),
      subscription_tier_id TEXT,
      subscription_expires_at TEXT,
      auto_renew INTEGER NOT NULL DEFAULT 1,
      is_suspended INTEGER NOT NULL DEFAULT 0,
      added_by_admin_id TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS subscription_tiers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      timeframe TEXT NOT NULL CHECK (timeframe IN ('monthly', 'quarterly', 'yearly')),
      duration_days INTEGER NOT NULL,
      price_usd REAL NOT NULL,
      max_bots INTEGER NOT NULL DEFAULT 5,
      max_mt5_accounts INTEGER NOT NULL DEFAULT 2,
      description TEXT NOT NULL,
      features_json TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS crypto_wallets (
      id TEXT PRIMARY KEY,
      asset TEXT NOT NULL CHECK (asset IN ('USDT', 'BTC')),
      network TEXT NOT NULL,
      address TEXT NOT NULL,
      label TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS crypto_payments (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      tier_id TEXT NOT NULL,
      asset TEXT NOT NULL CHECK (asset IN ('USDT', 'BTC')),
      network TEXT NOT NULL,
      deposit_address TEXT NOT NULL,
      amount_usd REAL NOT NULL,
      amount_crypto REAL NOT NULL,
      tx_hash TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'rejected')),
      notes TEXT,
      reviewed_by TEXT,
      created_at TEXT NOT NULL,
      confirmed_at TEXT,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (tier_id) REFERENCES subscription_tiers(id)
    );

    CREATE TABLE IF NOT EXISTS mt5_accounts (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      broker_name TEXT NOT NULL,
      server TEXT NOT NULL,
      login TEXT NOT NULL,
      bridge_mode TEXT NOT NULL DEFAULT 'mt5_bridge' CHECK (bridge_mode IN ('metaapi', 'mt5_bridge')),
      metaapi_account_id TEXT,
      encrypted_credentials TEXT,
      balance REAL NOT NULL DEFAULT 25000,
      equity REAL NOT NULL DEFAULT 25000,
      margin REAL NOT NULL DEFAULT 0,
      free_margin REAL NOT NULL DEFAULT 25000,
      leverage INTEGER NOT NULL DEFAULT 100,
      currency TEXT NOT NULL DEFAULT 'USD',
      connection_status TEXT NOT NULL DEFAULT 'connected' CHECK (connection_status IN ('connected', 'disconnected', 'error')),
      admin_managed_granted INTEGER NOT NULL DEFAULT 0,
      admin_granted_at TEXT,
      symbols_json TEXT NOT NULL,
      last_sync_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS bot_configs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      mt5_account_id TEXT NOT NULL,
      symbol TEXT NOT NULL,
      strategy_id TEXT NOT NULL,
      is_enabled INTEGER NOT NULL DEFAULT 0,
      is_global INTEGER NOT NULL DEFAULT 0,
      risk_percent REAL NOT NULL DEFAULT 1.0,
      lot_size REAL NOT NULL DEFAULT 0.1,
      stop_loss_pips INTEGER NOT NULL DEFAULT 35,
      take_profit_pips INTEGER NOT NULL DEFAULT 75,
      max_open_trades INTEGER NOT NULL DEFAULT 3,
      timeframe TEXT NOT NULL DEFAULT '15m',
      last_signal TEXT,
      last_run_at TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (mt5_account_id) REFERENCES mt5_accounts(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS trades (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      mt5_account_id TEXT NOT NULL,
      bot_id TEXT,
      ticket_id TEXT NOT NULL,
      symbol TEXT NOT NULL,
      side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
      volume REAL NOT NULL,
      open_price REAL NOT NULL,
      current_price REAL NOT NULL,
      close_price REAL,
      sl REAL,
      tp REAL,
      profit REAL NOT NULL DEFAULT 0,
      commission REAL NOT NULL DEFAULT 0,
      swap REAL NOT NULL DEFAULT 0,
      strategy_id TEXT,
      signal_reason TEXT,
      status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED')),
      opened_at TEXT NOT NULL,
      closed_at TEXT,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (mt5_account_id) REFERENCES mt5_accounts(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS backtests (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      symbol TEXT NOT NULL,
      strategy_id TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      days INTEGER NOT NULL,
      initial_capital REAL NOT NULL,
      final_capital REAL NOT NULL,
      total_return_pct REAL NOT NULL,
      win_rate REAL NOT NULL,
      profit_factor REAL NOT NULL,
      sharpe_ratio REAL NOT NULL,
      max_drawdown_pct REAL NOT NULL,
      total_trades INTEGER NOT NULL,
      equity_curve_json TEXT NOT NULL,
      trades_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      category TEXT NOT NULL CHECK (category IN ('trade', 'payment', 'mt5', 'admin', 'security')),
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      actor_user_id TEXT,
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT,
      details TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_trades_user_status ON trades(user_id, status);
    CREATE INDEX IF NOT EXISTS idx_trades_account_status ON trades(mt5_account_id, status);
    CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_bots_enabled ON bot_configs(is_enabled, symbol);
  `;

export async function initDatabase(): Promise<void> {
  let conn = await ensureDbOpen();
  if (initDone) return;
  try {
    conn.exec(SCHEMA_SQL);
  } catch (err) {
    const msg = err instanceof Error ? err.message.toLowerCase() : '';
    if (msg.includes('malformed') || msg.includes('corrupt') || msg.includes('not a database')) {
      console.warn('[QuantBridge DB] SQLite schema initialization hit corruption; rebuilding cleanly.');
      const dataDir = resolveDataDir();
      const dbPath = path.join(dataDir, 'quantbridge.sqlite');
      resetCorruptSqliteFiles(dbPath);
      activeDb = null;
      openPromise = null;
      conn = await ensureDbOpen();
      conn.exec(SCHEMA_SQL);
    } else {
      throw err;
    }
  }
  initDone = true;

  const now = new Date().toISOString();

  // Seed default subscription tiers if empty
  const tierCount = (db.prepare('SELECT COUNT(*) as c FROM subscription_tiers').get() as { c: number }).c;
  if (tierCount === 0) {
    const insertTier = db.prepare(`
      INSERT INTO subscription_tiers (id, name, timeframe, duration_days, price_usd, max_bots, max_mt5_accounts, description, features_json, is_active, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
    `);

    insertTier.run(
      'tier_monthly',
      'Core Algorithmic Monthly',
      'monthly',
      30,
      99,
      5,
      2,
      'Real-time MT5 order matching, multi-symbol bots, and historical strategy backtesting.',
      JSON.stringify([
        '5 Concurrent Algorithmic Bots',
        '2 Connected MT5 Broker Accounts',
        'Real-Time Order Book & Tick Feed',
        'Historical Backtesting Lab',
      ]),
      now
    );

    insertTier.run(
      'tier_quarterly',
      'Quant Desk Quarterly',
      'quarterly',
      90,
      249,
      15,
      5,
      'Expanded multi-asset automation across Forex, Crypto, Metals, and Indices with VCP & HFT engines.',
      JSON.stringify([
        '15 Concurrent Algorithmic Bots',
        '5 Connected MT5 Broker Accounts',
        'All 5 Institutional Strategies',
        'Priority Admin Wallet Delegation',
      ]),
      now
    );

    insertTier.run(
      'tier_yearly',
      'Institutional Prime Yearly',
      'yearly',
      365,
      799,
      50,
      20,
      'Unlimited symbol coverage, automated renewal, full API bridge, and institutional telemetry.',
      JSON.stringify([
        '50 Concurrent Algorithmic Bots',
        '20 Connected MT5 Broker Accounts',
        'Low-Latency Execution Engine',
        'Dedicated Managed Wallet Support',
      ]),
      now
    );
  }

  // Seed default crypto wallets if empty (Admin can customize/add/remove in Admin Console)
  const walletCount = (db.prepare('SELECT COUNT(*) as c FROM crypto_wallets').get() as { c: number }).c;
  if (walletCount === 0) {
    const insertWallet = db.prepare(`
      INSERT INTO crypto_wallets (id, asset, network, address, label, is_active, updated_at)
      VALUES (?, ?, ?, ?, ?, 1, ?)
    `);
    insertWallet.run(
      'wallet_usdt_trc20',
      'USDT',
      'TRC20 (Tron)',
      'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE',
      'Primary Treasury USDT (TRC20)',
      now
    );
    insertWallet.run(
      'wallet_usdt_erc20',
      'USDT',
      'ERC20 (Ethereum)',
      '0x742d35Cc6634C0532925a3b844Bc454e4438f44e',
      'Treasury USDT (ERC20)',
      now
    );
    insertWallet.run(
      'wallet_btc_mainnet',
      'BTC',
      'Bitcoin Mainnet (SegWit)',
      'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh',
      'Treasury Bitcoin Cold Vault',
      now
    );
  }

  if (isSupabaseConfigured()) {
    await hydrateFromSupabase(conn, true);
    await seedAllTablesToSupabaseIfEmpty(conn);
  }
}

export function createNotification(
  userId: string,
  category: 'trade' | 'payment' | 'mt5' | 'admin' | 'security',
  title: string,
  message: string
): { id: string; user_id: string; category: string; title: string; message: string; is_read: number; created_at: string } {
  const id = `notif_${crypto.randomUUID()}`;
  const createdAt = new Date().toISOString();
  db.prepare(
    `INSERT INTO notifications (id, user_id, category, title, message, is_read, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)`
  ).run(id, userId, category, title, message, createdAt);
  return { id, user_id: userId, category, title, message, is_read: 0, created_at: createdAt };
}

export function logAudit(
  actorUserId: string | null,
  action: string,
  targetType: string,
  targetId: string | null,
  details: string
): void {
  const id = `audit_${crypto.randomUUID()}`;
  db.prepare(
    `INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, details, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(id, actorUserId, action, targetType, targetId, details, new Date().toISOString());
}
