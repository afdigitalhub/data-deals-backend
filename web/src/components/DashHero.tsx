// Dashboard for customers and agents: the greeting card with its buttons, "Place new order", and the quick actions.
import type { ReactNode } from 'react';
import { useApp } from '../lib/app-state';
import { Link } from '../lib/router';
import { FlyerSlider } from './FlyerSlider';
import { twiGreeting, isChristmas } from '../lib/greeting';
import { quickActions } from '../lib/menu';
import { IcArrow, IcBadgeCheck, IcBox, IcClock, IcDeposit, IcHeadset, IcList, IcReceipt, IcShield, IcStore } from './icons';
import { ArrowUpRight, Gift, Headphones, PhoneCall, Dices, Truck, UserPlus, Zap } from 'lucide-react';

const QA_ICON: Record<string, ReactNode> = { deposit: <IcDeposit />, list: <IcBox />, receipt: <IcReceipt />, stack: <IcList />, store: <IcStore /> };

/** The owner's own colour for each button icon. */
const QA_COLOR: Record<string, string> = { list: '#D9962B', receipt: '#E2683C', stack: '#2F80B7', store: '#8A4FB8' };

export function DashHero({ onAgentPortal = false }: { onAgentPortal?: boolean }) {
  const { user, agent, config } = useApp();
  const isAgent = !!agent && !['rejected', 'pending', 'pending_payment'].includes(agent.status);
  const g = twiGreeting(); const xmas = isChristmas();
  const online = !config?.maintenance?.enabled;
  const bn = config?.homepage?.banner;
  const inner = bn && (<>
    {bn.imageUrl && <img src={bn.imageUrl} alt={bn.title} />}
    {(bn.title || bn.text || bn.ctaLabel) && <div className="dh-flyer-text"><b>{bn.title}</b>{bn.text && <span>{bn.text}</span>}{bn.ctaLabel && <em>{bn.ctaLabel} <IcArrow width={16} height={16} /></em>}</div>}
  </>);
  const cls = `dh-flyer ${bn?.imageUrl ? 'has-img' : ''}`;
  return (
    <>
      <section className="hi" aria-label="Welcome">
        <h1>{g.twi}, {user?.fullName || ''}!</h1>
        <p>{xmas ? 'Afehyia pa! ' : ''}{g.en}. Welcome to {config?.brand?.shortName || 'AIG Data'}</p>
        <nav className="hi-acts" aria-label="Quick actions">
          {quickActions({ isAgent, onAgentPortal, slug: agent?.slug }).map((a) => <Link key={a.label} to={a.to} className={`hi-act${a.icon === 'deposit' ? ' is-main' : ''}`}><span className="hi-ic" style={{ ['--tc' as any]: QA_COLOR[a.icon] }}>{QA_ICON[a.icon]}</span>{a.label === 'Become an agent' ? 'Be a reseller' : a.label}</Link>)}
        </nav>
        {!online && <p className="hi-off" role="status">{config?.maintenance?.message || 'We will be back shortly.'}</p>}
        <div className="hi-foot">
          <span>{online ? <><i className="hi-dot" />Online</> : 'Closed for now'}</span><span><IcShield width={16} height={16} />Secure</span><span><IcClock width={16} height={16} />24/7</span>
          <Link to="/support" className="hi-help"><IcHeadset width={17} height={17} />Need help</Link>
        </div>
      </section>
      <FlyerSlider />
      {bn && inner ? (bn.ctaUrl ? (bn.ctaUrl.startsWith('/') ? <Link to={bn.ctaUrl} className={cls}>{inner}</Link> : <a href={bn.ctaUrl} className={cls} rel="noopener noreferrer" target="_blank">{inner}</a>) : <div className={cls}>{inner}</div>) : null}
    </>
  );
}

const NETS = [
  { code: 'MTN', name: 'MTN', short: 'MTN', cls: 'mtn' },
  { code: 'AT', name: 'AirtelTigo', short: 'AT', cls: 'at' },
  { code: 'TELECEL', name: 'Telecel', short: 'T', cls: 'telecel' },
];

/** Buying for yourself is always on the main shop, at the shop's own price and with the wallet, never at the price on your own store link. */
export function OrderTiles() {
  return (
    <section className="ot pnl" aria-labelledby="ot-h">
      <div className="dash-sec-head"><h2 id="ot-h">Place new order</h2><Link to="/data-bundles" className="link small">All bundles</Link></div>
      <div className="ot-grid">
        {NETS.map((n) => (
          <Link key={n.code} to={`/data-bundles?network=${n.code}`} className={`ot-tile ot-net-${n.cls}`}>
            <span className={`ot-mark net-${n.cls}`} aria-hidden="true">{n.short}</span><span className="ot-name">{n.name}</span>
          </Link>
        ))}
        <Link to="/result-checkers" className="ot-tile ot-check"><span className="ot-mark is-icon" aria-hidden="true"><IcBadgeCheck /></span><span className="ot-name">Checkers</span></Link>
      </div>
    </section>
  );
}

/** The other things people do, four in a row. What is in the greeting card is not repeated here. */
export function QuickTiles() {
  const { config } = useApp();
  const L = { size: 22, strokeWidth: 2 } as const;
  const items: [string, string, ReactNode][] = [
    ['/airtime', 'Airtime', <PhoneCall {...L} />], ['/mashup', 'MashUp', <Zap {...L} />], ['/afa', 'AFA', <UserPlus {...L} />], ['/track', 'Track', <Truck {...L} />],
    ...(config?.offers?.promo === false && config?.offers?.free === false ? [] : [['/rewards/promos', 'Free data', <Gift {...L} />] as [string, string, ReactNode]]),
    ...(config?.offers?.spin === false ? [] : [['/rewards/spin', 'Spin & win', <Dices {...L} />] as [string, string, ReactNode]]),
    ['/rewards/refer', 'Refer', <ArrowUpRight {...L} />], ['/support', 'Support', <Headphones {...L} />],
  ];
  const C: Record<string, string> = { '/airtime': '#14907F', '/mashup': '#D9962B', '/afa': '#8A4FB8', '/track': '#6E8F1F', '/rewards/promos': '#D8484F', '/rewards/spin': '#E8590C', '/rewards/refer': '#2F80B7', '/support': '#0B7285' };
  return (
    <section className="pnl" aria-labelledby="qt-h">
      <div className="dash-sec-head"><h2 id="qt-h">Quick actions</h2></div>
      <div className="agent-tools">{items.map(([to, t, icon]) => <Link key={to} to={to} className="agent-tool" style={{ ['--tc' as any]: C[to] }}><span className="agent-tool-ic" aria-hidden="true">{icon}</span><b>{t}</b></Link>)}</div>
    </section>
  );
}
