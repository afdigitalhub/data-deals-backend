// Birthdays of agents and sub-agents: who is next, one SMS and one free bundle for each person each year.
import { useState } from 'react';
import { post } from '../lib/api';
import { ghs } from '../lib/format';
import { Link } from '../lib/router';
import { Alert, Field, Loading, Modal, Select, Spinner, Textarea, errMsg } from '../components/ui';
import { IcGift } from '../components/icons';
import { Panel, useLoad } from './common';

const when = (p: any) => (p.passed ? (p.passed === 1 ? 'Yesterday' : `${p.passed} days ago`) : p.days === 0 ? 'Today' : p.days === 1 ? 'Tomorrow' : `In ${p.days} days`);
const date = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
const PRE: Record<string, string[]> = { MTN: ['024', '025', '053', '054', '055', '059'], TELECEL: ['020', '050'], AT: ['026', '027', '056', '057'] };
const netOf = (phone: string) => Object.keys(PRE).find((n) => PRE[n]!.includes(String(phone).slice(0, 3)));

function Rows({ list, data, reload, onMsg }: { list: any[]; data: any; reload: () => void; onMsg: (ok: string, err?: string) => void }) {
  const [busy, setBusy] = useState(''); const [gift, setGift] = useState<any>(null); const [pick, setPick] = useState('');
  const run = async (k: string, fn: () => Promise<string>) => { setBusy(k); try { onMsg(await fn()); } catch (e) { onMsg('', errMsg(e)); } finally { setBusy(''); setGift(null); reload(); } };
  const bundles = gift ? data.bundles.filter((b: any) => b.network === netOf(gift.phone)) : [];
  return (
    <>
      {list.map((p) => <div key={p.id} className="bd-row">
        <span className={`bd-day${p.days === 0 ? ' is-now' : ''}`}><b>{when(p)}</b><small>{date(p.birthDate)}</small></span>
        <span className="bd-who"><Link to={`/admin/agents/${p.id}`} className="link">{p.name}</Link><small>{p.store} · {p.sub ? 'Sub-Agent' : 'Agent'} · {p.phone ?? 'No number'}</small>
          {(p.smsAt || p.gift) && <small className="bd-done">{[p.smsAt ? 'SMS sent' : '', p.gift ? `${p.gift.name} ${p.gift.delivered ? 'delivered' : 'on its way'}` : ''].filter(Boolean).join(' · ')}</small>}</span>
        {p.open && p.phone && <span className="row bd-act" style={{ gap: 8 }}>{data.smsOn && !p.smsAt && <button className="btn btn-light btn-sm" disabled={!!busy} onClick={() => run(`s${p.id}`, async () => { const r = await post<any>(`/api/admin/birthdays/${p.id}/sms`); return `Birthday SMS sent to ${p.name} on ${r.to}.`; })}>{busy === `s${p.id}` ? <Spinner /> : 'Send SMS'}</button>}{!p.gift && <button className="btn btn-dark btn-sm" disabled={!!busy} onClick={() => { setPick(''); setGift(p); }}>Give free data</button>}</span>}
      </div>)}
      {gift && <Modal title={`Free data for ${gift.name}`} onClose={() => setGift(null)}>
        <p className="small muted" style={{ marginTop: 0 }}>It goes to <b>{gift.phone}</b>. You pay for it, and each person gets one in a year.</p>
        {bundles.length ? <Field label="Bundle"><Select value={pick} onChange={(e) => setPick(e.target.value)}><option value="">Choose a bundle</option>{bundles.map((b: any) => <option key={b.id} value={b.id}>{b.name} · {ghs(b.priceMinor)}</option>)}</Select></Field> : <Alert kind="info">No bundle for this number's network is on sale now.</Alert>}
        <div className="row" style={{ gap: 8 }}><button className="btn btn-dark" disabled={!pick || !!busy} onClick={() => run(`g${gift.id}`, async () => { const r = await post<any>(`/api/admin/birthdays/${gift.id}/gift`, { product_id: Number(pick) }); return `${r.name} is on its way to ${r.to}. Order ${r.reference}.`; })}>{busy ? <Spinner /> : 'Send free data'}</button><button className="btn btn-light" onClick={() => setGift(null)}>Cancel</button></div>
      </Modal>}
    </>
  );
}
export function BirthdaysPanel() {
  const { data, error, reload } = useLoad<any>('/api/admin/birthdays'); const [msg, setMsg] = useState<[string, string]>(['', '']); const [text, setText] = useState<string | null>(null); const [auto, setAuto] = useState<boolean | null>(null); const [busy, setBusy] = useState(false);
  if (error) return <Alert>{error}</Alert>; if (!data) return <Loading />; const t = text ?? data.text; const on = auto ?? data.auto;
  const save = async () => { setBusy(true); try { await post('/api/admin/birthdays/settings', { auto: on, text: t }); setMsg(['Saved.', '']); setText(null); setAuto(null); reload(); } catch (e) { setMsg(['', errMsg(e)]); } finally { setBusy(false); } };
  return (
    <>
      {msg[0] && <div style={{ marginBottom: 12 }}><Alert kind="success">{msg[0]}</Alert></div>}{msg[1] && <div style={{ marginBottom: 12 }}><Alert>{msg[1]}</Alert></div>}
      <Panel title="Birthdays">{data.people.length ? <Rows list={data.people} data={data} reload={reload} onMsg={(a, b) => setMsg([a, b ?? ''])} /> : <div className="small muted">Nobody has given a birthday yet.</div>}
        {data.withoutDate > 0 && <p className="tiny muted" style={{ marginBottom: 0 }}>{data.withoutDate} active agents and sub-agents have not given their birthday. They add it in Store settings.</p>}</Panel>
      <Panel title="Birthday SMS">
        {!data.smsOn && <Alert kind="info">SMS is not connected now.</Alert>}
        <label className="check" style={{ margin: '4px 0 12px' }}><input type="checkbox" checked={on} onChange={(e) => setAuto(e.target.checked)} /><span><b>Send it by itself on the day</b><br /><span className="small muted">Uses your SMS credit, {data.parts} SMS for each person. They always get the free greeting in the app.</span></span></label>
        <Field label="Message" hint="{name} becomes the person's first name"><Textarea value={t} maxLength={300} onChange={(e) => setText(e.target.value)} /></Field>
        <button className="btn btn-dark btn-sm" disabled={busy || (t === data.text && on === data.auto)} onClick={save}>{busy ? <Spinner /> : 'Save'}</button>
      </Panel>
    </>
  );
}
/** On the dashboard, only on the day, until something was done. */
export function BirthdayToday() {
  const { data, reload } = useLoad<any>('/api/admin/birthdays'); const [msg, setMsg] = useState<[string, string]>(['', '']);
  const now: any[] = (data?.people ?? []).filter((p: any) => p.days === 0 && !(p.smsAt || p.gift)); if (!data || (!now.length && !msg[0] && !msg[1])) return null;
  return <div style={{ marginBottom: 14 }}>{msg[0] && <div style={{ marginBottom: 12 }}><Alert kind="success">{msg[0]}</Alert></div>}{msg[1] && <div style={{ marginBottom: 12 }}><Alert>{msg[1]}</Alert></div>}{now.length > 0 && <section className="panel"><h2 style={{ display: 'flex', gap: 8, alignItems: 'center' }}><IcGift width={22} height={22} aria-hidden="true" />Birthday today</h2><Rows list={now} data={data} reload={reload} onMsg={(a, b) => setMsg([a, b ?? ''])} /></section>}</div>;
}
