import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  LayoutDashboard,
  Server,
  Bot,
  LineChart,
  Wallet,
  Shield,
  Search,
  Bell,
  LogOut,
  ChevronLeft,
  ChevronRight,
  Menu,
  X,
  Plus,
  CheckCheck,
  ShieldCheck,
  Lock,
  ArrowUpRight,
  ArrowDownRight,
  Play,
  Square,
  Cpu,
  History,
  Layers,
} from 'lucide-react';
import { apiFetch, getAuthToken, getWsBaseUrl, isNotFoundApiError, setAuthToken } from './api';
import {
  buildUserProfileFromFirebase,
  consumeFirebaseRedirectResult,
  firebaseSignOut,
  syncFirebaseUserDocs,
  waitForInitialFirebaseUser,
} from './firebase';
import { AuthScreen } from './components/AuthScreen';
import { CandlestickChart, SparklineChart } from './components/Charts';
import { ConnectMt5Modal } from './components/ConnectMt5Modal';
import { PaywallWalletView } from './components/PaywallWalletView';
import { BacktestLabView } from './components/BacktestLabView';
import { BotsAndMt5View } from './components/BotsAndMt5View';
import { AdminConsoleView } from './components/AdminConsoleView';
import type {
  BotConfig,
  Candle,
  MarketTick,
  Mt5Account,
  NotificationItem,
  StrategyInfo,
  Trade,
  UserProfile,
} from './types';

type NavTab = 'overview' | 'mt5' | 'bots' | 'backtest' | 'wallet' | 'admin';

const AVATAR_TRADER = '/src/assets/images/avatar_trader_profile_1796569119086.jpg';
const AVATAR_ADMIN = '/src/assets/images/avatar_admin_profile_1796569119972.jpg';

const CARD_GRADIENTS = [
  'bg-gradient-to-br from-[#172536] via-[#122629] to-[#111827]',
  'bg-gradient-to-br from-[#1b2238] via-[#1a1f35] to-[#111827]',
  'bg-gradient-to-br from-[#231d32] via-[#1c1a2e] to-[#111827]',
  'bg-gradient-to-br from-[#1a2926] via-[#142026] to-[#111827]',
];

const BAR_COLORS = ['bg-amber-500', 'bg-sky-500', 'bg-emerald-500', 'bg-indigo-500'];

export default function App() {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [booting, setBooting] = useState(true);

  const [activeTab, setActiveTab] = useState<NavTab>('overview');
  const [sidebarExpanded, setSidebarExpanded] = useState(true);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);

  const [ticks, setTicks] = useState<MarketTick[]>([]);
  const [strategies, setStrategies] = useState<StrategyInfo[]>([]);
  const [selectedSymbol, setSelectedSymbol] = useState('BTCUSDT');
  const [candles, setCandles] = useState<Candle[]>([]);

  const [accounts, setAccounts] = useState<Mt5Account[]>([]);
  const [trades, setTrades] = useState<Trade[]>([]);
  const [bots, setBots] = useState<BotConfig[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [notifOpen, setNotifOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  const [connectMt5Open, setConnectMt5Open] = useState(false);

  // Quick Order / Auto AI Ticket State
  const [ticketMode, setTicketMode] = useState<'manual' | 'auto_ai'>('manual');
  const [ticketAccountId, setTicketAccountId] = useState('');
  const [ticketVolume, setTicketVolume] = useState('0.10');
  const [ticketSl, setTicketSl] = useState('');
  const [ticketTp, setTicketTp] = useState('');
  const [autoAiScope, setAutoAiScope] = useState<'all' | 'multi' | 'single'>('multi');
  const [selectedAiSymbols, setSelectedAiSymbols] = useState<string[]>(['BTCUSDT', 'EURUSD', 'XAUUSD']);
  const [quickLedgerTab, setQuickLedgerTab] = useState<'open' | 'history'>('open');
  const [tradesLedgerTab, setTradesLedgerTab] = useState<'open' | 'history'>('open');
  const [ticketLoading, setTicketLoading] = useState(false);
  const [executingBotId, setExecutingBotId] = useState<string | null>(null);
  const [closingTradeId, setClosingTradeId] = useState<string | null>(null);
  const [bulkClosing, setBulkClosing] = useState(false);
  const [ticketMsg, setTicketMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const wsRef = useRef<WebSocket | null>(null);

  const fetchAllWorkspaceData = useCallback(async () => {
    try {
      const [mkt, accs, trds, bts, notifs] = await Promise.all([
        apiFetch<{ ticks: MarketTick[]; strategies: StrategyInfo[] }>('/api/market/ticks'),
        apiFetch<{ accounts: Mt5Account[] }>('/api/mt5/accounts'),
        apiFetch<{ trades: Trade[] }>('/api/trades'),
        apiFetch<{ bots: BotConfig[] }>('/api/bots'),
        apiFetch<{ notifications: NotificationItem[] }>('/api/notifications'),
      ]);
      setTicks(mkt.ticks);
      setStrategies(mkt.strategies);
      setAccounts(accs.accounts);
      setTrades(trds.trades);
      setBots(bts.bots);
      setNotifications(notifs.notifications);
      if (accs.accounts.length > 0 && !ticketAccountId) {
        setTicketAccountId(accs.accounts[0].id);
      }
    } catch {
      // handled gracefully
    }
  }, [ticketAccountId]);

  const fetchCandlesForSymbol = useCallback(async (sym: string) => {
    try {
      const res = await apiFetch<{ candles: Candle[] }>(`/api/market/candles/${encodeURIComponent(sym)}`);
      setCandles(res.candles);
    } catch {
      // ignore
    }
  }, []);

  // Check existing cookie / Firebase session on initial load
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const redirected = await consumeFirebaseRedirectResult().catch(() => null);
        if (redirected && active) {
          void syncFirebaseUserDocs(redirected.user);
          try {
            const res = await apiFetch<{ token: string; user: UserProfile }>('/api/auth/firebase-google', {
              method: 'POST',
              body: JSON.stringify({ idToken: redirected.idToken }),
            });
            setAuthToken(res.token);
            if (active) setUser(res.user);
            return;
          } catch (err) {
            if (isNotFoundApiError(err)) {
              const profile = await buildUserProfileFromFirebase(redirected.user);
              if (active) setUser(profile);
              return;
            }
          }
        }

        const res = await apiFetch<{ user: UserProfile; token?: string }>('/api/auth/me');
        if (res.token) setAuthToken(res.token);
        if (active) setUser(res.user);
      } catch (err) {
        const fbUser = await waitForInitialFirebaseUser();
        if (fbUser) {
          const idToken = await fbUser.getIdToken().catch(() => null);
          if (idToken) {
            try {
              const synced = await apiFetch<{ token: string; user: UserProfile }>('/api/auth/firebase-google', {
                method: 'POST',
                body: JSON.stringify({ idToken }),
              });
              setAuthToken(synced.token);
              if (active) setUser(synced.user);
              return;
            } catch (syncErr) {
              if (!isNotFoundApiError(syncErr) && !isNotFoundApiError(err)) {
                // fall through to client Firebase fallback profile
              }
            }
          }
          const profile = await buildUserProfileFromFirebase(fbUser);
          if (active) setUser(profile);
        } else if (active) {
          setUser(null);
        }
      } finally {
        if (active) setBooting(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!user) return;
    void fetchAllWorkspaceData();
    void fetchCandlesForSymbol(selectedSymbol);
  }, [user, fetchAllWorkspaceData, fetchCandlesForSymbol, selectedSymbol]);

  // Real-time WebSocket stream with automatic REST polling fallback (for Vercel serverless)
  useEffect(() => {
    if (!user) return;
    const token = getAuthToken();

    let cancelled = false;
    let openedOnce = false;
    let failedAttempts = 0;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;

    const startFallbackPolling = () => {
      if (pollTimer || cancelled) return;
      pollTimer = setInterval(() => {
        void fetchAllWorkspaceData();
      }, 6000);
    };

    const isVercelHost = typeof window !== 'undefined' && window.location.hostname.endsWith('.vercel.app');
    if (!token || isVercelHost) {
      startFallbackPolling();
      return () => {
        cancelled = true;
        if (pollTimer) clearInterval(pollTimer);
      };
    }

    const connectWs = () => {
      if (cancelled) return;
      let openedThisSocket = false;
      const ws = new WebSocket(`${getWsBaseUrl()}/ws?token=${encodeURIComponent(token)}`);
      wsRef.current = ws;

      ws.onopen = () => {
        openedOnce = true;
        openedThisSocket = true;
        failedAttempts = 0;
        if (pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
      };

      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data) as { event: string; payload: unknown };
          if (msg.event === 'market_ticks') {
            setTicks(msg.payload as MarketTick[]);
          } else if (msg.event === 'portfolio_update') {
            const p = msg.payload as { trades: Trade[]; accounts: Mt5Account[] };
            setTrades(p.trades);
            setAccounts(p.accounts);
          } else if (msg.event === 'trade_executed' || msg.event === 'trade_closed') {
            void fetchAllWorkspaceData();
          } else if (msg.event === 'notification') {
            const notif = msg.payload as NotificationItem;
            setNotifications((prev) => [notif, ...prev.slice(0, 39)]);
          } else if (msg.event === 'subscription_updated') {
            void apiFetch<{ user: UserProfile }>('/api/auth/me').then((r) => setUser(r.user));
          }
        } catch {
          // ignore invalid frames
        }
      };

      ws.onclose = () => {
        if (cancelled) return;
        if (!openedThisSocket) {
          failedAttempts += 1;
        }
        if (!openedOnce && failedAttempts >= 2) {
          // Serverless environment without WebSocket upgrade support: use REST polling cleanly
          startFallbackPolling();
          return;
        }
        reconnectTimer = setTimeout(connectWs, 4000);
      };
    };

    connectWs();
    return () => {
      cancelled = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (pollTimer) clearInterval(pollTimer);
      wsRef.current?.close();
    };
  }, [user, fetchAllWorkspaceData]);

  // Refresh selected symbol candles periodically
  useEffect(() => {
    if (!user) return;
    const id = setInterval(() => void fetchCandlesForSymbol(selectedSymbol), 8000);
    return () => clearInterval(id);
  }, [user, selectedSymbol, fetchCandlesForSymbol]);

  const handleLogout = async () => {
    await Promise.all([
      apiFetch('/api/auth/logout', { method: 'POST' }).catch(() => undefined),
      firebaseSignOut(),
    ]);
    setAuthToken(null);
    wsRef.current?.close();
    setUser(null);
  };

  const handleMarkAllRead = async () => {
    await apiFetch('/api/notifications/mark-read', { method: 'POST', body: JSON.stringify({}) });
    setNotifications((prev) => prev.map((n) => ({ ...n, is_read: 1 })));
  };

  const handleManualExecute = async (side: 'BUY' | 'SELL') => {
    if (!user) return;
    const isSubscribed = user.role === 'admin' || user.subscription_status === 'active';
    if (!isSubscribed) {
      setActiveTab('wallet');
      return;
    }
    const targetAcc = accounts.find((a) => a.id === ticketAccountId) || accounts[0];
    if (!targetAcc) {
      setConnectMt5Open(true);
      return;
    }

    setTicketLoading(true);
    setTicketMsg(null);
    try {
      await apiFetch('/api/trades/execute', {
        method: 'POST',
        body: JSON.stringify({
          mt5AccountId: targetAcc.id,
          symbol: selectedSymbol,
          side,
          volume: Number(ticketVolume) || 0.01,
          stopLossPips: ticketSl.trim() ? Number(ticketSl) : 0,
          takeProfitPips: ticketTp.trim() ? Number(ticketTp) : 0,
          strategyId: 'manual_web',
        }),
      });
      setTicketMsg({ type: 'ok', text: `${side} ${ticketVolume} ${selectedSymbol} executed on MT5.` });
      await fetchAllWorkspaceData();
    } catch (err) {
      setTicketMsg({ type: 'err', text: err instanceof Error ? err.message : 'Execution error.' });
    } finally {
      setTicketLoading(false);
    }
  };

  const handleToggleAutoAiTicket = async () => {
    if (!user) return;
    const isSubscribed = user.role === 'admin' || user.subscription_status === 'active';
    if (!isSubscribed) {
      setActiveTab('wallet');
      return;
    }
    const targetAcc = accounts.find((a) => a.id === ticketAccountId) || accounts[0];
    if (!targetAcc) {
      setConnectMt5Open(true);
      return;
    }

    setTicketLoading(true);
    setTicketMsg(null);
    try {
      if (autoAiScope === 'multi') {
        if (selectedAiSymbols.length === 0) {
          setTicketMsg({ type: 'err', text: 'Select 1 to 3 symbol pairs for separate multi-agent execution.' });
          setTicketLoading(false);
          return;
        }
        const res = await apiFetch<{
          tradesOpened: number;
          symbols: string[];
          executions?: Array<{ symbol: string; opened: boolean; side: string; ticketId?: string }>;
        }>('/api/bots/multi-agent', {
          method: 'POST',
          body: JSON.stringify({
            mt5AccountId: targetAcc.id,
            symbols: selectedAiSymbols.slice(0, 3),
          }),
        });
        const detail = res.executions
          ? res.executions
              .map((ex) => `${ex.symbol}: ${ex.opened ? `${ex.side} #${ex.ticketId}` : ex.side}`)
              .join(' · ')
          : `${res.tradesOpened} trade(s) opened`;
        setTicketMsg({
          type: 'ok',
          text: `${res.symbols.length} AI pairs executed separately (${detail}).`,
        });
      } else {
        const isGlobalMode = autoAiScope === 'all';
        const res = await apiFetch<{ is_enabled: number; tradesOpened?: number }>('/api/bots/auto-toggle', {
          method: 'POST',
          body: JSON.stringify({
            mt5AccountId: targetAcc.id,
            symbol: selectedSymbol,
            isGlobal: isGlobalMode,
          }),
        });
        setTicketMsg({
          type: 'ok',
          text: res.is_enabled
            ? `Autonomous AI started (${isGlobalMode ? 'all symbols' : selectedSymbol}) — ${res.tradesOpened || 0} trade(s) opened.`
            : `Autonomous AI stopped (${isGlobalMode ? 'all symbols' : selectedSymbol}).`,
        });
      }
      await fetchAllWorkspaceData();
    } catch (err) {
      setTicketMsg({ type: 'err', text: err instanceof Error ? err.message : 'AI toggle error.' });
    } finally {
      setTicketLoading(false);
    }
  };

  const handleExecuteBotSeparately = async (botId: string) => {
    setExecutingBotId(botId);
    setTicketMsg(null);
    try {
      const res = await apiFetch<{
        execution: { symbol: string; opened: boolean; side: string; ticketId?: string; reason: string; error?: string };
      }>(`/api/bots/${botId}/execute-now`, { method: 'POST' });
      const ex = res.execution;
      if (ex.error) {
        setTicketMsg({ type: 'err', text: `${ex.symbol}: ${ex.error}` });
      } else {
        setTicketMsg({
          type: 'ok',
          text: ex.opened
            ? `${ex.symbol} executed separately: ${ex.side} #${ex.ticketId}`
            : `${ex.symbol}: ${ex.reason}`,
        });
      }
      await fetchAllWorkspaceData();
    } catch (err) {
      setTicketMsg({ type: 'err', text: err instanceof Error ? err.message : 'Agent execution error.' });
    } finally {
      setExecutingBotId(null);
    }
  };

  const handleStopBotFromTicket = async (botId: string) => {
    await apiFetch(`/api/bots/${botId}/toggle`, { method: 'POST' });
    await fetchAllWorkspaceData();
  };

  const handleCloseTrade = async (tradeId: string) => {
    setClosingTradeId(tradeId);
    try {
      await apiFetch(`/api/trades/${tradeId}/close`, { method: 'POST' });
      await fetchAllWorkspaceData();
    } catch (err) {
      setTicketMsg({ type: 'err', text: err instanceof Error ? err.message : 'Failed to close position.' });
    } finally {
      setClosingTradeId(null);
    }
  };

  const handleCloseAllTrades = async () => {
    setBulkClosing(true);
    try {
      await apiFetch('/api/trades/close-all', { method: 'POST', body: JSON.stringify({}) });
      await fetchAllWorkspaceData();
    } catch (err) {
      setTicketMsg({ type: 'err', text: err instanceof Error ? err.message : 'Bulk close failed.' });
    } finally {
      setBulkClosing(false);
    }
  };

  const handleToggleAdminDelegation = async (accId: string) => {
    await apiFetch(`/api/mt5/${accId}/toggle-admin-access`, { method: 'POST' });
    await fetchAllWorkspaceData();
  };

  const filteredTicks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return ticks;
    return ticks.filter((t) => t.symbol.toLowerCase().includes(q) || t.name.toLowerCase().includes(q));
  }, [ticks, searchQuery]);

  const topFourTicks = useMemo(() => {
    const preferred = ['BTCUSDT', 'ETHUSDT', 'EURUSD', 'XAUUSD'];
    const list = preferred.map((s) => ticks.find((t) => t.symbol === s)).filter(Boolean) as MarketTick[];
    return list.length > 0 ? list : filteredTicks.slice(0, 4);
  }, [ticks, filteredTicks]);

  const activeTick = useMemo(
    () => ticks.find((t) => t.symbol === selectedSymbol) || ticks[0],
    [ticks, selectedSymbol]
  );

  const selectedTicketAccount = useMemo(
    () => accounts.find((a) => a.id === ticketAccountId) || accounts[0],
    [accounts, ticketAccountId]
  );

  const ticketTicks = useMemo(() => {
    if (!selectedTicketAccount?.symbols_json) return ticks;
    try {
      const syms = JSON.parse(selectedTicketAccount.symbols_json) as unknown;
      if (Array.isArray(syms) && syms.length > 0) {
        const set = new Set(
          syms
            .map((s) => {
              if (typeof s === 'string') return s;
              if (s && typeof s === 'object' && 'symbol' in s) {
                return String((s as { symbol: unknown }).symbol || '');
              }
              return '';
            })
            .filter(Boolean)
        );
        const matched = ticks.filter((t) => set.has(t.symbol));
        if (matched.length > 0) return matched;
      }
    } catch {
      // fallback to full tick list
    }
    return ticks;
  }, [selectedTicketAccount, ticks]);

  const activeAutoAiTicketBot = useMemo(() => {
    if (!selectedTicketAccount || autoAiScope === 'multi') return undefined;
    const targetSym = autoAiScope === 'all' ? '*' : selectedSymbol;
    return bots.find(
      (b) => b.mt5_account_id === selectedTicketAccount.id && b.strategy_id === 'auto_ai' && b.symbol === targetSym
    );
  }, [selectedTicketAccount, bots, autoAiScope, selectedSymbol]);

  const runningAccountAgents = useMemo(() => {
    if (!selectedTicketAccount) return [];
    return bots.filter((b) => b.mt5_account_id === selectedTicketAccount.id && b.is_enabled === 1);
  }, [selectedTicketAccount, bots]);

  const totalEquity = useMemo(() => accounts.reduce((s, a) => s + a.equity, 0), [accounts]);
  const totalBalance = useMemo(() => accounts.reduce((s, a) => s + a.balance, 0), [accounts]);
  const totalUsedMargin = useMemo(() => accounts.reduce((s, a) => s + a.margin, 0), [accounts]);
  const totalFreeMargin = useMemo(() => accounts.reduce((s, a) => s + a.free_margin, 0), [accounts]);
  const openTrades = useMemo(() => trades.filter((t) => t.status === 'OPEN'), [trades]);
  const closedTrades = useMemo(() => trades.filter((t) => t.status === 'CLOSED'), [trades]);
  const floatingPnl = useMemo(() => openTrades.reduce((s, t) => s + t.profit, 0), [openTrades]);
  const realizedPnl = useMemo(() => closedTrades.reduce((s, t) => s + t.profit, 0), [closedTrades]);
  const closedWinRate = useMemo(() => {
    if (closedTrades.length === 0) return 0;
    const wins = closedTrades.filter((t) => t.profit > 0).length;
    return Math.round((wins / closedTrades.length) * 100);
  }, [closedTrades]);
  const unreadCount = useMemo(() => notifications.filter((n) => n.is_read === 0).length, [notifications]);

  if (booting) {
    return (
      <div className="min-h-screen bg-[#0B0F17] text-slate-300 flex items-center justify-center text-sm">
        Initializing QuantBridge MT5...
      </div>
    );
  }

  if (!user) {
    return (
      <AuthScreen
        onAuthenticated={(u, tok) => {
          if (tok) setAuthToken(tok);
          setUser(u);
        }}
      />
    );
  }

  const isSubscribed = user.role === 'admin' || user.subscription_status === 'active';

  const navItems: Array<{ id: NavTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'overview', label: 'Trading Terminal', icon: LayoutDashboard },
    { id: 'mt5', label: 'MT5 Brokers', icon: Server },
    { id: 'bots', label: 'Auto Bots', icon: Bot },
    { id: 'backtest', label: 'Backtesting Lab', icon: LineChart },
    { id: 'wallet', label: 'Wallet & Paywall', icon: Wallet },
    ...(user.role === 'admin' ? [{ id: 'admin' as NavTab, label: 'Admin Console', icon: Shield }] : []),
  ];

  const renderSidebarLinks = (isMobile = false) => (
    <nav className="flex-1 px-3 py-4 space-y-1.5 overflow-y-auto">
      {navItems.map((item) => {
        const Icon = item.icon;
        const active = activeTab === item.id;
        const expanded = isMobile || sidebarExpanded;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => {
              setActiveTab(item.id);
              if (isMobile) setMobileDrawerOpen(false);
            }}
            className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-all cursor-pointer whitespace-nowrap ${
              active
                ? 'bg-gradient-to-r from-emerald-500 to-emerald-600 text-white shadow-md shadow-emerald-950/50'
                : 'text-slate-400 hover:text-white hover:bg-slate-800/60'
            } ${!expanded ? 'justify-center px-0' : ''}`}
            title={!expanded ? item.label : undefined}
          >
            <Icon className="w-4 h-4 shrink-0" />
            {expanded && <span className="truncate">{item.label}</span>}
          </button>
        );
      })}
    </nav>
  );

  return (
    <div className="min-h-screen bg-[#0B0F17] text-slate-100 flex">
      {/* Desktop Scalable Sidebar */}
      <aside
        className={`hidden md:flex flex-col border-r border-slate-800/80 bg-[#0F1522] shrink-0 transition-all duration-200 ${
          sidebarExpanded ? 'w-60' : 'w-[72px]'
        }`}
      >
        <div className="h-16 px-4 flex items-center justify-between border-b border-slate-800/80">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-rose-500 to-emerald-500 flex items-center justify-center shrink-0">
              <svg viewBox="0 0 24 24" className="w-4 h-4 text-white" fill="none" stroke="currentColor" strokeWidth="2.3">
                <path d="M4 17l5-5 4 4 7-9" strokeLinecap="round" strokeLinejoin="round" />
                <path d="M16 7h4v4" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </div>
            {sidebarExpanded && <span className="font-bold text-base tracking-tight text-white truncate">QuantBridge</span>}
          </div>
          <button
            type="button"
            onClick={() => setSidebarExpanded((v) => !v)}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
            title={sidebarExpanded ? 'Collapse sidebar' : 'Expand sidebar'}
          >
            {sidebarExpanded ? <ChevronLeft className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
          </button>
        </div>

        {renderSidebarLinks(false)}

        <div className="p-3 border-t border-slate-800/80">
          <button
            type="button"
            onClick={handleLogout}
            className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-xs font-medium text-slate-400 hover:text-rose-300 hover:bg-rose-950/30 transition-colors cursor-pointer whitespace-nowrap ${
              !sidebarExpanded ? 'justify-center px-0' : ''
            }`}
          >
            <LogOut className="w-4 h-4 shrink-0" />
            {sidebarExpanded && <span>Sign Out</span>}
          </button>
        </div>
      </aside>

      {/* Mobile / Tablet Slide-Over Sidebar */}
      {mobileDrawerOpen && (
        <div className="fixed inset-0 z-50 md:hidden flex">
          <div className="fixed inset-0 bg-black/70" onClick={() => setMobileDrawerOpen(false)} />
          <aside className="relative z-10 w-64 bg-[#0F1522] border-r border-slate-800 flex flex-col h-full">
            <div className="h-16 px-4 flex items-center justify-between border-b border-slate-800">
              <span className="font-bold text-base text-white">QuantBridge MT5</span>
              <button
                type="button"
                onClick={() => setMobileDrawerOpen(false)}
                className="p-2 text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {renderSidebarLinks(true)}
            <div className="p-3 border-t border-slate-800">
              <button
                type="button"
                onClick={handleLogout}
                className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-xs font-medium text-slate-400 hover:text-rose-300"
              >
                <LogOut className="w-4 h-4" />
                <span>Sign Out</span>
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar */}
        <header className="h-16 px-4 sm:px-6 border-b border-slate-800/80 bg-[#0F1522]/90 backdrop-blur-sm flex items-center justify-between gap-4 sticky top-0 z-30">
          <div className="flex items-center gap-3 flex-1 max-w-md min-w-0">
            <button
              type="button"
              onClick={() => setMobileDrawerOpen(true)}
              className="md:hidden p-2 rounded-lg text-slate-300 hover:bg-slate-800 shrink-0"
              aria-label="Open menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="relative flex-1 min-w-0">
              <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search symbols (BTC, EURUSD, XAU)..."
                className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg pl-9 pr-3 py-2 text-xs sm:text-sm text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          <div className="flex items-center gap-3 sm:gap-4 shrink-0">
            {!isSubscribed && (
              <button
                type="button"
                onClick={() => setActiveTab('wallet')}
                className="hidden sm:flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500/15 border border-amber-500/40 text-amber-300 text-xs font-medium hover:bg-amber-500/25 cursor-pointer whitespace-nowrap"
              >
                <Lock className="w-3.5 h-3.5" />
                <span>Activate Plan</span>
              </button>
            )}

            {/* Notifications Bell */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setNotifOpen((v) => !v)}
                className="relative p-2 rounded-lg bg-[#0B0F17] border border-slate-800 text-slate-300 hover:text-white cursor-pointer"
                aria-label="Notifications"
              >
                <Bell className="w-4 h-4" />
                {unreadCount > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-emerald-500 text-[10px] font-bold text-slate-950 flex items-center justify-center font-mono">
                    {unreadCount}
                  </span>
                )}
              </button>

              {notifOpen && (
                <div className="absolute right-0 mt-2 w-80 sm:w-96 bg-[#111827] border border-slate-800 rounded-2xl shadow-2xl z-50 overflow-hidden">
                  <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
                    <span className="text-xs font-semibold text-white">Activity & Trade Alerts</span>
                    <button
                      type="button"
                      onClick={handleMarkAllRead}
                      className="text-[11px] text-emerald-400 hover:text-emerald-300 flex items-center gap-1 cursor-pointer"
                    >
                      <CheckCheck className="w-3.5 h-3.5" /> Mark read
                    </button>
                  </div>
                  <div className="max-h-80 overflow-y-auto divide-y divide-slate-800/70">
                    {notifications.length === 0 ? (
                      <div className="p-4 text-xs text-slate-400 text-center">No notifications yet.</div>
                    ) : (
                      notifications.map((n) => (
                        <div key={n.id} className={`p-3.5 space-y-1 ${n.is_read ? 'opacity-70' : 'bg-slate-800/25'}`}>
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-medium text-white">{n.title}</span>
                            <span className="text-[10px] font-mono text-slate-500">
                              {new Date(n.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-400">{n.message}</p>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* User Profile */}
            <div className="flex items-center gap-2.5 pl-2 border-l border-slate-800">
              <img
                src={user.avatar_url || (user.role === 'admin' ? AVATAR_ADMIN : AVATAR_TRADER)}
                alt={user.name}
                referrerPolicy="no-referrer"
                className="w-8 h-8 rounded-full object-cover border border-slate-700 bg-slate-800"
              />
              <div className="hidden sm:block leading-tight">
                <div className="text-xs font-semibold text-white truncate max-w-[130px]">{user.name}</div>
                <div className="text-[11px] text-slate-400 capitalize">
                  {user.role === 'admin' ? 'Platform Admin' : isSubscribed ? 'Active Trader' : 'Paywall Pending'}
                </div>
              </div>
            </div>
          </div>
        </header>

        {/* Main Viewport */}
        <main className="flex-1 p-4 sm:p-6 max-w-[1440px] w-full mx-auto space-y-6">
          {activeTab === 'overview' && (
            <>
              {/* Top Balance & Allocation Strip (matching reference top card row) */}
              <section className="bg-[#111827] border border-slate-800 rounded-2xl p-5 sm:p-6 space-y-5">
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-5 flex-1">
                    <div>
                      <div className="text-xs text-slate-400">Available Balance (Free Margin)</div>
                      <div className="text-xl sm:text-2xl font-bold font-mono tabular-nums text-white mt-1">
                        ${totalFreeMargin.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </div>
                      <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                        Used Margin: ${totalUsedMargin.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </div>
                    </div>
                    <div>
                      <div className="text-xs text-slate-400">Live MT5 Equity</div>
                      <div className="text-xl sm:text-2xl font-bold font-mono tabular-nums text-emerald-400 mt-1">
                        ${totalEquity.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </div>
                      <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                        Settled Balance: ${totalBalance.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </div>
                    </div>
                    <div>
                      <div className="text-xs text-slate-400">Floating P&L ({openTrades.length} Open)</div>
                      <div
                        className={`text-xl sm:text-2xl font-bold font-mono tabular-nums mt-1 ${
                          floatingPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {floatingPnl >= 0 ? '+' : ''}$
                        {floatingPnl.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </div>
                      <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                        Realized: {realizedPnl >= 0 ? '+' : ''}${realizedPnl.toFixed(2)} ({closedTrades.length} closed)
                      </div>
                    </div>
                    <div>
                      <div className="text-xs text-slate-400">Active AI Agents</div>
                      <div className="text-xl sm:text-2xl font-bold font-mono tabular-nums text-white mt-1">
                        {bots.filter((b) => b.is_enabled === 1).length} Running
                      </div>
                      <div className="text-[11px] text-emerald-400 mt-0.5">
                        Win Rate: {closedWinRate}% ({closedTrades.length} history)
                      </div>
                    </div>
                  </div>
                </div>

                {/* 4 Horizontal Colored Asset Bars */}
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 pt-2">
                  {topFourTicks.map((t, idx) => {
                    const symVol = openTrades
                      .filter((tr) => tr.symbol === t.symbol)
                      .reduce((s, tr) => s + tr.volume, 0);
                    return (
                      <button
                        key={t.symbol}
                        type="button"
                        onClick={() => setSelectedSymbol(t.symbol)}
                        className="text-left space-y-2 group cursor-pointer"
                      >
                        <div className="h-1 w-full bg-slate-800 rounded-full overflow-hidden">
                          <div
                            className={`h-full ${BAR_COLORS[idx % BAR_COLORS.length]} transition-all`}
                            style={{ width: `${Math.min(100, Math.max(25, 45 + t.change24hPct * 8))}%` }}
                          />
                        </div>
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-medium text-slate-300 group-hover:text-white">{t.symbol}</span>
                          <span className="font-mono tabular-nums text-slate-400">
                            {symVol > 0 ? `${symVol.toFixed(2)} lots` : t.assetClass}
                          </span>
                        </div>
                        <div className="text-sm font-semibold font-mono tabular-nums text-white">
                          ${t.price.toFixed(t.digits)}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>

              {/* Middle Execution Row: Manual/AI Trade Terminal + Compact Positions & History Window + 4 Symbol Cards */}
              <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
                {/* Left Column: Buy/Sell & 3-Pair Autonomous AI Ticket */}
                <div className="lg:col-span-4 bg-[#111827] border border-slate-800 rounded-2xl p-5 flex flex-col justify-between space-y-4">
                  <div className="space-y-4">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-base font-semibold text-white">Trade Terminal</h2>
                      <div className="flex items-center gap-1 p-1 bg-[#0B0F17] border border-slate-800 rounded-lg">
                        <button
                          type="button"
                          onClick={() => setTicketMode('manual')}
                          className={`px-2.5 py-1 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                            ticketMode === 'manual' ? 'bg-slate-800 text-white' : 'text-slate-400'
                          }`}
                        >
                          Buy / Sell
                        </button>
                        <button
                          type="button"
                          onClick={() => setTicketMode('auto_ai')}
                          className={`px-2.5 py-1 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                            ticketMode === 'auto_ai' ? 'bg-emerald-600 text-white' : 'text-slate-400'
                          }`}
                        >
                          Auto AI
                        </button>
                      </div>
                    </div>

                    <div className="space-y-3.5">
                      <div>
                        <label className="block text-xs text-slate-400 mb-1">MT5 Broker Account</label>
                        <select
                          value={selectedTicketAccount?.id || ''}
                          onChange={(e) => setTicketAccountId(e.target.value)}
                          className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2.5 text-sm text-white focus:outline-none focus:border-emerald-500"
                        >
                          {accounts.length === 0 ? (
                            <option value="">Connect an MT5 account first</option>
                          ) : (
                            accounts.map((a) => (
                              <option key={a.id} value={a.id}>
                                {a.broker_name} #{a.login} ({a.bridge_mode === 'metaapi' ? 'Live' : 'Paper'} · ${a.equity.toLocaleString()})
                              </option>
                            ))
                          )}
                        </select>
                      </div>

                      {ticketMode === 'manual' ? (
                        <>
                          <div>
                            <label className="block text-xs text-slate-400 mb-1">Broker Symbol</label>
                            <select
                              value={selectedSymbol}
                              onChange={(e) => setSelectedSymbol(e.target.value)}
                              className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2.5 text-sm font-medium text-white focus:outline-none focus:border-emerald-500"
                            >
                              {ticketTicks.map((t) => (
                                <option key={t.symbol} value={t.symbol}>
                                  {t.symbol} — {t.price.toFixed(t.digits)}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div className="grid grid-cols-3 gap-2.5">
                            <div>
                              <label className="block text-[11px] text-slate-400 mb-1">Lots</label>
                              <input
                                type="number"
                                step="0.01"
                                min="0.01"
                                value={ticketVolume}
                                onChange={(e) => setTicketVolume(e.target.value)}
                                className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-2.5 py-2 text-sm font-mono tabular-nums text-white"
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] text-slate-400 mb-1">SL Pips (Opt)</label>
                              <input
                                type="number"
                                min="0"
                                placeholder="None"
                                value={ticketSl}
                                onChange={(e) => setTicketSl(e.target.value)}
                                className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-2.5 py-2 text-sm font-mono tabular-nums text-white placeholder-slate-600"
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] text-slate-400 mb-1">TP Pips (Opt)</label>
                              <input
                                type="number"
                                min="0"
                                placeholder="None"
                                value={ticketTp}
                                onChange={(e) => setTicketTp(e.target.value)}
                                className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-2.5 py-2 text-sm font-mono tabular-nums text-white placeholder-slate-600"
                              />
                            </div>
                          </div>

                          {ticketMsg && (
                            <div
                              className={`p-2.5 rounded-lg text-xs border ${
                                ticketMsg.type === 'ok'
                                  ? 'bg-emerald-950/50 border-emerald-800 text-emerald-200'
                                  : 'bg-rose-950/50 border-rose-800 text-rose-200'
                              }`}
                            >
                              {ticketMsg.text}
                            </div>
                          )}

                          <div className="grid grid-cols-2 gap-2.5 pt-1">
                            <button
                              type="button"
                              disabled={ticketLoading}
                              onClick={() => handleManualExecute('BUY')}
                              className="py-3 px-3 rounded-xl bg-gradient-to-r from-emerald-500 to-emerald-600 hover:from-emerald-400 hover:to-emerald-500 text-white text-xs font-semibold flex flex-col items-center justify-center gap-0.5 cursor-pointer disabled:opacity-50"
                            >
                              <span className="flex items-center gap-1">
                                <ArrowUpRight className="w-3.5 h-3.5" /> BUY
                              </span>
                              <span className="font-mono text-[11px] opacity-90">
                                {activeTick ? activeTick.ask.toFixed(activeTick.digits) : 'Market'}
                              </span>
                            </button>
                            <button
                              type="button"
                              disabled={ticketLoading}
                              onClick={() => handleManualExecute('SELL')}
                              className="py-3 px-3 rounded-xl bg-gradient-to-r from-rose-500 to-rose-600 hover:from-rose-400 hover:to-rose-500 text-white text-xs font-semibold flex flex-col items-center justify-center gap-0.5 cursor-pointer disabled:opacity-50"
                            >
                              <span className="flex items-center gap-1">
                                <ArrowDownRight className="w-3.5 h-3.5" /> SELL
                              </span>
                              <span className="font-mono text-[11px] opacity-90">
                                {activeTick ? activeTick.bid.toFixed(activeTick.digits) : 'Market'}
                              </span>
                            </button>
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="grid grid-cols-3 gap-1 p-1 bg-[#0B0F17] border border-slate-800 rounded-lg">
                            <button
                              type="button"
                              onClick={() => setAutoAiScope('multi')}
                              className={`py-1.5 px-2 text-[11px] font-medium rounded-md transition-colors cursor-pointer ${
                                autoAiScope === 'multi' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-white'
                              }`}
                            >
                              3-Pair Agents
                            </button>
                            <button
                              type="button"
                              onClick={() => setAutoAiScope('all')}
                              className={`py-1.5 px-2 text-[11px] font-medium rounded-md transition-colors cursor-pointer ${
                                autoAiScope === 'all' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-white'
                              }`}
                            >
                              All Symbols
                            </button>
                            <button
                              type="button"
                              onClick={() => setAutoAiScope('single')}
                              className={`py-1.5 px-2 text-[11px] font-medium rounded-md transition-colors cursor-pointer ${
                                autoAiScope === 'single' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-white'
                              }`}
                            >
                              Single
                            </button>
                          </div>

                          {autoAiScope === 'multi' && (
                            <div className="space-y-2">
                              <div className="flex items-center justify-between text-xs">
                                <span className="text-slate-400 flex items-center gap-1.5">
                                  <Layers className="w-3.5 h-3.5 text-emerald-400" />
                                  Up to 3 Pairs ({selectedAiSymbols.length}/3)
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setSelectedAiSymbols(
                                      selectedAiSymbols.length === 3
                                        ? ['BTCUSDT']
                                        : ticketTicks.slice(0, 3).map((t) => t.symbol)
                                    )
                                  }
                                  className="text-[11px] text-emerald-400 hover:text-emerald-300 cursor-pointer"
                                >
                                  {selectedAiSymbols.length === 3 ? 'Reset' : 'Top 3 Pairs'}
                                </button>
                              </div>
                              <div className="grid grid-cols-3 gap-1.5 max-h-32 overflow-y-auto pr-0.5">
                                {ticketTicks.map((t) => {
                                  const checked = selectedAiSymbols.includes(t.symbol);
                                  const disabled = !checked && selectedAiSymbols.length >= 3;
                                  const activeAgent = bots.some(
                                    (b) =>
                                      b.mt5_account_id === selectedTicketAccount?.id &&
                                      b.symbol === t.symbol &&
                                      b.is_enabled === 1
                                  );
                                  return (
                                    <button
                                      key={t.symbol}
                                      type="button"
                                      disabled={disabled}
                                      onClick={() =>
                                        setSelectedAiSymbols((prev) =>
                                          prev.includes(t.symbol)
                                            ? prev.filter((s) => s !== t.symbol)
                                            : prev.length < 3
                                              ? [...prev, t.symbol]
                                              : prev
                                        )
                                      }
                                      className={`px-2 py-1.5 rounded-lg border text-[11px] font-mono text-left transition-colors cursor-pointer disabled:opacity-40 flex items-center justify-between ${
                                        checked
                                          ? 'bg-emerald-950/60 border-emerald-500 text-emerald-200'
                                          : 'bg-[#0B0F17] border-slate-800 text-slate-400 hover:border-slate-700'
                                      }`}
                                    >
                                      <span className="truncate">{t.symbol}</span>
                                      {activeAgent && (
                                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
                                      )}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          )}

                          {autoAiScope === 'single' && (
                            <div>
                              <label className="block text-xs text-slate-400 mb-1">Target Symbol</label>
                              <select
                                value={selectedSymbol}
                                onChange={(e) => setSelectedSymbol(e.target.value)}
                                className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2.5 text-sm font-medium text-white focus:outline-none focus:border-emerald-500"
                              >
                                {ticketTicks.map((t) => (
                                  <option key={t.symbol} value={t.symbol}>
                                    {t.symbol} — {t.price.toFixed(t.digits)}
                                  </option>
                                ))}
                              </select>
                            </div>
                          )}

                          <div className="p-3 rounded-xl bg-[#0B0F17] border border-slate-800 space-y-1.5 text-xs">
                            <div className="flex items-center justify-between">
                              <span className="flex items-center gap-1.5 font-medium text-white">
                                <Cpu className="w-3.5 h-3.5 text-emerald-400" />
                                Separate Symbol Execution
                              </span>
                              <span className="text-[11px] font-mono text-emerald-400">
                                {runningAccountAgents.length} active
                              </span>
                            </div>
                            {runningAccountAgents.length > 0 && (
                              <div className="pt-1.5 border-t border-slate-800/80 space-y-1.5 max-h-24 overflow-y-auto">
                                {runningAccountAgents.slice(0, 5).map((agent) => (
                                  <div key={agent.id} className="flex items-center justify-between gap-2 text-[11px]">
                                    <span className="font-mono text-emerald-300 truncate">
                                      {agent.symbol === '*' ? 'All Symbols' : agent.symbol}
                                    </span>
                                    <div className="flex items-center gap-2 shrink-0">
                                      <button
                                        type="button"
                                        disabled={executingBotId === agent.id}
                                        onClick={() => handleExecuteBotSeparately(agent.id)}
                                        className="text-sky-400 hover:text-sky-300 font-medium cursor-pointer disabled:opacity-50"
                                      >
                                        {executingBotId === agent.id ? '...' : 'Exec'}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleStopBotFromTicket(agent.id)}
                                        className="text-rose-400 hover:text-rose-300 font-medium cursor-pointer"
                                      >
                                        Stop
                                      </button>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>

                          {ticketMsg && (
                            <div
                              className={`p-2.5 rounded-lg text-xs border ${
                                ticketMsg.type === 'ok'
                                  ? 'bg-emerald-950/50 border-emerald-800 text-emerald-200'
                                  : 'bg-rose-950/50 border-rose-800 text-rose-200'
                              }`}
                            >
                              {ticketMsg.text}
                            </div>
                          )}

                          <button
                            type="button"
                            disabled={ticketLoading}
                            onClick={handleToggleAutoAiTicket}
                            className={`w-full py-3 rounded-xl text-white text-sm font-semibold transition-all cursor-pointer disabled:opacity-50 flex items-center justify-center gap-2 ${
                              activeAutoAiTicketBot?.is_enabled === 1
                                ? 'bg-gradient-to-r from-rose-600 to-rose-700 hover:from-rose-500 hover:to-rose-600'
                                : 'bg-gradient-to-r from-emerald-500 to-emerald-600 hover:from-emerald-400 hover:to-emerald-500'
                            }`}
                          >
                            {activeAutoAiTicketBot?.is_enabled === 1 ? (
                              <Square className="w-4 h-4" />
                            ) : (
                              <Play className="w-4 h-4" />
                            )}
                            <span>
                              {!isSubscribed
                                ? 'Unlock Subscription to Trade'
                                : accounts.length === 0
                                  ? 'Connect MT5 Account First'
                                  : ticketLoading
                                    ? 'Executing Separately...'
                                    : autoAiScope === 'multi'
                                      ? `Run ${selectedAiSymbols.length} Pair Agents Separately`
                                      : activeAutoAiTicketBot?.is_enabled === 1
                                        ? `Stop Auto AI (${autoAiScope === 'all' ? 'All Symbols' : selectedSymbol})`
                                        : `Run Auto AI (${autoAiScope === 'all' ? 'All Symbols' : selectedSymbol})`}
                            </span>
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>

                {/* Middle Column (Right Beside Manual Trades): Compact Open Positions & History Window + Close / Bulk Close */}
                <div className="lg:col-span-4 bg-[#111827] border border-slate-800 rounded-2xl flex flex-col overflow-hidden">
                  <div className="px-4 py-3.5 border-b border-slate-800 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1 p-1 bg-[#0B0F17] border border-slate-800 rounded-lg">
                      <button
                        type="button"
                        onClick={() => setQuickLedgerTab('open')}
                        className={`px-2.5 py-1 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                          quickLedgerTab === 'open' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        Open ({openTrades.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setQuickLedgerTab('history')}
                        className={`px-2.5 py-1 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                          quickLedgerTab === 'history' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        History ({closedTrades.length})
                      </button>
                    </div>

                    {openTrades.length > 0 && (
                      <button
                        type="button"
                        disabled={bulkClosing}
                        onClick={handleCloseAllTrades}
                        className="px-2.5 py-1.5 rounded-lg bg-rose-950/60 hover:bg-rose-600 border border-rose-800 text-rose-200 hover:text-white text-[11px] font-semibold transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
                      >
                        {bulkClosing ? 'Closing...' : `Bulk Close (${openTrades.length})`}
                      </button>
                    )}
                  </div>

                  <div className="flex-1 max-h-[340px] overflow-y-auto divide-y divide-slate-800/70">
                    {quickLedgerTab === 'open' ? (
                      openTrades.length === 0 ? (
                        <div className="p-6 text-center text-xs text-slate-400 space-y-1">
                          <div className="text-slate-300 font-medium">No Open Positions</div>
                          <p>Place a Buy/Sell manual order or launch 3-Pair AI agents to view live positions here.</p>
                        </div>
                      ) : (
                        openTrades.map((t) => (
                          <div key={t.id} className="px-4 py-3 flex items-center justify-between gap-2 hover:bg-slate-800/25">
                            <div className="min-w-0 space-y-0.5">
                              <div className="flex items-center gap-2 text-xs">
                                <span className="font-semibold text-white">{t.symbol}</span>
                                <span
                                  className={`font-bold text-[11px] ${
                                    t.side === 'BUY' ? 'text-emerald-400' : 'text-rose-400'
                                  }`}
                                >
                                  {t.side}
                                </span>
                                <span className="font-mono text-[11px] text-slate-400">{t.volume} lots</span>
                              </div>
                              <div className="text-[11px] font-mono text-slate-400 truncate">
                                #{t.ticket_id} · {t.open_price} → {t.current_price}
                              </div>
                            </div>
                            <div className="flex items-center gap-2.5 shrink-0">
                              <span
                                className={`text-xs font-mono font-bold tabular-nums ${
                                  t.profit >= 0 ? 'text-emerald-400' : 'text-rose-400'
                                }`}
                              >
                                {t.profit >= 0 ? '+' : ''}${t.profit.toFixed(2)}
                              </span>
                              <button
                                type="button"
                                disabled={closingTradeId === t.id}
                                onClick={() => handleCloseTrade(t.id)}
                                className="px-2 py-1 rounded bg-rose-950/70 hover:bg-rose-600 border border-rose-800 text-rose-200 hover:text-white text-[11px] font-medium cursor-pointer disabled:opacity-50"
                              >
                                {closingTradeId === t.id ? '...' : 'Close'}
                              </button>
                            </div>
                          </div>
                        ))
                      )
                    ) : closedTrades.length === 0 ? (
                      <div className="p-6 text-center text-xs text-slate-400 space-y-1">
                        <div className="text-slate-300 font-medium">No Closed History</div>
                        <p>Closed trades and SL/TP exits will appear here with realized P&L.</p>
                      </div>
                    ) : (
                      closedTrades.slice(0, 30).map((t) => (
                        <div key={t.id} className="px-4 py-3 flex items-center justify-between gap-2 hover:bg-slate-800/25">
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex items-center gap-2 text-xs">
                              <span className="font-semibold text-white">{t.symbol}</span>
                              <span
                                className={`font-bold text-[11px] ${
                                  t.side === 'BUY' ? 'text-emerald-400' : 'text-rose-400'
                                }`}
                              >
                                {t.side}
                              </span>
                              <span className="font-mono text-[11px] text-slate-400">{t.volume} lots</span>
                            </div>
                            <div className="text-[11px] font-mono text-slate-400 truncate">
                              {t.open_price} → {t.close_price ?? t.current_price} ·{' '}
                              {t.closed_at ? new Date(t.closed_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}
                            </div>
                          </div>
                          <span
                            className={`text-xs font-mono font-bold tabular-nums shrink-0 ${
                              t.profit >= 0 ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {t.profit >= 0 ? '+' : ''}${t.profit.toFixed(2)}
                          </span>
                        </div>
                      ))
                    )}
                  </div>

                  <div className="px-4 py-2.5 bg-[#0B0F17] border-t border-slate-800 flex items-center justify-between text-[11px] font-mono">
                    <span className="text-slate-400">
                      Floating:{' '}
                      <strong className={floatingPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                        {floatingPnl >= 0 ? '+' : ''}${floatingPnl.toFixed(2)}
                      </strong>
                    </span>
                    <span className="text-slate-400">
                      Realized:{' '}
                      <strong className={realizedPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                        {realizedPnl >= 0 ? '+' : ''}${realizedPnl.toFixed(2)}
                      </strong>
                    </span>
                  </div>
                </div>

                {/* Right Column: 4 Live Market Sparkline Cards (2x2 Grid) */}
                <div className="lg:col-span-4 grid grid-cols-1 sm:grid-cols-2 gap-4 content-start">
                  {topFourTicks.map((t) => {
                    const pos = t.change24hPct >= 0;
                    const isSelected = selectedSymbol === t.symbol;
                    const openVol = openTrades
                      .filter((tr) => tr.symbol === t.symbol)
                      .reduce((s, tr) => s + tr.volume, 0);
                    const openPnl = openTrades
                      .filter((tr) => tr.symbol === t.symbol)
                      .reduce((s, tr) => s + tr.profit, 0);

                    return (
                      <button
                        key={t.symbol}
                        type="button"
                        onClick={() => setSelectedSymbol(t.symbol)}
                        className={`text-left bg-[#111827] rounded-2xl p-4 border transition-all cursor-pointer ${
                          isSelected ? 'border-emerald-500/70' : 'border-slate-800 hover:border-slate-700'
                        }`}
                      >
                        <div className="flex items-center justify-between text-xs text-slate-400">
                          <span className="font-semibold text-white">{t.symbol}</span>
                          <span>{t.assetClass}</span>
                        </div>
                        <div className="text-base font-bold font-mono tabular-nums text-white mt-1.5">
                          ${t.price.toFixed(t.digits)}
                        </div>
                        <div className={`text-xs font-mono tabular-nums ${pos ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {pos ? '+' : ''}
                          {t.change24hPct}%
                        </div>
                        <div className="my-2">
                          <SparklineChart data={t.sparkline} positive={pos} height={34} />
                        </div>
                        <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between text-[11px]">
                          <span className="text-slate-400">Open: {openVol.toFixed(2)}</span>
                          <span
                            className={`font-mono tabular-nums ${
                              openPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {openPnl >= 0 ? '+' : ''}${openPnl.toFixed(2)}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>

              {/* Full-Width Real-Time Candlestick Chart */}
              <section className="bg-[#111827] border border-slate-800 rounded-2xl p-5">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                  <div>
                    <h3 className="text-base font-semibold text-white">
                      {activeTick ? `${activeTick.symbol} — ${activeTick.name}` : selectedSymbol}
                    </h3>
                    <p className="text-xs text-slate-400">
                      {activeTick?.source || 'Real-Time Feed'} · Spread {activeTick?.spreadPips ?? 1.2} pips
                    </p>
                  </div>
                  {activeTick && (
                    <div className="text-right font-mono tabular-nums">
                      <div className="text-sm font-bold text-white">${activeTick.price.toFixed(activeTick.digits)}</div>
                      <div className="text-[11px] text-slate-400">
                        Bid {activeTick.bid.toFixed(activeTick.digits)} / Ask {activeTick.ask.toFixed(activeTick.digits)}
                      </div>
                    </div>
                  )}
                </div>
                <CandlestickChart
                  candles={candles}
                  symbol={selectedSymbol}
                  digits={activeTick?.digits ?? 2}
                  bid={activeTick?.bid}
                  ask={activeTick?.ask}
                />
              </section>

              {/* Bottom Strip: Connected MT5 Accounts & Cards + "+ Connect MT5 Broker" Bar */}
              <section className="bg-[#111827] border border-slate-800 rounded-2xl p-5 sm:p-6 space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="text-base font-semibold text-white">Connected MT5 Accounts & Wallet Access</h2>
                    <p className="text-xs text-slate-400">
                      Manage live broker bridges and grant or revoke Administrator wallet management permissions
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('mt5')}
                    className="text-xs font-medium text-emerald-400 hover:text-emerald-300 cursor-pointer"
                  >
                    View all symbols →
                  </button>
                </div>

                {accounts.length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                    {accounts.map((acc, idx) => {
                      const delegated = acc.admin_managed_granted === 1;
                      return (
                        <div
                          key={acc.id}
                          className={`${CARD_GRADIENTS[idx % CARD_GRADIENTS.length]} border border-slate-700/70 rounded-2xl p-4 space-y-3`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-sm font-semibold text-white truncate">{acc.broker_name}</span>
                            <span className="text-[11px] font-mono text-emerald-400 capitalize shrink-0">
                              {acc.bridge_mode === 'metaapi' ? 'MetaApi Live' : 'Paper'} · {acc.connection_status}
                            </span>
                          </div>
                          <div className="text-xs font-mono text-slate-400">
                            {acc.server} · #{acc.login}
                          </div>
                          <div className="grid grid-cols-2 gap-2 text-xs">
                            <div>
                              <div className="text-[11px] text-slate-400">Available</div>
                              <div className="text-base font-bold font-mono tabular-nums text-white">
                                ${acc.free_margin.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                              </div>
                            </div>
                            <div>
                              <div className="text-[11px] text-slate-400">Live Equity</div>
                              <div className="text-base font-bold font-mono tabular-nums text-emerald-400">
                                ${acc.equity.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                              </div>
                            </div>
                            <div>
                              <div className="text-[11px] text-slate-400">Balance</div>
                              <div className="text-xs font-mono tabular-nums text-slate-200">
                                ${acc.balance.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                              </div>
                            </div>
                            <div>
                              <div className="text-[11px] text-slate-400">Used Margin</div>
                              <div className="text-xs font-mono tabular-nums text-amber-300">
                                ${acc.margin.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                              </div>
                            </div>
                          </div>
                          <div className="pt-2 border-t border-slate-700/60 flex items-center justify-between text-[11px]">
                            <span className="text-slate-400">1:{acc.leverage} · {acc.currency}</span>
                            <button
                              type="button"
                              onClick={() => handleToggleAdminDelegation(acc.id)}
                              className={`flex items-center gap-1 font-medium cursor-pointer ${
                                delegated ? 'text-emerald-400' : 'text-slate-400 hover:text-white'
                              }`}
                            >
                              <ShieldCheck className="w-3.5 h-3.5" />
                              <span>{delegated ? 'Admin Granted' : 'Grant Admin'}</span>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => setConnectMt5Open(true)}
                  className="w-full py-3 rounded-xl border border-dashed border-emerald-700/60 hover:border-emerald-500 bg-emerald-950/15 hover:bg-emerald-950/30 text-emerald-400 text-xs font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>Connect MT5 Broker Account</span>
                </button>
              </section>

              {/* Real-Time Open Positions & Closed Trade History Ledger */}
              <section className="bg-[#111827] border border-slate-800 rounded-2xl overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setTradesLedgerTab('open')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                        tradesLedgerTab === 'open'
                          ? 'bg-emerald-600 text-white'
                          : 'bg-[#0B0F17] text-slate-400 hover:text-white border border-slate-800'
                      }`}
                    >
                      Open Positions ({openTrades.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setTradesLedgerTab('history')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer flex items-center gap-1.5 ${
                        tradesLedgerTab === 'history'
                          ? 'bg-emerald-600 text-white'
                          : 'bg-[#0B0F17] text-slate-400 hover:text-white border border-slate-800'
                      }`}
                    >
                      <History className="w-3.5 h-3.5" />
                      <span>Trade History ({closedTrades.length})</span>
                    </button>
                  </div>

                  <div className="flex items-center gap-4 text-xs">
                    <span className="text-slate-400 font-mono">
                      Realized:{' '}
                      <strong className={realizedPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                        {realizedPnl >= 0 ? '+' : ''}${realizedPnl.toFixed(2)}
                      </strong>
                    </span>
                    {tradesLedgerTab === 'open' && openTrades.length > 0 && (
                      <button
                        type="button"
                        onClick={handleCloseAllTrades}
                        className="px-3 py-1 rounded-lg bg-rose-950/60 hover:bg-rose-600 border border-rose-800 text-rose-200 hover:text-white text-xs font-medium cursor-pointer"
                      >
                        Close All ({openTrades.length})
                      </button>
                    )}
                  </div>
                </div>

                {tradesLedgerTab === 'open' ? (
                  openTrades.length === 0 ? (
                    <div className="p-8 text-center text-xs text-slate-400">
                      No open positions right now. Execute a Buy/Sell order or launch Autonomous AI agents above.
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-[#0B0F17] text-slate-400 border-b border-slate-800">
                          <tr>
                            <th className="py-2.5 px-4 font-medium">Ticket</th>
                            <th className="py-2.5 px-4 font-medium">Symbol</th>
                            <th className="py-2.5 px-4 font-medium">Side</th>
                            <th className="py-2.5 px-4 font-medium">Agent / Strategy</th>
                            <th className="py-2.5 px-4 font-medium text-right">Lots</th>
                            <th className="py-2.5 px-4 font-medium text-right">Entry</th>
                            <th className="py-2.5 px-4 font-medium text-right">Mark</th>
                            <th className="py-2.5 px-4 font-medium text-right">SL / TP</th>
                            <th className="py-2.5 px-4 font-medium text-right">Live P&L</th>
                            <th className="py-2.5 px-4 font-medium text-right">Action</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/70">
                          {openTrades.map((t) => (
                            <tr key={t.id} className="hover:bg-slate-800/30">
                              <td className="py-2.5 px-4 font-mono text-slate-400">#{t.ticket_id}</td>
                              <td className="py-2.5 px-4 font-semibold text-white">{t.symbol}</td>
                              <td className={`py-2.5 px-4 font-semibold ${t.side === 'BUY' ? 'text-emerald-400' : 'text-rose-400'}`}>
                                {t.side}
                              </td>
                              <td className="py-2.5 px-4 text-slate-300 font-mono text-[11px]">
                                {t.strategy_id || 'manual'}
                              </td>
                              <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-200">{t.volume}</td>
                              <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-300">{t.open_price}</td>
                              <td className="py-2.5 px-4 text-right font-mono tabular-nums text-white">{t.current_price}</td>
                              <td className="py-2.5 px-4 text-right font-mono tabular-nums text-[11px] text-slate-400">
                                {t.sl ?? '—'} / {t.tp ?? '—'}
                              </td>
                              <td
                                className={`py-2.5 px-4 text-right font-mono tabular-nums font-semibold ${
                                  t.profit >= 0 ? 'text-emerald-400' : 'text-rose-400'
                                }`}
                              >
                                {t.profit >= 0 ? '+' : ''}${t.profit.toFixed(2)}
                              </td>
                              <td className="py-2.5 px-4 text-right">
                                <button
                                  type="button"
                                  onClick={() => handleCloseTrade(t.id)}
                                  className="px-2.5 py-1 rounded bg-rose-950/60 hover:bg-rose-600 border border-rose-800 text-rose-200 hover:text-white text-[11px] cursor-pointer"
                                >
                                  Close
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )
                ) : closedTrades.length === 0 ? (
                  <div className="p-8 text-center text-xs text-slate-400">
                    No closed trade history yet. Closed positions and hit SL/TP executions will appear here with realized P&L.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-[#0B0F17] text-slate-400 border-b border-slate-800">
                        <tr>
                          <th className="py-2.5 px-4 font-medium">Ticket</th>
                          <th className="py-2.5 px-4 font-medium">Symbol</th>
                          <th className="py-2.5 px-4 font-medium">Side</th>
                          <th className="py-2.5 px-4 font-medium">Agent / Strategy</th>
                          <th className="py-2.5 px-4 font-medium text-right">Lots</th>
                          <th className="py-2.5 px-4 font-medium text-right">Entry → Exit</th>
                          <th className="py-2.5 px-4 font-medium text-right">Realized P&L</th>
                          <th className="py-2.5 px-4 font-medium">Closed At</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70">
                        {closedTrades.map((t) => (
                          <tr key={t.id} className="hover:bg-slate-800/30">
                            <td className="py-2.5 px-4 font-mono text-slate-400">#{t.ticket_id}</td>
                            <td className="py-2.5 px-4 font-semibold text-white">{t.symbol}</td>
                            <td className={`py-2.5 px-4 font-semibold ${t.side === 'BUY' ? 'text-emerald-400' : 'text-rose-400'}`}>
                              {t.side}
                            </td>
                            <td className="py-2.5 px-4 text-slate-300 font-mono text-[11px]">
                              <div>{t.strategy_id || 'manual'}</div>
                              {t.signal_reason && (
                                <div className="text-[10px] text-slate-500 truncate max-w-[190px]">{t.signal_reason}</div>
                              )}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-200">{t.volume}</td>
                            <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-300">
                              {t.open_price} → {t.close_price ?? t.current_price}
                            </td>
                            <td
                              className={`py-2.5 px-4 text-right font-mono tabular-nums font-semibold ${
                                t.profit >= 0 ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              {t.profit >= 0 ? '+' : ''}${t.profit.toFixed(2)}
                            </td>
                            <td className="py-2.5 px-4 text-slate-400 font-mono text-[11px]">
                              {t.closed_at ? new Date(t.closed_at).toLocaleString() : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          )}

          {(activeTab === 'mt5' || activeTab === 'bots') && (
            <BotsAndMt5View
              mode={activeTab}
              user={user}
              accounts={accounts}
              ticks={filteredTicks}
              strategies={strategies}
              bots={bots}
              trades={trades}
              onOpenConnectMt5={() => setConnectMt5Open(true)}
              onRefreshAll={() => void fetchAllWorkspaceData()}
              onSelectSymbolForTerminal={(sym) => {
                setSelectedSymbol(sym);
                setActiveTab('overview');
              }}
              onGoToPaywall={() => setActiveTab('wallet')}
            />
          )}

          {activeTab === 'backtest' && (
            <BacktestLabView
              user={user}
              ticks={ticks}
              strategies={strategies}
              onGoToPaywall={() => setActiveTab('wallet')}
            />
          )}

          {activeTab === 'wallet' && (
            <PaywallWalletView
              user={user}
              accounts={accounts}
              onRefreshUser={() => {
                void apiFetch<{ user: UserProfile }>('/api/auth/me').then((r) => setUser(r.user));
              }}
              onRefreshAccounts={() => void fetchAllWorkspaceData()}
            />
          )}

          {activeTab === 'admin' && user.role === 'admin' && <AdminConsoleView />}
        </main>
      </div>

      <ConnectMt5Modal
        open={connectMt5Open}
        onClose={() => setConnectMt5Open(false)}
        onConnected={() => {
          void fetchAllWorkspaceData();
        }}
      />
    </div>
  );
}
