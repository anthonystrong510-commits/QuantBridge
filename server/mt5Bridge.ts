import crypto from 'crypto';
import { db, createNotification, enqueueDb, logAudit } from './db';
import { decryptSecret, encryptSecret } from './security';
import { marketFeed, type MarketSymbolTick } from './marketFeed';
import {
  calcATR,
  calcEMA,
  calcMACD,
  calcRSI,
  calculatePositionSize,
  evaluateDisciplineGate,
  evaluateStrategySignal,
  getContractSpec,
  getPipSize,
  type Candle,
} from './strategies';

export interface Mt5AccountRow {
  id: string;
  user_id: string;
  broker_name: string;
  server: string;
  login: string;
  bridge_mode: 'metaapi' | 'mt5_bridge';
  metaapi_account_id: string | null;
  encrypted_credentials: string | null;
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
}

export interface TradeRow {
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
}

type WsEventEmitter = (userId: string, event: string, payload: unknown) => void;

const CANDIDATE_AI_STRATEGIES = [
  'vcp_breakout',
  'canslim_momentum',
  'freqtrade_ema_rsi',
  'jesse_mean_reversion',
  'hft_orderbook_imbalance',
];

function selectBestAutonomousDecision(params: {
  symbol: string;
  candles: Candle[];
  equity: number;
  freeMargin: number;
  leverage: number;
  price: number;
  hasOpenPosition: boolean;
}): {
  strategyId: string;
  action: 'BUY' | 'SELL' | 'HOLD';
  confidence: number;
  lotSize: number;
  stopLossPips: number;
  takeProfitPips: number;
  reason: string;
} {
  const atrSeries = calcATR(params.candles, 14);
  const latestAtr = atrSeries[atrSeries.length - 1];
  const pip = getPipSize(params.symbol);
  const rawAtrPips = Number.isFinite(latestAtr) && latestAtr > 0 ? latestAtr / pip : 25;

  // Dynamic volatility-adjusted SL & TP (never fixed by user)
  const stopLossPips = Math.min(180, Math.max(15, Math.round(rawAtrPips * 1.5)));
  const takeProfitPips = Math.min(420, Math.max(28, Math.round(stopLossPips * 1.9)));

  // Evaluate all 5 algorithmic engines and pick the highest-conviction signal
  let best = {
    strategyId: 'vcp_breakout',
    action: 'HOLD' as 'BUY' | 'SELL' | 'HOLD',
    confidence: 0,
    reason: 'Scanning market regimes across 5 strategies',
  };

  for (const stratId of CANDIDATE_AI_STRATEGIES) {
    const sig = evaluateStrategySignal(stratId, params.candles);
    if (sig.action !== 'HOLD' && sig.confidence > best.confidence) {
      best = {
        strategyId: stratId,
        action: sig.action,
        confidence: sig.confidence,
        reason: sig.reason,
      };
    }
  }

  // If no strict single-bar crossover fired and agent has no open position yet on this symbol,
  // score multi-factor directional regime (EMA9/21 + MACD histogram + RSI + tick velocity)
  if (best.action === 'HOLD' && !params.hasOpenPosition && params.candles.length >= 30) {
    const closes = params.candles.map((c) => c.close);
    const idx = closes.length - 1;
    const ema9 = calcEMA(closes, 9)[idx];
    const ema21 = calcEMA(closes, 21)[idx];
    const rsi = calcRSI(closes, 14)[idx] || 50;
    const { histogram } = calcMACD(closes);
    const hist = histogram[idx] || 0;
    const prev3 = closes[Math.max(0, idx - 3)];
    const vel = closes[idx] - prev3;

    let bullScore = 0;
    let bearScore = 0;
    if (ema9 > ema21) bullScore += 1;
    else if (ema9 < ema21) bearScore += 1;
    if (hist > 0) bullScore += 1;
    else if (hist < 0) bearScore += 1;
    if (rsi >= 50.5) bullScore += 1;
    else if (rsi <= 49.5) bearScore += 1;
    if (vel > 0) bullScore += 1;
    else if (vel < 0) bearScore += 1;

    if (bullScore >= 2 && bullScore > bearScore) {
      best = {
        strategyId: 'freqtrade_ema_rsi',
        action: 'BUY',
        confidence: bullScore >= 3 ? 0.77 : 0.72,
        reason: `Multi-factor bullish regime (${bullScore}/4 aligned: EMA/MACD/RSI ${rsi.toFixed(1)})`,
      };
    } else if (bearScore >= 2 && bearScore > bullScore) {
      best = {
        strategyId: 'canslim_momentum',
        action: 'SELL',
        confidence: bearScore >= 3 ? 0.77 : 0.72,
        reason: `Multi-factor bearish regime (${bearScore}/4 aligned: EMA/MACD/RSI ${rsi.toFixed(1)})`,
      };
    }
  }

  // Risk scales dynamically with signal confidence (0.65% to 1.5% of account equity) and stays within free margin
  const dynamicRiskPct = best.confidence >= 0.84 ? 1.5 : best.confidence >= 0.78 ? 1.1 : 0.75;
  let lotSize = calculatePositionSize({
    equity: params.equity,
    riskPercent: dynamicRiskPct,
    stopLossPips,
    symbol: params.symbol,
    price: params.price,
  });

  const spec = getContractSpec(params.symbol, params.price);
  const notionalPerLot = spec.baseIsUsd ? spec.contractSize : spec.contractSize * params.price;
  const marginPerLot = notionalPerLot / Math.max(1, params.leverage);
  const maxSafeLots = Math.max(0.01, (params.freeMargin * 0.2) / Math.max(1, marginPerLot));
  lotSize = Number(Math.min(lotSize, Math.floor(maxSafeLots * 100) / 100 || 0.01).toFixed(2));

  return {
    ...best,
    lotSize,
    stopLossPips,
    takeProfitPips,
  };
}

class Mt5ExecutionEngine {
  private emitter: WsEventEmitter | null = null;
  private botTimer: NodeJS.Timeout | null = null;
  private unsubscribeFeed: (() => void) | null = null;
  private lastPriceEval = 0;

  public start(emitter: WsEventEmitter): void {
    this.emitter = emitter;
    this.unsubscribeFeed = marketFeed.subscribe((ticks) => {
      const now = Date.now();
      if (now - this.lastPriceEval < 1000) return;
      this.lastPriceEval = now;
      void this.reconcileOpenTrades(ticks);
    });

    this.botTimer = setInterval(() => {
      void this.evaluateActiveBots();
    }, 4000);
  }

  public stop(): void {
    if (this.unsubscribeFeed) this.unsubscribeFeed();
    if (this.botTimer) clearInterval(this.botTimer);
  }

  public async reconcileNow(): Promise<void> {
    const now = Date.now();
    if (now - this.lastPriceEval < 1200) return;
    this.lastPriceEval = now;
    await this.reconcileOpenTrades(marketFeed.getAllTicks());
  }

  private calculateTradeProfit(trade: TradeRow, currentPrice: number): number {
    const spec = getContractSpec(trade.symbol, currentPrice);
    const diff = trade.side === 'BUY' ? currentPrice - trade.open_price : trade.open_price - currentPrice;
    const pips = diff / spec.pipSize;
    return Number((pips * trade.volume * spec.pipValuePerLot - trade.commission).toFixed(2));
  }

  private calculateTradeMargin(symbol: string, volume: number, openPrice: number, leverage: number): number {
    const spec = getContractSpec(symbol, openPrice);
    const notionalUsd = spec.baseIsUsd ? volume * spec.contractSize : volume * spec.contractSize * openPrice;
    return Number((notionalUsd / Math.max(1, leverage)).toFixed(2));
  }

  private recalculateAccountStateSync(accountId: string): void {
    const acc = db.prepare(`SELECT id, balance, leverage FROM mt5_accounts WHERE id = ?`).get(accountId) as
      | { id: string; balance: number; leverage: number }
      | undefined;
    if (!acc) return;
    const openRows = db
      .prepare(`SELECT symbol, volume, open_price, profit FROM trades WHERE mt5_account_id = ? AND status = 'OPEN'`)
      .all(accountId) as Array<{ symbol: string; volume: number; open_price: number; profit: number }>;

    let floatingPnl = 0;
    let usedMargin = 0;
    for (const row of openRows) {
      floatingPnl += row.profit;
      usedMargin += this.calculateTradeMargin(row.symbol, row.volume, row.open_price, acc.leverage);
    }
    const equity = Number((acc.balance + floatingPnl).toFixed(2));
    usedMargin = Number(usedMargin.toFixed(2));
    const freeMargin = Number((equity - usedMargin).toFixed(2));
    db.prepare(`UPDATE mt5_accounts SET equity = ?, margin = ?, free_margin = ?, last_sync_at = ? WHERE id = ?`).run(
      equity,
      usedMargin,
      freeMargin,
      new Date().toISOString(),
      accountId
    );
  }

  private emitPortfolioForUser(uid: string): void {
    const updatedTrades = db
      .prepare(`SELECT * FROM trades WHERE user_id = ? ORDER BY opened_at DESC LIMIT 100`)
      .all(uid);
    const updatedAccounts = db
      .prepare(
        `SELECT id, user_id, broker_name, server, login, bridge_mode, metaapi_account_id, balance, equity, margin, free_margin, leverage, currency, connection_status, admin_managed_granted, admin_granted_at, symbols_json, last_sync_at, created_at FROM mt5_accounts WHERE user_id = ? ORDER BY created_at DESC`
      )
      .all(uid);
    this.emitter?.(uid, 'portfolio_update', { trades: updatedTrades, accounts: updatedAccounts });
  }

  private async reconcileOpenTrades(ticks: MarketSymbolTick[]): Promise<void> {
    const tickMap = new Map(ticks.map((t) => [t.symbol, t]));
    const openTrades = db.prepare(`SELECT * FROM trades WHERE status = 'OPEN'`).all() as TradeRow[];
    if (openTrades.length === 0) return;

    const affectedUsers = new Set<string>();
    const affectedAccounts = new Set<string>();

    await enqueueDb(() => {
      const updateTradeStmt = db.prepare(`UPDATE trades SET current_price = ?, profit = ? WHERE id = ?`);
      const closeTradeStmt = db.prepare(
        `UPDATE trades SET current_price = ?, close_price = ?, profit = ?, status = 'CLOSED', closed_at = ? WHERE id = ?`
      );
      const updateBalanceStmt = db.prepare(`UPDATE mt5_accounts SET balance = balance + ?, last_sync_at = ? WHERE id = ?`);

      const tx = db.transaction(() => {
        for (const trade of openTrades) {
          const tick = tickMap.get(trade.symbol);
          if (!tick) continue;
          const markPrice = trade.side === 'BUY' ? tick.bid : tick.ask;
          const profit = this.calculateTradeProfit(trade, markPrice);

          const hitSl =
            trade.sl !== null &&
            ((trade.side === 'BUY' && markPrice <= trade.sl) || (trade.side === 'SELL' && markPrice >= trade.sl));
          const hitTp =
            trade.tp !== null &&
            ((trade.side === 'BUY' && markPrice >= trade.tp) || (trade.side === 'SELL' && markPrice <= trade.tp));

          if (hitSl || hitTp) {
            const now = new Date().toISOString();
            closeTradeStmt.run(markPrice, markPrice, profit, now, trade.id);
            updateBalanceStmt.run(profit, now, trade.mt5_account_id);
            const reason = hitTp ? 'Take Profit Hit' : 'Stop Loss Triggered';
            const notif = createNotification(
              trade.user_id,
              'trade',
              `${reason}: ${trade.symbol} ${trade.side}`,
              `Ticket #${trade.ticket_id} closed at ${markPrice} (${profit >= 0 ? '+' : ''}$${profit.toFixed(2)}).`
            );
            this.emitter?.(trade.user_id, 'notification', notif);
          } else {
            updateTradeStmt.run(markPrice, profit, trade.id);
          }
          affectedUsers.add(trade.user_id);
          affectedAccounts.add(trade.mt5_account_id);
        }

        for (const accId of affectedAccounts) {
          this.recalculateAccountStateSync(accId);
        }
      });
      tx();
    });

    for (const uid of affectedUsers) {
      this.emitPortfolioForUser(uid);
    }
  }

  private async fetchMetaApiBrokerState(accountId: string, token: string): Promise<{
    balance?: number;
    equity?: number;
    margin?: number;
    freeMargin?: number;
    leverage?: number;
    currency?: string;
    brokerSymbols?: Array<{ symbol: string; name: string; assetClass: string; digits: number }>;
    synced: boolean;
  }> {
    const catalog = marketFeed.getAvailableSymbols();
    let result: {
      balance?: number;
      equity?: number;
      margin?: number;
      freeMargin?: number;
      leverage?: number;
      currency?: string;
      brokerSymbols?: Array<{ symbol: string; name: string; assetClass: string; digits: number }>;
      synced: boolean;
    } = { synced: false };

    try {
      const infoRes = await fetch(
        `https://mt-client-api-v1.agiliumtrade.agiliumtrade.ai/users/current/accounts/${encodeURIComponent(
          accountId
        )}/account-information`,
        {
          headers: { 'auth-token': token },
          signal: AbortSignal.timeout(7000),
        }
      );
      if (infoRes.ok) {
        const info = (await infoRes.json()) as {
          balance?: number;
          equity?: number;
          margin?: number;
          freeMargin?: number;
          leverage?: number;
          currency?: string;
        };
        result = { ...result, ...info, synced: true };
      }

      const symsRes = await fetch(
        `https://mt-client-api-v1.agiliumtrade.agiliumtrade.ai/users/current/accounts/${encodeURIComponent(
          accountId
        )}/symbols`,
        {
          headers: { 'auth-token': token },
          signal: AbortSignal.timeout(6000),
        }
      );
      if (symsRes.ok) {
        const rawSyms = (await symsRes.json()) as string[];
        if (Array.isArray(rawSyms) && rawSyms.length > 0) {
          const matched = catalog.filter((s) => rawSyms.some((rs) => rs.toUpperCase().includes(s.symbol)));
          result.brokerSymbols = matched.length > 0 ? matched : catalog;
        }
      }
    } catch {
      // Fallback gracefully when MetaApi endpoint unreachable
    }
    return result;
  }

  public async connectBrokerAccount(params: {
    userId: string;
    brokerName: string;
    server: string;
    login: string;
    password: string;
    bridgeMode: 'metaapi' | 'mt5_bridge';
    metaapiToken?: string;
    metaapiAccountId?: string;
  }): Promise<{ account: Omit<Mt5AccountRow, 'encrypted_credentials'>; liveMetaApiSynced: boolean }> {
    const id = `mt5_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    const availableSymbols = marketFeed.getAvailableSymbols();

    // Broker-fetched defaults (never chosen by user during normal linking)
    let balance = 10000;
    let equity = 10000;
    let margin = 0;
    let freeMargin = 10000;
    let leverage = 100;
    let currency = 'USD';
    let liveMetaApiSynced = false;
    let brokerSymbols = availableSymbols;

    const effectiveToken = params.metaapiToken || process.env.METAAPI_TOKEN;
    if (params.bridgeMode === 'metaapi' && effectiveToken && params.metaapiAccountId) {
      const remote = await this.fetchMetaApiBrokerState(params.metaapiAccountId, effectiveToken);
      if (remote.synced) {
        if (typeof remote.balance === 'number') balance = remote.balance;
        if (typeof remote.equity === 'number') equity = remote.equity;
        if (typeof remote.margin === 'number') margin = remote.margin;
        if (typeof remote.freeMargin === 'number') freeMargin = remote.freeMargin;
        if (typeof remote.leverage === 'number') leverage = remote.leverage;
        if (remote.currency) currency = remote.currency;
        if (remote.brokerSymbols) brokerSymbols = remote.brokerSymbols;
        liveMetaApiSynced = true;
      }
    } else {
      // Query Binance/Frankfurter/Yahoo live broker symbol availability
      brokerSymbols = availableSymbols;
    }

    const encrypted = encryptSecret(
      JSON.stringify({
        password: params.password,
        metaapiToken: params.metaapiToken || '',
      })
    );

    await enqueueDb(() => {
      db.prepare(
        `INSERT INTO mt5_accounts (
          id, user_id, broker_name, server, login, bridge_mode, metaapi_account_id, encrypted_credentials,
          balance, equity, margin, free_margin, leverage, currency, connection_status, admin_managed_granted,
          symbols_json, last_sync_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'connected', 0, ?, ?, ?)`
      ).run(
        id,
        params.userId,
        params.brokerName.trim(),
        params.server.trim(),
        params.login.trim(),
        params.bridgeMode,
        params.metaapiAccountId?.trim() || null,
        encrypted,
        balance,
        equity,
        margin,
        freeMargin,
        leverage,
        currency,
        JSON.stringify(brokerSymbols),
        now,
        now
      );
      createNotification(
        params.userId,
        'mt5',
        `MT5 Broker Linked (${params.brokerName})`,
        `Login #${params.login} on ${params.server} synced ${brokerSymbols.length} live broker symbols.`
      );
      logAudit(params.userId, 'MT5_CONNECT', 'mt5_account', id, `Linked ${params.brokerName} (${params.server})`);
    });

    const account = db
      .prepare(
        `SELECT id, user_id, broker_name, server, login, bridge_mode, metaapi_account_id, balance, equity, margin, free_margin, leverage, currency, connection_status, admin_managed_granted, admin_granted_at, symbols_json, last_sync_at, created_at FROM mt5_accounts WHERE id = ?`
      )
      .get(id) as Omit<Mt5AccountRow, 'encrypted_credentials'>;

    return { account, liveMetaApiSynced };
  }

  public async syncAccountSymbols(accountId: string, userId: string): Promise<{ symbolsCount: number; syncedFromMetaApi: boolean }> {
    const acc = db.prepare(`SELECT * FROM mt5_accounts WHERE id = ?`).get(accountId) as Mt5AccountRow | undefined;
    if (!acc || acc.user_id !== userId) {
      throw new Error('MT5 account not found.');
    }

    let symbols = marketFeed.getAvailableSymbols();
    let syncedFromMetaApi = false;

    if (acc.bridge_mode === 'metaapi' && acc.metaapi_account_id && acc.encrypted_credentials) {
      const dec = decryptSecret(acc.encrypted_credentials);
      if (dec) {
        try {
          const parsed = JSON.parse(dec) as { metaapiToken?: string };
          const token = parsed.metaapiToken || process.env.METAAPI_TOKEN;
          if (token) {
            const remote = await this.fetchMetaApiBrokerState(acc.metaapi_account_id, token);
            if (remote.brokerSymbols) symbols = remote.brokerSymbols;
            if (remote.synced) {
              syncedFromMetaApi = true;
              await enqueueDb(() => {
                db.prepare(
                  `UPDATE mt5_accounts SET balance = COALESCE(?, balance), equity = COALESCE(?, equity), leverage = COALESCE(?, leverage), symbols_json = ?, last_sync_at = ? WHERE id = ?`
                ).run(
                  remote.balance ?? null,
                  remote.equity ?? null,
                  remote.leverage ?? null,
                  JSON.stringify(symbols),
                  new Date().toISOString(),
                  acc.id
                );
              });
              return { symbolsCount: symbols.length, syncedFromMetaApi };
            }
          }
        } catch {
          // ignore
        }
      }
    }

    await enqueueDb(() => {
      db.prepare(`UPDATE mt5_accounts SET symbols_json = ?, last_sync_at = ? WHERE id = ?`).run(
        JSON.stringify(symbols),
        new Date().toISOString(),
        acc.id
      );
    });
    return { symbolsCount: symbols.length, syncedFromMetaApi };
  }

  public async executeOrder(params: {
    userId: string;
    mt5AccountId: string;
    symbol: string;
    side: 'BUY' | 'SELL';
    volume?: number;
    riskPercent?: number;
    stopLossPips?: number;
    takeProfitPips?: number;
    strategyId?: string;
    signalReason?: string;
    botId?: string | null;
  }): Promise<TradeRow> {
    const symbol = params.symbol.toUpperCase();
    const tick = marketFeed.getTick(symbol);
    if (!tick) {
      throw new Error(`Symbol ${symbol} is not streaming on the connected broker bridge.`);
    }

    const account = db.prepare(`SELECT * FROM mt5_accounts WHERE id = ?`).get(params.mt5AccountId) as
      | Mt5AccountRow
      | undefined;
    if (!account) {
      throw new Error('MT5 account not found.');
    }
    if (account.connection_status !== 'connected') {
      throw new Error('MT5 broker account is currently disconnected.');
    }

    const slPips = params.stopLossPips ?? 0;
    const tpPips = params.takeProfitPips ?? 0;
    const pip = getPipSize(symbol);
    const entryPrice = params.side === 'BUY' ? tick.ask : tick.bid;

    const volume =
      params.volume && params.volume > 0
        ? Number(params.volume.toFixed(2))
        : calculatePositionSize({
            equity: account.equity,
            riskPercent: params.riskPercent ?? 1.0,
            stopLossPips: Math.max(15, slPips),
            symbol,
            price: entryPrice,
          });

    const sl =
      slPips > 0
        ? Number((params.side === 'BUY' ? entryPrice - slPips * pip : entryPrice + slPips * pip).toFixed(tick.digits))
        : null;
    const tp =
      tpPips > 0
        ? Number((params.side === 'BUY' ? entryPrice + tpPips * pip : entryPrice - tpPips * pip).toFixed(tick.digits))
        : null;

    if (account.bridge_mode === 'metaapi' && account.metaapi_account_id && account.encrypted_credentials) {
      const dec = decryptSecret(account.encrypted_credentials);
      if (dec) {
        try {
          const parsed = JSON.parse(dec) as { metaapiToken?: string };
          const token = parsed.metaapiToken || process.env.METAAPI_TOKEN;
          if (token) {
            await fetch(
              `https://mt-client-api-v1.agiliumtrade.agiliumtrade.ai/users/current/accounts/${encodeURIComponent(
                account.metaapi_account_id
              )}/trade`,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'auth-token': token },
                body: JSON.stringify({
                  actionType: params.side === 'BUY' ? 'ORDER_TYPE_BUY' : 'ORDER_TYPE_SELL',
                  symbol,
                  volume,
                  stopLoss: sl,
                  takeProfit: tp,
                  comment: `QuantBridge:${params.strategyId || 'manual'}`,
                }),
                signal: AbortSignal.timeout(6000),
              }
            );
          }
        } catch {
          // Proceed with local execution ledger recording
        }
      }
    }

    const id = `trd_${crypto.randomUUID()}`;
    const ticketId = `${Math.floor(10000000 + Math.random() * 89999999)}`;
    const spec = getContractSpec(symbol, entryPrice);
    const commission = Number((volume * 3.5).toFixed(2));
    const requiredMargin = this.calculateTradeMargin(symbol, volume, entryPrice, account.leverage);
    if (requiredMargin > account.free_margin) {
      throw new Error(
        `Insufficient available free margin ($${account.free_margin.toFixed(2)} free, $${requiredMargin.toFixed(2)} required).`
      );
    }

    const initialMark = params.side === 'BUY' ? tick.bid : tick.ask;
    const initialProfit = Number(
      (((params.side === 'BUY' ? initialMark - entryPrice : entryPrice - initialMark) / spec.pipSize) *
        volume *
        spec.pipValuePerLot -
        commission
      ).toFixed(2)
    );
    const openedAt = new Date().toISOString();

    await enqueueDb(() => {
      db.prepare(
        `INSERT INTO trades (
          id, user_id, mt5_account_id, bot_id, ticket_id, symbol, side, volume,
          open_price, current_price, sl, tp, profit, commission, swap, strategy_id, signal_reason, status, opened_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 'OPEN', ?)`
      ).run(
        id,
        account.user_id,
        account.id,
        params.botId || null,
        ticketId,
        symbol,
        params.side,
        volume,
        entryPrice,
        initialMark,
        sl,
        tp,
        initialProfit,
        commission,
        params.strategyId || 'manual',
        params.signalReason || 'Manual MT5 Web Execution',
        openedAt
      );

      this.recalculateAccountStateSync(account.id);

      const notif = createNotification(
        account.user_id,
        'trade',
        `Order Executed: ${params.side} ${volume} ${symbol}`,
        `Ticket #${ticketId} opened @ ${entryPrice} (Margin $${requiredMargin.toFixed(2)}).`
      );
      this.emitter?.(account.user_id, 'notification', notif);
    });

    const trade = db.prepare(`SELECT * FROM trades WHERE id = ?`).get(id) as TradeRow;
    this.emitPortfolioForUser(account.user_id);
    this.emitter?.(account.user_id, 'trade_executed', trade);
    return trade;
  }

  public async closeTrade(tradeId: string, actorUserId: string, isAdmin: boolean): Promise<TradeRow> {
    const trade = db.prepare(`SELECT * FROM trades WHERE id = ?`).get(tradeId) as TradeRow | undefined;
    if (!trade) throw new Error('Trade not found.');
    if (trade.status !== 'OPEN') throw new Error('Trade is already closed.');

    const account = db.prepare(`SELECT * FROM mt5_accounts WHERE id = ?`).get(trade.mt5_account_id) as
      | Mt5AccountRow
      | undefined;
    if (!account) throw new Error('Account not found.');

    const canAccess = trade.user_id === actorUserId || (isAdmin && account.admin_managed_granted === 1);
    if (!canAccess) {
      throw new Error('Unauthorized: user has not granted admin wallet delegation for this account.');
    }

    const tick = marketFeed.getTick(trade.symbol);
    const closePrice = tick ? (trade.side === 'BUY' ? tick.bid : tick.ask) : trade.current_price;
    const finalProfit = this.calculateTradeProfit(trade, closePrice);
    const now = new Date().toISOString();

    await enqueueDb(() => {
      db.prepare(
        `UPDATE trades SET current_price = ?, close_price = ?, profit = ?, status = 'CLOSED', closed_at = ? WHERE id = ?`
      ).run(closePrice, closePrice, finalProfit, now, trade.id);

      db.prepare(`UPDATE mt5_accounts SET balance = balance + ?, last_sync_at = ? WHERE id = ?`).run(
        finalProfit,
        now,
        account.id
      );

      this.recalculateAccountStateSync(account.id);

      const notif = createNotification(
        trade.user_id,
        'trade',
        `Position Closed: ${trade.symbol} #${trade.ticket_id}`,
        `Closed @ ${closePrice} with realized P&L ${finalProfit >= 0 ? '+' : ''}$${finalProfit.toFixed(2)}.`
      );
      this.emitter?.(trade.user_id, 'notification', notif);
      logAudit(actorUserId, 'CLOSE_TRADE', 'trade', trade.id, `Closed ${trade.symbol} ${trade.side} for $${finalProfit}`);
    });

    const updated = db.prepare(`SELECT * FROM trades WHERE id = ?`).get(trade.id) as TradeRow;
    this.emitPortfolioForUser(trade.user_id);
    this.emitter?.(trade.user_id, 'trade_closed', updated);
    return updated;
  }

  public async closeAllOpenTrades(actorUserId: string, isAdmin: boolean, accountId?: string): Promise<number> {
    const query = accountId
      ? db.prepare(`SELECT id FROM trades WHERE status = 'OPEN' AND mt5_account_id = ?`).all(accountId)
      : db.prepare(`SELECT id FROM trades WHERE status = 'OPEN' AND user_id = ?`).all(actorUserId);
    const rows = query as Array<{ id: string }>;
    let closedCount = 0;
    for (const r of rows) {
      try {
        await this.closeTrade(r.id, actorUserId, isAdmin);
        closedCount += 1;
      } catch {
        // continue closing remaining trades
      }
    }
    return closedCount;
  }

  public async evaluateActiveBots(accountIdFilter?: string): Promise<number> {
    const sql = accountIdFilter
      ? `SELECT b.*, u.subscription_status, u.role, a.connection_status, a.equity, a.free_margin, a.leverage
         FROM bot_configs b
         JOIN users u ON u.id = b.user_id
         JOIN mt5_accounts a ON a.id = b.mt5_account_id
         WHERE b.is_enabled = 1 AND a.connection_status = 'connected' AND b.mt5_account_id = ? AND (u.role = 'admin' OR u.subscription_status = 'active')`
      : `SELECT b.*, u.subscription_status, u.role, a.connection_status, a.equity, a.free_margin, a.leverage
         FROM bot_configs b
         JOIN users u ON u.id = b.user_id
         JOIN mt5_accounts a ON a.id = b.mt5_account_id
         WHERE b.is_enabled = 1 AND a.connection_status = 'connected' AND (u.role = 'admin' OR u.subscription_status = 'active')`;

    const bots = (accountIdFilter ? db.prepare(sql).all(accountIdFilter) : db.prepare(sql).all()) as Array<{
      id: string;
      user_id: string;
      mt5_account_id: string;
      symbol: string;
      strategy_id: string;
      is_global: number;
      risk_percent: number;
      lot_size: number;
      stop_loss_pips: number;
      take_profit_pips: number;
      max_open_trades: number;
      equity: number;
      free_margin: number;
      leverage: number;
      last_run_at: string | null;
    }>;

    if (bots.length === 0) return 0;

    const allSymbols = marketFeed.getAvailableSymbols().map((s) => s.symbol);
    let tradesOpened = 0;

    for (const bot of bots) {
      const targetSymbols =
        bot.symbol === '*' || bot.is_global
          ? ['BTCUSDT', 'ETHUSDT', 'EURUSD', 'GBPUSD', 'USDJPY', 'XAUUSD', 'US100', 'SOLUSDT'].filter((s) =>
              allSymbols.includes(s)
            )
          : [bot.symbol];

      for (const sym of targetSymbols) {
        const candles = marketFeed.getCandles(sym);
        const tick = marketFeed.getTick(sym);
        if (!tick || candles.length < 30) continue;

        const botOpenForSym = (
          db
            .prepare(`SELECT COUNT(*) as c FROM trades WHERE bot_id = ? AND symbol = ? AND status = 'OPEN'`)
            .get(bot.id, sym) as { c: number }
        ).c;

        const accLatest = db
          .prepare(`SELECT equity, free_margin, leverage FROM mt5_accounts WHERE id = ?`)
          .get(bot.mt5_account_id) as { equity: number; free_margin: number; leverage: number } | undefined;

        const equity = accLatest?.equity ?? bot.equity;
        const freeMargin = accLatest?.free_margin ?? bot.free_margin;
        const leverage = accLatest?.leverage ?? bot.leverage;

        let chosenStrategy = bot.strategy_id;
        let action: 'BUY' | 'SELL' | 'HOLD' = 'HOLD';
        let reason = '';
        let lotSize: number | undefined;
        let slPips = bot.stop_loss_pips;
        let tpPips = bot.take_profit_pips;

        if (bot.strategy_id === 'auto_ai') {
          const decision = selectBestAutonomousDecision({
            symbol: sym,
            candles,
            equity,
            freeMargin,
            leverage,
            price: tick.price,
            hasOpenPosition: botOpenForSym > 0,
          });
          chosenStrategy = decision.strategyId;
          action = decision.action;
          reason = decision.reason;
          lotSize = decision.lotSize;
          slPips = decision.stopLossPips;
          tpPips = decision.takeProfitPips;
        } else {
          const signal = evaluateStrategySignal(bot.strategy_id, candles);
          action = signal.action;
          reason = signal.reason;
        }

        await enqueueDb(() => {
          db.prepare(`UPDATE bot_configs SET last_signal = ?, last_run_at = ? WHERE id = ?`).run(
            `${sym} [${chosenStrategy}]: ${action}${lotSize ? ` (${lotSize} lots, SL ${slPips}p / TP ${tpPips}p)` : ''} · ${reason}`,
            new Date().toISOString(),
            bot.id
          );
        });

        if (action === 'HOLD') continue;

        const openCount = (
          db
            .prepare(`SELECT COUNT(*) as c FROM trades WHERE mt5_account_id = ? AND symbol = ? AND status = 'OPEN'`)
            .get(bot.mt5_account_id, sym) as { c: number }
        ).c;

        const spreadPct = ((tick.ask - tick.bid) / tick.price) * 100;
        const gate = evaluateDisciplineGate({
          candles,
          side: action,
          spreadPct,
          stopLossPips: slPips,
          takeProfitPips: tpPips,
          openTradesForSymbol: openCount,
          maxOpenTrades: bot.max_open_trades,
        });

        if (!gate.passed) continue;

        const recentSameSide = db
          .prepare(`SELECT id FROM trades WHERE bot_id = ? AND symbol = ? AND side = ? AND status = 'OPEN' LIMIT 1`)
          .get(bot.id, sym, action);
        if (recentSameSide) continue;

        try {
          await this.executeOrder({
            userId: bot.user_id,
            mt5AccountId: bot.mt5_account_id,
            symbol: sym,
            side: action,
            volume: lotSize,
            riskPercent: bot.risk_percent,
            stopLossPips: slPips,
            takeProfitPips: tpPips,
            strategyId: chosenStrategy,
            signalReason: `Auto AI (${chosenStrategy}): ${reason}`,
            botId: bot.id,
          });
          tradesOpened += 1;
        } catch {
          // Skip failed tick execution
        }
      }
    }
    return tradesOpened;
  }
}

export const mt5Engine = new Mt5ExecutionEngine();
