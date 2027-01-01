import { one, q } from '../db/pool.js';
import { paymentsMode } from '../config.js';

/**
 * The owner's business record, by Ghana day (Ghana is on UTC all year).
 *  - Order counts, GB and the money held in failed, reviewing and hold orders belong to orders PAID on that day.
 *  - Profit belongs to the day the data was DELIVERED, so every order's profit is counted once and never moves.
 *    Its Paystack fee is taken from the profit on that same day, so a new order never pulls the profit down while it waits.
 *    A refunded order brings no profit but Paystack keeps its fee: that counts on the day of the refund.
 *  - AFA, result checkers, MashUp and bills are service orders. They are counted exactly like bundles: sold on the day they were paid, and
 *    profit (price less supplier cost, the store's own part and the Paystack fee) on the day they were delivered.
 *  - What Paystack pays belongs to the day the customer paid. Its fee is the one Paystack itself reported.
 */
export interface RecordDay {
  day: string; orders: number; dataMb: number; salesMinor: number;
  delivered: number; deliveredMinor: number; onWay: number; onWayMinor: number; failed: number; failedMinor: number; review: number; reviewMinor: number; hold: number; holdMinor: number; refunded: number; refundedMinor: number;
  doneSalesMinor: number; costMinor: number; noCost: number; agentsMinor: number; subAgentsMinor: number; joinFeesMinor: number; rewardsMinor: number;
  feesMinor: number; paystackInMinor: number; paystackFeeMinor: number; paystackRefundMinor: number; payoutMinor: number; profitMinor: number;
  afa: number; afaMinor: number; checkers: number; checkersMinor: number; mashup: number; mashupMinor: number; bills: number; billsMinor: number;
}
/** Paystack Ghana's own rate, used only when a payment came without a reported fee (agent joining fees). */
const RATE = 0.0195;
const WHAT = { afa: `('afa')`, checkers: `('checker')`, mashup: `('mashup')`, bills: `('electricity','water')` };
/** What was sold besides bundles and airtime, in words. Empty when nothing was. */
export const otherSales = (r: Pick<RecordDay, 'afa' | 'afaMinor' | 'checkers' | 'checkersMinor' | 'mashup' | 'mashupMinor' | 'bills' | 'billsMinor'>) => ([['AFA', r.afa, r.afaMinor], ['Result checkers', r.checkers, r.checkersMinor], ['MashUp', r.mashup, r.mashupMinor], ['ECG and water', r.bills, r.billsMinor]] as [string, number, number][]).filter((x) => x[1] > 0);
const iso = (d: Date) => d.toISOString().slice(0, 10);
const DAY = 86_400_000;

export async function recordDays(from: string, to: string): Promise<RecordDay[]> {
  const t = paymentsMode() !== 'live';
  const range = (col: string) => `${col} >= $1::date AND ${col} < $2::date + 1`;
  const rows = await q(`WITH days AS (SELECT d::date AS day FROM generate_series($1::date, $2::date, interval '1 day') d),
    svc AS (SELECT s.kind, s.price_minor AS total_minor, s.cost_minor, s.markup_minor, (SELECT a.parent_agent_id IS NOT NULL FROM agents a WHERE a.id = s.store_agent_id) AS sub, COALESCE(sp.paid_at, s.created_at)::date AS paid_day, COALESCE(sp.fee, 0) AS fee, sp.back,
          CASE WHEN s.status = 'delivered' AND s.kind IN ('electricity','water') THEN COALESCE(sp.paid_at, s.created_at) ELSE s.updated_at END::date AS done_day,
          CASE WHEN s.status = 'delivered' THEN 'delivered' WHEN s.status = 'unverified' THEN 'review' WHEN s.status = 'failed' THEN CASE WHEN s.refunded THEN 'refunded' ELSE 'failed' END ELSE 'way' END AS k
        FROM service_orders s LEFT JOIN LATERAL (SELECT min(p.paid_at) AS paid_at, sum(CASE WHEN p.provider = 'paystack' THEN round(p.amount_minor * ${RATE}) ELSE 0 END) AS fee, bool_or(p.is_test) AS is_test, sum(p.amount_minor) FILTER (WHERE p.provider_refund_id IS NOT NULL) AS back FROM service_payments p WHERE p.service_order_id = s.id AND p.status = 'success') sp ON true
        WHERE s.status NOT IN ('awaiting_payment','payment_failed') AND ($3 OR sp.is_test IS NOT TRUE)),
    placed AS (SELECT paid_day AS day, k, total_minor, 0::bigint AS mb, kind AS what FROM svc WHERE ${range('paid_day')} UNION ALL SELECT paid_at::date AS day, CASE WHEN status = 'successful' THEN 'delivered' WHEN status = 'failed' THEN 'failed' WHEN status IN ('refund_pending','refunded') THEN 'refunded'
          WHEN status = 'queued' OR (status = 'needs_review' AND NOT EXISTS (SELECT 1 FROM delivery_attempts a WHERE a.order_id = orders.id)) THEN 'hold'
          WHEN status = 'needs_review' THEN 'review' ELSE 'way' END AS k,
        total_minor, CASE WHEN kind = 'data' THEN COALESCE((product_snapshot->>'data_mb')::bigint, 0) ELSE 0 END AS mb, kind AS what
      FROM orders WHERE ${range('paid_at')} AND ($3 OR NOT is_test) AND status NOT IN ('pending_payment','payment_failed','expired')),
    p AS (SELECT day, count(*) FILTER (WHERE k <> 'refunded') AS orders, COALESCE(sum(mb) FILTER (WHERE k <> 'refunded'), 0) AS mb, COALESCE(sum(total_minor) FILTER (WHERE k <> 'refunded'), 0) AS sales,
        ${['delivered', 'way', 'failed', 'review', 'hold', 'refunded'].map((k) => `count(*) FILTER (WHERE k = '${k}') AS ${k}_n, COALESCE(sum(total_minor) FILTER (WHERE k = '${k}'), 0) AS ${k}_m`).join(', ')},
        ${Object.entries(WHAT).map(([w, c]) => `count(*) FILTER (WHERE k <> 'refunded' AND what IN ${c}) AS ${w}_n, COALESCE(sum(total_minor) FILTER (WHERE k <> 'refunded' AND what IN ${c}), 0) AS ${w}_m`).join(', ')}
      FROM placed GROUP BY day),
    d AS (SELECT day, sum(sales) AS sales, sum(cost) AS cost, sum(nocost) AS nocost, sum(agents) AS agents, sum(subs) AS subs FROM (
      SELECT done_day AS day, sum(total_minor) AS sales, COALESCE(sum(cost_minor), 0) AS cost, count(*) FILTER (WHERE cost_minor IS NULL) AS nocost, COALESCE(sum(markup_minor) FILTER (WHERE sub IS FALSE), 0) AS agents, COALESCE(sum(markup_minor) FILTER (WHERE sub), 0) AS subs FROM svc WHERE k = 'delivered' AND ${range('done_day')} GROUP BY 1
      UNION ALL SELECT delivered_at::date AS day, sum(total_minor) AS sales, COALESCE(sum(COALESCE(actual_cost_minor, expected_cost_minor)), 0) AS cost,
        count(*) FILTER (WHERE actual_cost_minor IS NULL AND expected_cost_minor IS NULL) AS nocost,
        COALESCE(sum(CASE WHEN NOT via_store THEN agent_commission_minor WHEN parent_agent_id IS NULL THEN agent_profit_minor ELSE parent_profit_minor END), 0) AS agents,
        COALESCE(sum(agent_profit_minor) FILTER (WHERE via_store AND parent_agent_id IS NOT NULL), 0) AS subs
      FROM orders WHERE status = 'successful' AND ${range('delivered_at')} AND ($3 OR NOT is_test) GROUP BY 1) dx GROUP BY day),
    pay AS (SELECT day, sum(amt) AS amt, sum(fee) AS fee FROM (
        SELECT paid_at::date AS day, amount_minor AS amt, COALESCE(provider_fees_minor, round(amount_minor * ${RATE})) AS fee FROM payments WHERE status = 'success' AND ${range('paid_at')} AND ($3 OR NOT is_test)
        UNION ALL SELECT paid_at::date, amount_minor, COALESCE(provider_fees_minor, round(amount_minor * ${RATE})) FROM wallet_deposits WHERE status = 'success' AND ${range('paid_at')} AND ($3 OR NOT is_test)
        UNION ALL SELECT paid_at::date, amount_minor, round(amount_minor * ${RATE}) FROM agent_fee_payments WHERE status = 'success' AND method = 'paystack' AND ${range('paid_at')} AND ($3 OR NOT is_test)
        UNION ALL SELECT paid_at::date, amount_minor, round(amount_minor * ${RATE}) FROM service_payments WHERE status = 'success' AND provider = 'paystack' AND ${range('paid_at')} AND ($3 OR NOT is_test)) x GROUP BY day),
    pf AS (SELECT order_id, sum(COALESCE(provider_fees_minor, round(amount_minor * ${RATE}))) AS fee FROM payments WHERE status = 'success' GROUP BY order_id),
    fe AS (SELECT day, sum(fee) AS fee FROM (
        SELECT o.delivered_at::date AS day, pf.fee FROM orders o JOIN pf ON pf.order_id = o.id WHERE o.status = 'successful' AND ${range('o.delivered_at')} AND ($3 OR NOT o.is_test)
        UNION ALL SELECT done_day, fee FROM svc WHERE k IN ('delivered','refunded') AND fee > 0 AND ${range('done_day')}
        UNION ALL SELECT x.day, x.fee FROM (SELECT COALESCE((SELECT min(rf.created_at) FROM refunds rf WHERE rf.order_id = o.id), o.updated_at)::date AS day, pf.fee FROM orders o JOIN pf ON pf.order_id = o.id WHERE o.status IN ('refund_pending','refunded') AND ($3 OR NOT o.is_test)) x WHERE ${range('x.day')}
        UNION ALL SELECT paid_at::date, COALESCE(provider_fees_minor, round(amount_minor * ${RATE})) FROM wallet_deposits WHERE status = 'success' AND ${range('paid_at')} AND ($3 OR NOT is_test)
        UNION ALL SELECT paid_at::date, round(amount_minor * ${RATE}) FROM agent_fee_payments WHERE status = 'success' AND method = 'paystack' AND ${range('paid_at')} AND ($3 OR NOT is_test)) y GROUP BY day),
    j AS (SELECT paid_at::date AS day, sum(CASE WHEN kind IN ('sub_registration','sub_renewal') THEN COALESCE(platform_share_minor, 0) ELSE amount_minor END) AS m FROM agent_fee_payments WHERE status = 'success' AND ${range('paid_at')} AND ($3 OR NOT is_test) GROUP BY 1),
    w AS (SELECT created_at::date AS day, sum(amount_minor) AS m FROM wallet_ledger WHERE type = 'reward' AND ${range('created_at')} GROUP BY 1),
    r AS (SELECT day, sum(m) AS m FROM (SELECT done_day AS day, sum(back) AS m FROM svc WHERE back > 0 AND ${range('done_day')} GROUP BY 1
      UNION ALL SELECT r.processed_at::date AS day, sum(r.amount_minor) AS m FROM refunds r JOIN orders o ON o.id = r.order_id WHERE r.status = 'processed' AND r.provider_refund_id IS NOT NULL AND ${range('r.processed_at')} AND ($3 OR NOT o.is_test) GROUP BY 1) rx GROUP BY day)
    SELECT to_char(days.day, 'YYYY-MM-DD') AS iso, p.*, d.sales AS d_sales, d.cost, d.nocost, d.agents, d.subs, pay.amt AS pay_amt, pay.fee AS pay_fee, fe.fee AS all_fee, j.m AS join_m, w.m AS reward_m, r.m AS prefund_m
      FROM days LEFT JOIN p ON p.day = days.day LEFT JOIN d ON d.day = days.day LEFT JOIN pay ON pay.day = days.day LEFT JOIN fe ON fe.day = days.day LEFT JOIN j ON j.day = days.day LEFT JOIN w ON w.day = days.day LEFT JOIN r ON r.day = days.day ORDER BY days.day`, [from, to, t]);
  const n = (v: unknown) => Number(v ?? 0);
  return rows.map((x: any) => finish({
    day: x.iso, orders: n(x.orders), dataMb: n(x.mb), salesMinor: n(x.sales), delivered: n(x.delivered_n), deliveredMinor: n(x.delivered_m), onWay: n(x.way_n), onWayMinor: n(x.way_m),
    failed: n(x.failed_n), failedMinor: n(x.failed_m), review: n(x.review_n), reviewMinor: n(x.review_m), hold: n(x.hold_n), holdMinor: n(x.hold_m), refunded: n(x.refunded_n), refundedMinor: n(x.refunded_m),
    doneSalesMinor: n(x.d_sales), costMinor: n(x.cost), noCost: n(x.nocost), agentsMinor: n(x.agents), subAgentsMinor: n(x.subs), joinFeesMinor: n(x.join_m), rewardsMinor: n(x.reward_m),
    feesMinor: n(x.all_fee), paystackInMinor: n(x.pay_amt), paystackFeeMinor: n(x.pay_fee), paystackRefundMinor: n(x.prefund_m), payoutMinor: 0, profitMinor: 0,
    afa: n(x.afa_n), afaMinor: n(x.afa_m), checkers: n(x.checkers_n), checkersMinor: n(x.checkers_m), mashup: n(x.mashup_n), mashupMinor: n(x.mashup_m), bills: n(x.bills_n), billsMinor: n(x.bills_m),
  }));
}
function finish(r: RecordDay): RecordDay {
  r.payoutMinor = r.paystackInMinor - r.paystackFeeMinor - r.paystackRefundMinor;
  r.profitMinor = r.doneSalesMinor + r.joinFeesMinor - r.costMinor - r.agentsMinor - r.subAgentsMinor - r.feesMinor - r.rewardsMinor;
  return r;
}

/**
 * The profit still to come: orders paid and sent to the supplier (whatever day they were paid) that are not delivered yet.
 * The cost is what the supplier last charged for the same bundle; an order with no known cost is left out, never guessed.
 */
export async function comingProfit(): Promise<{ comingOrders: number; comingMinor: number; comingAgentsMinor: number; comingSubAgentsMinor: number }> {
  const r = (await one(`SELECT count(*) FILTER (WHERE cost IS NOT NULL)::int AS n, COALESCE(sum(total_minor - cost - agents - fee) FILTER (WHERE cost IS NOT NULL), 0)::bigint AS m, COALESCE(sum(agents - subs), 0)::bigint AS a, COALESCE(sum(subs), 0)::bigint AS s FROM (
      SELECT o.total_minor, COALESCE(o.actual_cost_minor, o.expected_cost_minor, (SELECT x.actual_cost_minor FROM orders x WHERE x.network_code = o.network_code AND x.kind = o.kind AND x.product_snapshot->>'data_mb' = o.product_snapshot->>'data_mb' AND x.actual_cost_minor > 0
            ORDER BY (x.supplier_id = o.supplier_id) DESC NULLS LAST, x.id DESC LIMIT 1)) AS cost,
        COALESCE(CASE WHEN NOT o.via_store THEN o.agent_commission_minor WHEN o.parent_agent_id IS NULL THEN o.agent_profit_minor ELSE o.parent_profit_minor + o.agent_profit_minor END, 0) AS agents,
        CASE WHEN o.via_store AND o.parent_agent_id IS NOT NULL THEN COALESCE(o.agent_profit_minor, 0) ELSE 0 END AS subs,
        COALESCE((SELECT sum(COALESCE(p.provider_fees_minor, round(p.amount_minor * ${RATE}))) FROM payments p WHERE p.order_id = o.id AND p.status = 'success'), 0) AS fee
      FROM orders o WHERE o.status IN ('paid','processing') AND o.kind = 'data' AND ($1 OR NOT o.is_test)
      UNION ALL SELECT s.price_minor, s.cost_minor, s.markup_minor, CASE WHEN a.parent_agent_id IS NOT NULL THEN s.markup_minor ELSE 0 END,
        COALESCE((SELECT sum(round(p.amount_minor * ${RATE})) FROM service_payments p WHERE p.service_order_id = s.id AND p.status = 'success' AND p.provider = 'paystack'), 0)
      FROM service_orders s LEFT JOIN agents a ON a.id = s.store_agent_id WHERE s.status = 'sending' AND ($1 OR NOT EXISTS (SELECT 1 FROM service_payments p WHERE p.service_order_id = s.id AND p.is_test))) t`, [paymentsMode() !== 'live']))!;
  return { comingOrders: r.n, comingMinor: Number(r.m), comingAgentsMinor: Number(r.a), comingSubAgentsMinor: Number(r.s) };
}

export type BusinessRecord = RecordDay & { range: 'day' | 'week' | 'all'; from: string; to: string; days: RecordDay[] };
/** The first day any real money moved, so the total starts there. */
async function firstDay(today: string): Promise<string> {
  const r = await one(`SELECT to_char(LEAST(
      (SELECT min(paid_at) FROM orders WHERE ($1 OR NOT is_test)), (SELECT min(delivered_at) FROM orders WHERE status = 'successful' AND ($1 OR NOT is_test)),
      (SELECT min(paid_at) FROM payments WHERE status = 'success' AND ($1 OR NOT is_test)), (SELECT min(paid_at) FROM wallet_deposits WHERE status = 'success' AND ($1 OR NOT is_test)),
      (SELECT min(paid_at) FROM agent_fee_payments WHERE status = 'success' AND ($1 OR NOT is_test)), (SELECT min(created_at) FROM wallet_ledger WHERE type = 'reward'))::date, 'YYYY-MM-DD') AS d`, [paymentsMode() !== 'live']);
  return r?.d && r.d < today ? r.d : today;
}

/** One day, the week (Monday to Sunday) that holds that day, or everything since the first day: the same days added up, so the total always agrees with the records. */
export async function businessRecord(range: 'day' | 'week' | 'all', dayIso?: string | null): Promise<BusinessRecord> {
  const today = iso(new Date());
  let day = dayIso && /^\d{4}-\d{2}-\d{2}$/.test(dayIso) && !Number.isNaN(Date.parse(dayIso + 'T00:00:00Z')) ? dayIso : today;
  if (day > today) day = today;
  const at = Date.parse(day + 'T00:00:00Z');
  const monday = at - ((new Date(at).getUTCDay() + 6) % 7) * DAY;
  const from = range === 'all' ? await firstDay(today) : range === 'week' ? iso(new Date(monday)) : day;
  const sunday = iso(new Date(monday + 6 * DAY));
  const to = range === 'all' ? today : range === 'week' ? (sunday > today ? today : sunday) : day;
  const days = await recordDays(from, to);
  const total = { ...days[0] } as any;
  for (const d of days.slice(1)) for (const k of Object.keys(d)) if (k !== 'day') total[k] += (d as any)[k];
  return { ...total, range, from, to, days };
}

export async function supplierBalanceMinor(): Promise<number | null> {
  const b = await one('SELECT sum(balance_minor)::bigint AS b FROM suppliers WHERE is_enabled');
  return b?.b === null || b?.b === undefined ? null : Number(b.b);
}

const ghs = (m: number) => `${m < 0 ? '-' : ''}GHS ${(Math.abs(m) / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const label = (d: string) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
export const recordTitle = (r: BusinessRecord) => `${r.range === 'week' ? `Weekly record, ${label(r.from)} to ${label(r.to)}` : `Daily record, ${label(r.day)}`}: profit ${ghs(r.profitMinor)}`;
/** The same record in plain words, for email. */
export function recordText(r: BusinessRecord): string {
  const gb = (r.dataMb / 1024).toLocaleString('en-GB', { maximumFractionDigits: 1 });
  const held = (name: string, n: number, m: number) => `${name}: ${n} order${n === 1 ? '' : 's'}, ${ghs(m)}`;
  return [
    r.range === 'week' ? `YOUR WEEK, ${label(r.from)} to ${label(r.to)}` : `YOUR DAY, ${label(r.day)}`,
    `Total orders: ${r.orders}`, `Data sold: ${gb} GB`, `Sales: ${ghs(r.salesMinor)}`, ...otherSales(r).map(([w, n, m]) => `  ${w}: ${n}, ${ghs(m)} (inside the sales)`), `Delivered: ${r.delivered}`, '',
    'MONEY TO PUT ASIDE', `Agents' profit: ${ghs(r.agentsMinor)}`, `Sub-Agents' profit: ${ghs(r.subAgentsMinor)}`, `Total to put aside: ${ghs(r.agentsMinor + r.subAgentsMinor)}`, '',
    'ORDERS NOT DELIVERED', held('Failed', r.failed, r.failedMinor), held('Reviewing', r.review, r.reviewMinor), held('On hold', r.hold, r.holdMinor), ...(r.onWay ? [held('Still sending', r.onWay, r.onWayMinor)] : []), '',
    'YOUR PROFIT', `Delivered sales: ${ghs(r.doneSalesMinor)}`, ...(r.joinFeesMinor ? [`Agent joining fees: +${ghs(r.joinFeesMinor)}`] : []), `Supplier cost: -${ghs(r.costMinor)}`, `Agents and sub-agents: -${ghs(r.agentsMinor + r.subAgentsMinor)}`, `Paystack fee: -${ghs(r.feesMinor)}`,
    ...(r.rewardsMinor ? [`Rewards given to customers: -${ghs(r.rewardsMinor)}`] : []), `My profit: ${ghs(r.profitMinor)}`, ...(r.noCost ? [`Note: ${r.noCost} delivered order${r.noCost === 1 ? ' has' : 's have'} no supplier cost, so the profit may be a little high.`] : []), '',
    'PAYSTACK', `Customers paid: ${ghs(r.paystackInMinor)}`, `Paystack fee (about 2%): -${ghs(r.paystackFeeMinor)}`, ...(r.paystackRefundMinor ? [`Refunded by Paystack: -${ghs(r.paystackRefundMinor)}`] : []), `Paystack will pay you: ${ghs(r.payoutMinor)}`,
    ...(r.range === 'week' ? ['', 'DAY BY DAY', ...r.days.map((d) => `${label(d.day)}: ${d.orders} orders, profit ${ghs(d.profitMinor)}, Paystack pays ${ghs(d.payoutMinor)}`)] : []),
  ].join('\n');
}
