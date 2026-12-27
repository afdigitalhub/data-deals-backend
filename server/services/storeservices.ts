// AFA registration, Result checkers and MTN MashUp bought on a store link: the visitor pays with MoMo or card
// (never the store owner's wallet), the store owner's own markup is added to the price and earned when delivered.
import { isNoEmail, noEmailFor } from '../lib/util.js';
import { config, paymentsMode } from '../config.js';
import { one, q, tx } from '../db/pool.js';
import { accessToken, humanCode } from '../lib/crypto.js';
import { HttpError, notFound } from '../http/core.js';
import { log } from '../lib/log.js';
import { paymentProvider, PaymentUnavailable } from '../payments/provider.js';
import { datamartMashupBuy, datasikaAfaRegister, datasikaBuyChecker } from '../suppliers/adapters.js';
import { alertAdmins } from './notify.js';
import { agentBySlug } from './agents.js';
import { getSetting } from './settings.js';
import { present, servicesCatalog, settle, supplierFor, type Kind } from './serviceorders.js';

export const SERVICE_PAY_PREFIX = 'SP';
export const isServicePayReference = (ref: string) => ref.startsWith(SERVICE_PAY_PREFIX) && !ref.startsWith('SPIN');
export const SERVICES = ['afa', 'checker', 'mashup'] as const;
export type StoreService = (typeof SERVICES)[number];
const MAX_MARKUP_MINOR = 100_000;

export async function storeMarkups(agentId: number): Promise<Record<StoreService, number>> {
  const rows = await q<{ service: StoreService; markup_minor: string }>('SELECT service, markup_minor FROM agent_service_prices WHERE agent_id = $1', [agentId]);
  const out: Record<StoreService, number> = { afa: 0, checker: 0, mashup: 0 };
  for (const r of rows) out[r.service] = Number(r.markup_minor);
  return out;
}

export async function saveStoreMarkups(agentId: number, m: Partial<Record<StoreService, number>>) {
  for (const k of SERVICES) {
    const v = m[k];
    if (v === undefined) continue;
    if (!Number.isInteger(v) || v < 0 || v > MAX_MARKUP_MINOR) throw new HttpError(400, 'Enter an amount between GHS 0 and GHS 1,000', 'bad_markup', { [`${k}_minor`]: 'Between GHS 0 and GHS 1,000' });
    await q(`INSERT INTO agent_service_prices (agent_id, service, markup_minor) VALUES ($1,$2,$3) ON CONFLICT (agent_id, service) DO UPDATE SET markup_minor = EXCLUDED.markup_minor, updated_at = now()`, [agentId, k, v]);
  }
  return storeMarkups(agentId);
}

async function openStore(slug: string) {
  const a = await agentBySlug(String(slug).toLowerCase());
  if (!a || a.status !== 'active') throw notFound('This store does not exist');
  if ((a as any).store_open === false) throw new HttpError(503, 'This store is closed right now.', 'store_closed');
  return a;
}

/** What a visitor of the store sees: every price already includes the platform price and the store's own markup. */
export async function storeServicesCatalog(slug: string) {
  const a = await openStore(slug);
  const m = await storeMarkups(Number(a.id));
  const c = await servicesCatalog();
  return {
    checker: { available: c.checker.available, reason: c.checker.reason, items: c.checker.items.map((i: any) => ({ id: i.id, name: i.name, priceMinor: i.priceMinor + m.checker })) },
    afa: { available: c.afa.available, reason: c.afa.reason, priceMinor: c.afa.priceMinor + m.afa, regions: c.afa.regions },
    mashup: { available: c.mashup.available, reason: c.mashup.reason, items: c.mashup.items.map((i: any) => ({ comboCost: i.comboCost, title: i.title, mb: i.mb, onnetMins: i.onnetMins, offnetMins: i.offnetMins, sms: i.sms, validityDays: i.validityDays, priceMinor: i.priceMinor + m.mashup })) },
  };
}

export type StoreBuy =
  | { kind: 'checker'; checkerId: string; quantity: number; phone: string | null }
  | { kind: 'afa'; fullName: string; phone: string; idNumber: string; dob: string; region: string; town: string; occupation: string }
  | { kind: 'mashup'; comboCost: number; phone: string };

/** Creates the order (not paid yet) with the price worked out here, and opens the payment. */
export async function startStoreService(slug: string, b: StoreBuy, emailIn: string | null | undefined, contactPhone: string | null) {
  const maintenance = await getSetting('maintenance');
  if (maintenance?.enabled) throw new HttpError(503, maintenance.message || 'Payments are paused for maintenance', 'maintenance');
  const a = await openStore(slug);
  const m = await storeMarkups(Number(a.id));
  const cat = await servicesCatalog();
  let title: string, qty = 1, base: number, markup: number, input: Record<string, unknown>, pending: Record<string, unknown>;
  if (b.kind === 'checker') {
    if (!cat.checker.available) throw new HttpError(503, cat.checker.reason || 'Result checkers are not available right now', 'service_off');
    const item = cat.checker.items.find((i: any) => i.id === b.checkerId);
    if (!item) throw notFound('That checker is not on sale right now');
    title = item.name; qty = b.quantity; base = item.priceMinor * qty; markup = m.checker * qty;
    input = { checker_id: item.id, phone: b.phone ?? null }; pending = { ...input };
  } else if (b.kind === 'afa') {
    if (!cat.afa.available) throw new HttpError(503, cat.afa.reason || 'AFA registration is not available right now', 'service_off');
    title = 'MTN AFA registration'; base = cat.afa.priceMinor; markup = m.afa;
    input = { full_name: b.fullName, phone: b.phone, region: b.region, town: b.town, id_last4: b.idNumber.slice(-4) };
    pending = { fullName: b.fullName, phone: b.phone, idNumber: b.idNumber, dob: b.dob, region: b.region, town: b.town, occupation: b.occupation };
  } else {
    if (!cat.mashup.available) throw new HttpError(503, cat.mashup.reason || 'MTN MashUp is not available right now', 'service_off');
    const item = cat.mashup.items.find((i: any) => i.comboCost === b.comboCost);
    if (!item) throw notFound('That MashUp package is not on sale right now');
    title = item.title; base = item.priceMinor; markup = m.mashup;
    input = { phone: b.phone, combo_cost: item.comboCost, mb: item.mb, onnet_mins: item.onnetMins, offnet_mins: item.offnetMins, sms: item.sms, validity_days: item.validityDays }; pending = { phone: b.phone, comboCost: item.comboCost };
  }
  const sup = await supplierFor(b.kind as Kind);
  if (!sup) throw new HttpError(503, 'This service is being connected. Please check back soon.', 'service_off');
  const provider = paymentProvider();
  if (!provider) throw new HttpError(503, 'Online payments are not switched on yet. Please check back soon.', 'payments_unavailable');
  const total = base + markup;
  const reference = `SV${humanCode(8)}`;
  // No email is asked for: a private placeholder stands in (Paystack needs one) and no mail is ever sent to it.
  const email = emailIn || noEmailFor(contactPhone ?? (b as any).phone ?? reference);
  const o = (await one<any>(`INSERT INTO service_orders (reference, user_id, kind, title, quantity, price_minor, input, supplier_id, status, store_agent_id, guest_email, guest_phone, base_price_minor, markup_minor, pending_input)
    VALUES ($1,NULL,$2,$3,$4,$5,$6,$7,'awaiting_payment',$8,$9,$10,$11,$12,$13) RETURNING *`,
    [reference, b.kind, title, qty, total, input, sup.id, a.id, email, contactPhone ?? (b as any).phone ?? null, base, markup, pending]))!;
  const token = accessToken('service', reference);
  const pay = await startServicePayment(o, token, slug);
  return { reference, token, authorizationUrl: pay.authorizationUrl, priceMinor: total };
}

async function startServicePayment(o: any, token: string, slug: string) {
  const provider = paymentProvider();
  if (!provider) throw new HttpError(503, 'Online payments are not switched on yet.', 'payments_unavailable');
  const n = (await one<{ n: number }>('SELECT count(*)::int AS n FROM service_payments WHERE service_order_id = $1', [o.id]))!.n + 1;
  const reference = `${SERVICE_PAY_PREFIX}${o.reference.slice(2)}${n}`;
  const row = (await one<any>(`INSERT INTO service_payments (service_order_id, reference, provider, amount_minor, is_test) VALUES ($1,$2,$3,$4,$5) RETURNING *`, [o.id, reference, provider.name, o.price_minor, paymentsMode() !== 'live']))!;
  const back = `${config.publicBaseUrl}/service/${o.reference}?t=${token}&store=${encodeURIComponent(slug)}`;
  try {
    const init = await provider.initialize({ reference, amountMinor: Number(o.price_minor), email: o.guest_email, callbackUrl: back, metadata: { purpose: 'store_service', service_order: o.reference, cancel_action: back } });
    await q('UPDATE service_payments SET authorization_url = $2, updated_at = now() WHERE id = $1', [row.id, init.authorizationUrl]);
    return { authorizationUrl: init.authorizationUrl, reference };
  } catch (e) {
    await q(`UPDATE service_payments SET status = 'failed', gateway_response = $2, updated_at = now() WHERE id = $1`, [row.id, e instanceof Error ? e.message.slice(0, 300) : 'init failed']);
    await q(`UPDATE service_orders SET status = 'payment_failed', updated_at = now() WHERE id = $1 AND status = 'awaiting_payment'`, [o.id]);
    if (e instanceof PaymentUnavailable) throw new HttpError(502, 'We could not reach the payment provider. Please try again in a moment.', 'payment_init_failed');
    throw e;
  }
}

async function ownedByToken(reference: string, token: string) {
  const ref = reference.toUpperCase();
  if (!token || token !== accessToken('service', ref)) throw notFound('Order not found');
  const o = await one<any>('SELECT * FROM service_orders WHERE reference = $1 AND user_id IS NULL', [ref]);
  if (!o) throw notFound('Order not found');
  return o;
}

/** The visitor's order page. Also asks the payment provider about an unpaid order, so it works even if the webhook is late. */
export async function storeOrderView(reference: string, token: string) {
  let o = await ownedByToken(reference, token);
  if (o.status === 'awaiting_payment') {
    const pays = await q<any>(`SELECT reference FROM service_payments WHERE service_order_id = $1 AND status = 'initialized' ORDER BY id DESC`, [o.id]);
    for (const p of pays) { try { await confirmServicePayment(p.reference, 'verify'); } catch (e) { log.warn('service verify on view failed', { err: e }); } }
    o = (await one<any>('SELECT * FROM service_orders WHERE id = $1', [o.id]))!;
  }
  const store = o.store_agent_id ? await one<any>('SELECT slug, store_name FROM agents WHERE id = $1', [o.store_agent_id]) : null;
  return { ...present(o), store: store ? { slug: store.slug, name: store.store_name } : null };
}

/** Pay again for an order that is still unpaid (the first try was cancelled or failed). */
export async function storeOrderPayAgain(reference: string, token: string) {
  const o = await ownedByToken(reference, token);
  const pays = await q<any>(`SELECT reference FROM service_payments WHERE service_order_id = $1 AND status = 'initialized'`, [o.id]);
  for (const p of pays) await confirmServicePayment(p.reference, 'verify');
  const fresh = (await one<any>('SELECT * FROM service_orders WHERE id = $1', [o.id]))!;
  if (!['awaiting_payment', 'payment_failed'].includes(fresh.status)) return { status: fresh.status, authorizationUrl: null };
  const store = await one<any>('SELECT slug FROM agents WHERE id = $1', [fresh.store_agent_id]);
  // An unpaid AFA form whose Ghana Card details were removed cannot be paid any more: there is nothing left to send.
  const again = await one<any>(`UPDATE service_orders SET status = 'awaiting_payment', updated_at = now() WHERE id = $1 AND (kind <> 'afa' OR pending_input IS NOT NULL) RETURNING id`, [fresh.id]);
  if (!again) throw new HttpError(409, 'This form was not paid in time, so we removed the details for your safety. Please fill the form again.', 'form_expired');
  const pay = await startServicePayment(fresh, token, store?.slug || '');
  return { status: 'awaiting_payment', authorizationUrl: pay.authorizationUrl };
}

/** Confirms a store-link payment with the provider's own API (never the browser) and starts the order exactly once. */
export async function confirmServicePayment(providerRef: string, source: 'webhook' | 'verify' | 'reconcile' | 'admin'): Promise<string> {
  const provider = paymentProvider();
  if (!provider) return 'payments_not_configured';
  const pay = await one<any>('SELECT * FROM service_payments WHERE reference = $1', [providerRef]);
  if (!pay) return 'unknown_reference';
  if (pay.status === 'success') return 'already_confirmed';
  const v = await provider.verify(providerRef);
  let start: number | null = null;
  const outcome = await tx(async (db) => {
    const p = (await one<any>('SELECT * FROM service_payments WHERE id = $1 FOR UPDATE', [pay.id], db))!;
    if (p.status === 'success') return 'already_confirmed';
    const order = (await one<any>('SELECT * FROM service_orders WHERE id = $1 FOR UPDATE', [p.service_order_id], db))!;
    if (v.found && v.status === 'success') {
      const matches = v.amountMinor === Number(p.amount_minor) && (v.currency || '').toUpperCase() === p.currency;
      if (!matches) {
        await db.query(`UPDATE service_payments SET status = 'needs_review', channel = $2, gateway_response = $3, verified_at = now(), updated_at = now() WHERE id = $1`, [p.id, v.channel, `Paid ${v.currency} ${v.amountMinor}, expected ${p.amount_minor}`]);
        return 'amount_mismatch';
      }
      await db.query(`UPDATE service_payments SET status = 'success', channel = $2, gateway_response = $3, paid_at = COALESCE($4::timestamptz, now()), verified_at = now(), updated_at = now() WHERE id = $1`, [p.id, v.channel, v.gatewayResponse, v.paidAt]);
      if (['awaiting_payment', 'payment_failed'].includes(order.status)) {
        await db.query(`UPDATE service_orders SET status = 'sending', updated_at = now() WHERE id = $1`, [order.id]);
        start = Number(order.id);
        return 'confirmed';
      }
      // A second payment for an order that is already paid: flag it, an admin refunds the extra one.
      await db.query(`UPDATE service_payments SET status = 'needs_review' WHERE id = $1`, [p.id]);
      return 'duplicate_payment';
    }
    const ageMin = (Date.now() - new Date(p.created_at).getTime()) / 60000;
    if (v.found && (v.status === 'failed' || v.status === 'reversed' || (v.status === 'abandoned' && ageMin > 120))) {
      const st = v.status === 'reversed' ? 'reversed' : v.status === 'abandoned' ? 'abandoned' : 'failed';
      await db.query(`UPDATE service_payments SET status = $2, gateway_response = $3, verified_at = now(), updated_at = now() WHERE id = $1 AND status = 'initialized'`, [p.id, st, v.gatewayResponse]);
      const open = await one<any>(`SELECT 1 AS x FROM service_payments WHERE service_order_id = $1 AND status IN ('initialized','success','needs_review')`, [order.id], db);
      if (!open && order.status === 'awaiting_payment') await db.query(`UPDATE service_orders SET status = 'payment_failed', updated_at = now() WHERE id = $1`, [order.id]);
      return 'payment_' + st;
    }
    if (!v.found && ageMin > 180) {
      await db.query(`UPDATE service_payments SET status = 'abandoned', verified_at = now(), updated_at = now() WHERE id = $1 AND status = 'initialized'`, [p.id]);
      const open = await one<any>(`SELECT 1 AS x FROM service_payments WHERE service_order_id = $1 AND status IN ('initialized','success','needs_review')`, [order.id], db);
      if (!open && order.status === 'awaiting_payment') await db.query(`UPDATE service_orders SET status = 'payment_failed', updated_at = now() WHERE id = $1`, [order.id]);
      return 'payment_abandoned';
    }
    await db.query('UPDATE service_payments SET verified_at = now() WHERE id = $1', [p.id]);
    return 'still_pending';
  });
  if (outcome === 'amount_mismatch') alertAdmins('Payment amount mismatch', `Store service payment ${providerRef}: the amount paid differs from the price. The order was NOT started.`).catch(() => {});
  if (outcome === 'duplicate_payment') alertAdmins('Duplicate payment received', `Store service payment ${providerRef} came after the order was already paid. Refund the extra payment.`).catch(() => {});
  if (start !== null) await runSupplier(start);
  return outcome;
}

/** Calls the supplier for a paid order, once (the caller moved it to "sending" in its own transaction). */
async function runSupplier(orderId: number) {
  const o = await one<any>('SELECT o.*, s.adapter FROM service_orders o JOIN suppliers s ON s.id = o.supplier_id WHERE o.id = $1', [orderId]);
  if (!o || o.status !== 'sending') return;
  if (!o.pending_input) {
    // Paid after an unpaid AFA form was cleaned: never lose it. An admin asks for the details again or refunds.
    await q(`UPDATE service_orders SET status = 'unverified', note = $2, updated_at = now() WHERE id = $1 AND status = 'sending'`, [orderId, 'Paid late, after the Ghana Card details were removed. Ask the customer to fill the form again and refund this one.']);
    alertAdmins('Late AFA payment', `Order ${o.reference} was paid after its details were removed. Refund it from Checkers & AFA.`).catch(() => {});
    return;
  }
  const inp = o.pending_input;
  try {
    let r: any;
    if (o.kind === 'checker') r = await datasikaBuyChecker(o.adapter, o.reference, { checkerId: inp.checker_id, quantity: o.quantity, phone: inp.phone ?? null, email: isNoEmail(o.guest_email) ? null : o.guest_email });
    else if (o.kind === 'afa') r = await datasikaAfaRegister(o.adapter, o.reference, inp);
    else r = await datamartMashupBuy(o.adapter, o.reference, { phone: inp.phone, comboCost: inp.comboCost });
    await settle(orderId, r);
  } catch (e) {
    log.error('store service supplier call failed', { orderId, err: e });
    await settle(orderId, { outcome: 'unknown', message: e instanceof Error ? e.message : 'supplier call failed' });
  }
  // The supplier has answered (or an admin will check it): the details are no longer needed here.
  await q(`UPDATE service_orders SET pending_input = NULL WHERE id = $1 AND status IN ('delivered','failed','sending')`, [orderId]);
}

/** Every minute: ask the provider about unpaid store-link payments (covers a missed webhook or a closed browser). */
export async function reconcileServicePayments() {
  const stale = await q<any>(`SELECT reference FROM service_payments WHERE status = 'initialized' AND created_at < now() - interval '1 minute' AND created_at > now() - interval '3 days' AND (verified_at IS NULL OR verified_at < now() - interval '2 minutes') ORDER BY id LIMIT 50`);
  for (const p of stale) { try { await confirmServicePayment(p.reference, 'reconcile'); } catch (e) { log.warn('service payment reconcile failed', { ref: p.reference, err: e }); } }
}

export const UNPAID_AFA_HOURS = 24;
/** An AFA form that was never paid: the Ghana Card number, date of birth and occupation are removed after 24 hours. The name and phone stay, so the owner still sees it. */
export async function clearUnpaidAfa(): Promise<number> {
  const done = await q(`UPDATE service_orders o SET pending_input = NULL, note = COALESCE(note, 'Not paid. Ghana Card details removed.')
    WHERE o.kind = 'afa' AND o.pending_input IS NOT NULL AND o.status = 'payment_failed' AND o.updated_at < now() - make_interval(hours => $1)
      AND NOT EXISTS (SELECT 1 FROM service_payments p WHERE p.service_order_id = o.id AND p.status IN ('initialized','success','needs_review')) RETURNING o.id`, [UNPAID_AFA_HOURS]);
  if (done.length) log.info('unpaid AFA details removed', { count: done.length });
  return done.length;
}
