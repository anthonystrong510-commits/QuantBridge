import React, { useEffect, useMemo, useState } from 'react';
import { X, Server, Shield, KeyRound, AlertCircle, Search, Link2 } from 'lucide-react';
import { apiFetch } from '../api';
import type { Mt5Account } from '../types';

interface Mt5BrokerEntry {
  brokerName: string;
  companyAliases: string[];
  servers: string[];
}

interface ConnectMt5ModalProps {
  open: boolean;
  onClose: () => void;
  onConnected: (account: Mt5Account, liveMetaApiSynced: boolean) => void;
}

const FALLBACK_BROKERS: Mt5BrokerEntry[] = [
  {
    brokerName: 'Deriv.com Limited',
    companyAliases: ['Deriv'],
    servers: ['Deriv-Demo', 'Deriv-Server', 'Deriv-Server-02', 'DerivBVI-Server', 'DerivSVG-Server', 'DerivVU-Server'],
  },
  {
    brokerName: 'IC Markets (Raw Trading Ltd)',
    companyAliases: ['IC Markets'],
    servers: ['ICMarketsSC-Demo', 'ICMarketsSC-MT5', 'ICMarketsSC-MT5-2', 'ICMarketsEU-MT5'],
  },
  {
    brokerName: 'Exness Technologies Ltd',
    companyAliases: ['Exness'],
    servers: ['Exness-MT5Trial', 'Exness-MT5Trial2', 'Exness-MT5Real', 'Exness-MT5Real2', 'Exness-MT5Real5'],
  },
  {
    brokerName: 'Pepperstone Group Limited',
    companyAliases: ['Pepperstone'],
    servers: ['Pepperstone-Demo', 'Pepperstone-MT5-Live01', 'Pepperstone-MT5-Live02'],
  },
  {
    brokerName: 'XM Global Limited',
    companyAliases: ['XM'],
    servers: ['XMGlobal-MT5', 'XMGlobal-MT5 2', 'XMGlobal-MT5 3'],
  },
  {
    brokerName: 'FTMO',
    companyAliases: ['FTMO'],
    servers: ['FTMO-Demo', 'FTMO-Server', 'FTMO-Server2'],
  },
];

const CUSTOM_BROKER_VALUE = '__custom_broker__';
const CUSTOM_SERVER_VALUE = '__custom_server__';

export function ConnectMt5Modal({ open, onClose, onConnected }: ConnectMt5ModalProps) {
  const [bridgeMode, setBridgeMode] = useState<'metaapi' | 'mt5_bridge'>('metaapi');
  const [directory, setDirectory] = useState<Mt5BrokerEntry[]>(FALLBACK_BROKERS);
  const [serverSearch, setServerSearch] = useState('');

  const [selectedBroker, setSelectedBroker] = useState<string>('Deriv.com Limited');
  const [customBrokerName, setCustomBrokerName] = useState('');
  const [selectedServer, setSelectedServer] = useState<string>('Deriv-Demo');
  const [customServerName, setCustomServerName] = useState('');

  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [metaapiToken, setMetaapiToken] = useState('');
  const [metaapiAccountId, setMetaapiAccountId] = useState('');
  const [mt5BridgeUrl, setMt5BridgeUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    apiFetch<{ brokers: Mt5BrokerEntry[] }>('/api/mt5/servers')
      .then((res) => {
        if (active && Array.isArray(res.brokers) && res.brokers.length > 0) {
          setDirectory(res.brokers);
        }
      })
      .catch(() => {
        // Keep built-in fallback directory
      });
    return () => {
      active = false;
    };
  }, [open]);

  const filteredBrokers = useMemo(() => {
    const q = serverSearch.trim().toLowerCase();
    if (!q) return directory;
    return directory.filter(
      (b) =>
        b.brokerName.toLowerCase().includes(q) ||
        b.companyAliases.some((a) => a.toLowerCase().includes(q)) ||
        b.servers.some((s) => s.toLowerCase().includes(q))
    );
  }, [directory, serverSearch]);

  const activeBrokerEntry = useMemo(
    () => directory.find((b) => b.brokerName === selectedBroker),
    [directory, selectedBroker]
  );

  const availableServers = useMemo(() => {
    const list = activeBrokerEntry?.servers || [];
    const q = serverSearch.trim().toLowerCase();
    if (!q || !activeBrokerEntry) return list;
    const matched = list.filter((s) => s.toLowerCase().includes(q));
    return matched.length > 0 ? matched : list;
  }, [activeBrokerEntry, serverSearch]);

  useEffect(() => {
    if (!serverSearch.trim()) return;
    if (filteredBrokers.length > 0 && selectedBroker !== CUSTOM_BROKER_VALUE) {
      const stillMatches = filteredBrokers.some((b) => b.brokerName === selectedBroker);
      if (!stillMatches) {
        const first = filteredBrokers[0];
        setSelectedBroker(first.brokerName);
        const q = serverSearch.trim().toLowerCase();
        const serverHit = first.servers.find((s) => s.toLowerCase().includes(q));
        setSelectedServer(serverHit || first.servers[0] || CUSTOM_SERVER_VALUE);
      }
    }
  }, [filteredBrokers, selectedBroker, serverSearch]);

  if (!open) return null;

  const handleBrokerChange = (val: string) => {
    setSelectedBroker(val);
    if (val === CUSTOM_BROKER_VALUE) {
      setSelectedServer(CUSTOM_SERVER_VALUE);
      return;
    }
    const found = directory.find((b) => b.brokerName === val);
    setSelectedServer(found?.servers[0] || CUSTOM_SERVER_VALUE);
  };

  const resolvedBrokerName = selectedBroker === CUSTOM_BROKER_VALUE ? customBrokerName.trim() : selectedBroker;
  const resolvedServer = selectedServer === CUSTOM_SERVER_VALUE ? customServerName.trim() : selectedServer;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resolvedBrokerName || !resolvedServer) {
      setError('Please select or enter both your MT5 broker name and server.');
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const res = await apiFetch<{ account: Mt5Account; liveMetaApiSynced: boolean }>('/api/mt5/connect', {
        method: 'POST',
        body: JSON.stringify({
          brokerName: resolvedBrokerName,
          server: resolvedServer,
          login: login.trim(),
          password,
          bridgeMode,
          metaapiToken: bridgeMode === 'metaapi' ? metaapiToken.trim() : undefined,
          metaapiAccountId: bridgeMode === 'metaapi' && metaapiAccountId.trim() ? metaapiAccountId.trim() : undefined,
          mt5BridgeUrl: bridgeMode === 'mt5_bridge' && mt5BridgeUrl.trim() ? mt5BridgeUrl.trim() : undefined,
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
            <p className="text-xs text-slate-400">Encrypted AES-256-GCM credential vault · Real-time MT5 sync</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4 max-h-[82vh] overflow-y-auto">
          <div className="flex items-center gap-1 p-1 bg-[#0B0F17] border border-slate-800 rounded-lg">
            <button
              type="button"
              onClick={() => setBridgeMode('metaapi')}
              className={`flex-1 py-2 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                bridgeMode === 'metaapi' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Live MT5 (MetaApi Cloud)
            </button>
            <button
              type="button"
              onClick={() => setBridgeMode('mt5_bridge')}
              className={`flex-1 py-2 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                bridgeMode === 'mt5_bridge' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Paper / Self-Hosted Bridge
            </button>
          </div>

          {error && (
            <div className="p-3 rounded-lg bg-rose-950/50 border border-rose-800/60 text-xs text-rose-200 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Quick Broker & Server Search */}
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Search Broker or MT5 Server
            </label>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={serverSearch}
                onChange={(e) => setServerSearch(e.target.value)}
                placeholder="Type Deriv, Exness, ICMarkets, Pepperstone, FTMO..."
                className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg pl-8 pr-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">Broker Name</label>
              <select
                value={selectedBroker}
                onChange={(e) => handleBrokerChange(e.target.value)}
                className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-emerald-500"
              >
                {filteredBrokers.map((b) => (
                  <option key={b.brokerName} value={b.brokerName}>
                    {b.brokerName}
                  </option>
                ))}
                <option value={CUSTOM_BROKER_VALUE}>Other / Custom Broker...</option>
              </select>
              {selectedBroker === CUSTOM_BROKER_VALUE && (
                <input
                  type="text"
                  required
                  value={customBrokerName}
                  onChange={(e) => setCustomBrokerName(e.target.value)}
                  placeholder="Enter exact broker company name"
                  className="mt-2 w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-emerald-500"
                />
              )}
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">MT5 Trade Server</label>
              <div className="relative">
                <Server className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <select
                  value={selectedServer}
                  onChange={(e) => setSelectedServer(e.target.value)}
                  className="w-full bg-[#0B0F17] border border-slate-800 rounded-lg pl-8 pr-3 py-2 text-sm text-white focus:outline-none focus:border-emerald-500"
                >
                  {availableServers.map((srv) => (
                    <option key={srv} value={srv}>
                      {srv}
                    </option>
                  ))}
                  <option value={CUSTOM_SERVER_VALUE}>Enter Custom Server...</option>
                </select>
              </div>
              {selectedServer === CUSTOM_SERVER_VALUE && (
                <input
                  type="text"
                  required
                  value={customServerName}
                  onChange={(e) => setCustomServerName(e.target.value)}
                  placeholder="e.g. Deriv-Demo or Broker-Server01"
                  className="mt-2 w-full bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-emerald-500"
                />
              )}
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
                placeholder="41352211"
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

          {bridgeMode === 'metaapi' ? (
            <div className="p-3.5 rounded-xl bg-[#0B0F17] border border-slate-800 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-emerald-400">MetaApi Live MT5 Terminal Bridge</span>
                <span className="text-[10px] font-mono text-slate-400">Auto-Provisions Login & Server</span>
              </div>
              <div>
                <label className="block text-xs text-slate-300 mb-1">
                  MetaApi Auth Token <span className="text-rose-400">*</span>
                </label>
                <input
                  type="password"
                  required
                  value={metaapiToken}
                  onChange={(e) => setMetaapiToken(e.target.value)}
                  placeholder="Paste your MetaApi API token (auto-links Deriv-Demo / real MT5)"
                  className="w-full bg-[#111827] border border-slate-800 rounded-lg px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-emerald-500"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">
                  MetaApi Account ID <span className="text-slate-500">(Optional — auto-created if blank)</span>
                </label>
                <input
                  type="text"
                  value={metaapiAccountId}
                  onChange={(e) => setMetaapiAccountId(e.target.value)}
                  placeholder="Leave blank to auto-provision by Login + Server"
                  className="w-full bg-[#111827] border border-slate-800 rounded-lg px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-emerald-500"
                />
              </div>
            </div>
          ) : (
            <div className="p-3.5 rounded-xl bg-[#0B0F17] border border-slate-800 space-y-2.5">
              <div className="flex items-center gap-1.5 text-xs font-medium text-sky-400">
                <Link2 className="w-3.5 h-3.5" />
                <span>Self-Hosted MT5 Bridge URL (Optional)</span>
              </div>
              <input
                type="url"
                value={mt5BridgeUrl}
                onChange={(e) => setMt5BridgeUrl(e.target.value)}
                placeholder="Leave blank for live-price Paper Sandbox, or enter https://your-vps-bridge"
                className="w-full bg-[#111827] border border-slate-800 rounded-lg px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-emerald-500"
              />
              <p className="text-[11px] text-slate-400 leading-relaxed">
                Without a MetaApi token or self-hosted Python MT5 bridge URL, orders execute against the live-market Paper Sandbox ledger.
              </p>
            </div>
          )}

          <div className="p-3 rounded-xl bg-[#0B0F17] border border-slate-800/80 text-xs text-slate-400 flex items-start gap-2.5">
            <Shield className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            <span>
              Live MT5 mode connects directly to your broker server, imports open positions & history, and executes/closes real orders in your MetaTrader 5 terminal.
            </span>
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
              {loading ? 'Connecting & Syncing MT5...' : 'Connect MT5 Account'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
