// The owner's morning report: when it comes, by which way, a look at it, and whether each copy really went out.
import { useState } from 'react';
import { get, put } from '../lib/api';
import { dateTime } from '../lib/format';
import { useApp } from '../lib/app-state';
import { usePageTitle } from '../lib/router';
import { useLoad } from './common';
import { Alert, Loading, Spinner, errMsg } from '../components/ui';

function Row({ on, label, note, set, busy }: { on: boolean; label: string; note: string; set: (v: boolean) => void; busy: boolean }) {
  return (
    <label className="switch-row mr-row"><span className="switch-label"><b>{label}</b><small>{note}</small></span>
      <span className={`switch ${on ? 'on' : ''}`}><input type="checkbox" role="switch" aria-label={label} checked={on} disabled={busy} onChange={(e) => set(e.target.checked)} /><span className="switch-track" aria-hidden="true"><span className="switch-knob" /></span></span></label>
  );
}

const CH: Record<string, string> = { inbox: 'Inbox', phone: 'Phone alert', email: 'Email' };
export function MorningPage() {
  usePageTitle('Morning report');
  const { user } = useApp(); const canEdit = !!user?.permissions.includes('settings.manage');
  return <><div className="admin-head"><h1>Morning report</h1></div><div style={{ maxWidth: 720 }}><MorningPanel canEdit={canEdit} /></div></>;
}
function MorningPanel({ canEdit }: { canEdit: boolean }) {
  const { data, error, reload } = useLoad<any>('/api/admin/morning-report');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null); const [see, setSee] = useState<{ title: string; body: string } | null>(null);
  if (error) return <Alert>{error}</Alert>; if (!data) return <Loading />;
  const s = data.settings; const last = data.days[0];
  const save = async (p: object) => { setBusy(true); setErr(null); try { await put('/api/admin/morning-report', { enabled: s.enabled, hour: s.hour, email: s.email, phone: s.phone, ...p }); await reload(); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); } };
  const look = async () => { if (see) { setSee(null); return; } setBusy(true); setErr(null); try { setSee(await get('/api/admin/morning-report/preview')); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); } };
  return (
    <section className="panel"><p className="small muted" style={{ marginTop: 0 }}>Every morning you get yesterday’s sales, profit, best agents, suppliers, security and what to do first.</p>
      <Row on={s.enabled} busy={busy || !canEdit} set={(v) => save({ enabled: v })} label="Send it every morning" note="It is always kept in your inbox here." />
      <Row on={s.phone} busy={busy || !canEdit || !s.enabled} set={(v) => save({ phone: v })} label="Phone alert" note="Goes to the phones where you allowed notifications." />
      <Row on={s.email} busy={busy || !canEdit || !s.enabled} set={(v) => save({ email: v })} label="Email" note={data.emailConnected ? 'Goes to the owners and to the alert emails in Settings.' : 'No email service is connected yet, so emails cannot leave.'} />
      <label className="small" htmlFor="mr-hour" style={{ display: 'block', margin: '12px 0 4px', fontWeight: 700 }}>Time (Ghana)</label>
      <select id="mr-hour" className="select" value={s.hour} disabled={busy || !canEdit || !s.enabled} onChange={(e) => save({ hour: Number(e.target.value) })}>{[4, 5, 6, 7, 8, 9, 10, 11].map((h) => <option key={h} value={h}>{h}:00 am</option>)}</select>
      {err && <div style={{ marginTop: 10 }}><Alert>{err}</Alert></div>}
      <div className="row" style={{ marginTop: 12 }}><button type="button" className="btn btn-dark btn-sm" disabled={busy} onClick={look}>{busy ? <Spinner /> : see ? 'Close it' : 'See yesterday’s report'}</button></div>
      {see && <div className="mr-post" style={{ marginTop: 10 }}><b>{see.title}</b><pre>{see.body}</pre></div>}
      <h2 style={{ marginTop: 18 }}>Was it sent?</h2>
      {!last ? <p className="small muted">No report has been made yet. The first one comes at the next report time.</p> : data.days.slice(0, 3).map((d: any) => <details key={d.day} className="mr-post" open={d === last}><summary>{d.title}</summary>{d.sent.map((x: any, i: number) => <p key={i} className="small" style={{ margin: '4px 0' }}><b>{CH[x.channel]}</b> to {x.to}: {x.status === 'sent' ? `sent, ${dateTime(x.at)}` : x.status === 'failed' ? `NOT sent. ${x.why || ''}` : `waiting${x.tries ? `, tried ${x.tries} time${x.tries === 1 ? '' : 's'}` : ''}`}</p>)}</details>)}
      <p className="tiny muted" style={{ marginTop: 8 }}>“Sent” means the email service or your phone accepted it. WhatsApp is not connected, because it needs a paid service.</p>
    </section>
  );
}
