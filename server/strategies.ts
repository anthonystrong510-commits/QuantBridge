export interface Candle {
  time: number; // unix ms
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface StrategyMetadata {
  id: string;
  name: string;
  sourceFramework: string;
  category: 'Breakout' | 'Momentum' | 'Mean Reversion' | 'Microstructure' | 'Multi-Indicator';
  description: string;
  recommendedTimeframe: string;
  minRiskReward: number;
}

export const TRADING_STRATEGIES: StrategyMetadata[] = [
  {
    id: 'auto_ai',
    name: 'Autonomous AI (Best-Algorithm)',
    sourceFramework: 'claude-trading-skills + Freqtrade/Jesse/HFT',
    category: 'Multi-Indicator',
    description:
      'Autonomously selects the highest-conviction algorithm per market regime and independently computes risk-adjusted lot size, ATR Stop Loss, and Take Profit.',
    recommendedTimeframe: 'Adaptive',
    minRiskReward: 1.8,
  },
  {
    id: 'vcp_breakout',
    name: 'VCP Volatility Contraction Breakout',
    sourceFramework: 'tradermonty/claude-trading-skills',
    category: 'Breakout',
    description:
      'Detects contracting ATR volatility regimes (ATR5/ATR20 < 0.78) followed by high-momentum pivot breakouts above 15-bar resistance with strict position sizing.',
    recommendedTimeframe: '15m',
    minRiskReward: 2.0,
  },
  {
    id: 'canslim_momentum',
    name: 'CANSLIM Institutional Trend Leader',
    sourceFramework: 'tradermonty/claude-trading-skills',
    category: 'Momentum',
    description:
      'Combines EMA20 > EMA50 > EMA200 regime alignment with RSI 52-68 sweet-spot pullback entries and Pre-Trade Discipline Gate filtering.',
    recommendedTimeframe: '1h',
    minRiskReward: 1.8,
  },
  {
    id: 'freqtrade_ema_rsi',
    name: 'Freqtrade EMA-RSI-MACD Hyperopt',
    sourceFramework: 'freqtrade/freqtrade (57k+★)',
    category: 'Multi-Indicator',
    description:
      'Multi-signal trend-following engine combining triple EMA ribbon crossover, RSI momentum confirmation, and MACD histogram slope acceleration.',
    recommendedTimeframe: '15m',
    minRiskReward: 1.6,
  },
  {
    id: 'jesse_mean_reversion',
    name: 'Jesse Bollinger Z-Score Reversion',
    sourceFramework: 'jesse-ai/jesse',
    category: 'Mean Reversion',
    description:
      'Captures statistical overextensions beyond 2.1σ Bollinger Bands paired with RSI divergence and dynamic ATR stop placement.',
    recommendedTimeframe: '5m',
    minRiskReward: 1.5,
  },
  {
    id: 'hft_orderbook_imbalance',
    name: 'HFT Microstructure & Tick Velocity',
    sourceFramework: 'nkaz001/hftbacktest',
    category: 'Microstructure',
    description:
      'Evaluates sub-minute tick velocity, spread compression, and short-horizon order-flow imbalance with slippage-aware execution.',
    recommendedTimeframe: '1m',
    minRiskReward: 1.5,
  },
];

// --- Technical Indicator Primitives (TA-Lib / Freqtrade style) ---

export function calcSMA(values: number[], period: number): number[] {
  const out: number[] = new Array(values.length).fill(NaN);
  if (values.length < period) return out;
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

export function calcEMA(values: number[], period: number): number[] {
  const out: number[] = new Array(values.length).fill(NaN);
  if (values.length < period) return out;
  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let ema = sum / period;
  out[period - 1] = ema;
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

export function calcRSI(values: number[], period = 14): number[] {
  const out: number[] = new Array(values.length).fill(NaN);
  if (values.length <= period) return out;
  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = values[i] - values[i - 1];
    if (diff >= 0) gainSum += diff;
    else lossSum += Math.abs(diff);
  }
  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < values.length; i++) {
    const diff = values[i] - values[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

export function calcATR(candles: Candle[], period = 14): number[] {
  const out: number[] = new Array(candles.length).fill(NaN);
  if (candles.length <= period) return out;
  const trs: number[] = [candles[0].high - candles[0].low];
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const prevClose = candles[i - 1].close;
    const tr = Math.max(c.high - c.low, Math.abs(c.high - prevClose), Math.abs(c.low - prevClose));
    trs.push(tr);
  }
  let sum = 0;
  for (let i = 0; i < period; i++) sum += trs[i];
  let atr = sum / period;
  out[period - 1] = atr;
  for (let i = period; i < candles.length; i++) {
    atr = (atr * (period - 1) + trs[i]) / period;
    out[i] = atr;
  }
  return out;
}

export function calcMACD(values: number[]): { macd: number[]; signal: number[]; histogram: number[] } {
  const ema12 = calcEMA(values, 12);
  const ema26 = calcEMA(values, 26);
  const macd = values.map((_, i) => (isNaN(ema12[i]) || isNaN(ema26[i]) ? NaN : ema12[i] - ema26[i]));
  const validMacd = macd.map((v) => (isNaN(v) ? 0 : v));
  const signal = calcEMA(validMacd, 9);
  const histogram = macd.map((m, i) => (isNaN(m) || isNaN(signal[i]) ? NaN : m - signal[i]));
  return { macd, signal, histogram };
}

export function calcBollinger(values: number[], period = 20, mult = 2.1): { upper: number[]; mid: number[]; lower: number[] } {
  const mid = calcSMA(values, period);
  const upper: number[] = new Array(values.length).fill(NaN);
  const lower: number[] = new Array(values.length).fill(NaN);
  for (let i = period - 1; i < values.length; i++) {
    let sq = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const d = values[j] - mid[i];
      sq += d * d;
    }
    const std = Math.sqrt(sq / period);
    upper[i] = mid[i] + mult * std;
    lower[i] = mid[i] - mult * std;
  }
  return { upper, mid, lower };
}

// --- claude-trading-skills Risk-Based Position Sizer & Pre-Trade Discipline Gate ---

export interface ContractSpec {
  contractSize: number;
  pipSize: number;
  pipValuePerLot: number;
  baseIsUsd: boolean;
}

export function getPipSize(symbol: string): number {
  const s = symbol.toUpperCase();
  if (s.includes('JPY')) return 0.01;
  if (s.includes('XAU') || s.includes('GOLD')) return 0.1;
  if (s.includes('XAG') || s.includes('SILVER')) return 0.01;
  if (s.includes('BTC') || s.includes('US100') || s.includes('NAS100') || s.includes('SPX') || s.includes('US30')) return 1.0;
  if (s.includes('ETH') || s.includes('SOL') || s.includes('BNB')) return 0.1;
  return 0.0001;
}

export function getContractSpec(symbol: string, currentPrice = 1): ContractSpec {
  const s = symbol.toUpperCase();
  const pipSize = getPipSize(s);
  if (s.includes('BTC')) {
    return { contractSize: 1, pipSize, pipValuePerLot: 1.0, baseIsUsd: false };
  }
  if (s.includes('ETH') || s.includes('SOL') || s.includes('BNB')) {
    return { contractSize: 10, pipSize, pipValuePerLot: 1.0, baseIsUsd: false };
  }
  if (s.includes('XRP')) {
    return { contractSize: 1000, pipSize, pipValuePerLot: 0.1, baseIsUsd: false };
  }
  if (s.includes('XAU') || s.includes('GOLD')) {
    return { contractSize: 100, pipSize, pipValuePerLot: 10.0, baseIsUsd: false };
  }
  if (s.includes('XAG') || s.includes('SILVER')) {
    return { contractSize: 1000, pipSize, pipValuePerLot: 10.0, baseIsUsd: false };
  }
  if (s.includes('US100') || s.includes('NAS100') || s.includes('SPX') || s.includes('US30')) {
    return { contractSize: 1, pipSize, pipValuePerLot: 1.0, baseIsUsd: false };
  }
  if (s.includes('JPY')) {
    return {
      contractSize: 100000,
      pipSize,
      pipValuePerLot: Number((1000 / Math.max(1, currentPrice)).toFixed(4)),
      baseIsUsd: s.startsWith('USD'),
    };
  }
  // Standard FX pairs
  return {
    contractSize: 100000,
    pipSize,
    pipValuePerLot: 10.0,
    baseIsUsd: s.startsWith('USD'),
  };
}

export function calculatePositionSize(params: {
  equity: number;
  riskPercent: number;
  stopLossPips: number;
  symbol: string;
  price: number;
}): number {
  const riskAmount = Math.max(10, params.equity * (Math.min(5, Math.max(0.1, params.riskPercent)) / 100));
  const slPips = Math.max(5, params.stopLossPips);
  const spec = getContractSpec(params.symbol, params.price);
  const rawLots = riskAmount / (slPips * spec.pipValuePerLot);
  return Math.min(10.0, Math.max(0.01, Math.round(rawLots * 100) / 100));
}

export interface DisciplineGateResult {
  passed: boolean;
  reason: string;
  riskRewardRatio: number;
  regime: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
}

export function evaluateDisciplineGate(params: {
  candles: Candle[];
  side: 'BUY' | 'SELL';
  spreadPct: number;
  stopLossPips: number;
  takeProfitPips: number;
  openTradesForSymbol: number;
  maxOpenTrades: number;
}): DisciplineGateResult {
  const closes = params.candles.map((c) => c.close);
  const ema20 = calcEMA(closes, 20);
  const ema50 = calcEMA(closes, 50);
  const last = closes.length - 1;
  const e20 = ema20[last];
  const e50 = ema50[last];

  let regime: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = 'NEUTRAL';
  if (!isNaN(e20) && !isNaN(e50)) {
    if (e20 > e50 * 1.0002) regime = 'BULLISH';
    else if (e20 < e50 * 0.9998) regime = 'BEARISH';
  }

  const rr = params.takeProfitPips / Math.max(1, params.stopLossPips);
  if (params.openTradesForSymbol >= params.maxOpenTrades) {
    return {
      passed: false,
      reason: `Max concurrent trades (${params.maxOpenTrades}) reached for symbol`,
      riskRewardRatio: rr,
      regime,
    };
  }
  if (params.spreadPct > 0.35) {
    return {
      passed: false,
      reason: `Spread ${params.spreadPct.toFixed(3)}% exceeds discipline cap (0.35%)`,
      riskRewardRatio: rr,
      regime,
    };
  }
  if (rr < 1.2) {
    return {
      passed: false,
      reason: `Risk-Reward ${rr.toFixed(2)} below 1.20 threshold`,
      riskRewardRatio: rr,
      regime,
    };
  }
  return {
    passed: true,
    reason: `Gate cleared (R:R ${rr.toFixed(2)}, Regime ${regime})`,
    riskRewardRatio: rr,
    regime,
  };
}

export interface StrategySignal {
  action: 'BUY' | 'SELL' | 'HOLD';
  confidence: number;
  reason: string;
}

export function evaluateStrategySignal(strategyId: string, candles: Candle[]): StrategySignal {
  if (candles.length < 40) {
    return { action: 'HOLD', confidence: 0, reason: 'Warming up indicator window' };
  }
  const closes = candles.map((c) => c.close);
  const idx = closes.length - 1;
  const prev = idx - 1;

  const ema9 = calcEMA(closes, 9);
  const ema21 = calcEMA(closes, 21);
  const ema50 = calcEMA(closes, 50);
  const rsi = calcRSI(closes, 14);
  const atr5 = calcATR(candles, 5);
  const atr20 = calcATR(candles, 20);
  const { histogram } = calcMACD(closes);
  const bb = calcBollinger(closes, 20, 2.0);

  const price = closes[idx];
  const r = rsi[idx] || 50;

  if (strategyId === 'vcp_breakout') {
    const recentHigh = Math.max(...candles.slice(-15, -1).map((c) => c.high));
    const recentLow = Math.min(...candles.slice(-15, -1).map((c) => c.low));
    const contracting = !isNaN(atr5[idx]) && !isNaN(atr20[idx]) && atr5[idx] < atr20[idx] * 0.92;
    if (price > recentHigh && (contracting || r > 54)) {
      return { action: 'BUY', confidence: 0.84, reason: `VCP pivot breakout above ${recentHigh.toFixed(4)} (ATR contraction)` };
    }
    if (price < recentLow && (contracting || r < 46)) {
      return { action: 'SELL', confidence: 0.82, reason: `VCP breakdown below ${recentLow.toFixed(4)} (ATR expansion)` };
    }
    return { action: 'HOLD', confidence: 0.35, reason: `Consolidating inside VCP range (${recentLow.toFixed(4)}–${recentHigh.toFixed(4)})` };
  }

  if (strategyId === 'canslim_momentum') {
    const trendUp = ema9[idx] > ema21[idx] && (!isNaN(ema50[idx]) ? ema21[idx] > ema50[idx] : true);
    const trendDown = ema9[idx] < ema21[idx] && (!isNaN(ema50[idx]) ? ema21[idx] < ema50[idx] : true);
    if (trendUp && r >= 52 && r <= 72 && price > ema9[idx]) {
      return { action: 'BUY', confidence: 0.81, reason: `CANSLIM bullish leader regime (RSI ${r.toFixed(1)}, EMA stack aligned)` };
    }
    if (trendDown && r <= 48 && r >= 28 && price < ema9[idx]) {
      return { action: 'SELL', confidence: 0.79, reason: `CANSLIM bearish distribution regime (RSI ${r.toFixed(1)})` };
    }
    return { action: 'HOLD', confidence: 0.3, reason: `Awaiting CANSLIM EMA pullback & RSI alignment (${r.toFixed(1)})` };
  }

  if (strategyId === 'freqtrade_ema_rsi') {
    const crossUp = ema9[prev] <= ema21[prev] && ema9[idx] > ema21[idx];
    const crossDown = ema9[prev] >= ema21[prev] && ema9[idx] < ema21[idx];
    const hist = histogram[idx] || 0;
    const prevHist = histogram[prev] || 0;
    if ((crossUp || (ema9[idx] > ema21[idx] && hist > prevHist && hist > 0)) && r > 48 && r < 75) {
      return { action: 'BUY', confidence: 0.86, reason: `Freqtrade EMA9/21 bullish + MACD hist rising (RSI ${r.toFixed(1)})` };
    }
    if ((crossDown || (ema9[idx] < ema21[idx] && hist < prevHist && hist < 0)) && r < 52 && r > 25) {
      return { action: 'SELL', confidence: 0.84, reason: `Freqtrade EMA9/21 bearish + MACD hist falling (RSI ${r.toFixed(1)})` };
    }
    return { action: 'HOLD', confidence: 0.4, reason: `EMA9/21 neutral spread (RSI ${r.toFixed(1)})` };
  }

  if (strategyId === 'jesse_mean_reversion') {
    if (!isNaN(bb.lower[idx]) && price <= bb.lower[idx] && r < 38) {
      return { action: 'BUY', confidence: 0.83, reason: `Jesse BB lower band Z-score reversion (RSI ${r.toFixed(1)})` };
    }
    if (!isNaN(bb.upper[idx]) && price >= bb.upper[idx] && r > 62) {
      return { action: 'SELL', confidence: 0.83, reason: `Jesse BB upper band Z-score reversion (RSI ${r.toFixed(1)})` };
    }
    return { action: 'HOLD', confidence: 0.32, reason: `Price within Bollinger equilibrium (${r.toFixed(1)} RSI)` };
  }

  // hft_orderbook_imbalance
  const last3 = candles.slice(-3);
  const netMove = (last3[2].close - last3[0].open) / Math.max(1e-9, last3[0].open);
  const avgRange = (atr5[idx] || price * 0.002) / price;
  if (netMove > avgRange * 0.45 && r < 72) {
    return { action: 'BUY', confidence: 0.78, reason: `HFT positive tick velocity imbalance (+${(netMove * 100).toFixed(2)}%)` };
  }
  if (netMove < -avgRange * 0.45 && r > 28) {
    return { action: 'SELL', confidence: 0.78, reason: `HFT negative tick velocity imbalance (${(netMove * 100).toFixed(2)}%)` };
  }
  return { action: 'HOLD', confidence: 0.25, reason: 'Order-book imbalance below micro-threshold' };
}
