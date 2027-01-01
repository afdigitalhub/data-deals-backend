// Founder / CEO command center: the landing page of the admin for the owner and admins.
// Money at a glance with comparison, charts (hand-built SVG), live activity, who is online, health and quick actions.
// Support staff get the same page without money: health, activity (no amounts) and people.
import { DayBox } from '../components/DayBox';
import { RecordBox } from './RecordBox';
import { MoneyBox } from './MoneyBox';
import { WaitingOrders } from './WaitingOrders';
import { BirthdayToday } from './birthdays';
import { GiftInbox } from './gifts';
import { RefundInbox } from './power';
import { TopAgents } from './TopAgents';
import { PeopleRotor, OFFICE, XMAS } from '../components/PeopleRotor';
import { isChristmas } from '../lib/greeting';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { get, post, put, safeStorage } from '../lib/api';
import { useApp } from '../lib/app-state';
import { NETWORK_META, dataSize } from '../lib/format';
import { Link, usePageTitle } from '../lib/router';
import { Alert, Loading, Spinner, errMsg } from '../components/ui';
import { Burst } from '../components/Burst';
import { IcAlert, IcArrow, IcBell, IcCart, IcCheckCircle, IcClock, IcDeposit, IcFile, IcLock, IcPlug, IcRefund, IcSearch, IcSettings, IcShare, IcSpin, IcStore, IcTag, IcTruck, IcUser, IcWallet } from '../components/icons';

type Range = 'today' | 'yesterday' | 'week' | 'month' | 'custom';
const RANGES: [Range, ReactNode][] = [['today', 'Today'], ['yesterday', 'Yesterday'], ['week', <><span className="cc-long">This week</span><span className="cc-short">Week</span></>], ['month', <><span className="cc-long">This month</span><span className="cc-short">Month</span></>], ['custom', 'Custom']];

// ---------- formatting ----------
const cedi = (minor: number) => (minor / 100).toLocaleString('en-GH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (minor: number | null | undefined) => (minor === null || minor === undefined ? '—' : `${minor < 0 ? '−' : ''}GHS ${cedi(Math.abs(minor))}`);
const compact = (minor: number) => {
  const v = Math.abs(minor) / 100;
  const s = v >= 1_000_000 ? `${+(v / 1_000_000).toFixed(1)}m` : v >= 1000 ? `${+(v / 1000).toFixed(1)}k` : `${Math.round(v)}`;
  return `${minor < 0 ? '−' : ''}${s}`;
};
const int = (n: number) => n.toLocaleString('en-GH');
const gbText = (mb: number) => (mb >= 1024 ? `${+(mb / 1024).toFixed(mb >= 10240 ? 0 : 1)} GB` : `${mb} MB`);

/** "just now", "1 minute ago", "3 weeks ago". */
export function relTime(d: string | Date | null, now = Date.now()): string {
  if (!d) return 'never';
  const s = Math.max(0, Math.round((now - new Date(d).getTime()) / 1000));
  if (s < 45) return 'just now';
  const units: [number, string][] = [[60, 'minute'], [3600, 'hour'], [86400, 'day'], [604800, 'week'], [2629800, 'month'], [31557600, 'year']];
  let pick = units[0];
  for (const u of units) if (s >= u[0]) pick = u;
  const n = Math.max(1, Math.floor(s / pick[0]));
  if (pick[1] === 'day' && n === 1) return 'yesterday';
  return `${n} ${pick[1]}${n === 1 ? '' : 's'} ago`;
}
const exact = (d: string | Date) => new Date(d).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });

function useNow(ms = 15_000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = window.setInterval(() => setNow(Date.now()), ms); return () => clearInterval(t); }, [ms]);
  return now;
}
function greeting(d = new Date()) { const h = d.getHours(); return h < 4 ? 'Good night' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; }

// ---------- a small surprise: today's delivery milestones ----------
const MILESTONES = [10, 25, 50, 100, 150, 200, 300, 500, 1000];
function Milestone({ delivered, name }: { delivered: number; name: string }) {
  const [hit, setHit] = useState<number | null>(null);
  useEffect(() => {
    const top = [...MILESTONES].reverse().find((m) => delivered >= m);
    if (!top) return;
    const key = `aig-milestone-${new Date().toISOString().slice(0, 10)}`;
    let seen = 0;
    try { seen = Number(safeStorage().get(key) || 0); } catch { /* ignore */ }
    if (top <= seen) return;
    try { safeStorage().set(key, String(top)); } catch { /* ignore */ }
    setHit(top);
    const t = window.setTimeout(() => setHit(null), 14_000);
    return () => clearTimeout(t);
  }, [delivered]);
  if (!hit) return null;
  return (
    <div className="cc-milestone" role="status" onClick={() => setHit(null)}>
      <div className="status-icon ok celebrate"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg><Burst /></div>
      <div><b>{hit} orders delivered today</b><span>Well done{name ? `, ${name}` : ''}. Your customers are getting what they paid for.</span></div>
    </div>
  );
}

// ---------- small parts ----------
function Delta({ v, invert = false, label }: { v: number | null | undefined; invert?: boolean; label: string }) {
  if (v === undefined) return null;
  if (v === null) return <span className="cc-delta is-flat" title={label}>No earlier figure to compare</span>;
  if (v === 0) return <span className="cc-delta is-flat">No change <em>{label}</em></span>;
  const up = v > 0; const good = invert ? !up : up;
  return (
    <span className={`cc-delta ${good ? 'is-good' : 'is-bad'}`}>
      <b><span aria-hidden="true">{up ? '▲' : '▼'}</span> {Math.abs(v).toLocaleString('en-GH', { maximumFractionDigits: 1 })}%</b>
      <span className="sr-only">{up ? 'up' : 'down'}</span> <em>{label}</em>
    </span>
  );
}

function Info({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="cc-info" onMouseLeave={() => setOpen(false)}>
      <button type="button" aria-label="What this means" aria-expanded={open} onClick={() => setOpen(!open)} onMouseEnter={() => setOpen(true)}>
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><circle cx="8" cy="8" r="7" fill="none" stroke="currentColor" strokeWidth="1.4" /><path d="M8 7v4.2M8 4.6v.1" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
      </button>
      {open && <span className="cc-tip" role="tooltip">{text}</span>}
    </span>
  );
}

function Tile({ label, value, delta, foot, info, tone, children }: { label: string; value: ReactNode; delta?: ReactNode; foot?: ReactNode; info?: string; tone?: 'brand' | 'warn'; children?: ReactNode }) {
  return (
    <div className={`cc-tile ${tone ? `is-${tone}` : ''}`}>
      <div className="cc-tile-top"><span className="cc-tile-label">{label}</span>{info && <Info text={info} />}</div>
      <div className="cc-tile-value">{value}</div>
      {delta}
      {foot && <div className="cc-tile-foot">{foot}</div>}
      {children}
    </div>
  );
}

function Card({ title, sub, action, children, className = '' }: { title: string; sub?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`cc-card ${className}`}>
      <header className="cc-card-head"><div><h2>{title}</h2>{sub && <p>{sub}</p>}</div>{action}</header>
      {children}
    </section>
  );
}

// ---------- charts ----------
function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(600);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(260, Math.round(e.contentRect.width))));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

function niceStep(v: number) {
  if (v <= 0) return 25;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const m = v / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p;
}
function niceMax(v: number) {
  if (v <= 0) return 100;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const m = v / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p;
}

function SalesChart({ series, bucket }: { series: { at: string; salesMinor: number; profitMinor: number; orders: number }[]; bucket: 'hour' | 'day' }) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const h = 232; const padL = 48; const padR = 12; const padT = 12; const padB = 28;
  // One even step for the whole axis, so every label is a round number (also when profit dips below zero).
  const top = Math.max(...series.map((s) => Math.max(s.salesMinor, s.profitMinor)), 0);
  const min = Math.min(0, ...series.map((s) => s.profitMinor));
  const step = niceStep((top - min) / 4 || 2500);
  const lo = min < 0 ? -Math.ceil(-min / step) * step : 0;
  const max = Math.max(lo + step, Math.ceil(top / step) * step);
  const n = series.length;
  const x = (i: number) => padL + (n <= 1 ? (w - padL - padR) / 2 : (i * (w - padL - padR)) / (n - 1));
  const y = (v: number) => padT + ((max - v) * (h - padT - padB)) / (max - lo || 1);
  const line = (k: 'salesMinor' | 'profitMinor') => series.map((s, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(s[k]).toFixed(1)}`).join(' ');
  const area = n ? `${line('salesMinor')} L${x(n - 1).toFixed(1)},${y(0).toFixed(1)} L${x(0).toFixed(1)},${y(0).toFixed(1)} Z` : '';
  const ticks: number[] = []; for (let t = lo; t <= max + 1; t += step) ticks.push(t);
  const fmtX = (s: string) => { const d = new Date(s); return bucket === 'hour' ? `${String(d.getUTCHours()).padStart(2, '0')}:00` : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }); };
  const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor((w - padL) / 64))));
  const hv = hover !== null ? series[hover] : null;
  const total = series.reduce((a, s) => a + s.salesMinor, 0);
  return (
    <div className="cc-chart" ref={ref}>
      {total === 0 ? <div className="cc-empty">No sales in this period yet.</div> : (
        <svg width={w} height={h} role="img" aria-label="Sales and profit over time"
          onMouseLeave={() => setHover(null)}
          onMouseMove={(e) => { const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect(); const px = e.clientX - r.left; const i = Math.round(((px - padL) / (w - padL - padR)) * (n - 1)); setHover(Math.min(n - 1, Math.max(0, i))); }}>
          {ticks.map((t, i) => <g key={i}><line x1={padL} x2={w - padR} y1={y(t)} y2={y(t)} className={t === 0 ? 'cc-axis0' : 'cc-grid'} /><text x={padL - 8} y={y(t) + 4} textAnchor="end" className="cc-ylab">{compact(t)}</text></g>)}
          {series.map((s, i) => (i % every === 0 ? <text key={i} x={x(i)} y={h - 8} textAnchor="middle" className="cc-xlab">{fmtX(s.at)}</text> : null))}
          <path d={area} className="cc-area" />
          <path d={line('salesMinor')} className="cc-line-sales" />
          <path d={line('profitMinor')} className="cc-line-profit" />
          {hv && hover !== null && <g>
            <line x1={x(hover)} x2={x(hover)} y1={padT} y2={h - padB} className="cc-cross" />
            <circle cx={x(hover)} cy={y(hv.salesMinor)} r="4" className="cc-dot-sales" />
            <circle cx={x(hover)} cy={y(hv.profitMinor)} r="4" className="cc-dot-profit" />
          </g>}
        </svg>
      )}
      {hv && hover !== null && (
        <div className="cc-hover" style={{ left: Math.min(Math.max(x(hover) - 80, 0), w - 170) }}>
          <b>{bucket === 'hour' ? `${fmtX(hv.at)}–${String((new Date(hv.at).getUTCHours() + 1) % 24).padStart(2, '0')}:00` : new Date(hv.at).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })}</b>
          <span><i className="sw-sales" />Sales <em>{money(hv.salesMinor)}</em></span>
          <span><i className="sw-profit" />Profit <em>{money(hv.profitMinor)}</em></span>
          <span><i className="sw-none" />Orders <em>{hv.orders}</em></span>
        </div>
      )}
    </div>
  );
}

function Bars({ rows, fmt, accent }: { rows: { key: string; label: ReactNode; value: number; note?: ReactNode; highlight?: boolean }[]; fmt: (v: number) => string; accent?: 'gold' }) {
  const max = Math.max(...rows.map((r) => r.value), 1);
  if (!rows.length) return <div className="cc-empty">Nothing in this period yet.</div>;
  return (
    <ol className="cc-bars">
      {rows.map((r) => (
        <li key={r.key} className={r.highlight ? 'is-hl' : ''}>
          <div className="cc-bar-top"><span className="cc-bar-label">{r.label}</span><b>{fmt(r.value)}</b></div>
          <div className="cc-bar"><i className={accent === 'gold' ? 'gold' : ''} style={{ width: `${Math.max(2, (r.value / max) * 100)}%` }} /></div>
          {r.note && <div className="cc-bar-note">{r.note}</div>}
        </li>
      ))}
    </ol>
  );
}

const Net = ({ code }: { code: string }) => <span className="cc-net"><i style={{ background: NETWORK_META[code]?.color || '#999' }} />{NETWORK_META[code]?.name || code}</span>;

// ---------- live feed ----------
const FEED_FILTERS: { key: string; label: string; types: string[]; money?: boolean }[] = [
  { key: 'all', label: 'All', types: [] },
  { key: 'orders', label: 'Orders', types: ['order_paid', 'delivered'] },
  { key: 'problems', label: 'Failed & refunds', types: ['failed', 'refund'] },
  { key: 'wallet', label: 'Top-ups', types: ['topup'] },
  { key: 'agents', label: 'Agents', types: ['agent_signup', 'sub_fee', 'withdrawal'] },
  { key: 'rewards', label: 'Rewards', types: ['promo_claim', 'spin_win'] },
  { key: 'admin', label: 'Team actions', types: ['admin_action'], money: true },
];
const FEED_ICON: Record<string, { icon: ReactNode; tone: string }> = {
  order_paid: { icon: <IcCart />, tone: 'gold' }, delivered: { icon: <IcCheckCircle />, tone: 'green' }, failed: { icon: <IcAlert />, tone: 'red' },
  refund: { icon: <IcRefund />, tone: 'red' }, topup: { icon: <IcDeposit />, tone: 'green' }, withdrawal: { icon: <IcWallet />, tone: 'neutral' },
  agent_signup: { icon: <IcStore />, tone: 'green' }, sub_fee: { icon: <IcShare />, tone: 'gold' }, promo_claim: { icon: <IcTag />, tone: 'gold' },
  spin_win: { icon: <IcSpin />, tone: 'gold' }, admin_action: { icon: <IcSettings />, tone: 'neutral' },
};

function FeedTime({ at, now }: { at: string; now: number }) {
  const [show, setShow] = useState(false);
  return <button type="button" className="cc-time" title={exact(at)} onClick={(e) => { e.preventDefault(); e.stopPropagation(); setShow(!show); }}><time dateTime={at}>{show ? exact(at) : relTime(at, now)}</time></button>;
}

function Feed({ money: canMoney, reveal, compactList = false }: { money: boolean; reveal: boolean; compactList?: boolean }) {
  const [filter, setFilter] = useState('all');
  const [items, setItems] = useState<any[] | null>(null);
  const [older, setOlder] = useState<any[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const seen = useRef<Set<string>>(new Set());
  const now = useNow(10_000);
  const f = FEED_FILTERS.find((x) => x.key === filter)!;
  const qs = `types=${f.types.join(',')}&limit=40${reveal ? '&reveal=1' : ''}`;
  useEffect(() => {
    let off = false; seen.current = new Set(); setItems(null); setOlder([]); setNext(null);
    const load = async (first: boolean) => {
      if (!first && document.visibilityState !== 'visible') return;
      try {
        const r = await get(`/api/admin/command/feed?${qs}`);
        if (off) return;
        const nu = new Set<string>();
        if (!first) for (const it of r.items) if (!seen.current.has(it.key)) nu.add(it.key);
        r.items.forEach((it: any) => seen.current.add(it.key));
        setItems(r.items); setErr(null);
        if (first) setNext(r.next);
        if (nu.size) { setFresh(nu); window.setTimeout(() => setFresh(new Set()), 4000); }
      } catch (e) { if (!off) setErr(errMsg(e)); }
    };
    load(true);
    const t = window.setInterval(() => load(false), 10_000);
    return () => { off = true; clearInterval(t); };
  }, [qs]);
  const more = async () => {
    if (!next) return; setBusy(true);
    try { const r = await get(`/api/admin/command/feed?${qs}&before=${encodeURIComponent(next)}`); setOlder((o) => [...o, ...r.items]); setNext(r.next); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  const all = [...(items || []), ...older.filter((o) => !(items || []).some((i) => i.key === o.key))];
  const shown = compactList ? all.slice(0, 12) : all;
  return (
    <Card title="Live activity" className="cc-feed" sub={<span className="cc-live"><i aria-hidden="true" />Updates every 10 seconds</span>}>
      <div className="cc-chips" role="group" aria-label="Filter activity">
        {FEED_FILTERS.filter((x) => canMoney || !x.money).map((x) => <button key={x.key} type="button" className={filter === x.key ? 'active' : ''} aria-pressed={filter === x.key} onClick={() => setFilter(x.key)}>{x.label}</button>)}
      </div>
      {err && <Alert>{err}</Alert>}
      {items === null ? <Loading /> : shown.length === 0 ? <div className="cc-empty">Nothing here yet.</div> : (
        <ol className="cc-feed-list">
          {shown.map((it) => {
            const ic = FEED_ICON[it.type] || FEED_ICON.admin_action;
            const meta = [it.phone, it.network ? NETWORK_META[it.network]?.name : null, it.detail].filter(Boolean).join(' · ');
            const body = (
              <>
                <span className={`cc-feed-ic tone-${ic.tone}`} aria-hidden="true">{ic.icon}</span>
                <span className="cc-feed-main"><b>{it.title}</b>{meta && <span className="cc-feed-meta">{meta}</span>}</span>
                <span className="cc-feed-side">{it.amountMinor !== null && <b className={it.type === 'refund' || it.type === 'withdrawal' ? 'out' : ''}>{money(it.amountMinor)}</b>}<FeedTime at={it.at} now={now} /></span>
              </>
            );
            return <li key={it.key} className={fresh.has(it.key) ? 'is-new' : ''}>{it.link ? <Link to={it.link} className="cc-feed-row">{body}</Link> : <div className="cc-feed-row">{body}</div>}</li>;
          })}
        </ol>
      )}
      {!compactList && next && <button type="button" className="btn btn-light btn-sm btn-block" style={{ marginTop: 10 }} disabled={busy} onClick={more}>{busy ? <Spinner /> : 'Show older activity'}</button>}
    </Card>
  );
}

// ---------- people ----------
const KINDS: [string, string][] = [['all', 'Everyone'], ['customer', 'Customers'], ['agent', 'Agents'], ['subagent', 'Sub-Agents'], ['staff', 'Staff']];
const KIND_LABEL: Record<string, string> = { customer: 'Customer', agent: 'Agent', subagent: 'Sub-Agent', staff: 'Staff' };

function People({ reveal }: { reveal: boolean }) {
  const [kind, setKind] = useState('all');
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<'active' | 'name'>('active');
  const [onlineOnly, setOnlineOnly] = useState(false);
  const [d, setD] = useState<any>(null);
  const now = useNow(15_000);
  useEffect(() => {
    let off = false;
    const load = () => get(`/api/admin/command/people?kind=${kind}&q=${encodeURIComponent(q)}&sort=${sort}${onlineOnly ? '&online=1' : ''}${reveal ? '&reveal=1' : ''}`).then((r) => { if (!off) setD(r); }).catch(() => {});
    const t0 = window.setTimeout(load, q ? 250 : 0);
    const t = window.setInterval(() => { if (document.visibilityState === 'visible') load(); }, 30_000);
    return () => { off = true; clearTimeout(t0); clearInterval(t); };
  }, [kind, q, sort, onlineOnly, reveal]);
  const p = d?.presence;
  return (
    <Card title="People" className="cc-people" sub="Who is on the site and when everyone was last active">
      <div className="cc-presence">
        <div className="is-live"><span>Online now</span><b>{p ? int(p.onlineNow) : '—'}</b><em>signed in, last 2 min</em></div>
        <div><span>Visitors now</span><b>{p ? int(p.visitorsNow) : '—'}</b><em>on the website</em></div>
        <div><span>Visitors today</span><b>{p ? int(p.visitorsToday) : '—'}</b><em>{p ? `${int(p.signedInToday)} signed in` : ''}</em></div>
      </div>
      <div className="cc-people-tools">
        <div className="cc-seg" role="tablist" aria-label="Who">
          {KINDS.map(([k, l]) => <button key={k} role="tab" aria-selected={kind === k} className={kind === k ? 'active' : ''} onClick={() => setKind(k)}>{l}{k !== 'all' && p?.onlineByKind?.[k] ? <span className="cc-on-count">{p.onlineByKind[k]}</span> : null}</button>)}
        </div>
        <div className="cc-people-row">
          <label className="cc-search"><IcSearch width={16} height={16} /><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, email, phone or store" aria-label="Search people" /></label>
          <select className="select cc-sort" value={sort} onChange={(e) => setSort(e.target.value as any)} aria-label="Sort"><option value="active">Last active</option><option value="name">Name</option></select>
          <label className="cc-toggle"><input type="checkbox" checked={onlineOnly} onChange={(e) => setOnlineOnly(e.target.checked)} /><span>Online only</span></label>
        </div>
      </div>
      {!d ? <Loading /> : d.people.length === 0 ? <div className="cc-empty">{onlineOnly ? 'Nobody in this group is online right now.' : 'No one matches.'}</div> : (
        <ul className="cc-people-list">
          {d.people.map((u: any) => (
            <li key={u.id}>
              <Link to={u.kind === 'staff' ? '/admin/team' : u.agentId ? `/admin/agents/${u.agentId}` : `/admin/customers/${u.id}`} className="cc-person">
                <span className="cc-av" aria-hidden="true">{(u.name || '?').trim().charAt(0).toUpperCase()}<i className={u.online ? 'on' : ''} /></span>
                <span className="cc-person-main"><b>{u.name}</b><span>{[KIND_LABEL[u.kind], u.store, u.phone].filter(Boolean).join(' · ')}</span></span>
                <span className={`cc-seen ${u.online ? 'is-on' : ''}`} title={u.lastSeenAt ? exact(u.lastSeenAt) : 'Never signed in since tracking began'}>{u.online ? 'Online now' : u.lastSeenAt ? `Active ${relTime(u.lastSeenAt, now)}` : 'Never'}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// ---------- what is wrong right now ----------
function SiteCheck({ list }: { list: { key: string; title: string; body: string; link: string; label: string }[] }) {
  const [all, setAll] = useState(false);
  if (!list.length) return <div className="wtch is-ok" role="status"><i aria-hidden="true" />Website check: nothing is wrong. It checks every minute.</div>;
  return (
    <section className="wtch is-bad" aria-label="Things to fix">
      <h2><IcAlert width={20} height={20} />{list.length === 1 ? 'One thing to fix' : `${list.length} things to fix`}</h2>
      <ul>{(all ? list : list.slice(0, 3)).map((p) => <li key={p.key}><div><b>{p.title}</b><p>{p.body}</p></div><Link to={p.link} className="btn btn-light btn-sm">{p.label}</Link></li>)}</ul>
      {list.length > 3 && <button type="button" className="link" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${list.length}`}</button>}
    </section>
  );
}

// ---------- health strip ----------
function Health({ h }: { h: any }) {
  if (!h) return <div className="cc-health is-loading" />;
  const sup = h.suppliers as any[];
  const supBad = sup.filter((s) => s.ok === false || s.low);
  const items: { to: string; tone: 'ok' | 'warn' | 'bad' | 'info'; icon: ReactNode; label: ReactNode }[] = [
    { to: '/admin/holds', tone: h.held ? 'warn' : 'ok', icon: <IcClock />, label: <><b>{int(h.held)}</b> held or registering</> },
    { to: '/admin/suppliers', tone: supBad.length ? 'bad' : sup.some((s) => s.ok) ? 'ok' : 'info', icon: <IcPlug />, label: supBad.length ? <><b>{supBad.length}</b> supplier{supBad.length > 1 ? 's' : ''} need attention</> : sup.some((s) => s.ok) ? <>Suppliers connected</> : <>Suppliers not checked yet</> },
    { to: '/admin/orders?status=failed', tone: h.failedLastHour ? 'bad' : 'ok', icon: <IcAlert />, label: <><b>{int(h.failedLastHour)}</b> failed in the last hour</> },
    { to: '/admin/agents?tab=withdrawals', tone: h.pendingWithdrawals ? 'warn' : 'ok', icon: <IcWallet />, label: <><b>{int(h.pendingWithdrawals)}</b> withdrawal{h.pendingWithdrawals === 1 ? '' : 's'} waiting{h.pendingWithdrawalsMinor ? ` · ${money(h.pendingWithdrawalsMinor)}` : ''}</> },
    { to: '/admin/agents', tone: h.pendingApplications ? 'warn' : 'ok', icon: <IcStore />, label: <><b>{int(h.pendingApplications)}</b> agent application{h.pendingApplications === 1 ? '' : 's'}</> },
    { to: '/admin/payments', tone: h.paymentMode === 'live' ? 'ok' : 'warn', icon: <IcLock />, label: <>Payments: <b>{h.paymentMode === 'live' ? 'live' : h.paymentMode === 'not_configured' ? 'not set up' : 'test mode'}</b></> },
  ];
  return (
    <div className="cc-health" role="list" aria-label="Health and alerts">
      {items.map((it, i) => <Link key={i} to={it.to} role="listitem" className={`cc-hchip tone-${it.tone}`}><span className="cc-hdot" aria-hidden="true" />{it.icon}<span>{it.label}</span></Link>)}
    </div>
  );
}

// ---------- quick actions ----------
function Actions({ h, canSettings, canAgents }: { h: any; canSettings: boolean; canAgents: boolean }) {
  const [eta, setEta] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { if (canSettings) get('/api/admin/settings').then((r) => setEta(r.settings.eta)).catch(() => {}); }, [canSettings]);
  const toggle = async () => {
    if (!eta) return; setBusy(true); setErr(null);
    try { const next = { ...eta, enabled: !eta.enabled }; await put('/api/admin/settings/eta', next); setEta(next); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  const A = ({ to, icon, title, sub }: { to: string; icon: ReactNode; title: string; sub: string }) => (
    <Link to={to} className="cc-action"><span className="cc-action-ic" aria-hidden="true">{icon}</span><span><b>{title}</b><em>{sub}</em></span><IcArrow width={16} height={16} className="cc-action-go" /></Link>
  );
  return (
    <Card title="Quick actions" className="cc-actions">
      <div className="cc-action-list">
        {canAgents && <A to="/admin/agents?tab=withdrawals" icon={<IcWallet />} title="Approve withdrawals" sub={h ? `${h.pendingWithdrawals} waiting` : 'Agent payouts'} />}
        <A to="/admin/holds" icon={<IcClock />} title="View holds" sub={h ? `${h.held} held or registering` : 'Orders on hold'} />
        <A to="/admin/suppliers" icon={<IcPlug />} title="Supplier routing" sub="Switch which API serves each network" />
        <A to="/admin/messages" icon={<IcBell />} title="Send a message" sub="SMS or WhatsApp to customers and agents" />
        {canSettings && (
          <div className="cc-action is-switch">
            <span className="cc-action-ic" aria-hidden="true"><IcTruck /></span>
            <span><b>Delivery time on the site</b><em>{eta ? (eta.enabled ? 'Shown to customers' : 'Hidden from customers') : 'Loading…'}</em></span>
            <button type="button" role="switch" aria-checked={!!eta?.enabled} aria-label="Show delivery time to customers" className={`cc-switch ${eta?.enabled ? 'on' : ''}`} disabled={!eta || busy} onClick={toggle}><i /></button>
          </div>
        )}
        <A to="/admin/settings" icon={<IcSettings />} title="Settings" sub="Prices, rewards, agents and more" />
      </div>
      {err && <Alert>{err}</Alert>}
    </Card>
  );
}

// ---------- page ----------
function ChannelPostCard() {
  const [d, setD] = useState<{ text: string; channelUrl: string | null } | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => { get<{ text: string; channelUrl: string | null }>('/api/admin/channel-post').then(setD).catch(() => {}); }, []);
  if (!d) return null;
  const copy = async () => {
    try { await navigator.clipboard.writeText(d.text); } catch { const t = document.createElement('textarea'); t.value = d.text; document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove(); }
    setCopied(true); setTimeout(() => setCopied(false), 2500);
  };
  return (
    <section className="card" style={{ padding: 18, marginBottom: 16 }}>
      <div className="eyebrow">Every morning</div>
      <h2 style={{ margin: '2px 0 6px', fontSize: '1.15rem' }}>Today's WhatsApp channel post</h2>
      <p className="muted small" style={{ margin: '0 0 10px' }}>Written from today's live prices. WhatsApp only lets a person post to a channel, so tap Copy, open the channel and paste.</p>
      <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 14, background: 'var(--soft)', border: '1px solid var(--line)', borderRadius: 12, padding: 14, margin: '0 0 12px', maxHeight: 260, overflow: 'auto' }}>{d.text}</pre>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-dark btn-sm" onClick={copy}>{copied ? 'Copied' : 'Copy post'}</button>
        {d.channelUrl && <a className="btn btn-light btn-sm" href={d.channelUrl} target="_blank" rel="noopener">Open the channel</a>}
      </div>
    </section>
  );
}

/** Big, easy-to-find switch at the top of the home page: pauses buying for customers while admins can still buy. */
function BuyingSwitch() {
  const [maint, setMaint] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { get('/api/admin/settings').then((r) => setMaint(r.settings.maintenance)).catch(() => {}); }, []);
  const toggle = async () => {
    if (!maint) return; setBusy(true); setErr(null);
    try { const next = { ...maint, enabled: !maint.enabled, message: maint.message?.trim() || 'Buying is paused for a short while. Please check back soon.' }; await put('/api/admin/settings/maintenance', next); setMaint(next); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  const paused = !!maint?.enabled;
  return (
    <section className={`cc-pause${paused ? ' is-paused' : ''}`} aria-label="Pause buying">
      <span className="cc-pause-ic" aria-hidden="true"><IcClock width={20} height={20} /></span>
      <span className="cc-pause-text"><b>{paused ? 'Buying is paused' : 'Buying is open'}</b><em>{maint ? (paused ? 'Customers can look around but cannot buy. Only admins can buy.' : 'Turn this on to stop customers buying while you test or show the site.') : 'Loading…'}</em>{err && <em style={{ color: 'var(--danger, #b42318)' }}>{err}</em>}</span>
      <button type="button" role="switch" aria-checked={paused} aria-label="Pause buying for customers" className={`cc-switch ${paused ? 'on' : ''}`} disabled={!maint || busy} onClick={toggle}><i /></button>
    </section>
  );
}

/** One tap for every offer, or each one alone. Customers, agents and sub-agents follow it at once. */
const OFFERS = [['spin', 'Spin & win', 'The wheel for customers, stores and agents'], ['promo', 'Promo codes', 'Yours and the codes agents make'], ['free', 'Free data', 'Free data codes, yours and the agents’']] as const;
function OffersSwitch() {
  const [o, setO] = useState<Record<string, boolean> | null>(null); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  useEffect(() => { get('/api/admin/offers').then((r) => setO(r.offers)).catch((e) => setErr(errMsg(e))); }, []);
  const save = async (n: Record<string, boolean>) => { setBusy(true); setErr(null); try { setO((await put('/api/admin/offers', n)).offers); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); } };
  const on = o ? OFFERS.filter(([k]) => o[k]).length : 0; const all = on === 3;
  return (
    <section className="ofs" aria-label="Offers">
      <div className="ofs-top"><span><b>{!o ? 'Offers' : all ? 'All offers are open' : on ? 'Some offers are closed' : 'All offers are closed'}</b><em>For customers, agents and sub-agents. What people already won can still be used.</em></span>
        <button type="button" role="switch" aria-checked={on > 0} aria-label="All offers" className={`cc-switch ofs-sw ${on ? 'on' : ''}`} disabled={!o || busy} onClick={() => save({ spin: !on, promo: !on, free: !on })}><i /></button></div>
      {o && OFFERS.map(([k, t, sub]) => <div key={k} className="ofs-row"><span><b>{t}</b><em>{sub}</em></span><span className="ofs-st">{o[k] ? 'Open' : 'Closed'}</span><button type="button" role="switch" aria-checked={o[k]} aria-label={t} className={`cc-switch ofs-sw ${o[k] ? 'on' : ''}`} disabled={busy} onClick={() => save({ ...o, [k]: !o[k] })}><i /></button></div>)}
      {err && <p className="ofs-err" role="alert">{err}</p>}
    </section>
  );
}

export function CommandCenter() {
  usePageTitle('Command center');
  const { user } = useApp();
  const perms = user?.permissions || [];
  const canMoney = perms.includes('analytics.view');
  const isOwner = user?.role === 'owner';
  const [range, setRange] = useState<Range>('today');
  const today = new Date().toISOString().slice(0, 10);
  const [custom, setCustom] = useState({ from: new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10), to: today });
  const [sum, setSum] = useState<any>(null);
  const [sumErr, setSumErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [h, setH] = useState<any>(null);
  const [reveal, setReveal] = useState(false);
  const [updated, setUpdated] = useState<number | null>(null);
  const now = useNow(5_000);
  const qs = range === 'custom' ? `range=custom&from=${custom.from}&to=${custom.to}` : `range=${range}`;

  useEffect(() => {
    if (!canMoney) return;
    let off = false;
    const load = async (first: boolean) => {
      if (!first && document.visibilityState !== 'visible') return;
      if (first) setLoading(true);
      try { const r = await get(`/api/admin/command/summary?${qs}`); if (!off) { setSum(r); setSumErr(null); setUpdated(Date.now()); } } catch (e) { if (!off) setSumErr(errMsg(e)); } finally { if (!off && first) setLoading(false); }
    };
    load(true);
    const t = window.setInterval(() => load(false), range === 'today' || range === 'week' || range === 'month' ? 30_000 : 120_000);
    return () => { off = true; clearInterval(t); };
  }, [qs, canMoney, range]);
  useEffect(() => {
    let off = false;
    const load = () => get('/api/admin/command/health').then((r) => { if (!off) { setH(r.health); if (!canMoney) setUpdated(Date.now()); } }).catch(() => {});
    load(); const t = window.setInterval(() => { if (document.visibilityState === 'visible') load(); }, 20_000);
    return () => { off = true; clearInterval(t); };
  }, [canMoney]);

  const first = (user?.fullName || '').split(' ')[0];
  const c = sum?.current; const ch = sum?.change; const nw = sum?.now; const charts = sum?.charts;
  const xmas = isChristmas();
  const cmp = sum?.period?.compareLabel || '';
  const margin = c && c.deliveredSalesMinor ? Math.round((c.platformProfitMinor / c.deliveredSalesMinor) * 1000) / 10 : null;
  const outcome = charts?.outcome;
  const pct = (n: number) => (outcome?.total ? Math.round((n / outcome.total) * 1000) / 10 : 0);
  const exportUrl = `/api/admin/command/export?${qs}`;
  const totalMb = useMemo(() => (charts?.networks || []).reduce((a: number, n: any) => a + n.mb, 0), [charts]);

  return (
    <div className="cc">
      {canMoney && <MoneyBox canWrite={perms.includes('suppliers.manage')} />}
      {h?.problems && <SiteCheck list={h.problems} />}
      {perms.includes('payments.view') && <RefundInbox />}
      {perms.includes('orders.fulfil') && perms.includes('customers.view') && <GiftInbox />}
      {perms.includes('agents.manage') && <BirthdayToday />}
      <WaitingOrders />
      {perms.includes('agents.manage') && <TopAgents />}
      {canMoney ? <RecordBox /> : <DayBox role="admin" />}
      <ChannelPostCard />
      {canMoney && range === 'today' && c && <Milestone delivered={Number(c.delivered || 0)} name={first} />}
      <section className="cc-banner" aria-label="Welcome">
        <div className="cc-banner-photo"><PeopleRotor people={xmas ? [OFFICE.suit, XMAS[0], OFFICE.laptop, XMAS[1]] : [OFFICE.suit, OFFICE.laptop]} w={900} h={560} priority /></div>
        <div className="cc-title">
          <p className="cc-eyebrow">{xmas ? 'Afehyia pa · Command center' : 'Command center'}</p>
          <h1>{xmas ? 'Merry Christmas' : greeting()}<span className="cm">,</span> {first}</h1>
          <p className="cc-sub">
            {new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
            <span className="cc-live"><i aria-hidden="true" />Live{updated ? ` · updated ${relTime(new Date(updated), now) === 'just now' ? 'just now' : relTime(new Date(updated), now)}` : ''}</span>
          </p>
        </div>
      </section>
      {perms.includes('settings.manage') && <BuyingSwitch />}
      {perms.includes('settings.manage') && <OffersSwitch />}
      <header className="cc-head cc-head-controls">
        <div className="cc-controls">
          {canMoney && <div className="cc-seg cc-range" role="tablist" aria-label="Period">{RANGES.map(([k, l]) => <button key={k} role="tab" aria-selected={range === k} className={range === k ? 'active' : ''} onClick={() => setRange(k)}>{l}</button>)}</div>}
          <div className="cc-controls-row">
            {canMoney && range === 'custom' && (
              <div className="cc-dates">
                <label><span>From</span><input type="date" className="input" value={custom.from} max={custom.to} onChange={(e) => setCustom({ ...custom, from: e.target.value })} /></label>
                <label><span>To</span><input type="date" className="input" value={custom.to} min={custom.from} max={today} onChange={(e) => setCustom({ ...custom, to: e.target.value })} /></label>
              </div>
            )}
            {isOwner && <button type="button" className={`btn btn-light btn-sm ${reveal ? 'is-on' : ''}`} onClick={async () => { if (!reveal) { try { await post('/api/admin/command/reveal'); } catch { return; } } setReveal(!reveal); }}>{reveal ? 'Hide full numbers' : 'Show full numbers'}</button>}
            {canMoney && <a className="btn btn-dark btn-sm" href={exportUrl} download><IcFile width={16} height={16} />Export CSV</a>}
          </div>
        </div>
      </header>

      <Health h={h} />

      {canMoney ? (
        <>
          {sumErr && <Alert>{sumErr}</Alert>}
          {!sum ? <Loading text="Adding up the numbers…" /> : (
            <div className={`cc-body ${loading ? 'is-loading' : ''}`}>
              <Card title="Profit by supplier" sub={`${sum.period.label} · sales minus supplier cost and agent profit, on delivered orders`}
                action={<a href="#cc-chart" className="btn btn-light btn-sm">Sales and profit chart ↓</a>}>
                {(charts.suppliers || []).length === 0 ? <div className="cc-empty">No deliveries in this period yet.</div> : (
                  <ul className="cc-kv">{charts.suppliers.map((sp: any) => <li key={sp.supplier}><span>{sp.supplier} <em className="cc-muted">· {int(sp.delivered)} delivered · cost {money(sp.costMinor)}</em></span><b>{money(sp.profitMinor)}</b></li>)}</ul>
                )}
              </Card>
              <div className="cc-kpis">
                <Tile tone="brand" label="Gross sales" value={money(c.grossSalesMinor)} delta={<Delta v={ch.grossSalesMinor} label={cmp} />} foot={`${int(c.orders)} paid order${c.orders === 1 ? '' : 's'}`}
                  info="Everything customers paid for orders in this period, on the main site and on every agent and sub-agent store, after discounts. Refunds are shown separately." />
                <Tile label="Profit before Paystack fee" value={money(c.platformProfitMinor)} delta={<Delta v={ch.platformProfitMinor} label={cmp} />} foot={margin !== null ? `${margin}% of delivered sales` : 'No deliveries yet'}
                  info="Delivered sales, minus supplier cost, minus what agents and sub-agents earn on those sales, minus reward cash credited to wallets (spin prizes, referral commission). Discounts are already out of the sale price. Fee income is shown on its own." />
                <Tile label="Agent and sub-agent fees" value={money(c.feeIncomeMinor)} delta={<Delta v={ch.feeIncomeMinor} label={cmp} />} foot={`${money(c.subFeeShareMinor)} sub-agent share · ${money(c.agentFeesMinor)} agent fees`}
                  info="Agent sign-up and renewal fees, plus the platform share (30% by default) of every sub-agent joining or monthly fee." />
                <Tile label="Wallet top-ups" value={money(c.topupsMinor)} delta={<Delta v={ch.topupsMinor} label={cmp} />} foot={`${int(c.topups)} top-up${c.topups === 1 ? '' : 's'}`}
                  info="Money customers and agents added to their wallets in this period (confirmed payments only)." />
                <Tile label="Refunds" value={money(c.refundsMinor)} delta={<Delta v={ch.refundsMinor} invert label={cmp} />} foot={`${int(c.refunds)} refund${c.refunds === 1 ? '' : 's'} completed`}
                  info="Refunds completed in this period, to wallets or back to Mobile Money or card." />
                <Tile label="Customer wallets owed" value={money(nw.walletOwedMinor)} foot={<span className="cc-now">Right now</span>}
                  info="The total of every customer wallet balance: money held for customers that they can spend or ask back." />
                <Tile label="Agent earnings owed" value={money(nw.agentOwedMinor)} foot={<>{money(nw.agentAvailableMinor)} available · {money(nw.agentPendingMinor)} pending</>}
                  info="Available: earnings agents can withdraw now. Pending: profit on store orders that are paid but not yet delivered." />
                <Tile tone={nw.suppliers.some((s: any) => s.low) ? 'warn' : undefined} label="Supplier balances" value={nw.suppliers.some((s: any) => s.balanceMinor !== null) ? money(nw.suppliers.reduce((a: number, s: any) => a + (s.balanceMinor || 0), 0)) : 'Not reported'}
                  info={`From the last balance check of each connected supplier. Marked low below ${money(nw.lowBalanceMinor)}.`}>
                  <ul className="cc-sup">
                    {nw.suppliers.length === 0 ? <li><span>No supplier connected</span></li> : nw.suppliers.map((s: any) => (
                      <li key={s.id} className={s.low ? 'is-low' : ''}><span>{s.name}</span><b>{s.balanceMinor === null ? 'No balance API' : money(s.balanceMinor)}</b>{s.low && <em>Low balance</em>}</li>
                    ))}
                  </ul>
                </Tile>
              </div>

              <div className="cc-layout">
                <div className="cc-main">
                  <div id="cc-chart" style={{ scrollMarginTop: 80 }} />
                  <Card title="Sales and profit" sub={`${sum.period.label} · by ${charts.bucket === 'hour' ? 'hour' : 'day'} · amounts in GHS`}
                    action={<div className="cc-legend"><span><i className="sw-sales" />Sales</span><span><i className="sw-profit" />Profit</span></div>}>
                    <SalesChart series={charts.series} bucket={charts.bucket} />
                  </Card>
                  <div className="cc-two">
                    <Card title="Orders by network">
                      <Bars rows={charts.networks.map((n: any) => ({ key: n.network, label: <Net code={n.network} />, value: n.orders, note: money(n.salesMinor) }))} fmt={(v) => `${int(v)} order${v === 1 ? '' : 's'}`} />
                    </Card>
                    <Card title="Data delivered" sub={<span className="cc-big">{gbText(totalMb)}</span>}>
                      <div className="cc-split" aria-hidden="true">{charts.networks.filter((n: any) => n.mb > 0).map((n: any) => <i key={n.network} style={{ width: `${(n.mb / Math.max(totalMb, 1)) * 100}%`, background: NETWORK_META[n.network]?.color }} />)}</div>
                      <ul className="cc-kv">{charts.networks.map((n: any) => <li key={n.network}><Net code={n.network} /><b>{gbText(n.mb)}</b></li>)}</ul>
                    </Card>
                    <Card title="Top bundles">
                      <Bars accent="gold" rows={charts.bundles.slice(0, 6).map((b: any, i: number) => ({ key: `${b.network}${b.name}${i}`, label: <><Net code={b.network} /> <span className="cc-muted">{b.mb ? dataSize(b.mb) : b.name}</span></>, value: b.orders, note: money(b.salesMinor) }))} fmt={(v) => int(v)} />
                    </Card>
                    <Card title="Sales by store" sub="Main site and the top agent stores">
                      <Bars rows={charts.stores.map((s: any) => ({ key: s.store, highlight: s.store === 'Main site', label: <>{s.store}{s.sub && <span className="cc-tag">Sub-Agent</span>}</>, value: s.salesMinor, note: `${int(s.orders)} order${s.orders === 1 ? '' : 's'}` }))} fmt={money} />
                    </Card>
                    <Card title="Delivery speed" sub="Median minutes from payment to delivery">
                      <Bars accent="gold" rows={charts.speed.map((s: any) => ({ key: s.network, label: <Net code={s.network} />, value: s.medianMin ?? 0, note: `${int(s.delivered)} delivered` }))} fmt={(v) => `${v.toLocaleString('en-GH', { maximumFractionDigits: 1 })} min`} />
                    </Card>
                    <Card title="Order outcomes" sub={`${int(outcome.total)} paid order${outcome.total === 1 ? '' : 's'}`}>
                      {outcome.total === 0 ? <div className="cc-empty">No paid orders yet.</div> : <>
                        <div className="cc-stack" role="img" aria-label={`Delivered ${pct(outcome.delivered)}%, failed ${pct(outcome.failed)}%, still held ${pct(outcome.held)}%`}>
                          <i className="ok" style={{ width: `${pct(outcome.delivered)}%` }} /><i className="held" style={{ width: `${pct(outcome.held)}%` }} /><i className="bad" style={{ width: `${pct(outcome.failed)}%` }} />
                        </div>
                        <ul className="cc-kv cc-outcome">
                          <li><span><i className="sw ok" />Delivered</span><b>{pct(outcome.delivered)}%</b><em>{int(outcome.delivered)}</em></li>
                          <li><span><i className="sw held" />Held or sending</span><b>{pct(outcome.held)}%</b><em>{int(outcome.held)}</em></li>
                          <li><span><i className="sw bad" />Failed or refunded</span><b>{pct(outcome.failed)}%</b><em>{int(outcome.failed)}</em></li>
                        </ul>
                      </>}
                    </Card>
                  </div>
                </div>
                <aside className="cc-side"><Feed money={canMoney} reveal={reveal} /></aside>
              </div>
            </div>
          )}
        </>
      ) : (
        <div className="cc-restricted"><IcUser width={18} height={18} /><span>Money totals and charts are for the owner and admins. You can see activity, people and alerts.</span></div>
      )}

      {!canMoney && <Feed money={false} reveal={false} />}

      <div className="cc-lower">
        {perms.includes('customers.view') && <People reveal={reveal} />}
        <Actions h={h} canSettings={perms.includes('settings.manage')} canAgents={perms.includes('agents.manage')} />
      </div>
      <p className="cc-foot">
        <IcClock width={14} height={14} /> Times are Ghana time (GMT). On a free hosting plan the site sleeps after about 15 minutes without visitors and the first visit then takes up to a minute; a paid plan or an uptime ping keeps it awake.
      </p>
    </div>
  );
}

