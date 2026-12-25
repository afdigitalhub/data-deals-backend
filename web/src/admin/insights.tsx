// Supplier performance, profit and customer numbers for one period.
import { useState } from 'react';
import { dateOnly, ghs, timeAgo } from '../lib/format';
import { usePageTitle } from '../lib/router';
import { Alert, Loading } from '../components/ui';
import { Panel, useLoad } from './common';

const iso = (d: Date) => d.toISOString().slice(0, 10);
const Row = ({ label, value, sub, warn }: { label: string; value: string; sub?: string; warn?: boolean }) => (
  <div className="list-row" style={{ alignItems: 'flex-start' }}>
    <div style={{ flex: 1, minWidth: 0 }}><span>{label}</span>{sub && <div className="tiny muted">{sub}</div>}</div>
    <b style={{ color: warn ? 'var(--danger)' : undefined, whiteSpace: 'nowrap' }}>{value}</b>
  </div>
);
const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 100)}%` : 'None yet');
const secs = (n: number | null) => (n == null ? 'No data' : n < 90 ? `${n} sec` : n < 5400 ? `${Math.round(n / 60)} min` : `${(n / 3600).toFixed(1)} hours`);

function ProfitList({ rows }: { rows: any[] }) {
  if (!rows.length) return <div className="empty small">No delivered orders in this period.</div>;
  return <>{rows.map((r) => (
    <Row key={`${r.label}-${r.network ?? ''}`} label={r.network ? `${r.label} (${r.network})` : r.label} value={ghs(r.profit_minor)}
      sub={`${r.orders} order${r.orders === 1 ? '' : 's'} · sales ${ghs(r.sales_minor)} · cost ${ghs(r.cost_minor)}${r.no_cost ? ` · ${r.no_cost} without a cost` : ''}`} />
  ))}</>;
}

export function InsightsPage() {
  usePageTitle('Insights');
  const [days, setDays] = useState(30);
  const to = iso(new Date());
  const from = iso(new Date(Date.now() - (days - 1) * 86400_000));
  const { data, error } = useLoad<any>(`/api/admin/insights?from=${from}&to=${to}`, [days]);
  const c = data?.customers;
  return (
    <>
      <div className="admin-head"><h1>Insights</h1></div>
      <div className="row" style={{ marginBottom: 12, gap: 8, flexWrap: 'wrap' }}>
        {[7, 30, 90].map((d) => <button key={d} className={`btn btn-sm ${days === d ? 'btn-dark' : 'btn-light'}`} onClick={() => setDays(d)}>Last {d} days</button>)}
      </div>
      {error && <Alert>{error}</Alert>}
      {!data ? <Loading /> : (
        <>
          <p className="small muted" style={{ marginTop: 0 }}>{dateOnly(from)} to {dateOnly(to)}. Test orders are never counted. Profit counts delivered orders only.</p>

          <Panel title="Supplier performance">
            {data.suppliers.map((s: any) => (
              <div key={s.id} className="list-row" style={{ display: 'block' }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}>
                  <b style={{ flex: 1 }}>{s.name}</b>
                  <span className="tiny muted">{s.is_enabled ? 'On' : 'Off'}</span>
                </div>
                <div className="small">{s.attempts === 0 ? <span className="muted">No orders sent in this period.</span> : (
                  <>Success rate <b>{pct(s.delivered, s.delivered + s.failed)}</b> · {s.delivered} delivered · <span style={{ color: s.failed ? 'var(--danger)' : undefined }}>{s.failed} failed</span> · {s.waiting} waiting</>
                )}</div>
                <div className="tiny muted">Average delivery {secs(s.avg_seconds)} · wholesale spent {ghs(s.wholesale_minor)} · balance {s.balance_minor == null ? 'unknown' : ghs(s.balance_minor)}</div>
              </div>
            ))}
            {!data.suppliers.length && <div className="empty small">No suppliers yet.</div>}
          </Panel>

          <Panel title="Profit by network"><ProfitList rows={data.profit.byNetwork} /></Panel>
          <Panel title="Profit by bundle"><ProfitList rows={data.profit.byProduct} /></Panel>
          <Panel title="Profit by supplier"><ProfitList rows={data.profit.bySupplier} /></Panel>
          <Panel title="Profit by where the sale came from"><ProfitList rows={data.profit.byChannel} /></Panel>

          <Panel title="Customers">
            <Row label="Active customers" value={String(c.active)} sub="Signed-in customers who bought in this period" />
            <Row label="New customers" value={String(c.new_customers)} sub="Their first ever purchase was in this period" />
            <Row label="Repeat customers" value={String(c.repeat_customers)} sub="Bought two or more times in this period" />
            <Row label="Inactive customers" value={String(c.inactive)} sub="Bought before, but nothing in the last 30 days" />
            <Row label="Customers who came back" value={c.retentionPct == null ? 'None yet' : `${c.retentionPct}%`} sub="Of those who bought in the period before, how many bought again in this one" />
            <Row label="Customer accounts" value={String(c.accounts)} />
          </Panel>

          <Panel title="Highest-spending customers">
            {data.top.length ? data.top.map((t: any, i: number) => (
              <Row key={i} label={t.name || 'Customer'} value={ghs(t.spentMinor)} sub={`${t.phone || 'No phone'} · ${t.orders} order${t.orders === 1 ? '' : 's'} · last ${timeAgo(t.lastOrder)}`} />
            )) : <div className="empty small">No customer purchases in this period yet.</div>}
          </Panel>
        </>
      )}
    </>
  );
}
