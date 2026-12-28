// Every alert the system wrote for the owner and admins, inside the admin: what happened, when, and one tap to the page where it is handled.
import { useEffect, useState } from 'react';
import { get, post } from '../lib/api';
import { dateTime } from '../lib/format';
import { Link, usePageTitle } from '../lib/router';
import { Alert, Loading, errMsg } from '../components/ui';

export interface AdminAlert { id: number; kind: 'work' | 'security'; title: string; body: string; read: boolean; at: string }

/** Where an alert is handled. Nothing is guessed: with no clear page there is no button. */
export function placeOf(a: { title: string; body: string }): { to: string; label: string } | null {
  if (/^withdrawal (request|not sent)|check a withdrawal/i.test(a.title)) return { to: '/admin/agents?tab=withdrawals', label: 'Open withdrawals' };
  const ref = /\bRDC(?=[A-Z0-9]*[0-9])[A-Z0-9]{7}\b/.exec(`${a.title} ${a.body}`)?.[0]; if (ref) return { to: `/admin/orders/${ref}`, label: 'Open order' };
  if (/refund/i.test(a.title)) return { to: '/admin/cancelled?tab=refunds', label: 'Open refunds' };
  if (/under review/i.test(a.title)) return { to: '/admin/review', label: 'Open Needs review' };
  if (/not moving/i.test(a.title)) return { to: '/admin/orders', label: 'Open orders' };
  if (/waiting for you$/i.test(a.title)) return { to: '/admin/holds', label: 'Open hold list' };
  if (/waiting for their money/i.test(a.title)) return { to: '/admin/agents?tab=withdrawals', label: 'Open withdrawals' };
  if (/minimum profit/i.test(a.title)) return { to: '/admin/margin', label: 'Open minimum profit' };
  if (/price lock/i.test(a.title)) return { to: '/admin/price-lock', label: 'Open price lock' };
  if (/wrong price|price change|pay more than customers/i.test(a.title)) return { to: '/admin/products', label: 'Open products' };
  if (/wallet is empty|money is low|is slow|is faster than|not answering|does not answer|is back$|stopped delivering|not being sent|supplier prices/i.test(a.title)) return { to: '/admin/suppliers', label: 'Open suppliers' };
  if (/referral bonus/i.test(a.title)) return { to: '/admin/bonus', label: 'Open bonus wallet' };
  if (/agent/i.test(a.title)) return { to: '/admin/agents', label: 'Open agents' };
  if (/support (message|reply)/i.test(a.title)) return { to: '/admin/support', label: 'Open support' };
  return null;
}

export function AlertsPage({ onRead }: { onRead: () => void }) {
  usePageTitle('Alerts'); const [items, setItems] = useState<AdminAlert[] | null>(null); const [err, setErr] = useState<string | null>(null); const [tab, setTab] = useState<'work' | 'security'>('work');
  // Shown first, then marked read, so what is new stays marked on the screen until the page is opened again.
  useEffect(() => { let on = true; setItems(null); setErr(null); get(`/api/admin/alerts?kind=${tab}`).then((r) => { if (!on) return; setItems(r.alerts); if (r.alerts.some((a: AdminAlert) => !a.read)) post('/api/admin/alerts/read', { kind: tab, up_to: r.alerts[0].id }).then(onRead).catch(() => {}); }).catch((e) => { if (on) setErr(errMsg(e)); }); return () => { on = false; }; }, [tab]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <div className="admin-head"><h1>Alerts</h1><div className="seg" role="tablist">{([['work', 'Money and orders'], ['security', 'Hacking stopped']] as const).map(([v, l]) => <button key={v} type="button" role="tab" aria-selected={tab === v} className={tab === v ? 'active' : ''} onClick={() => setTab(v)}>{l}</button>)}</div></div>
      {err ? <Alert>{err}</Alert> : !items ? <Loading /> : !items.length ? <div className="panel empty">No alerts yet. When something needs you, it shows here.</div> : (
        <div className="panel alist">{items.map((a) => { const p = placeOf(a); return (
          <article key={a.id} className={a.read ? '' : 'is-new'}>
            <div className="alist-h"><b>{a.title}</b>{!a.read && <em>New</em>}</div><time>{dateTime(a.at)}</time><p>{a.body}</p>
            {p && <Link to={p.to} className="btn btn-light btn-sm">{p.label}</Link>}
          </article>); })}</div>)}
    </>
  );
}
