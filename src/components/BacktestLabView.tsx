import React, { useEffect, useState } from 'react';
import { Play, TrendingUp, AlertCircle, Clock } from 'lucide-react';
import { apiFetch } from '../api';
import { EquityCurveChart } from './Charts';
import type { BacktestSummary, MarketTick, StrategyInfo, UserProfile } from '../types';

interface BacktestLabViewProps {
  user: UserProfile;
  ticks: MarketTick[];
  strategies: StrategyInfo[];
  onGoToPaywall: () => void;
}

export function BacktestLabView({ user, ticks, strategies, onGoToPaywall }: BacktestLabViewProps) {
  const [symbol, setSymbol] = useState('BTCUSDT');
  const [strategyId, setStrategyId] = useState('vcp_breakout');
  const [timeframe, setTimeframe] = useState('1h');
  const [days, setDays] = useState('30');
  const [initialCapital, setInitialCapital] = useState('10000');
  const [riskPercent, setRiskPercent] = useState('1.0');
  const [stopLossPips, setStopLossPips] = useState('35');
  const [takeProfitPips, setTakeProfitPips] = useState('75');

  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeResult, setActiveResult] = useState<BacktestSummary | null>(null);
  const [history, setHistory] = useState<BacktestSummary[]>([]);

  const isSubscribed = user.role === 'admin' || user.subscription_status === 'active';

  const loadHistory = async () => {
    try {
      const res = await apiFetch<{ backtests: BacktestSummary[] }>('/api/backtests');
      setHistory(res.backtests);
      if (res.backtests.length > 0 && !activeResult) {
        setActiveResult(res.backtests[0]);
      }
    } catch {
      // ignore initial empty state
    }
  };

  useEffect(() => {
    void loadHistory();
  }, []);

  const handleRun = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSubscribed) {
      onGoToPaywall();
      return;
    }
    setRunning(true);
    setError(null);
    try {
      const res = await apiFetch<{ result: BacktestSummary }>('/api/backtests/run', {
        method: 'POST',
        body: JSON.stringify({
          symbol,
          strategyId,
          timeframe,
          days: Number(days),
          initialCapital: Number(initialCapital),
          riskPercent: Number(riskPercent),
          stopLossPips: Number(stopLossPips),
          takeProfitPips: Number(takeProfitPips),
        }),
      });
      setActiveResult(res.result);
      await loadHistory();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Backtest execution failed.');
    } finally {
      setRunning(false);
    }
  };

  const parsedCurve = React.useMemo(() => {
    if (!activeResult) return [];
    if (activeResult.equityCurve) return activeResult.equityCurve;
    if (activeResult.equity_curve_json) {
      try {
        return JSON.parse(activeResult.equity_curve_json) as Array<{ time: string; equity: number }>;
      } catch {
        return [];
      }
    }
    return [];
  }, [activeResult]);

  const parsedTrades = React.useMemo(() => {
    if (!activeResult) return [];
    if (activeResult.trades) return activeResult.trades;
    if (activeResult.trades_json) {
      try {
        return JSON.parse(activeResult.trades_json) as NonNullable<BacktestSummary['trades']>;
      } catch {
        return [];
      }
    }
    return [];
  }, [activeResult]);

  const totalRet = activeResult?.totalReturnPct ?? activeResult?.total_return_pct ?? 0;
  const finalCap = activeResult?.finalCapital ?? activeResult?.final_capital ?? 0;
  const winRate = activeResult?.winRate ?? activeResult?.win_rate ?? 0;
  const profitFactor = activeResult?.profitFactor ?? activeResult?.profit_factor ?? 0;
  const sharpe = activeResult?.sharpeRatio ?? activeResult?.sharpe_ratio ?? 0;
  const maxDd = activeResult?.maxDrawdownPct ?? activeResult?.max_drawdown_pct ?? 0;
  const totalTrades = activeResult?.totalTrades ?? activeResult?.total_trades ?? 0;

  return (
    <div className="space-y-6">
      {!isSubscribed && (
        <div className="bg-amber-950/30 border border-amber-800/60 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-sm text-amber-200">
            Historical backtesting and strategy optimization require an active USDT or BTC subscription.
          </div>
          <button
            type="button"
            onClick={onGoToPaywall}
            className="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-semibold whitespace-nowrap cursor-pointer"
          >
            Unlock via USDT / BTC
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Configuration Form */}
        <form
          onSubmit={handleRun}
          className="lg:col-span-4 bg-[#111827] border border-slate-800 rounded-2xl p-5 sm:p-6 space-y-4 self-start"
        >
          <div>
            <h2 className="text-base font-semibold text-white">Historical Backtest Lab</h2>
            <p className="text-xs text-slate-400">
              Simulates bar-by-bar execution with position sizing, spreads, and commission modeling.
            </p>
          </div>

          {error && (
            <div className="p-3 rounded-lg bg-rose-950/50 border border-rose-800 text-xs text-rose-200 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">Broker Symbol</label>
            <select
              value={symbol}
              onChange={(e) => setSymbol(e.target.value)}
              className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-emerald-500"
            >
              {ticks.map((t) => (
                <option key={t.symbol} value={t.symbol}>
                  {t.symbol} — {t.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">Algorithmic Strategy</label>
            <select
              value={strategyId}
              onChange={(e) => setStrategyId(e.target.value)}
              className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-emerald-500"
            >
              {strategies.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">Timeframe</label>
              <select
                value={timeframe}
                onChange={(e) => setTimeframe(e.target.value)}
                className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2 text-sm font-mono text-white focus:outline-none focus:border-emerald-500"
              >
                <option value="15m">15m</option>
                <option value="1h">1h</option>
                <option value="4h">4h</option>
                <option value="1d">1d</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">Lookback Days</label>
              <input
                type="number"
                min="7"
                max="90"
                value={days}
                onChange={(e) => setDays(e.target.value)}
                className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2 text-sm font-mono tabular-nums text-white focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">Initial Capital ($)</label>
              <input
                type="number"
                min="500"
                step="500"
                value={initialCapital}
                onChange={(e) => setInitialCapital(e.target.value)}
                className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2 text-sm font-mono tabular-nums text-white focus:outline-none focus:border-emerald-500"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">Risk / Trade (%)</label>
              <input
                type="number"
                min="0.2"
                max="5"
                step="0.2"
                value={riskPercent}
                onChange={(e) => setRiskPercent(e.target.value)}
                className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2 text-sm font-mono tabular-nums text-white focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">Stop Loss (Pips)</label>
              <input
                type="number"
                min="10"
                value={stopLossPips}
                onChange={(e) => setStopLossPips(e.target.value)}
                className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2 text-sm font-mono tabular-nums text-white focus:outline-none focus:border-emerald-500"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">Take Profit (Pips)</label>
              <input
                type="number"
                min="15"
                value={takeProfitPips}
                onChange={(e) => setTakeProfitPips(e.target.value)}
                className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2 text-sm font-mono tabular-nums text-white focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={running}
            className="w-full py-2.5 px-4 rounded-lg bg-gradient-to-r from-emerald-500 to-emerald-600 hover:from-emerald-400 hover:to-emerald-500 text-white text-sm font-medium flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
          >
            <Play className="w-4 h-4" />
            <span>{running ? 'Running Historical Simulation...' : 'Run Historical Backtest'}</span>
          </button>

          {history.length > 0 && (
            <div className="pt-3 border-t border-slate-800 space-y-2">
              <div className="text-xs font-medium text-slate-400 flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5" /> Recent Backtest Runs
              </div>
              <div className="space-y-1.5 max-h-48 overflow-y-auto">
                {history.map((item) => {
                  const ret = item.totalReturnPct ?? item.total_return_pct ?? 0;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setActiveResult(item)}
                      className={`w-full text-left px-3 py-2 rounded-lg text-xs flex items-center justify-between border transition-colors cursor-pointer ${
                        activeResult?.id === item.id
                          ? 'bg-[#172133] border-emerald-500/60 text-white'
                          : 'bg-[#0B0F17] border-slate-800 text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <span className="truncate font-medium">
                        {item.symbol} · {item.timeframe}
                      </span>
                      <span className={`font-mono tabular-nums ${ret >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {ret >= 0 ? '+' : ''}
                        {ret}%
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </form>

        {/* Results Panel */}
        <div className="lg:col-span-8 space-y-6">
          {!activeResult ? (
            <div className="bg-[#111827] border border-slate-800 rounded-2xl p-10 text-center space-y-2">
              <TrendingUp className="w-8 h-8 text-emerald-400 mx-auto" />
              <h3 className="text-base font-semibold text-white">Ready for Strategy Optimization</h3>
              <p className="text-sm text-slate-400 max-w-md mx-auto">
                Select a symbol and strategy on the left to evaluate historical equity curves, Sharpe ratio, and drawdown metrics before live deployment.
              </p>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                <div className="bg-[#111827] border border-slate-800 rounded-xl p-3.5">
                  <div className="text-xs text-slate-400">Final Equity</div>
                  <div className="text-base font-bold font-mono tabular-nums text-white mt-1">
                    ${finalCap.toLocaleString()}
                  </div>
                </div>
                <div className="bg-[#111827] border border-slate-800 rounded-xl p-3.5">
                  <div className="text-xs text-slate-400">Total Return</div>
                  <div className={`text-base font-bold font-mono tabular-nums mt-1 ${totalRet >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                    {totalRet >= 0 ? '+' : ''}
                    {totalRet}%
                  </div>
                </div>
                <div className="bg-[#111827] border border-slate-800 rounded-xl p-3.5">
                  <div className="text-xs text-slate-400">Win Rate</div>
                  <div className="text-base font-bold font-mono tabular-nums text-white mt-1">{winRate}%</div>
                </div>
                <div className="bg-[#111827] border border-slate-800 rounded-xl p-3.5">
                  <div className="text-xs text-slate-400">Profit Factor</div>
                  <div className="text-base font-bold font-mono tabular-nums text-emerald-400 mt-1">{profitFactor}</div>
                </div>
                <div className="bg-[#111827] border border-slate-800 rounded-xl p-3.5">
                  <div className="text-xs text-slate-400">Sharpe Ratio</div>
                  <div className="text-base font-bold font-mono tabular-nums text-white mt-1">{sharpe}</div>
                </div>
                <div className="bg-[#111827] border border-slate-800 rounded-xl p-3.5">
                  <div className="text-xs text-slate-400">Max Drawdown</div>
                  <div className="text-base font-bold font-mono tabular-nums text-rose-400 mt-1">-{maxDd}%</div>
                </div>
              </div>

              <div className="bg-[#111827] border border-slate-800 rounded-2xl p-5 sm:p-6">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                  <div>
                    <h3 className="text-base font-semibold text-white">
                      {activeResult.symbol} Equity Curve ({totalTrades} Trades)
                    </h3>
                    <p className="text-xs text-slate-400">
                      {activeResult.timeframe} · {activeResult.days} days · {activeResult.dataSource || 'Historical OHLCV'}
                    </p>
                  </div>
                </div>
                <EquityCurveChart points={parsedCurve} />
              </div>

              <div className="bg-[#111827] border border-slate-800 rounded-2xl overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-white">Simulated Execution Ledger</h3>
                  <span className="text-xs text-slate-400 font-mono">{parsedTrades.length} trades shown</span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[#0B0F17] text-slate-400 border-b border-slate-800">
                      <tr>
                        <th className="py-3 px-4 font-medium">Side</th>
                        <th className="py-3 px-4 font-medium">Entry</th>
                        <th className="py-3 px-4 font-medium">Exit</th>
                        <th className="py-3 px-4 font-medium text-right">Volume</th>
                        <th className="py-3 px-4 font-medium text-right">Net P&L</th>
                        <th className="py-3 px-4 font-medium">Signal Reason</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {parsedTrades.slice(0, 25).map((t, idx) => (
                        <tr key={idx} className="hover:bg-slate-800/30">
                          <td className={`py-2.5 px-4 font-semibold ${t.side === 'BUY' ? 'text-emerald-400' : 'text-rose-400'}`}>
                            {t.side}
                          </td>
                          <td className="py-2.5 px-4 font-mono tabular-nums text-slate-200">{t.entryPrice}</td>
                          <td className="py-2.5 px-4 font-mono tabular-nums text-slate-200">{t.exitPrice}</td>
                          <td className="py-2.5 px-4 font-mono tabular-nums text-right text-slate-300">{t.volume}</td>
                          <td
                            className={`py-2.5 px-4 font-mono tabular-nums text-right font-medium ${
                              t.pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {t.pnl >= 0 ? '+' : ''}${t.pnl.toFixed(2)}
                          </td>
                          <td className="py-2.5 px-4 text-slate-400 max-w-xs truncate">{t.reason}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
