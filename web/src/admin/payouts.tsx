// How refunds and withdrawals are paid: through Paystack after the owner approves, or by hand with Mobile Money.
import { useState } from 'react';
import { post, put } from '../lib/api';
import { cedisToMinor, dateTime, ghs, minorToCedis } from '../lib/format';
import { useApp } from '../lib/app-state';
import { Alert, Field, Input, Spinner, StatusPill, errMsg } from '../components/ui';

export function PayModeSwitch({ what, paystack, onChanged }: { what: 'refunds' | 'withdrawals'; paystack: boolean; onChanged: () => void }) {
  const { user } = useApp(); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const may = user?.permissions?.includes('settings.manage') ?? false;
  const set = async (by: 'hand' | 'paystack') => { if (busy || (by === 'paystack') === paystack) return; setBusy(true); setErr(null); try { await post('/api/admin/pay-mode', { what, by }); onChanged(); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); } };
  return (
    <div className="paymode">
      <b>{what === 'refunds' ? 'Refunds are paid' : 'Withdrawals are paid'}</b>
      <div className="seg" role="radiogroup" aria-label={what === 'refunds' ? 'How refunds are paid' : 'How withdrawals are paid'}>
        <button type="button" role="radio" aria-checked={paystack} disabled={!may || busy} className={paystack ? 'active' : ''} onClick={() => set('paystack')}>By Paystack</button>
        <button type="button" role="radio" aria-checked={!paystack} disabled={!may || busy} className={!paystack ? 'active' : ''} onClick={() => set('hand')}>By me, with MoMo</button>
      </div>
      <p className="small muted">{paystack ? 'You approve each one, then Paystack sends the money. Nothing goes out without your tap.' : 'You send the Mobile Money yourself, then mark it as sent. Paystack sends nothing.'}</p>
      {err && <Alert>{err}</Alert>}
    </div>
  );
}

const num = (m: number) => `${m < 0 ? '-' : ''}${(Math.abs(m) / 100).toFixed(2)}`;
export function PayoutSummary({ o }: { o: any }) {
  return (
    <>
      <table className="table wd-kept"><caption className="sr-only">Your profit from withdrawals</caption>
        <thead><tr><th>Your profit from withdrawals</th><th className="num">Today</th><th className="num">Month</th><th className="num">All</th></tr></thead>
        <tbody>
          <tr><td>Your {o.feeBps / 100}%</td><td className="num">{num(o.keptTodayMinor)}</td><td className="num">{num(o.keptMonthMinor)}</td><td className="num">{num(o.keptTotalMinor)}</td></tr>
          <tr><td>Paystack charge</td><td className="num">{num(-o.chargeTodayMinor)}</td><td className="num">{num(-o.chargeMonthMinor)}</td><td className="num">{num(-o.chargeTotalMinor)}</td></tr>
          <tr><td><b>Left for you (GHS)</b></td><td className="num"><b>{num(o.keptTodayMinor - o.chargeTodayMinor)}</b></td><td className="num"><b>{num(o.keptMonthMinor - o.chargeMonthMinor)}</b></td><td className="num"><b>{num(o.keptTotalMinor - o.chargeTotalMinor)}</b></td></tr>
        </tbody>
      </table>
      {o.byPaystack && <p className="small muted">Paystack takes {ghs(o.transferFeeMinor)} for each transfer.{o.feeBps > 0 ? ` On a withdrawal below ${ghs(Math.ceil(o.transferFeeMinor * 10000 / o.feeBps))}, your ${o.feeBps / 100}% is smaller than that charge.` : ''}</p>}
      {o.byPaystack && <Alert kind="info"><b>Ready in your Paystack balance: {o.balanceMinor === null ? 'not known right now' : ghs(o.balanceMinor)}.</b> Withdrawals are paid from this balance. If it is low, top it up in Paystack first.</Alert>}
    </>
  );
}

/** The buttons for one withdrawal when Paystack sends the money. Returns nothing when the normal buttons should show. */
export function SendByPaystack({ w, o, onDone, onHand, onReject }: { w: any; o: any; onDone: (m: string) => void; onHand: () => void; onReject: () => void }) {
  const [ask, setAsk] = useState(false); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const net = w.amount_minor - (w.fee_minor || 0); const small = net < o.transferMinMinor; const open = ['sending', 'pending', 'otp', 'unknown'].includes(w.transfer_state);
  const go = async (path: 'send' | 'check') => {
    setBusy(true); setErr(null);
    try {
      const r = await post<{ state: string; message?: string }>(`/api/admin/withdrawals/${w.id}/${path}`, {}); setAsk(false);
      onDone(r.state === 'success' ? `${ghs(net)} was sent to ${w.momo_number}.` : r.state === 'failed' ? `Not sent. ${r.message || 'See the reason on the list.'}` : 'Paystack has it. This page changes to Paid when the money is sent.');
    } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  return (
    <div style={{ flexBasis: '100%', marginTop: 8 }}>
      {open ? <>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}><StatusPill status="pending" label={w.transfer_state === 'otp' ? 'Waiting for your code' : 'Paystack is sending it'} /><button className="btn btn-light btn-sm" disabled={busy} onClick={() => go('check')}>{busy ? <Spinner /> : 'Check'}</button></div>
        {w.transfer_error && <p className="small" style={{ margin: '6px 0 0' }}>{w.transfer_error}</p>}
        {w.transfer_started_at && <p className="tiny muted" style={{ margin: '4px 0 0' }}>Approved {dateTime(w.transfer_started_at)}</p>}
      </> : <>
        {w.transfer_state === 'failed' && <div style={{ marginBottom: 8 }}><Alert kind="warn"><b>Not sent.</b> {w.transfer_error}</Alert></div>}
        {small && <p className="small" style={{ margin: '0 0 8px' }}>Paystack sends {ghs(o.transferMinMinor)} or more. Pay this one by hand.</p>}
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {!small && (ask ? <><button className="btn btn-dark btn-sm" disabled={busy} onClick={() => go('send')}>{busy ? <Spinner /> : `Yes, send ${ghs(net)} to ${w.momo_number}`}</button><button className="btn btn-light btn-sm" disabled={busy} onClick={() => setAsk(false)}>No</button></>
            : <button className="btn btn-dark btn-sm" onClick={() => { setErr(null); setAsk(true); }}>Approve and send</button>)}
          {!ask && <button className="btn btn-light btn-sm" onClick={onHand}>Pay by hand</button>}
          {!ask && <button className="btn btn-light btn-sm" onClick={onReject}>Reject</button>}
        </div>
      </>}
      {err && <div style={{ marginTop: 8 }}><Alert>{err}</Alert></div>}
    </div>
  );
}

/** The smallest and largest withdrawal, for agents and sub agents. */
export function WithdrawLimits({ o, onSaved }: { o: any; onSaved: () => void }) {
  const { user } = useApp(); const may = user?.permissions?.includes('settings.manage') ?? false;
  const [open, setOpen] = useState(false); const [min, setMin] = useState(''); const [max, setMax] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const save = async () => {
    const a = cedisToMinor(min); const b = max.trim() ? cedisToMinor(max) : 0; if (a === null || b === null) { setErr('Type the amounts in cedis, for example 50.'); return; }
    setBusy(true); setErr(null); try { await put('/api/admin/withdraw-limits', { min_minor: a, max_minor: b }); setOpen(false); onSaved(); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  return (
    <div style={{ margin: '12px 0' }}>
      <div className="row between" style={{ gap: 8, flexWrap: 'wrap' }}><span className="small">Smallest withdrawal: <b>{ghs(o.minMinor)}</b><br />Largest at once: <b>{o.maxMinor ? ghs(o.maxMinor) : 'No limit'}</b></span>{may && !open && <button className="btn btn-light btn-sm" onClick={() => { setMin(minorToCedis(o.minMinor)); setMax(o.maxMinor ? minorToCedis(o.maxMinor) : ''); setErr(null); setOpen(true); }}>Change limits</button>}</div>
      {open && <div className="card-soft" style={{ marginTop: 10 }}>
        <Field label="Smallest withdrawal (GHS)"><Input inputMode="decimal" value={min} onChange={(e) => setMin(e.target.value)} /></Field>
        <Field label="Largest at once (GHS)" hint="Leave it empty for no limit"><Input inputMode="decimal" value={max} onChange={(e) => setMax(e.target.value)} /></Field>
        {err && <div style={{ marginBottom: 10 }}><Alert>{err}</Alert></div>}
        <div className="row" style={{ gap: 8 }}><button className="btn btn-dark btn-sm" disabled={busy} onClick={save}>{busy ? <Spinner /> : 'Save limits'}</button><button className="btn btn-light btn-sm" disabled={busy} onClick={() => setOpen(false)}>Cancel</button></div>
      </div>}
    </div>
  );
}
