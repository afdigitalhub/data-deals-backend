// The agents' leaderboard for the owner: agents on one list, sub-agents on their own, this week or last week.
import { useState } from 'react';
import { ghs } from '../lib/format';
import { Link } from '../lib/router';
import { Alert } from '../components/ui';
import { useLoad } from './common';

const LIST = { agent: 'Agents', sub: 'Sub-Agents' } as const;
const WEEK = { week: 'This week', last: 'Last week' } as const;
export function TopAgents({ page = false }: { page?: boolean }) {
  const [kind, setKind] = useState<keyof typeof LIST>('agent'); const [period, setPeriod] = useState<keyof typeof WEEK>('week');
  const { data, error } = useLoad<any>(`/api/admin/agents/leaderboard?kind=${kind}&period=${period}`);
  if (error) return page ? <Alert>{error}</Alert> : null;
  // While the other list loads, the old one is not shown under the new name.
  const ready = data && data.kind === kind && data.period === period; const rows: any[] = ready ? data.top.slice(0, page ? 50 : 5) : [];
  const who = kind === 'sub' ? 'sub-agent' : 'agent';
  return (
    <section className="ta" id="leaderboard" aria-label="Agents leaderboard">
      <div className="ta-head"><div><h2>Leaderboard</h2><p>Ranked by delivered sales. The week is Sunday to Saturday.</p></div>
        <select className="select" aria-label="Which week" value={period} onChange={(e) => setPeriod(e.target.value as keyof typeof WEEK)}>{Object.entries(WEEK).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
      <div className="seg ta-tabs" role="group" aria-label="Agents or sub-agents">{Object.entries(LIST).map(([k, l]) => <button key={k} type="button" aria-pressed={kind === k} className={kind === k ? 'active' : ''} onClick={() => setKind(k as keyof typeof LIST)}>{l}</button>)}</div>
      <div className="ta-list">
        {!ready ? <div className="skeleton" style={{ height: 120 }} /> : rows.length === 0 ? <p className="ta-none">No {who} has a delivered sale {period === 'week' ? 'this week yet' : 'for last week'}.</p> : rows.map((t) => (
          <Link key={t.id} to={`/admin/agents/${t.id}`} className="lb-row">
            <span className={`lb-rank r${t.rank}`}>{t.rank}</span>
            <span className="ta-name"><b>{t.storeName}</b>{t.under && <small>Under {t.under}</small>}</span>
            <span className="lb-val"><b>{ghs(t.salesMinor)}</b><span className="tiny muted">{t.orders} order{t.orders === 1 ? '' : 's'}</span></span>
          </Link>
        ))}
      </div>
      {!page && ready && data.total > rows.length && <Link to="/admin/agents?tab=leaderboard" className="ta-more">See all {data.total}</Link>}
    </section>
  );
}
