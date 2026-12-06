export interface Mt5BrokerDirectoryEntry {
  brokerName: string;
  companyAliases: string[];
  servers: string[];
}

export const MT5_BROKER_DIRECTORY: Mt5BrokerDirectoryEntry[] = [
  {
    brokerName: 'Deriv.com Limited',
    companyAliases: ['Deriv', 'Binary.com', 'Deriv BVI', 'Deriv SVG', 'Deriv VU'],
    servers: [
      'Deriv-Demo',
      'Deriv-Server',
      'Deriv-Server-02',
      'DerivBVI-Server',
      'DerivSVG-Server',
      'DerivVU-Server',
    ],
  },
  {
    brokerName: 'IC Markets (Raw Trading Ltd)',
    companyAliases: ['IC Markets', 'ICMarketsSC', 'ICMarketsEU', 'ICMarketsAU'],
    servers: [
      'ICMarketsSC-Demo',
      'ICMarketsSC-MT5',
      'ICMarketsSC-MT5-2',
      'ICMarketsSC-MT5-4',
      'ICMarketsEU-MT5',
      'ICMarketsAU-MT5',
    ],
  },
  {
    brokerName: 'Exness Technologies Ltd',
    companyAliases: ['Exness', 'Exness Global'],
    servers: [
      'Exness-MT5Trial',
      'Exness-MT5Trial2',
      'Exness-MT5Trial6',
      'Exness-MT5Real',
      'Exness-MT5Real2',
      'Exness-MT5Real5',
      'Exness-MT5Real10',
      'Exness-MT5Real15',
      'Exness-MT5Real20',
    ],
  },
  {
    brokerName: 'Pepperstone Group Limited',
    companyAliases: ['Pepperstone', 'Pepperstone UK', 'Pepperstone EU'],
    servers: [
      'Pepperstone-Demo',
      'Pepperstone-MT5-Live01',
      'Pepperstone-MT5-Live02',
      'PepperstoneUK-Demo',
      'PepperstoneUK-Live',
    ],
  },
  {
    brokerName: 'XM Global Limited',
    companyAliases: ['XM', 'XM Global', 'XMTrading'],
    servers: [
      'XMGlobal-MT5',
      'XMGlobal-MT5 2',
      'XMGlobal-MT5 3',
      'XMGlobal-MT5 4',
      'XMGlobal-MT5 5',
      'XMGlobal-MT5 6',
      'XMTrading-MT5',
    ],
  },
  {
    brokerName: 'FTMO',
    companyAliases: ['FTMO', 'FTMO Evaluation'],
    servers: ['FTMO-Demo', 'FTMO-Server', 'FTMO-Server2', 'FTMO-Server3'],
  },
  {
    brokerName: 'FundedNext',
    companyAliases: ['FundedNext'],
    servers: ['FundedNext-Server', 'FundedNext-Server2', 'FundedNext-Demo'],
  },
  {
    brokerName: 'FP Markets',
    companyAliases: ['FP Markets', 'First Prudential Markets'],
    servers: ['FPMarkets-Demo', 'FPMarkets-Live', 'FPMarkets-Live2'],
  },
  {
    brokerName: 'HFM (HF Markets)',
    companyAliases: ['HF Markets', 'HotForex', 'HFM'],
    servers: [
      'HFMarketsGlobal-Demo',
      'HFMarketsGlobal-Live',
      'HFMarketsSV-Demo',
      'HFMarketsSV-Live',
    ],
  },
  {
    brokerName: 'FBS Markets Inc.',
    companyAliases: ['FBS'],
    servers: ['FBS-Demo', 'FBS-Real', 'FBS-Real-2', 'FBS-Real-3'],
  },
  {
    brokerName: 'Octa Markets',
    companyAliases: ['OctaFX', 'Octa'],
    servers: ['OctaFX-Demo', 'OctaFX-Real', 'OctaFX-Real2'],
  },
  {
    brokerName: 'Vantage International',
    companyAliases: ['Vantage', 'Vantage FX', 'Vantage Markets'],
    servers: [
      'VantageInternational-Demo',
      'VantageInternational-Live',
      'VantageInternational-Live 2',
      'VantageInternational-Live 3',
    ],
  },
  {
    brokerName: 'Tickmill',
    companyAliases: ['Tickmill', 'Tickmill UK', 'Tickmill Europe'],
    servers: ['Tickmill-Demo', 'Tickmill-Live', 'TickmillUK-Demo', 'TickmillUK-Live'],
  },
  {
    brokerName: 'RoboForex Ltd',
    companyAliases: ['RoboForex'],
    servers: ['RoboForex-Demo', 'RoboForex-Pro', 'RoboForex-ECN'],
  },
  {
    brokerName: 'JustMarkets',
    companyAliases: ['JustMarkets', 'JustForex'],
    servers: ['JustMarkets-Demo', 'JustMarkets-Live', 'JustMarkets-Live2'],
  },
  {
    brokerName: 'AvaTrade',
    companyAliases: ['AvaTrade', 'Ava'],
    servers: ['AvaTrade-Demo', 'AvaTrade-Real', 'Ava-Real 1', 'Ava-Real 2'],
  },
  {
    brokerName: 'Eightcap',
    companyAliases: ['Eightcap'],
    servers: ['Eightcap-Demo', 'Eightcap-Live', 'Eightcap-Live2'],
  },
  {
    brokerName: 'ThinkMarkets',
    companyAliases: ['ThinkMarkets', 'TF Global Markets'],
    servers: ['ThinkMarkets-Demo', 'ThinkMarkets-Live', 'ThinkMarkets-Live2'],
  },
  {
    brokerName: 'Admirals (Admiral Markets)',
    companyAliases: ['Admirals', 'Admiral Markets'],
    servers: ['AdmiralsGroup-Demo', 'AdmiralsGroup-Live', 'AdmiralMarkets-Demo', 'AdmiralMarkets-Live'],
  },
  {
    brokerName: 'FXTM (ForexTime)',
    companyAliases: ['FXTM', 'ForexTime'],
    servers: ['ForexTimeFXTM-Demo01', 'ForexTimeFXTM-ECN', 'ForexTimeFXTM-Cent'],
  },
  {
    brokerName: 'OANDA',
    companyAliases: ['OANDA'],
    servers: ['OANDA-Demo-1', 'OANDA-Live-1', 'OANDA-GMT+2 Live'],
  },
  {
    brokerName: 'MetaQuotes Software Corp.',
    companyAliases: ['MetaQuotes', 'MT5 Default'],
    servers: ['MetaQuotes-Demo'],
  },
];

export async function lookupMt5ServersDirectory(
  query?: string,
  metaapiToken?: string
): Promise<{ brokers: Mt5BrokerDirectoryEntry[]; metaapiMatchedServers: string[] }> {
  const cleanQuery = (query || '').trim().toLowerCase();
  const token = (metaapiToken || process.env.METAAPI_TOKEN || '').trim();
  const metaapiMatchedServers: string[] = [];

  if (token) {
    try {
      const profileRes = await fetch(
        'https://mt-provisioning-api-v1.agiliumtrade.agiliumtrade.ai/users/current/provisioning-profiles',
        {
          headers: { 'auth-token': token },
          signal: AbortSignal.timeout(4000),
        }
      );
      if (profileRes.ok) {
        const profiles = (await profileRes.json()) as Array<{ name?: string; brokerTimezone?: string }>;
        if (Array.isArray(profiles)) {
          for (const p of profiles) {
            if (p?.name) metaapiMatchedServers.push(p.name);
          }
        }
      }
    } catch {
      // Fallback smoothly to curated MT5 broker/server catalog
    }
  }

  const brokers = cleanQuery
    ? MT5_BROKER_DIRECTORY.filter(
        (b) =>
          b.brokerName.toLowerCase().includes(cleanQuery) ||
          b.companyAliases.some((a) => a.toLowerCase().includes(cleanQuery)) ||
          b.servers.some((s) => s.toLowerCase().includes(cleanQuery))
      )
    : MT5_BROKER_DIRECTORY;

  return {
    brokers,
    metaapiMatchedServers: Array.from(new Set(metaapiMatchedServers)),
  };
}
