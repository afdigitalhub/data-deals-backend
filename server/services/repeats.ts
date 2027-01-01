// Nobody gets the same order delivered or refunded twice: an order that is still open is marked when the same number already got, or
// was refunded, the same bundle around that time. Read only. It warns; the admin decides, because one person can really buy twice.
import { q, type Queryable } from '../db/pool.js';

/** For orders o: the other order that matters most, or null. First the one the owner sent by hand after this order was paid. */
export const REPEAT = `(SELECT json_build_object('reference', x.reference, 'status', x.status, 'at', COALESCE(x.delivered_at, x.paid_at), 'product', x.product_snapshot->>'name', 'hand', x.product_snapshot ? 'admin_placed')
  FROM orders x WHERE o.kind = 'data' AND o.paid_at IS NOT NULL AND o.free_code_id IS NULL AND NOT (o.product_snapshot ? 'admin_placed') AND o.status IN ('paid','queued','processing','needs_review','failed')
    AND x.recipient_phone = o.recipient_phone AND x.id <> o.id AND x.kind = 'data' AND x.free_code_id IS NULL AND x.network_code = o.network_code AND x.product_snapshot->>'data_mb' = o.product_snapshot->>'data_mb'
    AND x.is_test = (CASE WHEN x.product_snapshot ? 'admin_placed' THEN x.is_test ELSE o.is_test END)
    AND ((x.product_snapshot ? 'admin_placed' AND x.status IN ('successful','processing') AND x.paid_at > o.paid_at) OR (NOT (x.product_snapshot ? 'admin_placed') AND x.status IN ('successful','refunded','refund_pending') AND x.paid_at BETWEEN o.paid_at - interval '2 days' AND o.paid_at + interval '2 days'))
  ORDER BY (x.product_snapshot ? 'admin_placed') DESC, x.id DESC LIMIT 1)`;
export async function repeatsOf(references: string[], db?: Queryable): Promise<Record<string, any>> {
  if (!references.length) return {}; const rows = await q<any>(`SELECT o.reference, ${REPEAT} AS r FROM orders o WHERE o.reference = ANY($1::text[])`, [references], db);
  return Object.fromEntries(rows.filter((x) => x.r).map((x) => [x.reference, x.r]));
}
/** The owner already sent this bundle to this number by hand after the customer paid. */
export const sentByHand = async (reference: string, db?: Queryable) => { const r = (await repeatsOf([reference], db))[reference]; return r?.hand ? r as { reference: string; at: string; product: string } : null; };
