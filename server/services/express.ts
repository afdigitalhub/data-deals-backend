// MTN Express (DataBossHub) and MTN Instant (Datahub): two separate packages with their own prices, each sent through its own supplier line only.
// A bundle on sale here has status 'express' (never 'live'), so nothing else on the site can pick it by mistake.
import type { Ctx } from '../http/core.js';
import { HttpError, conflict } from '../http/core.js';
import { one, q, tx, type Queryable } from '../db/pool.js';
import { DH_INSTANT, adapterFor, databosshubExpress, isAdapterReady, type DeliveryRequest } from '../suppliers/adapters.js';
import { config } from '../config.js';
import { memo } from '../lib/memo.js';
import { formatGhs } from '../lib/util.js';
import { audit } from './audit.js';

/** What Paystack keeps from a payment (1.95%), rounded up. */
export const paystackFee = (minor: number) => Math.ceil((minor * 195) / 10_000);
export type Line = 'express' | 'instant';
export const LINE_NAME: Record<Line, string> = { express: 'MTN Express', instant: 'MTN Instant' };
export const lineOf = (p: any): Line | null => (p?.category !== 'express' ? null : p.supplier_product_code === DH_INSTANT ? 'instant' : 'express');
/** Keeps one package's rows apart from the other's. Only these two fixed texts are ever put in a query. */
const IS: Record<Line, string> = { express: `COALESCE(supplier_product_code, '') <> 'INSTANT'`, instant: `supplier_product_code = 'INSTANT'` };
const profitOf = (price: number, cost: number | null) => (cost === null ? null : price - paystackFee(price) - cost);

/** What is on sale now: only while its supplier is on and connected. Without a line, both packages. */
export async function expressProducts(db?: Queryable, line?: Line) {
  const rows = await q<any>(`SELECT p.*, s.adapter FROM products p JOIN suppliers s ON s.id = p.supplier_id AND s.is_enabled JOIN networks n ON n.code = p.network_code AND n.is_active
    WHERE p.status = 'express' ORDER BY p.data_mb, p.id`, [], db);
  return rows.filter((r) => isAdapterReady(r.adapter) && (!line || lineOf(r) === line));
}
export const expressOn = async (line: Line = 'express') => (await expressProducts(undefined, line)).length > 0;

async function theSupplier(line: Line) {
  return one<any>(`SELECT s.id, s.name, s.adapter, s.is_enabled, s.balance_minor FROM suppliers s WHERE s.id = (SELECT supplier_id FROM products WHERE category = 'express' AND ${IS[line]} AND supplier_id IS NOT NULL ORDER BY id LIMIT 1)`);
}

/** True when the supplier's number check answers for a number that received MTN Instant before. Null when there is no such number yet. */
async function numberCheckWorks(adapter: string): Promise<boolean | null> {
  const r = await one<any>(`SELECT o.recipient_phone AS phone FROM delivery_attempts t JOIN orders o ON o.id = t.order_id JOIN products p ON p.id = o.product_id WHERE p.supplier_product_code = 'INSTANT' AND t.status = 'success' ORDER BY t.started_at DESC LIMIT 1`);
  const a = adapterFor(adapter); if (!r || !a?.canReceive) return null; return (await a.canReceive({ requestId: 'check', kind: 'data', network: 'MTN', recipient: r.phone, productCode: DH_INSTANT, dataMb: 1024 } as DeliveryRequest)) !== null;
}

export async function expressAdmin(line: Line = 'express') {
  const s = await theSupplier(line); const check = line === 'instant' && s && isAdapterReady(s.adapter) ? await memo('instant-check', config.isTest ? 0 : 60_000, () => Promise.race([numberCheckWorks(s.adapter).catch(() => null), new Promise<null>((ok) => setTimeout(() => ok(null), 4000).unref())])) : null;
  const rows = await q<any>(`SELECT p.id, p.name, p.data_mb, p.price_minor, p.cost_minor, p.sold_out, p.status,
      (SELECT min(o.price_minor + o.fee_minor) FROM products o WHERE o.status = 'live' AND o.kind = 'data' AND o.network_code = p.network_code AND o.data_mb = p.data_mb) AS normal
    FROM products p WHERE p.category = 'express' AND ${IS[line].replace('supplier_product_code', 'p.supplier_product_code')} AND p.status <> 'draft' ORDER BY p.data_mb, p.id`);
  return {
    supplier: s ? { id: Number(s.id), name: s.name as string, isOn: !!s.is_enabled, ready: isAdapterReady(s.adapter), balanceMinor: s.balance_minor === null ? null : Number(s.balance_minor) } : null,
    on: rows.some((r) => r.status === 'express'), numberCheck: check,
    products: rows.map((r) => ({ id: Number(r.id), name: r.name as string, gb: Number(r.data_mb) / 1024, priceMinor: Number(r.price_minor), costMinor: r.cost_minor === null ? null : Number(r.cost_minor),
      profitMinor: profitOf(Number(r.price_minor), r.cost_minor === null ? null : Number(r.cost_minor)), normalMinor: r.normal === null ? null : Number(r.normal), soldOut: !!r.sold_out })),
  };
}

export async function setExpressPrices(ctx: Ctx, items: { id: number; price_minor: number; cost_minor?: number }[], line: Line = 'express') {
  await tx(async (db) => {
    for (const it of items) {
      const before = await one<any>(`SELECT * FROM products WHERE id = $1 AND category = 'express' AND ${IS[line]} FOR UPDATE`, [it.id], db);
      if (!before) throw new HttpError(404, `That ${LINE_NAME[line]} bundle was not found`, 'not_found');
      // Datahub gives no price list to read, so the owner types the cost of MTN Instant himself. MTN Express costs are read from the supplier.
      const was = before.cost_minor === null ? null : Number(before.cost_minor); const cost = line === 'instant' && it.cost_minor !== undefined ? it.cost_minor : was;
      if ((profitOf(it.price_minor, cost) ?? 1) <= 0) throw new HttpError(400, `${before.name} at ${formatGhs(it.price_minor)} would make a loss. It costs you ${formatGhs(cost!)} and Paystack takes ${formatGhs(paystackFee(it.price_minor))}.`, 'below_cost');
      if (Number(before.price_minor) === it.price_minor && cost === was) continue;
      const after = await one<any>('UPDATE products SET price_minor = $2, updated_by = $3, cost_minor = $4, updated_at = now() WHERE id = $1 RETURNING *', [it.id, it.price_minor, ctx.user!.id, cost], db);
      await audit(ctx, 'product.update', 'product', it.id, before, after, db);
    }
  });
  return expressAdmin(line);
}

/** Shows or hides the package for customers. It can only be shown while the supplier is on and no price makes a loss. */
export async function switchExpress(ctx: Ctx, on: boolean, line: Line = 'express') {
  const now = await expressAdmin(line);
  if (!now.products.length) throw conflict(`There are no ${LINE_NAME[line]} bundles yet`);
  if (on) {
    if (!now.supplier?.ready) throw conflict(`${now.supplier?.name ?? 'The supplier'} is not connected yet`);
    if (!now.supplier.isOn) throw conflict(`Switch on ${now.supplier.name} in Suppliers first. Until then, ${LINE_NAME[line]} orders could not be sent.`, 'supplier_off');
    const loss = now.products.find((p) => p.profitMinor !== null && p.profitMinor <= 0);
    if (loss) throw conflict(`${loss.name} would make a loss at this price. Change its price first.`, 'below_cost');
  }
  await tx(async (db) => {
    await db.query(`UPDATE products SET status = $1, updated_by = $2, updated_at = now() WHERE category = 'express' AND ${IS[line]} AND status = $3`, [on ? 'express' : 'paused', ctx.user!.id, on ? 'paused' : 'express']);
    await audit(ctx, on ? `${line}.show` : `${line}.hide`, 'product', line, { on: now.on }, { on }, db);
  });
  return expressAdmin(line);
}

/** Reads the supplier's Express prices again (read only, nothing is bought) and saves them as our cost. Selling prices are not touched. */
export async function refreshExpressCosts(ctx: Ctx) {
  const s = await theSupplier('express');
  if (!s || !isAdapterReady(s.adapter)) throw conflict('The supplier is not connected yet');
  const list = await databosshubExpress(s.adapter).catch(() => []);
  if (!list.length) throw new HttpError(502, `${s.name} did not give its price list. Try again in a few minutes.`, 'supplier_no_list');
  let changed = 0;
  await tx(async (db) => {
    for (const x of list) {
      const p = await one<any>(`SELECT * FROM products WHERE category = 'express' AND ${IS.express} AND data_mb = $1 FOR UPDATE`, [Math.round(x.gb * 1024)], db);
      if (!p || Number(p.cost_minor) === x.priceMinor) continue;
      const after = await one<any>('UPDATE products SET cost_minor = $2, updated_by = $3, updated_at = now() WHERE id = $1 RETURNING *', [p.id, x.priceMinor, ctx.user!.id], db);
      await audit(ctx, 'product.update', 'product', p.id, p, after, db); changed++;
    }
  });
  return { ...(await expressAdmin()), changed };
}
