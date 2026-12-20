// Dashboard hero for customers and agents: greeting, quick actions, trust row and help; then "Place new order" tiles.
import { useState, type ReactNode } from 'react';
import { useApp } from '../lib/app-state';
import { Link } from '../lib/router';
import { twiGreeting } from '../lib/greeting';
import { COMING_SOON, quickActions } from '../lib/menu';
import { Modal } from './ui';
import { IcBolt, IcBox, IcClock, IcDeposit, IcHeadset, IcList, IcPhone, IcReceipt, IcShield, IcStore } from './icons';

const QA_ICON: Record<string, ReactNode> = { deposit: <IcDeposit />, list: <IcList />, receipt: <IcReceipt />, stack: <IcBox />, store: <IcStore /> };

export function DashHero({ onAgentPortal = false, tagline }: { onAgentPortal?: boolean; tagline?: string }) {
  const { user, agent, config } = useApp();
  const isAgent = !!agent && !['rejected', 'pending', 'pending_payment'].includes(agent.status);
  const g = twiGreeting();
  const first = (user?.fullName || '').split(' ')[0];
  const wa = config?.business.whatsappNumber?.replace(/\D/g, '').replace(/^0/, '233');
  const actions = quickActions({ isAgent, onAgentPortal, slug: agent?.slug });
  return (
    <section className="dh" aria-label="Welcome">
      <div className="dh-top">
        <div className="dh-hello">
          <p className="dh-greet">{g.en}, {first}</p>
          <p className="dh-tag">{tagline || (isAgent ? 'Your store, your customers and your earnings in one place.' : 'Data and airtime for every network, delivered fast.')}</p>
        </div>
        <a className="dh-help" href={wa ? `https://wa.me/${wa}` : '/support'} target={wa ? '_blank' : undefined} rel="noopener"><IcHeadset width={16} height={16} />Need help?</a>
      </div>
      <nav className="dh-actions" aria-label="Quick actions">
        {actions.map((a) => <Link key={a.label} to={a.to} className="dh-act"><span className="dh-act-ic" aria-hidden="true">{QA_ICON[a.icon]}</span><span>{a.label}</span></Link>)}
      </nav>
      <ul className="dh-trust" aria-label="Why AIG Data">
        <li><IcBolt width={14} height={14} />Instant</li>
        <li><IcShield width={14} height={14} />Secure</li>
        <li><IcClock width={14} height={14} />24/7</li>
      </ul>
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
          <Link key={n.code} to={store ? `/store/${store}` : `/data-bundles?network=${n.code}${q}`} className="ot-tile">
            <span className={`ot-mark net-${n.cls}`} aria-hidden="true">{n.short}</span>
            <span className="ot-name">{n.name}</span><span className="ot-sub">{n.sub}</span>
          </Link>
        ))}
        <Link to="/airtime" className="ot-tile"><span className="ot-mark is-icon" aria-hidden="true"><IcPhone /></span><span className="ot-name">Airtime</span><span className="ot-sub">All networks</span></Link>
        <button type="button" className="ot-tile" onClick={() => setMore(true)}><span className="ot-mark is-icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" /></svg></span><span className="ot-name">More</span><span className="ot-sub">Other services</span></button>
      </div>
      {more && (
        <Modal title="More services" onClose={() => setMore(false)}>
          <p className="small muted" style={{ marginTop: 0 }}>These are on the way. We will switch them on as soon as each service is connected.</p>
          <ul className="soon-list">
            {COMING_SOON.map((s) => <li key={s.label} aria-disabled="true"><span>{s.label}</span><em>Coming soon</em></li>)}
          </ul>
        </Modal>
      )}
    </section>
  );
}
