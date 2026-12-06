import React, { useState } from 'react';
import { X, Server, Shield, KeyRound, AlertCircle } from 'lucide-react';
import { apiFetch } from '../api';
import type { Mt5Account } from '../types';

interface ConnectMt5ModalProps {
  open: boolean;
  onClose: () => void;
  onConnected: (account: Mt5Account, liveMetaApiSynced: boolean) => void;
}

export function ConnectMt5Modal({ open, onClose, onConnected }: ConnectMt5ModalProps) {
  const [bridgeMode, setBridgeMode] = useState<'mt5_bridge' | 'metaapi'>('mt5_bridge');
  const [brokerName, setBrokerName] = useState('IC Markets');
  const [server, setServer] = useState('ICMarketsSC-Live02');
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [metaapiAccountId, setMetaapiAccountId] = useState('');
  const [metaapiToken, setMetaapiToken] = useState('');
  const [initialBalance, setInitialBalance] = useState('25000');
  const [leverage, setLeverage] = useState('100');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await apiFetch<{ account: Mt5Account; liveMetaApiSynced: boolean }>('/api/mt5/connect', {
        method: 'POST',
        body: JSON.stringify({
          brokerName,
          server,
          login,
          password,
          bridgeMode,
          metaapiAccountId: bridgeMode === 'metaapi' ? metaapiAccountId : undefined,
          metaapiToken: bridgeMode === 'metaapi' ? metaapiToken : undefined,
          initialBalance: Number(initialBalance) || 25000,
          leverage: Number(leverage) || 100,
        }),
      });
      onConnected(res.account, res.liveMetaApiSynced);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to connect MT5 broker.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-lg bg-[#111827] border border-slate-800 rounded-2xl shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800">
          <div>
            <h2 className="text-base font-semibold text-white">Connect MT5 Broker Account</h2>
            <p className="text-xs text-slate-400">Encrypted AES-256-GCM credential vault · Real-time WebSocket sync</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4 max-h-[80vh] overflow-y-auto">
          <div className="flex items-center gap-1 p-1 bg-[#0B0F17] border border-slate-800 rounded-lg">
            <button
              type="button"
              onClick={() => setBridgeMode('mt5_bridge')}
              className={`flex-1 py-2 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                bridgeMode === 'mt5_bridge' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              MT5 Server Direct Bridge
            </button>
            <button
              type="button"
              onClick={() => setBridgeMode('metaapi')}
              className={`flex-1 py-2 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                bridgeMode === 'metaapi' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              MetaApi Cloud REST
            </button>
          </div>

          {error && (
            <div className="p-3 rounded-lg bg-rose-950/50 border border-rose-800/60 text-xs text-rose-200 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">Broker Name</label>
              <input
                type="text"
                required
                value={brokerName}
                onChange={(e) => setBrokerName(e.target.value)}
                placeholder="IC Markets / Pepperstone / Exness"
                className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-emerald-500"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">MT5 Trade Server</label>
              <div className="relative">
                <Server className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  required
                  value={server}
                  onChange={(e) => setServer(e.target.value)}
                  placeholder="ICMarketsSC-Live02"
                  className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg pl-8 pr-3 py-2 text-sm text-white focus:outline-none focus:border-emerald-500"
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">MT5 Login ID</label>
              <input
                type="text"
                required
                value={login}
                onChange={(e) => setLogin(e.target.value)}
                placeholder="51290481"
                className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2 text-sm font-mono text-white focus:outline-none focus:border-emerald-500"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">Trading Password</label>
              <div className="relative">
                <KeyRound className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg pl-8 pr-3 py-2 text-sm text-white focus:outline-none focus:border-emerald-500"
                />
              </div>
            </div>
          </div>

          {bridgeMode === 'metaapi' && (
            <div className="p-3.5 rounded-xl bg-[#0B0F17] border border-slate-800 space-y-3">
              <div className="text-xs font-medium text-emerald-400">MetaApi Cloud Live Bridge Credentials</div>
              <div className="grid grid-cols-1 gap-3">
                <div>
                  <label className="block text-xs text-slate-400 mb-1">MetaApi Account ID</label>
                  <input
                    type="text"
                    required
                    value={metaapiAccountId}
                    onChange={(e) => setMetaapiAccountId(e.target.value)}
                    placeholder="e.g. 6a8f1b2c-..."
                    className="w-full bg-[#111827] border border-slate-800 rounded-lg px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-emerald-500"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">MetaApi Auth Token</label>
                  <input
                    type="password"
                    value={metaapiToken}
                    onChange={(e) => setMetaapiToken(e.target.value)}
                    placeholder="Optional if METAAPI_TOKEN is set on server"
                    className="w-full bg-[#111827] border border-slate-800 rounded-lg px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">Account Capital (USD)</label>
              <input
                type="number"
                min="100"
                step="100"
                value={initialBalance}
                onChange={(e) => setInitialBalance(e.target.value)}
                className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2 text-sm font-mono tabular-nums text-white focus:outline-none focus:border-emerald-500"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">Leverage (1:X)</label>
              <select
                value={leverage}
                onChange={(e) => setLeverage(e.target.value)}
                className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2 text-sm font-mono text-white focus:outline-none focus:border-emerald-500"
              >
                <option value="30">1:30</option>
                <option value="100">1:100</option>
                <option value="200">1:200</option>
                <option value="500">1:500</option>
              </select>
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs text-slate-400 pt-1">
            <Shield className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>Credentials are encrypted at rest and never exposed in browser storage.</span>
          </div>

          <div className="flex items-center justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm font-medium text-slate-300 hover:text-white rounded-lg border border-slate-800 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={loading}
              className="px-5 py-2 text-sm font-medium text-white rounded-lg bg-gradient-to-r from-emerald-500 to-emerald-600 hover:from-emerald-400 hover:to-emerald-500 disabled:opacity-50 cursor-pointer"
            >
              {loading ? 'Connecting Bridge...' : 'Connect MT5 Account'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
