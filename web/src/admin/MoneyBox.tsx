// "My money" on the dashboard: money with suppliers, what is not the owner's, and what he can take. The buttons only write notes; no money moves.
import { useState } from 'react';
import { del, post } from '../lib/api';
import { dateOnly, ghs } from '../lib/format';
import { Alert, Field, Input, Modal, Select, Spinner, errMsg } from '../components/ui';
import { useLoad } from './common';

export function MoneyBox({ canWrite }: { canWrite: boolean }) {
  const { data, error, reload } = useLoad<any>('/api/admin/money');
  const [open, setOpen] = useState<'topup' | 'takeout' | null>(null);
  const [sup, setSup] = useState(''); const [amount, setAmount] = useState(''); const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const m = data?.money;
  if (error && !m) return <section className="mny" aria-label="My money"><h2>My money</h2><p className="small muted">Could not load it. Check your connection.</p><button type="button" className="btn btn-light btn-sm" onClick={() => reload()}>Try again</button></section>;
  if (!m) return <section className="mny" aria-label="My money"><h2>My money</h2><div className="skeleton" style={{ height: 150, borderRadius: 12 }} /></section>;
  const show = (k: 'topup' | 'takeout') => { setErr(null); setAmount(''); setNote(''); setSup(String(m.suppliers[0]?.id ?? '')); setOpen(k); };
  const save = async () => {
    setBusy(true); setErr(null);
    try {
      if (open === 'topup') await post('/api/admin/books/topups', { supplier_id: Number(sup), amount: Number(amount), note: note || undefined });
      else await post('/api/admin/money/takeouts', { amount: Number(amount), note: note || undefined });
      setOpen(null); reload();
    } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  const remove = async (x: any) => { if (!confirm(`Remove this ${x.kind === 'topup' ? 'deposit' : 'amount taken'} of ${ghs(x.amountMinor)} from your notes?`)) return; try { await del(x.kind === 'topup' ? `/api/admin/books/topups/${x.id}` : `/api/admin/money/takeouts/${x.id}`); reload(); } catch (e) { setErr(errMsg(e)); } };
  const L = ({ name, v, sub, minus, sum }: { name: string; v: number; sub?: string; minus?: boolean; sum?: boolean }) => <li className={sum ? 'is-sum' : ''}><span>{name}{sub && <small>{sub}</small>}</span><b>{minus && v > 0 ? '− ' : ''}{ghs(v)}</b></li>;
  const N = m.notMine; const c = (x: any, w: string) => `${x.n} order${x.n === 1 ? "" : "s"}, ${w}`;
  const left = m.canTakeMinor;
  return (
    <section className="mny" aria-label="My money">
      <h2>My money</h2>
      <div className="mny-take">
        <span>{left >= 0 ? 'You can take or invest up to' : 'You took more than your profit by'}</span>
        <b>{ghs(Math.abs(left))}</b>
        <small>Your profit from delivered orders since the start. Agents' profit, supplier cost, Paystack fees and undelivered orders are already out of it.</small>
      </div>
      {canWrite && <div className="mny-acts"><button type="button" className="btn btn-yellow" onClick={() => show('topup')}>I paid a supplier</button><button type="button" className="btn btn-light" onClick={() => show('takeout')}>I took money out</button></div>}
      <ul className="rec-list">
        {m.suppliers.map((s: any) => <li key={s.id}><span>{s.name}</span><b>{s.balanceMinor === null ? 'Not reported' : ghs(s.balanceMinor)}</b></li>)}
        <L sum name="With all suppliers now" v={m.supplierTotalMinor} />
      </ul>
      <details className="mny-more"><summary>Money that is not mine <b>{ghs(N.totalMinor)}</b></summary>
        <ul className="rec-list">
          <L name="Agents' profit to pay" v={N.agentsMinor} /><L name="Customers' wallets" v={N.walletsMinor} />
          <L name="Failed orders" sub={c(N.held.failed, 'to refund or send again')} v={N.held.failed.minor} /><L name="Reviewing" sub={c(N.held.reviewing, 'not delivered')} v={N.held.reviewing.minor} /><L name="On hold" sub={c(N.held.hold, 'waiting')} v={N.held.hold.minor} />
          {N.held.refunding.n > 0 && <L name="Refunds on the way" v={N.held.refunding.minor} />}<L name="Still sending" sub={c(N.held.sending, 'yours only after delivery')} v={N.sendingMinor} />
          <L sum name="Total not mine" v={N.totalMinor} />
        </ul>
      </details>
      <details className="mny-more"><summary>How it is counted</summary>
        <ul className="rec-list">
          <li className="rec-cols3"><span /><b>Today</b><b>Total</b></li>
          {[['Paid to suppliers (your notes)', m.depositedTodayMinor, m.depositedMinor], ['Used on delivered orders', m.usedTodayMinor, m.usedMinor], ['My profit, delivered', m.profitTodayMinor, m.profitMinor]].map(([a, b, d]: any) => <li key={a} className="rec-cols3"><span>{a}</span><b>{ghs(b)}</b><b>{ghs(d)}</b></li>)}
          {m.handMinor > 0 && <L minus name="Wallet money you added by hand" sub="Tests and gifts. No customer paid it." v={m.handMinor} />}
          <L minus name="You already took" v={m.tookMinor} />
          <L sum name="You can take" v={Math.max(0, left)} />
        </ul>
        <p className="small muted" style={{ margin: '8px 0 0' }}>Take it only from money that is already in your bank or MoMo. If you used the profit to pay a supplier, it is with the supplier now, so do not take it again.</p>
        {m.recent.length > 0 && <ul className="mny-notes">{m.recent.map((x: any) => <li key={x.kind + x.id}><span><b>{x.kind === 'topup' ? `Paid ${x.name}` : 'Took out'}</b><small>{dateOnly(x.at)}{x.note ? `, ${x.note}` : ''}</small></span><b>{ghs(x.amountMinor)}</b>{canWrite && <button type="button" className="btn btn-ghost btn-sm" onClick={() => remove(x)}>Remove</button>}</li>)}</ul>}
      </details>
      {err && !open && <Alert>{err}</Alert>}
      {open && (
        <Modal title={open === 'topup' ? 'I paid a supplier' : 'I took money out'} onClose={() => setOpen(null)}>
          <p className="small muted" style={{ marginTop: 0 }}>{open === 'topup' ? 'Pay the supplier first, then write the amount here. This is your own record. It does not send money.' : 'Write what you took for yourself or to invest. This is your own record. It does not send money.'}</p>
          {open === 'topup' && <Field label="Supplier"><Select value={sup} onChange={(e) => setSup(e.target.value)}>{m.suppliers.map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>}
          <Field label="Amount (GHS)"><Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} placeholder="0.00" /></Field>
          {open === 'takeout' && Number(amount) * 100 > Math.max(0, left) && <div style={{ marginBottom: 12 }}><Alert kind="warn">This is more than your profit. You would be using money for suppliers, agents or customers.</Alert></div>}
          <Field label="Note (optional)"><Input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} /></Field>
          {err && <div style={{ marginBottom: 12 }}><Alert>{err}</Alert></div>}
          <button type="button" className="btn btn-dark btn-block" disabled={busy || !(Number(amount) > 0) || (open === 'topup' && !sup)} onClick={save}>{busy ? <Spinner /> : 'Save'}</button>
        </Modal>
      )}
    </section>
  );
}
