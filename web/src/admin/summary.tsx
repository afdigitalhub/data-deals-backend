// One day on one page: what was sold, what is left, who bought.
import { useState, type ReactNode } from 'react';
import { NETWORK_META, ghs } from '../lib/format';
import { Link, usePageTitle } from '../lib/router';
import { Alert, Loading } from '../components/ui';
import { Panel, isoDay, useLoad } from './common';

const Line = ({ l, v, note, strong, minus }: { l: string; v: ReactNode; note?: string; strong?: boolean; minus?: boolean }) => <div className={`ds-line${strong ? ' strong' : ''}`}><span>{l}{note && <small>{note}</small>}</span><b>{minus ? <>-&nbsp;</> : null}{v}</b></div>;
const signed = (m: number) => (m < 0 ? `-${ghs(-m)}` : ghs(m));
export function SummaryPage() {
  usePageTitle('Daily summary');
  const today = isoDay(new Date()); const [day, setDay] = useState(today);
  const { data, error } = useLoad<any>(`/api/admin/summary?day=${day}`, [day]);
  const step = (n: number) => { const d = isoDay(new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000)); if (d <= today) setDay(d); };
  const s = data?.summary; const name = new Date(`${day}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const n = (c: number, w: string) => `${c} ${w}${c === 1 ? '' : 's'}`;
  return (
    <>
      <div className="admin-head"><h1>Daily summary</h1></div>
      <div className="ds-pick"><button className="btn btn-light btn-sm" onClick={() => step(-1)}>Day before</button><input type="date" className="input" aria-label="Day" value={day} max={today} onChange={(e) => e.target.value && setDay(e.target.value)} /><button className="btn btn-light btn-sm" disabled={day === today} onClick={() => step(1)}>Next day</button></div>
      {error ? <Alert>{error}</Alert> : !s || s.day !== day ? <Loading /> : (
        <>
          <p className="muted" style={{ margin: '0 0 12px' }}>{name}{day === today ? ', so far' : ''}</p>
          <div className="ds-top"><div><span>Total sales</span><b>{ghs(s.salesMinor)}</b><small>{n(s.orders, 'order')}</small></div><div><span>Net profit</span><b className={s.netMinor < 0 ? 'bad' : ''}>{signed(s.netMinor)}</b><small>after every cost</small></div></div>
          <div className="ds-grid">
            <Panel title="Orders">
              <Line l="Delivered" v={s.delivered} note={ghs(s.deliveredMinor)} /><Line l="Pending" v={s.pending} note={s.pending ? ghs(s.pendingMinor) : undefined} /><Line l="Failed" v={s.failed} note={s.failed ? ghs(s.failedMinor) : undefined} /><Line l="Refunds sent" v={s.refunds} note={s.refunds ? ghs(s.refundsMinor) : undefined} /><Line l="Scheduled orders sent" v={s.scheduled} note={s.scheduledMissed ? `${s.scheduledMissed} missed` : undefined} />
            </Panel>
            <Panel title="Profit">
              <Line l="Delivered sales" v={ghs(s.doneSalesMinor)} /><Line l="Supplier cost" v={ghs(s.costMinor)} minus={s.costMinor > 0} /><Line strong l="Gross profit" v={signed(s.grossMinor)} /><Line l="Paystack charges" v={ghs(s.feesMinor)} minus={s.feesMinor > 0} />
              {s.agentsMinor > 0 && <Line l="Agents' profit" v={ghs(s.agentsMinor)} minus />}{s.rewardsMinor > 0 && <Line l="Rewards from your profit" v={ghs(s.rewardsMinor)} minus />}{s.joinFeesMinor > 0 && <Line l="Agent joining fees" v={`+ ${ghs(s.joinFeesMinor)}`} />}{s.plansMinor !== 0 && <Line l="Price lock plans" v={signed(s.plansMinor)} />}{s.lostMinor > 0 && <Line l="Pay later written off" v={ghs(s.lostMinor)} minus />}{s.coveredMinor > 0 && <Line l="Paid by your bonus wallet" v={`+ ${ghs(s.coveredMinor)}`} />}
              <Line strong l="Net profit" v={signed(s.netMinor)} />
              {s.noCost > 0 && <p className="small" style={{ margin: '10px 0 0' }}>{n(s.noCost, 'delivered order')} without a supplier cost, so the profit may be a little high.</p>}
            </Panel>
            <Panel title="Customers">
              <Line l="New accounts" v={s.newCustomers} /><Line l="People who bought" v={s.buyers} /><Line l="Bought before" v={s.returning} note="returning customers" /><Line l="Referral bonuses given" v={ghs(s.bonusMinor)} />
            </Panel>
            <Panel title="Money in wallets">
              <Line l="Wallet deposits" v={ghs(s.depositsMinor)} note={s.depositsN ? n(s.depositsN, 'deposit') : undefined} /><Line l="Withdrawals paid" v={ghs(s.withdrawalsMinor)} note={s.withdrawalsN ? n(s.withdrawalsN, 'withdrawal') : undefined} />{(s.owedMinor > 0 || s.onCreditMinor > 0) && <><Line l="Sold on pay later" v={ghs(s.onCreditMinor)} note="counted in your sales" /><Line strong l="Customers owe you" v={ghs(s.owedMinor)} /></>}
            </Panel>
            <Panel title="Best sellers">
              {!s.topBundle ? <p className="small muted" style={{ margin: 0 }}>No data sold on this day.</p> : <><Line l="Network" v={NETWORK_META[s.topNetwork.name]?.name || s.topNetwork.name} note={`${n(s.topNetwork.n, 'order')}, ${ghs(s.topNetwork.minor)}`} /><Line l="Bundle" v={s.topBundle.name} note={`${n(s.topBundle.n, 'order')}, ${ghs(s.topBundle.minor)}`} /></>}
            </Panel>
          </div>
          <p className="small muted">Counted from your real orders and payments, in Ghana time. Profit counts on the day the data is delivered. It comes to your inbox and phone every night at about 11:55. For a week, open <Link to="/admin/books" className="link">Daily & weekly audit</Link>.</p>
        </>
      )}
    </>
  );
}
