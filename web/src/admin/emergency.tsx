// Emergency control: one place to stop everything, pause one part, and read what to do step by step.
import { useState } from 'react';
import { patch, post, put } from '../lib/api';
import { cedisToMinor, dateTime, ghs, minorToCedis } from '../lib/format';
import { Link, usePageTitle } from '../lib/router';
import { Alert, Field, Input, Loading, Spinner, StatusPill, errMsg } from '../components/ui';
import { Panel, useLoad } from './common';

export function Flip({ label, note, on, set, disabled }: { label: string; note?: string; on: boolean; set: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label className="switch-row em-row">
      <span className="switch-label">{label}{note && <span className="small muted em-note">{note}</span>}</span>
      <span className={`switch ${on ? 'on' : ''}`}><input type="checkbox" role="switch" disabled={disabled} checked={on} onChange={(e) => set(e.target.checked)} /><span className="switch-track" aria-hidden="true"><span className="switch-knob" /></span><span className="switch-state" aria-hidden="true">{on ? 'On' : 'Off'}</span></span>
    </label>
  );
}

const PLAN: [string, string][] = [
  ['Lock the website', 'Press the red button above. Selling stops, no money goes out, and everybody else is signed out.'],
  ['Close the door', 'Change your password, your email password, and your Paystack and supplier passwords. Make new secret keys there if you think somebody saw them.'],
  ['See what happened', 'Open Security to see blocked visits and new sign-ins. Open the Audit log to see every change and who made it. Nobody can edit or delete those records.'],
  ['Check the money', 'Compare Payments & refunds with your Paystack list, and your orders with your supplier list. Every payment keeps its own Paystack reference.'],
  ['Bring back clean data', 'If records were damaged, your developer brings the database back to a time before the problem. Orders paid after that time are checked against Paystack.'],
  ['Fix, test, open', 'The weak point is fixed and one small order is tested. Then open the website here with your password. Orders that waited go out by themselves.'],
];

export function EmergencyPage() {
  usePageTitle('Emergency & alerts');
  const { data, error, reload } = useLoad<any>('/api/admin/guard');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState<'none' | 'lock' | 'open' | 'out'>('none');
  const [reason, setReason] = useState(''); const [pw, setPw] = useState('');
  const [low, setLow] = useState<string | null>(null); const [mins, setMins] = useState<string | null>(null);
  if (error) return <Alert>{error}</Alert>;
  if (!data) return <Loading />;
  const g = data.guard; const may = data.owner && !busy;
  const run = async (fn: () => Promise<any>, text: string | ((r: any) => string)) => {
    setBusy(true); setMsg(null);
    try { const r = await fn(); setMsg({ ok: true, text: typeof text === 'string' ? text : text(r) }); setAsk('none'); setReason(''); setPw(''); setLow(null); setMins(null); reload(); }
    catch (e) { setMsg({ ok: false, text: errMsg(e) }); } finally { setBusy(false); }
  };
  const rule = (b: any, text: string) => run(() => put('/api/admin/guard', b), text);
  const lowMinor = low === null ? g.low_balance_minor : cedisToMinor(low); const minutes = mins === null ? g.auto_refund_after_minutes : Number(mins);
  return (
    <>
      <div className="admin-head"><h1>Emergency & alerts</h1></div>
      {!data.owner && <Alert kind="info">Only the owner can change anything on this page.</Alert>}
      {msg && <div style={{ margin: '0 0 12px' }}><Alert kind={msg.ok ? 'success' : 'error'}>{msg.text}</Alert></div>}

      <Panel title="Lock the whole website" action={<StatusPill status={g.lockdown ? 'failed' : 'success'} label={g.lockdown ? 'Locked' : 'Open'} />}>
        {g.lockdown ? (
          <>
            <p className="small" style={{ marginTop: 0 }}><b>Locked since {dateTime(g.lockdown_at)}.</b> Nobody can buy, no money can go out, and only you can change things. {data.waiting ? `${data.waiting} paid ${data.waiting === 1 ? 'order is' : 'orders are'} waiting safely.` : 'No paid order is waiting.'}</p>
            {ask === 'open' ? (
              <form className="inline-form" onSubmit={(e) => { e.preventDefault(); if (pw) run(() => post('/api/admin/guard/unlock', { password: pw }), 'The website is open. Waiting orders go out within 2 minutes.'); }}>
                <Field label="Your password"><Input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" /></Field>
                <div className="row"><button type="button" className="btn btn-ghost" onClick={() => setAsk('none')}>Back</button><button className="btn btn-dark" disabled={!may || !pw}>{busy ? <Spinner /> : 'Open the website'}</button></div>
              </form>
            ) : <button className="btn btn-dark btn-block" disabled={!may} onClick={() => setAsk('open')}>Open the website again</button>}
          </>
        ) : (
          <>
            <p className="small" style={{ marginTop: 0 }}>Use this if you think somebody got in, or something is very wrong. Buying stops, paid orders wait safely, refunds and withdrawals stop, and everybody except you is signed out. Nothing is deleted.</p>
            {ask === 'lock' ? (
              <form className="inline-form" onSubmit={(e) => { e.preventDefault(); if (reason.trim().length >= 3) run(() => post('/api/admin/guard/lock', { reason: reason.trim() }), 'The website is locked.'); }}>
                <Field label="Why are you locking it?"><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Example: strange withdrawals" maxLength={200} /></Field>
                <div className="row"><button type="button" className="btn btn-ghost" onClick={() => setAsk('none')}>Back</button><button className="btn btn-danger" disabled={!may || reason.trim().length < 3}>{busy ? <Spinner /> : 'Lock it now'}</button></div>
              </form>
            ) : <button className="btn btn-danger btn-block btn-lg" disabled={!may} onClick={() => setAsk('lock')}>Lock the website</button>}
          </>
        )}
      </Panel>

      <Panel title="Pause one part">
        <h3 className="em-h">Networks</h3>
        {data.networks.map((n: any) => <Flip key={n.code} label={n.name} note={n.on ? undefined : 'Hidden from customers. Orders already paid still go out.'} on={n.on} disabled={!may} set={(on) => run(() => put(`/api/admin/guard/networks/${n.code}`, { on }), `${n.name} is ${on ? 'on' : 'off'}.`)} />)}
        <h3 className="em-h">Ways to pay</h3>
        {([['pay_momo', 'Mobile Money'], ['pay_card', 'Card'], ['pay_wallet', 'Wallet']] as const).map(([k, l]) => <Flip key={k} label={l} on={g[k]} disabled={!may} set={(on) => rule({ [k]: on }, `${l} is ${on ? 'on' : 'off'}.`)} />)}
        <h3 className="em-h">Suppliers</h3>
        {data.suppliers.length === 0 ? <p className="small muted">No supplier is connected yet.</p> : data.suppliers.map((s: any) => <Flip key={s.id} label={s.name} note={s.balanceMinor !== null ? `Money there: ${ghs(s.balanceMinor)}` : undefined} on={s.on} disabled={!may} set={(on) => run(() => patch(`/api/admin/suppliers/${s.id}`, { is_enabled: on, notes: s.notes ?? null }), `${s.name} is ${on ? 'on' : 'off'}.`)} />)}
        <p className="small muted" style={{ marginBottom: 0 }}>To stop one bundle only, switch it off in <Link to="/admin/products" className="link">Products</Link>. The second supplier is set in <Link to="/admin/suppliers" className="link">Suppliers & routing</Link>.</p>
      </Panel>

      <Panel title="Alerts and safety rules">
        <form className="em-amt" onSubmit={(e) => { e.preventDefault(); if (lowMinor !== null && lowMinor >= 0) rule({ low_balance_minor: lowMinor }, lowMinor ? `You get an alert when a supplier has less than ${ghs(lowMinor)}.` : 'The low money alert is off.'); }}>
          <Field label="Tell me when a supplier has less than (GHS)" hint="Put 0 to stop this alert."><Input inputMode="decimal" value={low ?? minorToCedis(g.low_balance_minor)} onChange={(e) => setLow(e.target.value.replace(/[^\d.]/g, ''))} disabled={!data.owner} /></Field>
          <button className="btn btn-dark" disabled={!may || low === null || lowMinor === null}>Save</button>
        </form>
        <Flip label="Tell me when a supplier changes a price" note="Checked every few hours. Your own prices never change by themselves." on={g.price_alerts} disabled={!may} set={(on) => rule({ price_alerts: on }, on ? 'Price alerts are on.' : 'Price alerts are off.')} />
        <Flip label="Refund failed orders by itself" note={data.refundByHand ? 'Not working now, because refunds are set to be paid by you with MoMo.' : 'Only when the supplier confirms that nothing was delivered. If there is any doubt, you are asked.'} on={g.auto_refund_failed} disabled={!may} set={(on) => rule({ auto_refund_failed: on }, on ? 'Automatic refunds are on.' : 'Automatic refunds are off.')} />
        {g.auto_refund_failed && (
          <form className="em-amt" onSubmit={(e) => { e.preventDefault(); rule({ auto_refund_after_minutes: minutes }, `A failed order is refunded after ${minutes} minutes.`); }}>
            <Field label="Wait this long first (minutes)" hint="This gives you time to send the order again."><Input inputMode="numeric" value={mins ?? String(g.auto_refund_after_minutes)} onChange={(e) => setMins(e.target.value.replace(/\D/g, ''))} disabled={!data.owner} /></Field>
            <button className="btn btn-dark" disabled={!may || mins === null || !(minutes >= 15 && minutes <= 2880)}>Save</button>
          </form>
        )}
        <Flip label="Show the live deliveries page" note="Real orders only. Part of each number is hidden." on={data.livePage} disabled={!may} set={(on) => run(() => put('/api/admin/settings/live_page', { enabled: on }), on ? 'The page is on.' : 'The list is hidden.')} />
        <Flip label="Ask customers to confirm the number before they pay" on={g.confirm_number} disabled={!may} set={(on) => rule({ confirm_number: on }, on ? 'Customers must confirm the number.' : 'Customers are not asked to confirm the number.')} />
      </Panel>

      <Panel title="Supplier price changes">
        {data.priceChanges.length === 0 ? <p className="small muted" style={{ margin: 0 }}>No supplier changed a price in the last 14 days.</p> : (
          <>{data.priceChanges.map((p: any, i: number) => <div key={i} className="em-price"><span><b>{p.network} {p.gb}GB</b><span className="small muted">{p.supplier}, {dateTime(p.at)}</span></span><span>{ghs(p.wasMinor)} to <b style={{ color: p.nowMinor > p.wasMinor ? 'var(--danger)' : 'var(--success)' }}>{ghs(p.nowMinor)}</b><span className="small muted">{p.nowMinor > p.wasMinor ? 'Went up' : 'Went down'}</span></span></div>)}</>
        )}
      </Panel>

      <Panel title="Sign everybody out">
        <p className="small" style={{ marginTop: 0 }}>{data.signedIn} {data.signedIn === 1 ? 'person is' : 'people are'} signed in now. This signs out every customer, agent and team member except you. They can sign in again with their password.</p>
        {ask === 'out' ? <div className="row"><button className="btn btn-ghost" onClick={() => setAsk('none')}>Back</button><button className="btn btn-danger" disabled={!may} onClick={() => run(() => post('/api/admin/guard/sign-out-all', {}), (r) => `${r.signedOut} ${r.signedOut === 1 ? 'device was' : 'devices were'} signed out.`)}>{busy ? <Spinner /> : 'Yes, sign everybody out'}</button></div>
          : <button className="btn btn-light" disabled={!may} onClick={() => setAsk('out')}>Sign everybody out</button>}
      </Panel>

      <Panel title="What to do if the website is attacked">
        <ol className="em-plan">{PLAN.map(([t, d]) => <li key={t}><b>{t}</b><span>{d}</span></li>)}</ol>
      </Panel>
    </>
  );
}
