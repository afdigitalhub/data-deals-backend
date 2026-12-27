// MTN Express: a separate package with its own prices, sent through DataBossHub's Express line only.
// A bundle on sale here has status 'express' (never 'live'), so nothing else on the site can pick it by mistake.
import type { Ctx } from '../http/core.js';
import { HttpError, conflict } from '../http/core.js';
import { one, q, tx, type Queryable } from '../db/pool.js';
import { databosshubExpress, isAdapterReady } from '../suppliers/adapters.js';
import { formatGhs } from '../lib/util.js';
import { audit } from './audit.js';

/** What Paystack keeps from a payment (1.95%), rounded up. */
export const paystackFee = (minor: number) => Math.ceil((minor * 195) / 10_000);
const profitOf = (price: number, cost: number | null) => (cost === null ? null : price - paystackFee(price) - cost);

/** True only while the supplier is on, connected, and at least one Express bundle is on sale. */
export async function expressProducts(db?: Queryable) {
  const rows = await q<any>(`SELECT p.*, s.adapter FROM products p JOIN suppliers s ON s.id = p.supplier_id AND s.is_enabled JOIN networks n ON n.code = p.network_code AND n.is_active
    WHERE p.status = 'express' ORDER BY p.data_mb, p.id`, [], db);
  return rows.filter((r) => isAdapterReady(r.adapter));
}
export const expressOn = async () => (await expressProducts()).length > 0;

async function theSupplier() {
  return one<any>(`SELECT s.id, s.name, s.adapter, s.is_enabled, s.balance_minor FROM suppliers s WHERE s.id = (SELECT supplier_id FROM products WHERE category = 'express' AND supplier_id IS NOT NULL ORDER BY id LIMIT 1)`);
}

export async function expressAdmin() {
  const s = await theSupplier();
  const rows = await q<any>(`SELECT p.id, p.name, p.data_mb, p.price_minor, p.cost_minor, p.sold_out, p.status,
      (SELECT min(o.price_minor + o.fee_minor) FROM products o WHERE o.status = 'live' AND o.kind = 'data' AND o.network_code = p.network_code AND o.data_mb = p.data_mb) AS normal
    FROM products p WHERE p.category = 'express' AND p.status <> 'draft' ORDER BY p.data_mb, p.id`);
  return {
    supplier: s ? { id: Number(s.id), name: s.name as string, isOn: !!s.is_enabled, ready: isAdapterReady(s.adapter), balanceMinor: s.balance_minor === null ? null : Number(s.balance_minor) } : null,
    on: rows.some((r) => r.status === 'express'),
    products: rows.map((r) => ({ id: Number(r.id), name: r.name as string, gb: Number(r.data_mb) / 1024, priceMinor: Number(r.price_minor), costMinor: r.cost_minor === null ? null : Number(r.cost_minor),
      profitMinor: profitOf(Number(r.price_minor), r.cost_minor === null ? null : Number(r.cost_minor)), normalMinor: r.normal === null ? null : Number(r.normal), soldOut: !!r.sold_out })),
  };
}

export async function setExpressPrices(ctx: Ctx, items: { id: number; price_minor: number }[]) {
  await tx(async (db) => {
    for (const it of items) {
      const before = await one<any>(`SELECT * FROM products WHERE id = $1 AND category = 'express' FOR UPDATE`, [it.id], db);
      if (!before) throw new HttpError(404, 'That MTN Express bundle was not found', 'not_found');
      const cost = before.cost_minor === null ? null : Number(before.cost_minor);
      if ((profitOf(it.price_minor, cost) ?? 1) <= 0) throw new HttpError(400, `${before.name} at ${formatGhs(it.price_minor)} would make a loss. It costs you ${formatGhs(cost!)} and Paystack takes ${formatGhs(paystackFee(it.price_minor))}.`, 'below_cost');
      if (Number(before.price_minor) === it.price_minor) continue;
      const after = await one<any>('UPDATE products SET price_minor = $2, updated_by = $3, updated_at = now() WHERE id = $1 RETURNING *', [it.id, it.price_minor, ctx.user!.id], db);
      await audit(ctx, 'product.update', 'product', it.id, before, after, db);
    }
  });
  return expressAdmin();
}

/** Shows or hides MTN Express for customers. It can only be shown while the supplier is on and no price makes a loss. */
export async function switchExpress(ctx: Ctx, on: boolean) {
  const now = await expressAdmin();
  if (!now.products.length) throw conflict('There are no MTN Express bundles yet');
  if (on) {
    if (!now.supplier?.ready) throw conflict(`${now.supplier?.name ?? 'The supplier'} is not connected yet`);
    if (!now.supplier.isOn) throw conflict(`Switch on ${now.supplier.name} in Suppliers first. Until then, Express orders could not be sent.`, 'supplier_off');
    const loss = now.products.find((p) => p.profitMinor !== null && p.profitMinor <= 0);
    if (loss) throw conflict(`${loss.name} would make a loss at this price. Change its price first.`, 'below_cost');
  }
  await tx(async (db) => {
    await db.query(`UPDATE products SET status = $1, updated_by = $2, updated_at = now() WHERE category = 'express' AND status = $3`, [on ? 'express' : 'paused', ctx.user!.id, on ? 'paused' : 'express']);
    await audit(ctx, on ? 'express.show' : 'express.hide', 'product', 'express', { on: now.on }, { on }, db);
  });
  return expressAdmin();
}

/** Reads the supplier's Express prices again (read only, nothing is bought) and saves them as our cost. Selling prices are not touched. */
export async function refreshExpressCosts(ctx: Ctx) {
  const s = await theSupplier();
  if (!s || !isAdapterReady(s.adapter)) throw conflict('The supplier is not connected yet');
  const list = await databosshubExpress(s.adapter).catch(() => []);
  if (!list.length) throw new HttpError(502, `${s.name} did not give its price list. Try again in a few minutes.`, 'supplier_no_list');
  let changed = 0;
  await tx(async (db) => {
    for (const x of list) {
      const p = await one<any>(`SELECT * FROM products WHERE category = 'express' AND data_mb = $1 FOR UPDATE`, [Math.round(x.gb * 1024)], db);
      if (!p || Number(p.cost_minor) === x.priceMinor) continue;
      const after = await one<any>('UPDATE products SET cost_minor = $2, updated_by = $3, updated_at = now() WHERE id = $1 RETURNING *', [p.id, x.priceMinor, ctx.user!.id], db);
      await audit(ctx, 'product.update', 'product', p.id, p, after, db); changed++;
    }
  });
  return { ...(await expressAdmin()), changed };
}
