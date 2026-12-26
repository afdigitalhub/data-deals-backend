// Free data codes: an owner (an agent, or the platform) pays for a batch up front; customers claim a code with their phone and get the data at once.
import { one, q, tx, type Queryable } from '../db/pool.js';
import { accessToken, humanCode, sha256 } from '../lib/crypto.js';
import { paymentsMode } from '../config.js';
import { HttpError, conflict, forbidden, notFound } from '../http/core.js';
import { enqueue } from './jobs.js';
import { getSetting } from './settings.js';
import { addEvent, openOrderForNumber, transition } from './orders.js';
import { PAY_WAIT_MS, checkNumber, numberBlocked } from './numbers.js';
import { agentBalance, agentBySlug, storePrices, type AgentRow } from './agents.js';
import { lockWallet } from './wallet.js';
import { audit } from './audit.js';
import { formatGhs } from '../lib/util.js';

export const EXPIRY_MINUTES = [30, 60, 360, 720, 1440, 2880, 4320, 10080];
const MAX_GB = 50;

/** Delivered orders for this number from anywhere on our system (main site or any store). A customer who bought from us qualifies on every store. */
export async function deliveredOrders(phone: string, _agentId: number | null = null, db?: Queryable, windowDays = 0) {
  const d = String(phone).replace(/\D/g, '').replace(/^233/, '').replace(/^0/, '');
  const forms = [`0${d}`, `233${d}`, `+233${d}`, String(phone)];
  const r = await one<{ n: number }>(`SELECT count(*)::int AS n FROM orders WHERE status IN ('successful','processing','paid','queued','needs_review') AND free_code_id IS NULL AND ($2::int = 0 OR created_at > now() - make_interval(days => $2::int)) AND (recipient_phone = ANY($1::text[]) OR contact_phone = ANY($1::text[]))`, [forms, windowDays], db);
  return r?.n ?? 0;
}

/** One free bundle won by bringing a new customer. The business pays for it; the winner claims it for any number, with nothing to pay. */
export async function referralFreeCode(db: Queryable, userId: number, product: any, validDays: number): Promise<{ id: number; code: string }> {
  const b = await one<any>(`INSERT INTO free_batches (owner_agent_id, created_by, product_id, network_code, data_mb, qty, cost_each_minor, pay_from, expires_at, source)
      VALUES (NULL,$1,$2,$3,$4,1,$5,'platform', now() + make_interval(days => $6), 'referral') RETURNING id`, [userId, product.id, product.network_code, product.data_mb, Number(product.price_minor) + Number(product.fee_minor), validDays], db);
  for (;;) {
    const c = await one<any>('INSERT INTO free_codes (batch_id, code) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING id, code', [b.id, humanCode(8)], db);
    if (c) return { id: Number(c.id), code: c.code };
  }
}

type Gen = { ctx: any; owner: AgentRow | null; productId: number; qty: number; expiresMinutes: number; payFrom: 'wallet' | 'profit'; skipMin?: boolean };

export async function generateCodes(g: Gen) {
  const { ctx, owner } = g;
  if (!EXPIRY_MINUTES.includes(g.expiresMinutes)) throw new HttpError(400, 'Choose an expiry time from the list', 'bad_expiry');
  const product = await one<any>(`SELECT id, network_code, data_mb, price_minor, fee_minor, kind, status FROM products WHERE id = $1`, [g.productId]);
  if (!product || product.kind !== 'data' || product.status !== 'live' || !product.data_mb) throw notFound('That bundle is not available');
  if (product.data_mb > MAX_GB * 1024) throw new HttpError(400, `Bundles above ${MAX_GB}GB cannot be given away`, 'too_big');
  let cost = Number(product.price_minor) + Number(product.fee_minor);
  if (owner) {
    const s = await getSetting('agents');
    const need = g.skipMin ? 0 : (s?.free_min_orders_agent ?? 0);
    if (need > 0) {
      const d = await one<{ n: number }>(`SELECT count(*)::int AS n FROM orders WHERE agent_id = $1 AND status = 'successful'`, [owner.id]);
      if ((d?.n ?? 0) < need) throw new HttpError(403, `You need ${need} delivered orders on your store before you can make free codes. You have ${d?.n ?? 0}.`, 'min_orders');
    }
    const prices = await storePrices(owner);
    const p = prices.find((x) => x.productId === g.productId);
    if (!p) throw notFound('That bundle is not in your store');
    cost = p.costMinor;
  }
  const total = cost * g.qty;
  const expires = new Date(Date.now() + g.expiresMinutes * 60_000);
  return tx(async (db) => {
    if (owner) {
      if (g.payFrom === 'wallet') {
        const bal = await lockWallet(db, ctx.user.id);
        if (bal < total) throw new HttpError(409, `Your account balance is too low. You need ${formatGhs(total)} and have ${formatGhs(bal)}.`, 'insufficient');
        await db.query(`INSERT INTO wallet_ledger (user_id, type, amount_minor, note, created_by) VALUES ($1,'adjustment',$2,$3,$1)`, [ctx.user.id, -total, `Free data codes (${g.qty} x ${product.data_mb / 1024}GB)`]);
      } else {
        await db.query('SELECT id FROM agents WHERE id = $1 FOR NO KEY UPDATE', [owner.id]);
        const bal = await agentBalance(Number(owner.id), db);
        if (bal < total) throw new HttpError(409, `Your profit balance is too low. You need ${formatGhs(total)} and have ${formatGhs(bal)}.`, 'insufficient');
        await db.query(`INSERT INTO agent_ledger (agent_id, type, amount_minor, note) VALUES ($1,'adjustment',$2,$3)`, [owner.id, -total, `Free data codes (${g.qty} x ${product.data_mb / 1024}GB)`]);
      }
    }
    const b = await one<any>(`INSERT INTO free_batches (owner_agent_id, created_by, product_id, network_code, data_mb, qty, cost_each_minor, pay_from, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [owner?.id ?? null, ctx.user.id, product.id, product.network_code, product.data_mb, g.qty, cost, owner ? g.payFrom : 'platform', expires], db);
    const codes: string[] = [];
    while (codes.length < g.qty) {
      const c = humanCode(8);
      const ins = await db.query(`INSERT INTO free_codes (batch_id, code) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING id`, [b.id, c]);
      if (ins.rowCount) codes.push(c);
    }
    await audit(ctx, 'freecodes.generate', 'free_batch', b.id, null, { qty: g.qty, cost_each_minor: cost, pay_from: owner ? g.payFrom : 'platform' }, db);
    return { batchId: Number(b.id), codes, totalMinor: owner ? total : 0, unitMinor: cost };
  });
}

const batchSql = (where: string) => `SELECT b.id, b.network_code, b.data_mb, b.qty, b.cost_each_minor, b.pay_from, b.expires_at, b.created_at,
    count(c.id) FILTER (WHERE c.claimed_at IS NOT NULL)::int AS claimed,
    count(c.id) FILTER (WHERE c.claimed_at IS NULL AND b.expires_at > now())::int AS active,
    count(c.id) FILTER (WHERE c.claimed_at IS NULL AND b.expires_at <= now())::int AS expired
  FROM free_batches b LEFT JOIN free_codes c ON c.batch_id = b.id WHERE ${where} GROUP BY b.id ORDER BY b.id DESC LIMIT 100`;
export const listBatches = async (ownerAgentId: number | null) =>
  (await q(batchSql(ownerAgentId === null ? `b.owner_agent_id IS NULL AND b.source = 'manual'` : 'b.owner_agent_id = $1'), ownerAgentId === null ? [] : [ownerAgentId]))
    .map((b) => ({ id: Number(b.id), network: b.network_code, gb: b.data_mb / 1024, qty: b.qty, costEachMinor: Number(b.cost_each_minor), payFrom: b.pay_from, expiresAt: b.expires_at, createdAt: b.created_at, claimed: b.claimed, active: b.active, expired: b.expired }));
export async function batchCodes(batchId: number, ownerAgentId: number | null) {
  const b = await one(`SELECT id FROM free_batches WHERE id = $1 AND owner_agent_id IS NOT DISTINCT FROM $2`, [batchId, ownerAgentId]);
  if (!b) throw notFound('Batch not found');
  return (await q(`SELECT code, claimed_phone, claimed_at FROM free_codes WHERE batch_id = $1 ORDER BY id`, [batchId])).map((c) => ({ code: c.code, claimedPhone: c.claimed_phone, claimedAt: c.claimed_at }));
}

/** Is the Claim button on for this store (or the main site), and are there codes left to claim? */
export async function freeAvailable(storeSlug?: string) {
  const s = await getSetting('agents');
  let owner: number | null = null;
  if (storeSlug) {
    const a = await agentBySlug(storeSlug);
    if (!a || a.status !== 'active' || a.free_claim_enabled === false) return { enabled: false };
    owner = Number(a.id);
  } else if (s?.free_claim_enabled === false) return { enabled: false };
  const r = await one<{ n: number }>(`SELECT count(*)::int AS n FROM free_codes c JOIN free_batches b ON b.id = c.batch_id WHERE c.claimed_at IS NULL AND b.expires_at > now() AND b.source = 'manual' AND b.owner_agent_id IS NOT DISTINCT FROM $1`, [owner]);
  return { enabled: true, hasCodes: (r?.n ?? 0) > 0, minOrders: s?.free_min_orders_customer ?? 0, windowDays: Number(s?.free_window_days ?? 0) };
}

/** The order of a claimed prize when it surely did not arrive: failed, or refused and under review with no supplier request open, and nothing refunded. */
export async function undelivered(db: Queryable | undefined, orderId: number) {
  return one<any>(`SELECT o.* FROM orders o WHERE o.id = $1 AND o.status IN ('failed','needs_review') AND NOT EXISTS (SELECT 1 FROM delivery_attempts a WHERE a.order_id = o.id AND a.status IN ('sending','pending','unknown','success'))
      AND NOT EXISTS (SELECT 1 FROM refunds r WHERE r.order_id = o.id AND r.status IN ('requested','approved','processing','processed'))${db ? ' FOR UPDATE OF o' : ''}`, [orderId], db);
}

export async function claimFree(ctx: any, input: { code: string; phone: string; storeSlug?: string }, wonPrize = false) {
  const code = input.code.trim().toUpperCase();
  // A bundle won by bringing a customer is already earned: no minimum orders, and it works even when the public claim button is off.
  const won = !input.storeSlug && !!(await one(`SELECT 1 FROM free_codes c JOIN free_batches b ON b.id = c.batch_id WHERE c.code = $1 AND b.source = 'referral'`, [code]));
  const avail = won ? { enabled: true } : await freeAvailable(input.storeSlug);
  const s = await getSetting('agents');
  const owner = input.storeSlug ? await agentBySlug(input.storeSlug) : null;
  if (input.storeSlug && !owner) throw notFound('This store does not exist');
  // A prize already won on the wheel is always given: the FREE DATA switch and its rules are for codes shared with everybody.
  if (!wonPrize && !avail.enabled && !(await one(`SELECT 1 FROM free_codes c JOIN free_batches b ON b.id = c.batch_id WHERE c.code = $1`, [code]))) throw new HttpError(400, 'That code is not valid', 'bad_code');
  if (!wonPrize && avail.enabled === false && (input.storeSlug ? owner?.free_claim_enabled === false : s?.free_claim_enabled === false)) throw new HttpError(403, 'Free data claims are switched off right now', 'claim_off');
  const windowDays = won ? 0 : Number(s?.free_window_days ?? 0);
  // Time window set by the admin (7, 14 or 30 days): only numbers that ordered in that time can claim. The code stays unused, so nothing is lost.
  if (!wonPrize && windowDays > 0 && (await deliveredOrders(input.phone, owner ? Number(owner.id) : null, undefined, windowDays)) < 1) {
    throw new HttpError(403, `Sorry, this number did not qualify. This free data is for customers who ordered in the last ${windowDays} days. Your code was not used.`, 'not_qualified');
  }
  const need = won ? 0 : s?.free_min_orders_customer ?? 0;
  const have = await deliveredOrders(input.phone, owner ? Number(owner.id) : null, undefined, windowDays);
  if (!wonPrize && need > 0 && have < need) throw new HttpError(403, `Buy ${need - have} more bundle${need - have === 1 ? '' : 's'} with this number first. You need ${need} delivered order${need === 1 ? '' : 's'} to claim free data.`, 'min_orders');
  // Free data goes to a number the network accepts, or not at all: the code or the prize stays unused.
  const info = await one<any>(`SELECT b.network_code FROM free_codes c JOIN free_batches b ON b.id = c.batch_id WHERE c.code = $1`, [code]);
  if (info && await numberBlocked(await checkNumber(input.phone, info.network_code, PAY_WAIT_MS))) throw new HttpError(422, `This number is not verified, so the network does not accept data for it now. Your ${wonPrize ? 'prize' : 'code'} was not used. Type another number.`, 'number_unverified');
  return tx(async (db) => {
    const c = await one<any>(`SELECT c.id, c.claimed_at, c.claimed_order_id, b.expires_at, b.product_id, b.network_code, b.data_mb, b.cost_each_minor, b.owner_agent_id FROM free_codes c JOIN free_batches b ON b.id = c.batch_id WHERE c.code = $1 FOR UPDATE OF c`, [code], db);
    if (!c || (c.owner_agent_id ? Number(c.owner_agent_id) !== Number(owner?.id ?? 0) : !!owner)) throw new HttpError(404, 'That code is not valid for this store', 'bad_code');
    // A prize sent to a number that could not receive it is not lost: the undelivered order is closed and the winner chooses another number.
    let again = '';
    if (c.claimed_at) {
      const old = wonPrize && c.claimed_order_id ? await undelivered(db, Number(c.claimed_order_id)) : null;
      if (!old) throw conflict('That code has already been used', 'used');
      const sys = { type: 'system' as const }; const why = 'The free data was not delivered here. The winner is claiming it for another number.';
      if (old.status === 'needs_review') { await transition(db, old, 'failed', sys, 'prize_moved', why); old.status = 'failed'; }
      await transition(db, old, 'refund_pending', sys, 'prize_moved', why); await transition(db, { id: old.id, status: 'refund_pending' }, 'refunded', sys, 'prize_moved', 'Closed: no money was paid for this order.');
      again = `:${old.id}`;
    }
    if (new Date(c.expires_at) <= new Date()) throw new HttpError(410, 'That code has expired', 'expired');
    { const busy = await openOrderForNumber(input.phone, db); if (busy) throw conflict('This number still has an order being delivered. Please try again once it is delivered.', 'number_busy'); }
    const dup = await one(`SELECT 1 FROM free_codes WHERE batch_id = (SELECT batch_id FROM free_codes WHERE id = $1) AND claimed_phone = $2 AND id <> $1`, [c.id, input.phone], db);
    if (dup) throw conflict('This number already claimed a code from this batch', 'dup');
    const product = await one<any>(`SELECT * FROM products WHERE id = $1`, [c.product_id], db);
    const snapshot = { name: product.name, kind: product.kind, network: product.network_code, data_mb: product.data_mb, validity_label: product.validity_label, category: product.category, free: true };
    // Data the business gives away brought no money in, so it is not a sale (the smallest amount an order can carry is 1 pesewa). An agent's batch was paid for.
    const reference = `RDC${humanCode(7)}`;
    const o = await one<any>(`INSERT INTO orders (reference, idempotency_key, access_token_hash, user_id, contact_email, contact_phone, recipient_phone, network_code, product_id, kind, product_snapshot, face_value_minor, price_minor, fee_minor, total_minor, expected_cost_minor, currency, is_test, client_ip, free_code_id)
        VALUES ($1,$2,$3,NULL,$4,$5,$5,$6,$7,'data',$8,NULL,$9,0,$10,$11,'GHS',$12,$13,$14) RETURNING *`,
      [reference, `free:${c.id}${again}`, sha256(accessToken('order', reference)), 'free-code@richiesdatacenter.com', input.phone, c.network_code, c.product_id, snapshot, Number(c.cost_each_minor), c.owner_agent_id ? Number(c.cost_each_minor) : 1, product.cost_minor ?? null, paymentsMode() !== 'live', ctx.ip, c.id], db);
    await addEvent(db, o.id, 'created', `Free data code claimed for ${input.phone}`, { type: 'system' }, { code_id: Number(c.id) });
    await transition(db, o, 'paid', { type: 'system' }, 'payment_confirmed', 'Prepaid by the code owner', { source: 'free_code' }, "paid_at = now(), payment_source = 'wallet'");
    await db.query(`UPDATE free_codes SET claimed_phone = $2, claimed_order_id = $3, claimed_at = now() WHERE id = $1`, [c.id, input.phone, o.id]);
    await enqueue('fulfil', { orderId: o.id }, { uniqueKey: `fulfil:${o.id}` }, db);
    return { reference, accessToken: accessToken('order', reference), gb: c.data_mb / 1024, network: c.network_code };
  });
}
