import { one, q } from '../db/pool.js';
import { adapterFor } from '../suppliers/adapters.js';
import { isoDay } from './report.js';

/**
 * The owner's audit: what came in, what each supplier store took out, what is left there, and the profit,
 * for one Ghana day or the 7 days ending on it. Ghana is on UTC all year, so a UTC day is a Ghana day.
 * Test orders are never counted.
 */
const BUCKET: Record<string, 'delivered' | 'waiting' | 'attention' | 'refunded'> = {
  successful: 'delivered', paid: 'waiting', queued: 'waiting', processing: 'waiting',
  needs_review: 'attention', failed: 'attention', refund_pending: 'refunded', refunded: 'refunded',
};

export interface AuditSupplier {
  id: number; name: string; adapter: string; deliveredCount: number; gb: number; usedMinor: number; salesMinor: number; profitMinor: number;
  noCost: number; topupsMinor: number; balanceMinor: number | null; balanceCheckedAt: string | null; daysCover: number | null; needTopUp: boolean;
}

export async function audit(range: 'day' | 'week', dayIso: string, opts: { liveBalances?: boolean } = {}) {
  const to = /^\d{4}-\d{2}-\d{2}$/.test(dayIso) ? dayIso : isoDay(new Date());
  const days = range === 'week' ? 7 : 1;
  const from = isoDay(new Date(Date.parse(to + 'T00:00:00Z') - (days - 1) * 86400_000));
  const W = (col: string) => `${col} >= $1::date AND ${col} < $2::date + 1`;

  // Money the system received by Paystack for orders, grouped by where the order stands now.
  const pay = await q(`SELECT o.status, count(*)::int AS n, COALESCE(sum(p.amount_minor), 0)::bigint AS amt, COALESCE(sum(p.provider_fees_minor), 0)::bigint AS fees
      FROM payments p JOIN orders o ON o.id = p.order_id WHERE p.status = 'success' AND p.is_test = false AND ${W('p.paid_at')} GROUP BY o.status`, [from, to]);
  const buckets = { delivered: { n: 0, minor: 0 }, waiting: { n: 0, minor: 0 }, attention: { n: 0, minor: 0 }, refunded: { n: 0, minor: 0 }, other: { n: 0, minor: 0 } } as Record<string, { n: number; minor: number }>;
  let payFees = 0;
  for (const r of pay) { const b = buckets[BUCKET[r.status] ?? 'other']; b.n += r.n; b.minor += Number(r.amt); payFees += Number(r.fees); }
  const dep = await one(`SELECT count(*)::int AS n, COALESCE(sum(amount_minor), 0)::bigint AS amt, COALESCE(sum(provider_fees_minor), 0)::bigint AS fees
      FROM wallet_deposits WHERE status = 'success' AND is_test = false AND ${W('paid_at')}`, [from, to]);
  const payTotalMinor = Object.values(buckets).reduce((a, b) => a + b.minor, 0) + Number(dep?.amt ?? 0);
  const payCount = Object.values(buckets).reduce((a, b) => a + b.n, 0) + Number(dep?.n ?? 0);
  payFees += Number(dep?.fees ?? 0);

  // Delivered in the period: sales, supplier cost, GB, per supplier.
  const del = await q(`SELECT supplier_id, count(*)::int AS n, COALESCE(sum(total_minor), 0)::bigint AS sales,
        COALESCE(sum(COALESCE(actual_cost_minor, expected_cost_minor)), 0)::bigint AS cost,
        count(*) FILTER (WHERE actual_cost_minor IS NULL AND expected_cost_minor IS NULL)::int AS nocost,
        COALESCE(sum((product_snapshot->>'data_mb')::numeric) FILTER (WHERE kind = 'data'), 0)::numeric AS mb
      FROM orders WHERE status = 'successful' AND is_test = false AND ${W('delivered_at')} GROUP BY supplier_id`, [from, to]);
  const wal = await one(`SELECT count(*)::int AS n, COALESCE(sum(total_minor), 0)::bigint AS amt FROM orders WHERE payment_source = 'wallet' AND is_test = false AND status = 'successful' AND ${W('delivered_at')}`, [from, to]);
  const top = await q(`SELECT supplier_id, COALESCE(sum(amount_minor), 0)::bigint AS amt FROM supplier_topups WHERE ${W('topped_up_at')} GROUP BY supplier_id`, [from, to]);
  const sups = await q(`SELECT id, name, adapter, is_enabled, balance_minor, balance_checked_at FROM suppliers WHERE adapter <> 'manual' ORDER BY id`);
  // Average used per day over the last 7 days, to say how many days the money in the store will last.
  const avg = await q(`SELECT supplier_id, COALESCE(sum(COALESCE(actual_cost_minor, expected_cost_minor)), 0)::bigint AS cost FROM orders
      WHERE status = 'successful' AND is_test = false AND delivered_at >= now() - interval '7 days' GROUP BY supplier_id`);

  const suppliers: AuditSupplier[] = [];
  for (const s of sups) {
    const d = del.find((x: any) => Number(x.supplier_id) === Number(s.id));
    if (!d && !s.is_enabled && !top.find((x: any) => Number(x.supplier_id) === Number(s.id))) continue;
    let balance: number | null = s.balance_minor === null ? null : Number(s.balance_minor);
    let checkedAt: Date | null = s.balance_checked_at;
    if (opts.liveBalances) {
      const a = adapterFor(s.adapter);
      const res = a ? await a.testConnection().catch(() => null) : null;
      if (res && (res as any).balanceMinor != null) { balance = Number((res as any).balanceMinor); checkedAt = new Date(); await q('UPDATE suppliers SET balance_minor = $2, balance_checked_at = now() WHERE id = $1', [s.id, balance]).catch(() => {}); }
    }
    const sales = Number(d?.sales ?? 0), used = Number(d?.cost ?? 0);
    const perDay = Number(avg.find((x: any) => Number(x.supplier_id) === Number(s.id))?.cost ?? 0) / 7;
    const daysCover = balance !== null && perDay > 0 ? Math.round((balance / perDay) * 10) / 10 : null;
    suppliers.push({ id: Number(s.id), name: s.name, adapter: s.adapter, deliveredCount: Number(d?.n ?? 0), gb: Math.round((Number(d?.mb ?? 0) / 1024) * 100) / 100, usedMinor: used, salesMinor: sales,
      profitMinor: sales - used, noCost: Number(d?.nocost ?? 0), topupsMinor: Number(top.find((x: any) => Number(x.supplier_id) === Number(s.id))?.amt ?? 0),
      balanceMinor: balance, balanceCheckedAt: checkedAt ? new Date(checkedAt).toISOString() : null, daysCover, needTopUp: balance !== null && (balance < 1000 || (daysCover !== null && daysCover < 1)) });
  }
  const sales = del.reduce((a: number, x: any) => a + Number(x.sales), 0);
  const cost = del.reduce((a: number, x: any) => a + Number(x.cost), 0);
  const noCost = del.reduce((a: number, x: any) => a + Number(x.nocost), 0);

  // One line per day for the weekly view.
  const perDay = await q(`SELECT d::date AS day,
      (SELECT COALESCE(sum(p.amount_minor), 0) FROM payments p WHERE p.status = 'success' AND p.is_test = false AND p.paid_at >= d AND p.paid_at < d + interval '1 day')::bigint AS received,
      (SELECT COALESCE(sum(total_minor), 0) FROM orders o WHERE o.status = 'successful' AND o.is_test = false AND o.delivered_at >= d AND o.delivered_at < d + interval '1 day')::bigint AS sales,
      (SELECT COALESCE(sum(COALESCE(actual_cost_minor, expected_cost_minor)), 0) FROM orders o WHERE o.status = 'successful' AND o.is_test = false AND o.delivered_at >= d AND o.delivered_at < d + interval '1 day')::bigint AS cost,
      (SELECT count(*) FROM orders o WHERE o.status = 'successful' AND o.is_test = false AND o.delivered_at >= d AND o.delivered_at < d + interval '1 day')::int AS delivered
    FROM generate_series($1::date, $2::date, interval '1 day') d ORDER BY d`, [from, to]);

  const topups = await q(`SELECT t.id, t.amount_minor, t.topped_up_at, t.note, s.name AS supplier FROM supplier_topups t JOIN suppliers s ON s.id = t.supplier_id WHERE ${W('t.topped_up_at')} ORDER BY t.topped_up_at DESC LIMIT 50`, [from, to]);
  return {
    range, from, to,
    received: {
      totalMinor: payTotalMinor, count: payCount, feesMinor: payFees,
      delivered: buckets.delivered, waiting: buckets.waiting, attention: buckets.attention, refunded: buckets.refunded, other: buckets.other,
      deposits: { n: Number(dep?.n ?? 0), minor: Number(dep?.amt ?? 0) },
    },
    walletOrders: { n: Number(wal?.n ?? 0), minor: Number(wal?.amt ?? 0) },
    sales: { minor: sales, count: del.reduce((a: number, x: any) => a + Number(x.n), 0), costMinor: cost, profitMinor: sales - cost, noCost },
    suppliers,
    supplierTotals: {
      depositedMinor: suppliers.reduce((a, x) => a + x.topupsMinor, 0), usedMinor: suppliers.reduce((a, x) => a + x.usedMinor, 0),
      salesMinor: suppliers.reduce((a, x) => a + x.salesMinor, 0), profitMinor: suppliers.reduce((a, x) => a + x.profitMinor, 0),
    },
    days: perDay.map((r: any) => ({ day: isoDay(new Date(r.day)), receivedMinor: Number(r.received), salesMinor: Number(r.sales), costMinor: Number(r.cost), profitMinor: Number(r.sales) - Number(r.cost), delivered: Number(r.delivered) })),
    topups: topups.map((t: any) => ({ id: Number(t.id), amountMinor: Number(t.amount_minor), at: t.topped_up_at, note: t.note, supplier: t.supplier })),
  };
}

const money = (minor: number) => `GHS ${(minor / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Plain-text lines for the owner's daily and weekly audit message: supplier deposits, profit, and money received. */
export function auditLines(a: Awaited<ReturnType<typeof audit>>): string[] {
  const t = a.supplierTotals;
  return [
    'MONEY PUT INTO SUPPLIERS',
    ...a.suppliers.map((s) => `${s.name}: ${money(s.topupsMinor)}`),
    `Total deposited: ${money(t.depositedMinor)}`,
    '',
    'PROFIT',
    ...a.suppliers.map((s) => `${s.name}: ${money(s.profitMinor)} (${s.deliveredCount} delivered, sales ${money(s.salesMinor)}, cost ${money(s.usedMinor)})`),
    `Profit before agents and Paystack: ${money(a.sales.profitMinor)}`,
    '',
    'MONEY RECEIVED IN PAYMENT',
    `Total received: ${money(a.received.totalMinor)} (${a.received.count} payments, Paystack fees ${money(a.received.feesMinor)})`,
    ...a.suppliers.filter((s) => s.balanceMinor !== null).map((s) => `${s.name} balance left: ${money(s.balanceMinor as number)}`),
  ];
}
