// One Mobile Money payment for a list of orders made on a store link. Every line is a normal order with its own number, tracking,
// agent profit and refund; only the payment is shared. The money is trusted only after Paystack itself confirms the full amount.
import { config, paymentsMode } from '../config.js';
import { one, q, tx, isUniqueViolation } from '../db/pool.js';
import { accessToken, humanCode, safeEqual } from '../lib/crypto.js';
import { formatGhs, noEmailFor } from '../lib/util.js';
import { log } from '../lib/log.js';
import { HttpError, conflict, notFound, type Ctx } from '../http/core.js';
import { paymentProvider, PaymentUnavailable } from '../payments/provider.js';
import { agentBySlug, storeClosedReason, storePrices } from './agents.js';
import { checkLines, type BulkLine } from './bulk.js';
import { customerStatus } from './status.js';
import { enqueue } from './jobs.js';
import { alertAdmins } from './notify.js';
import { addEvent, createOrder, transition } from './orders.js';

const PREFIX = 'BP';
export const isGroupReference = (ref: string) => /^BP[A-Z0-9]{8}$/.test(ref);
const UNPAID = ['pending_payment', 'payment_failed', 'expired'];

async function openStore(slug: string) {
  const a = await agentBySlug(slug);
  if (!a) throw notFound('Store not found');
  if (storeClosedReason(a)) throw new HttpError(409, 'This store is closed for now', 'store_closed');
  return a;
}
export async function checkStoreBulk(slug: string, text: string, network: string | null) {
  const prices = await storePrices(await openStore(slug));
  const r = await checkLines(text, network, (net, mb) => { const p = prices.find((x) => x.network === net && x.dataMb === mb && !x.soldOut); return p ? { productId: p.productId, name: p.name, priceMinor: p.sellMinor } : null; }, { onePerNumber: true });
  return { ...r, agentPrices: false };
}

export async function startStoreBulk(ctx: Ctx, input: { slug: string; text: string; network: string | null; contactPhone: string | null; expectedTotalMinor: number; idempotencyKey: string }) {
  const provider = paymentProvider(); if (!provider) throw new HttpError(503, 'Online payments are not switched on yet. Please check back soon.', 'payments_unavailable');
  const again = async () => { const g = await one('SELECT * FROM payment_groups WHERE idempotency_key = $1', [input.idempotencyKey]); if (!g) return null;
    if (g.store_slug !== input.slug || (g.contact_phone ?? null) !== input.contactPhone) throw conflict('This list was already used. Refresh the page.', 'idempotency_mismatch'); return present(g); };
  const before = await again(); if (before) return before;
  const chk = await checkStoreBulk(input.slug, input.text, input.network);
  if (!chk.okCount) throw new HttpError(400, 'No valid lines to order', 'no_valid_lines');
  if (chk.errorCount) throw new HttpError(400, `Fix or remove the ${chk.errorCount} line${chk.errorCount > 1 ? 's' : ''} with a problem first`, 'lines_with_errors');
  if (chk.totalMinor !== input.expectedTotalMinor) throw conflict('The total changed. Check the list again.', 'price_changed');

  // Every line goes through the same checks as a single order (limits, number, price, profit). Nothing is charged yet.
  const made: { reference: string }[] = [];
  const giveUp = async () => { for (const m of made) await tx(async (db) => { const o = await one('SELECT * FROM orders WHERE reference = $1 FOR UPDATE', [m.reference], db); if (o?.status === 'pending_payment') await transition(db, o, 'expired', { type: 'system' }, 'expired', 'The list was not placed, so this line was closed. Nothing was paid.'); }).catch((e) => log.warn('closing a bulk line failed', { err: e })); };
  const lines = chk.lines as BulkLine[];
  for (let i = 0; i < lines.length; i += 5) {
    const part = lines.slice(i, i + 5);
    const res = await Promise.allSettled(part.map((l) => createOrder(ctx, { idempotencyKey: `${input.idempotencyKey}-${l.line}`, productId: l.productId!, networkCode: l.network!, recipientPhone: l.phone!, contactPhone: input.contactPhone ?? undefined, storeSlug: input.slug, paymentMethod: 'mobile_money', noPayment: true })));
    res.forEach((r) => { if (r.status === 'fulfilled') made.push(r.value); });
    const bad = res.findIndex((r) => r.status === 'rejected');
    if (bad >= 0) { await giveUp(); const e = (res[bad] as PromiseRejectedResult).reason; if (e instanceof HttpError) throw new HttpError(e.status, `Line ${part[bad].line} (${part[bad].phone}): ${e.message}`, e.code); throw e; }
  }
  const reference = PREFIX + humanCode(8);
  let group: any;
  try {
    group = await tx(async (db) => {
      const orders = (await db.query(`SELECT id, reference, total_minor, currency, status FROM orders WHERE reference = ANY($1::text[]) ORDER BY id FOR UPDATE`, [made.map((m) => m.reference)])).rows;
      if (orders.length !== lines.length || orders.some((o) => o.status !== 'pending_payment')) throw conflict('This list was already used. Check it again.', 'already_used');
      const total = orders.reduce((a, o) => a + Number(o.total_minor), 0);
      if (total > chk.totalMinor) throw conflict('The total changed. Check the list again.', 'price_changed');
      const g = await one(`INSERT INTO payment_groups (reference, idempotency_key, store_slug, contact_phone, amount_minor, is_test) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`, [reference, input.idempotencyKey, input.slug, input.contactPhone, total, paymentsMode() !== 'live'], db);
      const inOrder = made.map((m) => orders.find((o) => o.reference === m.reference)!); // the list is shown the way it was typed
      for (const o of inOrder) await db.query(`INSERT INTO payments (order_id, provider, provider_reference, amount_minor, currency, is_test, group_id) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [o.id, provider.name, `${reference}-${o.reference}`, o.total_minor, o.currency, paymentsMode() !== 'live', g!.id]);
      return g;
    });
  } catch (e) { if (isUniqueViolation(e)) { const g = await again(); if (g) return g; } await giveUp(); throw e; }
  try {
    const back = `${config.publicBaseUrl}/store/${input.slug}/bulk?batch=${reference}&t=${accessToken('group', reference)}`;
    const init = await provider.initialize({ reference, amountMinor: Number(group.amount_minor), email: noEmailFor(input.contactPhone ?? lines[0].phone), callbackUrl: back, channels: ['mobile_money'], metadata: { bulk_reference: reference, orders: lines.length, cancel_action: back } });
    group = await one('UPDATE payment_groups SET authorization_url = $2 WHERE id = $1 RETURNING *', [group.id, init.authorizationUrl]);
  } catch (e) {
    await q(`UPDATE payments SET status = 'failed', gateway_response = 'init failed', updated_at = now() WHERE group_id = $1`, [group.id]); await q(`UPDATE payment_groups SET status = 'failed', gateway_response = 'init failed', idempotency_key = idempotency_key || '-x' || id WHERE id = $1`, [group.id]); await giveUp();
    if (e instanceof PaymentUnavailable) throw new HttpError(502, 'We could not reach the payment provider. Please try again in a moment.', 'payment_init_failed');
    throw e;
  }
  return present(group);
}
const present = (g: any) => ({ reference: g.reference, token: accessToken('group', g.reference), totalMinor: Number(g.amount_minor), status: g.status, authorizationUrl: g.status === 'initialized' ? g.authorization_url : null });

/** Asks Paystack about the shared payment and moves every order of the list together, in one transaction. Safe to run many times. */
export async function confirmGroup(reference: string, source: string): Promise<string> {
  const provider = paymentProvider(); if (!provider) return 'payments_not_configured';
  const g0 = await one('SELECT * FROM payment_groups WHERE reference = $1', [reference]);
  if (!g0) return 'unknown_reference'; if (g0.status === 'success') return 'already_confirmed';
  const v = await provider.verify(reference);
  return tx(async (db) => {
    const g = (await one('SELECT * FROM payment_groups WHERE id = $1 FOR UPDATE', [g0.id], db))!; if (g.status === 'success') return 'already_confirmed';
    const pays = (await db.query('SELECT * FROM payments WHERE group_id = $1 ORDER BY order_id FOR UPDATE', [g.id])).rows;
    const orders = (await db.query('SELECT * FROM orders WHERE id = ANY($1::bigint[]) ORDER BY id FOR UPDATE', [pays.map((p) => p.order_id)])).rows;
    const actor = { type: 'payment_provider' as const }; const age = (Date.now() - new Date(g.created_at).getTime()) / 60000;
    if (v.found && v.status === 'success') {
      const total = Number(g.amount_minor); const matches = Number(v.amountMinor) === total && (v.currency || '').toUpperCase() === g.currency;
      await db.query(`UPDATE payment_groups SET status = 'success', gateway_response = $2, paid_at = COALESCE($3::timestamptz, now()), verified_at = now() WHERE id = $1`, [g.id, v.gatewayResponse, v.paidAt]);
      let feeLeft = v.feesMinor ?? null;
      for (const [i, p] of pays.entries()) {
        const o = orders.find((x) => Number(x.id) === Number(p.order_id))!;
        const fee = feeLeft === null ? null : i === pays.length - 1 ? feeLeft : Math.min(feeLeft, Math.round((v.feesMinor! * Number(p.amount_minor)) / total)); if (fee !== null) feeLeft! -= fee;
        await db.query(`UPDATE payments SET status = 'success', channel = $2, gateway_response = $3, provider_fees_minor = $4, paid_at = COALESCE($5::timestamptz, now()), payer = $6, verified_at = now(), updated_at = now() WHERE id = $1`, [p.id, v.channel, v.gatewayResponse, fee, v.paidAt, v.payer ?? null]);
        if (UNPAID.includes(o.status)) {
          await transition(db, o, 'paid', actor, 'payment_confirmed', `Payment verified with Paystack: part of the list ${reference} (${formatGhs(total)} for ${pays.length} orders)`, { source, provider_reference: reference }, 'paid_at = now()');
          if (matches) await enqueue('fulfil', { orderId: o.id }, { uniqueKey: `fulfil:${o.id}` }, db);
          else await transition(db, o, 'needs_review', { type: 'system' }, 'review_required', 'Paid amount does not match the total of the list. Check before delivering.');
        } else {
          await db.query(`INSERT INTO refunds (order_id, payment_id, amount_minor, reason, status, requested_by_type) VALUES ($1,$2,$3,$4,'requested','admin') ON CONFLICT DO NOTHING`, [o.id, p.id, p.amount_minor, `Duplicate payment ${reference} — order was already paid`]);
          await addEvent(db, o.id, 'duplicate_payment', `The list ${reference} was paid too, but this order was already paid. A refund request was created for review.`, actor, { source });
          alertAdmins('Duplicate payment received', `Order ${o.reference} was already paid when the list ${reference} was paid.`);
        }
      }
      if (!matches) { alertAdmins('Payment amount mismatch', `List ${reference}: verified ${v.amountMinor} vs expected ${total}`); return 'amount_mismatch'; }
      return 'confirmed';
    }
    const bad = v.found && (v.status === 'failed' || v.status === 'reversed' || (v.status === 'abandoned' && age > 120)) ? v.status : !v.found && age > 180 ? 'abandoned' : null;
    if (bad) {
      await db.query(`UPDATE payment_groups SET status = $2, gateway_response = $3, verified_at = now() WHERE id = $1`, [g.id, bad, v.gatewayResponse]);
      await db.query(`UPDATE payments SET status = $2, gateway_response = $3, verified_at = now(), updated_at = now() WHERE group_id = $1 AND status = 'initialized'`, [g.id, bad, v.gatewayResponse]);
      await db.query('UPDATE payments SET verified_at = now() WHERE group_id = $1', [g.id]);
      if (bad === 'failed') for (const o of orders) if (o.status === 'pending_payment') await transition(db, o, 'payment_failed', actor, 'payment_failed', `Payment was not completed: ${v.gatewayResponse || 'declined'}`);
      return 'payment_' + bad;
    }
    await db.query('UPDATE payment_groups SET verified_at = now() WHERE id = $1', [g.id]); await db.query('UPDATE payments SET verified_at = now() WHERE group_id = $1', [g.id]);
    return 'still_pending';
  });
}

export async function getGroup(slug: string, reference: string, token: string) {
  if (!isGroupReference(reference) || !safeEqual(token, accessToken('group', reference))) throw notFound('List not found');
  let g = await one('SELECT * FROM payment_groups WHERE reference = $1 AND store_slug = $2', [reference, slug]); if (!g) throw notFound('List not found');
  if (g.status !== 'success' && (!g.verified_at || Date.now() - new Date(g.verified_at).getTime() > 6_000)) { try { await confirmGroup(reference, 'verify'); } catch (e) { log.warn('verify list on view failed', { err: e }); } g = (await one('SELECT * FROM payment_groups WHERE id = $1', [g.id]))!; }
  const orders = await q(`SELECT o.reference, o.status, o.recipient_phone, o.network_code, o.total_minor, o.product_snapshot->>'name' AS product FROM payments p JOIN orders o ON o.id = p.order_id WHERE p.group_id = $1 ORDER BY p.id`, [g.id]);
  return { list: present(g), orders: orders.map((o) => { const s = customerStatus(o.status); return { reference: o.reference, token: accessToken('order', o.reference), phone: o.recipient_phone, network: o.network_code, product: o.product, totalMinor: Number(o.total_minor), status: s.status, statusLabel: s.label }; }) };
}
