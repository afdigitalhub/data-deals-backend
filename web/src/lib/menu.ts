// The app menu as plain data (no React), so it can be tested: what customers, agents and visitors see, in order.
export type MenuIcon = 'home' | 'spin' | 'store' | 'mtn' | 'at' | 'telecel' | 'phone' | 'more' | 'gift' | 'trophy' | 'tag' | 'claim'
  | 'wallet' | 'list' | 'truck' | 'clock' | 'shield' | 'user' | 'help' | 'whatsapp' | 'team'
  | 'app' | 'bell' | 'call' | 'bolt' | 'adduser' | 'grad' | 'users' | 'msg' | 'ticket' | 'receipt' | 'verify';
export interface MenuItem { to: string; label: string; icon: MenuIcon; external?: boolean; soon?: boolean }
export interface MenuGroup { title: string; items: MenuItem[]; /** Closed until it is tapped. */ fold?: boolean }
export interface MenuViewer { signedIn: boolean; isAgent: boolean; isSubAgent?: boolean; whatsapp?: string | null; community?: boolean; shaizy?: boolean; express?: boolean; instant?: boolean; offers?: { spin: boolean; promo: boolean; free: boolean } }

/** Only what a customer can really use is in the menu. MTN Express shows only while it is on sale. ECG and Ghana Water go into MORE_SERVICES on the day they open. */
export const COMING_SOON: MenuItem[] = [];
/** Live now. */
export const MORE_SERVICES: MenuItem[] = [
  { to: '/mashup', label: 'MTN MashUp', icon: 'bolt' },
  { to: '/afa', label: 'AFA registration', icon: 'adduser' },
  { to: '/result-checkers', label: 'Result checkers', icon: 'grad' },
];

export function buildMenu(v: MenuViewer): MenuGroup[] {
  const wa = v.whatsapp ? `https://wa.me/${v.whatsapp.replace(/\D/g, '').replace(/^0/, '233')}` : null;
  const g: MenuGroup[] = [];
  // The everyday things first.
  g.push({ title: 'Main', items: [
    { to: v.signedIn ? '/account' : '/', label: v.signedIn ? 'Dashboard' : 'Home', icon: 'home' },
    { to: '/data-bundles', label: 'Buy data', icon: 'bolt' },
    { to: '/airtime', label: 'Buy airtime', icon: 'call' },
    ...(v.signedIn ? [{ to: '/account/orders', label: 'Orders', icon: 'list' as const }] : []),
    { to: '/track', label: 'Track an order', icon: 'truck' },
    ...(v.signedIn ? [{ to: '/account/transactions', label: 'Transactions', icon: 'receipt' as const }] : []),
    { to: '/agent', label: v.isAgent ? 'Agent store' : 'Become an agent', icon: 'store' },
    ...(v.isAgent && v.community !== false ? [{ to: '/agent/community', label: 'Community', icon: 'users' as const }] : []),
    { to: '/number-check', label: 'Verify numbers', icon: 'verify' },
    { to: '/support', label: 'Support', icon: 'help' },
  ] });
  if (v.isAgent) g.push({ title: 'My business', items: [
    { to: '/agent/products', label: 'Prices', icon: 'tag' },
    ...(v.isSubAgent ? [] : [{ to: '/agent/subagents', label: 'Resellers', icon: 'users' as const }]),
    { to: '/agent/customers', label: 'Customers', icon: 'users' },
    { to: '/agent/messages', label: 'Messages', icon: 'msg' },
    ...(v.offers?.free === false ? [] : [{ to: '/agent/free', label: 'Free data codes', icon: 'gift' as const }]),
    { to: '/agent/profit', label: 'Profit & withdrawals', icon: 'wallet' },
  ] });
  // The rest is one tap away, folded.
  g.push({ title: 'More services', fold: true, items: [...(v.express ? [{ to: '/express', label: 'MTN Express', icon: 'mtn' as const }] : []), ...(v.instant ? [{ to: '/instant', label: 'MTN Instant', icon: 'mtn' as const }] : []), ...MORE_SERVICES, ...COMING_SOON] });
  g.push({ title: 'Rewards', fold: true, items: [
    ...(v.offers?.spin === false ? [] : [{ to: '/rewards/spin', label: 'Spin & win', icon: 'spin' as const }]),
    { to: '/play', label: 'Data Run game', icon: 'trophy' },
    { to: '/rewards/refer', label: 'Refer & earn', icon: 'gift' },
    { to: '/rewards/leaderboard', label: 'Leaderboard', icon: 'trophy' },
    ...(v.offers?.promo === false ? [] : [{ to: '/rewards/promos', label: 'Promo codes', icon: 'ticket' as const }, { to: '/rewards/claim', label: 'Claim a code', icon: 'claim' as const }]),
  ] });
  g.push({ title: v.signedIn ? 'Account and help' : 'App and help', fold: true, items: [
    ...(v.signedIn ? [{ to: '/account/profile', label: 'Profile', icon: 'user' as const }, { to: '/account/security', label: 'Security & two-step', icon: 'shield' as const }] : []),
    { to: '/app', label: 'Get the app', icon: 'phone' },
    { to: '/notifications', label: 'Phone notifications', icon: 'bell' },
    ...(v.shaizy === false ? [] : [{ to: '/shaizy', label: 'Ask Shaizy', icon: 'msg' as const }]),
    ...(v.community === false || v.isAgent ? [] : [{ to: '/community', label: 'Agent community', icon: 'users' as const }]),
    ...(wa ? [{ to: wa, label: 'WhatsApp us', icon: 'whatsapp' as const, external: true }] : []),
  ] });
  return g;
}

/** The menu of an agent or reseller: the store first, then selling, then the rest folded. Nothing from the old menu is lost. */
export function agentMenu(v: MenuViewer): MenuGroup[] {
  const old = buildMenu({ ...v, isAgent: true }); const fold = (t: string) => old.find((g) => g.title === t)?.items ?? [];
  return [
    { title: 'My store', items: [
      { to: '/agent', label: 'Dashboard', icon: 'home' },
      { to: '/agent/orders', label: 'Orders', icon: 'list' },
      { to: '/agent/products', label: 'Products & prices', icon: 'tag' },
      { to: '/agent/customers', label: 'Customers', icon: 'users' },
      { to: '/agent/messages', label: 'Messages', icon: 'msg' },
      ...(v.isSubAgent ? [] : [{ to: '/agent/subagents', label: 'Resellers', icon: 'team' as const }]),
      { to: '/agent/profit', label: 'Profit & withdrawals', icon: 'wallet' },
      { to: '/agent/settings', label: 'Store settings', icon: 'store' },
    ] },
    { title: 'Buy and check', items: [
      { to: '/data-bundles', label: 'Buy data', icon: 'bolt' }, { to: '/airtime', label: 'Buy airtime', icon: 'call' },
      { to: '/result-checkers', label: 'Result checkers', icon: 'grad' }, { to: '/mashup', label: 'MTN MashUp', icon: 'bolt' }, { to: '/afa', label: 'AFA registration', icon: 'adduser' },
      ...(v.express ? [{ to: '/express', label: 'MTN Express', icon: 'bolt' as const }] : []),
      ...(v.instant ? [{ to: '/instant', label: 'MTN Instant', icon: 'bolt' as const }] : []),
      { to: '/track', label: 'Track an order', icon: 'truck' }, { to: '/number-check', label: 'Verify numbers', icon: 'verify' },
    ] },
    { title: 'Store tools', fold: true, items: [
      { to: '/agent/flyers', label: 'My flyers', icon: 'receipt' },
      ...(v.offers?.promo === false ? [] : [{ to: '/agent/promos', label: 'Store promo codes', icon: 'ticket' as const }]),
      ...(v.offers?.free === false ? [] : [{ to: '/agent/free', label: 'Free data codes', icon: 'gift' as const }]),
      ...(v.offers?.spin === false ? [] : [{ to: '/agent/spin', label: 'My spin wheel', icon: 'spin' as const }]),
      { to: '/agent/holds', label: 'Hold list', icon: 'clock' }, { to: '/agent/leaderboard', label: 'Best agents', icon: 'trophy' },
      ...(v.community === false ? [] : [{ to: '/agent/community', label: 'Community', icon: 'users' as const }]),
      { to: '/agent/sms-reply', label: 'SMS auto-reply', icon: 'msg' },
      { to: '/agent/app', label: 'Store app', icon: 'app' },
    ] },
    { title: 'My account', fold: true, items: [
      { to: '/account', label: 'Buying account', icon: 'user' }, { to: '/account/orders', label: 'My own orders', icon: 'list' }, { to: '/account/transactions', label: 'Transactions', icon: 'receipt' },
      ...fold('Account and help'),
    ] },
    { title: 'Rewards', fold: true, items: fold('Rewards') },
    { title: 'Help', items: [{ to: '/support', label: 'Support', icon: 'help' }] },
  ];
}

/** Quick actions on the dashboard hero. */
export function quickActions(v: { isAgent: boolean; onAgentPortal?: boolean; slug?: string | null }) {
  return [
    { to: '/account/deposit', label: 'Deposit', icon: 'deposit' },
    { to: v.onAgentPortal ? '/agent/orders' : '/account/orders', label: 'Orders', icon: 'list' },
    { to: '/account/transactions', label: 'Transactions', icon: 'receipt' },
    { to: '/bulk', label: 'Bulk', icon: 'stack' },
    v.isAgent
      ? (v.onAgentPortal && v.slug ? { to: `/store/${v.slug}`, label: 'My store', icon: 'store' } : { to: '/agent', label: 'Agent store', icon: 'store' })
      : { to: '/agent', label: 'Become an agent', icon: 'store' },
  ] as { to: string; label: string; icon: 'deposit' | 'list' | 'receipt' | 'stack' | 'store' }[];
}
