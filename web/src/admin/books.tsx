// The owner's audit page: money received, what each supplier store used and has left, and profit. Day or week.
import { useState } from 'react';
import { del, post } from '../lib/api';
import { dateOnly, ghs, timeAgo } from '../lib/format';
import { usePageTitle } from '../lib/router';
import { Alert, Field, Input, Loading, Select, Spinner, errMsg } from '../components/ui';
import { Panel, useLoad } from './common';
import { RecordTable } from './RecordBox';
import { useApp } from '../lib/app-state';

const today = () => new Date().toISOString().slice(0, 10);
const Row = ({ label, value, sub, strong, warn }: { label: string; value: string; sub?: string; strong?: boolean; warn?: boolean }) => (
  <div className="list-row" style={{ alignItems: 'flex-start' }}>
    <div style={{ flex: 1, minWidth: 0 }}><span style={{ fontWeight: strong ? 800 : 500 }}>{label}</span>{sub && <div className="tiny muted">{sub}</div>}</div>
    <b style={{ color: warn ? 'var(--danger)' : undefined, fontSize: strong ? '1.05rem' : undefined, whiteSpace: 'nowrap' }}>{value}</b>
  </div>
);

/** The owner's own copy of every record, as one file. */
function BackupPanel() {
  const { user } = useApp();
  const [code, setCode] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState(''); const [ok, setOk] = useState('');
  if (user?.role !== 'owner') return null;
  const go = async () => {
    setBusy(true); setErr(''); setOk('');
    try {
      const r = await fetch('/api/admin/backup', { method: 'POST', credentials: 'same-origin', headers: { 'X-Requested-With': 'datadeals', 'Content-Type': 'application/json' }, body: JSON.stringify({ code: code.trim() }) });
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error?.message || 'The download did not work. Please try again.');
      const file = await r.blob(); const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = `richies-backup-${today()}.jsonl.gz`; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
      setOk(`Your backup is downloaded (${file.size > 1048576 ? `${(file.size / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(file.size / 1024))} KB`}). Keep it private: it has your customers’ numbers.`); setCode('');
    } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  return (
    <Panel title="Download a backup">
      <p className="small muted" style={{ marginTop: 0 }}>One file with all your orders, customers, agents, prices and money records. Passwords are not in it.</p>
      <Field label="Code from your Authenticator app"><Input inputMode="numeric" autoComplete="one-time-code" value={code} maxLength={20} onChange={(e) => setCode(e.target.value)} placeholder="6 numbers" /></Field>
      {err && <div style={{ marginBottom: 10 }}><Alert>{err}</Alert></div>}{ok && <div style={{ marginBottom: 10 }}><Alert kind="success">{ok}</Alert></div>}
      <button className="btn btn-dark btn-block" disabled={busy || code.trim().length < 6} onClick={go}>{busy ? <Spinner /> : 'Download backup'}</button>
    </Panel>
  );
}

export function BooksPage() {
  usePageTitle('Daily and weekly audit');
  const [range, setRange] = useState<'day' | 'week'>('day');
  const [day, setDay] = useState(today());
  const [live, setLive] = useState(0);
  const { data, error, loading, reload } = useLoad<any>(`/api/admin/books?range=${range}&day=${day}${live ? '&live=1' : ''}`, [live]);
  const [sup, setSup] = useState('');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const addTopup = async () => {
    setBusy(true); setErr(null); setOk(null);
    try {
      await post('/api/admin/books/topups', { supplier_id: Number(sup || data?.suppliers?.[0]?.id), amount: Number(amount), date: day, note: note || undefined });
      setOk('Top-up saved.'); setAmount(''); setNote(''); reload();
    } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  const remove = async (id: number) => { try { await del(`/api/admin/books/topups/${id}`); reload(); } catch (e) { setErr(errMsg(e)); } };
  const r = data?.received; const s = data?.sales;
  const period = data ? (data.from === data.to ? dateOnly(data.to) : `${dateOnly(data.from)} to ${dateOnly(data.to)}`) : '';
  return (
    <>
      <div className="admin-head"><h1>Daily and weekly audit</h1><button className="btn btn-light btn-sm" onClick={() => { setLive(live + 1); }}>{loading ? <Spinner /> : 'Check balances now'}</button></div>
      <RecordTable />
      <div className="row" style={{ marginBottom: 12, gap: 8, flexWrap: 'wrap' }}>
        <button className={`btn btn-sm ${range === 'day' ? 'btn-dark' : 'btn-light'}`} onClick={() => setRange('day')}>One day</button>
        <button className={`btn btn-sm ${range === 'week' ? 'btn-dark' : 'btn-light'}`} onClick={() => setRange('week')}>Week (7 days)</button>
        <input type="date" className="input" style={{ maxWidth: 170 }} value={day} max={today()} onChange={(e) => e.target.value && setDay(e.target.value)} aria-label={range === 'week' ? 'Last day of the week' : 'Day'} />
      </div>
      {error && <Alert>{error}</Alert>}
      {!data ? <Loading /> : (
        <>
          <p className="small muted" style={{ marginTop: 0 }}>{range === 'week' ? 'The 7 days ending ' : ''}{period}. Ghana time. Test orders are never counted.</p>

          <Panel title="Summary">
            <p className="tiny muted" style={{ margin: '0 0 6px' }}>Money put into each supplier</p>
            {data.suppliers.map((x: any) => <Row key={x.id} label={x.name} value={ghs(x.topupsMinor)} />)}
            <Row strong label="Total deposited" value={ghs(data.supplierTotals.depositedMinor)} />
            <p className="tiny muted" style={{ margin: '12px 0 6px' }}>Profit from each supplier</p>
            {data.suppliers.map((x: any) => <Row key={x.id} label={x.name} value={ghs(x.profitMinor)} sub={`${x.deliveredCount} delivered`} />)}
            <Row strong label="Profit before agents and Paystack" value={ghs(s.profitMinor)} sub="Sales minus supplier cost. Your final profit is in My records above." />
            <p className="tiny muted" style={{ margin: '12px 0 6px' }}>Money received in payment</p>
            <Row strong label="Total received" value={ghs(r.totalMinor)} sub={`${r.count} payment${r.count === 1 ? '' : 's'} through Paystack`} />
            <p className="tiny muted" style={{ margin: '10px 0 0' }}>Your record is emailed every night at about 11:45pm, the final one every morning after 7am, and the full week every Sunday night and Monday morning.</p>
          </Panel>

          <Panel title="1. Money the system received">
            <Row strong label="Total received" value={ghs(r.totalMinor)} sub={`${r.count} payment${r.count === 1 ? '' : 's'} through Paystack. Compare with your Paystack total.`} />
            <Row label="Orders delivered" value={ghs(r.delivered.minor)} sub={`${r.delivered.n} payment${r.delivered.n === 1 ? '' : 's'}`} />
            <Row label="Orders still waiting" value={ghs(r.waiting.minor)} sub={`${r.waiting.n}. Paid, not delivered yet`} />
            <Row label="Orders needing attention" value={ghs(r.attention.minor)} sub={`${r.attention.n}. Paid, not delivered: needs review or failed`} warn={r.attention.n > 0} />
            <Row label="Refunded" value={ghs(r.refunded.minor)} sub={`${r.refunded.n}`} />
            <Row label="Customer wallet top-ups" value={ghs(r.deposits.minor)} sub={`${r.deposits.n}. Money kept in customer wallets`} />
            {r.other.n > 0 && <Row label="Other" value={ghs(r.other.minor)} sub={`${r.other.n}`} />}
            <Row label="Paystack fees (as recorded)" value={ghs(r.feesMinor)} sub="Taken by Paystack before the money reaches you" />
          </Panel>

          <Panel title="2. Sales and profit">
            <Row label="Sales (delivered orders)" value={ghs(s.minor)} sub={`${s.count} order${s.count === 1 ? '' : 's'} delivered${data.walletOrders.n ? `, ${data.walletOrders.n} paid from wallets (${ghs(data.walletOrders.minor)})` : ''}`} />
            <Row label="Cost taken by suppliers" value={ghs(s.costMinor)} />
            <Row strong label="Profit (sales minus supplier cost)" value={ghs(s.profitMinor)} sub="Before agent commissions and Paystack fees" />
            {s.noCost > 0 && <div style={{ marginTop: 8 }}><Alert kind="warn">{s.noCost} delivered order{s.noCost === 1 ? ' has' : 's have'} no supplier cost recorded, so the profit may be a little high.</Alert></div>}
          </Panel>

          <Panel title="3. Supplier stores">
            {data.suppliers.length === 0 ? <p className="muted">No supplier used in this period.</p> : data.suppliers.map((x: any) => (
              <div key={x.id} className="card" style={{ marginBottom: 10 }}>
                <b>{x.name}</b>
                <Row label="Money you put in (this period)" value={ghs(x.topupsMinor)} sub="From the top-ups you record below" />
                <Row label="Amount used" value={ghs(x.usedMinor)} sub={`${x.deliveredCount} order${x.deliveredCount === 1 ? '' : 's'}${x.gb ? `, ${x.gb} GB` : ''}`} />
                <Row label="Profit from this supplier" value={ghs(x.profitMinor)} />
                <Row strong warn={x.needTopUp} label="Balance left in the store" value={x.balanceMinor === null ? 'Not available' : ghs(x.balanceMinor)}
                  sub={x.balanceMinor === null ? 'This supplier does not report a balance. Check it in their store.' : `${x.balanceCheckedAt ? 'Checked ' + timeAgo(x.balanceCheckedAt) : ''}${x.daysCover !== null ? `. About ${x.daysCover} day${x.daysCover === 1 ? '' : 's'} of orders` : ''}`} />
                {x.needTopUp && <Alert kind="warn">Top up soon so orders do not fail.</Alert>}
              </div>
            ))}
          </Panel>

          {range === 'week' && (
            <Panel title="Day by day">
              {data.days.map((d: any) => <Row key={d.day} label={dateOnly(d.day)} value={`Profit ${ghs(d.profitMinor)}`} sub={`Received ${ghs(d.receivedMinor)} · Sales ${ghs(d.salesMinor)} · Cost ${ghs(d.costMinor)} · ${d.delivered} delivered`} />)}
            </Panel>
          )}

          <Panel title="Record money you put into a supplier store">
            <p className="small muted" style={{ marginTop: 0 }}>Suppliers do not tell us about your deposits, so write each one here. It is saved on the day shown above.</p>
            <>
                <Field label="Supplier"><Select value={sup} onChange={(e) => setSup(e.target.value)}>{(data.suppliers as any[]).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select></Field>
                <Field label="Amount (GHS)"><Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
                <Field label="Note (optional)"><Input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} /></Field>
                {err && <div style={{ marginBottom: 10 }}><Alert>{err}</Alert></div>}
                {ok && <div style={{ marginBottom: 10 }}><Alert kind="success">{ok}</Alert></div>}
                <button className="btn btn-dark btn-block" disabled={busy || !(Number(amount) > 0) || data.suppliers.length === 0} onClick={addTopup}>{busy ? <Spinner /> : 'Save top-up'}</button>
              </>
            {data.topups.length > 0 && <div style={{ marginTop: 14 }}>
              {data.topups.map((t: any) => (
                <div key={t.id} className="list-row"><div style={{ flex: 1 }}><b>{t.supplier}</b><div className="tiny muted">{dateOnly(t.at)}{t.note ? ` · ${t.note}` : ''}</div></div><b>{ghs(t.amountMinor)}</b><button className="btn btn-ghost btn-sm" onClick={() => remove(t.id)}>Remove</button></div>
              ))}
            </div>}
          </Panel>
        </>
      )}
      <BackupPanel />
    </>
  );
}
