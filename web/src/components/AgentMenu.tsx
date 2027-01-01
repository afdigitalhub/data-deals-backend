// The menu of an agent or reseller: the store card on top, simple lines in the middle, and the money they can take out always in view.
import { useEffect, useState, type ReactNode } from 'react';
import { get } from '../lib/api';
import { useApp } from '../lib/app-state';
import { ghs } from '../lib/format';
import { agentMenu, type MenuIcon } from '../lib/menu';
import { Link, navigate } from '../lib/router';
import { IcArrow, IcLogout, IcSettings, IcStore, IcX } from './icons';
import { TextSize } from './TextSize';
import { CopyButton, Logo } from './ui';

/** The shield and bars of the AIG Data logo, drawn as quiet lines behind the store name. */
const StoreMotif = () => (
  <svg className="am-motif" viewBox="0 0 200 220" fill="none" aria-hidden="true">
    <path d="M100 8 184 38v66c0 52-34 88-84 108C50 192 16 156 16 104V38Z" stroke="currentColor" strokeWidth="2.5" />
    <path d="M100 26 168 50v54c0 42-27 71-68 88-41-17-68-46-68-88V50Z" stroke="currentColor" strokeWidth="1.25" />
    <g fill="currentColor"><rect x="60" y="112" width="14" height="28" rx="3" /><rect x="82" y="98" width="14" height="42" rx="3" /><rect x="104" y="82" width="14" height="58" rx="3" /><rect x="126" y="64" width="14" height="76" rx="3" /></g>
  </svg>
);

export function AgentMenu({ icons, tone, path, staff, onClose }: { icons: Record<MenuIcon, ReactNode>; tone: (to: string, label: string) => string; path: string; staff: boolean; onClose: () => void }) {
  const { user, agent, config, logout } = useApp();
  const [money, setMoney] = useState<{ availableMinor: number; minWithdrawalMinor: number } | null>(null); const [bad, setBad] = useState(false);
  // The same balance the withdrawal itself is checked against, read fresh every time the menu opens.
  useEffect(() => { let on = true; get('/api/agent/withdrawals').then((r) => { if (on) setMoney(r); }).catch(() => { if (on) setBad(true); }); return () => { on = false; }; }, []);
  if (!user || !agent) return null;
  const groups = agentMenu({ signedIn: true, isAgent: true, isSubAgent: agent.isSubAgent, whatsapp: config?.business.whatsappNumber, community: config?.communityOn !== false, shaizy: config?.shaizyOn !== false, express: !!config?.expressOn, instant: !!config?.instantOn, offers: config?.offers });
  const open = !agent.closedReason; const min = money?.minWithdrawalMinor ?? 0;
  const tile = (i: { to: string; label: string; icon: MenuIcon }) => <span className="di-ic" data-tone={tone(i.to, i.label)} aria-hidden="true">{icons[i.icon]}</span>;
  const row = (i: { to: string; label: string; icon: MenuIcon; external?: boolean }) => i.external
    ? <a key={i.label} href={i.to} target="_blank" rel="noopener" className="am-i">{tile(i)}<span>{i.label}</span></a>
    : <Link key={i.label} to={i.to} className={`am-i${path === i.to ? ' on' : ''}`} aria-current={path === i.to ? 'page' : undefined}>{tile(i)}<span>{i.label}</span></Link>;
  return (
    <div className="drawer-wrap" role="dialog" aria-modal="true" aria-label="Menu">
      <div className="drawer-backdrop" onClick={onClose} />
      <nav className="drawer am" aria-label="Store menu">
        <div className="drawer-head"><Logo light /><button className="icon-btn drawer-close" aria-label="Close menu" onClick={onClose}><IcX /></button></div>
        <div className="am-body">
          <section className="am-store">
            <StoreMotif />
            <span className="am-k">{agent.isSubAgent ? 'Your store (reseller)' : 'Your store'}</span><b>{agent.storeName || 'My store'}</b>
            <span className={`am-open${open ? '' : ' is-shut'}`}><i aria-hidden="true" />{open ? 'Open' : 'Closed'}</span>
            {agent.slug && <div className="am-acts"><Link to={`/store/${agent.slug}`}><IcStore width={17} height={17} aria-hidden="true" />View store</Link><CopyButton text={`${location.origin}/store/${agent.slug}`} label="Copy link" /></div>}
          </section>
          {groups.map((g) => { const Tag = g.fold ? 'details' : 'div'; return (
            <Tag key={g.title} className={`am-g${g.fold ? ' is-fold' : ''}`} {...(g.fold && g.items.some((i) => i.to === path) ? { open: true } : {})}>
              {g.fold ? <summary>{g.title}<IcArrow width={16} height={16} aria-hidden="true" /></summary> : g.title === 'My store' || g.title === 'Help' ? null : <h3>{g.title}</h3>}
              {g.items.map(row)}
            </Tag>); })}
          {staff && <Link to="/admin" className="am-i"><IcSettings />{' '}<span>Admin dashboard</span></Link>}
          <TextSize className="in-drawer" />
        </div>
        <div className="am-foot">
          <div className="am-bal"><div><span>Available balance</span><b>{money ? ghs(Math.max(0, money.availableMinor)) : bad ? 'Not loaded' : '…'}</b></div><Link to="/agent/withdraw">Withdraw</Link></div>
          {money && min > 0 && money.availableMinor < min && <p>You can withdraw from {ghs(min)}.</p>}
          <div className="am-me"><span className="am-av" aria-hidden="true">{(user.fullName || '?').trim().charAt(0).toUpperCase()}</span><span className="am-who"><b>{user.fullName}</b><span>{user.email}</span></span>
            <button type="button" aria-label="Log out" title="Log out" onClick={async () => { await logout(); onClose(); navigate('/'); }}><IcLogout /></button></div>
        </div>
      </nav>
    </div>
  );
}
