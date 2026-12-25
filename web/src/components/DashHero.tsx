// Dashboard hero for customers and agents: greeting, quick actions, trust row and help; then "Place new order" tiles.
import { useEffect, useState, type ReactNode } from 'react';
import { useApp } from '../lib/app-state';
import { Link } from '../lib/router';
import { FlyerSlider } from './FlyerSlider';
import { PeopleRotor, XMAS } from './PeopleRotor';
import { todaysPeople, ownPhotos } from '../lib/people';
import { twiGreeting, isChristmas } from '../lib/greeting';
import { COMING_SOON, MORE_SERVICES, quickActions } from '../lib/menu';
import { Modal } from './ui';
import { HeroTracker } from './HeroTracker';
import { IcArrow, IcBolt, IcBox, IcClock, IcDeposit, IcGift, IcHeadset, IcList, IcPhone, IcReceipt, IcShield, IcStore, IcTruck, IcUser } from './icons';
import { ArrowDownToLine, Boxes, Gift, Headphones, PackageSearch, ReceiptText, Store, Truck } from 'lucide-react';

// Real, professional glyphs (Lucide, the icon set many banking and fintech apps use), one calm colour per action.
const TILE = { size: 24, strokeWidth: 1.8 } as const;
const TILE_ICON: Record<string, ReactNode> = {
  deposit: <ArrowDownToLine {...TILE} />, list: <PackageSearch {...TILE} />, receipt: <ReceiptText {...TILE} />, stack: <Boxes {...TILE} />, store: <Store {...TILE} />,
  gift: <Gift {...TILE} />, support: <Headphones {...TILE} />, track: <Truck {...TILE} />,
};

const QA_ICON: Record<string, ReactNode> = { deposit: <IcDeposit />, list: <IcList />, receipt: <IcReceipt />, stack: <IcBox />, store: <IcStore /> };

const accraClock = () => { const p = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZone: 'Africa/Accra' }).formatToParts(new Date()); const g = (t: string) => p.find((x) => x.type === t)?.value ?? '00'; return { hm: `${g('hour')}:${g('minute')}`, s: g('second') }; };

export function DashHero({ onAgentPortal = false, tagline }: { onAgentPortal?: boolean; tagline?: string }) {
  const { user, agent, config } = useApp();
  const isAgent = !!agent && !['rejected', 'pending', 'pending_payment'].includes(agent.status);
  const g = twiGreeting();
  const first = (user?.fullName || '').split(' ')[0];
  const [clock, setClock] = useState(accraClock);
  useEffect(() => { const t = setInterval(() => setClock(accraClock()), 1000); return () => clearInterval(t); }, []);
  const online = !config?.maintenance?.enabled;
  const role = user?.role === 'owner' ? 'Owner' : user?.role === 'admin' ? 'Admin' : user?.role === 'support' ? 'Team' : isAgent ? 'Agent' : 'Member';
  const xmas = isChristmas();
  const actions = [
    ...quickActions({ isAgent, onAgentPortal, slug: agent?.slug }).map((a) => ({ ...a, k: a.icon, icon: TILE_ICON[a.icon] })),
    { to: '/rewards/promos', label: 'Free data', k: 'gift', icon: TILE_ICON.gift },
    { to: '/support', label: 'Support', k: 'support', icon: TILE_ICON.support },
    { to: '/track', label: 'Track', k: 'track', icon: TILE_ICON.track },
  ];
  return (
    <section className="dh" aria-label="Welcome">
      <div className={`dw${config?.homepage?.heroPhotosOff ? " dw-nophoto" : ""}`}>
        {!config?.homepage?.heroPhotosOff && <div className="dw-photo">
          <PeopleRotor people={config?.homepage?.heroPhotos?.length ? ownPhotos(config.homepage.heroPhotos) : xmas ? [...XMAS, ...todaysPeople()] : todaysPeople()} w={1000} h={760} priority />
          <span className="dw-role"><IcShield width={14} height={14} />{role}</span>
        </div>}
        <div className="dw-body">
          <p className="dw-kicker">{xmas ? `Afehyia pa · ${g.en}` : `${g.twi} · ${g.en}`}</p>
          <h1 className="dw-h">{xmas ? 'Merry Christmas' : g.en}<span className="cm">,</span> {first}.</h1>
          <p className="dw-p">{xmas ? 'Sending data home for the holidays? It takes seconds.' : tagline || 'Top up in seconds. Follow every order live.'}</p>
          <Link to="/data-bundles" className="dw-cta">{xmas ? 'Gift data' : 'Buy data'} <IcArrow width={18} height={18} /></Link>
        </div>
      </div>
      <FlyerSlider />
      {config?.homepage?.banner ? (() => { const bn = config.homepage!.banner!; const go = bn.ctaUrl; const inner = (<>
        {bn.imageUrl && <img src={bn.imageUrl} alt={bn.title} />}
        {(bn.title || bn.text || bn.ctaLabel) && <div className="dh-flyer-text"><b>{bn.title}</b>{bn.text && <span>{bn.text}</span>}{bn.ctaLabel && <em>{bn.ctaLabel} <IcArrow width={16} height={16} /></em>}</div>}
      </>);
        return go ? (go.startsWith('/') ? <Link to={go} className={`dh-flyer ${bn.imageUrl ? 'has-img' : ''}`}>{inner}</Link> : <a href={go} className={`dh-flyer ${bn.imageUrl ? 'has-img' : ''}`} rel="noopener noreferrer" target="_blank">{inner}</a>) : <div className={`dh-flyer ${bn.imageUrl ? 'has-img' : ''}`}>{inner}</div>; })() : null}
      <div className={`dh-status ${online ? 'on' : 'off'}`}>
        <div className="dh-status-top">
          <span className="dh-status-title"><i aria-hidden="true" />{online ? 'System online' : 'Under maintenance'}</span>
          <span className="dh-status-time"><em>24/7</em><b>{clock.hm}</b> {clock.s}</span>
        </div>
        <p>{online ? 'Orders are processing normally.' : (config?.maintenance?.message || 'We will be back shortly.')}</p>
        <div className="dh-status-chips"><span><IcBolt width={14} height={14} />Fast delivery</span><span><IcShield width={14} height={14} />Secure payments</span></div>
      </div>
      {/* Agents see the tracker on the main page, not in their own office. */}
      {!onAgentPortal && <HeroTracker inApp />}
      <nav className="dh-tiles" aria-label="Quick actions">
        {actions.slice(0, 8).map((a) => <Link key={a.label} to={a.to} className={`dh-tile t-${a.k}`}><span className="dh-tile-ic" aria-hidden="true">{a.icon}</span><span>{a.label}</span></Link>)}
      </nav>
    </section>
  );
}

const NETS = [
  { code: 'MTN', name: 'MTN', sub: 'Data bundles', short: 'MTN', cls: 'mtn' },
  { code: 'AT', name: 'AirtelTigo', sub: 'Data bundles', short: 'AT', cls: 'at' },
  { code: 'TELECEL', name: 'Telecel', sub: 'Data bundles', short: 'T', cls: 'telecel' },
];

export function OrderTiles({ store }: { store?: string | null }) {
  const [more, setMore] = useState(false);
  const q = store ? `&store=${encodeURIComponent(store)}` : '';
  return (
    <section className="ot" aria-labelledby="ot-h">
      <div className="dash-sec-head"><h2 id="ot-h">Place new order</h2><Link to="/data-bundles" className="link small">All bundles</Link></div>
      <div className="ot-grid">
        {NETS.map((n) => (
          <Link key={n.code} to={store ? `/store/${store}` : `/data-bundles?network=${n.code}${q}`} className={`ot-tile ot-net-${n.cls}`}>
            <span className={`ot-mark net-${n.cls}`} aria-hidden="true">{n.short}</span>
            <span className="ot-name">{n.name}</span><span className="ot-sub">{n.sub}</span>
          </Link>
        ))}
        <Link to="/airtime" className="ot-tile ot-airtime"><span className="ot-mark is-icon" aria-hidden="true"><IcPhone /></span><span className="ot-name">Airtime</span><span className="ot-sub">All networks</span></Link>
        <button type="button" className="ot-tile ot-more" onClick={() => setMore(true)}><span className="ot-mark is-icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" /></svg></span><span className="ot-name">More</span><span className="ot-sub">Other services</span></button>
      </div>
      {more && (
        <Modal title="More services" onClose={() => setMore(false)}>
          <ul className="more-list" style={{ listStyle: 'none', padding: 0, margin: '0 0 10px' }}>
            {MORE_SERVICES.map((s) => <li key={s.label}><Link to={s.to} className="drawer-item" onClick={() => setMore(false)}><span>{s.label}</span><IcArrow width={16} height={16} /></Link></li>)}
          </ul>
          <p className="small muted" style={{ margin: '0 0 6px' }}>On the way:</p>
          <ul className="soon-list">
            {COMING_SOON.map((s) => <li key={s.label} aria-disabled="true"><span>{s.label}</span><em>Coming soon</em></li>)}
          </ul>
        </Modal>
      )}
    </section>
  );
}
