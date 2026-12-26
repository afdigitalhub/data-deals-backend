// Scheduled orders: the form and the list, used by customers and by the admin.
import { useEffect, useState, type ReactNode } from 'react';
import { useApp } from '../lib/app-state';
import { NETWORK_META, dataSize, ghs, normalizePhone } from '../lib/format';
import { Link } from '../lib/router';
import { PhoneInput } from './BuyWidget';
import { Alert, Field, NetworkBadge, Select, Spinner, StatusPill, errMsg } from './ui';

export interface Sched { id: number; productId: number; network: string; bundle: string; dataMb: number | null; phone: string; repeat: string; nextAt: string; retryAt: string | null; timesLeft: number | null; priceMinor: number; anyPrice: boolean; status: string; why: string | null; byAdmin: boolean; runs: { dueAt: string; result: string; orderRef: string | null; note: string | null }[]; customer?: string; customerPhone?: string; walletMinor?: number }
export const REPEAT: Record<string, string> = { once: 'One time', daily: 'Every day', weekly: 'Every week', monthly: 'Every month' };
// Ghana time is UTC all year, so what the customer picks is exactly what is stored.
export const gh = (d: string) => new Date(d).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const TIMES = Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`);
const label = (t: string) => { const h = Number(t.slice(0, 2)); return `${h % 12 || 12}:${t.slice(3)} ${h < 12 ? 'am' : 'pm'}`; };

export function ScheduleForm({ start, onSave, onClose, saveLabel, top }: { start?: Partial<Sched>; onSave: (b: any) => Promise<void>; onClose?: () => void; saveLabel: string; top?: ReactNode }) {
  const { products, loadProducts, config } = useApp();
  const at = start?.nextAt && new Date(start.nextAt).getTime() > Date.now() ? new Date(start.nextAt) : null;
  const [net, setNet] = useState(start?.network || 'MTN'); const [pid, setPid] = useState(start?.productId || 0); const [phone, setPhone] = useState(start?.phone || '');
  const [date, setDate] = useState(at ? day(at.getTime()) : day(Date.now() + 86_400_000)); const [time, setTime] = useState(at ? at.toISOString().slice(11, 16) : '08:00');
  const [rep, setRep] = useState(start?.repeat || 'once'); const [times, setTimes] = useState(start?.timesLeft && start.repeat !== 'once' ? String(start.timesLeft) : ''); const [any, setAny] = useState(!!start?.anyPrice);
  const [ok, setOk] = useState(false); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  useEffect(() => { loadProducts().catch(() => {}); }, [loadProducts]);
  useEffect(() => setOk(false), [phone]);
  const list = (products || []).filter((p) => p.kind === 'data' && p.network === net && (!p.soldOut || p.id === pid)).sort((a, b) => (a.dataMb || 0) - (b.dataMb || 0)); const p = list.find((x) => x.id === pid); const n = normalizePhone(phone);
  const save = async () => {
    if (!p) return setErr('Choose a bundle'); if (!n) return setErr('Enter a Ghana mobile number with 10 digits'); if (!ok) return setErr(`Please tick the box to confirm that ${n} is right.`);
    const iso = `${date}T${time}:00.000Z`; if (!date || new Date(iso).getTime() < Date.now() + 5 * 60_000) return setErr('Choose a time at least 5 minutes from now.');
    setBusy(true); setErr(null); try { await onSave({ product_id: pid, phone: n, repeat: rep, at: iso, times: rep === 'once' || !Number(times) ? null : Number(times), any_price: any }); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  const times48 = TIMES.includes(time) ? TIMES : [...TIMES, time].sort();
  return (
    <div className="card sch-form">
      {top}
      <div className="calc-nets" role="radiogroup" aria-label="Network">{(config?.networks || []).map((x) => <button key={x.code} type="button" role="radio" aria-checked={net === x.code} className={`chip ${net === x.code ? 'active' : ''}`} onClick={() => { setNet(x.code); setPid(0); }}>{NETWORK_META[x.code]?.name || x.name}</button>)}</div>
      <Field label="Bundle"><Select value={String(pid)} onChange={(e) => { setPid(Number(e.target.value)); setErr(null); }}><option value="0">{list.length ? 'Choose a size' : 'Nothing on sale right now'}</option>{list.map((x) => <option key={x.id} value={x.id}>{dataSize(x.dataMb)}, {ghs((x.priceMinor || 0) + x.feeMinor)}</option>)}</Select></Field>
      <label className="step-label" htmlFor="sch-phone" style={{ display: 'block' }}>Number that receives it</label>
      <PhoneInput id="sch-phone" value={phone} onChange={(v) => { setPhone(v); setErr(null); }} network={net} />
      <div className="sch-two" style={{ marginTop: 14 }}>
        <Field label="Date"><input type="date" className="input" value={date} min={day(Date.now())} max={day(Date.now() + 365 * 86_400_000)} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label="Time (Ghana)"><Select value={time} onChange={(e) => setTime(e.target.value)}>{times48.map((t) => <option key={t} value={t}>{label(t)}</option>)}</Select></Field>
      </div>
      <div className="step-label">How often</div>
      <div className="sch-rep" role="radiogroup" aria-label="How often">{Object.entries(REPEAT).map(([v, l]) => <button key={v} type="button" role="radio" aria-checked={rep === v} className={`chip ${rep === v ? 'active' : ''}`} onClick={() => setRep(v)}>{l}</button>)}</div>
      {rep !== 'once' && <Field label="How many times" hint="Leave it empty to continue until it is stopped."><input className="input" inputMode="numeric" value={times} placeholder="No end" onChange={(e) => setTimes(e.target.value.replace(/\D/g, '').slice(0, 3))} /></Field>}
      <label className="check" style={{ margin: '4px 0 14px' }}><input type="checkbox" checked={any} onChange={(e) => setAny(e.target.checked)} /><span>If the price goes up, still send it. Without this, we ask first.</span></label>
      {n && <label className={`number-ok${ok ? ' on' : ''}`} style={{ marginBottom: 14 }}><input type="checkbox" checked={ok} onChange={(e) => { setOk(e.target.checked); if (e.target.checked) setErr(null); }} /><span>Yes, <b>{n}</b> is the right number</span></label>}
      {err && <div style={{ marginBottom: 12 }}><Alert>{err}</Alert></div>}
      <div className="row"><button className="btn btn-dark btn-lg" disabled={busy} onClick={save}>{busy ? <Spinner /> : saveLabel}</button>{onClose && <button className="btn btn-ghost" onClick={onClose}>Close</button>}</div>
    </div>
  );
}

export function ScheduleCard({ s, onEdit, onStop, busy, admin }: { s: Sched; onEdit: () => void; onStop: () => void; busy: boolean; admin?: boolean }) {
  const [ask, setAsk] = useState(false); const [more, setMore] = useState(false); const open = s.status === 'active' || s.status === 'paused'; const short = admin && s.walletMinor !== undefined && s.status === 'active' && s.walletMinor < s.priceMinor;
  return (
    <article className={`card sch${open ? '' : ' over'}`}>
      <div className="cart-top"><NetworkBadge code={s.network} /><div><b>{NETWORK_META[s.network]?.name} {s.dataMb ? dataSize(s.dataMb) : s.bundle}</b><span className="cart-num">{s.phone}</span></div><b className="cart-price">{ghs(s.priceMinor)}</b></div>
      {admin && <p className="small" style={{ margin: '10px 0 0' }}>For <b>{s.customer}</b>{s.customerPhone ? `, ${s.customerPhone}` : ''}. Wallet {ghs(s.walletMinor ?? 0)}{short ? <b style={{ color: 'var(--danger)' }}> (not enough)</b> : ''}.</p>}
      <p className="sch-when">{s.status === 'active' ? <><b>{gh(s.nextAt)}</b><span>{REPEAT[s.repeat]}{s.repeat !== 'once' && s.timesLeft ? `, ${s.timesLeft} more time${s.timesLeft === 1 ? '' : 's'}` : ''}</span></> : <StatusPill status={s.status === 'paused' ? 'warn' : 'neutral'} label={s.status === 'paused' ? 'Paused' : s.status === 'done' ? 'Finished' : 'Cancelled'} />}</p>
      {s.why && open && <div style={{ marginTop: 10 }}><Alert kind="warn">{s.why}{s.retryAt && s.status === 'active' ? ` We try again at ${gh(s.retryAt).slice(-5)}.` : ''}</Alert></div>}
      {s.byAdmin && !admin && <p className="small muted" style={{ margin: '8px 0 0' }}>Set up for you by RICHIE’S DATA CENTER.</p>}
      {more && <ul className="sch-runs">{s.runs.map((r) => <li key={r.dueAt}><span>{gh(r.dueAt)}</span>{r.result === 'sent' ? (r.orderRef ? <Link to={admin ? `/admin/orders/${r.orderRef}` : `/order/${r.orderRef}`} className="link">Sent</Link> : <b>Sent</b>) : <span className="danger-text">Missed. {r.note}</span>}</li>)}</ul>}
      <div className="cart-acts">
        {ask ? <><button className="btn btn-danger btn-sm" disabled={busy} onClick={() => { setAsk(false); onStop(); }}>Yes, cancel it</button><button className="btn btn-light btn-sm" onClick={() => setAsk(false)}>Keep it</button></> : <>
          {open && <button className="btn btn-light btn-sm" onClick={onEdit}>{s.status === 'paused' ? 'Start again' : 'Change'}</button>}
          {open && <button className="btn btn-ghost btn-sm" onClick={() => setAsk(true)}>Cancel</button>}
          {s.runs.length > 0 && <button className="btn btn-ghost btn-sm" aria-expanded={more} onClick={() => setMore(!more)}>{more ? 'Hide history' : 'History'}</button>}
        </>}
      </div>
    </article>
  );
}
