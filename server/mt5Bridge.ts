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

const METAAPI_PROVISIONING_URL = 'https://mt-provisioning-api-v1.agiliumtrade.agiliumtrade.ai';
const METAAPI_CLIENT_URL = 'https://mt-client-api-v1.agiliumtrade.agiliumtrade.ai';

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

export interface AgentExecutionOutcome {
  botId: string;
  symbol: string;
  opened: boolean;
  side: 'BUY' | 'SELL' | 'HOLD';
  strategyId: string;
  ticketId?: string;
  reason: string;
  error?: string;
}

interface MetaApiPosition {
  id?: string;
  symbol?: string;
  type?: string;
  volume?: number;
  openPrice?: number;
  currentPrice?: number;
  stopLoss?: number;
  takeProfit?: number;
  profit?: number;
  commission?: number;
  swap?: number;
  time?: string;
  comment?: string;
}

interface MetaApiDeal {
  id?: string;
  positionId?: string;
  orderId?: string;
  symbol?: string;
  type?: string;
  entryType?: string;
  volume?: number;
  price?: number;
  profit?: number;
  commission?: number;
  swap?: number;
  time?: string;
  comment?: string;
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

  const stopLossPips = Math.min(180, Math.max(15, Math.round(rawAtrPips * 1.5)));
  const takeProfitPips = Math.min(420, Math.max(28, Math.round(stopLossPips * 1.9)));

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
    if (ema9 >= ema21) bullScore += 1;
    else bearScore += 1;
    if (hist >= 0) bullScore += 1;
    else bearScore += 1;
    if (rsi >= 50) bullScore += 1;
    else bearScore += 1;
    if (vel >= 0) bullScore += 1;
    else bearScore += 1;

    if (bullScore > bearScore || (bullScore === bearScore && ema9 >= ema21)) {
      best = {
        strategyId: 'freqtrade_ema_rsi',
        action: 'BUY',
        confidence: bullScore >= 3 ? 0.77 : 0.72,
        reason: `Multi-factor bullish regime (${bullScore}/4 aligned: EMA/MACD/RSI ${rsi.toFixed(1)})`,
      };
    } else {
      best = {
        strategyId: 'canslim_momentum',
        action: 'SELL',
        confidence: bearScore >= 3 ? 0.77 : 0.72,
        reason: `Multi-factor bearish regime (${bearScore}/4 aligned: EMA/MACD/RSI ${rsi.toFixed(1)})`,
      };
    }
  }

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
  private lastMetaApiSync = new Map<string, number>();

  public start(emitter: WsEventEmitter): void {
    this.emitter = emitter;
    this.unsubscribeFeed = marketFeed.subscribe((ticks) => {
      const now = Date.now();
      if (now - this.lastPriceEval < 1000) return;
      this.lastPriceEval = now;
      void this.reconcileOpenTrades(ticks).catch((err) => {
        console.error('[Mt5Engine] reconcileOpenTrades error:', err instanceof Error ? err.message : err);
      });
    });

    this.botTimer = setInterval(() => {
      void this.evaluateActiveBots().catch((err) => {
        console.error('[Mt5Engine] evaluateActiveBots error:', err instanceof Error ? err.message : err);
      });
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

  private getStoredAccountCreds(account: Mt5AccountRow): {
    password?: string;
    metaapiToken?: string;
    mt5BridgeUrl?: string;
  } {
    if (!account.encrypted_credentials) return {};
    const dec = decryptSecret(account.encrypted_credentials);
    if (!dec) return {};
    try {
      return JSON.parse(dec) as { password?: string; metaapiToken?: string; mt5BridgeUrl?: string };
    } catch {
      return {};
    }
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
    const acc = db.prepare(`SELECT id, balance, leverage, bridge_mode FROM mt5_accounts WHERE id = ?`).get(accountId) as
      | { id: string; balance: number; leverage: number; bridge_mode: string }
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
      .prepare(`SELECT * FROM trades WHERE user_id = ? ORDER BY opened_at DESC LIMIT 150`)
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
    const openTrades = db
      .prepare(
        `SELECT t.* FROM trades t
         JOIN mt5_accounts a ON a.id = t.mt5_account_id
         WHERE t.status = 'OPEN' AND a.bridge_mode != 'metaapi'`
      )
      .all() as TradeRow[];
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

  private async provisionOrResolveMetaApiAccount(params: {
    brokerName: string;
    server: string;
    login: string;
    password: string;
    token: string;
    existingAccountId?: string;
  }): Promise<{ metaapiAccountId: string; connectionStatus: string }> {
    const headers = {
      'Content-Type': 'application/json',
      'auth-token': params.token,
    };

    let accountId = params.existingAccountId?.trim() || '';

    if (!accountId) {
      const listRes = await fetch(`${METAAPI_PROVISIONING_URL}/users/current/accounts`, {
        headers: { 'auth-token': params.token },
        signal: AbortSignal.timeout(7000),
      });
      if (!listRes.ok) {
        const errBody = await listRes.text().catch(() => '');
        throw new Error(
          `MetaApi authentication failed (${listRes.status}): ${errBody || 'Verify your MetaApi Auth Token.'}`
        );
      }
      const existingAccounts = (await listRes.json()) as Array<{
        _id?: string;
        id?: string;
        login?: string;
        server?: string;
        state?: string;
        connectionStatus?: string;
      }>;
      const found = existingAccounts.find(
        (a) =>
          String(a.login || '').trim() === params.login.trim() &&
          String(a.server || '').trim().toLowerCase() === params.server.trim().toLowerCase()
      );
      if (found) {
        accountId = String(found._id || found.id || '');
      }
    }

    if (!accountId) {
      const createRes = await fetch(`${METAAPI_PROVISIONING_URL}/users/current/accounts`, {
        method: 'POST',
        headers: {
          ...headers,
          'transaction-id': crypto.randomBytes(16).toString('hex'),
        },
        body: JSON.stringify({
          name: `${params.brokerName} #${params.login}`.slice(0, 64),
          type: 'cloud-g2',
          login: params.login.trim(),
          password: params.password,
          server: params.server.trim(),
          platform: 'mt5',
          magic: 202601,
          quoteStreamingIntervalInSeconds: 2.5,
        }),
        signal: AbortSignal.timeout(10000),
      });

      if (!createRes.ok) {
        const txt = await createRes.text().catch(() => '');
        let detail = txt;
        try {
          const parsed = JSON.parse(txt) as { message?: string; error?: string };
          detail = parsed.message || parsed.error || txt;
        } catch {
          // keep text
        }
        throw new Error(`MetaApi rejected MT5 provisioning (${createRes.status}): ${detail}`);
      }

      const created = (await createRes.json()) as { id?: string; _id?: string; state?: string };
      accountId = String(created.id || created._id || '');
      if (!accountId) {
        throw new Error('MetaApi did not return an account ID after provisioning.');
      }
    }

    // Ensure deployed
    const checkRes = await fetch(
      `${METAAPI_PROVISIONING_URL}/users/current/accounts/${encodeURIComponent(accountId)}`,
      { headers: { 'auth-token': params.token }, signal: AbortSignal.timeout(6000) }
    );
    let connStatus = 'CREATED';
    if (checkRes.ok) {
      const info = (await checkRes.json()) as { state?: string; connectionStatus?: string };
      connStatus = info.connectionStatus || info.state || 'CREATED';
      if (info.state !== 'DEPLOYED' && info.state !== 'DEPLOYING') {
        await fetch(
          `${METAAPI_PROVISIONING_URL}/users/current/accounts/${encodeURIComponent(accountId)}/deploy`,
          { method: 'POST', headers: { 'auth-token': params.token }, signal: AbortSignal.timeout(6000) }
        ).catch(() => undefined);
      }
    }

    // Brief wait (up to 9s) for newly provisioned MT5 terminal to reach CONNECTED state
    for (let i = 0; i < 6 && connStatus !== 'CONNECTED'; i += 1) {
      await new Promise((r) => setTimeout(r, 1500));
      const pollRes = await fetch(
        `${METAAPI_PROVISIONING_URL}/users/current/accounts/${encodeURIComponent(accountId)}`,
        { headers: { 'auth-token': params.token }, signal: AbortSignal.timeout(4000) }
      ).catch(() => null);
      if (pollRes?.ok) {
        const pollJson = (await pollRes.json()) as { connectionStatus?: string; state?: string };
        connStatus = pollJson.connectionStatus || pollJson.state || connStatus;
        if (connStatus === 'CONNECTED') break;
      }
    }

    return { metaapiAccountId: accountId, connectionStatus: connStatus };
  }

  private async fetchMetaApiBrokerState(accountId: string, token: string): Promise<{
    balance?: number;
    equity?: number;
    margin?: number;
    freeMargin?: number;
    leverage?: number;
    currency?: string;
    brokerSymbols?: Array<{ symbol: string; name: string; assetClass: string; digits: number }>;
    positions?: MetaApiPosition[];
    deals?: MetaApiDeal[];
    synced: boolean;
    errorMessage?: string;
  }> {
    const catalog = marketFeed.getAvailableSymbols();
    const result: {
      balance?: number;
      equity?: number;
      margin?: number;
      freeMargin?: number;
      leverage?: number;
      currency?: string;
      brokerSymbols?: Array<{ symbol: string; name: string; assetClass: string; digits: number }>;
      positions?: MetaApiPosition[];
      deals?: MetaApiDeal[];
      synced: boolean;
      errorMessage?: string;
    } = { synced: false };

    const now = new Date();
    const start = new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000).toISOString();
    const end = now.toISOString();
    const base = `${METAAPI_CLIENT_URL}/users/current/accounts/${encodeURIComponent(accountId)}`;
    const headers = { 'auth-token': token };

    const [infoRes, symsRes, posRes, dealsRes] = await Promise.allSettled([
      fetch(`${base}/account-information`, { headers, signal: AbortSignal.timeout(6500) }),
      fetch(`${base}/symbols`, { headers, signal: AbortSignal.timeout(6000) }),
      fetch(`${base}/positions`, { headers, signal: AbortSignal.timeout(6500) }),
      fetch(`${base}/history-deals/time/${encodeURIComponent(start)}/${encodeURIComponent(end)}`, {
        headers,
        signal: AbortSignal.timeout(6500),
      }),
    ]);

    if (infoRes.status === 'fulfilled') {
      if (infoRes.value.ok) {
        const info = (await infoRes.value.json()) as {
          balance?: number;
          equity?: number;
          margin?: number;
          freeMargin?: number;
          leverage?: number;
          currency?: string;
        };
        Object.assign(result, info, { synced: true });
      } else {
        const errTxt = await infoRes.value.text().catch(() => '');
        result.errorMessage = errTxt || `MetaApi account-information returned HTTP ${infoRes.value.status}`;
      }
    }

    if (symsRes.status === 'fulfilled' && symsRes.value.ok) {
      const rawSyms = (await symsRes.value.json()) as string[];
      if (Array.isArray(rawSyms) && rawSyms.length > 0) {
        const matched = catalog.filter((s) =>
          rawSyms.some((rs) => rs.toUpperCase().replace(/[^A-Z0-9]/g, '').includes(s.symbol.replace(/USDT$/, '')))
        );
        const extras = rawSyms
          .filter((rs) => !matched.some((m) => m.symbol.toUpperCase() === rs.toUpperCase()))
          .slice(0, 40)
          .map((rs) => ({ symbol: rs, name: `${rs} (MT5 Broker)`, assetClass: 'Forex', digits: 5 }));
        result.brokerSymbols = [...matched, ...extras];
      }
    }

    if (posRes.status === 'fulfilled' && posRes.value.ok) {
      const positions = (await posRes.value.json()) as MetaApiPosition[];
      if (Array.isArray(positions)) {
        result.positions = positions;
      }
    }

    if (dealsRes.status === 'fulfilled' && dealsRes.value.ok) {
      const deals = (await dealsRes.value.json()) as MetaApiDeal[];
      if (Array.isArray(deals)) {
        result.deals = deals;
      }
    }

    return result;
  }

  private upsertMetaApiPositionsAndHistorySync(
    account: Mt5AccountRow,
    positions?: MetaApiPosition[],
    deals?: MetaApiDeal[]
  ): void {
    const now = new Date().toISOString();

    if (Array.isArray(positions)) {
      const activeTickets = new Set<string>();
      for (const pos of positions) {
        const ticketId = String(pos.id || '').trim();
        if (!ticketId) continue;
        activeTickets.add(ticketId);

        const sym = String(pos.symbol || 'EURUSD').toUpperCase();
        const side: 'BUY' | 'SELL' = String(pos.type || '').includes('SELL') ? 'SELL' : 'BUY';
        const volume = Number(pos.volume || 0.01);
        const openPrice = Number(pos.openPrice || 0);
        const currentPrice = Number(pos.currentPrice || openPrice);
        const sl = typeof pos.stopLoss === 'number' ? pos.stopLoss : null;
        const tp = typeof pos.takeProfit === 'number' ? pos.takeProfit : null;
        const profit = Number((pos.profit ?? 0).toFixed(2));
        const commission = Number((pos.commission ?? 0).toFixed(2));
        const swap = Number((pos.swap ?? 0).toFixed(2));
        const openedAt = pos.time || now;

        const existing = db
          .prepare(`SELECT id FROM trades WHERE mt5_account_id = ? AND ticket_id = ? LIMIT 1`)
          .get(account.id, ticketId) as { id: string } | undefined;

        if (existing) {
          db.prepare(
            `UPDATE trades SET current_price = ?, sl = ?, tp = ?, profit = ?, commission = ?, swap = ?, status = 'OPEN', closed_at = NULL WHERE id = ?`
          ).run(currentPrice, sl, tp, profit, commission, swap, existing.id);
        } else {
          db.prepare(
            `INSERT INTO trades (
              id, user_id, mt5_account_id, bot_id, ticket_id, symbol, side, volume,
              open_price, current_price, sl, tp, profit, commission, swap, strategy_id, signal_reason, status, opened_at
            ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'mt5_terminal', ?, 'OPEN', ?)`
          ).run(
            `trd_${crypto.randomUUID()}`,
            account.user_id,
            account.id,
            ticketId,
            sym,
            side,
            volume,
            openPrice,
            currentPrice,
            sl,
            tp,
            profit,
            commission,
            swap,
            pos.comment || 'Synced from Live MT5 Account',
            openedAt
          );
        }
      }

      // Any OPEN trade in DB for this MetaApi account that is no longer open on MT5 is closed
      const dbOpen = db
        .prepare(`SELECT id, ticket_id FROM trades WHERE mt5_account_id = ? AND status = 'OPEN'`)
        .all(account.id) as Array<{ id: string; ticket_id: string }>;
      for (const row of dbOpen) {
        if (!activeTickets.has(row.ticket_id)) {
          db.prepare(`UPDATE trades SET status = 'CLOSED', closed_at = COALESCE(closed_at, ?) WHERE id = ?`).run(
            now,
            row.id
          );
        }
      }
    }

    if (Array.isArray(deals)) {
      const closedDeals = deals
        .filter((d) => d.entryType === 'DEAL_ENTRY_OUT' || d.entryType === 'DEAL_ENTRY_INOUT')
        .slice(-50);
      for (const deal of closedDeals) {
        const ticketId = String(deal.positionId || deal.id || '').trim();
        if (!ticketId) continue;
        const sym = String(deal.symbol || 'EURUSD').toUpperCase();
        const existing = db
          .prepare(`SELECT id FROM trades WHERE mt5_account_id = ? AND ticket_id = ? LIMIT 1`)
          .get(account.id, ticketId) as { id: string } | undefined;

        const profit = Number((deal.profit ?? 0).toFixed(2));
        const exitPrice = Number(deal.price || 0);
        const closedAt = deal.time || now;

        if (existing) {
          db.prepare(
            `UPDATE trades SET status = 'CLOSED', close_price = COALESCE(?, close_price), current_price = COALESCE(?, current_price), profit = ?, closed_at = COALESCE(closed_at, ?) WHERE id = ?`
          ).run(exitPrice || null, exitPrice || null, profit, closedAt, existing.id);
        } else {
          const side: 'BUY' | 'SELL' = String(deal.type || '').includes('SELL') ? 'BUY' : 'SELL';
          db.prepare(
            `INSERT INTO trades (
              id, user_id, mt5_account_id, bot_id, ticket_id, symbol, side, volume,
              open_price, current_price, close_price, sl, tp, profit, commission, swap, strategy_id, signal_reason, status, opened_at, closed_at
            ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, 'mt5_terminal', ?, 'CLOSED', ?, ?)`
          ).run(
            `trd_${crypto.randomUUID()}`,
            account.user_id,
            account.id,
            ticketId,
            sym,
            side,
            Number(deal.volume || 0.01),
            exitPrice,
            exitPrice,
            exitPrice,
            profit,
            Number((deal.commission ?? 0).toFixed(2)),
            Number((deal.swap ?? 0).toFixed(2)),
            deal.comment || 'MT5 Closed Deal History',
            closedAt,
            closedAt
          );
        }
      }
    }
  }

  public async syncLiveAccountsForUser(userId: string, force = false): Promise<void> {
    const accounts = db
      .prepare(`SELECT * FROM mt5_accounts WHERE user_id = ? AND connection_status = 'connected' AND bridge_mode = 'metaapi'`)
      .all(userId) as Mt5AccountRow[];
    const now = Date.now();

    for (const acc of accounts) {
      if (!acc.metaapi_account_id) continue;
      const last = this.lastMetaApiSync.get(acc.id) || 0;
      if (!force && now - last < 5000) continue;
      this.lastMetaApiSync.set(acc.id, now);

      const creds = this.getStoredAccountCreds(acc);
      const token = creds.metaapiToken || process.env.METAAPI_TOKEN;
      if (!token) continue;

      const remote = await this.fetchMetaApiBrokerState(acc.metaapi_account_id, token).catch(() => null);
      if (!remote?.synced) continue;

      await enqueueDb(() => {
        db.prepare(
          `UPDATE mt5_accounts SET
            balance = COALESCE(?, balance),
            equity = COALESCE(?, equity),
            margin = COALESCE(?, margin),
            free_margin = COALESCE(?, free_margin),
            leverage = COALESCE(?, leverage),
            currency = COALESCE(?, currency),
            symbols_json = COALESCE(?, symbols_json),
            last_sync_at = ?
           WHERE id = ?`
        ).run(
          remote.balance ?? null,
          remote.equity ?? null,
          remote.margin ?? null,
          remote.freeMargin ?? null,
          remote.leverage ?? null,
          remote.currency ?? null,
          remote.brokerSymbols ? JSON.stringify(remote.brokerSymbols) : null,
          new Date().toISOString(),
          acc.id
        );
        this.upsertMetaApiPositionsAndHistorySync(acc, remote.positions, remote.deals);
      });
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
    mt5BridgeUrl?: string;
  }): Promise<{ account: Omit<Mt5AccountRow, 'encrypted_credentials'>; liveMetaApiSynced: boolean; connectionNote?: string }> {
    const id = `mt5_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    const availableSymbols = marketFeed.getAvailableSymbols();

    let balance = 10000;
    let equity = 10000;
    let margin = 0;
    let freeMargin = 10000;
    let leverage = 100;
    let currency = 'USD';
    let liveMetaApiSynced = false;
    let brokerSymbols: Array<{ symbol: string; name: string; assetClass: string; digits: number }> = availableSymbols;
    let resolvedMetaApiId = params.metaapiAccountId?.trim() || null;
    let initialPositions: MetaApiPosition[] | undefined;
    let initialDeals: MetaApiDeal[] | undefined;
    let connectionNote: string | undefined;

    const effectiveToken = params.metaapiToken?.trim() || process.env.METAAPI_TOKEN?.trim() || '';
    const effectiveBridgeUrl = params.mt5BridgeUrl?.trim() || process.env.MT5_BRIDGE_URL?.trim() || '';

    if (params.bridgeMode === 'metaapi') {
      if (!effectiveToken) {
        throw new Error(
          'MetaApi Auth Token is required to connect a live MT5 account (e.g. Deriv-Demo). Enter your MetaApi token or switch to Paper Bridge mode.'
        );
      }
      const prov = await this.provisionOrResolveMetaApiAccount({
        brokerName: params.brokerName.trim(),
        server: params.server.trim(),
        login: params.login.trim(),
        password: params.password,
        token: effectiveToken,
        existingAccountId: resolvedMetaApiId || undefined,
      });
      resolvedMetaApiId = prov.metaapiAccountId;

      const remote = await this.fetchMetaApiBrokerState(resolvedMetaApiId, effectiveToken);
      if (remote.synced) {
        if (typeof remote.balance === 'number') balance = remote.balance;
        if (typeof remote.equity === 'number') equity = remote.equity;
        if (typeof remote.margin === 'number') margin = remote.margin;
        if (typeof remote.freeMargin === 'number') freeMargin = remote.freeMargin;
        if (typeof remote.leverage === 'number') leverage = remote.leverage;
        if (remote.currency) currency = remote.currency;
        if (remote.brokerSymbols && remote.brokerSymbols.length > 0) brokerSymbols = remote.brokerSymbols;
        initialPositions = remote.positions;
        initialDeals = remote.deals;
        liveMetaApiSynced = true;
      } else {
        connectionNote =
          remote.errorMessage ||
          `MetaApi terminal provisioned (${prov.connectionStatus}). Click Sync Positions once MetaQuotes finishes handshake.`;
      }
    } else if (effectiveBridgeUrl) {
      const bridgeRes = await fetch(`${effectiveBridgeUrl.replace(/\/+$/, '')}/connect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          brokerName: params.brokerName.trim(),
          server: params.server.trim(),
          login: params.login.trim(),
          password: params.password,
        }),
        signal: AbortSignal.timeout(8000),
      }).catch((err) => {
        throw new Error(`Unable to reach MT5 Bridge URL: ${err instanceof Error ? err.message : 'Network error'}`);
      });

      if (!bridgeRes.ok) {
        const txt = await bridgeRes.text().catch(() => '');
        throw new Error(`MT5 Bridge rejected login (${bridgeRes.status}): ${txt}`);
      }
      const bData = (await bridgeRes.json()) as {
        balance?: number;
        equity?: number;
        margin?: number;
        freeMargin?: number;
        leverage?: number;
        currency?: string;
        symbols?: string[];
        positions?: MetaApiPosition[];
      };
      if (typeof bData.balance === 'number') balance = bData.balance;
      if (typeof bData.equity === 'number') equity = bData.equity;
      if (typeof bData.margin === 'number') margin = bData.margin;
      if (typeof bData.freeMargin === 'number') freeMargin = bData.freeMargin;
      if (typeof bData.leverage === 'number') leverage = bData.leverage;
      if (bData.currency) currency = bData.currency;
      initialPositions = bData.positions;
      liveMetaApiSynced = true;
    }

    const encrypted = encryptSecret(
      JSON.stringify({
        password: params.password,
        metaapiToken: params.metaapiToken?.trim() || '',
        mt5BridgeUrl: effectiveBridgeUrl,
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
        resolvedMetaApiId,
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

      const insertedAcc = db.prepare(`SELECT * FROM mt5_accounts WHERE id = ?`).get(id) as Mt5AccountRow;
      if (initialPositions || initialDeals) {
        this.upsertMetaApiPositionsAndHistorySync(insertedAcc, initialPositions, initialDeals);
      }

      createNotification(
        params.userId,
        'mt5',
        `MT5 ${liveMetaApiSynced ? 'Live Terminal Linked' : 'Paper Bridge Linked'} (${params.brokerName})`,
        `Login #${params.login} on ${params.server} synced ${brokerSymbols.length} symbols (${balance.toFixed(2)} ${currency}).`
      );
      logAudit(
        params.userId,
        'MT5_CONNECT',
        'mt5_account',
        id,
        `Linked ${params.brokerName} (${params.server}) via ${params.bridgeMode}${liveMetaApiSynced ? ' [Live Synced]' : ''}`
      );
    });

    const account = db
      .prepare(
        `SELECT id, user_id, broker_name, server, login, bridge_mode, metaapi_account_id, balance, equity, margin, free_margin, leverage, currency, connection_status, admin_managed_granted, admin_granted_at, symbols_json, last_sync_at, created_at FROM mt5_accounts WHERE id = ?`
      )
      .get(id) as Omit<Mt5AccountRow, 'encrypted_credentials'>;

    return { account, liveMetaApiSynced, connectionNote };
  }

  public async syncAccountSymbols(
    accountId: string,
    userId: string
  ): Promise<{ symbolsCount: number; syncedFromMetaApi: boolean; openPositionsCount: number }> {
    const acc = db.prepare(`SELECT * FROM mt5_accounts WHERE id = ?`).get(accountId) as Mt5AccountRow | undefined;
    if (!acc || acc.user_id !== userId) {
      throw new Error('MT5 account not found.');
    }

    let symbols = marketFeed.getAvailableSymbols();
    let syncedFromMetaApi = false;
    let openPositionsCount = 0;

    if (acc.bridge_mode === 'metaapi' && acc.metaapi_account_id) {
      const creds = this.getStoredAccountCreds(acc);
      const token = creds.metaapiToken || process.env.METAAPI_TOKEN;
      if (!token) {
        throw new Error('MetaApi token missing for live MT5 sync.');
      }
      const remote = await this.fetchMetaApiBrokerState(acc.metaapi_account_id, token);
      if (remote.brokerSymbols && remote.brokerSymbols.length > 0) {
        symbols = remote.brokerSymbols;
      }
      if (!remote.synced) {
        throw new Error(remote.errorMessage || 'MetaApi terminal is still connecting. Retry in a few seconds.');
      }
      syncedFromMetaApi = true;
      openPositionsCount = remote.positions?.length || 0;
      await enqueueDb(() => {
        db.prepare(
          `UPDATE mt5_accounts SET
            balance = COALESCE(?, balance),
            equity = COALESCE(?, equity),
            margin = COALESCE(?, margin),
            free_margin = COALESCE(?, free_margin),
            leverage = COALESCE(?, leverage),
            currency = COALESCE(?, currency),
            symbols_json = ?,
            last_sync_at = ?
           WHERE id = ?`
        ).run(
          remote.balance ?? null,
          remote.equity ?? null,
          remote.margin ?? null,
          remote.freeMargin ?? null,
          remote.leverage ?? null,
          remote.currency ?? null,
          JSON.stringify(symbols),
          new Date().toISOString(),
          acc.id
        );
        this.upsertMetaApiPositionsAndHistorySync(acc, remote.positions, remote.deals);
      });
      this.emitPortfolioForUser(acc.user_id);
      return { symbolsCount: symbols.length, syncedFromMetaApi, openPositionsCount };
    }

    await enqueueDb(() => {
      db.prepare(`UPDATE mt5_accounts SET symbols_json = ?, last_sync_at = ? WHERE id = ?`).run(
        JSON.stringify(symbols),
        new Date().toISOString(),
        acc.id
      );
    });
    return { symbolsCount: symbols.length, syncedFromMetaApi, openPositionsCount };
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

    const account = db.prepare(`SELECT * FROM mt5_accounts WHERE id = ?`).get(params.mt5AccountId) as
      | Mt5AccountRow
      | undefined;
    if (!account) {
      throw new Error('MT5 account not found.');
    }
    if (account.connection_status !== 'connected') {
      throw new Error('MT5 broker account is currently disconnected.');
    }

    if (!tick && account.bridge_mode !== 'metaapi') {
      throw new Error(`Symbol ${symbol} is not streaming on the connected broker bridge.`);
    }

    const slPips = params.stopLossPips ?? 0;
    const tpPips = params.takeProfitPips ?? 0;
    const pip = getPipSize(symbol);
    const digits = tick?.digits ?? 5;
    const entryPrice = tick ? (params.side === 'BUY' ? tick.ask : tick.bid) : 1.0;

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
      tick && slPips > 0
        ? Number((params.side === 'BUY' ? entryPrice - slPips * pip : entryPrice + slPips * pip).toFixed(digits))
        : null;
    const tp =
      tick && tpPips > 0
        ? Number((params.side === 'BUY' ? entryPrice + tpPips * pip : entryPrice - tpPips * pip).toFixed(digits))
        : null;

    let remoteTicketId: string | null = null;
    const creds = this.getStoredAccountCreds(account);

    if (account.bridge_mode === 'metaapi') {
      const token = creds.metaapiToken || process.env.METAAPI_TOKEN;
      if (!token || !account.metaapi_account_id) {
        throw new Error('Live MT5 MetaApi credentials missing. Reconnect with a valid MetaApi token.');
      }

      const tradeRes = await fetch(
        `${METAAPI_CLIENT_URL}/users/current/accounts/${encodeURIComponent(account.metaapi_account_id)}/trade`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'auth-token': token },
          body: JSON.stringify({
            actionType: params.side === 'BUY' ? 'ORDER_TYPE_BUY' : 'ORDER_TYPE_SELL',
            symbol,
            volume,
            ...(sl !== null ? { stopLoss: sl } : {}),
            ...(tp !== null ? { takeProfit: tp } : {}),
            comment: `QB:${(params.strategyId || 'manual').slice(0, 20)}`,
          }),
          signal: AbortSignal.timeout(8000),
        }
      );

      const resText = await tradeRes.text().catch(() => '');
      let resJson: {
        numericCode?: number;
        stringCode?: string;
        message?: string;
        orderId?: string;
        positionId?: string;
      } = {};
      try {
        resJson = JSON.parse(resText) as typeof resJson;
      } catch {
        // non-json response
      }

      if (!tradeRes.ok || (resJson.stringCode && resJson.stringCode !== 'ERR_NO_ERROR' && resJson.numericCode !== 10009)) {
        throw new Error(
          `MT5 Broker rejected order: ${resJson.message || resJson.stringCode || resText || `HTTP ${tradeRes.status}`}`
        );
      }

      remoteTicketId = String(resJson.positionId || resJson.orderId || '');
    } else if (creds.mt5BridgeUrl) {
      const relayRes = await fetch(`${creds.mt5BridgeUrl.replace(/\/+$/, '')}/trade`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          login: account.login,
          symbol,
          side: params.side,
          volume,
          sl,
          tp,
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (!relayRes.ok) {
        const errTxt = await relayRes.text().catch(() => '');
        throw new Error(`MT5 Relay rejected order (${relayRes.status}): ${errTxt}`);
      }
      const relayJson = (await relayRes.json().catch(() => ({}))) as { ticket?: string | number };
      if (relayJson.ticket) remoteTicketId = String(relayJson.ticket);
    }

    const id = `trd_${crypto.randomUUID()}`;
    const ticketId = remoteTicketId || `${Math.floor(10000000 + Math.random() * 89999999)}`;
    const spec = getContractSpec(symbol, entryPrice);
    const commission = account.bridge_mode === 'metaapi' ? 0 : Number((volume * 3.5).toFixed(2));
    const requiredMargin = this.calculateTradeMargin(symbol, volume, entryPrice, account.leverage);
    if (account.bridge_mode !== 'metaapi' && requiredMargin > account.free_margin) {
      throw new Error(
        `Insufficient available free margin ($${account.free_margin.toFixed(2)} free, $${requiredMargin.toFixed(2)} required).`
      );
    }

    const initialMark = tick ? (params.side === 'BUY' ? tick.bid : tick.ask) : entryPrice;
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

    if (account.bridge_mode === 'metaapi') {
      await this.syncLiveAccountsForUser(account.user_id, true).catch(() => undefined);
    }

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

    const creds = this.getStoredAccountCreds(account);
    if (account.bridge_mode === 'metaapi' && account.metaapi_account_id) {
      const token = creds.metaapiToken || process.env.METAAPI_TOKEN;
      if (token) {
        const closeRes = await fetch(
          `${METAAPI_CLIENT_URL}/users/current/accounts/${encodeURIComponent(account.metaapi_account_id)}/trade`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'auth-token': token },
            body: JSON.stringify({
              actionType: 'POSITION_CLOSE_ID',
              positionId: trade.ticket_id,
            }),
            signal: AbortSignal.timeout(8000),
          }
        );
        if (!closeRes.ok) {
          const errTxt = await closeRes.text().catch(() => '');
          throw new Error(`MT5 Broker failed to close position #${trade.ticket_id}: ${errTxt}`);
        }
      }
    } else if (creds.mt5BridgeUrl) {
      await fetch(`${creds.mt5BridgeUrl.replace(/\/+$/, '')}/close`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticket: trade.ticket_id, symbol: trade.symbol }),
        signal: AbortSignal.timeout(6000),
      }).catch(() => undefined);
    }

    const tick = marketFeed.getTick(trade.symbol);
    const closePrice = tick ? (trade.side === 'BUY' ? tick.bid : tick.ask) : trade.current_price;
    const finalProfit = account.bridge_mode === 'metaapi' ? trade.profit : this.calculateTradeProfit(trade, closePrice);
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

    if (account.bridge_mode === 'metaapi') {
      await this.syncLiveAccountsForUser(trade.user_id, true).catch(() => undefined);
    }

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

  public async executeSingleBotAgent(botId: string): Promise<AgentExecutionOutcome> {
    const bot = db
      .prepare(
        `SELECT b.*, u.subscription_status, u.role, a.connection_status, a.equity, a.free_margin, a.leverage
         FROM bot_configs b
         JOIN users u ON u.id = b.user_id
         JOIN mt5_accounts a ON a.id = b.mt5_account_id
         WHERE b.id = ? LIMIT 1`
      )
      .get(botId) as
      | {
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
          equity: number;
          free_margin: number;
          leverage: number;
          connection_status: string;
        }
      | undefined;

    if (!bot) {
      throw new Error('AI agent configuration not found.');
    }
    if (bot.connection_status !== 'connected') {
      throw new Error('Connected MT5 account is disconnected.');
    }

    const allSymbols = marketFeed.getAvailableSymbols().map((s) => s.symbol);
    const targetSymbols =
      bot.symbol === '*' || bot.is_global
        ? ['BTCUSDT', 'EURUSD', 'XAUUSD'].filter((s) => allSymbols.includes(s))
        : [bot.symbol];

    let lastOutcome: AgentExecutionOutcome = {
      botId: bot.id,
      symbol: targetSymbols[0] || bot.symbol,
      opened: false,
      side: 'HOLD',
      strategyId: bot.strategy_id,
      reason: 'No setup passed execution gate',
    };

    for (const sym of targetSymbols) {
      const candles = marketFeed.getCandles(sym);
      const tick = marketFeed.getTick(sym);
      if (!tick || candles.length < 30) {
        lastOutcome = {
          botId: bot.id,
          symbol: sym,
          opened: false,
          side: 'HOLD',
          strategyId: bot.strategy_id,
          reason: `Market feed unavailable for ${sym}`,
        };
        continue;
      }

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

      if (action === 'HOLD') {
        lastOutcome = { botId: bot.id, symbol: sym, opened: false, side: 'HOLD', strategyId: chosenStrategy, reason };
        continue;
      }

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

      if (!gate.passed) {
        lastOutcome = {
          botId: bot.id,
          symbol: sym,
          opened: false,
          side: action,
          strategyId: chosenStrategy,
          reason: gate.reason || 'Discipline gate paused entry',
        };
        continue;
      }

      const recentSameSide = db
        .prepare(`SELECT id FROM trades WHERE bot_id = ? AND symbol = ? AND side = ? AND status = 'OPEN' LIMIT 1`)
        .get(bot.id, sym, action);
      if (recentSameSide) {
        lastOutcome = {
          botId: bot.id,
          symbol: sym,
          opened: false,
          side: action,
          strategyId: chosenStrategy,
          reason: `Active ${action} position already open for ${sym}`,
        };
        continue;
      }

      try {
        const trade = await this.executeOrder({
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
        lastOutcome = {
          botId: bot.id,
          symbol: sym,
          opened: true,
          side: action,
          strategyId: chosenStrategy,
          ticketId: trade.ticket_id,
          reason,
        };
      } catch (err) {
        lastOutcome = {
          botId: bot.id,
          symbol: sym,
          opened: false,
          side: action,
          strategyId: chosenStrategy,
          reason,
          error: err instanceof Error ? err.message : 'Execution rejected',
        };
      }
    }

    return lastOutcome;
  }

  public async evaluateActiveBots(accountIdFilter?: string): Promise<number> {
    const sql = accountIdFilter
      ? `SELECT b.id
         FROM bot_configs b
         JOIN users u ON u.id = b.user_id
         JOIN mt5_accounts a ON a.id = b.mt5_account_id
         WHERE b.is_enabled = 1 AND a.connection_status = 'connected' AND b.mt5_account_id = ? AND (u.role = 'admin' OR u.subscription_status = 'active')`
      : `SELECT b.id
         FROM bot_configs b
         JOIN users u ON u.id = b.user_id
         JOIN mt5_accounts a ON a.id = b.mt5_account_id
         WHERE b.is_enabled = 1 AND a.connection_status = 'connected' AND (u.role = 'admin' OR u.subscription_status = 'active')`;

    let bots: Array<{ id: string }> = [];
    try {
      bots = (accountIdFilter ? db.prepare(sql).all(accountIdFilter) : db.prepare(sql).all()) as Array<{
        id: string;
      }>;
    } catch (err) {
      console.error('[Mt5Engine] evaluateActiveBots query error:', err instanceof Error ? err.message : err);
      return 0;
    }

    if (bots.length === 0) return 0;

    let tradesOpened = 0;
    for (const bot of bots) {
      try {
        const outcome = await this.executeSingleBotAgent(bot.id);
        if (outcome.opened) tradesOpened += 1;
      } catch {
        // continue remaining independent symbol agents
      }
    }
    return tradesOpened;
  }
}

export const mt5Engine = new Mt5ExecutionEngine();
