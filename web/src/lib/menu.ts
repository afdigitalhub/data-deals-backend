// The app menu as plain data (no React), so it can be tested: what customers, agents and visitors see, in order.
export type MenuIcon = 'home' | 'spin' | 'store' | 'mtn' | 'at' | 'telecel' | 'phone' | 'more' | 'gift' | 'trophy' | 'tag' | 'claim' | 'star'
  | 'wallet' | 'list' | 'truck' | 'clock' | 'shield' | 'user' | 'help' | 'whatsapp' | 'team'
  | 'app' | 'bell' | 'call' | 'bolt' | 'adduser' | 'grad' | 'users' | 'msg' | 'ticket' | 'receipt' | 'verify';
export interface MenuItem { to: string; label: string; icon: MenuIcon; external?: boolean; soon?: boolean }
export interface MenuGroup { title: string; items: MenuItem[] }
export interface MenuViewer { signedIn: boolean; isAgent: boolean; isSubAgent?: boolean; whatsapp?: string | null; airtime?: boolean; /** The extra services on sale now. */ services?: { mashup?: boolean; checker?: boolean }; points?: boolean; spin?: boolean; leaderboard?: boolean; community?: boolean; priceLock?: boolean; payLater?: boolean }

/** Nothing unfinished is shown to customers: a service joins MORE_SERVICES when it is on sale. */
export const COMING_SOON: MenuItem[] = [];
/** On sale. */
export const MORE_SERVICES: MenuItem[] = [
  { to: '/mashup', label: 'MTN MashUp', icon: 'bolt' },
  { to: '/afa', label: 'AFA registration', icon: 'adduser' },
  { to: '/result-checkers', label: 'Result checkers', icon: 'grad' },
];

/** Only what the supplier has on sale right now. AFA joins when a supplier for it is connected. */
export const servicesNow = (s?: { mashup?: boolean; checker?: boolean }): MenuItem[] => MORE_SERVICES.filter((i) => (i.to === '/mashup' && s?.mashup) || (i.to === '/result-checkers' && s?.checker));

export function buildMenu(v: MenuViewer): MenuGroup[] {
  const wa = v.whatsapp ? `https://wa.me/${v.whatsapp.replace(/\D/g, '').replace(/^0/, '233')}` : null;
  const g: MenuGroup[] = [];
  g.push({ title: 'Main', items: [
    { to: v.signedIn ? '/account' : '/', label: v.signedIn ? 'Dashboard' : 'Home', icon: 'home' },
    ...(v.spin === false ? [] : [{ to: '/rewards/spin', label: 'Spin & win', icon: 'spin' as const }]),
    { to: '/app', label: 'Get the app', icon: 'app' },
    { to: '/notifications', label: 'Phone notifications', icon: 'bell' },
    ...(v.community === false ? [] : [{ to: '/community', label: 'Agent community', icon: 'users' as const }]),
    ...(v.isAgent ? [{ to: '/agent', label: 'Agent store', icon: 'store' as const }] : []),
  ] });
  g.push({ title: 'Buy', items: [
    ...(v.isAgent ? [{ to: '/agent/buy', label: 'Buy at agent price', icon: 'tag' as const }] : []),
    { to: '/data-bundles?network=MTN', label: 'MTN data', icon: 'mtn' },
    { to: '/data-bundles?network=AT', label: 'AirtelTigo data', icon: 'at' },
    { to: '/data-bundles?network=TELECEL', label: 'Telecel data', icon: 'telecel' },
    ...(v.airtime === false ? [] : [{ to: '/airtime', label: 'Buy airtime', icon: 'call' as const }]),
    { to: '/cart', label: 'Cart (pay once for many)', icon: 'list' },
    ...(v.priceLock && !v.isAgent ? [{ to: '/price-lock', label: 'Price lock', icon: 'shield' as const }] : []),
    { to: '/data-calculator', label: 'Data calculator', icon: 'list' },
  ] });
  const more = servicesNow(v.services); if (more.length) g.push({ title: 'More services', items: more });
  if (v.isAgent) g.push({ title: 'My business', items: [
    { to: '/agent/products', label: 'Prices', icon: 'tag' },
    ...(v.isSubAgent ? [] : [{ to: '/agent/subagents', label: 'Sub agents', icon: 'users' as const }]),
    { to: '/agent/customers', label: 'Customers', icon: 'users' },
    { to: '/agent/messages', label: 'Messages', icon: 'msg' },
    { to: '/agent/free', label: 'Free data codes', icon: 'gift' },
    { to: '/agent/profit', label: 'Profit & withdrawals', icon: 'wallet' },
    { to: '/support', label: 'Support center', icon: 'help' },
  ] });
  g.push({ title: 'Rewards', items: [
    { to: '/rewards/refer', label: 'Refer & earn', icon: 'gift' },
    ...(v.points && !v.isAgent ? [{ to: '/rewards/points', label: 'My points', icon: 'star' as const }] : []),
    ...(v.leaderboard === false ? [] : [{ to: '/rewards/leaderboard', label: 'Leaderboard', icon: 'trophy' as const }]),
    { to: '/rewards/promos', label: 'Promo codes', icon: 'ticket' },
    { to: '/rewards/claim', label: 'Claim a code', icon: 'claim' },
  ] });
  g.push({ title: 'Money and orders', items: [
    ...(v.signedIn ? [{ to: '/account/transactions', label: 'Transactions', icon: 'receipt' as const }] : []),
    ...(v.payLater ? [{ to: '/account/pay-later', label: 'Pay later', icon: 'wallet' as const }] : []),
    { to: v.signedIn ? '/account/orders' : '/track', label: 'Orders', icon: 'list' },
    ...(v.signedIn ? [{ to: '/account/schedules', label: 'Scheduled orders', icon: 'clock' as const }] : []),
    { to: '/track', label: 'Track an order', icon: 'truck' },
    { to: '/number-check', label: 'Verify a number', icon: 'verify' },
    { to: '/live', label: 'Live deliveries', icon: 'clock' },
  ] });
  if (!v.isAgent) g.push({ title: 'Earn', items: [{ to: '/agent', label: 'Become an agent', icon: 'store' }] });
  if (v.signedIn) g.push({ title: 'Account', items: [
    { to: '/account/security', label: 'Security & two-step', icon: 'shield' },
    { to: '/account/profile', label: 'Profile', icon: 'user' },
  ] });
  g.push({ title: 'Help', items: [
    { to: '/support', label: 'Support', icon: 'help' },
    ...(wa ? [{ to: wa, label: 'WhatsApp us', icon: 'whatsapp' as const, external: true }] : []),
  ] });
  return g;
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
