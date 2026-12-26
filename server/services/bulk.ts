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
import { addEvent, numberBusyText, openOrderForNumber, quote, transition } from './orders.js';
import { assertPayOpen } from './guard.js';
import { locksFor } from './plans.js';
import { getSetting } from './settings.js';
import { debitForOrder, startDeposit } from './wallet.js';

export const BULK_MAX_LINES = 50;
export const zBulkText = z.string().max(5000);

export interface BulkLine {
  line: number; raw: string; phone: string | null; network: string | null; sizeMb: number | null;
  productId: number | null; productName: string | null; priceMinor: number | null; status: 'ok' | 'error';
  error: string | null; verified: boolean | null; numberState?: NumberState; warn?: string | null; placed?: string | null;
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

const normPhone = (s: string) => {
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
    return { agent: agent!, agentPrices: true, find: (net: string, mb: number) => { const p = prices.find((x) => x.network === net && x.dataMb === mb); return p ? { productId: p.productId, name: p.name, priceMinor: p.costMinor, cost: p, net, mb, lock: null } : null; }, take: (_p: { lock?: unknown }) => {},
      byId: (id: number) => { const p = prices.find((x) => Number(x.productId) === id && !x.soldOut); return p ? { productId: p.productId, name: p.name, priceMinor: p.costMinor, cost: p, net: p.network, mb: Number(p.dataMb ?? 0), lock: null } : null; } };
  }
  const rows = await q<any>(`SELECT id, network_code, name, data_mb, price_minor, fee_minor FROM products WHERE status = 'live' AND NOT sold_out AND kind = 'data'`, [], db);
  // Price lock: the fixed price counts for as many bundles as the customer has orders left. take() uses one up.
  const locks = await locksFor(ctx.user?.id, db, !!db); const shape = (p: any) => { const full = Number(p.price_minor) + Number(p.fee_minor); const l = locks && locks.left > 0 ? locks.prices[String(p.id)] : undefined; const cut = l !== undefined && l < full ? full - l : 0;
    return { productId: Number(p.id), name: p.name as string, priceMinor: full - cut, cost: null, net: p.network_code as string, mb: Number(p.data_mb ?? 0), lock: cut ? { subId: locks!.subId, minor: cut } : null }; };
  return { agent: null, agentPrices: false, find: (net: string, mb: number) => { const p = rows.find((x) => x.network_code === net && Number(x.data_mb) === mb); return p ? shape(p) : null; },
    byId: (id: number) => { const p = rows.find((x) => Number(x.id) === id); return p ? shape(p) : null; }, take: (p: { lock?: unknown }) => { if (p.lock && locks) locks.left--; } };
}

export async function checkBulk(ctx: Ctx, text: string, networkOverride: string | null) {
  const raw = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (raw.length > BULK_MAX_LINES) throw new HttpError(400, `Up to ${BULK_MAX_LINES} lines at a time`, 'too_many_lines');
  const table = await priceTable(ctx);
  const pm = await prefixMap();
  const seen = new Map<string, number>();
  const lines: BulkLine[] = [];
  for (const [i, r] of raw.entries()) {
    const parts = r.split(/[\s,;\t]+/).filter(Boolean);
    const l: BulkLine = { line: i + 1, raw: r, phone: null, network: null, sizeMb: null, productId: null, productName: null, priceMinor: null, status: 'error', error: null, verified: null };
    lines.push(l);
    if (parts.length < 2) { l.error = 'Write the number, then the size, e.g. 0244123456, 2'; continue; }
    l.phone = normPhone(parts[0]);
    if (!l.phone) { l.error = 'Not a Ghana number'; continue; }
    l.sizeMb = parseSize(parts.slice(1).join(''));
    if (!l.sizeMb) { l.error = 'Size not understood. Use 1, 2, 5 (GB) or 500MB'; continue; }
    const detected = pm[l.phone.slice(0, 3)] ?? null;
    l.network = networkOverride || detected;
    if (!l.network) { l.error = 'Network not recognised. Choose the network above'; continue; }
    const p = table.find(l.network, l.sizeMb);
    if (!p) { l.error = `No ${l.sizeMb % 1024 === 0 ? `${l.sizeMb / 1024}GB` : `${l.sizeMb}MB`} bundle for ${l.network === 'AT' ? 'AirtelTigo' : l.network === 'TELECEL' ? 'Telecel' : 'MTN'}`; continue; }
    Object.assign(l, { productId: p.productId, productName: p.name, priceMinor: p.priceMinor });
    const key = `${l.phone}|${l.productId}`;
    if (seen.has(key)) { l.error = `Same as line ${seen.get(key)}`; continue; }
    seen.set(key, l.line); table.take(p);
    l.status = 'ok';
  }
  return finishCheck(lines, table.agentPrices);
}

export const CART_MAX = 20;
export interface CartItem { productId: number; phone: string }
/** The cart: each line is a bundle and a number. Prices and stock always come from here, never from the phone. */
export async function checkCart(ctx: Ctx, items: CartItem[]) {
  if (items.length > CART_MAX) throw new HttpError(400, `Up to ${CART_MAX} bundles in one cart`, 'too_many_lines');
  const table = await priceTable(ctx); const pm = await prefixMap(); const seen = new Map<string, number>(); const lines: BulkLine[] = [];
  for (const [i, it] of items.entries()) {
    const l: BulkLine = { line: i + 1, raw: '', phone: normPhone(it.phone), network: null, sizeMb: null, productId: it.productId, productName: null, priceMinor: null, status: 'error', error: null, verified: null, warn: null };
    lines.push(l); const p = table.byId(it.productId);
    if (!p) { l.error = 'This bundle is not on sale right now. Remove it or choose another.'; continue; }
    Object.assign(l, { network: p.net, sizeMb: p.mb, productName: p.name, priceMinor: p.priceMinor });
    if (!l.phone) { l.error = 'Enter a Ghana mobile number with 10 digits'; continue; }
    const looks = pm[l.phone.slice(0, 3)] ?? null;
    if (looks && looks !== l.network) l.warn = `This looks like ${netName(looks)}. Keep it only if the number moved to ${netName(l.network!)}.`;
    if (seen.has(l.phone)) { l.error = `This number is already in bundle ${seen.get(l.phone)}. One number receives one bundle at a time. Buy the second one after the first arrives.`; continue; }
    seen.set(l.phone, l.line);
    const busy = await openOrderForNumber(l.phone);
    if (busy) { l.error = numberBusyText(busy); continue; }
    l.status = 'ok'; table.take(p);
  }
  return finishCheck(lines, table.agentPrices);
}
const netName = (n: string) => (n === 'AT' ? 'AirtelTigo' : n === 'TELECEL' ? 'Telecel' : 'MTN');

async function finishCheck(lines: BulkLine[], agentPrices: boolean) {
  // Live number check for the valid lines (verified = we have delivered to it before).
  await Promise.all(lines.filter((l) => l.status === 'ok').map(async (l) => { const c = await checkNumber(l.phone!, l.network); l.verified = c.status === 'verified'; l.numberState = numberState(c);
    // Same rule as a single order: no payment for a number the network has refused.
    if (await numberBlocked(c)) { l.status = 'error'; l.error = c.pending ? 'Still being checked by the network. Try again in a few minutes' : 'Unverified number. The network does not accept data for it now'; }
  }));
  const ok = lines.filter((l) => l.status === 'ok');
  return { lines, okCount: ok.length, errorCount: lines.length - ok.length, totalMinor: ok.reduce((a, l) => a + l.priceMinor!, 0), agentPrices };
}

/**
 * Places every valid line of a batch from the wallet in ONE transaction. If anything fails (balance, limits,
 * a price that changed) nothing is created and nothing is charged.
 * each = true (a cart that is already paid with Mobile Money): every bundle that can go goes, and the money of one that cannot stays in the wallet.
 */
async function placeFromWallet(ctx: Ctx, batch: any, each = false) {
  const lines: BulkLine[] = batch.lines;
  return tx(async (db) => {
    const b = await one('SELECT * FROM bulk_batches WHERE id = $1 FOR UPDATE', [batch.id], db);
    if (!b || b.status === 'placed') throw conflict('This batch was already placed', 'already_placed');
    const table = await priceTable(ctx, db);
    const limits = await getSetting('limits');
    const refs: string[] = [];
    let total = 0;
    const byId = b.kind !== 'bulk'; const place = async (l: BulkLine) => {
      const p = byId ? table.byId(l.productId!) : table.find(l.network!, l.sizeMb!);
      if (!p && byId) throw conflict(`${l.productName} for ${l.phone} is not on sale any more.`, 'price_changed');
      if (byId && p!.priceMinor !== l.priceMinor) throw conflict(`The price of ${l.productName} changed from ${formatGhs(l.priceMinor!)} to ${formatGhs(p!.priceMinor)}.`, 'price_changed');
      if (!p || p.priceMinor !== l.priceMinor) throw conflict(`Line ${l.line}: the price changed. Check the list again.`, 'price_changed');
      const { quote: qt, product } = await quote(p.productId, undefined, db);
      const recent = await one<{ n: number }>(`SELECT count(*)::int AS n FROM orders WHERE recipient_phone = $1 AND created_at > now() - interval '24 hours' AND status NOT IN ('pending_payment','expired','payment_failed')`, [l.phone], db);
      if ((recent?.n ?? 0) >= limits.max_orders_per_recipient_per_day) throw conflict(`Line ${l.line}: ${l.phone} has reached today's limit`, 'recipient_limit');
      { const busy = await openOrderForNumber(l.phone!, db); if (busy) throw conflict(`Line ${l.line}: ${l.phone} still has an order being delivered. It can order again once that is delivered.`, 'same_number_recent'); }
      const reference = `RDC${humanCode(7)}`;
      const snapshot = { name: product.name, kind: product.kind, network: product.network_code, data_mb: product.data_mb, validity_label: product.validity_label, category: product.category };
      const o = await one(`INSERT INTO orders (reference, idempotency_key, access_token_hash, user_id, contact_email, contact_phone, recipient_phone, network_code, product_id, kind,
          product_snapshot, price_minor, fee_minor, total_minor, expected_cost_minor, currency, is_test, client_ip, bulk_batch_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'data',$10,$11,0,$11,$12,'GHS',$13,$14,$15) RETURNING *`,
        [reference, `bulk-${b.id}-${l.line}`, sha256(accessToken('order', reference)), ctx.user!.id, ctx.user!.email, ctx.user!.phone, l.phone, qt.network, qt.productId,
          snapshot, p.priceMinor, qt.expectedCostMinor, paymentsMode() !== 'live', ctx.ip, b.id], db);
      await addEvent(db, o!.id, 'created', `${b.kind === 'cart' ? 'Cart' : b.kind === 'schedule' ? 'Scheduled order' : 'Bulk order line'} ${b.kind === 'schedule' ? '' : `${l.line} `}(batch ${b.reference}) for ${qt.name} to ${l.phone}`, { type: 'customer', userId: ctx.user!.id }, { total_minor: p.priceMinor });
      if (table.agent && p.cost) {
        const c = p.cost; const parentProfit = table.agent.parent_agent_id && c.parentCostMinor !== null ? c.costMinor - c.parentCostMinor : 0;
        await db.query(`UPDATE orders SET via_store = true, agent_id = $2, agent_cost_minor = $3, agent_profit_minor = 0, parent_agent_id = $4, parent_cost_minor = $5, parent_profit_minor = $6 WHERE id = $1`,
          [o!.id, table.agent.id, c.costMinor, table.agent.parent_agent_id, c.parentCostMinor, parentProfit]);
        Object.assign(o!, { via_store: true, agent_id: table.agent.id });
      }
      await debitForOrder(db, ctx.user!.id, o!.id, p.priceMinor, reference);
      await transition(db, o!, 'paid', { type: 'customer', userId: ctx.user!.id }, 'payment_confirmed', `Paid ${formatGhs(p.priceMinor)} from the wallet (bulk ${b.reference})`, { source: 'wallet', bulk: b.reference }, "paid_at = now(), payment_source = 'wallet'");
      await enqueue('fulfil', { orderId: o!.id }, { uniqueKey: `fulfil:${o!.id}` }, db);
      if (p.lock) { await db.query('UPDATE orders SET price_sub_id = $2, price_lock_minor = $3 WHERE id = $1', [o!.id, p.lock.subId, p.lock.minor]); table.take(p); }
      refs.push(reference); total += p.priceMinor; l.placed = reference;
    };
    for (const l of lines.filter((x) => x.status === 'ok')) {
      if (!each) { await place(l); continue; }
      await db.query('SAVEPOINT cart_line');
      try { await place(l); await db.query('RELEASE SAVEPOINT cart_line'); }
      catch (e) { await db.query('ROLLBACK TO SAVEPOINT cart_line'); if (!(e instanceof HttpError)) throw e; l.error = e.message.replace(/^Line \d+: /, ''); l.placed = null; }
    }
    if (!each && total !== Number(b.total_minor)) throw conflict('The total changed. Check the list again.', 'price_changed');
    if (!refs.length) throw conflict(lines.find((l) => l.error)?.error || 'None of the bundles could be sent.', 'none_placed');
    await db.query(`UPDATE bulk_batches SET status = 'placed', placed_at = now(), order_refs = $2, lines = $3 WHERE id = $1`, [b.id, refs, JSON.stringify(lines)]);
    return refs;
  });
}

export async function startBulk(ctx: Ctx, input: { text: string; network: string | null; items?: CartItem[]; kind?: 'cart' | 'schedule'; pay: 'wallet' | 'mobile_money' | 'card'; expectedTotalMinor: number; idempotencyKey: string }) {
  if (!ctx.user) throw new HttpError(401, 'Log in to pay for these orders', 'unauthenticated');
  if (!(await getSetting('wallet'))?.enabled) throw new HttpError(503, 'Paying for many orders at once uses the wallet, which is switched off right now.', 'wallet_disabled');
  await assertPayOpen(input.pay === undefined ? 'wallet' : (input.pay as any));
  const maintenance = await getSetting('maintenance');
  if (maintenance?.enabled && !can(ctx.user, 'settings.manage')) throw new HttpError(503, maintenance.message || 'Purchases are paused for maintenance', 'maintenance');
  const prev = await one('SELECT * FROM bulk_batches WHERE idempotency_key = $1', [input.idempotencyKey]);
  if (prev) {
    if (Number(prev.user_id) !== ctx.user.id) throw conflict('This form was already used. Refresh the page.', 'idempotency_mismatch');
    return presentBatch(prev);
  }
  const cart = !!input.items; const chk = cart ? await checkCart(ctx, input.items!) : await checkBulk(ctx, input.text, input.network);
  if (!chk.okCount) throw new HttpError(400, 'No valid lines to order', 'no_valid_lines');
  if (cart && chk.errorCount) throw new HttpError(400, chk.lines.find((l) => l.error)!.error!, 'lines_with_errors');
  if (chk.errorCount) throw new HttpError(400, `Fix or remove the ${chk.errorCount} line${chk.errorCount > 1 ? 's' : ''} with a problem first`, 'lines_with_errors');
  if (chk.totalMinor !== input.expectedTotalMinor) throw conflict(cart ? `The total is now ${formatGhs(chk.totalMinor)}. Please check your cart and pay again.` : 'The total changed. Check the list again.', 'price_changed');
  const reference = `${cart ? 'CT' : 'BK'}${humanCode(8)}`;
  const batch = await one(`INSERT INTO bulk_batches (reference, idempotency_key, user_id, lines, total_minor, pay_method, network_override, status, kind) VALUES ($1,$2,$3,$4,$5,$6,$7,'awaiting_payment',$8) RETURNING *`,
    [reference, input.idempotencyKey, ctx.user.id, JSON.stringify(chk.lines), chk.totalMinor, input.pay, input.network, input.kind ?? (cart ? 'cart' : 'bulk')]);
  if (input.pay === 'wallet') {
    try { await placeFromWallet(ctx, batch); } catch (e) {
      await q(`UPDATE bulk_batches SET status = 'failed', error = $2 WHERE id = $1`, [batch!.id, e instanceof Error ? e.message.slice(0, 300) : 'failed']);
      throw e;
    }
    return presentBatch((await one('SELECT * FROM bulk_batches WHERE id = $1', [batch!.id]))!);
  }
  const dep = await startDeposit(ctx, chk.totalMinor, input.pay, `${config.publicBaseUrl}/${cart ? 'cart' : 'bulk'}?batch=${reference}`);
  await q(`UPDATE bulk_batches SET deposit_reference = $2 WHERE id = $1`, [batch!.id, dep.reference]);
  return { ...presentBatch({ ...batch, deposit_reference: dep.reference }), authorizationUrl: dep.authorizationUrl };
}

function presentBatch(b: any) {
  return { reference: b.reference, status: b.status, totalMinor: Number(b.total_minor), orders: b.order_refs ?? [], error: b.error ?? null, lines: typeof b.lines === 'string' ? JSON.parse(b.lines) : b.lines, payMethod: b.pay_method, kind: b.kind, depositReference: b.deposit_reference ?? null };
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
    const lines: BulkLine[] = typeof b.lines === 'string' ? JSON.parse(b.lines) : b.lines; const cart = b.kind === 'cart';
    const refs = await placeFromWallet(ctx, { ...b, lines }, cart);
    if (cart) {
      const out = lines.filter((l) => !l.placed); const back = out.reduce((a, l) => a + l.priceMinor!, 0);
      await notify({ userId: Number(b.uid), type: 'bulk_placed', title: out.length ? `${refs.length} of ${lines.length} bundles are on their way` : `Your ${refs.length} bundle${refs.length === 1 ? ' is' : 's are'} on ${refs.length === 1 ? 'its' : 'their'} way`, body: `${out.length ? `${out.map((l) => `${l.productName} to ${l.phone}: ${l.error}`).join(' ')} ${formatGhs(back)} is safe in your wallet. ` : ''}Follow them in My orders.` });
      return;
    }
    await notify({ userId: Number(b.uid), type: 'bulk_placed', title: `Bulk order placed: ${refs.length} bundles`, body: `Batch ${b.reference}: ${refs.length} orders are on their way. Follow them in My orders.` });
  } catch (e) {
    await q(`UPDATE bulk_batches SET status = 'failed', error = $2 WHERE id = $1`, [b.id, e instanceof Error ? e.message.slice(0, 300) : 'failed']);
    await notify({ userId: Number(b.uid), type: 'bulk_failed', title: `${b.kind === 'cart' ? 'Your cart' : `Bulk order ${b.reference}`} was not sent`, body: `Your payment is safe in your wallet. ${e instanceof Error ? e.message : ''} Open ${b.kind === 'cart' ? 'your cart' : 'Bulk orders'} to try again.` });
    alertAdmins('Bulk batch not placed', `Batch ${b.reference} was paid but could not be placed: ${e instanceof Error ? e.message : 'error'}. The money is in the customer's wallet.`);
  }
}
registerJob('bulk_place', async (p) => placeBatchAfterDeposit(String(p.depositReference)));
