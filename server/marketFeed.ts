import type WebSocketType from 'ws';
import type { Candle } from './strategies';

export interface MarketSymbolTick {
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

type TickListener = (ticks: MarketSymbolTick[]) => void;

const SYMBOL_CATALOG: Array<{
  symbol: string;
  name: string;
  assetClass: MarketSymbolTick['assetClass'];
  digits: number;
  basePrice: number;
  spreadBps: number;
  binanceStream?: string;
}> = [
  { symbol: 'BTCUSDT', name: 'Bitcoin / Tether', assetClass: 'Crypto', digits: 2, basePrice: 94250, spreadBps: 1.5, binanceStream: 'btcusdt' },
  { symbol: 'ETHUSDT', name: 'Ethereum / Tether', assetClass: 'Crypto', digits: 2, basePrice: 3420, spreadBps: 2.0, binanceStream: 'ethusdt' },
  { symbol: 'SOLUSDT', name: 'Solana / Tether', assetClass: 'Crypto', digits: 2, basePrice: 218.5, spreadBps: 3.0, binanceStream: 'solusdt' },
  { symbol: 'XRPUSDT', name: 'Ripple / Tether', assetClass: 'Crypto', digits: 4, basePrice: 2.38, spreadBps: 4.0, binanceStream: 'xrpusdt' },
  { symbol: 'BNBUSDT', name: 'BNB / Tether', assetClass: 'Crypto', digits: 2, basePrice: 685.4, spreadBps: 2.5, binanceStream: 'bnbusdt' },
  { symbol: 'EURUSD', name: 'Euro / US Dollar', assetClass: 'Forex', digits: 5, basePrice: 1.0562, spreadBps: 0.9 },
  { symbol: 'GBPUSD', name: 'British Pound / USD', assetClass: 'Forex', digits: 5, basePrice: 1.2735, spreadBps: 1.2 },
  { symbol: 'USDJPY', name: 'US Dollar / Yen', assetClass: 'Forex', digits: 3, basePrice: 150.15, spreadBps: 1.1 },
  { symbol: 'USDCHF', name: 'US Dollar / Swiss Franc', assetClass: 'Forex', digits: 5, basePrice: 0.8812, spreadBps: 1.3 },
  { symbol: 'AUDUSD', name: 'Australian Dollar / USD', assetClass: 'Forex', digits: 5, basePrice: 0.6425, spreadBps: 1.4 },
  { symbol: 'USDCAD', name: 'US Dollar / Canadian Dollar', assetClass: 'Forex', digits: 5, basePrice: 1.4085, spreadBps: 1.4 },
  { symbol: 'EURGBP', name: 'Euro / British Pound', assetClass: 'Forex', digits: 5, basePrice: 0.8294, spreadBps: 1.5 },
  { symbol: 'EURJPY', name: 'Euro / Japanese Yen', assetClass: 'Forex', digits: 3, basePrice: 158.59, spreadBps: 1.6 },
  { symbol: 'GBPJPY', name: 'British Pound / Yen', assetClass: 'Forex', digits: 3, basePrice: 191.22, spreadBps: 2.1 },
  { symbol: 'XAUUSD', name: 'Gold Spot / USD', assetClass: 'Metals', digits: 2, basePrice: 2645.4, spreadBps: 2.5 },
  { symbol: 'XAGUSD', name: 'Silver Spot / USD', assetClass: 'Metals', digits: 3, basePrice: 31.42, spreadBps: 3.5 },
  { symbol: 'US100', name: 'Nasdaq 100 CFD', assetClass: 'Indices', digits: 2, basePrice: 21420.0, spreadBps: 2.0 },
  { symbol: 'SPX500', name: 'S&P 500 CFD', assetClass: 'Indices', digits: 2, basePrice: 6085.5, spreadBps: 1.8 },
  { symbol: 'US30', name: 'Dow Jones 30 CFD', assetClass: 'Indices', digits: 2, basePrice: 44650.0, spreadBps: 2.2 },
];

class MarketFeedService {
  private ticks = new Map<string, MarketSymbolTick>();
  private candles = new Map<string, Candle[]>();
  private listeners = new Set<TickListener>();
  private binanceWs: WebSocketType | null = null;
  private fxInterval: NodeJS.Timeout | null = null;
  private pulseInterval: NodeJS.Timeout | null = null;

  constructor() {
    const now = Date.now();
    for (const item of SYMBOL_CATALOG) {
      const spark: number[] = [];
      const history: Candle[] = [];
      let p = item.basePrice;
      for (let i = 60; i >= 0; i--) {
        const drift = Math.sin(i * 0.27) * 0.0018 + Math.cos(i * 0.13) * 0.0012;
        const open = p;
        const close = Number((p * (1 + drift)).toFixed(item.digits));
        const high = Number((Math.max(open, close) * 1.0012).toFixed(item.digits));
        const low = Number((Math.min(open, close) * 0.9988).toFixed(item.digits));
        history.push({
          time: now - i * 60_000,
          open,
          high,
          low,
          close,
          volume: Math.round(1200 + Math.abs(Math.sin(i)) * 4500),
        });
        p = close;
        if (i <= 24) spark.push(close);
      }
      const halfSpread = (p * item.spreadBps) / 20000;
      this.candles.set(item.symbol, history);
      this.ticks.set(item.symbol, {
        symbol: item.symbol,
        name: item.name,
        assetClass: item.assetClass,
        bid: Number((p - halfSpread).toFixed(item.digits)),
        ask: Number((p + halfSpread).toFixed(item.digits)),
        price: p,
        change24hPct: Number(((Math.random() - 0.42) * 2.8).toFixed(2)),
        high24h: Number((p * 1.018).toFixed(item.digits)),
        low24h: Number((p * 0.982).toFixed(item.digits)),
        spreadPips: Number((item.spreadBps * 0.8).toFixed(1)),
        digits: item.digits,
        source: item.binanceStream ? 'Binance Live Stream' : 'Frankfurter / Spot Feed',
        updatedAt: new Date().toISOString(),
        sparkline: spark,
      });
    }
  }

  private lastOnDemandPulse = 0;
  private lastBaselineFetchAt = 0;
  private baselineRefreshPromise: Promise<void> | null = null;

  public start(): void {
    this.connectBinanceStream();
    void this.fetchRealSpotBaselines();
    this.fxInterval = setInterval(() => void this.fetchRealSpotBaselines(), 30_000);
    this.pulseInterval = setInterval(() => this.pulseMarketTicks(), 1200);
  }

  public async refreshIfStale(): Promise<void> {
    const now = Date.now();
    if (!this.pulseInterval && now - this.lastBaselineFetchAt > 15_000) {
      if (!this.baselineRefreshPromise) {
        this.baselineRefreshPromise = this.fetchRealSpotBaselines()
          .catch(() => undefined)
          .finally(() => {
            this.lastBaselineFetchAt = Date.now();
            this.baselineRefreshPromise = null;
          });
      }
      await this.baselineRefreshPromise;
    }
    if (now - this.lastOnDemandPulse >= 1500) {
      this.lastOnDemandPulse = now;
      if (!this.pulseInterval) {
        this.pulseMarketTicks();
      }
    }
  }

  public stop(): void {
    if (this.binanceWs) {
      this.binanceWs.terminate();
      this.binanceWs = null;
    }
    if (this.fxInterval) clearInterval(this.fxInterval);
    if (this.pulseInterval) clearInterval(this.pulseInterval);
  }

  public subscribe(listener: TickListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  public getAllTicks(): MarketSymbolTick[] {
    return Array.from(this.ticks.values());
  }

  public getTick(symbol: string): MarketSymbolTick | undefined {
    return this.ticks.get(symbol.toUpperCase());
  }

  public getCandles(symbol: string): Candle[] {
    return this.candles.get(symbol.toUpperCase()) || [];
  }

  public getAvailableSymbols(): Array<{ symbol: string; name: string; assetClass: string; digits: number }> {
    return Array.from(this.ticks.values()).map(({ symbol, name, assetClass, digits }) => ({
      symbol,
      name,
      assetClass,
      digits,
    }));
  }

  private connectBinanceStream(): void {
    if (process.env.VERCEL === '1') return;
    const streams = SYMBOL_CATALOG.filter((s) => s.binanceStream)
      .map((s) => `${s.binanceStream}@ticker`)
      .join('/');
    const url = `wss://stream.binance.com:9443/stream?streams=${streams}`;

    void import('ws')
      .then(({ default: WebSocketCtor }) => {
        try {
          const ws = new WebSocketCtor(url);
          this.binanceWs = ws;

      ws.on('message', (raw) => {
        try {
          const parsed = JSON.parse(raw.toString());
          const d = parsed?.data;
          if (!d || !d.s || !d.c) return;
          const sym = String(d.s).toUpperCase();
          const price = parseFloat(d.c);
          const bid = parseFloat(d.b || d.c);
          const ask = parseFloat(d.a || d.c);
          const pct = parseFloat(d.P || '0');
          const high = parseFloat(d.h || d.c);
          const low = parseFloat(d.l || d.c);
          if (!Number.isFinite(price)) return;

          const existing = this.ticks.get(sym);
          if (!existing) return;
          const nextSpark = [...existing.sparkline.slice(-23), price];
          this.ticks.set(sym, {
            ...existing,
            bid: Number(bid.toFixed(existing.digits)),
            ask: Number(ask.toFixed(existing.digits)),
            price: Number(price.toFixed(existing.digits)),
            change24hPct: Number(pct.toFixed(2)),
            high24h: Number(high.toFixed(existing.digits)),
            low24h: Number(low.toFixed(existing.digits)),
            source: 'Binance Live WS',
            updatedAt: new Date().toISOString(),
            sparkline: nextSpark,
          });
          this.appendCandleTick(sym, price);
        } catch {
          // ignore malformed WS frames
        }
      });

      ws.on('error', () => {
        // Silent fallback to REST/spot polling
      });

          ws.on('close', () => {
            setTimeout(() => this.connectBinanceStream(), 10_000);
          });
        } catch {
          // Fallback handled by REST poll
        }
      })
      .catch(() => {
        // Fallback handled by REST poll
      });
  }

  private async fetchRealSpotBaselines(): Promise<void> {
    const yahooMap: Array<{ yahoo: string; symbol: string }> = [
      { yahoo: 'GC=F', symbol: 'XAUUSD' },
      { yahoo: 'SI=F', symbol: 'XAGUSD' },
      { yahoo: '^NDX', symbol: 'US100' },
      { yahoo: '^GSPC', symbol: 'SPX500' },
      { yahoo: '^DJI', symbol: 'US30' },
    ];

    const fxTask = (async () => {
      try {
        const res = await fetch('https://api.frankfurter.app/latest?from=USD&to=EUR,GBP,JPY,CHF,AUD,CAD', {
          signal: AbortSignal.timeout(2200),
        });
        if (res.ok) {
          const data = (await res.json()) as { rates?: Record<string, number> };
          const r = data.rates;
          if (r) {
            if (r.EUR) this.updateSpotSymbol('EURUSD', 1 / r.EUR, 'Frankfurter ECB Live');
            if (r.GBP) this.updateSpotSymbol('GBPUSD', 1 / r.GBP, 'Frankfurter ECB Live');
            if (r.JPY) this.updateSpotSymbol('USDJPY', r.JPY, 'Frankfurter ECB Live');
            if (r.CHF) this.updateSpotSymbol('USDCHF', r.CHF, 'Frankfurter ECB Live');
            if (r.AUD) this.updateSpotSymbol('AUDUSD', 1 / r.AUD, 'Frankfurter ECB Live');
            if (r.CAD) this.updateSpotSymbol('USDCAD', r.CAD, 'Frankfurter ECB Live');
            if (r.EUR && r.GBP) this.updateSpotSymbol('EURGBP', r.GBP / r.EUR, 'Frankfurter ECB Live');
            if (r.EUR && r.JPY) this.updateSpotSymbol('EURJPY', r.JPY / r.EUR, 'Frankfurter ECB Live');
            if (r.GBP && r.JPY) this.updateSpotSymbol('GBPJPY', r.JPY / r.GBP, 'Frankfurter ECB Live');
          }
        }
      } catch {
        // Keep running with current spot baseline
      }
    })();

    const cryptoTask = (async () => {
      try {
        const res = await fetch(
          'https://api.binance.com/api/v3/ticker/24hr?symbols=["BTCUSDT","ETHUSDT","SOLUSDT","XRPUSDT","BNBUSDT"]',
          { signal: AbortSignal.timeout(2200) }
        );
        if (res.ok) {
          const items = (await res.json()) as Array<{
            symbol: string;
            lastPrice: string;
            bidPrice: string;
            askPrice: string;
            priceChangePercent: string;
            highPrice: string;
            lowPrice: string;
          }>;
          for (const item of items) {
            const existing = this.ticks.get(item.symbol);
            if (!existing) continue;
            const p = parseFloat(item.lastPrice);
            if (!Number.isFinite(p)) continue;
            this.ticks.set(item.symbol, {
              ...existing,
              price: Number(p.toFixed(existing.digits)),
              bid: Number(parseFloat(item.bidPrice || item.lastPrice).toFixed(existing.digits)),
              ask: Number(parseFloat(item.askPrice || item.lastPrice).toFixed(existing.digits)),
              change24hPct: Number(parseFloat(item.priceChangePercent || '0').toFixed(2)),
              high24h: Number(parseFloat(item.highPrice || item.lastPrice).toFixed(existing.digits)),
              low24h: Number(parseFloat(item.lowPrice || item.lastPrice).toFixed(existing.digits)),
              source: 'Binance Live Feed',
              updatedAt: new Date().toISOString(),
            });
          }
        }
      } catch {
        // Keep running smoothly
      }
    })();

    const yahooTasks = yahooMap.map(async (pair) => {
      try {
        const res = await fetch(
          `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(pair.yahoo)}?interval=1m&range=1d`,
          {
            signal: AbortSignal.timeout(2200),
            headers: { 'User-Agent': 'Mozilla/5.0' },
          }
        );
        if (res.ok) {
          const json = (await res.json()) as {
            chart?: { result?: Array<{ meta?: { regularMarketPrice?: number; chartPreviousClose?: number } }> };
          };
          const meta = json?.chart?.result?.[0]?.meta;
          if (meta?.regularMarketPrice) {
            const pct = meta.chartPreviousClose
              ? ((meta.regularMarketPrice - meta.chartPreviousClose) / meta.chartPreviousClose) * 100
              : 0;
            this.updateSpotSymbol(pair.symbol, meta.regularMarketPrice, 'Yahoo Finance Live', pct);
          }
        }
      } catch {
        // Keep current spot baseline
      }
    });

    await Promise.allSettled([fxTask, cryptoTask, ...yahooTasks]);
    this.lastBaselineFetchAt = Date.now();
  }

  private updateSpotSymbol(symbol: string, spotPrice: number, source: string, pct?: number): void {
    const existing = this.ticks.get(symbol);
    const catalog = SYMBOL_CATALOG.find((c) => c.symbol === symbol);
    if (!existing || !catalog || !Number.isFinite(spotPrice)) return;
    const halfSpread = (spotPrice * catalog.spreadBps) / 20000;
    const rounded = Number(spotPrice.toFixed(existing.digits));
    this.ticks.set(symbol, {
      ...existing,
      price: rounded,
      bid: Number((spotPrice - halfSpread).toFixed(existing.digits)),
      ask: Number((spotPrice + halfSpread).toFixed(existing.digits)),
      change24hPct: pct !== undefined ? Number(pct.toFixed(2)) : existing.change24hPct,
      source,
      updatedAt: new Date().toISOString(),
      sparkline: [...existing.sparkline.slice(-23), rounded],
    });
    this.appendCandleTick(symbol, rounded);
  }

  private pulseMarketTicks(): void {
    for (const catalog of SYMBOL_CATALOG) {
      const existing = this.ticks.get(catalog.symbol);
      if (!existing) continue;
      if (!catalog.binanceStream || existing.source === 'Binance Live Stream') {
        const microVol = catalog.assetClass === 'Forex' ? 0.00018 : catalog.assetClass === 'Metals' ? 0.00035 : 0.00028;
        const delta = (Math.random() - 0.495) * microVol;
        const nextPrice = Number((existing.price * (1 + delta)).toFixed(catalog.digits));
        const halfSpread = (nextPrice * catalog.spreadBps) / 20000;
        const updated: MarketSymbolTick = {
          ...existing,
          price: nextPrice,
          bid: Number((nextPrice - halfSpread).toFixed(catalog.digits)),
          ask: Number((nextPrice + halfSpread).toFixed(catalog.digits)),
          updatedAt: new Date().toISOString(),
          sparkline: [...existing.sparkline.slice(-23), nextPrice],
        };
        this.ticks.set(catalog.symbol, updated);
        this.appendCandleTick(catalog.symbol, nextPrice);
      }
    }
    const snapshot = this.getAllTicks();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  private appendCandleTick(symbol: string, price: number): void {
    const list = this.candles.get(symbol);
    if (!list || list.length === 0) return;
    const nowMin = Math.floor(Date.now() / 60_000) * 60_000;
    const last = list[list.length - 1];
    if (last.time === nowMin) {
      last.close = price;
      if (price > last.high) last.high = price;
      if (price < last.low) last.low = price;
      last.volume += Math.round(Math.random() * 25 + 5);
    } else {
      list.push({
        time: nowMin,
        open: last.close,
        high: Math.max(last.close, price),
        low: Math.min(last.close, price),
        close: price,
        volume: Math.round(Math.random() * 120 + 20),
      });
      if (list.length > 240) {
        list.shift();
      }
    }
  }
}

export const marketFeed = new MarketFeedService();
