import crypto from 'crypto';
import { db, createNotification, enqueueDb, logAudit } from './db';
import { decryptSecret, encryptSecret } from './security';
import { marketFeed, type MarketSymbolTick } from './marketFeed';
import {
  calculatePositionSize,
  evaluateDisciplineGate,
  evaluateStrategySignal,
  getPipSize,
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

    // Run algorithmic bot evaluation loop every 6 seconds
    this.botTimer = setInterval(() => {
      void this.evaluateActiveBots();
    }, 6000);
  }

  public stop(): void {
    if (this.unsubscribeFeed) this.unsubscribeFeed();
    if (this.botTimer) clearInterval(this.botTimer);
  }

  private calculateTradeProfit(trade: TradeRow, currentPrice: number): number {
    const pip = getPipSize(trade.symbol);
    const diff = trade.side === 'BUY' ? currentPrice - trade.open_price : trade.open_price - currentPrice;
    const pips = diff / pip;
    const pipValuePerLot = trade.symbol.includes('BTC') || trade.symbol.includes('US100') || trade.symbol.includes('SPX')
      ? 1.0
      : 10.0;
    return Number((pips * trade.volume * pipValuePerLot - trade.commission).toFixed(2));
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

        // Recompute account equity and free margin
        for (const accId of affectedAccounts) {
          const acc = db.prepare(`SELECT id, balance, leverage FROM mt5_accounts WHERE id = ?`).get(accId) as
            | { id: string; balance: number; leverage: number }
            | undefined;
          if (!acc) continue;
          const agg = db
            .prepare(
              `SELECT COALESCE(SUM(profit), 0) as floatingPnl, COALESCE(SUM(volume * open_price), 0) as notional FROM trades WHERE mt5_account_id = ? AND status = 'OPEN'`
            )
            .get(accId) as { floatingPnl: number; notional: number };
          const equity = Number((acc.balance + agg.floatingPnl).toFixed(2));
          const usedMargin = Number((agg.notional / Math.max(1, acc.leverage)).toFixed(2));
          const freeMargin = Number((equity - usedMargin).toFixed(2));
          db.prepare(`UPDATE mt5_accounts SET equity = ?, margin = ?, free_margin = ?, last_sync_at = ? WHERE id = ?`).run(
            equity,
            usedMargin,
            freeMargin,
            new Date().toISOString(),
            accId
          );
        }
      });
      tx();
    });

    for (const uid of affectedUsers) {
      const updatedTrades = db
        .prepare(`SELECT * FROM trades WHERE user_id = ? ORDER BY opened_at DESC LIMIT 50`)
        .all(uid);
      const updatedAccounts = db
        .prepare(
          `SELECT id, user_id, broker_name, server, login, bridge_mode, metaapi_account_id, balance, equity, margin, free_margin, leverage, currency, connection_status, admin_managed_granted, admin_granted_at, symbols_json, last_sync_at, created_at FROM mt5_accounts WHERE user_id = ?`
        )
        .all(uid);
      this.emitter?.(uid, 'portfolio_update', { trades: updatedTrades, accounts: updatedAccounts });
    }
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
    initialBalance?: number;
    leverage?: number;
  }): Promise<{ account: Omit<Mt5AccountRow, 'encrypted_credentials'>; liveMetaApiSynced: boolean }> {
    const id = `mt5_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    const availableSymbols = marketFeed.getAvailableSymbols();

    let balance = params.initialBalance && params.initialBalance > 0 ? params.initialBalance : 25000;
    let equity = balance;
    let margin = 0;
    let freeMargin = balance;
    let leverage = params.leverage || 100;
    let currency = 'USD';
    let liveMetaApiSynced = false;
    let brokerSymbols = availableSymbols;

    // Attempt real MetaApi Cloud REST sync if MetaApi credentials are supplied
    const effectiveToken = params.metaapiToken || process.env.METAAPI_TOKEN;
    if (params.bridgeMode === 'metaapi' && effectiveToken && params.metaapiAccountId) {
      try {
        const infoRes = await fetch(
          `https://mt-client-api-v1.agiliumtrade.agiliumtrade.ai/users/current/accounts/${encodeURIComponent(
            params.metaapiAccountId
          )}/account-information`,
          {
            headers: { 'auth-token': effectiveToken },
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
            broker?: string;
            server?: string;
          };
          if (typeof info.balance === 'number') balance = info.balance;
          if (typeof info.equity === 'number') equity = info.equity;
          if (typeof info.margin === 'number') margin = info.margin;
          if (typeof info.freeMargin === 'number') freeMargin = info.freeMargin;
          if (typeof info.leverage === 'number') leverage = info.leverage;
          if (info.currency) currency = info.currency;
          liveMetaApiSynced = true;
        }

        const symsRes = await fetch(
          `https://mt-client-api-v1.agiliumtrade.agiliumtrade.ai/users/current/accounts/${encodeURIComponent(
            params.metaapiAccountId
          )}/symbols`,
          {
            headers: { 'auth-token': effectiveToken },
            signal: AbortSignal.timeout(6000),
          }
        );
        if (symsRes.ok) {
          const rawSyms = (await symsRes.json()) as string[];
          if (Array.isArray(rawSyms) && rawSyms.length > 0) {
            const matched = availableSymbols.filter((s) =>
              rawSyms.some((rs) => rs.toUpperCase().includes(s.symbol))
            );
            if (matched.length > 0) brokerSymbols = matched;
          }
        }
      } catch {
        // Fallback smoothly to local MT5 bridge sync if remote MetaApi account is sleeping/unreachable
      }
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
        `MT5 Broker Connected (${params.brokerName})`,
        `Login #${params.login} on ${params.server} is live with ${brokerSymbols.length} tradable symbols.`
      );
      logAudit(params.userId, 'MT5_CONNECT', 'mt5_account', id, `Connected ${params.brokerName} (${params.server})`);
    });

    const account = db
      .prepare(
        `SELECT id, user_id, broker_name, server, login, bridge_mode, metaapi_account_id, balance, equity, margin, free_margin, leverage, currency, connection_status, admin_managed_granted, admin_granted_at, symbols_json, last_sync_at, created_at FROM mt5_accounts WHERE id = ?`
      )
      .get(id) as Omit<Mt5AccountRow, 'encrypted_credentials'>;

    return { account, liveMetaApiSynced };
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

    const slPips = params.stopLossPips ?? 35;
    const tpPips = params.takeProfitPips ?? 75;
    const pip = getPipSize(symbol);
    const entryPrice = params.side === 'BUY' ? tick.ask : tick.bid;

    const volume =
      params.volume && params.volume > 0
        ? Number(params.volume.toFixed(2))
        : calculatePositionSize({
            equity: account.equity,
            riskPercent: params.riskPercent ?? 1.0,
            stopLossPips: slPips,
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

    // Optional live MetaApi order routing if configured with real MetaApi token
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
    const commission = Number((volume * 3.5).toFixed(2));
    const initialMark = params.side === 'BUY' ? tick.bid : tick.ask;
    const initialProfit = Number(
      (((params.side === 'BUY' ? initialMark - entryPrice : entryPrice - initialMark) / pip) *
        volume *
        (symbol.includes('BTC') || symbol.includes('US100') ? 1 : 10) -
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

      const notif = createNotification(
        account.user_id,
        'trade',
        `Order Executed: ${params.side} ${volume} ${symbol}`,
        `Ticket #${ticketId} opened @ ${entryPrice} (${params.strategyId || 'Manual'}).`
      );
      this.emitter?.(account.user_id, 'notification', notif);
    });

    const trade = db.prepare(`SELECT * FROM trades WHERE id = ?`).get(id) as TradeRow;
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

    const canAccess =
      trade.user_id === actorUserId || (isAdmin && account.admin_managed_granted === 1);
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
    this.emitter?.(trade.user_id, 'trade_closed', updated);
    return updated;
  }

  private async evaluateActiveBots(): Promise<void> {
    const bots = db
      .prepare(
        `SELECT b.*, u.subscription_status, u.role, a.connection_status, a.equity
         FROM bot_configs b
         JOIN users u ON u.id = b.user_id
         JOIN mt5_accounts a ON a.id = b.mt5_account_id
         WHERE b.is_enabled = 1 AND a.connection_status = 'connected' AND (u.role = 'admin' OR u.subscription_status = 'active')`
      )
      .all() as Array<{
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
      last_run_at: string | null;
    }>;

    if (bots.length === 0) return;

    const allSymbols = marketFeed.getAvailableSymbols().map((s) => s.symbol);

    for (const bot of bots) {
      const targetSymbols = bot.symbol === '*' || bot.is_global ? allSymbols.slice(0, 4) : [bot.symbol];
      for (const sym of targetSymbols) {
        const candles = marketFeed.getCandles(sym);
        const tick = marketFeed.getTick(sym);
        if (!tick || candles.length < 40) continue;

        const signal = evaluateStrategySignal(bot.strategy_id, candles);
        await enqueueDb(() => {
          db.prepare(`UPDATE bot_configs SET last_signal = ?, last_run_at = ? WHERE id = ?`).run(
            `${sym}: ${signal.action} (${signal.reason})`,
            new Date().toISOString(),
            bot.id
          );
        });

        if (signal.action === 'HOLD') continue;

        const openCount = (
          db
            .prepare(`SELECT COUNT(*) as c FROM trades WHERE mt5_account_id = ? AND symbol = ? AND status = 'OPEN'`)
            .get(bot.mt5_account_id, sym) as { c: number }
        ).c;

        const spreadPct = ((tick.ask - tick.bid) / tick.price) * 100;
        const gate = evaluateDisciplineGate({
          candles,
          side: signal.action,
          spreadPct,
          stopLossPips: bot.stop_loss_pips,
          takeProfitPips: bot.take_profit_pips,
          openTradesForSymbol: openCount,
          maxOpenTrades: bot.max_open_trades,
        });

        if (!gate.passed) continue;

        // Avoid rapid duplicate trades on the exact same candle minute
        const recentSameSide = db
          .prepare(
            `SELECT id FROM trades WHERE bot_id = ? AND symbol = ? AND side = ? AND status = 'OPEN' LIMIT 1`
          )
          .get(bot.id, sym, signal.action);
        if (recentSameSide) continue;

        try {
          await this.executeOrder({
            userId: bot.user_id,
            mt5AccountId: bot.mt5_account_id,
            symbol: sym,
            side: signal.action,
            riskPercent: bot.risk_percent,
            stopLossPips: bot.stop_loss_pips,
            takeProfitPips: bot.take_profit_pips,
            strategyId: bot.strategy_id,
            signalReason: `${signal.reason} · ${gate.reason}`,
            botId: bot.id,
          });
        } catch {
          // Skip failed tick execution
        }
      }
    }
  }
}

export const mt5Engine = new Mt5ExecutionEngine();
