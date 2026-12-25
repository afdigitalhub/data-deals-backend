import { one } from '../db/pool.js';
import { paymentsMode } from '../config.js';

/**
 * The four plain figures at the top of every dashboard. They all describe the same orders: paid today (Ghana time) and
 * not refunded. So orders = delivered + on the way + failed, and the GB and the money belong to exactly those orders.
 */
const COUNTED = `('paid','queued','processing','needs_review','successful','failed')`;
const TODAY = `date_trunc('day', now() AT TIME ZONE 'Africa/Accra') AT TIME ZONE 'Africa/Accra'`;

export interface TodayTotals { orders: number; dataMb: number; revenueMinor: number; delivered: number; onTheWay: number }

export async function todayTotals(who: { userId?: number; agentId?: number }): Promise<TodayTotals> {
  // An agent's day is what they bought themselves plus what customers bought in their store, each order counted once.
  const r = (await one(`SELECT count(*)::int AS orders,
      COALESCE(sum((product_snapshot->>'data_mb')::bigint) FILTER (WHERE kind = 'data'), 0)::bigint AS mb,
      COALESCE(sum(total_minor), 0)::bigint AS revenue,
      count(*) FILTER (WHERE status = 'successful')::int AS delivered
    FROM orders WHERE paid_at >= ${TODAY} AND status IN ${COUNTED} AND ($3 OR NOT is_test)
      AND (($1::bigint IS NULL AND $2::bigint IS NULL) OR user_id = $1 OR (agent_id = $2 AND via_store))`,
  [who.userId ?? null, who.agentId ?? null, paymentsMode() !== 'live']))!;
  return { orders: r.orders, dataMb: Number(r.mb), revenueMinor: Number(r.revenue), delivered: r.delivered, onTheWay: r.orders - r.delivered };
}

/** Orders that wait for the admin right now, whatever day they were placed. */
export async function adminOpenOrders() {
  const r = (await one(`SELECT count(*) FILTER (WHERE status = 'needs_review')::int AS review, count(*) FILTER (WHERE status = 'failed')::int AS failed,
      count(*) FILTER (WHERE status = 'failed' AND paid_at >= ${TODAY})::int AS failed_today
    FROM orders WHERE status IN ('needs_review','failed') AND ($1 OR NOT is_test)`, [paymentsMode() !== 'live']))!;
  return { review: r.review as number, failed: r.failed as number, failedToday: r.failed_today as number };
}
