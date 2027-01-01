import { ChatWidget } from './ChatWidget';
import { AnnouncementPopup } from './Announcements';
import { ClaimFab } from './Claim';
import { ChannelFab } from './ChannelFab';
import { ShareFab } from './ShareFab';
import { getStoreJoin } from '../lib/storejoin';
import { useStoreBrand, useAppColor, type StoreBrand } from '../lib/storebrand';
import { InstallBanner } from './InstallBanner';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, navigate, useLocation } from '../lib/router';
import { useApp } from '../lib/app-state';
import { Logo, NetText } from './ui';
import { House, Dices, Store, Smartphone, Clock, Gift, Trophy, Tag, BadgeCheck, Wallet, PackageSearch, Truck, ShieldCheck, UserRound, Headphones, MessageCircle, Users, BellRing, PhoneCall, Zap, UserPlus, GraduationCap, MessageSquare, Ticket, ReceiptText, ScanSearch } from 'lucide-react';
import { buildMenu, type MenuIcon } from '../lib/menu';
import { AgentMenu } from './AgentMenu';
import { IcArrow, IcChat, IcGift, IcHeadset, IcHome, IcList, IcLogout, IcMenu, IcPhone, IcReceipt, IcSpin, IcTag, IcTrophy, IcSettings, IcStore, IcTruck, IcUser, IcWallet, IcWhatsApp, IcWifi, IcX, IcClock, IcShield } from './icons';

const NAV = [
  { to: '/data-bundles', label: 'Buy data' },
  { to: '/airtime', label: 'Airtime' },
  { to: '/rates', label: 'Prices' },
  { to: '/track', label: 'Track order' },
  { to: '/agent', label: 'Become an agent' },
  { to: '/support', label: 'Support' },
];

type DrawerItem = { to: string; label: string; icon: ReactNode; external?: boolean; soon?: boolean };

const L = { size: 20, strokeWidth: 2.2, absoluteStrokeWidth: false, 'aria-hidden': true } as const;
const MENU_ICON: Record<MenuIcon, ReactNode> = {
  home: <House {...L} />, spin: <Dices {...L} />, store: <Store {...L} />, mtn: <NetDot code="MTN" />, at: <NetDot code="AT" />, telecel: <NetDot code="TELECEL" />,
  phone: <Smartphone {...L} />, more: <Clock {...L} />, gift: <Gift {...L} />, trophy: <Trophy {...L} />, tag: <Tag {...L} />, claim: <BadgeCheck {...L} />, wallet: <Wallet {...L} />, list: <PackageSearch {...L} />,
  truck: <Truck {...L} />, clock: <Clock {...L} />, shield: <ShieldCheck {...L} />, user: <UserRound {...L} />, help: <Headphones {...L} />, whatsapp: <MessageCircle {...L} />, team: <Users {...L} />,
  app: <Smartphone {...L} />, bell: <BellRing {...L} />, call: <PhoneCall {...L} />, bolt: <Zap {...L} />, adduser: <UserPlus {...L} />, grad: <GraduationCap {...L} />, users: <Users {...L} />, msg: <MessageSquare {...L} />, ticket: <Ticket {...L} />, receipt: <ReceiptText {...L} />, verify: <ScanSearch {...L} />,
};

/** The app menu (phone drawer), built from lib/menu so customers, agents and visitors see the right items. */
function useMenu(): { title: string; fold?: boolean; items: DrawerItem[] }[] {
  const { user, agent, config, agentPhone } = useApp();
  const isAgent = !!agent && !['rejected', 'pending', 'pending_payment'].includes(agent.status);
  return buildMenu({ signedIn: !!user, isAgent, isSubAgent: !!agent?.isSubAgent, whatsapp: config?.business.whatsappNumber, community: config?.communityOn !== false, shaizy: config?.shaizyOn !== false, express: !!config?.expressOn, instant: !!config?.instantOn, offers: config?.offers }).map((g) => ({
    title: g.title, fold: g.fold, items: g.items.map((i) => ({ ...i, label: !user && agentPhone && i.label === 'Become an agent' ? 'Agent login' : i.label, icon: MENU_ICON[i.icon] })),
  }));
}

/** The owner's own colour for each menu icon. Same item = same colour every time. */
const TONES = ['green', 'gold', 'blue', 'violet', 'rose', 'teal', 'orange'] as const;
const TONE_BY_LABEL: Record<string, (typeof TONES)[number]> = {
  Dashboard: 'green', Home: 'green', 'Buy data': 'gold', 'Ask Shaizy': 'gold', 'Spin & win': 'rose', 'Get the app': 'blue', 'Get app': 'blue', 'Phone notifications': 'orange', 'Buy airtime': 'teal',
  'MTN MashUp': 'gold', 'MTN Express': 'orange', 'MTN Instant': 'green', 'AFA registration': 'violet', 'Result checkers': 'blue', 'Agent store': 'violet', Prices: 'gold', 'Resellers': 'teal', Customers: 'blue', Messages: 'green',
  'Free data codes': 'rose', 'Profit & withdrawals': 'green', 'Refer & earn': 'rose', Leaderboard: 'gold', 'Data Run game': 'violet', 'Promo codes': 'orange', 'Claim a code': 'violet',
  Transactions: 'orange', Orders: 'blue', 'Track an order': 'teal', 'Verify numbers': 'blue', 'Become an agent': 'violet', 'Agent login': 'violet', 'Security & two-step': 'green', Profile: 'blue', Support: 'rose', 'WhatsApp us': 'green',
  'Products & prices': 'gold', 'Store settings': 'orange', 'My flyers': 'rose', 'Store promo codes': 'orange', 'My spin wheel': 'violet', 'Hold list': 'teal', 'Best agents': 'gold', 'Store app': 'blue', 'Buying account': 'green', 'My own orders': 'blue',
  Community: 'orange', 'Agent community': 'orange', 'Buy for many numbers': 'violet',
};
const toneOf = (to: string, label: string) => TONE_BY_LABEL[label] ?? TONES[[...(to + label)].reduce((a, c) => a + c.charCodeAt(0), 0) % TONES.length];
const IconTile = ({ to, label, children }: { to: string; label: string; children: ReactNode }) => <span className="di-ic" data-tone={toneOf(to, label)}>{children}</span>;

function NetDot({ code }: { code: string }) {
  return <span className={`net-dot net-dot-${code.toLowerCase()}`} aria-hidden="true">{code === 'TELECEL' ? 'T' : code}</span>;
}

import { ThemeToggle } from './ThemeToggle';
import { TextSize } from './TextSize';

/** The store's own mark in the header: its logo (or first letter) and its name. No AIG Data wording. */
function StoreMark({ brand, light = false }: { brand: StoreBrand; light?: boolean }) {
  return (
    <Link to={`/store/${brand.slug}`} className="logo store-logo" style={light ? { color: '#fff' } : undefined} aria-label={`${brand.name} home`}>
      {brand.name ? (brand.logo ? <span className="store-logo-badge"><img src={brand.logo} alt="" className="store-logo-img" /></span> : <span className="store-logo-letter" aria-hidden="true">{brand.name.trim().charAt(0).toUpperCase() || 'S'}</span>) : null}
      <span className="store-logo-name">{brand.name}</span>
    </Link>
  );
}

/** What a visitor of a store link sees in the menu: buying and services only. No logins, accounts or other pages. */
function storeMenu(b: StoreBrand): { title: string; items: DrawerItem[] }[] {
  const q = `?store=${encodeURIComponent(b.slug)}`;
  const wa = b.whatsapp ? `https://wa.me/233${String(b.whatsapp).replace(/\D/g, '').replace(/^233/, '').replace(/^0/, '')}` : null;
  return [
    { title: 'Shop', items: [
      { to: `/store/${b.slug}`, label: 'Buy data', icon: <IcWifi /> },
      { to: `/store/${b.slug}/bulk`, label: 'Buy for many numbers', icon: <IcList /> },
      { to: `/store/${b.slug}/numbers`, label: 'Verify numbers', icon: MENU_ICON.verify },
      { to: `/track${q}`, label: 'Track an order', icon: <IcTruck /> },
    ] },
    { title: 'App', items: [{ to: `/app${q}`, label: 'Get app', icon: <IcPhone /> }] },
    { title: 'Packages', items: [
      { to: `/afa${q}`, label: 'AFA registration', icon: <IcUser /> },
      { to: `/result-checkers${q}`, label: 'Result checkers', icon: <IcList /> },
      { to: `/mashup${q}`, label: 'MTN MashUp', icon: <NetDot code="MTN" /> },
    ] },
    // Only a main agent's store link recruits; a reseller's store link has no such item.
    ...(b.joinSlug ? [{ title: 'Earn', items: [{ to: `/join/${b.joinSlug}`, label: 'Create account to sell with us', icon: <IcUser /> }] }] : []),
    ...(wa ? [{ title: 'Help', items: [{ to: wa, label: `Chat with ${b.name}`, icon: <IcWhatsApp />, external: true }] }] : []),
  ];
}

export function Header({ onYellow = false }: { onYellow?: boolean }) {
  const { path } = useLocation();
  const { user, config, logout, agent, agentPhone } = useApp();
  const mine = agent && agent.status !== 'rejected' ? 'My store' : !user && agentPhone ? 'Agent login' : null;
  const [open, setOpen] = useState(false);
  const menu = useMenu();
  const brand = useStoreBrand();
  useAppColor(brand?.color);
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
          {brand ? <StoreMark brand={brand} /> : <Logo />}
          {!brand && <nav className="nav" aria-label="Main">
            {NAV.map((n) => <Link key={n.to} to={n.to} className={path === n.to ? 'active' : ''}>{n.to === '/agent' && mine ? mine : n.label}</Link>)}
          </nav>}
          <div className="header-actions">
            <ThemeToggle />
            {brand ? null : user ? (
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
      {open && !brand && user && agent && !agent.lapsed && !['rejected', 'pending', 'pending_payment'].includes(agent.status) ? <AgentMenu icons={MENU_ICON} tone={toneOf} path={path} staff={!!isStaff} onClose={() => setOpen(false)} /> : open && (
        <div className="drawer-wrap" role="dialog" aria-modal="true" aria-label="Menu">
          <div className="drawer-backdrop" onClick={() => setOpen(false)} />
          <nav className="drawer" aria-label="App menu">
            <div className="drawer-head">
              {brand ? <StoreMark brand={brand} light /> : <Logo light />}
              <button className="icon-btn drawer-close" aria-label="Close menu" onClick={() => setOpen(false)}><IcX /></button>
            </div>
            {brand ? null : user ? (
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
            <TextSize className="in-drawer" />
            <div className="drawer-body">
              {brand && storeMenu(brand).map((g) => (
                <div key={g.title} className="drawer-group">
                  <div className="drawer-label">{g.title}</div>
                  {g.items.map((i) => i.external
                    ? <a key={i.label} href={i.to} target="_blank" rel="noopener" className="drawer-item"><IconTile to={i.to} label={i.label}>{i.icon}</IconTile><span><NetText>{i.label}</NetText></span></a>
                    : <Link key={i.label} to={i.to} className={`drawer-item ${path === i.to.split('?')[0] ? 'active' : ''}`}><IconTile to={i.to} label={i.label}>{i.icon}</IconTile><span><NetText>{i.label}</NetText></span></Link>)}
                </div>
              ))}
              {!brand && path.startsWith('/store/') && getStoreJoin() && (
                <div className="drawer-group">
                  <div className="drawer-label">Sell with us</div>
                  <Link to={`/join/${getStoreJoin()}`} className="drawer-item"><IcStore /><span>Become a reseller</span></Link>
                  <Link to="/login?next=/agent" className="drawer-item"><IcUser /><span>Reseller login</span></Link>
                </div>
              )}
              {!brand && menu.map((g) => { const Tag = g.fold ? 'details' : 'div'; return (
                <Tag key={g.title} className={`drawer-group${g.fold ? ' is-fold' : ''}`} {...(g.fold && g.items.some((i) => i.to.split('?')[0] === path) ? { open: true } : {})}>
                  {g.fold ? <summary className="drawer-label">{g.title}<IcArrow width={16} height={16} /></summary> : g.title === 'Main' ? null : <div className="drawer-label">{g.title}</div>}
                  {g.items.map((i) => i.external
                    ? <a key={i.label} href={i.to} target="_blank" rel="noopener" className="drawer-item"><IconTile to={i.to} label={i.label}>{i.icon}</IconTile><span><NetText>{i.label}</NetText></span></a>
                    : i.soon
                      ? <span key={i.label} className="drawer-item is-soon" aria-disabled="true"><IconTile to={i.to} label={i.label}>{i.icon}</IconTile><span><NetText>{i.label}</NetText></span><em>Soon</em></span>
                      : <Link key={i.label} to={i.to} className={`drawer-item ${path === i.to && !i.to.includes('?') ? 'active' : ''}`}><IconTile to={i.to} label={i.label}>{i.icon}</IconTile><span><NetText>{i.label}</NetText></span></Link>)}
                </Tag>
              ); })}
              {!brand && user && <div className="drawer-group"><button className="drawer-item" onClick={async () => { await logout(); setOpen(false); navigate('/'); }}><IcLogout /><span>Log out</span></button></div>}
              {!brand && isStaff && <div className="drawer-group"><div className="drawer-label">Team</div><Link to="/admin" className="drawer-item"><IcSettings /><span>Admin dashboard</span></Link></div>}
            </div>
          </nav>
        </div>
      )}
    </>
  );
}

export function Footer() {
  const { config, agent, user, agentPhone } = useApp();
  const { path } = useLocation();
  const join = path.startsWith('/store/') ? getStoreJoin() : null;
  const agentLink = join ? { to: `/join/${join}`, label: 'Become a reseller' } : { to: '/agent', label: agent && agent.status !== 'rejected' ? 'My agent dashboard' : !user && agentPhone ? 'Agent login' : 'Become an agent' };
  const b = config?.business;
  return (
    <footer className="site-footer">
      <div className="container">
        <div className="footer-cols">
          <div>
            <Logo />
            <p className="small" style={{ marginTop: 12, maxWidth: '34ch' }}>Data and airtime for MTN, AirtelTigo and Telecel.</p>
            {(b?.supportEmail || b?.supportPhone || b?.whatsappNumber || b?.whatsappChannel) && (
              <ul className="small" style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 6 }}>
                {b?.supportPhone && <li>Call: <a href={`tel:${b.supportPhone.replace(/\s/g, '')}`}>{b.supportPhone}</a></li>}
                {b?.whatsappNumber && <li>WhatsApp: <a href={`https://wa.me/${b.whatsappNumber.replace(/\D/g, '')}`} target="_blank" rel="noopener">Chat with us</a></li>}
                {b?.whatsappChannel && !window.location.pathname.startsWith('/store/') && <li>Updates: <a href={b.whatsappChannel} target="_blank" rel="noopener">Follow our WhatsApp channel</a></li>}
                {b?.supportEmail && <li>Email: <a href={`mailto:${b.supportEmail}`}>{b.supportEmail}</a></li>}
              </ul>
            )}
          </div>
          <div>
            <h4>Buy</h4>
            <ul><li><Link to="/data-bundles">Data bundles</Link></li><li><Link to="/airtime">Airtime</Link></li><li><Link to="/rates">Prices</Link></li><li><Link to={agentLink.to}>{agentLink.label}</Link></li></ul>
          </div>
          <div>
            <h4>Help</h4>
            <ul>{config?.shaizyOn !== false && <li><Link to="/shaizy">Ask Shaizy</Link></li>}<li><Link to="/support">Support & FAQs</Link></li><li><Link to="/support#contact">Report a problem</Link></li><li><Link to="/contact">Contact</Link></li><li><Link to="/app">Get the app (iPhone and Android)</Link></li><li><Link to="/track">Track an order</Link></li><li><Link to="/hold-list">Hold list</Link></li></ul>
          </div>
          <div>
            <h4>Company</h4>
            <ul><li><Link to="/about">About</Link></li>{config?.communityOn !== false && <li><Link to="/community">Agent community</Link></li>}<li><Link to="/terms">Terms</Link></li><li><Link to="/privacy">Privacy</Link></li><li><Link to="/refund-policy">Refund policy</Link></li></ul>
          </div>
        </div>
        <TextSize className="in-footer" />
        <div className="small" style={{ borderTop: '1px solid var(--line)', marginTop: 32, paddingTop: 18 }}>
          © {new Date().getFullYear()} {b?.name || 'AIG Data Solution'}. MTN, Telecel and AT are trademarks of their respective owners. AIG Data Solution is an independent reseller and is not affiliated with any network.
        </div>
      </div>
    </footer>
  );
}

export function BottomNav() {
  const { path } = useLocation();
  const { user } = useApp();
  const brand = useStoreBrand();
  if (brand) {
    const q = `?store=${encodeURIComponent(brand.slug)}`;
    const si = [
      { to: `/store/${brand.slug}`, label: 'Buy', icon: <IcWifi />, on: path.startsWith('/store/') || path.startsWith('/checkout') },
      { to: `/track${q}`, label: 'Track', icon: <IcTruck />, on: path.startsWith('/track') },
      { to: `/afa${q}`, label: 'AFA', icon: <IcUser />, on: path.startsWith('/afa') },
      { to: `/result-checkers${q}`, label: 'Results', icon: <IcList />, on: path.startsWith('/result-checkers') },
    ];
    return <nav className="bottom-nav" style={{ gridTemplateColumns: 'repeat(4, 1fr)' }} aria-label="Store navigation">{si.map((i) => <Link key={i.label} to={i.to} className={i.on ? 'active' : ''} aria-current={i.on ? 'page' : undefined}><span className="dot">{i.icon}</span>{i.label}</Link>)}</nav>;
  }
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
  const brand = useStoreBrand();
  return (
    <div className="has-bottom-nav">
      <Header onYellow={onYellow} />
      {!brand && <GroupBanner />}
      {!brand && <WelcomeStrip />}
      <main id="main">{children}</main>
      {brand ? <footer className="store-foot tiny muted">{brand.name} · Pay safely with Mobile Money or card</footer> : <Footer />}
      {!brand && <InstallBanner />}
      {!brand && <AnnouncementPopup />}
      <ClaimFab />
      <ChannelFab />
      <ShareFab />
      {!brand && <ChatWidget />}
      <BottomNav />
    </div>
  );
}

/** AIG Data Solution WhatsApp channel link. Empty until the owner creates one: the bar, card and footer link stay hidden. */

/** Invites a buyer to follow the AIG Data Solution WhatsApp channel, where delivery delays and network notices are posted. */
export function ChannelCard({ waiting = false, url: own, name }: { waiting?: boolean; url?: string | null; name?: string }) {
  const { config, agent } = useApp();
  // Resellers never see the AIG Data channel. A store order shows the store's own group (or nothing).
  const url = own !== undefined ? own : agent?.isSubAgent ? null : config?.business.whatsappChannel;
  if (!url) return null;
  return (
    <a className="channel-card" href={url} target="_blank" rel="noopener">
      <span className="channel-ic" aria-hidden="true"><svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor"><path d="M12 2a10 10 0 0 0-8.600 15.100L2 22l5-1.300A10 10 0 1 0 12 2Zm5.300 14.100c-.200.600-1.300 1.200-1.800 1.200-.500.100-1 .200-3.300-.700-2.800-1.100-4.500-3.900-4.700-4.100-.100-.200-1.100-1.500-1.100-2.900s.700-2 1-2.300c.200-.300.500-.300.700-.300h.500c.200 0 .400 0 .600.500l.800 2c.100.200.100.400 0 .500l-.400.600-.300.300c-.100.200-.300.300-.100.600.100.300.700 1.100 1.400 1.800 1 .900 1.800 1.100 2 1.300.300.100.400.100.600-.100l.800-1c.200-.300.400-.200.600-.100l1.900.900c.300.100.500.200.500.300.100.100.100.600-.100 1.200Z" /></svg></span>
      <span className="channel-copy"><b>{name ? `Join ${name} on WhatsApp` : 'Join our WhatsApp channel'}</b><span>{name ? 'Get updates, offers and help from your store owner.' : waiting ? 'If a network is slow, we post it there first. Join so you always know.' : 'Join for more updates: new bundles, offers and network news.'}</span></span>
      <span className="channel-go">Join</span>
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

export const WELCOME_FONTS: Record<string, string> = {
  normal: 'inherit', bold: 'inherit', serif: 'Georgia, "Times New Roman", serif',
  script: '"Segoe Script", "Brush Script MT", cursive', round: '"Trebuchet MS", "Arial Rounded MT Bold", sans-serif',
};
export function welcomeStyle(w: { bg: string; color: string; font: string }) {
  return { background: w.bg, color: w.color, fontFamily: WELCOME_FONTS[w.font] || 'inherit', fontWeight: w.font === 'bold' || w.font === 'round' ? 800 : 600 } as const;
}
/** The owner's own welcome line (Admin → Site & brand → Home page). */
function WelcomeStrip() {
  const { config } = useApp();
  const { path } = useLocation();
  const w = config?.homepage?.welcome;
  if (!w || ['/admin', '/office', '/checkout', '/order/', '/store/', '/login', '/register'].some((p) => path.startsWith(p))) return null;
  return <div className="welcome-strip" role="status" style={welcomeStyle(w)}>{w.text}</div>;
}

/** Shown to people who arrived through a group link: their purchases count for that group. */
function GroupBanner() {
  let name: string | null = null;
  try { name = localStorage.getItem('dd_grpname'); } catch { /* private mode */ }
  const { path } = useLocation();
  if (!name || path.startsWith('/store/') || path.startsWith('/admin') || path.startsWith('/office')) return null;
  return <div className="group-banner" role="status">Welcome, {name}! Your purchases count for your group.</div>;
}
