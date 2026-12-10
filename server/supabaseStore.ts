import type { SqliteDatabaseLike } from './db';

const TABLE_SYNC_ORDER = [
  'users',
  'subscription_tiers',
  'crypto_wallets',
  'crypto_payments',
  'mt5_accounts',
  'bot_configs',
  'trades',
  'backtests',
  'notifications',
  'audit_logs',
] as const;

type SyncTableName = (typeof TABLE_SYNC_ORDER)[number];

const KNOWN_TABLES = new Set<string>(TABLE_SYNC_ORDER);

const TABLE_COLUMNS: Record<SyncTableName, string[]> = {
  users: [
    'id',
    'email',
    'name',
    'password_hash',
    'role',
    'auth_provider',
    'avatar_url',
    'subscription_status',
    'subscription_tier_id',
    'subscription_expires_at',
    'auto_renew',
    'is_suspended',
    'added_by_admin_id',
    'created_at',
  ],
  subscription_tiers: [
    'id',
    'name',
    'timeframe',
    'duration_days',
    'price_usd',
    'max_bots',
    'max_mt5_accounts',
    'description',
    'features_json',
    'is_active',
    'updated_at',
  ],
  crypto_wallets: ['id', 'asset', 'network', 'address', 'label', 'is_active', 'updated_at'],
  crypto_payments: [
    'id',
    'user_id',
    'tier_id',
    'wallet_id',
    'asset',
    'network',
    'address',
    'amount_usd',
    'amount_crypto',
    'tx_hash',
    'status',
    'notes',
    'reviewed_by',
    'created_at',
    'confirmed_at',
  ],
  mt5_accounts: [
    'id',
    'user_id',
    'broker_name',
    'server',
    'login',
    'bridge_mode',
    'metaapi_account_id',
    'encrypted_credentials',
    'balance',
    'equity',
    'margin',
    'free_margin',
    'leverage',
    'currency',
    'connection_status',
    'admin_managed_granted',
    'admin_granted_at',
    'symbols_json',
    'last_sync_at',
    'created_at',
  ],
  bot_configs: [
    'id',
    'user_id',
    'mt5_account_id',
    'symbol',
    'strategy_id',
    'is_enabled',
    'is_global',
    'risk_percent',
    'lot_size',
    'stop_loss_pips',
    'take_profit_pips',
    'max_open_trades',
    'timeframe',
    'last_signal',
    'last_run_at',
    'created_at',
  ],
  trades: [
    'id',
    'user_id',
    'mt5_account_id',
    'bot_id',
    'ticket_id',
    'symbol',
    'side',
    'volume',
    'open_price',
    'current_price',
    'close_price',
    'sl',
    'tp',
    'profit',
    'commission',
    'swap',
    'strategy_id',
    'signal_reason',
    'status',
    'opened_at',
    'closed_at',
  ],
  backtests: [
    'id',
    'user_id',
    'symbol',
    'strategy_id',
    'timeframe',
    'days',
    'initial_capital',
    'final_capital',
    'total_return_pct',
    'win_rate',
    'profit_factor',
    'sharpe_ratio',
    'max_drawdown_pct',
    'total_trades',
    'equity_curve_json',
    'trades_json',
    'created_at',
  ],
  notifications: ['id', 'user_id', 'category', 'title', 'message', 'is_read', 'created_at'],
  audit_logs: ['id', 'actor_user_id', 'action', 'target_type', 'target_id', 'details', 'created_at'],
};

const dirtyTables = new Set<SyncTableName>();
const pendingDeletes: Array<{ table: SyncTableName; ids: string[] }> = [];
let suppressMutationTracking = false;
let activeHydratePromise: Promise<void> | null = null;
let lastHydratedAt = 0;

function getSupabaseCredentials(): { url: string; key: string; bucket: string } | null {
  const url = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url || !key) return null;
  const bucket = (process.env.SUPABASE_STORAGE_BUCKET || 'quantbridge-storage').trim();
  return { url, key, bucket };
}

export function isSupabaseConfigured(): boolean {
  return Boolean(getSupabaseCredentials());
}

function supabaseHeaders(key: string, extra?: Record<string, string>): Record<string, string> {
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
    ...extra,
  };
}

function extractMutationTarget(sql: string): { op: 'insert' | 'update' | 'delete'; table: SyncTableName } | null {
  const trimmed = sql.trim();
  const insertMatch = trimmed.match(/^INSERT(?:\s+OR\s+\w+)?\s+INTO\s+([a-z0-9_]+)/i);
  if (insertMatch && KNOWN_TABLES.has(insertMatch[1].toLowerCase())) {
    return { op: 'insert', table: insertMatch[1].toLowerCase() as SyncTableName };
  }
  const updateMatch = trimmed.match(/^UPDATE\s+([a-z0-9_]+)/i);
  if (updateMatch && KNOWN_TABLES.has(updateMatch[1].toLowerCase())) {
    return { op: 'update', table: updateMatch[1].toLowerCase() as SyncTableName };
  }
  const deleteMatch = trimmed.match(/^DELETE\s+FROM\s+([a-z0-9_]+)/i);
  if (deleteMatch && KNOWN_TABLES.has(deleteMatch[1].toLowerCase())) {
    return { op: 'delete', table: deleteMatch[1].toLowerCase() as SyncTableName };
  }
  return null;
}

export function captureDeletesBeforeRun(rawDb: SqliteDatabaseLike, sql: string, params: unknown[]): void {
  if (suppressMutationTracking || !isSupabaseConfigured()) return;
  const target = extractMutationTarget(sql);
  if (!target || target.op !== 'delete') return;

  const whereMatch = sql.match(/\bWHERE\b([\s\S]+)$/i);
  if (!whereMatch) return;
  try {
    const selectSql = `SELECT id FROM ${target.table} WHERE ${whereMatch[1]}`;
    const rows = rawDb.prepare(selectSql).all(...params) as Array<{ id?: string }>;
    const ids = rows.map((r) => String(r.id || '')).filter(Boolean);
    if (ids.length > 0) {
      pendingDeletes.push({ table: target.table, ids });
    }
  } catch {
    // ignore pre-delete lookup mismatch
  }
}

export function trackSqliteMutation(sql: string): void {
  if (suppressMutationTracking || !isSupabaseConfigured()) return;
  const target = extractMutationTarget(sql);
  if (!target) return;
  if (target.op !== 'delete') {
    dirtyTables.add(target.table);
  }
}

async function fetchSupabaseTableRows(
  creds: { url: string; key: string },
  table: SyncTableName,
  query = ''
): Promise<Array<Record<string, unknown>> | null> {
  try {
    const res = await fetch(`${creds.url}/rest/v1/${table}?select=*${query ? `&${query}` : ''}`, {
      headers: supabaseHeaders(creds.key),
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) {
      return null;
    }
    const data = await res.json();
    return Array.isArray(data) ? (data as Array<Record<string, unknown>>) : null;
  } catch {
    return null;
  }
}

const FULL_SYNC_TABLES = new Set<SyncTableName>([
  'users',
  'subscription_tiers',
  'crypto_wallets',
  'crypto_payments',
  'mt5_accounts',
  'bot_configs',
]);

const SQLITE_TABLE_COLUMNS: Partial<Record<SyncTableName, string[]>> = {
  crypto_payments: [
    'id',
    'user_id',
    'tier_id',
    'asset',
    'network',
    'deposit_address',
    'amount_usd',
    'amount_crypto',
    'tx_hash',
    'status',
    'notes',
    'reviewed_by',
    'created_at',
    'confirmed_at',
  ],
};

function upsertSqliteRows(rawDb: SqliteDatabaseLike, table: SyncTableName, rows: Array<Record<string, unknown>>): void {
  if (!rows.length) return;
  const cols = SQLITE_TABLE_COLUMNS[table] || TABLE_COLUMNS[table];
  const placeholders = cols.map(() => '?').join(', ');
  const updates = cols
    .filter((c) => c !== 'id')
    .map((c) => `${c} = excluded.${c}`)
    .join(', ');
  const sql = `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${placeholders}) ON CONFLICT(id) DO UPDATE SET ${updates}`;

  const prevSuppress = suppressMutationTracking;
  suppressMutationTracking = true;
  try {
    const tx = rawDb.transaction(() => {
      const stmt = rawDb.prepare(sql);
      for (const rawRow of rows) {
        const row =
          table === 'crypto_payments'
            ? { ...rawRow, deposit_address: rawRow.deposit_address ?? rawRow.address ?? '' }
            : rawRow;
        const vals = cols.map((c) => (row[c] === undefined ? null : row[c]));
        stmt.run(...vals);
      }
    });
    tx();
  } finally {
    suppressMutationTracking = prevSuppress;
  }
}

function pruneDeletedSqliteRows(rawDb: SqliteDatabaseLike, table: SyncTableName, rows: Array<Record<string, unknown>>): void {
  if (!FULL_SYNC_TABLES.has(table)) return;
  const prevSuppress = suppressMutationTracking;
  suppressMutationTracking = true;
  try {
    const remoteIds = new Set(rows.map((r) => String(r.id || '')).filter(Boolean));
    const localRows = rawDb.prepare(`SELECT id FROM ${table}`).all() as Array<{ id: string }>;
    const tx = rawDb.transaction(() => {
      for (const lr of localRows) {
        if (!remoteIds.has(lr.id)) {
          rawDb.prepare(`DELETE FROM ${table} WHERE id = ?`).run(lr.id);
        }
      }
    });
    tx();
  } finally {
    suppressMutationTracking = prevSuppress;
  }
}

export async function hydrateFromSupabase(rawDb: SqliteDatabaseLike, force = false): Promise<void> {
  const creds = getSupabaseCredentials();
  if (!creds) return;

  const now = Date.now();
  if (!force && now - lastHydratedAt < 2000) {
    return;
  }
  if (activeHydratePromise) {
    return activeHydratePromise;
  }

  activeHydratePromise = (async () => {
    try {
      if (dirtyTables.size > 0 || pendingDeletes.length > 0) {
        await flushSupabaseSync(rawDb);
      }

      const results = await Promise.all(
        TABLE_SYNC_ORDER.map(async (table) => {
          const query =
            table === 'trades'
              ? 'order=opened_at.desc&limit=250'
              : table === 'notifications'
              ? 'order=created_at.desc&limit=100'
              : table === 'audit_logs'
              ? 'order=created_at.desc&limit=100'
              : table === 'backtests'
              ? 'order=created_at.desc&limit=50'
              : '';
          const rows = await fetchSupabaseTableRows(creds, table, query);
          return { table, rows };
        })
      );

      for (const { table, rows } of results) {
        if (rows !== null && rows.length > 0) {
          upsertSqliteRows(rawDb, table, rows);
        }
      }
      for (const { table, rows } of [...results].reverse()) {
        if (rows !== null) {
          pruneDeletedSqliteRows(rawDb, table, rows);
        }
      }
      lastHydratedAt = Date.now();
    } finally {
      activeHydratePromise = null;
    }
  })();

  return activeHydratePromise;
}

export async function seedAllTablesToSupabaseIfEmpty(rawDb: SqliteDatabaseLike): Promise<void> {
  const creds = getSupabaseCredentials();
  if (!creds) return;
  try {
    for (const table of ['subscription_tiers', 'crypto_wallets'] as SyncTableName[]) {
      const remoteRows = await fetchSupabaseTableRows(creds, table, 'limit=1');
      if (remoteRows && remoteRows.length === 0) {
        const localRows = rawDb.prepare(`SELECT * FROM ${table}`).all() as Array<Record<string, unknown>>;
        if (localRows.length > 0) {
          await upsertSupabaseTable(creds, table, localRows);
        }
      }
    }

    // If Supabase has no users yet, push any existing local workspace state (admin, MT5 accounts, bots, trades, etc.)
    const remoteUsers = await fetchSupabaseTableRows(creds, 'users', 'limit=1');
    if (remoteUsers && remoteUsers.length === 0) {
      for (const table of TABLE_SYNC_ORDER) {
        if (table === 'subscription_tiers' || table === 'crypto_wallets') continue;
        const localRows = rawDb.prepare(`SELECT * FROM ${table}`).all() as Array<Record<string, unknown>>;
        if (localRows.length > 0) {
          await upsertSupabaseTable(creds, table, localRows);
        }
      }
    }
  } catch {
    // ignore if schema not yet applied
  }
}

async function upsertSupabaseTable(
  creds: { url: string; key: string },
  table: SyncTableName,
  rows: Array<Record<string, unknown>>
): Promise<void> {
  if (!rows.length) return;
  const cols = TABLE_COLUMNS[table];
  const sanitized = rows.map((row) => {
    const clean: Record<string, unknown> = {};
    for (const c of cols) {
      if (table === 'crypto_payments' && c === 'address') {
        clean[c] = row.address ?? row.deposit_address ?? '';
      } else if (table === 'crypto_payments' && c === 'wallet_id') {
        clean[c] = row.wallet_id ?? 'wallet_treasury';
      } else {
        clean[c] = row[c] === undefined ? null : row[c];
      }
    }
    return clean;
  });

  try {
    const res = await fetch(`${creds.url}/rest/v1/${table}?on_conflict=id`, {
      method: 'POST',
      headers: supabaseHeaders(creds.key, { Prefer: 'resolution=merge-duplicates,return=minimal' }),
      body: JSON.stringify(sanitized),
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      console.warn(`[SupabaseSync] Upsert ${table} returned ${res.status}: ${errText.slice(0, 180)}`);
    }
  } catch {
    // Non-fatal fallback
  }
}

export async function flushSupabaseSync(rawDb: SqliteDatabaseLike): Promise<void> {
  const creds = getSupabaseCredentials();
  if (!creds) {
    dirtyTables.clear();
    pendingDeletes.length = 0;
    return;
  }

  const tablesToSync = Array.from(dirtyTables);
  dirtyTables.clear();

  const deletesToRun = pendingDeletes.splice(0, pendingDeletes.length);

  try {
    for (const table of TABLE_SYNC_ORDER) {
      if (!tablesToSync.includes(table)) continue;
      const limitClause =
        table === 'trades'
          ? ' ORDER BY opened_at DESC LIMIT 150'
          : table === 'notifications'
          ? ' ORDER BY created_at DESC LIMIT 80'
          : table === 'audit_logs'
          ? ' ORDER BY created_at DESC LIMIT 80'
          : '';
      const rows = rawDb.prepare(`SELECT * FROM ${table}${limitClause}`).all() as Array<Record<string, unknown>>;
      if (rows.length > 0) {
        await upsertSupabaseTable(creds, table, rows);
      }
    }

    for (const del of deletesToRun) {
      const idList = del.ids.map((id) => `"${id.replace(/"/g, '')}"`).join(',');
      if (!idList) continue;
      await fetch(`${creds.url}/rest/v1/${del.table}?id=in.(${encodeURIComponent(idList)})`, {
        method: 'DELETE',
        headers: supabaseHeaders(creds.key),
        signal: AbortSignal.timeout(4500),
      }).catch(() => undefined);
    }
    lastHydratedAt = Date.now();
  } catch {
    // Non-fatal so live trading remains uninterrupted
  }
}

export async function archiveJsonToSupabaseStorage(objectPath: string, payload: unknown): Promise<boolean> {
  const creds = getSupabaseCredentials();
  if (!creds) return false;
  const safePath = objectPath.replace(/^\/+/, '').replace(/\.\./g, '_');
  try {
    const res = await fetch(`${creds.url}/storage/v1/object/${encodeURIComponent(creds.bucket)}/${safePath}`, {
      method: 'POST',
      headers: {
        apikey: creds.key,
        Authorization: `Bearer ${creds.key}`,
        'Content-Type': 'application/json',
        'x-upsert': 'true',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(3500),
    });
    return res.ok;
  } catch {
    return false;
  }
}
