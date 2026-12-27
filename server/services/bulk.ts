// Bulk orders: up to 50 "number, size" lines, checked line by line, paid once.
// Wallet: every order is created and paid in ONE transaction (all or nothing).
// MoMo/card: one wallet top-up for the exact total; when it is confirmed, the batch is placed from the wallet the same way.
import { can } from '../auth/sessions.js';
import { z } from 'zod';
import { config, paymentsMode } from '../config.js';
import { one, q, tx, type Queryable } from '../db/pool.js';
import { accessToken, humanCode, sha256 } from '../lib/crypto.js';
import { formatGhs } from '../lib/util.js';
import { HttpError, conflict, notFound, type Ctx } from '../http/core.js';
import { agentByUser, storeClosedReason, storePrices } from './agents.js';
import { enqueue, registerJob } from './jobs.js';
import { alertAdmins, notify } from './notify.js';
import { checkNumber, numberBlocked, numberState, type NumberState } from './numbers.js';
import { addEvent, openOrderForNumber, quote, transition } from './orders.js';
import { getSetting } from './settings.js';
import { debitForOrder, startDeposit } from './wallet.js';

export const BULK_MAX_LINES = 50;
export const zBulkText = z.string().max(5000);

export interface BulkLine {
  line: number; raw: string; phone: string | null; network: string | null; sizeMb: number | null;
  productId: number | null; productName: string | null; priceMinor: number | null; status: 'ok' | 'error';
  error: string | null; verified: boolean | null; numberState?: NumberState;
}

/** Ghana prefixes by network (from the networks table). */
async function prefixMap(): Promise<Record<string, string>> {
  const rows = await q<{ code: string; prefixes: string[] }>('SELECT code, prefixes FROM networks WHERE is_active');
  const m: Record<string, string> = {};
  for (const r of rows) for (const p of r.prefixes || []) m[p] = r.code;
  return m;
}
export async function detectNetwork(phone: string): Promise<string | null> {
  return (await prefixMap())[phone.slice(0, 3)] ?? null;
}

export const normPhone = (s: string) => {
  const d = s.replace(/[^\d+]/g, '');
  const local = /^\+?233\d{9}$/.test(d) ? '0' + d.replace(/^\+?233/, '') : /^[2-5]\d{8}$/.test(d) ? '0' + d : d;
  return /^0[2-5]\d{8}$/.test(local) ? local : null;
};
/** "2", "2GB", "2 gb", "500MB", "1.5GB" → megabytes */
const parseSize = (s: string): number | null => {
  const m = /^(\d+(?:\.\d+)?)\s*(gb|g|mb|m)?$/i.exec(s.trim());
  if (!m) return null;
  const n = Number(m[1]);
  const mb = /^m/i.test(m[2] || '') ? n : n * 1024;
  return Number.isFinite(mb) && mb > 0 && mb <= 1024 * 1024 ? Math.round(mb) : null;
};

/** Prices a batch for this buyer: an agent with an open store pays their own cost price; everyone else retail. */
async function priceTable(ctx: Ctx, db?: Queryable) {
  const agent = ctx.user ? await agentByUser(ctx.user.id, db) : undefined;
  const useAgent = agent && agent.slug && !storeClosedReason(agent);
  if (useAgent) {
    const prices = await storePrices(agent!, db);
    return { agent: agent!, agentPrices: true, find: (net: string, mb: number) => { const p = prices.find((x) => x.network === net && x.dataMb === mb && !x.soldOut); return p ? { productId: p.productId, name: p.name, priceMinor: p.costMinor, cost: p } : null; } };
  }
  const rows = await q<any>(`SELECT id, network_code, name, data_mb, price_minor, fee_minor FROM products WHERE status = 'live' AND NOT sold_out AND kind = 'data'`, [], db);
  return { agent: null, agentPrices: false, find: (net: string, mb: number) => { const p = rows.find((x) => x.network_code === net && Number(x.data_mb) === mb); return p ? { productId: Number(p.id), name: p.name as string, priceMinor: Number(p.price_minor) + Number(p.fee_minor), cost: null } : null; } };
}

export async function checkBulk(ctx: Ctx, text: string, networkOverride: string | null) {
  const table = await priceTable(ctx);
  return { ...(await checkLines(text, networkOverride, table.find)), agentPrices: table.agentPrices };
}
type Find = (net: string, mb: number) => { productId: number; name: string; priceMinor: number } | null;
/** "0244123456 @ 5GB", "0244123456, 5", "1. 024 412 3456 - 5 GB": the number, then the size, however people write it. */
export function splitLine(raw: string): { phone: string; size: string } | null {
  const parts = raw.replace(/^\s*\d{1,2}[.)]\s+/, '').split(/[\s,;:=@\t]+/).map((p) => p.replace(/^[-–—]+|[-–—]+$/g, '')).filter(Boolean);
  let n = 1; let phone = parts[0] ?? '';
  while (!normPhone(phone) && n < parts.length - 1 && /^\d[\d-]+$/.test(parts[n]) && phone.replace(/\D/g, '').length < 12) phone += parts[n++];
  if (!normPhone(phone)) { phone = parts[0] ?? ''; n = 1; }
  // "0244123456-5GB" written as one word.
  if (parts.length === 1) { const m = /^(\+?\d{9,12})[-–—](\d.*)$/.exec(parts[0]); if (m) return { phone: m[1], size: m[2] }; }
  return parts.length > n ? { phone, size: parts.slice(n).join('') } : null;
}
export async function checkLines(text: string, networkOverride: string | null, find: Find, opts: { onePerNumber?: boolean } = {}) {
  const raw = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (raw.length > BULK_MAX_LINES) throw new HttpError(400, `Up to ${BULK_MAX_LINES} lines at a time`, 'too_many_lines');
  const pm = await prefixMap();
  const seen = new Map<string, number>();
  const lines: BulkLine[] = [];
  for (const [i, r] of raw.entries()) {
    const parts = splitLine(r);
    const l: BulkLine = { line: i + 1, raw: r, phone: null, network: null, sizeMb: null, productId: null, productName: null, priceMinor: null, status: 'error', error: null, verified: null };
    lines.push(l);
    if (!parts) { l.error = 'Write the number, then the size, e.g. 0244123456 @ 5GB'; continue; }
    l.phone = normPhone(parts.phone);
    if (!l.phone) { l.error = 'Not a Ghana number'; continue; }
    l.sizeMb = parseSize(parts.size);
    if (!l.sizeMb) { l.error = 'Size not understood. Use 1, 2, 5 (GB) or 500MB'; continue; }
    const detected = pm[l.phone.slice(0, 3)] ?? null;
    l.network = networkOverride || detected;
    if (!l.network) { l.error = 'Network not recognised. Choose the network above'; continue; }
    const p = find(l.network, l.sizeMb);
    if (!p) { l.error = `No ${l.sizeMb % 1024 === 0 ? `${l.sizeMb / 1024}GB` : `${l.sizeMb}MB`} bundle for ${l.network === 'AT' ? 'AirtelTigo' : l.network === 'TELECEL' ? 'Telecel' : 'MTN'}`; continue; }
    Object.assign(l, { productId: p.productId, productName: p.name, priceMinor: p.priceMinor });
    const key = opts.onePerNumber ? l.phone : `${l.phone}|${l.productId}`;
    if (seen.has(key)) { l.error = opts.onePerNumber ? `This number is already on line ${seen.get(key)}. One bundle for each number at a time` : `Same as line ${seen.get(key)}`; continue; }
    seen.set(key, l.line);
    l.status = 'ok';
  }
  // Live number check for the valid lines (verified = we have delivered to it before).
  await Promise.all(lines.filter((l) => l.status === 'ok').map(async (l) => { const c = await checkNumber(l.phone!, l.network); l.verified = c.status === 'verified'; l.numberState = numberState(c);
    // Same rule as a single order: no payment for a number the network has refused.
    if (await numberBlocked(c)) { l.status = 'error'; l.error = c.pending ? 'Still being checked by the network. Try again in a few minutes' : 'Unverified number. The network does not accept data for it now'; }
  }));
  const ok = lines.filter((l) => l.status === 'ok');
  return { lines, okCount: ok.length, errorCount: lines.length - ok.length, totalMinor: ok.reduce((a, l) => a + l.priceMinor!, 0) };
}

/**
 * Places every valid line of a batch from the wallet in ONE transaction. If anything fails (balance, limits,
 * a price that changed) nothing is created and nothing is charged.
 */
async function placeFromWallet(ctx: Ctx, batch: any) {
  const lines: BulkLine[] = batch.lines;
  return tx(async (db) => {
    const b = await one('SELECT * FROM bulk_batches WHERE id = $1 FOR UPDATE', [batch.id], db);
    if (!b || b.status === 'placed') throw conflict('This batch was already placed', 'already_placed');
    const table = await priceTable(ctx, db);
    const limits = await getSetting('limits');
    const refs: string[] = [];
    let total = 0;
    for (const l of lines.filter((x) => x.status === 'ok')) {
      const p = table.find(l.network!, l.sizeMb!);
      if (!p || p.priceMinor !== l.priceMinor) throw conflict(`Line ${l.line}: the price changed. Check the list again.`, 'price_changed');
      const { quote: qt, product } = await quote(p.productId, undefined, db);
      const recent = await one<{ n: number }>(`SELECT count(*)::int AS n FROM orders WHERE recipient_phone = $1 AND created_at > now() - interval '24 hours' AND status NOT IN ('pending_payment','expired','payment_failed')`, [l.phone], db);
      if ((recent?.n ?? 0) >= limits.max_orders_per_recipient_per_day) throw conflict(`Line ${l.line}: ${l.phone} has reached today's limit`, 'recipient_limit');
      { const busy = await openOrderForNumber(l.phone!, db); if (busy) throw conflict(`Line ${l.line}: ${l.phone} still has an order being delivered. It can order again once that is delivered.`, 'same_number_recent'); }
      const reference = `AIG${humanCode(7)}`;
      const snapshot = { name: product.name, kind: product.kind, network: product.network_code, data_mb: product.data_mb, validity_label: product.validity_label, category: product.category };
      const o = await one(`INSERT INTO orders (reference, idempotency_key, access_token_hash, user_id, contact_email, contact_phone, recipient_phone, network_code, product_id, kind,
          product_snapshot, price_minor, fee_minor, total_minor, expected_cost_minor, currency, is_test, client_ip, bulk_batch_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'data',$10,$11,0,$11,$12,'GHS',$13,$14,$15) RETURNING *`,
        [reference, `bulk-${b.id}-${l.line}`, sha256(accessToken('order', reference)), ctx.user!.id, ctx.user!.email, ctx.user!.phone, l.phone, qt.network, qt.productId,
          snapshot, p.priceMinor, qt.expectedCostMinor, paymentsMode() !== 'live', ctx.ip, b.id], db);
      await addEvent(db, o!.id, 'created', `Bulk order line ${l.line} (batch ${b.reference}) for ${qt.name} to ${l.phone}`, { type: 'customer', userId: ctx.user!.id }, { total_minor: p.priceMinor });
      if (table.agent && p.cost) {
        const c = p.cost; const parentProfit = table.agent.parent_agent_id && c.parentCostMinor !== null ? c.costMinor - c.parentCostMinor : 0;
        await db.query(`UPDATE orders SET via_store = true, agent_id = $2, agent_cost_minor = $3, agent_profit_minor = 0, parent_agent_id = $4, parent_cost_minor = $5, parent_profit_minor = $6 WHERE id = $1`,
          [o!.id, table.agent.id, c.costMinor, table.agent.parent_agent_id, c.parentCostMinor, parentProfit]);
        Object.assign(o!, { via_store: true, agent_id: table.agent.id });
      }
      await debitForOrder(db, ctx.user!.id, o!.id, p.priceMinor, reference);
      await transition(db, o!, 'paid', { type: 'customer', userId: ctx.user!.id }, 'payment_confirmed', `Paid ${formatGhs(p.priceMinor)} from the wallet (bulk ${b.reference})`, { source: 'wallet', bulk: b.reference }, "paid_at = now(), payment_source = 'wallet'");
      await enqueue('fulfil', { orderId: o!.id }, { uniqueKey: `fulfil:${o!.id}` }, db);
      refs.push(reference); total += p.priceMinor;
    }
    if (total !== Number(b.total_minor)) throw conflict('The total changed. Check the list again.', 'price_changed');
    await db.query(`UPDATE bulk_batches SET status = 'placed', placed_at = now(), order_refs = $2 WHERE id = $1`, [b.id, refs]);
    return refs;
  });
}

export async function startBulk(ctx: Ctx, input: { text: string; network: string | null; pay: 'wallet' | 'mobile_money' | 'card'; expectedTotalMinor: number; idempotencyKey: string }) {
  if (!ctx.user) throw new HttpError(401, 'Log in to place bulk orders', 'unauthenticated');
  if (!(await getSetting('wallet'))?.enabled) throw new HttpError(503, 'Bulk orders use the wallet, which is switched off right now.', 'wallet_disabled');
  const maintenance = await getSetting('maintenance');
  if (maintenance?.enabled && !can(ctx.user, 'settings.manage')) throw new HttpError(503, maintenance.message || 'Purchases are paused for maintenance', 'maintenance');
  const prev = await one('SELECT * FROM bulk_batches WHERE idempotency_key = $1', [input.idempotencyKey]);
  if (prev) {
    if (Number(prev.user_id) !== ctx.user.id) throw conflict('This form was already used. Refresh the page.', 'idempotency_mismatch');
    return presentBatch(prev);
  }
  const chk = await checkBulk(ctx, input.text, input.network);
  if (!chk.okCount) throw new HttpError(400, 'No valid lines to order', 'no_valid_lines');
  if (chk.errorCount) throw new HttpError(400, `Fix or remove the ${chk.errorCount} line${chk.errorCount > 1 ? 's' : ''} with a problem first`, 'lines_with_errors');
  if (chk.totalMinor !== input.expectedTotalMinor) throw conflict('The total changed. Check the list again.', 'price_changed');
  const reference = `BK${humanCode(8)}`;
  const batch = await one(`INSERT INTO bulk_batches (reference, idempotency_key, user_id, lines, total_minor, pay_method, network_override, status) VALUES ($1,$2,$3,$4,$5,$6,$7,'awaiting_payment') RETURNING *`,
    [reference, input.idempotencyKey, ctx.user.id, JSON.stringify(chk.lines), chk.totalMinor, input.pay, input.network]);
  if (input.pay === 'wallet') {
    try { await placeFromWallet(ctx, batch); } catch (e) {
      await q(`UPDATE bulk_batches SET status = 'failed', error = $2 WHERE id = $1`, [batch!.id, e instanceof Error ? e.message.slice(0, 300) : 'failed']);
      throw e;
    }
    return presentBatch((await one('SELECT * FROM bulk_batches WHERE id = $1', [batch!.id]))!);
  }
  const dep = await startDeposit(ctx, chk.totalMinor, input.pay, `${config.publicBaseUrl}/bulk?batch=${reference}`);
  await q(`UPDATE bulk_batches SET deposit_reference = $2 WHERE id = $1`, [batch!.id, dep.reference]);
  return { ...presentBatch({ ...batch, deposit_reference: dep.reference }), authorizationUrl: dep.authorizationUrl };
}

function presentBatch(b: any) {
  return { reference: b.reference, status: b.status, totalMinor: Number(b.total_minor), orders: b.order_refs ?? [], error: b.error ?? null, lines: typeof b.lines === 'string' ? JSON.parse(b.lines) : b.lines, payMethod: b.pay_method };
}

export async function getBatch(ctx: Ctx, reference: string) {
  const b = await one('SELECT * FROM bulk_batches WHERE reference = $1 AND user_id = $2', [reference, ctx.user!.id]);
  if (!b) throw notFound('Batch not found');
  const orders = b.order_refs?.length ? await q(`SELECT reference, recipient_phone, network_code, product_snapshot->>'name' AS product, status, total_minor FROM orders WHERE reference = ANY($1::text[]) AND user_id = $2 ORDER BY id`, [b.order_refs, ctx.user!.id]) : [];
  return { batch: presentBatch(b), orders };
}

/** Called when a top-up is confirmed: a batch waiting for that top-up is placed from the wallet. */
export async function placeBatchAfterDeposit(depositReference: string) {
  const b = await one(`SELECT b.*, u.id AS uid, u.email, u.full_name, u.phone, u.role, u.status AS ustatus FROM bulk_batches b JOIN users u ON u.id = b.user_id WHERE b.deposit_reference = $1`, [depositReference]);
  if (!b || b.status !== 'awaiting_payment') return;
  const ctx = { user: { id: Number(b.uid), email: b.email, full_name: b.full_name, phone: b.phone, role: b.role, status: b.ustatus }, ip: 'bulk-job' } as unknown as Ctx;
  try {
    const refs = await placeFromWallet(ctx, { ...b, lines: typeof b.lines === 'string' ? JSON.parse(b.lines) : b.lines });
    await notify({ userId: Number(b.uid), type: 'bulk_placed', title: `Bulk order placed: ${refs.length} bundles`, body: `Batch ${b.reference}: ${refs.length} orders are on their way. Follow them in My orders.` });
  } catch (e) {
    await q(`UPDATE bulk_batches SET status = 'failed', error = $2 WHERE id = $1`, [b.id, e instanceof Error ? e.message.slice(0, 300) : 'failed']);
    await notify({ userId: Number(b.uid), type: 'bulk_failed', title: `Bulk order ${b.reference} was not placed`, body: `Your payment is safe in your wallet. ${e instanceof Error ? e.message : ''} Open Bulk orders to try again.` });
    alertAdmins('Bulk batch not placed', `Batch ${b.reference} was paid but could not be placed: ${e instanceof Error ? e.message : 'error'}. The money is in the customer's wallet.`);
  }
}
registerJob('bulk_place', async (p) => placeBatchAfterDeposit(String(p.depositReference)));
