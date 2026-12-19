import { ChatWidget } from './ChatWidget';
import { ClaimFab } from './Claim';
import { InstallBanner } from './InstallBanner';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, navigate, useLocation } from '../lib/router';
import { useApp } from '../lib/app-state';
import { Logo } from './ui';
import { IcChat, IcGift, IcHeadset, IcHome, IcList, IcLogout, IcMenu, IcPhone, IcReceipt, IcSpin, IcTag, IcTrophy, IcSettings, IcStore, IcTruck, IcUser, IcWallet, IcWhatsApp, IcWifi, IcX, IcClock } from './icons';

const NAV = [
  { to: '/data-bundles', label: 'Buy data' },
  { to: '/airtime', label: 'Airtime' },
  { to: '/rates', label: 'Prices' },
  { to: '/track', label: 'Track order' },
  { to: '/agent', label: 'Become an agent' },
  { to: '/support', label: 'Support' },
];

type DrawerItem = { to: string; label: string; icon: ReactNode; external?: boolean; soon?: boolean };

/** The app menu: one list, grouped, used by the phone drawer. */
function useMenu(): { title: string; items: DrawerItem[] }[] {
  const { user, agent, config } = useApp();
  const wa = config?.business.whatsappNumber?.replace(/\D/g, '');
  const isAgent = !!agent && agent.status !== 'rejected';
  const groups: { title: string; items: DrawerItem[] }[] = [
    { title: 'Main', items: [{ to: user ? '/account' : '/', label: user ? 'Dashboard' : 'Home', icon: <IcHome /> }] },
    { title: 'Buy data', items: [
      { to: '/data-bundles?network=MTN', label: 'MTN', icon: <NetDot code="MTN" /> },
      { to: '/data-bundles?network=AT', label: 'AirtelTigo', icon: <NetDot code="AT" /> },
      { to: '/data-bundles?network=TELECEL', label: 'Telecel', icon: <NetDot code="TELECEL" /> },
      { to: '/airtime', label: 'Airtime', icon: <IcPhone /> },
    ] },
    { title: 'Money and orders', items: [
      ...(user ? [{ to: '/account/transactions', label: 'Wallet & transactions', icon: <IcWallet /> }] : []),
      { to: user ? '/account/orders' : '/track', label: 'Orders', icon: <IcList /> },
      { to: '/track', label: 'Track an order', icon: <IcTruck /> },
      { to: '/hold-list', label: 'Is my number on hold?', icon: <IcClock /> },
    ] },
    { title: 'Rewards', items: [
      { to: '/rewards/refer', label: 'Refer & earn', icon: <IcGift /> },
      { to: '/rewards/spin', label: 'Spin & win', icon: <IcSpin /> },
      { to: '/rewards/claim', label: 'Claim a code', icon: <IcGift /> },
      { to: '/rewards/promos', label: 'Promo codes', icon: <IcTag /> },
      { to: '/rewards/leaderboard', label: 'Top buyers', icon: <IcTrophy /> },
    ] },
    { title: 'Earn', items: [
      { to: '/agent', label: isAgent ? 'My agent store' : 'Become an agent', icon: <IcStore /> },
    ] },
    { title: 'Help', items: [
      { to: '/support', label: 'Support', icon: <IcHeadset /> },
      ...(wa ? [{ to: `https://wa.me/${wa}`, label: 'WhatsApp us', icon: <IcWhatsApp />, external: true }] : []),
    ] },
  ];
  if (user) groups.push({ title: 'Account', items: [{ to: '/account/profile', label: 'Settings', icon: <IcSettings /> }] });
  return groups;
}

function NetDot({ code }: { code: string }) {
  return <span className={`net-dot net-dot-${code.toLowerCase()}`} aria-hidden="true">{code === 'TELECEL' ? 'T' : code}</span>;
}

export function Header({ onYellow = false }: { onYellow?: boolean }) {
  const { path } = useLocation();
  const { user, config, logout } = useApp();
  const [open, setOpen] = useState(false);
  const menu = useMenu();
  useEffect(() => setOpen(false), [path]);
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('keydown', k);
    const prev = document.body.style.overflow; document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', k); document.body.style.overflow = prev; };
  }, [open]);
  const isStaff = user && user.role !== 'customer';
  return (
    <>
      {config?.maintenance.enabled && <div className="banner">{config.maintenance.message}</div>}
      {config?.notice?.enabled && !config.maintenance.enabled && <div className="banner notice" role="status">{config.notice.message}</div>}
      {config?.payments.enabled && config.payments.testMode && <div className="banner test">Test mode: payments on this site are not real yet.</div>}
      <header className="site-header app-header on-yellow" data-home={onYellow || undefined}>
        <div className="container inner">
          <button className="icon-btn drawer-btn" aria-label="Open menu" aria-expanded={open} onClick={() => setOpen(true)}><IcMenu /></button>
          <Logo />
          <nav className="nav" aria-label="Main">
            {NAV.map((n) => <Link key={n.to} to={n.to} className={path === n.to ? 'active' : ''}>{n.label}</Link>)}
          </nav>
          <div className="header-actions">
            {user ? (
              <>
                {isStaff && <Link to="/admin" className="btn btn-outline btn-sm desktop-only">Admin</Link>}
                <Link to="/account" className="btn btn-dark desktop-only">Dashboard</Link>
                <Link to="/account" className="avatar-btn mobile-only" aria-label="My dashboard">{(user.fullName || '?').trim().charAt(0).toUpperCase()}</Link>
              </>
            ) : (
              <>
                <Link to="/login" className="btn btn-ghost hdr-login">Log in</Link>
                <Link to="/register" className="btn btn-dark desktop-only">Sign up</Link>
              </>
            )}
          </div>
        </div>
      </header>
      {open && (
        <div className="drawer-wrap" role="dialog" aria-modal="true" aria-label="Menu">
          <div className="drawer-backdrop" onClick={() => setOpen(false)} />
          <nav className="drawer" aria-label="App menu">
            <div className="drawer-head">
              <Logo light />
              <button className="icon-btn drawer-close" aria-label="Close menu" onClick={() => setOpen(false)}><IcX /></button>
            </div>
            {user ? (
              <Link to="/account" className="drawer-user">
                <span className="drawer-av" aria-hidden="true">{(user.fullName || '?').trim().charAt(0).toUpperCase()}</span>
                <span className="drawer-user-text"><b>{user.fullName}</b><span>{user.email}</span></span>
              </Link>
            ) : (
              <div className="drawer-auth">
                <Link to="/register" className="btn btn-yellow">Create account</Link>
                <Link to="/login" className="btn btn-on-dark">Log in</Link>
              </div>
            )}
            <div className="drawer-body">
              {menu.map((g) => (
                <div key={g.title} className="drawer-group">
                  <div className="drawer-label">{g.title}</div>
                  {g.items.map((i) => i.external
                    ? <a key={i.label} href={i.to} target="_blank" rel="noopener" className="drawer-item">{i.icon}<span>{i.label}</span></a>
                    : i.soon
                      ? <span key={i.label} className="drawer-item is-soon" aria-disabled="true">{i.icon}<span>{i.label}</span><em>Soon</em></span>
                      : <Link key={i.label} to={i.to} className={`drawer-item ${path === i.to && !i.to.includes('?') ? 'active' : ''}`}>{i.icon}<span>{i.label}</span></Link>)}
                  {g.title === 'Account' && <button className="drawer-item" onClick={async () => { await logout(); setOpen(false); navigate('/'); }}><IcLogout /><span>Log out</span></button>}
                </div>
              ))}
              {isStaff && <div className="drawer-group"><div className="drawer-label">Team</div><Link to="/admin" className="drawer-item"><IcSettings /><span>Admin dashboard</span></Link></div>}
            </div>
          </nav>
        </div>
      )}
    </>
  );
}

export function Footer() {
  const { config } = useApp();
  const b = config?.business;
  return (
    <footer className="site-footer">
      <div className="container">
        <div className="footer-cols">
          <div>
            <Logo light />
            <p className="small" style={{ marginTop: 12, maxWidth: '34ch', color: '#B9BBC0' }}>Data bundles and airtime for MTN, AirtelTigo and Telecel. Pay with Mobile Money or card.</p>
            {(b?.supportEmail || b?.supportPhone || b?.whatsappNumber) && (
              <ul className="small" style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 6 }}>
                {b?.supportPhone && <li>Call: <a href={`tel:${b.supportPhone.replace(/\s/g, '')}`}>{b.supportPhone}</a></li>}
                {b?.whatsappNumber && <li>WhatsApp: <a href={`https://wa.me/${b.whatsappNumber.replace(/\D/g, '')}`} target="_blank" rel="noopener">Chat with us</a></li>}
                {CHANNEL_URL && <li>Updates: <a href={CHANNEL_URL} target="_blank" rel="noopener">Follow our WhatsApp channel</a></li>}
                {b?.supportEmail && <li>Email: <a href={`mailto:${b.supportEmail}`}>{b.supportEmail}</a></li>}
              </ul>
            )}
          </div>
          <div>
            <h4>Buy</h4>
            <ul><li><Link to="/data-bundles">Data bundles</Link></li><li><Link to="/airtime">Airtime</Link></li><li><Link to="/rates">Prices</Link></li><li><Link to="/agent">Become an agent</Link></li></ul>
          </div>
          <div>
            <h4>Help</h4>
            <ul><li><Link to="/support">Support & FAQs</Link></li><li><Link to="/support#contact">Report a problem</Link></li><li><Link to="/contact">Contact</Link></li><li><Link to="/track">Track an order</Link></li><li><Link to="/hold-list">Hold list</Link></li></ul>
          </div>
          <div>
            <h4>Company</h4>
            <ul><li><Link to="/about">About</Link></li><li><Link to="/terms">Terms</Link></li><li><Link to="/privacy">Privacy</Link></li><li><Link to="/refund-policy">Refund policy</Link></li></ul>
          </div>
        </div>
        <div className="small" style={{ borderTop: '1px solid #2A2C31', marginTop: 32, paddingTop: 18, color: '#8E9197' }}>
          © {new Date().getFullYear()} {b?.name || 'AIG Data Solution'}. MTN, Telecel and AT are trademarks of their respective owners. AIG Data Solution is an independent reseller and is not affiliated with any network.
        </div>
      </div>
    </footer>
  );
}

export function BottomNav() {
  const { path } = useLocation();
  const { user } = useApp();
  const items = [
    { to: user ? '/account' : '/', label: 'Home', icon: <IcHome />, on: (p: string) => p === '/' || p === '/account' },
    { to: '/data-bundles', label: 'Buy', icon: <IcWifi />, on: (p: string) => p.startsWith('/data-bundles') || p.startsWith('/airtime') || p.startsWith('/checkout') },
    { to: user ? '/account/orders' : '/track', label: 'Orders', icon: <IcList />, on: (p: string) => p.startsWith('/account/orders') || p.startsWith('/track') || p.startsWith('/order/') },
    { to: user ? '/account/transactions' : '/login?next=/account/transactions', label: 'Wallet', icon: <IcWallet />, on: (p: string) => p.startsWith('/account/transactions') || p.startsWith('/account/deposit') },
    { to: user ? '/account/profile' : '/login', label: 'Account', icon: <IcUser />, on: (p: string) => p.startsWith('/account/profile') || p === '/login' || p === '/register' },
  ];
  return (
    <nav className="bottom-nav" aria-label="Quick navigation">
      {items.map((i) => <Link key={i.label} to={i.to} className={i.on(path) ? 'active' : ''} aria-current={i.on(path) ? 'page' : undefined}><span className="dot">{i.icon}</span>{i.label}</Link>)}
    </nav>
  );
}

export function SiteLayout({ children, onYellow = false }: { children: ReactNode; onYellow?: boolean }) {
  return (
    <div className="has-bottom-nav">
      <Header onYellow={onYellow} />
      <main id="main">{children}</main>
      <Footer />
      <InstallBanner />
      <ClaimFab />
      <ChatWidget />
      <BottomNav />
    </div>
  );
}

/** AIG Data Solution WhatsApp channel link. Empty until the owner creates one: the bar, card and footer link stay hidden. */
export const CHANNEL_URL: string = '';

/** Invites a buyer to follow the AIG Data Solution WhatsApp channel, where delivery delays and network notices are posted. */
export function ChannelCard({ waiting = false }: { waiting?: boolean }) {
  if (!CHANNEL_URL) return null;
  return (
    <a className="channel-card" href={CHANNEL_URL} target="_blank" rel="noopener">
      <span className="channel-ic" aria-hidden="true"><svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor"><path d="M12 2a10 10 0 0 0-8.600 15.100L2 22l5-1.300A10 10 0 1 0 12 2Zm5.300 14.100c-.200.600-1.300 1.200-1.800 1.200-.500.100-1 .200-3.300-.700-2.800-1.100-4.500-3.900-4.700-4.100-.100-.200-1.100-1.500-1.100-2.900s.700-2 1-2.300c.200-.300.500-.300.700-.300h.500c.200 0 .400 0 .600.500l.800 2c.100.200.100.400 0 .500l-.400.600-.300.300c-.100.200-.300.300-.100.600.100.300.700 1.100 1.400 1.800 1 .900 1.800 1.100 2 1.300.300.100.400.100.600-.100l.800-1c.200-.300.400-.200.600-.100l1.900.900c.300.100.500.200.500.300.100.100.100.600-.100 1.200Z" /></svg></span>
      <span className="channel-copy"><b>Follow AIG Data Solution on WhatsApp</b><span>{waiting ? 'If a network is slow, we post it there first. Follow so you always know.' : 'Network delays, new bundles and offers are posted there first.'}</span></span>
      <span className="channel-go">Follow</span>
    </a>
  );
}

export function WhatsAppLink({ children, text }: { children?: ReactNode; text?: string }) {
  const { config } = useApp();
  const n = config?.business.whatsappNumber;
  if (!n) return null;
  return <a className="btn btn-light" href={`https://wa.me/${n.replace(/\D/g, '')}${text ? `?text=${encodeURIComponent(text)}` : ''}`} target="_blank" rel="noopener"><IcChat width={18} height={18} />{children || 'WhatsApp us'}</a>;
}

export function goLogin(next?: string) { navigate(`/login${next ? `?next=${encodeURIComponent(next)}` : ''}`); }
