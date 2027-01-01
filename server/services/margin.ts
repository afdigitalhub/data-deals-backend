// Minimum profit protection. The current supplier price and the Paystack charge are taken off the selling price; what is left must
// reach the owner's minimum. Below it the owner is told and, if he wants, the bundle stops selling until he decides.
// Prices change only inside a rule the owner switched on himself.
import { one, q, tx } from '../db/pool.js';
import { clearMemo } from '../lib/memo.js';
import { formatGhs } from '../lib/util.js';
import { HttpError, conflict, notFound, type Ctx } from '../http/core.js';
import { audit } from './audit.js';
import { alertAdmins } from './notify.js';
import { pickSupplierId } from './orders.js';
import { standIn } from './eta.js';
import { getSetting } from './settings.js';

const SYSTEM = { user: null, ip: null } as unknown as Ctx;
export interface MarginRule { enabled: boolean; min_minor: number; min_bps: number; fee_bps: number; stop_sales: boolean; auto_raise: boolean; auto_max_minor: number }
export const feeOn = (price: number, feeBps: number) => Math.ceil((price * feeBps) / 10_000);
/** The least profit wanted at this price: the bundle's own minimum when it has one, else the larger of the general amount and percent. */
export const wanted = (price: number, r: Pick<MarginRule, 'min_minor' | 'min_bps'>, own: number | null) => own ?? Math.max(r.min_minor, Math.ceil((price * r.min_bps) / 10_000));
/** The lowest price, in steps of 10 pesewas, that covers the supplier, the Paystack charge and the minimum profit. */
export function lowestPrice(cost: number, r: Pick<MarginRule, 'min_minor' | 'min_bps' | 'fee_bps'>, own: number | null): number {
  let p = Math.max(10, Math.ceil(cost / 10) * 10);
  while (p - cost - feeOn(p, r.fee_bps) < wanted(p, r, own)) p += 10;
  return p;
}

export async function marginRows() {
  const r = (await getSetting('margin')) as MarginRule; const routing = await getSetting('routing') as any; const discount = Number((await getSetting('agents'))?.default_discount_bps ?? 0);
  const rows = await q<any>(`SELECT p.*, ac.price_minor AS agent_price FROM products p LEFT JOIN agent_cost_prices ac ON ac.product_id = p.id WHERE p.kind = 'data' AND p.status = 'live' ORDER BY p.network_code, p.data_mb, p.id`);
  const costs = await q<any>(`SELECT sp.supplier_id, sp.network_code, sp.gb::float AS gb, sp.price_minor, s.name FROM supplier_prices sp JOIN suppliers s ON s.id = sp.supplier_id AND s.is_enabled WHERE sp.seen_at > now() - interval '3 days'`);
  // While the first supplier is switched off, the second one delivers, so its price is the real cost.
  const second: Record<string, number | null> = {};
  const main = (p: any) => pickSupplierId({ routeSupplierId: null, productSupplierId: p.supplier_id ? Number(p.supplier_id) : null, network: p.network_code }, routing).supplierId;
  for (const p of rows) { const id = main(p); if (id && second[`${id}:${p.network_code}`] === undefined) second[`${id}:${p.network_code}`] = await standIn(Number(id), p.network_code, routing); }
  return rows.map((p) => {
    const first0 = main(p);
    const first = first0 ? second[`${first0}:${p.network_code}`] ?? first0 : first0;
    const live = first && p.data_mb ? costs.find((c) => Number(c.supplier_id) === Number(first) && c.network_code === p.network_code && Math.abs(c.gb * 1024 - Number(p.data_mb)) < 1) : null;
    const cost = live ? Number(live.price_minor) : p.cost_minor === null ? null : Number(p.cost_minor);
    const price = Number(p.price_minor) + Number(p.fee_minor); const own = p.min_profit_minor === null ? null : Number(p.min_profit_minor);
    const agentPrice = p.agent_price !== null && p.agent_price !== undefined ? Number(p.agent_price) : price - Math.round((price * discount) / 10_000);
    const fee = feeOn(price, r.fee_bps); const profit = cost === null ? null : price - cost - fee; const min = wanted(price, r, own);
    const agentProfit = cost === null ? null : agentPrice - cost - feeOn(agentPrice, r.fee_bps);
    const low = profit !== null && profit < min; const agentLoss = agentProfit !== null && agentProfit < 0;
    return { id: Number(p.id), network: p.network_code as string, name: p.name as string, dataMb: p.data_mb === null ? null : Number(p.data_mb), priceMinor: price, extraFeeMinor: Number(p.fee_minor), costMinor: cost, costFrom: live ? (live.name as string) : cost === null ? null : 'Your typed cost',
      feeMinor: fee, profitMinor: profit, minMinor: min, ownMinMinor: own, agentPriceMinor: agentPrice, agentProfitMinor: agentProfit, low, agentLoss, held: !!p.margin_hold, soldOut: !!p.sold_out,
      allowed: cost !== null && p.margin_ok_cost !== null && cost <= Number(p.margin_ok_cost) && price >= Number(p.margin_ok_price), told: p.margin_told_cost === null ? null : Number(p.margin_told_cost), needMinor: cost === null ? null : lowestPrice(cost, r, own) };
  });
}
export type MarginRow = Awaited<ReturnType<typeof marginRows>>[number];
const label = (m: MarginRow) => `${m.network} ${m.name}`;

/** Looks at every bundle on sale. Told once per supplier cost, so the same problem is not repeated every five minutes. */
export async function checkMargins() {
  const r = (await getSetting('margin')) as MarginRule | null; const lines: string[] = []; let changed = false;
  if (!r) return { low: 0, held: 0 };
  let rows = await marginRows();
  for (const m of rows) {
    const bad = r.enabled && (m.low || m.agentLoss) && !m.allowed;
    if (bad && m.low && r.auto_raise && m.needMinor !== null && m.needMinor > m.priceMinor && m.needMinor - m.priceMinor <= r.auto_max_minor) {
      const to = m.needMinor - m.extraFeeMinor;
      const [ok] = await q(`UPDATE products SET price_minor = $2, updated_at = now() WHERE id = $1 AND price_minor + fee_minor = $3 RETURNING id`, [m.id, to, m.priceMinor]);
      if (ok) { await audit(SYSTEM, 'product.price_rule', 'product', m.id, { price_minor: m.priceMinor - m.extraFeeMinor }, { price_minor: to, supplier_cost: m.costMinor }); lines.push(`${label(m)}: your price rule moved it from ${formatGhs(m.priceMinor)} to ${formatGhs(m.needMinor)}.`); changed = true; }
    }
  }
  if (changed) rows = await marginRows();
  let low = 0; let held = 0;
  for (const m of rows) {
    const bad = r.enabled && (m.low || m.agentLoss) && !m.allowed;
    if (!bad) {
      if (m.held) { await q('UPDATE products SET margin_hold = false, sold_out = false, updated_at = now() WHERE id = $1 AND margin_hold', [m.id]); await audit(SYSTEM, 'product.margin_back', 'product', m.id, { on_sale: false }, { on_sale: true }); changed = true; }
      if (m.told !== null) await q('UPDATE products SET margin_told_cost = NULL WHERE id = $1', [m.id]);
      continue;
    }
    low++;
    // A low agent price is told, but customers can still buy: their own price is fine.
    const stop = r.stop_sales && m.low;
    if (stop && !m.soldOut) { await q('UPDATE products SET margin_hold = true, sold_out = true, updated_at = now() WHERE id = $1 AND NOT sold_out', [m.id]); await audit(SYSTEM, 'product.margin_stop', 'product', m.id, { on_sale: true }, { on_sale: false, supplier_cost: m.costMinor, price: m.priceMinor }); changed = true; }
    if (!stop && m.held) { await q('UPDATE products SET margin_hold = false, sold_out = false, updated_at = now() WHERE id = $1 AND margin_hold', [m.id]); changed = true; }
    if (stop && (m.held || !m.soldOut)) held++;
    if (m.told !== m.costMinor) {
      await q('UPDATE products SET margin_told_cost = $2 WHERE id = $1', [m.id, m.costMinor]);
      lines.push(m.low ? `${label(m)}: cost ${formatGhs(m.costMinor!)}, you sell at ${formatGhs(m.priceMinor)}, ${m.profitMinor! < 0 ? `you LOSE ${formatGhs(-m.profitMinor!)}` : `profit ${formatGhs(m.profitMinor!)}`} (your minimum is ${formatGhs(m.minMinor)}). Lowest good price: ${formatGhs(m.needMinor!)}.`
        : `${label(m)}: the agent price ${formatGhs(m.agentPriceMinor)} is below what it costs you with the Paystack charge. Customers can still buy it. Change the agent price in the price list.`);
    }
  }
  if (changed) { clearMemo('products'); clearMemo('config'); }
  if (lines.length) await alertAdmins(r.stop_sales ? 'Minimum profit: some bundles were stopped or changed' : 'Minimum profit: some prices are too low', `${lines.slice(0, 25).join('\n')}${lines.length > 25 ? `\nand ${lines.length - 25} more.` : ''}\n\nOpen Minimum profit in your office to set a new price.`);
  return { low, held };
}

/** The owner approves a new customer price. */
export async function approvePrice(ctx: Ctx, id: number, priceMinor: number) {
  await tx(async (db) => {
    const b = await one<any>(`SELECT * FROM products WHERE id = $1 AND kind = 'data' FOR UPDATE`, [id], db); if (!b) throw notFound('Bundle not found');
    if (priceMinor <= Number(b.fee_minor)) throw new HttpError(400, 'Enter a higher price', 'bad_price');
    const a = await one<any>('UPDATE products SET price_minor = $2, margin_ok_cost = NULL, margin_ok_price = NULL, updated_by = $3, updated_at = now() WHERE id = $1 RETURNING *', [id, priceMinor - Number(b.fee_minor), ctx.user!.id], db);
    await audit(ctx, 'product.update', 'product', id, b, a, db);
  });
  clearMemo('products'); await checkMargins();
}
/** The owner knows, and wants to sell it at this price anyway. It holds until the supplier's cost goes up again or the price goes down. */
export async function sellAnyway(ctx: Ctx, id: number) {
  const m = (await marginRows()).find((x) => x.id === id); if (!m) throw notFound('Bundle not found');
  if (m.costMinor === null || !(m.low || m.agentLoss)) throw conflict('This bundle is not below your minimum.');
  await q('UPDATE products SET margin_ok_cost = $2, margin_ok_price = $3 WHERE id = $1', [id, m.costMinor, m.priceMinor]);
  await audit(ctx, 'product.margin_allow', 'product', id, null, { supplier_cost: m.costMinor, price: m.priceMinor, profit: m.profitMinor });
  clearMemo('products'); await checkMargins();
}
