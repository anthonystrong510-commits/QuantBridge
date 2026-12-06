import React, { useMemo, useState } from 'react';
import {
  Bot,
  Power,
  Trash2,
  Plus,
  Link2,
  Unlink,
  TrendingUp,
  AlertCircle,
  RefreshCw,
  Play,
  Square,
  Cpu,
  History,
  Layers,
} from 'lucide-react';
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

function parseAccountSymbols(acc?: Mt5Account): string[] {
  if (!acc?.symbols_json) return [];
  try {
    const parsed = JSON.parse(acc.symbols_json) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object' && 'symbol' in item) {
          return String((item as { symbol: unknown }).symbol || '');
        }
        return '';
      })
      .filter(Boolean);
  } catch {
    return [];
  }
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
  const [aiScope, setAiScope] = useState<'all' | 'multi' | 'single'>('multi');
  const [selectedMultiSymbols, setSelectedMultiSymbols] = useState<string[]>(['BTCUSDT', 'EURUSD', 'XAUUSD']);
  const [mt5TradesTab, setMt5TradesTab] = useState<'open' | 'history'>('open');
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [executingBotId, setExecutingBotId] = useState<string | null>(null);
  const [togglingAi, setTogglingAi] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Optional advanced custom bot override
  const [showCustomForm, setShowCustomForm] = useState(false);
  const [strategyId, setStrategyId] = useState('vcp_breakout');
  const [riskPercent, setRiskPercent] = useState('1.0');
  const [stopLossPips, setStopLossPips] = useState('35');
  const [takeProfitPips, setTakeProfitPips] = useState('75');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isSubscribed = user.role === 'admin' || user.subscription_status === 'active';
  const activeAccount = accounts.find((a) => a.id === selectedAccountId) || accounts[0];
  const openTrades = useMemo(() => trades.filter((t) => t.status === 'OPEN'), [trades]);
  const closedTrades = useMemo(() => trades.filter((t) => t.status === 'CLOSED'), [trades]);

  const brokerSymbols = useMemo(() => {
    const synced = parseAccountSymbols(activeAccount);
    if (synced.length === 0) return ticks;
    const set = new Set(synced);
    const matched = ticks.filter((t) => set.has(t.symbol));
    return matched.length > 0 ? matched : ticks;
  }, [activeAccount, ticks]);

  const activeAutoAiBot = useMemo(() => {
    if (!activeAccount || aiScope === 'multi') return undefined;
    const targetSym = aiScope === 'all' ? '*' : botSymbol;
    return bots.find(
      (b) => b.mt5_account_id === activeAccount.id && b.strategy_id === 'auto_ai' && b.symbol === targetSym
    );
  }, [activeAccount, bots, aiScope, botSymbol]);

  const handleToggleMt5Connection = async (id: string) => {
    await apiFetch(`/api/mt5/${id}/toggle-connection`, { method: 'POST' });
    onRefreshAll();
  };

  const handleSyncBrokerSymbols = async (id: string) => {
    setSyncingId(id);
    setError(null);
    try {
      await apiFetch(`/api/mt5/${id}/sync-symbols`, { method: 'POST' });
      onRefreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to sync broker symbols.');
    } finally {
      setSyncingId(null);
    }
  };

  const handleToggleAutoAi = async (targetSym?: string, globalOverride?: boolean) => {
    if (!isSubscribed) {
      onGoToPaywall();
      return;
    }
    if (!activeAccount) {
      onOpenConnectMt5();
      return;
    }
    setTogglingAi(true);
    setError(null);
    setStatusMsg(null);
    try {
      if (aiScope === 'multi' && targetSym === undefined && globalOverride === undefined) {
        if (selectedMultiSymbols.length === 0) {
          setError('Select 1 to 3 symbol pairs for separate multi-agent execution.');
          setTogglingAi(false);
          return;
        }
        const res = await apiFetch<{
          symbols: string[];
          tradesOpened: number;
          executions?: Array<{ symbol: string; opened: boolean; side: string; ticketId?: string }>;
        }>('/api/bots/multi-agent', {
          method: 'POST',
          body: JSON.stringify({
            mt5AccountId: activeAccount.id,
            symbols: selectedMultiSymbols.slice(0, 3),
          }),
        });
        const summary = res.executions
          ? res.executions
              .map((ex) => `${ex.symbol}: ${ex.opened ? `${ex.side} #${ex.ticketId}` : ex.side}`)
              .join(' | ')
          : `${res.tradesOpened} trade(s) opened`;
        setStatusMsg(
          `${res.symbols.length} symbol agents executed separately (${summary}).`
        );
      } else {
        const useGlobal = globalOverride !== undefined ? globalOverride : aiScope === 'all';
        const sym = targetSym || botSymbol;
        const res = await apiFetch<{ is_enabled: number; tradesOpened?: number }>('/api/bots/auto-toggle', {
          method: 'POST',
          body: JSON.stringify({
            mt5AccountId: activeAccount.id,
            symbol: sym,
            isGlobal: useGlobal,
          }),
        });
        setStatusMsg(
          res.is_enabled
            ? `AI Agent started on ${useGlobal ? 'all symbols' : sym} — ${res.tradesOpened || 0} trade(s) opened.`
            : `AI Agent stopped on ${useGlobal ? 'all symbols' : sym}.`
        );
      }
      onRefreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to toggle Autonomous AI.');
    } finally {
      setTogglingAi(false);
    }
  };

  const handleDeployCustomBot = async (e: React.FormEvent) => {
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
          isGlobal: aiScope === 'all',
          strategyId,
          riskPercent: Number(riskPercent),
          stopLossPips: Number(stopLossPips),
          takeProfitPips: Number(takeProfitPips),
        }),
      });
      onRefreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to deploy custom bot.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleBot = async (botId: string) => {
    if (!isSubscribed) {
      onGoToPaywall();
      return;
    }
    await apiFetch(`/api/bots/${botId}/toggle`, { method: 'POST' });
    onRefreshAll();
  };

  const handleExecuteBotNow = async (botId: string) => {
    if (!isSubscribed) {
      onGoToPaywall();
      return;
    }
    setExecutingBotId(botId);
    setError(null);
    try {
      const res = await apiFetch<{
        execution: { symbol: string; opened: boolean; side: string; ticketId?: string; reason: string; error?: string };
      }>(`/api/bots/${botId}/execute-now`, { method: 'POST' });
      const ex = res.execution;
      if (ex.error) {
        setError(`${ex.symbol}: ${ex.error}`);
      } else {
        setStatusMsg(
          ex.opened
            ? `${ex.symbol} executed separately: ${ex.side} #${ex.ticketId}`
            : `${ex.symbol}: ${ex.reason}`
        );
      }
      onRefreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Agent execution failed.');
    } finally {
      setExecutingBotId(null);
    }
  };

  const handleDeleteBot = async (botId: string) => {
    await apiFetch(`/api/bots/${botId}`, { method: 'DELETE' });
    onRefreshAll();
  };

  const handleCloseTrade = async (tradeId: string) => {
    await apiFetch(`/api/trades/${tradeId}/close`, { method: 'POST' });
    onRefreshAll();
  };

  const handleCloseAllTrades = async () => {
    await apiFetch('/api/trades/close-all', { method: 'POST', body: JSON.stringify({}) });
    onRefreshAll();
  };

  if (mode === 'mt5') {
    return (
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-[#111827] border border-slate-800 rounded-2xl p-5 sm:p-6">
          <div>
            <h2 className="text-lg font-semibold text-white">Connected MT5 Brokers & Real-Time Symbol Feed</h2>
            <p className="text-xs text-slate-400">
              Link your MT5 account, sync real broker symbols, and run autonomous AI or direct execution on any instrument.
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

        {error && (
          <div className="p-3 rounded-xl bg-rose-950/50 border border-rose-800 text-xs text-rose-200 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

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
              const syncedCount = parseAccountSymbols(acc).length;
              return (
                <div key={acc.id} className="bg-[#111827] border border-slate-800 rounded-2xl p-5 space-y-4">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="text-base font-semibold text-white">{acc.broker_name}</div>
                      <div className="text-xs text-slate-400 font-mono">
                        {acc.server} · #{acc.login} · 1:{acc.leverage}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleToggleMt5Connection(acc.id)}
                      className={`px-2.5 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 border cursor-pointer shrink-0 ${
                        connected
                          ? 'bg-emerald-950/40 border-emerald-700/60 text-emerald-300'
                          : 'bg-rose-950/40 border-rose-700/60 text-rose-300'
                      }`}
                    >
                      {connected ? <Link2 className="w-3.5 h-3.5" /> : <Unlink className="w-3.5 h-3.5" />}
                      <span>{connected ? 'Connected' : 'Disconnected'}</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-slate-800/80 text-xs">
                    <div>
                      <div className="text-slate-400">Available</div>
                      <div className="font-mono tabular-nums text-white font-semibold mt-0.5">
                        ${acc.free_margin.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-400">Equity</div>
                      <div className="font-mono tabular-nums text-emerald-400 font-semibold mt-0.5">
                        ${acc.equity.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-400">Balance</div>
                      <div className="font-mono tabular-nums text-slate-200 font-semibold mt-0.5">
                        ${acc.balance.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-400">Margin</div>
                      <div className="font-mono tabular-nums text-amber-300 font-semibold mt-0.5">
                        ${acc.margin.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                      </div>
                    </div>
                  </div>

                  <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between gap-2 text-xs">
                    <span className="text-slate-400 font-mono">
                      {acc.bridge_mode === 'metaapi' ? 'MetaApi Live' : 'Paper Bridge'} · {syncedCount} symbols
                    </span>
                    <button
                      type="button"
                      disabled={syncingId === acc.id}
                      onClick={() => handleSyncBrokerSymbols(acc.id)}
                      className="px-2.5 py-1.5 rounded-lg bg-[#0B0F17] border border-slate-700 hover:border-emerald-500 text-slate-200 hover:text-emerald-300 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${syncingId === acc.id ? 'animate-spin' : ''}`} />
                      <span>{syncingId === acc.id ? 'Syncing...' : 'Sync Positions'}</span>
                    </button>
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
              <p className="text-xs text-slate-400">
                Click any symbol to open chart & manual Buy/Sell ticket, or Run / Stop Autonomous AI on that symbol
              </p>
            </div>
            <span className="text-xs font-mono text-slate-400">{brokerSymbols.length} live instruments</span>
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
                  <th className="py-3 px-4 font-medium text-right">Open Pos</th>
                  <th className="py-3 px-4 font-medium text-right">Auto AI</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {brokerSymbols.map((t) => {
                  const hasAutoAi = bots.some(
                    (b) =>
                      b.is_enabled === 1 &&
                      b.strategy_id === 'auto_ai' &&
                      (b.symbol === t.symbol || b.is_global === 1) &&
                      (!activeAccount || b.mt5_account_id === activeAccount.id)
                  );
                  const symOpen = openTrades.filter((tr) => tr.symbol === t.symbol);
                  const symPnl = symOpen.reduce((s, tr) => s + tr.profit, 0);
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
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-[11px]">
                        {symOpen.length > 0 ? (
                          <span className={symPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                            {symOpen.length} · {symPnl >= 0 ? '+' : ''}${symPnl.toFixed(2)}
                          </span>
                        ) : (
                          <span className="text-slate-500">—</span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <button
                          type="button"
                          disabled={togglingAi}
                          onClick={() => handleToggleAutoAi(t.symbol, false)}
                          className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap cursor-pointer inline-flex items-center gap-1.5 border ${
                            hasAutoAi
                              ? 'bg-rose-950/60 border-rose-700 text-rose-200 hover:bg-rose-600 hover:text-white'
                              : 'bg-slate-800 border-slate-700 hover:bg-emerald-600 hover:border-emerald-500 text-white'
                          }`}
                        >
                          {hasAutoAi ? <Square className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                          <span>{hasAutoAi ? 'Stop AI' : 'Run AI'}</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Open Positions & Closed Trade History */}
        <div className="bg-[#111827] border border-slate-800 rounded-2xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setMt5TradesTab('open')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                  mt5TradesTab === 'open'
                    ? 'bg-emerald-600 text-white'
                    : 'bg-[#0B0F17] text-slate-400 border border-slate-800'
                }`}
              >
                Open Positions ({openTrades.length})
              </button>
              <button
                type="button"
                onClick={() => setMt5TradesTab('history')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer flex items-center gap-1.5 ${
                  mt5TradesTab === 'history'
                    ? 'bg-emerald-600 text-white'
                    : 'bg-[#0B0F17] text-slate-400 border border-slate-800'
                }`}
              >
                <History className="w-3.5 h-3.5" />
                <span>Trade History ({closedTrades.length})</span>
              </button>
            </div>
            {mt5TradesTab === 'open' && openTrades.length > 0 && (
              <button
                type="button"
                onClick={handleCloseAllTrades}
                className="px-3 py-1 rounded-lg bg-rose-950/60 hover:bg-rose-600 border border-rose-800 text-rose-200 hover:text-white text-xs cursor-pointer"
              >
                Close All ({openTrades.length})
              </button>
            )}
          </div>
          {(mt5TradesTab === 'open' ? openTrades : closedTrades).length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400">
              {mt5TradesTab === 'open'
                ? 'No open positions yet. Run AI agents on symbols above or execute from Trading Terminal.'
                : 'No closed trade history yet.'}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#0B0F17] text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="py-3 px-4 font-medium">Ticket</th>
                    <th className="py-3 px-4 font-medium">Symbol</th>
                    <th className="py-3 px-4 font-medium">Side</th>
                    <th className="py-3 px-4 font-medium">Strategy</th>
                    <th className="py-3 px-4 font-medium text-right">Volume</th>
                    <th className="py-3 px-4 font-medium text-right">Open</th>
                    <th className="py-3 px-4 font-medium text-right">
                      {mt5TradesTab === 'open' ? 'Mark' : 'Exit'}
                    </th>
                    <th className="py-3 px-4 font-medium text-right">P&L</th>
                    <th className="py-3 px-4 font-medium text-right">
                      {mt5TradesTab === 'open' ? 'Action' : 'Closed'}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {(mt5TradesTab === 'open' ? openTrades : closedTrades).slice(0, 50).map((t) => (
                    <tr key={t.id} className="hover:bg-slate-800/30">
                      <td className="py-3 px-4 font-mono text-slate-400">#{t.ticket_id}</td>
                      <td className="py-3 px-4 font-semibold text-white">{t.symbol}</td>
                      <td className={`py-3 px-4 font-semibold ${t.side === 'BUY' ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {t.side}
                      </td>
                      <td className="py-3 px-4 font-mono text-[11px] text-slate-300">{t.strategy_id || 'manual'}</td>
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
                      <td className="py-3 px-4 text-right">
                        {t.status === 'OPEN' ? (
                          <button
                            type="button"
                            onClick={() => handleCloseTrade(t.id)}
                            className="px-2.5 py-1 rounded bg-rose-950/60 hover:bg-rose-600 border border-rose-800 text-rose-200 hover:text-white text-xs cursor-pointer"
                          >
                            Close
                          </button>
                        ) : (
                          <span className="font-mono text-[11px] text-slate-400">
                            {t.closed_at ? new Date(t.closed_at).toLocaleTimeString() : 'Closed'}
                          </span>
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
  const autoAiRunning = activeAutoAiBot?.is_enabled === 1;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Primary Panel: Autonomous AI (Run / Stop) */}
        <div className="lg:col-span-5 space-y-4 self-start">
          <div className="bg-[#111827] border border-slate-800 rounded-2xl p-5 sm:p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-white flex items-center gap-2">
                  <Cpu className="w-4 h-4 text-emerald-400" />
                  <span>Autonomous AI Engine</span>
                </h2>
                <p className="text-xs text-slate-400 mt-1">
                  One-click Run / Stop. AI independently selects the highest-conviction algorithm, optimal lot size, and ATR-based SL & TP.
                </p>
              </div>
              <span
                className={`px-2.5 py-1 rounded-md text-[11px] font-semibold border whitespace-nowrap ${
                  autoAiRunning
                    ? 'bg-emerald-950/60 border-emerald-700 text-emerald-300'
                    : 'bg-slate-800 border-slate-700 text-slate-400'
                }`}
              >
                {autoAiRunning ? 'AI Running' : 'Stopped'}
              </span>
            </div>

            {error && (
              <div className="p-3 rounded-lg bg-rose-950/50 border border-rose-800 text-xs text-rose-200 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {statusMsg && (
              <div className="p-3 rounded-lg bg-emerald-950/50 border border-emerald-800 text-xs text-emerald-200">
                {statusMsg}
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
                      {a.broker_name} #{a.login} (Avail ${a.free_margin.toLocaleString()})
                    </option>
                  ))
                )}
              </select>
            </div>

            <div className="grid grid-cols-3 gap-1.5 p-1 bg-[#0B0F17] border border-slate-800 rounded-lg">
              <button
                type="button"
                onClick={() => setAiScope('multi')}
                className={`py-2 px-2 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  aiScope === 'multi' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                Multi-Agent
              </button>
              <button
                type="button"
                onClick={() => setAiScope('all')}
                className={`py-2 px-2 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  aiScope === 'all' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                All Symbols
              </button>
              <button
                type="button"
                onClick={() => setAiScope('single')}
                className={`py-2 px-2 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  aiScope === 'single' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                Single
              </button>
            </div>

            {aiScope === 'multi' && (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-300 font-medium flex items-center gap-1.5">
                    <Layers className="w-3.5 h-3.5 text-emerald-400" />
                    Select Up to 3 Symbol Pairs ({selectedMultiSymbols.length}/3)
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedMultiSymbols(
                        selectedMultiSymbols.length === 3
                          ? ['BTCUSDT']
                          : brokerSymbols.slice(0, 3).map((t) => t.symbol)
                      )
                    }
                    className="text-emerald-400 hover:text-emerald-300 cursor-pointer"
                  >
                    {selectedMultiSymbols.length === 3 ? 'Reset' : 'Top 3 Pairs'}
                  </button>
                </div>
                <div className="grid grid-cols-3 gap-1.5 max-h-40 overflow-y-auto">
                  {brokerSymbols.map((t) => {
                    const checked = selectedMultiSymbols.includes(t.symbol);
                    const disabled = !checked && selectedMultiSymbols.length >= 3;
                    return (
                      <button
                        key={t.symbol}
                        type="button"
                        disabled={disabled}
                        onClick={() =>
                          setSelectedMultiSymbols((prev) =>
                            prev.includes(t.symbol)
                              ? prev.filter((s) => s !== t.symbol)
                              : prev.length < 3
                                ? [...prev, t.symbol]
                                : prev
                          )
                        }
                        className={`px-2.5 py-1.5 rounded-lg border text-xs font-mono text-left cursor-pointer disabled:opacity-40 ${
                          checked
                            ? 'bg-emerald-950/60 border-emerald-500 text-emerald-200'
                            : 'bg-[#0B0F17] border-slate-800 text-slate-400 hover:border-slate-700'
                        }`}
                      >
                        {t.symbol}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {aiScope === 'single' && (
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">Symbol</label>
                <select
                  value={botSymbol}
                  onChange={(e) => setBotSymbol(e.target.value)}
                  className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-emerald-500"
                >
                  {brokerSymbols.map((t) => (
                    <option key={t.symbol} value={t.symbol}>
                      {t.symbol} — {t.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="p-3.5 rounded-xl bg-[#0B0F17] border border-slate-800 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Strategy Selection</span>
                <span className="text-emerald-400 font-medium">Auto-Best (5 Engines)</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Position Sizing (Lots)</span>
                <span className="text-white font-mono">AI Equity & Margin-Safe</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Stop Loss & Take Profit</span>
                <span className="text-white font-mono">Dynamic 1.5x ATR / 1.9R</span>
              </div>
            </div>

            <button
              type="button"
              disabled={togglingAi}
              onClick={() => handleToggleAutoAi()}
              className={`w-full py-3 px-4 rounded-xl text-white text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer transition-all disabled:opacity-50 ${
                autoAiRunning
                  ? 'bg-gradient-to-r from-rose-600 to-rose-700 hover:from-rose-500 hover:to-rose-600'
                  : 'bg-gradient-to-r from-emerald-500 to-emerald-600 hover:from-emerald-400 hover:to-emerald-500'
              }`}
            >
              {autoAiRunning ? <Square className="w-4 h-4" /> : <Play className="w-4 h-4" />}
              <span>
                {!isSubscribed
                  ? 'Unlock Subscription to Run AI'
                  : accounts.length === 0
                    ? 'Connect MT5 Broker First'
                    : togglingAi
                      ? 'Launching AI Agents...'
                      : aiScope === 'multi'
                        ? `Run ${selectedMultiSymbols.length} Independent AI Agents`
                        : autoAiRunning
                          ? `Stop Auto AI (${aiScope === 'all' ? 'All Symbols' : botSymbol})`
                          : `Run Auto AI (${aiScope === 'all' ? 'All Symbols' : botSymbol})`}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setShowCustomForm((v) => !v)}
              className="w-full text-center text-xs text-slate-400 hover:text-emerald-400 pt-1 cursor-pointer"
            >
              {showCustomForm ? 'Hide custom manual strategy settings' : 'Configure custom single-strategy override'}
            </button>
          </div>

          {showCustomForm && (
            <form
              onSubmit={handleDeployCustomBot}
              className="bg-[#111827] border border-slate-800 rounded-2xl p-5 space-y-3.5"
            >
              <div className="text-sm font-semibold text-white">Custom Strategy Override</div>
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">Strategy Engine</label>
                <select
                  value={strategyId}
                  onChange={(e) => setStrategyId(e.target.value)}
                  className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2 text-xs text-white"
                >
                  {strategies
                    .filter((s) => s.id !== 'auto_ai')
                    .map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} ({s.sourceFramework})
                      </option>
                    ))}
                </select>
              </div>
              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Risk %</label>
                  <input
                    type="number"
                    min="0.2"
                    max="5"
                    step="0.2"
                    value={riskPercent}
                    onChange={(e) => setRiskPercent(e.target.value)}
                    className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-2.5 py-2 text-xs font-mono tabular-nums text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">SL Pips</label>
                  <input
                    type="number"
                    min="5"
                    value={stopLossPips}
                    onChange={(e) => setStopLossPips(e.target.value)}
                    className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-2.5 py-2 text-xs font-mono tabular-nums text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">TP Pips</label>
                  <input
                    type="number"
                    min="10"
                    value={takeProfitPips}
                    onChange={(e) => setTakeProfitPips(e.target.value)}
                    className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-2.5 py-2 text-xs font-mono tabular-nums text-white"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="w-full py-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-white text-xs font-medium flex items-center justify-center gap-2 cursor-pointer"
              >
                <Bot className="w-4 h-4" />
                <span>{submitting ? 'Deploying...' : 'Deploy Custom Bot'}</span>
              </button>
            </form>
          )}
        </div>

        {/* Active Bots List & Strategy Architecture Reference */}
        <div className="lg:col-span-7 space-y-6">
          <div className="bg-[#111827] border border-slate-800 rounded-2xl p-5 sm:p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-white">Active AI & Algorithmic Bots</h3>
              <span className="text-xs font-mono text-slate-400">
                {bots.filter((b) => b.is_enabled === 1).length} / {bots.length} running
              </span>
            </div>

            {bots.length === 0 ? (
              <div className="p-6 rounded-xl bg-[#0B0F17] border border-slate-800 text-xs text-slate-400 text-center">
                No automated bots active yet. Click Run Auto AI on the left to start autonomous trading.
              </div>
            ) : (
              <div className="space-y-3">
                {bots.map((b) => {
                  const strat = strategies.find((s) => s.id === b.strategy_id);
                  const active = b.is_enabled === 1;
                  const isAutoAi = b.strategy_id === 'auto_ai';
                  const botOpen = openTrades.filter((t) => t.bot_id === b.id);
                  const botPnl = botOpen.reduce((s, t) => s + t.profit, 0);
                  return (
                    <div
                      key={b.id}
                      className="p-4 rounded-xl bg-[#0B0F17] border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-white">
                            {b.is_global || b.symbol === '*' ? 'All Broker Symbols' : b.symbol}
                          </span>
                          <span className="text-xs text-slate-500">·</span>
                          <span className="text-xs text-emerald-400">{strat?.name || b.strategy_id}</span>
                          {botOpen.length > 0 && (
                            <span
                              className={`text-[11px] font-mono tabular-nums ${
                                botPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              ({botOpen.length} open · {botPnl >= 0 ? '+' : ''}${botPnl.toFixed(2)})
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-slate-400 font-mono">
                          {isAutoAi
                            ? 'Autonomous Lot Sizing · Dynamic ATR SL & TP'
                            : `Risk ${b.risk_percent}% · SL ${b.stop_loss_pips}p / TP ${b.take_profit_pips}p · ${b.timeframe}`}
                        </div>
                        {b.last_signal && (
                          <div className="text-[11px] text-slate-400 truncate">Last decision: {b.last_signal}</div>
                        )}
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={executingBotId === b.id}
                          onClick={() => handleExecuteBotNow(b.id)}
                          className="px-2.5 py-1.5 rounded-lg text-xs font-medium bg-sky-950/60 border border-sky-700 text-sky-200 hover:bg-sky-600 hover:text-white cursor-pointer disabled:opacity-50"
                        >
                          {executingBotId === b.id ? 'Running...' : 'Execute'}
                        </button>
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
                          <span>{active ? 'Running' : 'Stopped'}</span>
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
              <h3 className="text-sm font-semibold text-white">Strategy Engines Evaluated by Autonomous AI</h3>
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
