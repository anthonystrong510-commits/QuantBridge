import React, { useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { Check, Copy, ShieldCheck, ShieldOff, RefreshCw, CreditCard, ArrowUpRight, AlertCircle } from 'lucide-react';
import { apiFetch } from '../api';
import type { CryptoPayment, CryptoWallet, Mt5Account, SubscriptionTier, UserProfile } from '../types';

interface PaywallWalletViewProps {
  user: UserProfile;
  accounts: Mt5Account[];
  onRefreshUser: () => void;
  onRefreshAccounts: () => void;
}

export function PaywallWalletView({ user, accounts, onRefreshUser, onRefreshAccounts }: PaywallWalletViewProps) {
  const [tiers, setTiers] = useState<SubscriptionTier[]>([]);
  const [wallets, setWallets] = useState<CryptoWallet[]>([]);
  const [btcPrice, setBtcPrice] = useState<number>(94250);
  const [payments, setPayments] = useState<CryptoPayment[]>([]);

  const [selectedTierId, setSelectedTierId] = useState<string>('');
  const [selectedAsset, setSelectedAsset] = useState<'USDT' | 'BTC'>('USDT');
  const [selectedWalletId, setSelectedWalletId] = useState<string>('');
  const [txHash, setTxHash] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);

  const loadCatalog = async () => {
    try {
      const [cat, myPay] = await Promise.all([
        apiFetch<{ tiers: SubscriptionTier[]; wallets: CryptoWallet[]; btcPriceUsd: number }>('/api/subscriptions/catalog'),
        apiFetch<{ payments: CryptoPayment[] }>('/api/subscriptions/my-payments'),
      ]);
      setTiers(cat.tiers);
      setWallets(cat.wallets);
      setBtcPrice(cat.btcPriceUsd);
      setPayments(myPay.payments);
      if (cat.tiers.length > 0 && !selectedTierId) {
        setSelectedTierId(cat.tiers[0].id);
      }
    } catch {
      // handled gracefully
    }
  };

  useEffect(() => {
    void loadCatalog();
  }, []);

  const filteredWallets = wallets.filter((w) => w.asset === selectedAsset);

  useEffect(() => {
    if (filteredWallets.length > 0 && !filteredWallets.some((w) => w.id === selectedWalletId)) {
      setSelectedWalletId(filteredWallets[0].id);
    }
  }, [selectedAsset, wallets, selectedWalletId]);

  const activeTier = tiers.find((t) => t.id === selectedTierId) || tiers[0];
  const activeWallet = filteredWallets.find((w) => w.id === selectedWalletId) || filteredWallets[0];

  const cryptoAmount = activeTier
    ? selectedAsset === 'USDT'
      ? activeTier.price_usd.toFixed(2)
      : (activeTier.price_usd / btcPrice).toFixed(6)
    : '0';

  const handleCopy = async (text: string, id: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleSubmitPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeTier || !activeWallet) return;
    setSubmitting(true);
    setFeedback(null);
    try {
      await apiFetch('/api/subscriptions/submit-payment', {
        method: 'POST',
        body: JSON.stringify({
          tierId: activeTier.id,
          walletId: activeWallet.id,
          txHash,
        }),
      });
      setTxHash('');
      setFeedback({ type: 'ok', msg: 'Transaction hash submitted! Administrator verification will activate your subscription.' });
      await loadCatalog();
    } catch (err) {
      setFeedback({ type: 'err', msg: err instanceof Error ? err.message : 'Submission failed.' });
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleAutoRenew = async () => {
    await apiFetch('/api/subscriptions/toggle-auto-renew', { method: 'POST' });
    onRefreshUser();
  };

  const handleToggleAdminDelegation = async (accountId: string) => {
    await apiFetch(`/api/mt5/${accountId}/toggle-admin-access`, { method: 'POST' });
    onRefreshAccounts();
  };

  const isSubscribed = user.role === 'admin' || user.subscription_status === 'active';

  return (
    <div className="space-y-6">
      {/* Subscription Status Header */}
      <div className="bg-[#111827] border border-slate-800 rounded-2xl p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-3">
            <h2 className="text-lg font-semibold text-white">Subscription & Crypto Paywall</h2>
            <span
              className={`text-xs font-medium ${
                isSubscribed ? 'text-emerald-400' : 'text-amber-400'
              }`}
            >
              · {user.role === 'admin' ? 'Administrator Unlimited Access' : isSubscribed ? 'Active Subscription' : 'Payment Required to Trade'}
            </span>
          </div>
          <p className="text-sm text-slate-400">
            {isSubscribed && user.subscription_expires_at
              ? `Current cycle expires ${new Date(user.subscription_expires_at).toLocaleDateString()} · Automated renewal ${
                  user.auto_renew ? 'enabled' : 'disabled'
                }`
              : 'Select a Monthly, Quarterly, or Yearly tier below and pay via USDT or BTC to unlock real-time algorithmic execution & backtesting.'}
          </p>
        </div>

        <button
          type="button"
          onClick={handleToggleAutoRenew}
          className={`px-4 py-2 rounded-lg text-xs font-medium border transition-colors flex items-center gap-2 self-start lg:self-auto cursor-pointer whitespace-nowrap ${
            user.auto_renew
              ? 'bg-emerald-950/40 border-emerald-700/60 text-emerald-300'
              : 'bg-[#0B0F17] border-slate-800 text-slate-400 hover:text-white'
          }`}
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Auto-Renewal: {user.auto_renew ? 'ON' : 'OFF'}</span>
        </button>
      </div>

      {/* Tier Selection Grid */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {tiers.map((tier) => {
          const selected = activeTier?.id === tier.id;
          let features: string[] = [];
          try {
            features = JSON.parse(tier.features_json);
          } catch {
            features = [];
          }
          return (
            <button
              key={tier.id}
              type="button"
              onClick={() => setSelectedTierId(tier.id)}
              className={`text-left p-5 rounded-2xl border transition-all cursor-pointer ${
                selected
                  ? 'bg-[#131D2E] border-emerald-500/70'
                  : 'bg-[#111827] border-slate-800 hover:border-slate-700'
              }`}
            >
              <div className="flex items-center justify-between gap-2 mb-2">
                <span className="text-xs font-medium text-emerald-400 capitalize">{tier.timeframe} Plan</span>
                <span className="text-xs font-mono text-slate-400">{tier.duration_days} days</span>
              </div>
              <div className="text-base font-semibold text-white">{tier.name}</div>
              <div className="mt-2 flex items-baseline gap-1.5">
                <span className="text-2xl font-bold font-mono tabular-nums text-white">${tier.price_usd}</span>
                <span className="text-xs text-slate-400">/ {tier.timeframe}</span>
              </div>
              <p className="mt-2 text-xs text-slate-400 leading-relaxed">{tier.description}</p>
              <div className="mt-4 pt-3 border-t border-slate-800/80 space-y-1.5">
                {features.map((f, idx) => (
                  <div key={idx} className="flex items-center gap-2 text-xs text-slate-300">
                    <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    <span>{f}</span>
                  </div>
                ))}
              </div>
            </button>
          );
        })}
      </div>

      {/* USDT / BTC Payment Gateway + QR Code */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-[#111827] border border-slate-800 rounded-2xl p-5 sm:p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-semibold text-white">USDT & BTC Checkout</h3>
              <p className="text-xs text-slate-400">Admin-verified treasury wallets · Scan QR or copy exact network address</p>
            </div>
            <div className="flex items-center gap-1 p-1 bg-[#0B0F17] border border-slate-800 rounded-lg self-start">
              <button
                type="button"
                onClick={() => setSelectedAsset('USDT')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  selectedAsset === 'USDT' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                Pay with USDT
              </button>
              <button
                type="button"
                onClick={() => setSelectedAsset('BTC')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  selectedAsset === 'BTC' ? 'bg-amber-500 text-slate-950' : 'text-slate-400 hover:text-white'
                }`}
              >
                Pay with BTC
              </button>
            </div>
          </div>

          {filteredWallets.length === 0 ? (
            <div className="p-6 rounded-xl bg-[#0B0F17] border border-slate-800 text-sm text-slate-400">
              No active {selectedAsset} receiving addresses configured by the administrator yet.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-5 items-center bg-[#0B0F17] border border-slate-800 rounded-xl p-4 sm:p-5">
              <div className="sm:col-span-4 flex flex-col items-center justify-center bg-white p-3 rounded-xl mx-auto">
                {activeWallet && (
                  <QRCodeSVG
                    value={selectedAsset === 'BTC' ? `bitcoin:${activeWallet.address}?amount=${cryptoAmount}` : activeWallet.address}
                    size={136}
                    level="M"
                  />
                )}
              </div>
              <div className="sm:col-span-8 space-y-3">
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Network Selection</label>
                  <select
                    value={activeWallet?.id || ''}
                    onChange={(e) => setSelectedWalletId(e.target.value)}
                    className="w-full bg-[#111827] border border-slate-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-emerald-500"
                  >
                    {filteredWallets.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.network} — {w.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <div className="flex items-center justify-between text-xs text-slate-400 mb-1">
                    <span>Amount Due ({selectedAsset})</span>
                    <span className="font-mono text-slate-500">1 BTC ≈ ${btcPrice.toLocaleString()}</span>
                  </div>
                  <div className="text-xl font-bold font-mono tabular-nums text-emerald-400">
                    {cryptoAmount} {selectedAsset}
                  </div>
                </div>

                {activeWallet && (
                  <div>
                    <label className="block text-xs text-slate-400 mb-1">Deposit Address ({activeWallet.network})</label>
                    <div className="flex items-center gap-2">
                      <div className="flex-1 bg-[#111827] border border-slate-800 rounded-lg px-3 py-2 text-xs font-mono text-slate-200 truncate">
                        {activeWallet.address}
                      </div>
                      <button
                        type="button"
                        onClick={() => handleCopy(activeWallet.address, activeWallet.id)}
                        className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-white flex items-center gap-1.5 shrink-0 cursor-pointer"
                      >
                        {copiedId === activeWallet.id ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                        <span>{copiedId === activeWallet.id ? 'Copied' : 'Copy'}</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {feedback && (
            <div
              className={`p-3 rounded-lg text-xs flex items-center gap-2 border ${
                feedback.type === 'ok'
                  ? 'bg-emerald-950/40 border-emerald-800 text-emerald-200'
                  : 'bg-rose-950/40 border-rose-800 text-rose-200'
              }`}
            >
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{feedback.msg}</span>
            </div>
          )}

          <form onSubmit={handleSubmitPayment} className="space-y-3">
            <label className="block text-xs font-medium text-slate-300">
              Submit Blockchain Transaction Hash (TxID) After Sending
            </label>
            <div className="flex flex-col sm:flex-row gap-2.5">
              <input
                type="text"
                required
                minLength={10}
                value={txHash}
                onChange={(e) => setTxHash(e.target.value)}
                placeholder="Paste your USDT / BTC transaction hash..."
                className="flex-1 bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2.5 text-sm font-mono text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500"
              />
              <button
                type="submit"
                disabled={submitting || !activeWallet || !activeTier}
                className="px-5 py-2.5 rounded-lg bg-gradient-to-r from-emerald-500 to-emerald-600 hover:from-emerald-400 hover:to-emerald-500 text-white text-sm font-medium flex items-center justify-center gap-2 disabled:opacity-50 whitespace-nowrap cursor-pointer"
              >
                <span>{submitting ? 'Verifying...' : 'Submit Payment'}</span>
                <ArrowUpRight className="w-4 h-4" />
              </button>
            </div>
          </form>
        </div>

        {/* Right Column: Payment History & Admin Wallet Delegation */}
        <div className="lg:col-span-5 space-y-6">
          {/* Wallet Management: Grant Admin Access */}
          <div className="bg-[#111827] border border-slate-800 rounded-2xl p-5 sm:p-6 space-y-4">
            <div>
              <h3 className="text-base font-semibold text-white">Wallet Management & Admin Access</h3>
              <p className="text-xs text-slate-400">
                Explicitly grant or revoke platform administrator permission to monitor and manage your MT5 trading accounts.
              </p>
            </div>

            {accounts.length === 0 ? (
              <div className="p-4 rounded-xl bg-[#0B0F17] border border-slate-800 text-xs text-slate-400">
                No MT5 accounts connected yet. Connect a broker account first to delegate management permissions.
              </div>
            ) : (
              <div className="space-y-3">
                {accounts.map((acc) => {
                  const granted = acc.admin_managed_granted === 1;
                  return (
                    <div
                      key={acc.id}
                      className="p-3.5 rounded-xl bg-[#0B0F17] border border-slate-800 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-white truncate">
                          {acc.broker_name} <span className="font-mono text-xs text-slate-400">#{acc.login}</span>
                        </div>
                        <div className="text-xs text-slate-400 font-mono tabular-nums">
                          Equity ${acc.equity.toLocaleString(undefined, { minimumFractionDigits: 2 })} ·{' '}
                          <span className={granted ? 'text-emerald-400' : 'text-slate-500'}>
                            {granted ? 'Admin Access Granted' : 'Private (Owner Only)'}
                          </span>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleToggleAdminDelegation(acc.id)}
                        className={`px-3 py-2 rounded-lg text-xs font-medium flex items-center gap-1.5 shrink-0 transition-colors cursor-pointer whitespace-nowrap ${
                          granted
                            ? 'bg-emerald-950/60 border border-emerald-700 text-emerald-300 hover:bg-rose-950/50 hover:border-rose-700 hover:text-rose-200'
                            : 'bg-slate-800 hover:bg-emerald-600 text-white'
                        }`}
                      >
                        {granted ? <ShieldCheck className="w-3.5 h-3.5" /> : <ShieldOff className="w-3.5 h-3.5" />}
                        <span>{granted ? 'Revoke Admin' : 'Grant Admin'}</span>
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Payment History */}
          <div className="bg-[#111827] border border-slate-800 rounded-2xl p-5 sm:p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-white">Crypto Payment Ledger</h3>
              <CreditCard className="w-4 h-4 text-slate-500" />
            </div>
            {payments.length === 0 ? (
              <p className="text-xs text-slate-400">No crypto transactions submitted yet.</p>
            ) : (
              <div className="space-y-2.5 max-h-60 overflow-y-auto">
                {payments.map((p) => (
                  <div key={p.id} className="p-3 rounded-xl bg-[#0B0F17] border border-slate-800 space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-white">
                        {p.tier_name || 'Subscription'} ({p.amount_crypto} {p.asset})
                      </span>
                      <span
                        className={`font-medium capitalize ${
                          p.status === 'confirmed'
                            ? 'text-emerald-400'
                            : p.status === 'rejected'
                              ? 'text-rose-400'
                              : 'text-amber-400'
                        }`}
                      >
                        {p.status}
                      </span>
                    </div>
                    <div className="text-[11px] font-mono text-slate-500 truncate">
                      {p.network} · Tx: {p.tx_hash}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
