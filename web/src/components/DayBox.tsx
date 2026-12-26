// The simple box at the top of every dashboard: balance with one button, today's orders, GB and money, and an agent's total profit.
import { useEffect, useState, type ReactNode } from 'react';
import { get } from '../lib/api';
import { Link } from '../lib/router';
import { IcArrow, IcBox, IcCard, IcChart, IcPlus, IcReceipt, IcWifi } from './icons';

const cedis = (minor: number) => (minor / 100).toLocaleString('en-GH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const gb = (mb: number) => (mb / 1024).toLocaleString('en-GH', { maximumFractionDigits: mb >= 102400 ? 0 : 1 });
const Wait = ({ w = 70 }: { w?: number }) => <span className="skeleton daybox-wait" style={{ width: w }} />;
const Cash = ({ v }: { v: number }) => <><small>GHS</small>{cedis(v)}</>;

interface Today {
  balanceMinor: number | null; orders: number; dataMb: number; revenueMinor: number | null; delivered: number; onTheWay: number;
  profitMinor?: number | null; sendingProfitMinor?: number; totalProfitMinor?: number; totalSendingProfitMinor?: number; review?: number; failed?: number;
}

export function DayBox({ role, depositOn = true }: { role: 'customer' | 'agent' | 'admin'; depositOn?: boolean }) {
  const [d, setD] = useState<Today | null>(null);
  const [off, setOff] = useState(false);
  const url = role === 'admin' ? '/api/admin/command/today' : role === 'agent' ? '/api/agent/today' : '/api/account/today';
  useEffect(() => {
    let gone = false;
    const load = () => { if (document.visibilityState === 'visible') get(url).then((r) => { if (!gone) { setD(r.today); setOff(false); } }).catch(() => { if (!gone) setOff(true); }); };
    load();
    const t = window.setInterval(load, 30_000);
    document.addEventListener('visibilitychange', load);
    return () => { gone = true; clearInterval(t); document.removeEventListener('visibilitychange', load); };
  }, [url]);

  const admin = role === 'admin';
  const n = (v: ReactNode, w?: number) => (d ? v : <Wait w={w} />);
  const orders = admin ? '/admin/orders' : role === 'agent' ? '/agent/orders' : '/account/orders';
  const hideMoney = admin && !!d && d.revenueMinor === null;
  const Fig = ({ icon, name, to, wide, children }: { icon: ReactNode; name: string; to?: string; wide?: boolean; children: ReactNode }) => {
    const inner = <><span className="fig-ic" aria-hidden="true">{icon}</span><span className="daybox-l">{name}</span><b>{children}</b></>;
    return to ? <Link to={to} className={`fig${wide ? ' wide' : ''}`}>{inner}</Link> : <div className={`fig${wide ? ' wide' : ''}`}>{inner}</div>;
  };
  return (
    <section className={`daybox figs${hideMoney ? ' no-money' : ''}`} aria-label="Your figures">
      <div className="fig-grid">
        {!hideMoney && (
          <div className="fig">
            <span className="fig-ic" aria-hidden="true"><IcCard /></span><span className="daybox-l">{admin ? 'Supplier balance' : 'Balance'}</span><b>{n(d && d.balanceMinor !== null ? <Cash v={d.balanceMinor} /> : 'Not reported', 110)}</b>
            {admin ? <Link to="/admin/suppliers" className="daybox-btn">Suppliers <IcArrow width={16} height={16} /></Link>
              : depositOn && <Link to="/account/deposit" className="daybox-btn"><IcPlus width={16} height={16} />Deposit</Link>}
          </div>
        )}
        <Fig icon={<IcBox />} name="Orders today" to={orders}>{n(d?.orders.toLocaleString('en-GH'), 40)}</Fig>
        <Fig icon={<IcWifi />} name={`GB ${role === 'customer' ? 'bought' : 'sold'} today`}>{n(<>{d && gb(d.dataMb)}<small className="after">GB</small></>)}</Fig>
        {!hideMoney && <Fig icon={<IcReceipt />} name={role === 'customer' ? 'Spent today' : 'Revenue today'}>{n(<Cash v={d?.revenueMinor ?? 0} />)}</Fig>}
        {role === 'agent' && <Fig icon={<IcChart />} name="My total profit" to="/agent/profit" wide>{n(<Cash v={d?.totalProfitMinor ?? 0} />, 110)}</Fig>}
      </div>
      {d && (d.orders > 0 || !!d.review || !!d.failed) && (
        <div className="daybox-foot">
          {d.orders > 0 && <span className="ok"><i />{d.delivered} delivered today</span>}
          {d.onTheWay > 0 && <span className="go"><i />{d.onTheWay} on the way</span>}
          {role === 'agent' && (d.totalSendingProfitMinor ?? 0) > 0 && <span className="go"><i />Profit includes GHS {cedis(d.totalSendingProfitMinor!)} on orders still being sent</span>}
          {admin && !!d.review && <Link to="/admin/review" className="look"><i />{d.review} under review</Link>}
          {admin && !!d.failed && <Link to="/admin/failed" className="bad"><i />{d.failed} failed to handle</Link>}
        </div>
      )}
      {off && !d && <p className="daybox-off">Could not load your figures. Check your connection.</p>}
    </section>
  );
}
