import React, { useState } from 'react';
import { Bot, Power, Trash2, Plus, Link2, Unlink, TrendingUp, AlertCircle } from 'lucide-react';
import { apiFetch } from '../api';
import { SparklineChart } from './Charts';
import type { BotConfig, MarketTick, Mt5Account, StrategyInfo, Trade, UserProfile } from '../types';

interface BotsAndMt5ViewProps {
  mode: 'mt5' | 'bots';
  user: UserProfile;
  accounts: Mt5Account[];
  ticks: MarketTick[];
  strategies: StrategyInfo[];
  bots: BotConfig[];
  trades: Trade[];
  onOpenConnectMt5: () => void;
  onRefreshAll: () => void;
  onSelectSymbolForTerminal: (symbol: string) => void;
  onGoToPaywall: () => void;
}

export function BotsAndMt5View({
  mode,
  user,
  accounts,
  ticks,
  strategies,
  bots,
  trades,
  onOpenConnectMt5,
  onRefreshAll,
  onSelectSymbolForTerminal,
  onGoToPaywall,
}: BotsAndMt5ViewProps) {
  const [selectedAccountId, setSelectedAccountId] = useState<string>(accounts[0]?.id || '');
  const [botSymbol, setBotSymbol] = useState('BTCUSDT');
  const [isGlobal, setIsGlobal] = useState(false);
  const [strategyId, setStrategyId] = useState('vcp_breakout');
  const [riskPercent, setRiskPercent] = useState('1.0');
  const [stopLossPips, setStopLossPips] = useState('35');
  const [takeProfitPips, setTakeProfitPips] = useState('75');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isSubscribed = user.role === 'admin' || user.subscription_status === 'active';
  const activeAccount = accounts.find((a) => a.id === selectedAccountId) || accounts[0];

  const handleToggleMt5Connection = async (id: string) => {
    await apiFetch(`/api/mt5/${id}/toggle-connection`, { method: 'POST' });
    onRefreshAll();
  };

  const handleDeployBot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSubscribed) {
      onGoToPaywall();
      return;
    }
    if (!activeAccount) {
      setError('Connect an MT5 broker account first.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await apiFetch('/api/bots', {
        method: 'POST',
        body: JSON.stringify({
          mt5AccountId: activeAccount.id,
          symbol: botSymbol,
          isGlobal,
          strategyId,
          riskPercent: Number(riskPercent),
          stopLossPips: Number(stopLossPips),
          takeProfitPips: Number(takeProfitPips),
        }),
      });
      onRefreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to deploy bot.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleQuickRunSymbolBot = async (sym: string) => {
    if (!isSubscribed) {
      onGoToPaywall();
      return;
    }
    if (!activeAccount) {
      onOpenConnectMt5();
      return;
    }
    await apiFetch('/api/bots', {
      method: 'POST',
      body: JSON.stringify({
        mt5AccountId: activeAccount.id,
        symbol: sym,
        isGlobal: false,
        strategyId,
        riskPercent: 1.0,
        stopLossPips: 35,
        takeProfitPips: 75,
      }),
    });
    onRefreshAll();
  };

  const handleToggleBot = async (botId: string) => {
    if (!isSubscribed) {
      onGoToPaywall();
      return;
    }
    await apiFetch(`/api/bots/${botId}/toggle`, { method: 'POST' });
    onRefreshAll();
  };

  const handleDeleteBot = async (botId: string) => {
    await apiFetch(`/api/bots/${botId}`, { method: 'DELETE' });
    onRefreshAll();
  };

  const handleCloseTrade = async (tradeId: string) => {
    await apiFetch(`/api/trades/${tradeId}/close`, { method: 'POST' });
    onRefreshAll();
  };

  if (mode === 'mt5') {
    return (
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-[#111827] border border-slate-800 rounded-2xl p-5 sm:p-6">
          <div>
            <h2 className="text-lg font-semibold text-white">Connected MT5 Brokers & Real-Time Symbol Feed</h2>
            <p className="text-xs text-slate-400">
              Monitor live MT5 terminal connectivity, open broker symbols, and run automated execution on any asset.
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenConnectMt5}
            className="px-4 py-2.5 rounded-lg bg-gradient-to-r from-emerald-500 to-emerald-600 hover:from-emerald-400 hover:to-emerald-500 text-white text-xs font-semibold flex items-center gap-2 self-start sm:self-auto whitespace-nowrap cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Connect MT5 Broker</span>
          </button>
        </div>

        {/* Connected Broker Accounts */}
        {accounts.length === 0 ? (
          <div className="bg-[#111827] border border-dashed border-slate-700 rounded-2xl p-8 text-center space-y-3">
            <p className="text-sm text-slate-300">No MT5 broker accounts linked yet.</p>
            <button
              type="button"
              onClick={onOpenConnectMt5}
              className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium cursor-pointer"
            >
              Link Your MT5 Broker Now
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {accounts.map((acc) => {
              const connected = acc.connection_status === 'connected';
              return (
                <div key={acc.id} className="bg-[#111827] border border-slate-800 rounded-2xl p-5 space-y-4">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="text-base font-semibold text-white">{acc.broker_name}</div>
                      <div className="text-xs text-slate-400 font-mono">
                        {acc.server} · #{acc.login}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleToggleMt5Connection(acc.id)}
                      className={`px-2.5 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 border cursor-pointer ${
                        connected
                          ? 'bg-emerald-950/40 border-emerald-700/60 text-emerald-300'
                          : 'bg-rose-950/40 border-rose-700/60 text-rose-300'
                      }`}
                    >
                      {connected ? <Link2 className="w-3.5 h-3.5" /> : <Unlink className="w-3.5 h-3.5" />}
                      <span>{connected ? 'Connected' : 'Disconnected'}</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-3 gap-2 pt-2 border-t border-slate-800/80 text-xs">
                    <div>
                      <div className="text-slate-400">Balance</div>
                      <div className="font-mono tabular-nums text-white font-semibold mt-0.5">
                        ${acc.balance.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-400">Equity</div>
                      <div className="font-mono tabular-nums text-emerald-400 font-semibold mt-0.5">
                        ${acc.equity.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-400">Free Margin</div>
                      <div className="font-mono tabular-nums text-slate-200 font-semibold mt-0.5">
                        ${acc.free_margin.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Live MT5 Broker Symbols Matrix */}
        <div className="bg-[#111827] border border-slate-800 rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-semibold text-white">Available Broker Symbols (Real-Time Stream)</h3>
              <p className="text-xs text-slate-400">Click any symbol to open chart or launch an automated trading bot</p>
            </div>
            <span className="text-xs font-mono text-slate-400">{ticks.length} active instruments</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#0B0F17] text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="py-3 px-4 font-medium">Symbol</th>
                  <th className="py-3 px-4 font-medium">Class</th>
                  <th className="py-3 px-4 font-medium text-right">Bid</th>
                  <th className="py-3 px-4 font-medium text-right">Ask</th>
                  <th className="py-3 px-4 font-medium text-right">24h Change</th>
                  <th className="py-3 px-4 font-medium w-28">Trend</th>
                  <th className="py-3 px-4 font-medium text-right">Automation</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {ticks.map((t) => {
                  const hasBot = bots.some((b) => (b.symbol === t.symbol || b.is_global === 1) && b.is_enabled === 1);
                  return (
                    <tr key={t.symbol} className="hover:bg-slate-800/30">
                      <td className="py-3 px-4">
                        <button
                          type="button"
                          onClick={() => onSelectSymbolForTerminal(t.symbol)}
                          className="text-left hover:text-emerald-400 transition-colors cursor-pointer"
                        >
                          <div className="font-semibold text-white">{t.symbol}</div>
                          <div className="text-[11px] text-slate-500">{t.name}</div>
                        </button>
                      </td>
                      <td className="py-3 px-4 text-slate-400">{t.assetClass}</td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-200">
                        {t.bid.toFixed(t.digits)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-200">
                        {t.ask.toFixed(t.digits)}
                      </td>
                      <td
                        className={`py-3 px-4 text-right font-mono tabular-nums font-medium ${
                          t.change24hPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {t.change24hPct >= 0 ? '+' : ''}
                        {t.change24hPct}%
                      </td>
                      <td className="py-2 px-4">
                        <SparklineChart data={t.sparkline} positive={t.change24hPct >= 0} height={28} />
                      </td>
                      <td className="py-3 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => handleQuickRunSymbolBot(t.symbol)}
                          className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap cursor-pointer ${
                            hasBot
                              ? 'bg-emerald-950/60 border border-emerald-700 text-emerald-300'
                              : 'bg-slate-800 hover:bg-emerald-600 text-white'
                          }`}
                        >
                          {hasBot ? 'Bot Active' : 'Run Bot'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Open & Recent Trades */}
        <div className="bg-[#111827] border border-slate-800 rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
            <h3 className="text-base font-semibold text-white">Real-Time MT5 Orders & Positions</h3>
            <span className="text-xs font-mono text-slate-400">
              {trades.filter((t) => t.status === 'OPEN').length} open positions
            </span>
          </div>
          {trades.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400">
              No trades executed yet. Use the execution ticket or deploy an algorithmic bot.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#0B0F17] text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="py-3 px-4 font-medium">Ticket</th>
                    <th className="py-3 px-4 font-medium">Symbol</th>
                    <th className="py-3 px-4 font-medium">Side</th>
                    <th className="py-3 px-4 font-medium text-right">Volume</th>
                    <th className="py-3 px-4 font-medium text-right">Open</th>
                    <th className="py-3 px-4 font-medium text-right">Current</th>
                    <th className="py-3 px-4 font-medium text-right">P&L</th>
                    <th className="py-3 px-4 font-medium">Status</th>
                    <th className="py-3 px-4 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {trades.slice(0, 30).map((t) => (
                    <tr key={t.id} className="hover:bg-slate-800/30">
                      <td className="py-3 px-4 font-mono text-slate-400">#{t.ticket_id}</td>
                      <td className="py-3 px-4 font-semibold text-white">{t.symbol}</td>
                      <td className={`py-3 px-4 font-semibold ${t.side === 'BUY' ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {t.side}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-200">{t.volume}</td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-300">{t.open_price}</td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-200">
                        {t.close_price ?? t.current_price}
                      </td>
                      <td
                        className={`py-3 px-4 text-right font-mono tabular-nums font-semibold ${
                          t.profit >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {t.profit >= 0 ? '+' : ''}${t.profit.toFixed(2)}
                      </td>
                      <td className="py-3 px-4">
                        <span className={t.status === 'OPEN' ? 'text-emerald-400 font-medium' : 'text-slate-500'}>
                          {t.status}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right">
                        {t.status === 'OPEN' && (
                          <button
                            type="button"
                            onClick={() => handleCloseTrade(t.id)}
                            className="px-2.5 py-1 rounded bg-rose-950/60 hover:bg-rose-600 border border-rose-800 text-rose-200 hover:text-white text-xs cursor-pointer"
                          >
                            Close
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    );
  }

  // mode === 'bots'
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Deploy Bot Card */}
        <form
          onSubmit={handleDeployBot}
          className="lg:col-span-5 bg-[#111827] border border-slate-800 rounded-2xl p-5 sm:p-6 space-y-4 self-start"
        >
          <div>
            <h2 className="text-base font-semibold text-white">Deploy Algorithmic Trading Bot</h2>
            <p className="text-xs text-slate-400">
              Powered by claude-trading-skills (VCP, CANSLIM, Discipline Gate) & Freqtrade / Jesse / HFTBacktest pipelines.
            </p>
          </div>

          {error && (
            <div className="p-3 rounded-lg bg-rose-950/50 border border-rose-800 text-xs text-rose-200 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">Target MT5 Account</label>
            <select
              value={activeAccount?.id || ''}
              onChange={(e) => setSelectedAccountId(e.target.value)}
              className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-emerald-500"
            >
              {accounts.length === 0 ? (
                <option value="">No MT5 account connected</option>
              ) : (
                accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.broker_name} #{a.login} (${a.equity.toLocaleString()})
                  </option>
                ))
              )}
            </select>
          </div>

          <div className="flex items-center gap-2 p-1 bg-[#0B0F17] border border-slate-800 rounded-lg">
            <button
              type="button"
              onClick={() => setIsGlobal(false)}
              className={`flex-1 py-2 px-3 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                !isGlobal ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Single Symbol Bot
            </button>
            <button
              type="button"
              onClick={() => setIsGlobal(true)}
              className={`flex-1 py-2 px-3 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                isGlobal ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Global Multi-Asset Bot
            </button>
          </div>

          {!isGlobal && (
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">Symbol</label>
              <select
                value={botSymbol}
                onChange={(e) => setBotSymbol(e.target.value)}
                className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-emerald-500"
              >
                {ticks.map((t) => (
                  <option key={t.symbol} value={t.symbol}>
                    {t.symbol} — {t.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">Strategy Engine</label>
            <select
              value={strategyId}
              onChange={(e) => setStrategyId(e.target.value)}
              className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-emerald-500"
            >
              {strategies.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.sourceFramework})
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">Risk %</label>
              <input
                type="number"
                min="0.2"
                max="5"
                step="0.2"
                value={riskPercent}
                onChange={(e) => setRiskPercent(e.target.value)}
                className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2 text-sm font-mono tabular-nums text-white"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">SL Pips</label>
              <input
                type="number"
                min="5"
                value={stopLossPips}
                onChange={(e) => setStopLossPips(e.target.value)}
                className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2 text-sm font-mono tabular-nums text-white"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">TP Pips</label>
              <input
                type="number"
                min="10"
                value={takeProfitPips}
                onChange={(e) => setTakeProfitPips(e.target.value)}
                className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2 text-sm font-mono tabular-nums text-white"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full py-2.5 px-4 rounded-lg bg-gradient-to-r from-emerald-500 to-emerald-600 hover:from-emerald-400 hover:to-emerald-500 text-white text-sm font-medium flex items-center justify-center gap-2 cursor-pointer"
          >
            <Bot className="w-4 h-4" />
            <span>{submitting ? 'Deploying...' : 'Launch Algorithmic Bot'}</span>
          </button>
        </form>

        {/* Active Bots List & Strategy Architecture Reference */}
        <div className="lg:col-span-7 space-y-6">
          <div className="bg-[#111827] border border-slate-800 rounded-2xl p-5 sm:p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-white">Active & Configured Bots</h3>
              <span className="text-xs font-mono text-slate-400">
                {bots.filter((b) => b.is_enabled === 1).length} / {bots.length} running
              </span>
            </div>

            {bots.length === 0 ? (
              <div className="p-6 rounded-xl bg-[#0B0F17] border border-slate-800 text-xs text-slate-400 text-center">
                No bots deployed yet. Configure a single-symbol or global bot on the left to start automated execution.
              </div>
            ) : (
              <div className="space-y-3">
                {bots.map((b) => {
                  const strat = strategies.find((s) => s.id === b.strategy_id);
                  const active = b.is_enabled === 1;
                  return (
                    <div
                      key={b.id}
                      className="p-4 rounded-xl bg-[#0B0F17] border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex items-center gap-2.5">
                          <span className="text-sm font-semibold text-white">
                            {b.is_global || b.symbol === '*' ? 'Global Multi-Asset Basket' : b.symbol}
                          </span>
                          <span className="text-xs text-slate-500">·</span>
                          <span className="text-xs text-emerald-400">{strat?.name || b.strategy_id}</span>
                        </div>
                        <div className="text-xs text-slate-400 font-mono">
                          Risk {b.risk_percent}% · SL {b.stop_loss_pips}p / TP {b.take_profit_pips}p · {b.timeframe}
                        </div>
                        {b.last_signal && (
                          <div className="text-[11px] text-slate-400 truncate">Last signal: {b.last_signal}</div>
                        )}
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleToggleBot(b.id)}
                          className={`px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 border cursor-pointer ${
                            active
                              ? 'bg-emerald-950/60 border-emerald-700 text-emerald-300'
                              : 'bg-slate-800 border-slate-700 text-slate-300'
                          }`}
                        >
                          <Power className="w-3.5 h-3.5" />
                          <span>{active ? 'Running' : 'Paused'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteBot(b.id)}
                          className="p-2 rounded-lg text-slate-400 hover:text-rose-400 hover:bg-rose-950/30 border border-slate-800 cursor-pointer"
                          title="Delete bot"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="bg-[#111827] border border-slate-800 rounded-2xl p-5 sm:p-6 space-y-3">
            <div className="flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-emerald-400" />
              <h3 className="text-sm font-semibold text-white">Strategy Engines & Risk Discipline</h3>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {strategies.map((s) => (
                <div key={s.id} className="p-3.5 rounded-xl bg-[#0B0F17] border border-slate-800 space-y-1">
                  <div className="text-xs font-semibold text-white">{s.name}</div>
                  <div className="text-[11px] text-emerald-400 font-mono">{s.sourceFramework}</div>
                  <p className="text-xs text-slate-400 leading-relaxed">{s.description}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
