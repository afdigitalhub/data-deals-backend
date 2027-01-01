// Refer friends, get free data, for the admin: every number with a link, who bought through it, and the free data to send.
import { useEffect, useMemo, useState } from 'react';
import { post } from '../lib/api';
import { dateTime, ghs } from '../lib/format';
import { Link } from '../lib/router';
import { Alert, CopyButton, Loading, Spinner, StatusPill, errMsg } from '../components/ui';
import { Panel, useLoad } from './common';
import { ReasonAction } from './orders';

const FRIEND: Record<string, [string, string]> = { counted: ['success', 'Counted'], coming: ['sending', 'On the way'], check: ['needs_review', 'Check'], small: ['rejected', 'Too small'], blocked: ['rejected', 'Not counted'], refunded: ['rejected', 'Refunded'] };
const PRIZE: Record<string, [string, string]> = { ready: ['sending', 'Won, not claimed yet'], asked: ['needs_review', 'Waiting for you'], sending: ['sending', 'Sending'], delivered: ['delivered', 'Delivered'], refused: ['rejected', 'Refused'], expired: ['rejected', 'Expired'] };

function Friends({ list, act }: { list: any[]; act?: (b: any) => React.ReactNode }) {
  return <div>{list.map((b, i) => <div key={`${b.reference}${i}`} className="list-row gf-row"><div style={{ flex: 1, minWidth: 0 }}><b className="mono">{b.phone}</b><div className="tiny muted">{b.product} · {ghs(b.totalMinor)} · {dateTime(b.at)}</div><Link to={`/admin/orders/${b.reference}`} className="link mono tiny">{b.reference}</Link>{b.note && <div className="tiny muted">{b.note}</div>}</div><div className="gf-side"><StatusPill status={(FRIEND[b.status] ?? FRIEND.check)[0]} label={(FRIEND[b.status] ?? FRIEND.check)[1]} />{act?.(b)}</div></div>)}</div>;
}

/** What needs the admin now: free data somebody claimed, and friends who have to be checked. */
function ToDo({ data, reload }: { data: any; reload: () => void }) {
  const [busy, setBusy] = useState(''); const [ok, setOk] = useState(''); const [err, setErr] = useState<[string, string] | null>(null); const [no, setNo] = useState<any>(null);
  const run = async (k: string, fn: () => Promise<string>) => { setBusy(k); setErr(null); setOk(''); try { setOk(await fn()); reload(); } catch (e) { setErr([k, errMsg(e)]); } finally { setBusy(''); } };
  if (!data.toSend.length && !data.toCheck.length && !ok) return null;
  return (
    <>
      {ok && <div style={{ marginBottom: 12 }}><Alert kind="success">{ok}</Alert></div>}
      {data.toSend.length > 0 && <Panel title={`Free data to send (${data.toSend.length})`}>{data.toSend.map((x: any) => (
        <div key={x.id} className="rfq">
          <div className="row between" style={{ gap: 10 }}><b>{x.prize} to <span className="mono">{x.phone}</span></b><CopyButton text={x.phone} /></div>
          <div className="small muted" style={{ marginBottom: 6 }}>{x.name ? `${x.name} · ` : ''}Claimed {dateTime(x.askedAt)}{x.again ? ' · The last one did not arrive, send it again' : ''}</div>
          <b className="small">{x.people.length} new people who bought</b>
          <Friends list={x.people} />
          {err?.[0] === `s${x.id}` && <div style={{ margin: '8px 0' }}><Alert>{err[1]}</Alert></div>}
          <div className="row" style={{ gap: 8, marginTop: 10, flexWrap: 'wrap' }}><button className="btn btn-dark btn-sm" disabled={!!busy} onClick={() => run(`s${x.id}`, async () => { const r = await post<any>(`/api/admin/rewards/gifts/${x.id}/send`); return `${x.prize} is on its way to ${r.phone}. Order ${r.reference}.`; })}>{busy === `s${x.id}` ? <Spinner /> : `Send ${x.prize}`}</button><button className="btn btn-light btn-sm" disabled={!!busy || x.again} onClick={() => setNo(x)}>Refuse</button></div>
        </div>))}</Panel>}
      {data.toCheck.length > 0 && <Panel title={`Friends to check (${data.toCheck.length})`}><p className="small muted" style={{ marginTop: -4 }}>The payment came from a MoMo that was used in the same group. Allow it if the friend is a real new buyer.</p>
        {err?.[0].startsWith('f') && <div style={{ margin: '8px 0' }}><Alert>{err[1]}</Alert></div>}
        <Friends list={data.toCheck} act={(b) => <span className="row" style={{ gap: 6 }}><button className="btn btn-dark btn-sm" disabled={!!busy} onClick={() => run(`f${b.id}`, async () => { await post(`/api/admin/rewards/friends/${b.id}`, { allow: true }); return `${b.phone} counts now.`; })}>Allow</button><button className="btn btn-light btn-sm" disabled={!!busy} onClick={() => run(`f${b.id}`, async () => { await post(`/api/admin/rewards/friends/${b.id}`, { allow: false }); return `${b.phone} does not count.`; })}>Refuse</button></span>} /></Panel>}
      {no && <ReasonAction title={`Refuse ${no.prize} for ${no.phone}`} label="Reason (the winner may see it)" confirmLabel="Refuse this prize" onClose={() => setNo(null)} run={(note) => post(`/api/admin/rewards/gifts/${no.id}/refuse`, { note })} onDone={() => { setNo(null); setOk('Refused. Nothing was sent.'); reload(); }} />}
    </>
  );
}
/** On the dashboard, only when something waits. */
export function GiftInbox() {
  const { data, reload } = useLoad<any>('/api/admin/rewards/gifts');
  useEffect(() => { const t = window.setInterval(() => { if (document.visibilityState === 'visible') reload(); }, 60_000); return () => window.clearInterval(t); }, [reload]);
  return data ? <ToDo data={data} reload={reload} /> : null;
}
export function GiftLinks() {
  const { data, error, reload } = useLoad<any>('/api/admin/rewards/gifts'); const [q, setQ] = useState(''); const [open, setOpen] = useState<number | null>(null);
  const list: any[] = useMemo(() => { const s = q.trim().toLowerCase(); return (data?.links ?? []).filter((l: any) => !s || `${l.phone ?? ''} ${l.name ?? ''} ${l.code} ${l.buyers.map((b: any) => b.phone).join(' ')}`.toLowerCase().includes(s)); }, [data, q]);
  if (error) return <Alert>{error}</Alert>; if (!data) return <Loading />; const bought = data.links.reduce((n: number, l: any) => n + l.buyers.filter((b: any) => b.status === 'counted').length, 0);
  return (
    <>
      <ToDo data={data} reload={reload} />
      <div className="hold-stats"><div><span>People with a link</span><b>{data.links.length}</b></div><div><span>New buyers</span><b>{bought}</b></div><div><span>Prizes won</span><b>{data.links.reduce((n: number, l: any) => n + l.gifts.length, 0)}</b></div><div><span>To send</span><b>{data.toSend.length}</b></div></div>
      {!data.on && <div style={{ marginBottom: 12 }}><Alert kind="info">The offer is off. Turn it on under Settings.</Alert></div>}
      <input className="input" style={{ marginBottom: 12 }} placeholder="Search a number or name" aria-label="Search" value={q} onChange={(e) => setQ(e.target.value)} />
      {!list.length ? <div className="panel empty">{q ? 'Nothing matches.' : 'Nobody has made a link yet.'}</div> : list.map((l) => (
        <div key={l.id} className="panel gf-card">
          <button type="button" className="gf-head" aria-expanded={open === l.id} onClick={() => setOpen(open === l.id ? null : l.id)}><span><b className="mono">{l.phone ?? 'No number yet'}</b><small>{l.name ?? 'No account'} · {dateTime(l.at)}</small></span><span className="gf-count"><b>{l.have}{data.friends ? ` of ${data.friends}` : ''}</b><small>friends</small></span></button>
          {l.gifts.map((x: any) => <div key={x.id} className="list-row"><div style={{ flex: 1, minWidth: 0 }}><b className="small">{x.prize}</b><div className="tiny muted">Won {dateTime(x.wonAt)}{x.note ? ` · ${x.note}` : ''}</div>{x.reference && <Link to={`/admin/orders/${x.reference}`} className="link mono tiny">{x.reference}</Link>}</div><StatusPill status={(PRIZE[x.state] ?? PRIZE.ready)[0]} label={(PRIZE[x.state] ?? PRIZE.ready)[1]} /></div>)}
          {open === l.id && (l.buyers.length ? <Friends list={l.buyers} /> : <p className="small muted" style={{ margin: '8px 0 0' }}>Nobody has bought with this link yet.</p>)}
        </div>
      ))}
    </>
  );
}
