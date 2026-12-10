-- QuantBridge MT5 — Supabase PostgreSQL Schema
-- Run this once in your Supabase Dashboard -> SQL Editor before deploying with SUPABASE_URL & SUPABASE_SERVICE_ROLE_KEY.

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
  price_usd DOUBLE PRECISION NOT NULL,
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
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tier_id TEXT NOT NULL,
  wallet_id TEXT NOT NULL,
  asset TEXT NOT NULL CHECK (asset IN ('USDT', 'BTC')),
  network TEXT NOT NULL,
  address TEXT NOT NULL,
  amount_usd DOUBLE PRECISION NOT NULL,
  amount_crypto DOUBLE PRECISION NOT NULL,
  tx_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'rejected')),
  notes TEXT,
  reviewed_by TEXT,
  created_at TEXT NOT NULL,
  confirmed_at TEXT
);

CREATE TABLE IF NOT EXISTS mt5_accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  broker_name TEXT NOT NULL,
  server TEXT NOT NULL,
  login TEXT NOT NULL,
  bridge_mode TEXT NOT NULL CHECK (bridge_mode IN ('metaapi', 'mt5_bridge')),
  metaapi_account_id TEXT,
  encrypted_credentials TEXT,
  balance DOUBLE PRECISION NOT NULL DEFAULT 10000,
  equity DOUBLE PRECISION NOT NULL DEFAULT 10000,
  margin DOUBLE PRECISION NOT NULL DEFAULT 0,
  free_margin DOUBLE PRECISION NOT NULL DEFAULT 10000,
  leverage INTEGER NOT NULL DEFAULT 100,
  currency TEXT NOT NULL DEFAULT 'USD',
  connection_status TEXT NOT NULL DEFAULT 'connected' CHECK (connection_status IN ('connected', 'disconnected', 'error')),
  admin_managed_granted INTEGER NOT NULL DEFAULT 0,
  admin_granted_at TEXT,
  symbols_json TEXT NOT NULL,
  last_sync_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bot_configs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mt5_account_id TEXT NOT NULL REFERENCES mt5_accounts(id) ON DELETE CASCADE,
  symbol TEXT NOT NULL,
  strategy_id TEXT NOT NULL,
  is_enabled INTEGER NOT NULL DEFAULT 0,
  is_global INTEGER NOT NULL DEFAULT 0,
  risk_percent DOUBLE PRECISION NOT NULL DEFAULT 1.0,
  lot_size DOUBLE PRECISION NOT NULL DEFAULT 0.01,
  stop_loss_pips DOUBLE PRECISION NOT NULL DEFAULT 35,
  take_profit_pips DOUBLE PRECISION NOT NULL DEFAULT 75,
  max_open_trades INTEGER NOT NULL DEFAULT 3,
  timeframe TEXT NOT NULL DEFAULT '15m',
  last_signal TEXT,
  last_run_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS trades (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mt5_account_id TEXT NOT NULL REFERENCES mt5_accounts(id) ON DELETE CASCADE,
  bot_id TEXT,
  ticket_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
  volume DOUBLE PRECISION NOT NULL,
  open_price DOUBLE PRECISION NOT NULL,
  current_price DOUBLE PRECISION NOT NULL,
  close_price DOUBLE PRECISION,
  sl DOUBLE PRECISION,
  tp DOUBLE PRECISION,
  profit DOUBLE PRECISION NOT NULL DEFAULT 0,
  commission DOUBLE PRECISION NOT NULL DEFAULT 0,
  swap DOUBLE PRECISION NOT NULL DEFAULT 0,
  strategy_id TEXT,
  signal_reason TEXT,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED')),
  opened_at TEXT NOT NULL,
  closed_at TEXT
);

CREATE TABLE IF NOT EXISTS backtests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  symbol TEXT NOT NULL,
  strategy_id TEXT NOT NULL,
  timeframe TEXT NOT NULL,
  days INTEGER NOT NULL,
  initial_capital DOUBLE PRECISION NOT NULL,
  final_capital DOUBLE PRECISION NOT NULL,
  total_return_pct DOUBLE PRECISION NOT NULL,
  win_rate DOUBLE PRECISION NOT NULL,
  profit_factor DOUBLE PRECISION NOT NULL,
  sharpe_ratio DOUBLE PRECISION NOT NULL,
  max_drawdown_pct DOUBLE PRECISION NOT NULL,
  total_trades INTEGER NOT NULL,
  equity_curve_json TEXT NOT NULL,
  trades_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category TEXT NOT NULL CHECK (category IN ('trade', 'payment', 'mt5', 'admin', 'security')),
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  is_read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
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

-- Enable Row Level Security (backend uses SUPABASE_SERVICE_ROLE_KEY securely on server)
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscription_tiers ENABLE ROW LEVEL SECURITY;
ALTER TABLE crypto_wallets ENABLE ROW LEVEL SECURITY;
ALTER TABLE crypto_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE mt5_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE bot_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE trades ENABLE ROW LEVEL SECURITY;
ALTER TABLE backtests ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
