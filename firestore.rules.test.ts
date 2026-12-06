// Payload-First Security Test Specification for Firestore Rules
// Verifies that all 12 adversarial "Dirty Dozen" payloads are denied.

export interface DirtyDozenCase {
  id: number;
  name: string;
  path: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  auth: { uid: string; email: string; email_verified: boolean } | null;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_TESTS: DirtyDozenCase[] = [
  {
    id: 1,
    name: 'Self-Admin Registration',
    path: '/users/user_a',
    operation: 'create',
    auth: { uid: 'user_a', email: 'a@example.com', email_verified: true },
    payload: { uid: 'user_a', displayName: 'Alice', role: 'admin', subscriptionStatus: 'active', autoRenew: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Shadow Ghost Field on User Profile',
    path: '/users/user_a',
    operation: 'create',
    auth: { uid: 'user_a', email: 'a@example.com', email_verified: true },
    payload: { uid: 'user_a', displayName: 'Alice', role: 'trader', subscriptionStatus: 'pending_payment', autoRenew: true, isVerified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'Unverified Email Admin Spoof',
    path: '/cryptoWallets/w1',
    operation: 'create',
    auth: { uid: 'spoof', email: 'muokltd@gmail.com', email_verified: false },
    payload: { asset: 'USDT', network: 'TRC20', address: 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE', label: 'Spoof', isActive: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Cross-User PII Read',
    path: '/users/user_a/private/info',
    operation: 'get',
    auth: { uid: 'user_b', email: 'b@example.com', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'Non-Delegated Admin MT5 Read',
    path: '/mt5Accounts/acc_private',
    operation: 'get',
    auth: { uid: 'admin_uid', email: 'muokltd@gmail.com', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'Orphaned Bot Creation',
    path: '/botConfigs/bot_orphan',
    operation: 'create',
    auth: { uid: 'user_a', email: 'a@example.com', email_verified: true },
    payload: { userId: 'user_a', mt5AccountId: 'non_existent_acc', symbol: 'BTCUSDT', strategyId: 'vcp_breakout', isEnabled: true, isGlobal: false, riskPercent: 1.0, timeframe: '15m' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'Cross-Owner Bot Hijack',
    path: '/botConfigs/bot_hijack',
    operation: 'create',
    auth: { uid: 'user_b', email: 'b@example.com', email_verified: true },
    payload: { userId: 'user_b', mt5AccountId: 'acc_owned_by_a', symbol: 'EURUSD', strategyId: 'vcp_breakout', isEnabled: true, isGlobal: false, riskPercent: 1.0, timeframe: '15m' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'Client-Spoofed Confirmed Payment',
    path: '/cryptoPayments/pay_spoof',
    operation: 'create',
    auth: { uid: 'user_a', email: 'a@example.com', email_verified: true },
    payload: { userId: 'user_a', tierId: 'tier_monthly', asset: 'USDT', network: 'TRC20', amountUsd: 99, amountCrypto: 99, txHash: '0x1234567890abcdef', status: 'confirmed' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Terminal Payment State Tampering',
    path: '/cryptoPayments/pay_confirmed',
    operation: 'update',
    auth: { uid: 'user_a', email: 'a@example.com', email_verified: true },
    payload: { status: 'pending' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'ID Poisoning (>128 chars)',
    path: `/mt5Accounts/${'a'.repeat(200)}`,
    operation: 'create',
    auth: { uid: 'user_a', email: 'a@example.com', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Timestamp Forgery',
    path: '/mt5Accounts/acc_1',
    operation: 'create',
    auth: { uid: 'user_a', email: 'a@example.com', email_verified: true },
    payload: { userId: 'user_a', brokerName: 'IC Markets', server: 'Live01', login: '12345', bridgeMode: 'mt5_bridge', balance: 1000, equity: 1000, connectionStatus: 'connected', adminManagedGranted: false, updatedAt: '1999-01-01T00:00:00Z' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Blanket List Scraping on MT5 Accounts',
    path: '/mt5Accounts',
    operation: 'list',
    auth: { uid: 'user_b', email: 'b@example.com', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
];
