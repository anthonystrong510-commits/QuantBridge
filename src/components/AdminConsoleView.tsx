import React, { useEffect, useState } from 'react';
import {
  Users,
  Wallet,
  CreditCard,
  ShieldCheck,
  CheckCircle2,
  XCircle,
  Plus,
  Trash2,
  Activity,
  Ban,
  Check,
} from 'lucide-react';
import { apiFetch } from '../api';
import type {
  AdminUserRow,
  AuditLogRow,
  CryptoPayment,
  CryptoWallet,
  Mt5Account,
  SubscriptionTier,
  Trade,
} from '../types';

export function AdminConsoleView() {
  const [tab, setTab] = useState<'users' | 'tiers' | 'wallets' | 'payments' | 'delegated'>('users');

  const [metrics, setMetrics] = useState({
    totalUsers: 0,
    activeSubscribers: 0,
    pendingPayments: 0,
    totalRevenueUsd: 0,
    totalMt5Equity: 0,
    delegatedAccounts: 0,
    activeBots: 0,
    openTrades: 0,
  });
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [tiers, setTiers] = useState<SubscriptionTier[]>([]);
  const [wallets, setWallets] = useState<CryptoWallet[]>([]);
  const [payments, setPayments] = useState<CryptoPayment[]>([]);
  const [delegatedAccounts, setDelegatedAccounts] = useState<Mt5Account[]>([]);
  const [delegatedTrades, setDelegatedTrades] = useState<Trade[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogRow[]>([]);

  // Forms
  const [newUserName, setNewUserName] = useState('');
  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserPassword, setNewUserPassword] = useState('');
  const [newUserRole, setNewUserRole] = useState<'trader' | 'admin'>('trader');
  const [newUserSubStatus, setNewUserSubStatus] = useState<'pending_payment' | 'active'>('pending_payment');

  const [newWalletAsset, setNewWalletAsset] = useState<'USDT' | 'BTC'>('USDT');
  const [newWalletNetwork, setNewWalletNetwork] = useState('TRC20 (Tron)');
  const [newWalletAddress, setNewWalletAddress] = useState('');
  const [newWalletLabel, setNewWalletLabel] = useState('');

  const [newTierName, setNewTierName] = useState('');
  const [newTierTimeframe, setNewTierTimeframe] = useState<'monthly' | 'quarterly' | 'yearly'>('monthly');
  const [newTierPrice, setNewTierPrice] = useState('149');
  const [newTierBots, setNewTierBots] = useState('10');

  const [delegateTradeAccId, setDelegateTradeAccId] = useState('');
  const [delegateSymbol, setDelegateSymbol] = useState('BTCUSDT');
  const [delegateVol, setDelegateVol] = useState('0.1');

  const [msg, setMsg] = useState<string | null>(null);

  const loadAll = async () => {
    try {
      const [ov, us, tr, wl, py, dl] = await Promise.all([
        apiFetch<{ metrics: typeof metrics; auditLogs: AuditLogRow[] }>('/api/admin/overview'),
        apiFetch<{ users: AdminUserRow[] }>('/api/admin/users'),
        apiFetch<{ tiers: SubscriptionTier[] }>('/api/admin/tiers'),
        apiFetch<{ wallets: CryptoWallet[] }>('/api/admin/wallets'),
        apiFetch<{ payments: CryptoPayment[] }>('/api/admin/payments'),
        apiFetch<{ accounts: Mt5Account[]; openTrades: Trade[] }>('/api/admin/delegated-accounts'),
      ]);
      setMetrics(ov.metrics);
      setAuditLogs(ov.auditLogs);
      setUsers(us.users);
      setTiers(tr.tiers);
      setWallets(wl.wallets);
      setPayments(py.payments);
      setDelegatedAccounts(dl.accounts);
      setDelegatedTrades(dl.openTrades);
      if (dl.accounts.length > 0 && !delegateTradeAccId) {
        setDelegateTradeAccId(dl.accounts[0].id);
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const flash = (text: string) => {
    setMsg(text);
    setTimeout(() => setMsg(null), 3500);
  };

  const handleAddUser = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/api/admin/users', {
        method: 'POST',
        body: JSON.stringify({
          name: newUserName,
          email: newUserEmail,
          password: newUserPassword,
          role: newUserRole,
          subscriptionStatus: newUserSubStatus,
          tierId: tiers[0]?.id,
        }),
      });
      setNewUserName('');
      setNewUserEmail('');
      setNewUserPassword('');
      flash('Software user added cleanly.');
      await loadAll();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Failed to add user.');
    }
  };

  const handleUpdateUser = async (id: string, patch: Record<string, unknown>) => {
    await apiFetch(`/api/admin/users/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    await loadAll();
  };

  const handleAddWallet = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiFetch('/api/admin/wallets', {
      method: 'POST',
      body: JSON.stringify({
        asset: newWalletAsset,
        network: newWalletNetwork,
        address: newWalletAddress,
        label: newWalletLabel,
      }),
    });
    setNewWalletAddress('');
    setNewWalletLabel('');
    flash('Crypto paywall address saved.');
    await loadAll();
  };

  const handleToggleWallet = async (w: CryptoWallet) => {
    await apiFetch(`/api/admin/wallets/${w.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ is_active: w.is_active ? 0 : 1 }),
    });
    await loadAll();
  };

  const handleDeleteWallet = async (id: string) => {
    await apiFetch(`/api/admin/wallets/${id}`, { method: 'DELETE' });
    await loadAll();
  };

  const handleCreateTier = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiFetch('/api/admin/tiers', {
      method: 'POST',
      body: JSON.stringify({
        name: newTierName,
        timeframe: newTierTimeframe,
        price_usd: Number(newTierPrice),
        max_bots: Number(newTierBots),
      }),
    });
    setNewTierName('');
    flash('Subscription tier created.');
    await loadAll();
  };

  const handleUpdateTierPrice = async (tier: SubscriptionTier, nextPrice: number) => {
    await apiFetch(`/api/admin/tiers/${tier.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ price_usd: nextPrice }),
    });
    flash(`Updated ${tier.name} fee to $${nextPrice}.`);
    await loadAll();
  };

  const handleReviewPayment = async (id: string, decision: 'confirmed' | 'rejected') => {
    await apiFetch(`/api/admin/payments/${id}/review`, {
      method: 'POST',
      body: JSON.stringify({ decision }),
    });
    flash(`Payment ${decision}.`);
    await loadAll();
  };

  const handleDelegatedTrade = async (side: 'BUY' | 'SELL') => {
    if (!delegateTradeAccId) return;
    await apiFetch('/api/trades/execute', {
      method: 'POST',
      body: JSON.stringify({
        mt5AccountId: delegateTradeAccId,
        symbol: delegateSymbol,
        side,
        volume: Number(delegateVol) || 0.1,
        strategyId: 'admin_managed',
      }),
    });
    flash(`Executed ${side} ${delegateVol} ${delegateSymbol} on delegated MT5 account.`);
    await loadAll();
  };

  const handleCloseDelegatedTrade = async (tradeId: string) => {
    await apiFetch(`/api/trades/${tradeId}/close`, { method: 'POST' });
    await loadAll();
  };

  return (
    <div className="space-y-6">
      {/* Platform Overview KPIs */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
        {[
          { label: 'Total Users', val: metrics.totalUsers },
          { label: 'Active Paid', val: metrics.activeSubscribers, accent: 'text-emerald-400' },
          { label: 'Pending Pay', val: metrics.pendingPayments, accent: 'text-amber-400' },
          { label: 'Revenue USD', val: `$${metrics.totalRevenueUsd.toLocaleString()}`, accent: 'text-emerald-400' },
          { label: 'MT5 AUM', val: `$${Math.round(metrics.totalMt5Equity).toLocaleString()}` },
          { label: 'Delegated', val: metrics.delegatedAccounts, accent: 'text-sky-400' },
          { label: 'Active Bots', val: metrics.activeBots },
          { label: 'Open Trades', val: metrics.openTrades },
        ].map((k, idx) => (
          <div key={idx} className="bg-[#111827] border border-slate-800 rounded-xl p-3.5">
            <div className="text-[11px] text-slate-400 truncate">{k.label}</div>
            <div className={`text-base font-bold font-mono tabular-nums mt-1 ${k.accent || 'text-white'}`}>{k.val}</div>
          </div>
        ))}
      </div>

      {/* Navigation Tabs */}
      <div className="flex flex-wrap items-center gap-1.5 p-1 bg-[#111827] border border-slate-800 rounded-xl w-fit max-w-full overflow-x-auto">
        {[
          { id: 'users', label: 'Users & RBAC', icon: Users },
          { id: 'tiers', label: 'Fees & Tiers', icon: CreditCard },
          { id: 'wallets', label: 'USDT / BTC Wallets', icon: Wallet },
          { id: 'payments', label: `Approvals (${metrics.pendingPayments})`, icon: CheckCircle2 },
          { id: 'delegated', label: `Delegated Accounts (${metrics.delegatedAccounts})`, icon: ShieldCheck },
        ].map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id as typeof tab)}
              className={`px-3.5 py-2 rounded-lg text-xs font-medium flex items-center gap-2 whitespace-nowrap transition-colors cursor-pointer ${
                active ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      {msg && (
        <div className="p-3 rounded-xl bg-emerald-950/50 border border-emerald-700/60 text-xs text-emerald-200">
          {msg}
        </div>
      )}

      {/* TAB 1: USERS & RBAC */}
      {tab === 'users' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <form
            onSubmit={handleAddUser}
            className="lg:col-span-4 bg-[#111827] border border-slate-800 rounded-2xl p-5 space-y-4 self-start"
          >
            <div>
              <h3 className="text-base font-semibold text-white">Add Software User</h3>
              <p className="text-xs text-slate-400">
                Provision accounts directly; set status to Pending Payment so buyers settle fees before trading.
              </p>
            </div>
            <input
              type="text"
              required
              placeholder="Full Name"
              value={newUserName}
              onChange={(e) => setNewUserName(e.target.value)}
              className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2 text-sm text-white"
            />
            <input
              type="email"
              required
              placeholder="Email Address"
              value={newUserEmail}
              onChange={(e) => setNewUserEmail(e.target.value)}
              className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2 text-sm text-white"
            />
            <input
              type="password"
              required
              minLength={6}
              placeholder="Initial Password (min 6 chars)"
              value={newUserPassword}
              onChange={(e) => setNewUserPassword(e.target.value)}
              className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2 text-sm text-white"
            />
            <div className="grid grid-cols-2 gap-3">
              <select
                value={newUserRole}
                onChange={(e) => setNewUserRole(e.target.value as 'trader' | 'admin')}
                className="bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2 text-xs text-white"
              >
                <option value="trader">Role: Trader</option>
                <option value="admin">Role: Admin</option>
              </select>
              <select
                value={newUserSubStatus}
                onChange={(e) => setNewUserSubStatus(e.target.value as 'pending_payment' | 'active')}
                className="bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2 text-xs text-white"
              >
                <option value="pending_payment">Pay Before Using</option>
                <option value="active">Pre-Activated</option>
              </select>
            </div>
            <button
              type="submit"
              className="w-full py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-medium flex items-center justify-center gap-2 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Add Software User</span>
            </button>
          </form>

          <div className="lg:col-span-8 bg-[#111827] border border-slate-800 rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
              <h3 className="text-base font-semibold text-white">Registered Users Directory</h3>
              <span className="text-xs font-mono text-slate-400">{users.length} accounts</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#0B0F17] text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="py-3 px-4 font-medium">User</th>
                    <th className="py-3 px-4 font-medium">Role</th>
                    <th className="py-3 px-4 font-medium">Subscription</th>
                    <th className="py-3 px-4 font-medium text-right">MT5 Equity</th>
                    <th className="py-3 px-4 font-medium text-right">Controls</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {users.map((u) => (
                    <tr key={u.id} className="hover:bg-slate-800/30">
                      <td className="py-3 px-4">
                        <div className="font-medium text-white">{u.name}</div>
                        <div className="text-[11px] text-slate-400">{u.email}</div>
                      </td>
                      <td className="py-3 px-4 capitalize text-slate-300">{u.role}</td>
                      <td className="py-3 px-4">
                        <span
                          className={`font-medium capitalize ${
                            u.subscription_status === 'active' ? 'text-emerald-400' : 'text-amber-400'
                          }`}
                        >
                          {u.subscription_status.replace('_', ' ')}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-200">
                        ${(u.total_equity || 0).toLocaleString()} ({u.mt5_count})
                      </td>
                      <td className="py-3 px-4 text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              handleUpdateUser(u.id, {
                                subscription_status: u.subscription_status === 'active' ? 'pending_payment' : 'active',
                                extendDays: 30,
                              })
                            }
                            className="px-2.5 py-1 rounded bg-slate-800 hover:bg-emerald-600 text-white text-[11px] cursor-pointer"
                          >
                            {u.subscription_status === 'active' ? 'Lock Sub' : 'Activate 30d'}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleUpdateUser(u.id, { is_suspended: u.is_suspended ? 0 : 1 })}
                            className={`p-1.5 rounded border cursor-pointer ${
                              u.is_suspended
                                ? 'bg-rose-600 border-rose-500 text-white'
                                : 'bg-[#0B0F17] border-slate-800 text-slate-400 hover:text-rose-400'
                            }`}
                            title={u.is_suspended ? 'Unsuspend' : 'Suspend user'}
                          >
                            <Ban className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: FEES & SUBSCRIPTION TIERS */}
      {tab === 'tiers' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <form
            onSubmit={handleCreateTier}
            className="lg:col-span-4 bg-[#111827] border border-slate-800 rounded-2xl p-5 space-y-4 self-start"
          >
            <h3 className="text-base font-semibold text-white">Create Subscription Tier</h3>
            <input
              type="text"
              required
              placeholder="Tier Name (e.g. Elite Desk)"
              value={newTierName}
              onChange={(e) => setNewTierName(e.target.value)}
              className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2 text-sm text-white"
            />
            <div className="grid grid-cols-3 gap-2">
              <select
                value={newTierTimeframe}
                onChange={(e) => setNewTierTimeframe(e.target.value as 'monthly' | 'quarterly' | 'yearly')}
                className="bg-[#0B0F17] border border-slate-800 rounded-lg px-2 py-2 text-xs text-white"
              >
                <option value="monthly">Monthly</option>
                <option value="quarterly">Quarterly</option>
                <option value="yearly">Yearly</option>
              </select>
              <input
                type="number"
                min="1"
                placeholder="Fee $"
                value={newTierPrice}
                onChange={(e) => setNewTierPrice(e.target.value)}
                className="bg-[#0B0F17] border border-slate-800 rounded-lg px-2 py-2 text-xs font-mono text-white"
              />
              <input
                type="number"
                min="1"
                placeholder="Bots"
                value={newTierBots}
                onChange={(e) => setNewTierBots(e.target.value)}
                className="bg-[#0B0F17] border border-slate-800 rounded-lg px-2 py-2 text-xs font-mono text-white"
              />
            </div>
            <button
              type="submit"
              className="w-full py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-medium cursor-pointer"
            >
              Add Subscription Tier
            </button>
          </form>

          <div className="lg:col-span-8 grid grid-cols-1 md:grid-cols-3 gap-4">
            {tiers.map((tier) => (
              <div key={tier.id} className="bg-[#111827] border border-slate-800 rounded-2xl p-5 space-y-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-emerald-400 font-medium capitalize">{tier.timeframe}</span>
                  <span className="font-mono text-slate-400">{tier.duration_days} days</span>
                </div>
                <div className="text-sm font-semibold text-white">{tier.name}</div>
                <div className="flex items-center gap-2">
                  <span className="text-lg font-bold font-mono tabular-nums text-white">${tier.price_usd}</span>
                  <button
                    type="button"
                    onClick={() => {
                      const next = tier.price_usd + 25;
                      void handleUpdateTierPrice(tier, next);
                    }}
                    className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-200 cursor-pointer"
                  >
                    +$25
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const next = Math.max(10, tier.price_usd - 25);
                      void handleUpdateTierPrice(tier, next);
                    }}
                    className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-200 cursor-pointer"
                  >
                    -$25
                  </button>
                </div>
                <div className="text-xs text-slate-400">
                  Max {tier.max_bots} Bots · {tier.max_mt5_accounts} MT5 Accounts
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 3: CRYPTO PAYWALL WALLETS (USDT / BTC) */}
      {tab === 'wallets' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <form
            onSubmit={handleAddWallet}
            className="lg:col-span-5 bg-[#111827] border border-slate-800 rounded-2xl p-5 space-y-4 self-start"
          >
            <div>
              <h3 className="text-base font-semibold text-white">Add Treasury Deposit Address</h3>
              <p className="text-xs text-slate-400">Shown automatically to buyers as a QR code and copyable address.</p>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <select
                value={newWalletAsset}
                onChange={(e) => {
                  const v = e.target.value as 'USDT' | 'BTC';
                  setNewWalletAsset(v);
                  setNewWalletNetwork(v === 'USDT' ? 'TRC20 (Tron)' : 'Bitcoin Mainnet (SegWit)');
                }}
                className="bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2 text-sm text-white"
              >
                <option value="USDT">USDT</option>
                <option value="BTC">BTC</option>
              </select>
              <input
                type="text"
                required
                placeholder="Network (TRC20 / ERC20 / BTC)"
                value={newWalletNetwork}
                onChange={(e) => setNewWalletNetwork(e.target.value)}
                className="bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2 text-sm text-white"
              />
            </div>
            <input
              type="text"
              required
              placeholder="Wallet Address"
              value={newWalletAddress}
              onChange={(e) => setNewWalletAddress(e.target.value)}
              className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2 text-sm font-mono text-white"
            />
            <input
              type="text"
              placeholder="Label (e.g. Cold Treasury Vault)"
              value={newWalletLabel}
              onChange={(e) => setNewWalletLabel(e.target.value)}
              className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2 text-sm text-white"
            />
            <button
              type="submit"
              className="w-full py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-medium cursor-pointer"
            >
              Save Crypto Address
            </button>
          </form>

          <div className="lg:col-span-7 space-y-3">
            {wallets.map((w) => (
              <div
                key={w.id}
                className="bg-[#111827] border border-slate-800 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2 text-sm font-semibold text-white">
                    <span className={w.asset === 'USDT' ? 'text-emerald-400' : 'text-amber-400'}>{w.asset}</span>
                    <span>· {w.network}</span>
                    <span className="text-xs font-normal text-slate-400">({w.label})</span>
                  </div>
                  <div className="text-xs font-mono text-slate-300 truncate">{w.address}</div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleToggleWallet(w)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium border cursor-pointer ${
                      w.is_active
                        ? 'bg-emerald-950/50 border-emerald-700 text-emerald-300'
                        : 'bg-slate-800 border-slate-700 text-slate-400'
                    }`}
                  >
                    {w.is_active ? 'Active' : 'Disabled'}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteWallet(w.id)}
                    className="p-2 rounded-lg text-slate-400 hover:text-rose-400 border border-slate-800 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 4: CRYPTO PAYMENT APPROVALS */}
      {tab === 'payments' && (
        <div className="bg-[#111827] border border-slate-800 rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
            <h3 className="text-base font-semibold text-white">Buyer Crypto Payment Submissions</h3>
            <span className="text-xs font-mono text-slate-400">{payments.length} transactions</span>
          </div>
          {payments.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400">No crypto payments submitted yet.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#0B0F17] text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="py-3 px-4 font-medium">Buyer</th>
                    <th className="py-3 px-4 font-medium">Tier</th>
                    <th className="py-3 px-4 font-medium">Amount</th>
                    <th className="py-3 px-4 font-medium">TxID Hash</th>
                    <th className="py-3 px-4 font-medium">Status</th>
                    <th className="py-3 px-4 font-medium text-right">Verify</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {payments.map((p) => (
                    <tr key={p.id} className="hover:bg-slate-800/30">
                      <td className="py-3 px-4">
                        <div className="font-medium text-white">{p.user_name}</div>
                        <div className="text-[11px] text-slate-400">{p.user_email}</div>
                      </td>
                      <td className="py-3 px-4 text-slate-300">{p.tier_name}</td>
                      <td className="py-3 px-4 font-mono tabular-nums text-white">
                        {p.amount_crypto} {p.asset} (${p.amount_usd})
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-400 max-w-[180px] truncate">{p.tx_hash}</td>
                      <td className="py-3 px-4 capitalize font-medium">
                        <span
                          className={
                            p.status === 'confirmed'
                              ? 'text-emerald-400'
                              : p.status === 'rejected'
                                ? 'text-rose-400'
                                : 'text-amber-400'
                          }
                        >
                          {p.status}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right">
                        {p.status === 'pending' && (
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleReviewPayment(p.id, 'confirmed')}
                              className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white flex items-center gap-1 cursor-pointer"
                            >
                              <Check className="w-3 h-3" /> Confirm
                            </button>
                            <button
                              type="button"
                              onClick={() => handleReviewPayment(p.id, 'rejected')}
                              className="px-2.5 py-1 rounded bg-rose-950/60 hover:bg-rose-600 border border-rose-800 text-rose-200 hover:text-white flex items-center gap-1 cursor-pointer"
                            >
                              <XCircle className="w-3 h-3" /> Reject
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 5: DELEGATED MT5 TRADING ACCOUNTS & AUDIT LOG */}
      {tab === 'delegated' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-5 bg-[#111827] border border-slate-800 rounded-2xl p-5 space-y-4">
              <div>
                <h3 className="text-base font-semibold text-white">Delegated MT5 Execution</h3>
                <p className="text-xs text-slate-400">
                  Trade only on user MT5 accounts where the owner explicitly granted Admin Wallet Management permission.
                </p>
              </div>
              {delegatedAccounts.length === 0 ? (
                <div className="p-4 rounded-xl bg-[#0B0F17] border border-slate-800 text-xs text-slate-400">
                  No users have granted Admin Wallet Management access yet.
                </div>
              ) : (
                <div className="space-y-3">
                  <select
                    value={delegateTradeAccId}
                    onChange={(e) => setDelegateTradeAccId(e.target.value)}
                    className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2 text-sm text-white"
                  >
                    {delegatedAccounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.owner_email} · {a.broker_name} #{a.login} (${a.equity.toLocaleString()})
                      </option>
                    ))}
                  </select>
                  <div className="grid grid-cols-2 gap-3">
                    <select
                      value={delegateSymbol}
                      onChange={(e) => setDelegateSymbol(e.target.value)}
                      className="bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2 text-sm text-white"
                    >
                      <option value="BTCUSDT">BTCUSDT</option>
                      <option value="EURUSD">EURUSD</option>
                      <option value="XAUUSD">XAUUSD</option>
                      <option value="ETHUSDT">ETHUSDT</option>
                      <option value="US100">US100</option>
                    </select>
                    <input
                      type="number"
                      step="0.01"
                      min="0.01"
                      value={delegateVol}
                      onChange={(e) => setDelegateVol(e.target.value)}
                      className="bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2 text-sm font-mono text-white"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={() => handleDelegatedTrade('BUY')}
                      className="py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer"
                    >
                      Execute BUY
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelegatedTrade('SELL')}
                      className="py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold cursor-pointer"
                    >
                      Execute SELL
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="lg:col-span-7 bg-[#111827] border border-slate-800 rounded-2xl overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
                <h3 className="text-sm font-semibold text-white">Delegated Open Trades</h3>
                <Activity className="w-4 h-4 text-emerald-400" />
              </div>
              {delegatedTrades.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-400">No open trades on delegated accounts.</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[#0B0F17] text-slate-400 border-b border-slate-800">
                      <tr>
                        <th className="py-2.5 px-4">Owner</th>
                        <th className="py-2.5 px-4">Symbol</th>
                        <th className="py-2.5 px-4">Side</th>
                        <th className="py-2.5 px-4 text-right">P&L</th>
                        <th className="py-2.5 px-4 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {delegatedTrades.map((t) => (
                        <tr key={t.id}>
                          <td className="py-2.5 px-4 text-slate-300">{t.owner_email}</td>
                          <td className="py-2.5 px-4 font-semibold text-white">{t.symbol}</td>
                          <td className={`py-2.5 px-4 font-semibold ${t.side === 'BUY' ? 'text-emerald-400' : 'text-rose-400'}`}>
                            {t.side}
                          </td>
                          <td
                            className={`py-2.5 px-4 text-right font-mono tabular-nums ${
                              t.profit >= 0 ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {t.profit >= 0 ? '+' : ''}${t.profit.toFixed(2)}
                          </td>
                          <td className="py-2.5 px-4 text-right">
                            <button
                              type="button"
                              onClick={() => handleCloseDelegatedTrade(t.id)}
                              className="px-2.5 py-1 rounded bg-rose-950/60 border border-rose-800 text-rose-200 text-[11px] cursor-pointer"
                            >
                              Close
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          <div className="bg-[#111827] border border-slate-800 rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-800">
              <h3 className="text-sm font-semibold text-white">Security & Platform Audit Log</h3>
            </div>
            <div className="divide-y divide-slate-800/70 max-h-72 overflow-y-auto">
              {auditLogs.map((log) => (
                <div key={log.id} className="px-5 py-2.5 flex items-center justify-between gap-4 text-xs">
                  <div className="min-w-0">
                    <span className="font-mono text-emerald-400">{log.action}</span>
                    <span className="text-slate-500 mx-2">·</span>
                    <span className="text-slate-300">{log.details}</span>
                  </div>
                  <span className="text-[11px] font-mono text-slate-500 shrink-0">
                    {new Date(log.created_at).toLocaleTimeString()}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
