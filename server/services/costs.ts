import { q } from '../db/pool.js';
import { adapterFor, type SupplierPrice } from '../suppliers/adapters.js';
import { log } from '../lib/log.js';

/** Express and Instant cost more than the normal bundle of the same size, so one is never used to guess the other. */
const LINE = (t: string) => `COALESCE((SELECT 'x' || COALESCE(p.supplier_product_code, '') FROM products p WHERE p.id = ${t}.product_id AND p.category = 'express'), '')`;
/**
 * A delivered order must always carry what the supplier took for it, or the profit looks too high. Orders the admin marks
 * delivered by hand arrive without it. This fills the gap in expected_cost_minor (never the supplier's own figure), from the
 * best source there is: what the same supplier charged for the same bundle, then its price list, then what other suppliers charge.
 */
export async function fillMissingCosts(limit = 300): Promise<number> {
  const rows = await q(`SELECT o.id, o.supplier_id, o.network_code, (o.product_snapshot->>'data_mb')::int AS mb, s.adapter,
      (SELECT x.actual_cost_minor FROM orders x WHERE x.supplier_id = o.supplier_id AND x.network_code = o.network_code AND x.kind = 'data' AND x.product_snapshot->>'data_mb' = o.product_snapshot->>'data_mb' AND ${LINE('x')} = ${LINE('o')}
         AND x.actual_cost_minor > 0 ORDER BY abs(extract(epoch FROM x.created_at - o.created_at)) LIMIT 1) AS same_supplier,
      (SELECT max(x.actual_cost_minor) FROM orders x WHERE x.network_code = o.network_code AND x.kind = 'data' AND x.product_snapshot->>'data_mb' = o.product_snapshot->>'data_mb' AND ${LINE('x')} = ${LINE('o')}
         AND x.actual_cost_minor > 0 AND x.created_at > now() - interval '60 days') AS any_supplier
    FROM orders o LEFT JOIN suppliers s ON s.id = o.supplier_id
    WHERE o.status = 'successful' AND o.kind = 'data' AND o.actual_cost_minor IS NULL AND o.expected_cost_minor IS NULL AND o.delivered_at > now() - interval '60 days'
    ORDER BY o.id DESC LIMIT $1`, [limit]);
  const lists = new Map<string, SupplierPrice[]>();
  let done = 0;
  for (const r of rows) {
    let cost = Number(r.same_supplier ?? 0);
    if (!cost && r.adapter && r.mb) {
      if (!lists.has(r.adapter)) {
        const a = adapterFor(r.adapter);
        lists.set(r.adapter, a?.priceList ? (await a.priceList().catch(() => null))?.items ?? [] : []);
      }
      cost = Number(lists.get(r.adapter)!.find((p) => p.network === r.network_code && p.gb !== null && Math.abs(Number(p.gb) * 1024 - r.mb) < 1 && p.priceMinor > 0)?.priceMinor ?? 0);
    }
    if (!cost) cost = Number(r.any_supplier ?? 0);
    if (!cost) continue;
    await q('UPDATE orders SET expected_cost_minor = $2 WHERE id = $1 AND actual_cost_minor IS NULL AND expected_cost_minor IS NULL', [r.id, cost]);
    done++;
  }
  if (done) log.info('supplier cost filled in', { orders: done, still: rows.length - done });
  return done;
}
