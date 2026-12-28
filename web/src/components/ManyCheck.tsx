// Many MTN numbers in one check: paste the list, see each one's answer, and copy the ones that can receive data.
import { useState, type FormEvent } from 'react';
import { post } from '../lib/api';
import { useAskAgain } from '../lib/number-check';
import { Alert, CopyButton, Spinner, errMsg } from './ui';
import { IcAlert, IcBadgeCheck, IcClock } from './icons';

export const MANY_MAX = 50;
type State = 'verified' | 'checking' | 'unverified' | 'new' | 'other' | 'invalid';
interface Row { phone: string; state: State }
const LOOK: Record<State, { cls: string; label: string }> = {
  verified: { cls: 'is-verified', label: 'Can receive data' }, other: { cls: 'is-verified', label: 'No check needed' }, checking: { cls: 'is-checking', label: 'Still checking' },
  new: { cls: 'is-new', label: 'New number' }, unverified: { cls: 'is-refused', label: 'Not verified' }, invalid: { cls: 'is-refused', label: 'Wrong number' },
};
const ORDER: State[] = ['invalid', 'unverified', 'new', 'checking', 'verified', 'other'];
/** One number on a line, or many with commas or spaces between them. "024 412 3456" on its own line is one number. */
export function splitNumbers(text: string): string[] {
  const out = text.split(/[\n,;]+/).flatMap((l) => { const t = l.trim(); return t.replace(/\D/g, '').length <= 13 ? [t] : t.split(/\s+/); }).filter((x) => /\d/.test(x));
  return [...new Set(out)];
}

export function ManyCheck() {
  const [text, setText] = useState(''); const [rows, setRows] = useState<Row[] | null>(null); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const list = splitNumbers(text); const over = list.length > MANY_MAX;
  const ask = async (numbers: string[]) => (await post('/api/public/number-check/many', { numbers })).results as Row[];
  const run = async (e: FormEvent) => { e.preventDefault(); setBusy(true); setErr(null); setRows(null); try { setRows(await ask(list)); } catch (x) { setErr(errMsg(x)); } finally { setBusy(false); } };
  const waiting = (rows ?? []).filter((r) => r.state === 'checking').map((r) => r.phone);
  useAskAgain(waiting.length > 0, text, async () => { const got = new Map((await ask(waiting)).map((r) => [r.phone, r])); setRows((cur) => cur && cur.map((r) => got.get(r.phone) ?? r)); });
  const good = (rows ?? []).filter((r) => r.state === 'verified' || r.state === 'other'); const count = (s: State[]) => (rows ?? []).filter((r) => s.includes(r.state)).length;
  const sorted = rows && [...rows].sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state));
  return (
    <>
      <form className="card" onSubmit={run} noValidate>
        <label className="mc-label" htmlFor="mc-text">Phone numbers</label>
        <textarea id="mc-text" className="textarea mc-text" rows={7} value={text} spellCheck={false} onChange={(e) => { setText(e.target.value); setRows(null); setErr(null); }} placeholder={'0244123456\n0551234567\n0591234567'} aria-describedby="mc-help" />
        <p id="mc-help" className={`tiny ${over ? 'mc-over' : 'muted'}`} style={{ margin: '6px 0 12px' }}>{over ? `You have ${list.length} numbers. Check up to ${MANY_MAX} at a time.` : `One number on each line, up to ${MANY_MAX}.`}</p>
        {err && <div style={{ marginBottom: 12 }}><Alert>{err}</Alert></div>}
        <button className="btn btn-dark btn-block btn-lg" disabled={busy || !list.length || over}>{busy ? <Spinner /> : list.length > 1 ? `Verify ${list.length} numbers` : 'Verify numbers'}</button>
      </form>
      {sorted && (
        <div className="card mc-res" role="status">
          <div className="mc-sum"><span><b>{good.length}</b>can receive data</span><span><b>{count(['unverified', 'new', 'invalid'])}</b>need attention</span><span><b>{waiting.length}</b>still checking</span></div>
          {waiting.length > 0 && <p className="small muted" style={{ margin: '0 0 10px' }}>The network has not answered for {waiting.length === 1 ? 'one number' : `${waiting.length} numbers`} yet. This page checks again by itself.</p>}
          <ul className="mc-list">{sorted.map((r) => <li key={r.phone}><b>{r.phone}</b><span className={`mc-tag num-check ${LOOK[r.state].cls}`}>{r.state === 'verified' || r.state === 'other' ? <IcBadgeCheck aria-hidden="true" /> : r.state === 'checking' ? <IcClock aria-hidden="true" /> : <IcAlert aria-hidden="true" />}{LOOK[r.state].label}</span></li>)}</ul>
          {good.length > 0 && <div style={{ marginTop: 12 }}><CopyButton text={good.map((r) => r.phone).join('\n')} label={good.length === 1 ? 'Copy the good number' : `Copy the ${good.length} good numbers`} /></div>}
        </div>)}
    </>
  );
}
