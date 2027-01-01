// The owner's record at the top of the admin: orders, GB, profit, money to put aside, held money, and what Paystack pays. Day or week.
import { useEffect, useState, type ReactNode } from 'react';
import { get } from '../lib/api';
import { Link } from '../lib/router';
import { IcArrow } from '../components/icons';

const cedis = (m: number) => (Math.abs(m) / 100).toLocaleString('en-GH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const Cash = ({ v, minus }: { v: number; minus?: boolean }) => <span className="rec-cash">{(minus ? v > 0 : v < 0) ? '− ' : ''}<small>GHS</small>{cedis(v)}</span>;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const shift = (day: string, n: number) => iso(new Date(Date.parse(day + 'T00:00:00Z') + n * 86400000));
export const dayName = (d: string, long = false) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: long ? 'long' : 'short', day: 'numeric', month: long ? 'long' : 'short', timeZone: 'UTC' });

export function RecordBox() {
  const [range, setRange] = useState<'all' | 'day' | 'week'>('all');
  const [day, setDay] = useState(() => iso(new Date()));
  const [d, setD] = useState<any>(null);
  const [off, setOff] = useState(false);
  const today = iso(new Date());
  useEffect(() => {
    let gone = false;
    const load = () => { if (document.visibilityState === 'visible') get(`/api/admin/records?range=${range}&day=${day}`).then((r) => { if (!gone) { setD(r.record); setOff(false); } }).catch(() => { if (!gone) setOff(true); }); };
    load();
    const t = window.setInterval(load, 30_000);
    document.addEventListener('visibilitychange', load);
    return () => { gone = true; clearInterval(t); document.removeEventListener('visibilitychange', load); };
  }, [range, day]);

  const all0 = range === 'all';
  // Profit on orders still being sent counts now (Mohammed's rule). It leaves by itself when an order fails or is refunded.
  const way = d && d.to >= today && d.comingOrders > 0 ? Math.max(0, d.comingMinor) : 0;
  // The agents' part of the same orders. It is not theirs to withdraw until the order is delivered.
  const wayA = d && d.to >= today ? d.comingAgentsMinor ?? 0 : 0, wayS = d && d.to >= today ? d.comingSubAgentsMinor ?? 0 : 0;
  // On "Total", every box also shows today, the same figures as the Daily tab.
  const now = all0 && d?.range === 'all' ? d.days?.[d.days.length - 1] : null;
  const Now = ({ children }: { children: ReactNode }) => (now ? <span className="rec-now"><em>Today</em>{children}</span> : null);
  // Did he make more than yesterday? Delivered orders only on both days, so the two are counted the same way.
  const yday = now ? d.days?.[d.days.length - 2] : null; const diff = now && yday ? now.profitMinor - yday.profitMinor : 0;
  const step = range === 'week' ? 7 : 1;
  const latest = d ? d.to >= today : true;
  const when = !d ? ' ' : range === 'all' ? `Since ${dayName(d.from)}` : range === 'week' ? `${dayName(d.from)} to ${dayName(d.to)}` : d.day === today ? `Today, ${dayName(d.day)}` : dayName(d.day, true);
  const all = all0;
  const w = all ? 'so far' : range === 'week' ? 'this week' : 'today';
  const n = (v: ReactNode) => (d ? v : <span className="skeleton daybox-wait" style={{ width: 64 }} />);
  const Counts = ({ t, r, name }: { t: any; r?: boolean; name?: string }) => <>{name && <em>{name}</em>}<span className="ok"><i />{t.delivered} delivered</span>{(t.onWay > 0 || r) && <span className="go"><i />{t.onWay} on the way</span>}{(t.refunded > 0 || r) && <span className="bad"><i />{t.refunded} refunded</span>}</>;
  const Held = ({ to, tone, name, c, m }: { to: string; tone: string; name: string; c: number; m: number }) => (
    <Link to={to} className={`rec-held is-${tone}`}><span><i />{name}</span><b>{n(<Cash v={m} />)}</b><em>{d ? `${c} order${c === 1 ? '' : 's'}` : ' '}</em></Link>
  );
  // On "Total" every line has two amounts: today, and the total.
  const Line = ({ name, v, k, minus, sum }: { name: string; v: number; k?: number; minus?: boolean; sum?: boolean }) => <li className={`${sum ? 'is-sum' : ''}${now ? ' is-two' : ''}`}><span>{name}</span>{now && <b className="is-today">{k === undefined ? '' : <Cash v={k} minus={minus} />}</b>}<b>{n(<Cash v={v} minus={minus} />)}</b></li>;
  const Cols = () => (now ? <li className="rec-cols" aria-hidden="true"><span /><b>Today</b><b>Total</b></li> : null);
  return (
    <section className="rec" aria-label="Your business record">
      <div className="daybox rec-top">
        <div className="rec-bar">
          <div className="rec-tabs" role="tablist" aria-label="Period">
            {([['all', 'Total'], ['day', 'Daily'], ['week', 'Weekly']] as const).map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={range === k} className={range === k ? 'on' : ''} onClick={() => { setRange(k); setDay(today); }}>{l}</button>)}
          </div>
          <div className="rec-when">
            {!all && <button type="button" aria-label={range === 'week' ? 'Week before' : 'Day before'} onClick={() => setDay(shift(day, -step))}><IcArrow width={18} height={18} style={{ transform: 'rotate(180deg)' }} /></button>}
            <span aria-live="polite">{when}</span>
            {!all && <button type="button" aria-label={range === 'week' ? 'Week after' : 'Day after'} disabled={latest} onClick={() => setDay(shift(day, step) > today ? today : shift(day, step))}><IcArrow width={18} height={18} /></button>}
          </div>
        </div>
        <div className="daybox-row">
          <Link to="/admin/orders"><span className="daybox-l">Total orders</span><b>{n(d?.orders.toLocaleString('en-GH'))}</b><Now>{now?.orders.toLocaleString('en-GH')}</Now></Link>
          <div><span className="daybox-l">GB sold</span><b>{n(<>{d && (d.dataMb / 1024).toLocaleString('en-GH', { maximumFractionDigits: 1 })}<small className="after">GB</small></>)}</b><Now>{(now?.dataMb / 1024).toLocaleString('en-GH', { maximumFractionDigits: 1 })} GB</Now></div>
          <div><span className="daybox-l">Sales</span><b>{n(<Cash v={d?.salesMinor ?? 0} />)}</b><Now>GHS {cedis(now?.salesMinor ?? 0)}</Now></div>
          <div className="rec-main"><span className="daybox-l">{all ? 'My total profit' : 'My profit'}</span><b>{n(<Cash v={(d?.profitMinor ?? 0) + way} />)}</b><Now>{(now?.profitMinor ?? 0) + way < 0 ? '− ' : ''}GHS {cedis((now?.profitMinor ?? 0) + way)}</Now></div>
        </div>
        <div className="daybox-foot">
          {now ? <><div className="rec-days"><Counts name="Today" t={now} r /></div><div className="rec-days"><Counts name="Total" t={d} r /></div></> : d && <Counts t={d} />}
          {now && yday && <p className={`rec-vs ${diff > 0 ? 'is-up' : diff < 0 ? 'is-down' : ''}`}><b>{diff > 0 ? `GHS ${cedis(diff)} more than yesterday` : diff < 0 ? `GHS ${cedis(diff)} less than yesterday so far` : 'Same as yesterday so far'}</b><span>Profit from delivered orders: today {now.profitMinor < 0 ? '− ' : ''}GHS {cedis(now.profitMinor)}, yesterday {yday.profitMinor < 0 ? '− ' : ''}GHS {cedis(yday.profitMinor)}.</span></p>}
          {way > 0 && <span className="go rec-coming"><i />Profit: GHS {cedis(d.profitMinor)} delivered, about GHS {cedis(way)} still being sent</span>}
          <Link to="/admin/suppliers">Supplier balance {d ? d.supplierBalanceMinor === null ? 'not reported' : `GHS ${cedis(d.supplierBalanceMinor)}` : ''}</Link>
        </div>
        {off && <p className="daybox-off">Could not load the record. Check your connection.</p>}
      </div>

      <div className="rec-grid">
        <div className="rec-card">
          <h2>{all ? 'Agents’ profit so far' : 'Money to put aside'}</h2>
          <ul className="rec-list">
            <Cols /><Line name="Agents' profit" v={(d?.agentsMinor ?? 0) + wayA} k={now ? now.agentsMinor + wayA : undefined} /><Line name="Sub agents' profit" v={(d?.subAgentsMinor ?? 0) + wayS} k={now ? now.subAgentsMinor + wayS : undefined} />
            <Line sum name={all ? 'Total for agents' : `Put aside ${latest ? w : ''}`} v={(d?.agentsMinor ?? 0) + (d?.subAgentsMinor ?? 0) + wayA + wayS} k={now ? now.agentsMinor + now.subAgentsMinor + wayA + wayS : undefined} />
          </ul>
          {wayA + wayS > 0 && <p className="small muted" style={{ margin: '8px 0 0' }}>GHS {cedis(wayA + wayS)} of this is on orders still being sent. It leaves if an order fails, goes on hold or under review.</p>}
        </div>
        <div className="rec-card">
          <h2>{all ? 'From Paystack so far' : 'Paystack will pay you'}</h2>
          <ul className="rec-list">
            <Cols /><Line name="Customers paid" v={d?.paystackInMinor ?? 0} k={now?.paystackInMinor} /><Line minus name="Paystack fee (about 2%)" v={d?.paystackFeeMinor ?? 0} k={now?.paystackFeeMinor} />
            {d?.paystackRefundMinor > 0 && <Line minus name="Refunded by Paystack" v={d.paystackRefundMinor} k={now?.paystackRefundMinor} />}
            <Line sum name={all ? 'Your share' : 'You will receive'} v={d?.payoutMinor ?? 0} k={now?.payoutMinor} />
          </ul>
        </div>
        {d && d.afa + d.checkers + d.mashup + d.bills > 0 && (() => {
          const rest = (t: any) => t.salesMinor - t.afaMinor - t.checkersMinor - t.mashupMinor - t.billsMinor; const count = (t: any) => t.orders - t.afa - t.checkers - t.mashup - t.bills;
          return <div className="rec-card rec-wide"><h2>What you sold</h2><ul className="rec-list"><Cols />
            <Line name={`Data and airtime (${count(d)})`} v={rest(d)} k={now ? rest(now) : undefined} />
            {([['AFA', 'afa'], ['Result checkers', 'checkers'], ['MashUp', 'mashup'], ['ECG and water', 'bills']] as const).map(([w, key]) => d[key] > 0 && <Line key={key} name={`${w} (${d[key]})`} v={d[`${key}Minor`]} k={now?.[`${key}Minor`]} />)}
            <Line sum name="Sales" v={d.salesMinor} k={now?.salesMinor} /></ul></div>;
        })()}
        <div className="rec-card rec-wide">
          <h2>Orders not delivered</h2>
          <div className="rec-helds">
            <Held to="/admin/failed" tone="bad" name="Failed" c={d?.failed} m={d?.failedMinor ?? 0} />
            <Held to="/admin/review" tone="look" name="Reviewing" c={d?.review} m={d?.reviewMinor ?? 0} />
            <Held to="/admin/holds" tone="hold" name="On hold" c={d?.hold} m={d?.holdMinor ?? 0} />
          </div>
        </div>
        <div className="rec-card rec-wide rec-dark">
          <h2>How your profit is counted</h2>
          <ul className="rec-list">
            <Line name="Delivered sales" v={d?.doneSalesMinor ?? 0} />
            {d?.joinFeesMinor > 0 && <Line name="Agent joining fees" v={d.joinFeesMinor} />}
            <Line minus name="Supplier cost" v={d?.costMinor ?? 0} /><Line minus name="Agents and sub agents" v={(d?.agentsMinor ?? 0) + (d?.subAgentsMinor ?? 0)} /><Line minus name="Paystack fee on these orders" v={d?.feesMinor ?? 0} />
            {d?.rewardsMinor > 0 && <Line minus name="Rewards given to customers" v={d.rewardsMinor} />}
            {way > 0 && <><Line sum name="Profit from delivered orders" v={d?.profitMinor ?? 0} /><Line name={`Orders still being sent (${d.comingOrders})`} v={way} /></>}
            <Line sum name={all ? 'My total profit' : 'My profit'} v={(d?.profitMinor ?? 0) + way} />
          </ul>
          <p className="rec-note">An order adds its profit as soon as it is paid and sending. If it fails or you refund it, its profit is taken away by itself. The part still being sent is worked out from the last supplier price, so it can move a little.</p>
          {d?.noCost > 0 && <p className="rec-note">{d.noCost} delivered order{d.noCost === 1 ? ' has' : 's have'} no supplier cost yet, so this may be a little high.</p>}
          <Link to="/admin/books" className="rec-all">See all my records <IcArrow width={16} height={16} /></Link>
        </div>
      </div>
    </section>
  );
}

/** Every day on its own line, newest first, with a file to download. Shown on the Daily & weekly audit page. */
export function RecordTable() {
  const [rows, setRows] = useState<any[] | null>(null);
  const [bad, setBad] = useState(false);
  useEffect(() => { get('/api/admin/records/list').then((r) => setRows(r.days)).catch(() => setBad(true)); }, []);
  const c = (v: number) => `${v < 0 ? '−' : ''}${cedis(v)}`;
  return (
    <section className="cc-card rec-table">
      <header className="cc-card-head"><div><h2>My records</h2><p>Last 60 days, amounts in GHS. My profit is after supplier cost, agents and Paystack.</p></div><a className="btn btn-dark btn-sm" href="/api/admin/records/list?format=csv" download>Download</a></header>
      {bad ? <p className="small muted">Could not load the records. Refresh the page.</p> : !rows ? <div className="skeleton" style={{ height: 120, borderRadius: 12 }} /> : rows.length === 0 ? <p className="small muted">No records yet.</p> : (
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Day</th><th className="num">My profit</th><th className="num">Orders</th><th className="num">GB</th><th className="num">Sales</th><th className="num">Agents</th><th className="num">Sub agents</th><th className="num">Failed</th><th className="num">Reviewing</th><th className="num">On hold</th><th className="num">Paystack pays</th></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.day}><td style={{ whiteSpace: 'nowrap' }}>{dayName(r.day)}</td><td className="num"><b>{c(r.profitMinor)}</b></td><td className="num">{r.orders}</td><td className="num">{+(r.dataMb / 1024).toFixed(1)}</td><td className="num">{c(r.salesMinor)}</td><td className="num">{c(r.agentsMinor)}</td><td className="num">{c(r.subAgentsMinor)}</td><td className="num">{c(r.failedMinor)}</td><td className="num">{c(r.reviewMinor)}</td><td className="num">{c(r.holdMinor)}</td><td className="num">{c(r.payoutMinor)}</td></tr>)}</tbody>
        </table></div>
      )}
    </section>
  );
}
