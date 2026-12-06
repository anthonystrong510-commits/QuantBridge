export interface UserProfile {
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

export interface MarketTick {
  symbol: string;
  name: string;
  assetClass: 'Crypto' | 'Forex' | 'Metals' | 'Indices';
  bid: number;
  ask: number;
  price: number;
  change24hPct: number;
  high24h: number;
  low24h: number;
  spreadPips: number;
  digits: number;
  source: string;
  updatedAt: string;
  sparkline: number[];
}

export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface StrategyInfo {
  id: string;
  name: string;
  sourceFramework: string;
  category: string;
  description: string;
  recommendedTimeframe: string;
  minRiskReward: number;
}

export interface Mt5Account {
  id: string;
  user_id: string;
  broker_name: string;
  server: string;
  login: string;
  bridge_mode: 'metaapi' | 'mt5_bridge';
  metaapi_account_id: string | null;
  balance: number;
  equity: number;
  margin: number;
  free_margin: number;
  leverage: number;
  currency: string;
  connection_status: 'connected' | 'disconnected' | 'error';
  admin_managed_granted: number;
  admin_granted_at: string | null;
  symbols_json: string;
  last_sync_at: string;
  created_at: string;
  owner_name?: string;
  owner_email?: string;
}

export interface Trade {
  id: string;
  user_id: string;
  mt5_account_id: string;
  bot_id: string | null;
  ticket_id: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  volume: number;
  open_price: number;
  current_price: number;
  close_price: number | null;
  sl: number | null;
  tp: number | null;
  profit: number;
  commission: number;
  swap: number;
  strategy_id: string | null;
  signal_reason: string | null;
  status: 'OPEN' | 'CLOSED';
  opened_at: string;
  closed_at: string | null;
  broker_name?: string;
  account_login?: string;
  owner_email?: string;
}

export interface BotConfig {
  id: string;
  user_id: string;
  mt5_account_id: string;
  symbol: string;
  strategy_id: string;
  is_enabled: number;
  is_global: number;
  risk_percent: number;
  lot_size: number;
  stop_loss_pips: number;
  take_profit_pips: number;
  max_open_trades: number;
  timeframe: string;
  last_signal: string | null;
  last_run_at: string | null;
  created_at: string;
  broker_name?: string;
  owner_email?: string;
}

export interface SubscriptionTier {
  id: string;
  name: string;
  timeframe: 'monthly' | 'quarterly' | 'yearly';
  duration_days: number;
  price_usd: number;
  max_bots: number;
  max_mt5_accounts: number;
  description: string;
  features_json: string;
  is_active: number;
}

export interface CryptoWallet {
  id: string;
  asset: 'USDT' | 'BTC';
  network: string;
  address: string;
  label: string;
  is_active: number;
  updated_at: string;
}

export interface CryptoPayment {
  id: string;
  user_id: string;
  tier_id: string;
  asset: 'USDT' | 'BTC';
  network: string;
  deposit_address: string;
  amount_usd: number;
  amount_crypto: number;
  tx_hash: string;
  status: 'pending' | 'confirmed' | 'rejected';
  notes: string | null;
  created_at: string;
  confirmed_at: string | null;
  tier_name?: string;
  tier_timeframe?: string;
  user_email?: string;
  user_name?: string;
}

export interface BacktestSummary {
  id: string;
  symbol: string;
  strategy_id?: string;
  strategyId?: string;
  timeframe: string;
  days: number;
  initial_capital?: number;
  initialCapital?: number;
  final_capital?: number;
  finalCapital?: number;
  total_return_pct?: number;
  totalReturnPct?: number;
  win_rate?: number;
  winRate?: number;
  profit_factor?: number;
  profitFactor?: number;
  sharpe_ratio?: number;
  sharpeRatio?: number;
  max_drawdown_pct?: number;
  maxDrawdownPct?: number;
  total_trades?: number;
  totalTrades?: number;
  dataSource?: string;
  equity_curve_json?: string;
  equityCurve?: Array<{ time: string; equity: number }>;
  trades_json?: string;
  trades?: Array<{
    entryTime: string;
    exitTime: string;
    side: 'BUY' | 'SELL';
    entryPrice: number;
    exitPrice: number;
    volume: number;
    pnl: number;
    reason: string;
  }>;
  created_at?: string;
  createdAt?: string;
}

export interface NotificationItem {
  id: string;
  user_id: string;
  category: 'trade' | 'payment' | 'mt5' | 'admin' | 'security';
  title: string;
  message: string;
  is_read: number;
  created_at: string;
}

export interface AdminUserRow extends UserProfile {
  mt5_count: number;
  total_equity: number;
}

export interface AuditLogRow {
  id: string;
  actor_user_id: string | null;
  action: string;
  target_type: string;
  target_id: string | null;
  details: string;
  created_at: string;
}
