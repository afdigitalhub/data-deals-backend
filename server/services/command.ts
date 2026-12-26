// Owner command center: money at a glance with period comparison, charts, live activity feed, who is online,
// health and export. Every query reads an indexed time window; summaries are cached for 15 seconds so a busy
// dashboard never slows the shop.
import { COVERED, FROM_PROFIT } from './bonus.js';
import { paymentsMode } from '../config.js';
import { one, q } from '../db/pool.js';
import { maskPhone } from '../lib/util.js';
import { HttpError } from '../http/core.js';

export const ONLINE_WINDOW_MS = 2 * 60_000;
export const LAST_SEEN_THROTTLE_MS = 60_000;
export const LOW_SUPPLIER_BALANCE_MINOR = 20_000; // GHS 200
const PAID = `('paid','queued','processing','successful','failed','needs_review','refund_pending','refunded')`;
const HELD = `('paid','queued','processing','needs_review')`;

// ---------- Periods ----------
export type PeriodKey = 'today' | 'yesterday' | 'week' | 'month' | 'custom';
export interface Period { key: PeriodKey; from: Date; to: Date; prevFrom: Date; prevTo: Date; bucket: 'hour' | 'day'; label: string; compareLabel: string }

const startOfDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
const DAY = 86_400_000;

/** Ghana runs on GMT all year, so calendar periods are UTC days. "To" is exclusive. */
export function resolvePeriod(key: string, fromStr?: string | null, toStr?: string | null, now = new Date()): Period {
  const today = startOfDay(now);
  let from: Date; let to: Date; let prevFrom: Date; let label: string; let compareLabel: string;
  switch (key) {
    case 'yesterday':
      from = new Date(today.getTime() - DAY); to = today; prevFrom = new Date(from.getTime() - DAY);
      label = 'Yesterday'; compareLabel = 'vs the day before'; break;
    case 'week': {
      const dow = (today.getUTCDay() + 6) % 7; // Monday = 0
      from = new Date(today.getTime() - dow * DAY); to = now; prevFrom = new Date(from.getTime() - 7 * DAY);
      label = 'This week'; compareLabel = 'vs same point last week'; break;
    }
    case 'month':
      from = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1)); to = now;
      prevFrom = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1));
      label = 'This month'; compareLabel = 'vs same point last month'; break;
    case 'custom': {
      const ok = (s?: string | null) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);
      if (!ok(fromStr) || !ok(toStr)) throw new HttpError(400, 'Choose a start and end date', 'bad_range');
      from = new Date(`${fromStr}T00:00:00Z`); to = new Date(new Date(`${toStr}T00:00:00Z`).getTime() + DAY);
      if (to <= from) throw new HttpError(400, 'The end date must be on or after the start date', 'bad_range');
      if (to.getTime() - from.getTime() > 400 * DAY) throw new HttpError(400, 'Choose a range of at most 400 days', 'bad_range');
      prevFrom = new Date(from.getTime() - (to.getTime() - from.getTime()));
      label = `${fromStr} to ${toStr}`; compareLabel = 'vs the period before'; break;
    }
    default:
      from = today; to = now; prevFrom = new Date(today.getTime() - DAY);
      label = 'Today'; compareLabel = 'vs same time yesterday'; key = 'today';
  }
  // The previous period has the same length, so a part-finished day, week or month compares like with like.
  const prevTo = new Date(Math.min(prevFrom.getTime() + (to.getTime() - from.getTime()), from.getTime()));
  const bucket = to.getTime() - from.getTime() <= 2 * DAY ? 'hour' : 'day';
  return { key: key as PeriodKey, from, to, prevFrom, prevTo, bucket, label, compareLabel };
}

/** Change against the previous period, in percent with one decimal. null when there is nothing to compare with. */
export function pctChange(cur: number, prev: number): number | null {
  if (!prev) return cur ? null : 0;
  return Math.round(((cur - prev) / Math.abs(prev)) * 1000) / 10;
}

const includeTest = () => paymentsMode() !== 'live';

// ---------- Money ----------
/**
 * Totals for one window.
 * Platform profit = delivered sales − supplier cost − agent and reseller profit on those sales − reward cash credited to
 * wallets (spin prizes, referral commission). Discounts are already taken out of the sale price, so they are not taken twice.
 */
export async function periodTotals(from: Date, to: Date) {
  const t = includeTest();
  const o = (await one(`SELECT
      COALESCE(sum(total_minor) FILTER (WHERE paid_at >= $1 AND paid_at < $2 AND status IN ${PAID}), 0)::bigint AS gross,
      count(*) FILTER (WHERE paid_at >= $1 AND paid_at < $2 AND status IN ${PAID})::int AS orders,
      COALESCE(sum(total_minor) FILTER (WHERE delivered_at >= $1 AND delivered_at < $2 AND status = 'successful'), 0)::bigint AS delivered_sales,
      COALESCE(sum(COALESCE(actual_cost_minor, expected_cost_minor, 0)) FILTER (WHERE delivered_at >= $1 AND delivered_at < $2 AND status = 'successful'), 0)::bigint AS supplier_cost,
      COALESCE(sum(CASE WHEN via_store THEN COALESCE(agent_profit_minor, 0) + COALESCE(parent_profit_minor, 0) ELSE 0 END) FILTER (WHERE delivered_at >= $1 AND delivered_at < $2 AND status = 'successful'), 0)::bigint AS agent_payouts,
      count(*) FILTER (WHERE delivered_at >= $1 AND delivered_at < $2 AND status = 'successful')::int AS delivered,
      COALESCE(sum((product_snapshot->>'data_mb')::bigint) FILTER (WHERE delivered_at >= $1 AND delivered_at < $2 AND status = 'successful' AND kind = 'data'), 0)::bigint AS mb
    FROM orders WHERE ($3 OR NOT is_test) AND ((paid_at >= $1 AND paid_at < $2) OR (delivered_at >= $1 AND delivered_at < $2))`, [from, to, t]))!;
  const rewards = Number((await one(`SELECT COALESCE(sum(amount_minor), 0)::bigint AS r FROM wallet_ledger WHERE ${FROM_PROFIT} AND created_at >= $1 AND created_at < $2`, [from, to]))!.r);
  const plans = Number((await one(`SELECT COALESCE(-sum(amount_minor), 0)::bigint AS m FROM wallet_ledger WHERE type IN ('plan','plan_refund') AND created_at >= $1 AND created_at < $2`, [from, to]))!.m); const lost = Number((await one(`SELECT COALESCE(-sum(amount_minor), 0)::bigint AS m FROM credit_ledger WHERE type = 'lost' AND created_at >= $1 AND created_at < $2`, [from, to]))!.m);
  const covered = Number((await one(`SELECT COALESCE(sum(${COVERED('orders')}), 0)::bigint AS c FROM orders WHERE status = 'successful' AND delivered_at >= $1 AND delivered_at < $2 AND ($3 OR NOT is_test)`, [from, to, t]))!.c);
  const fees = (await one(`SELECT
      COALESCE(sum(CASE WHEN kind IN ('sub_registration','sub_renewal') THEN COALESCE(platform_share_minor, 0) ELSE amount_minor END), 0)::bigint AS income,
      COALESCE(sum(platform_share_minor) FILTER (WHERE kind IN ('sub_registration','sub_renewal')), 0)::bigint AS sub_share,
      COALESCE(sum(amount_minor) FILTER (WHERE kind IN ('signup','renewal')), 0)::bigint AS agent_fees
    FROM agent_fee_payments WHERE status = 'success' AND paid_at >= $1 AND paid_at < $2 AND ($3 OR NOT is_test)`, [from, to, t]))!;
  const topups = (await one(`SELECT COALESCE(sum(amount_minor), 0)::bigint AS a, count(*)::int AS n FROM wallet_deposits WHERE status = 'success' AND paid_at >= $1 AND paid_at < $2 AND ($3 OR NOT is_test)`, [from, to, t]))!;
  const refunds = (await one(`SELECT COALESCE(sum(r.amount_minor), 0)::bigint AS a, count(*)::int AS n FROM refunds r JOIN orders o ON o.id = r.order_id
    WHERE r.status = 'processed' AND COALESCE(r.processed_at, r.created_at) >= $1 AND COALESCE(r.processed_at, r.created_at) < $2 AND ($3 OR NOT o.is_test)`, [from, to, t]))!;
  const profit = Number(o.delivered_sales) - Number(o.supplier_cost) - Number(o.agent_payouts) - rewards + covered + plans - lost;
  return {
    grossSalesMinor: Number(o.gross), orders: o.orders, deliveredSalesMinor: Number(o.delivered_sales), supplierCostMinor: Number(o.supplier_cost),
    agentPayoutsMinor: Number(o.agent_payouts), rewardsCashMinor: rewards, platformProfitMinor: profit, delivered: o.delivered, deliveredMb: Number(o.mb),
    feeIncomeMinor: Number(fees.income), subFeeShareMinor: Number(fees.sub_share), agentFeesMinor: Number(fees.agent_fees),
    topupsMinor: Number(topups.a), topups: topups.n, refundsMinor: Number(refunds.a), refunds: refunds.n,
  };
}

/** Money owed right now (not tied to a period). */
export async function balancesNow() {
  const t = includeTest();
  const wallet = Number((await one(`SELECT COALESCE(sum(amount_minor), 0)::bigint AS b FROM wallet_ledger`))!.b);
  const avail = Number((await one(`SELECT COALESCE(sum(amount_minor), 0)::bigint AS b FROM agent_ledger`))!.b);
  const pending = Number((await one(`SELECT COALESCE(sum(COALESCE(agent_profit_minor, 0) + COALESCE(parent_profit_minor, 0)), 0)::bigint AS p FROM orders
    WHERE via_store AND status IN ${HELD} AND ($1 OR NOT is_test)`, [t]))!.p);
  const suppliers = (await q(`SELECT id, name, is_enabled, last_check_ok, last_check_at, last_check_message, balance_minor, balance_checked_at FROM suppliers WHERE is_enabled ORDER BY name`)).map((s) => ({
    id: Number(s.id), name: s.name, ok: s.last_check_ok, checkedAt: s.last_check_at, message: s.last_check_message,
    balanceMinor: s.balance_minor === null ? null : Number(s.balance_minor), balanceCheckedAt: s.balance_checked_at,
    low: s.balance_minor !== null && Number(s.balance_minor) < LOW_SUPPLIER_BALANCE_MINOR,
  }));
  return { walletOwedMinor: wallet, agentAvailableMinor: avail, agentPendingMinor: pending, agentOwedMinor: avail + pending, suppliers, lowBalanceMinor: LOW_SUPPLIER_BALANCE_MINOR };
}

// ---------- Charts ----------
export async function charts(p: Period) {
  const t = includeTest();
  const args = [p.from, p.to, t];
  const step = p.bucket === 'hour' ? '1 hour' : '1 day';
  const series = await q(`WITH b AS (SELECT generate_series(date_trunc('${p.bucket}', $1::timestamptz), $2::timestamptz - interval '1 second', interval '${step}') AS at),
      s AS (SELECT date_trunc('${p.bucket}', paid_at) AS at, sum(total_minor) AS sales, count(*) AS orders FROM orders
            WHERE paid_at >= $1 AND paid_at < $2 AND status IN ${PAID} AND ($3 OR NOT is_test) GROUP BY 1),
      d AS (SELECT date_trunc('${p.bucket}', delivered_at) AS at,
              sum(total_minor - COALESCE(actual_cost_minor, expected_cost_minor, 0) - CASE WHEN via_store THEN COALESCE(agent_profit_minor, 0) + COALESCE(parent_profit_minor, 0) ELSE 0 END) AS margin
            FROM orders WHERE delivered_at >= $1 AND delivered_at < $2 AND status = 'successful' AND ($3 OR NOT is_test) GROUP BY 1),
      r AS (SELECT date_trunc('${p.bucket}', created_at) AS at, sum(amount_minor) AS cash FROM wallet_ledger WHERE type = 'reward' AND created_at >= $1 AND created_at < $2 GROUP BY 1)
    SELECT b.at, COALESCE(s.sales, 0)::bigint AS sales, COALESCE(s.orders, 0)::int AS orders, (COALESCE(d.margin, 0) - COALESCE(r.cash, 0))::bigint AS profit
    FROM b LEFT JOIN s ON s.at = b.at LEFT JOIN d ON d.at = b.at LEFT JOIN r ON r.at = b.at ORDER BY b.at`, args);
  const networks = await q(`SELECT network_code AS network, count(*)::int AS orders, COALESCE(sum(total_minor), 0)::bigint AS sales,
      COALESCE(sum((product_snapshot->>'data_mb')::bigint) FILTER (WHERE status = 'successful' AND kind = 'data'), 0)::bigint AS mb
    FROM orders WHERE paid_at >= $1 AND paid_at < $2 AND status IN ${PAID} AND ($3 OR NOT is_test) GROUP BY 1 ORDER BY orders DESC`, args);
  const bundles = await q(`SELECT network_code AS network, kind, COALESCE(product_snapshot->>'name', 'Bundle') AS name, (product_snapshot->>'data_mb')::bigint AS mb, count(*)::int AS orders, COALESCE(sum(total_minor), 0)::bigint AS sales
    FROM orders WHERE paid_at >= $1 AND paid_at < $2 AND status IN ${PAID} AND ($3 OR NOT is_test) GROUP BY 1, 2, 3, 4 ORDER BY orders DESC, sales DESC LIMIT 8`, args);
  const stores = await q(`SELECT CASE WHEN o.via_store THEN COALESCE(a.store_name, 'Agent store') ELSE 'Main site' END AS store, bool_or(a.parent_agent_id IS NOT NULL) AS sub,
      count(*)::int AS orders, COALESCE(sum(o.total_minor), 0)::bigint AS sales
    FROM orders o LEFT JOIN agents a ON a.id = o.agent_id AND o.via_store
    WHERE o.paid_at >= $1 AND o.paid_at < $2 AND o.status IN ${PAID} AND ($3 OR NOT o.is_test) GROUP BY 1 ORDER BY sales DESC LIMIT 10`, args);
  // Profit per supplier: delivered orders, grouped by the supplier that actually delivered them (manual orders have none).
  const bySupplier = await q(`SELECT COALESCE(s.name, 'Manual / other') AS supplier, count(*)::int AS delivered, COALESCE(sum(o.total_minor), 0)::bigint AS sales,
      COALESCE(sum(COALESCE(o.actual_cost_minor, o.expected_cost_minor, 0)), 0)::bigint AS cost,
      COALESCE(sum(CASE WHEN o.via_store THEN COALESCE(o.agent_profit_minor, 0) + COALESCE(o.parent_profit_minor, 0) ELSE 0 END), 0)::bigint AS agents
    FROM orders o
      LEFT JOIN LATERAL (SELECT d.supplier_id FROM delivery_attempts d WHERE d.order_id = o.id AND d.status = 'success' ORDER BY d.id DESC LIMIT 1) da ON true
      LEFT JOIN suppliers s ON s.id = da.supplier_id
    WHERE o.delivered_at >= $1 AND o.delivered_at < $2 AND o.status = 'successful' AND ($3 OR NOT o.is_test) GROUP BY 1 ORDER BY sales DESC`, args);
  const speed = await q(`SELECT network_code AS network, count(*)::int AS delivered,
      round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM delivered_at - paid_at)) / 60)::numeric, 1)::float AS median_min
    FROM orders WHERE delivered_at >= $1 AND delivered_at < $2 AND status = 'successful' AND paid_at IS NOT NULL AND ($3 OR NOT is_test) GROUP BY 1 ORDER BY 1`, args);
  const outcome = (await one(`SELECT count(*)::int AS total,
      count(*) FILTER (WHERE status = 'successful')::int AS delivered,
      count(*) FILTER (WHERE status IN ('failed','refund_pending','refunded'))::int AS failed,
      count(*) FILTER (WHERE status IN ${HELD})::int AS held
    FROM orders WHERE paid_at >= $1 AND paid_at < $2 AND status IN ${PAID} AND ($3 OR NOT is_test)`, args))!;
  return {
    bucket: p.bucket,
    series: series.map((r) => ({ at: r.at, salesMinor: Number(r.sales), profitMinor: Number(r.profit), orders: r.orders })),
    networks: networks.map((r) => ({ network: r.network, orders: r.orders, salesMinor: Number(r.sales), mb: Number(r.mb) })),
    bundles: bundles.map((r) => ({ network: r.network, kind: r.kind, name: r.name, mb: r.mb === null ? null : Number(r.mb), orders: r.orders, salesMinor: Number(r.sales) })),
    suppliers: bySupplier.map((r) => ({ supplier: r.supplier, delivered: r.delivered, salesMinor: Number(r.sales), costMinor: Number(r.cost), agentMinor: Number(r.agents), profitMinor: Number(r.sales) - Number(r.cost) - Number(r.agents) })),
    stores: stores.map((r) => ({ store: r.store, sub: !!r.sub, orders: r.orders, salesMinor: Number(r.sales) })),
    speed: speed.map((r) => ({ network: r.network, delivered: r.delivered, medianMin: r.median_min })),
    outcome,
  };
}

// ---------- Cache ----------
const cache = new Map<string, { at: number; v: unknown }>();
export async function cached<T>(key: string, ms: number, fn: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ms) return hit.v as T;
  const v = await fn();
  cache.set(key, { at: Date.now(), v });
  if (cache.size > 200) for (const k of [...cache.keys()].slice(0, 100)) cache.delete(k);
  return v;
}
export const clearCommandCache = () => cache.clear();

export async function summary(p: Period) {
  return cached(`sum:${p.key}:${p.from.toISOString()}:${p.key === 'today' || p.key === 'week' || p.key === 'month' ? '' : p.to.toISOString()}`, 15_000, async () => {
    const [cur, prev, now, ch] = await Promise.all([periodTotals(p.from, p.to), periodTotals(p.prevFrom, p.prevTo), balancesNow(), charts(p)]);
    const keys = ['grossSalesMinor', 'platformProfitMinor', 'feeIncomeMinor', 'topupsMinor', 'refundsMinor', 'orders', 'delivered', 'deliveredMb'] as const;
    const change = Object.fromEntries(keys.map((k) => [k, pctChange(cur[k], prev[k])]));
    return {
      period: { key: p.key, label: p.label, compareLabel: p.compareLabel, from: p.from, to: p.to, prevFrom: p.prevFrom, prevTo: p.prevTo, bucket: p.bucket },
      current: cur, previous: prev, change, now, charts: ch, generatedAt: new Date(),
    };
  });
}

// ---------- Health ----------
export async function health() {
  return cached('health', 10_000, async () => {
    const t = includeTest();
    const r = (await one(`SELECT
        (SELECT count(*)::int FROM orders WHERE status IN ${HELD} AND ($1 OR NOT is_test)) AS held,
        (SELECT count(*)::int FROM orders WHERE status = 'needs_review' AND ($1 OR NOT is_test)) AS review,
        (SELECT count(*)::int FROM order_events WHERE to_status = 'failed' AND created_at > now() - interval '1 hour') AS failed_hour,
        (SELECT count(*)::int FROM agent_withdrawals WHERE status IN ('requested','processing')) AS withdrawals,
        (SELECT COALESCE(sum(amount_minor), 0)::bigint FROM agent_withdrawals WHERE status IN ('requested','processing')) AS withdrawals_minor,
        (SELECT count(*)::int FROM agents WHERE status = 'pending') AS applications,
        (SELECT count(*)::int FROM support_tickets WHERE status = 'open') AS tickets`, [t]))!;
    const sup = await q(`SELECT name, last_check_ok, last_check_at, balance_minor FROM suppliers WHERE is_enabled ORDER BY name`);
    return {
      held: r.held, review: r.review, failedLastHour: r.failed_hour, pendingWithdrawals: r.withdrawals, pendingWithdrawalsMinor: Number(r.withdrawals_minor),
      pendingApplications: r.applications, openTickets: r.tickets, paymentMode: paymentsMode(),
      suppliers: sup.map((s) => ({ name: s.name, ok: s.last_check_ok, checkedAt: s.last_check_at, low: s.balance_minor !== null && Number(s.balance_minor) < LOW_SUPPLIER_BALANCE_MINOR })),
    };
  });
}

// ---------- Live activity feed ----------
export const FEED_TYPES = ['order_paid', 'delivered', 'failed', 'refund', 'topup', 'withdrawal', 'agent_signup', 'sub_fee', 'promo_claim', 'spin_win', 'admin_action'] as const;
export type FeedType = (typeof FEED_TYPES)[number];

export async function feed(opts: { types?: FeedType[]; before?: Date | null; limit?: number; showMoney: boolean; reveal: boolean }) {
  const want = new Set(opts.types?.length ? opts.types : FEED_TYPES);
  const lim = Math.min(Math.max(opts.limit ?? 50, 1), 100);
  const before = opts.before ?? new Date(Date.now() + 60_000);
  const t = includeTest();
  // Each part reads its own indexed time column, newest first, and is capped; the union is sorted once.
  const parts: string[] = [];
  const o = (col: string) => `${col} < $1 AND ${col} > $1 - interval '90 days'`;
  if (want.has('order_paid')) parts.push(`(SELECT 'order_paid' AS type, o.id::text AS id, o.paid_at AS at, o.reference AS ref, o.total_minor AS amount, o.recipient_phone AS phone, o.network_code AS network, COALESCE(o.product_snapshot->>'name', '') AS what, a.store_name AS store, u.full_name AS who
      FROM orders o LEFT JOIN agents a ON a.id = o.agent_id AND o.via_store LEFT JOIN users u ON u.id = o.user_id WHERE ${o('o.paid_at')} AND ($3 OR NOT o.is_test) ORDER BY o.paid_at DESC LIMIT $2)`);
  if (want.has('delivered')) parts.push(`(SELECT 'delivered', o.id::text, o.delivered_at, o.reference, o.total_minor, o.recipient_phone, o.network_code, COALESCE(o.product_snapshot->>'name', ''), a.store_name, NULL
      FROM orders o LEFT JOIN agents a ON a.id = o.agent_id AND o.via_store WHERE o.status = 'successful' AND ${o('o.delivered_at')} AND ($3 OR NOT o.is_test) ORDER BY o.delivered_at DESC LIMIT $2)`);
  if (want.has('failed')) parts.push(`(SELECT 'failed', e.id::text, e.created_at, o.reference, o.total_minor, o.recipient_phone, o.network_code, COALESCE(e.message, ''), NULL, NULL
      FROM order_events e JOIN orders o ON o.id = e.order_id WHERE e.to_status = 'failed' AND ${o('e.created_at')} AND ($3 OR NOT o.is_test) ORDER BY e.created_at DESC LIMIT $2)`);
  if (want.has('refund')) parts.push(`(SELECT 'refund', r.id::text, r.created_at, o.reference, r.amount_minor, o.recipient_phone, o.network_code, r.status, NULL, NULL
      FROM refunds r JOIN orders o ON o.id = r.order_id WHERE ${o('r.created_at')} AND ($3 OR NOT o.is_test) ORDER BY r.created_at DESC LIMIT $2)`);
  if (want.has('topup')) parts.push(`(SELECT 'topup', d.id::text, d.paid_at, d.reference, d.amount_minor, u.phone, NULL, d.channel, NULL, u.full_name
      FROM wallet_deposits d JOIN users u ON u.id = d.user_id WHERE d.status = 'success' AND ${o('d.paid_at')} AND ($3 OR NOT d.is_test) ORDER BY d.paid_at DESC LIMIT $2)`);
  if (want.has('withdrawal')) parts.push(`(SELECT 'withdrawal', w.id::text, w.created_at, a.id::text, w.amount_minor, w.momo_number, w.momo_network, w.status, a.store_name, a.name
      FROM agent_withdrawals w JOIN agents a ON a.id = w.agent_id WHERE ${o('w.created_at')} ORDER BY w.created_at DESC LIMIT $2)`);
  if (want.has('agent_signup')) parts.push(`(SELECT 'agent_signup', a.id::text, a.created_at, a.id::text, NULL::bigint, a.phone, NULL, a.status, a.store_name, a.name || CASE WHEN a.parent_agent_id IS NOT NULL THEN ' (sub agent of ' || COALESCE(p.store_name, 'an agent') || ')' ELSE '' END
      FROM agents a LEFT JOIN agents p ON p.id = a.parent_agent_id WHERE ${o('a.created_at')} ORDER BY a.created_at DESC LIMIT $2)`);
  if (want.has('sub_fee')) parts.push(`(SELECT 'sub_fee', f.id::text, f.paid_at, f.agent_id::text, f.amount_minor, NULL, NULL, f.kind, a.store_name, COALESCE(f.platform_share_minor, 0)::text
      FROM agent_fee_payments f JOIN agents a ON a.id = f.agent_id WHERE f.status = 'success' AND ${o('f.paid_at')} AND ($3 OR NOT f.is_test) ORDER BY f.paid_at DESC LIMIT $2)`);
  if (want.has('promo_claim')) parts.push(`(SELECT 'promo_claim', c.id::text, c.created_at, p.code, NULL::bigint, c.phone, NULL, c.role, NULL, u.full_name
      FROM promo_claims c JOIN promo_codes p ON p.id = c.promo_id LEFT JOIN users u ON u.id = c.user_id WHERE ${o('c.created_at')} ORDER BY c.created_at DESC LIMIT $2)`);
  if (want.has('spin_win')) parts.push(`(SELECT 'spin_win', s.id::text, s.created_at, o.reference, s.cost_minor, COALESCE(s.phone, u.phone), NULL, s.prize_label, NULL, u.full_name
      FROM spins s LEFT JOIN orders o ON o.id = s.order_id LEFT JOIN users u ON u.id = s.user_id WHERE s.prize_kind <> 'none' AND ${o('s.created_at')} ORDER BY s.created_at DESC LIMIT $2)`);
  if (want.has('admin_action')) parts.push(`(SELECT 'admin_action', l.id::text, l.created_at, l.entity_type || ':' || COALESCE(l.entity_id, ''), NULL::bigint, NULL, NULL, l.action, NULL, u.full_name
      FROM audit_logs l JOIN users u ON u.id = l.actor_user_id WHERE u.role <> 'customer' AND l.action NOT IN ('admin.request','admin.login','admin.logout','promo.claim') AND l.action NOT LIKE 'command.%' AND l.action NOT LIKE 'order.%' AND ${o('l.created_at')} ORDER BY l.created_at DESC LIMIT $2)`);
  if (!parts.length) return { items: [], next: null };
  // $3 is named in the outer query too: some parts (withdrawals, claims, staff actions) do not use it on their own.
  const rows = await q(`SELECT * FROM (${parts.join(' UNION ALL ')}) x(type, id, at, ref, amount, phone, network, what, store, who) WHERE $3::boolean IS NOT NULL ORDER BY at DESC, type, id DESC LIMIT $2`, [before, lim, t]);
  const items = rows.map((r) => feedItem(r, opts));
  return { items, next: rows.length === lim ? rows[rows.length - 1].at : null };
}

// Order changes already show as order events, so staff actions here are the decisions around the business.
const ACTION_WORDS: Record<string, string> = {
  'withdrawal.paid': 'paid a withdrawal', 'withdrawal.rejected': 'rejected a withdrawal', 'settings.update': 'changed settings', 'routing.update': 'changed supplier routing',
  'promo.create': 'created a promo code', 'agent.approve': 'approved an agent', 'agent.reject': 'rejected an agent application', 'agent.pause': 'paused an agent store', 'agent.restore': 'restored an agent store',
  'agent.level': 'changed an agent level', 'wallet.adjust': 'adjusted a wallet', 'product.update': 'updated a product', 'product.create': 'added a product', 'message.send': 'sent a message', 'team.invite_accepted': 'joined the team',
  'referral.flag': 'flagged a referral', 'agent.recruitment': 'changed sub agent recruiting', 'agent.block_withdrawals': 'held withdrawals', 'agent.unblock_withdrawals': 'allowed withdrawals', 'agent.reinstate': 'brought back a reseller',
  'subagent.pause': 'suspended a reseller', 'subagent.restore': 'restored a reseller', 'subagent.remove': 'removed a reseller', 'subagent.approve': 'approved a reseller',
  'subagent.block_withdrawals': 'held a sub agent\'s withdrawals', 'subagent.unblock_withdrawals': 'allowed a sub agent\'s withdrawals', 'subagent.reset_password': 'sent a sub agent a password reset',
};
const ENTITY_WORDS: Record<string, string> = { agent: 'Agent', user: 'User', promo_code: 'Promo', product: 'Product', setting: 'Setting', agent_withdrawal: 'Withdrawal', report: 'Report', supplier: 'Supplier' };
function feedItem(r: any, opts: { showMoney: boolean; reveal: boolean }) {
  const phone = r.phone ? (opts.reveal ? r.phone : maskPhone(r.phone)) : null;
  const amount = opts.showMoney && r.amount !== null && r.amount !== undefined ? Number(r.amount) : null;
  const base = { key: `${r.type}:${r.id}`, type: r.type as FeedType, at: r.at, amountMinor: amount, phone, network: r.network ?? null };
  switch (r.type) {
    case 'order_paid': return { ...base, title: `Order paid: ${r.what || 'bundle'}`, detail: [r.store ? `via ${r.store}` : 'main site', r.who].filter(Boolean).join(' · '), ref: r.ref, link: `/admin/orders/${r.ref}` };
    case 'delivered': return { ...base, title: `Delivered: ${r.what || 'bundle'}`, detail: r.store ? `via ${r.store}` : 'main site', ref: r.ref, link: `/admin/orders/${r.ref}` };
    case 'failed': return { ...base, title: 'Delivery failed', detail: r.what || '', ref: r.ref, link: `/admin/orders/${r.ref}` };
    case 'refund': return { ...base, title: `Refund ${r.what}`, detail: '', ref: r.ref, link: `/admin/orders/${r.ref}` };
    case 'topup': return { ...base, title: 'Wallet top-up', detail: [r.who, r.what].filter(Boolean).join(' · '), ref: r.ref, link: null };
    case 'withdrawal': return { ...base, title: 'Withdrawal request', detail: [r.store || r.who, r.what === 'requested' ? 'waiting' : r.what].filter(Boolean).join(' · '), ref: null, link: `/admin/agents?tab=withdrawals` };
    case 'agent_signup': return { ...base, title: r.who?.includes('(sub agent of') ? 'New sub agent' : 'New agent', detail: [r.store, r.who].filter(Boolean).join(' · '), ref: null, link: `/admin/agents/${r.ref}` };
    case 'sub_fee': return { ...base, title: r.what === 'signup' || r.what === 'renewal' ? 'Agent fee paid' : 'Sub agent fee paid', detail: [r.store, opts.showMoney && (r.what === 'sub_registration' || r.what === 'sub_renewal') ? `platform share ${(Number(r.who) / 100).toFixed(2)}` : null].filter(Boolean).join(' · '), ref: null, link: `/admin/agents/${r.ref}` };
    case 'promo_claim': return { ...base, title: `Code ${r.ref} claimed`, detail: [r.who, r.what === 'agent' ? 'agent' : 'customer'].filter(Boolean).join(' · '), ref: r.ref, link: '/admin/rewards' };
    case 'spin_win': return { ...base, title: `Spin win: ${r.what}`, detail: r.who || 'guest', ref: r.ref, link: r.ref ? `/admin/orders/${r.ref}` : '/admin/rewards' };
    default: {
      const [ent, id] = String(r.ref).split(':');
      return { ...base, title: `${r.who || 'Staff'} ${ACTION_WORDS[r.what] || r.what.replace(/[._]/g, ' ')}`, detail: id ? `${ENTITY_WORDS[ent] || ent} #${id}` : ENTITY_WORDS[ent] || '', ref: null, link: ent === 'agent' && id ? `/admin/agents/${id}` : '/admin/audit' };
    }
  }
}

// ---------- People and presence ----------
export type PeopleKind = 'all' | 'customer' | 'agent' | 'subagent' | 'staff';
export async function people(opts: { kind: PeopleKind; q: string; sort: 'active' | 'name'; online: boolean; reveal: boolean; limit?: number }) {
  const term = opts.q.trim().toLowerCase().slice(0, 60);
  const digits = term.replace(/\D/g, '');
  const rows = await q(`SELECT u.id, u.full_name, u.email, u.phone, u.role, u.last_seen_at, u.created_at, a.id AS agent_id, a.store_name, a.parent_agent_id IS NOT NULL AS is_sub,
      CASE WHEN u.role <> 'customer' THEN 'staff' WHEN a.id IS NOT NULL AND a.parent_agent_id IS NOT NULL THEN 'subagent' WHEN a.id IS NOT NULL THEN 'agent' ELSE 'customer' END AS kind
    FROM users u LEFT JOIN LATERAL (SELECT id, store_name, parent_agent_id FROM agents WHERE user_id = u.id AND status NOT IN ('rejected') ORDER BY id LIMIT 1) a ON true
    WHERE ($1 = 'all' OR (CASE WHEN u.role <> 'customer' THEN 'staff' WHEN a.id IS NOT NULL AND a.parent_agent_id IS NOT NULL THEN 'subagent' WHEN a.id IS NOT NULL THEN 'agent' ELSE 'customer' END) = $1)
      AND ($2 = '' OR lower(u.full_name) LIKE '%' || $2 || '%' OR lower(u.email) LIKE '%' || $2 || '%' OR lower(COALESCE(a.store_name, '')) LIKE '%' || $2 || '%' OR ($3 <> '' AND length($3) >= 3 AND u.phone LIKE '%' || $3 || '%'))
      AND (NOT $4 OR u.last_seen_at > now() - make_interval(secs => $5))
    ORDER BY ${opts.sort === 'name' ? 'lower(u.full_name)' : 'u.last_seen_at DESC NULLS LAST, u.id DESC'} LIMIT $6`,
  [opts.kind, term, digits, opts.online, ONLINE_WINDOW_MS / 1000, Math.min(opts.limit ?? 100, 300)]);
  const now = Date.now();
  return rows.map((r) => ({
    id: Number(r.id), name: r.full_name, email: opts.reveal ? r.email : maskEmailLite(r.email), phone: r.phone ? (opts.reveal ? r.phone : maskPhone(r.phone)) : null,
    kind: r.kind as PeopleKind, role: r.role, store: r.store_name, agentId: r.agent_id ? Number(r.agent_id) : null,
    lastSeenAt: r.last_seen_at, online: !!r.last_seen_at && now - new Date(r.last_seen_at).getTime() < ONLINE_WINDOW_MS, joinedAt: r.created_at,
  }));
}
const maskEmailLite = (e: string) => { const [u, d] = String(e || '').split('@'); return d ? `${u.slice(0, 2)}•••@${d}` : ''; };

export async function presenceCounts() {
  return cached('presence', 5_000, async () => {
    const win = ONLINE_WINDOW_MS / 1000;
    const r = (await one(`SELECT
        (SELECT count(*)::int FROM users WHERE last_seen_at > now() - make_interval(secs => $1)) AS online,
        (SELECT count(*)::int FROM users WHERE last_seen_at > now() - make_interval(secs => $1) AND role <> 'customer') AS staff_online,
        (SELECT count(*)::int FROM site_visitors WHERE last_seen > now() - make_interval(secs => $1)) AS visitors_now,
        (SELECT count(*)::int FROM site_visitors WHERE last_seen >= date_trunc('day', now())) AS visitors_today,
        (SELECT count(*)::int FROM users WHERE last_seen_at >= date_trunc('day', now())) AS users_today`, [win]))!;
    const byKind = await q(`SELECT CASE WHEN u.role <> 'customer' THEN 'staff' WHEN a.parent_agent_id IS NOT NULL THEN 'subagent' WHEN a.id IS NOT NULL THEN 'agent' ELSE 'customer' END AS kind, count(*)::int AS n
      FROM users u LEFT JOIN LATERAL (SELECT id, parent_agent_id FROM agents WHERE user_id = u.id AND status NOT IN ('rejected') ORDER BY id LIMIT 1) a ON true
      WHERE u.last_seen_at > now() - make_interval(secs => $1) GROUP BY 1`, [win]);
    return { onlineNow: r.online, staffOnline: r.staff_online, visitorsNow: r.visitors_now, visitorsToday: r.visitors_today, signedInToday: r.users_today, onlineByKind: Object.fromEntries(byKind.map((x) => [x.kind, x.n])) };
  });
}

/** An anonymous browser says it is here. Only a hash of its random id is kept; old rows are pruned now and then. */
export async function visitorPing(vidHash: string, signedIn: boolean) {
  await q(`INSERT INTO site_visitors (vid_hash, signed_in) VALUES ($1, $2)
    ON CONFLICT (vid_hash) DO UPDATE SET last_seen = now(), signed_in = site_visitors.signed_in OR EXCLUDED.signed_in`, [vidHash, signedIn]);
  if (Math.random() < 0.01) await q(`DELETE FROM site_visitors WHERE last_seen < now() - interval '3 days'`);
}

// ---------- Export ----------
export async function exportRows(from: Date, to: Date, reveal: boolean) {
  const t = includeTest();
  const rows = await q(`SELECT * FROM (
      SELECT o.paid_at AS at, 'Order' AS type, o.reference, COALESCE(o.product_snapshot->>'name', o.kind) AS description, o.network_code AS network,
        CASE WHEN o.via_store THEN a.store_name ELSE 'Main site' END AS store, o.recipient_phone AS phone, o.status, o.total_minor AS amount,
        COALESCE(o.actual_cost_minor, o.expected_cost_minor) AS cost, CASE WHEN o.via_store THEN COALESCE(o.agent_profit_minor, 0) + COALESCE(o.parent_profit_minor, 0) END AS agent_share
      FROM orders o LEFT JOIN agents a ON a.id = o.agent_id AND o.via_store WHERE o.paid_at >= $1 AND o.paid_at < $2 AND ($3 OR NOT o.is_test)
      UNION ALL SELECT d.paid_at, 'Wallet top-up', d.reference, d.channel, NULL, NULL, u.phone, d.status, d.amount_minor, NULL, NULL
      FROM wallet_deposits d JOIN users u ON u.id = d.user_id WHERE d.status = 'success' AND d.paid_at >= $1 AND d.paid_at < $2 AND ($3 OR NOT d.is_test)
      UNION ALL SELECT r.created_at, 'Refund', o.reference, r.reason, o.network_code, NULL, o.recipient_phone, r.status, -r.amount_minor, NULL, NULL
      FROM refunds r JOIN orders o ON o.id = r.order_id WHERE r.created_at >= $1 AND r.created_at < $2 AND ($3 OR NOT o.is_test)
      UNION ALL SELECT f.paid_at, CASE WHEN f.kind LIKE 'sub_%' THEN 'Sub agent fee' ELSE 'Agent fee' END, f.reference, f.kind, NULL, a.store_name, NULL, f.status, f.amount_minor, NULL, f.agent_share_minor
      FROM agent_fee_payments f JOIN agents a ON a.id = f.agent_id WHERE f.status = 'success' AND f.paid_at >= $1 AND f.paid_at < $2 AND ($3 OR NOT f.is_test)
      UNION ALL SELECT w.created_at, 'Withdrawal', 'W' || w.id, w.momo_network, NULL, a.store_name, w.momo_number, w.status, -w.amount_minor, NULL, NULL
      FROM agent_withdrawals w JOIN agents a ON a.id = w.agent_id WHERE w.created_at >= $1 AND w.created_at < $2
    ) x ORDER BY at LIMIT 50000`, [from, to, t]);
  const m = (v: unknown) => (v === null || v === undefined ? '' : (Number(v) / 100).toFixed(2));
  return {
    header: ['Time (GMT)', 'Type', 'Reference', 'Description', 'Network', 'Store', 'Phone', 'Status', 'Amount (GHS)', 'Supplier cost (GHS)', 'Agent share (GHS)'],
    rows: rows.map((r) => [r.at, r.type, r.reference, r.description, r.network, r.store, r.phone ? (reveal ? r.phone : maskPhone(r.phone)) : '', r.status, m(r.amount), m(r.cost), m(r.agent_share)]),
  };
}
