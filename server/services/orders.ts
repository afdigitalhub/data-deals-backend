import { type RefundState } from './status.js';
import { smsProvider } from './sms.js';
import { config, paymentsMode } from '../config.js';
import { can } from '../auth/sessions.js';
import { one, pool, q, tx, isUniqueViolation, type Queryable } from '../db/pool.js';
import { accessToken, humanCode, sha256 } from '../lib/crypto.js';
import { log } from '../lib/log.js';
import { bpsOf, formatGhs, noEmailFor } from '../lib/util.js';
import { HttpError, conflict, notFound, type Ctx } from '../http/core.js';
import { paymentProvider, PaymentUnavailable } from '../payments/provider.js';
import { adapterFor, isAdapterReady, type DeliveryRequest, type DeliveryResult } from '../suppliers/adapters.js';
import { enqueue, registerJob } from './jobs.js';
import { alertAdmins, notify, sendEmail } from './notify.js';
import { queueUserPush, scheduleDailyPush } from './push.js';
import { fillMissingCosts } from './costs.js';
import { LINE_NAME, lineOf } from './express.js';
import { scheduleEndOfDayReport, scheduleOwnerReport } from './report.js';
import { getSetting } from './settings.js';
import { audit } from './audit.js';
import { pollServiceOrders, servicesCatalog } from './serviceorders.js';
import { TRIAL_MAX_MB, TRIAL_WARNING, trialEnabled, UNVERIFIED_BLOCK_TEXT, UNVERIFIED_PENDING_TEXT, PAY_WAIT_MS, checkNumber, numberBlocked, numberState, recordBlockedNumber, supplierUnverified } from './numbers.js';
import { creditRefund, debitForOrder, reconcileDeposits } from './wallet.js';
import { clearUnpaidAfa, reconcileServicePayments } from './storeservices.js';
import { agentBySlug, agentByUser, creditStoreProfit, normalizeCode, promoUses, reconcileFeePayments, reverseStoreProfit, storeQuote, agentRenewalReminders } from './agents.js';
import { availablePhoneCredits, reservePhoneCredit, voidSpinFromOrder } from './orderspin.js';
import { linkForOrder } from './refgift.js';
import { sentByHand } from './repeats.js';
import { availableInviteCredits, platformPromo, releaseInviteCredit, rewardDiscountBps, rewardsOnDelivered, rewardsOnRefund } from './rewards.js';
export { customerStatus, customerTimeline } from './status.js';
export { clearEtaCache } from './eta.js';

export type OrderStatus = 'pending_payment' | 'payment_failed' | 'expired' | 'paid' | 'queued' | 'processing' | 'successful' | 'failed' | 'needs_review' | 'refund_pending' | 'refunded';

// Every status change must be listed here; anything else is rejected.
const ALLOWED: Record<OrderStatus, OrderStatus[]> = {
  pending_payment: ['paid', 'payment_failed', 'expired'],
  payment_failed: ['paid', 'pending_payment', 'expired'],
  expired: ['paid'],
  paid: ['queued', 'processing', 'needs_review'],
  queued: ['processing', 'successful', 'failed', 'needs_review'],
  processing: ['successful', 'failed', 'needs_review', 'queued'],
  // Back to the queue or to Sending only by an admin (hold list / order control).
  needs_review: ['successful', 'failed', 'queued', 'processing'],
  failed: ['queued', 'successful', 'refund_pending'],
  refund_pending: ['refunded', 'failed'],
  successful: [],
  refunded: [],
};

export const STATUS_LABEL: Record<OrderStatus, string> = {
  pending_payment: 'Awaiting payment', payment_failed: 'Payment failed', expired: 'Not paid', paid: 'Paid',
  queued: 'Queued for delivery', processing: 'Delivering', successful: 'Delivered', failed: 'Delivery failed',
  needs_review: 'Being checked', refund_pending: 'Refund in progress', refunded: 'Refunded',
};

type Actor = { type: 'system' | 'customer' | 'admin' | 'supplier' | 'payment_provider'; userId?: number | null };

export async function transition(db: Queryable, order: { id: number; status: OrderStatus }, to: OrderStatus, actor: Actor, eventType: string, message: string, data?: unknown, extraSet = '', extraParams: unknown[] = []) {
  if (!ALLOWED[order.status].includes(to)) throw new HttpError(409, `Order cannot move from "${STATUS_LABEL[order.status]}" to "${STATUS_LABEL[to]}"`, 'invalid_transition');
  const params = [order.id, to, order.status, ...extraParams];
  const res = await db.query(`UPDATE orders SET status = $2, updated_at = now()${extraSet ? ', ' + extraSet : ''} WHERE id = $1 AND status = $3 RETURNING id`, params);
  if (!res.rowCount) throw new HttpError(409, 'Order was updated by someone else. Refresh and try again.', 'stale');
  await addEvent(db, order.id, eventType, message, actor, data, order.status, to);
  order.status = to;
  if (to === 'needs_review' || to === 'failed') await recordAttention(db, order.id, to === 'failed' ? 'delivery failed' : 'needs attention').catch(() => {});
  if (to === 'paid') await notifyOrderPlaced(db, order.id).catch((e) => log.warn('order placed notice failed', { err: e }));
  // Money is going back: any unused Spin & win prize this order won is voided.
  if (to === 'refund_pending' || to === 'refunded') await voidSpinFromOrder(db, order);
}

/** The order is paid: tell the customer it is placed, and the store owner (agent or reseller) that they have a new sale. */
async function notifyOrderPlaced(db: Queryable, orderId: number) {
  const o = await one('SELECT * FROM orders WHERE id = $1', [orderId], db);
  if (!o) return;
  const what = `${o.product_snapshot?.name ?? 'Order'} to ${o.recipient_phone}`;
  await notify({ userId: o.user_id, email: null, orderId: o.id, type: 'order_placed', title: `Order received: ${what}`, body: `We got your payment of ${formatGhs(o.total_minor)}. We are sending it now. Reference: ${o.reference}` }, db);
  if (o.via_store && o.agent_id) {
    const ag = await one('SELECT user_id FROM agents WHERE id = $1', [o.agent_id], db);
    if (ag && Number(ag.user_id) !== Number(o.user_id)) {
      const title = `New order: ${what}`;
      const body = `A customer paid ${formatGhs(o.total_minor)} in your store. Reference: ${o.reference}`;
      await notify({ userId: Number(ag.user_id), type: 'store_order', title, body }, db);
      await queueUserPush([Number(ag.user_id)], { title: '🛒 ' + title, body, url: '/agent/orders', tag: `store-order-${o.reference}` }, `push-store-placed:${o.id}`);
    }
  }
}

/** The order was delivered: tell the store owner (and the agent above a reseller) what they earned. */
async function notifyStoreDelivered(db: Queryable, o: any) {
  if (!o.via_store || !o.agent_id) return;
  const what = `${o.product_snapshot?.name ?? 'Order'} to ${o.recipient_phone}`;
  const tell = async (agentId: number, profit: number, who: string) => {
    const ag = await one('SELECT user_id FROM agents WHERE id = $1', [agentId], db);
    if (!ag || Number(ag.user_id) === Number(o.user_id)) return;
    const title = `Delivered: ${what}`;
    const body = profit > 0 ? `${who} Delivered. You earned ${formatGhs(profit)}. Reference: ${o.reference}` : `${who} Delivered. Reference: ${o.reference}`;
    await notify({ userId: Number(ag.user_id), type: 'store_delivered', title, body }, db);
    await queueUserPush([Number(ag.user_id)], { title: '✅ ' + title, body, url: '/agent/orders', tag: `store-delivered-${o.reference}` }, `push-store-delivered:${o.id}:${agentId}`);
  };
  await tell(Number(o.agent_id), Number(o.agent_profit_minor) || 0, 'A sale in your store.');
  if (o.parent_agent_id) await tell(Number(o.parent_agent_id), Number(o.parent_profit_minor) || 0, 'A sale by one of your resellers.');
}

export async function addEvent(db: Queryable, orderId: number, eventType: string, message: string, actor: Actor, data?: unknown, from?: string | null, to?: string | null) {
  await db.query(`INSERT INTO order_events (order_id, event_type, from_status, to_status, message, actor_type, actor_user_id, data) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [orderId, eventType, from ?? null, to ?? null, message, actor.type, actor.userId ?? null, data ?? null]);
}

/**
 * The facts needed to cross-check an order with Paystack and the supplier: Paystack reference, amount, the time Paystack
 * says it was paid, when the customer placed it, the bundle size and each supplier request. Read straight from our records
 * (the payment fields are copied from Paystack's own verification), so it is accurate and never typed by hand.
 */
export async function orderRecord(orderId: number, db: Queryable = pool) {
  const o = await one('SELECT * FROM orders WHERE id = $1', [orderId], db);
  if (!o) return null;
  const pays = await q('SELECT provider_reference, status, amount_minor, channel, provider_fees_minor, paid_at, verified_at, gateway_response, created_at FROM payments WHERE order_id = $1 ORDER BY id', [orderId], db);
  const atts = await q(`SELECT a.attempt_no, a.request_id, a.supplier_reference, a.status, a.started_at, a.completed_at, a.error_message, s.name AS supplier FROM delivery_attempts a JOIN suppliers s ON s.id = a.supplier_id WHERE a.order_id = $1 ORDER BY a.attempt_no`, [orderId], db);
  const mb = Number(o.product_snapshot?.data_mb ?? 0);
  return {
    reference: o.reference, status: o.status, recipient: o.recipient_phone, network: o.network_code, bundle: o.product_snapshot?.name ?? null, gb: mb ? Math.round((mb / 1024) * 100) / 100 : null,
    amountMinor: Number(o.total_minor), placedAt: o.created_at, paidAt: o.paid_at, paymentSource: o.payment_source,
    paystack: pays.map((p: any) => ({ reference: p.provider_reference, status: p.status, amountMinor: Number(p.amount_minor), channel: p.channel, feesMinor: p.provider_fees_minor === null ? null : Number(p.provider_fees_minor), paidAt: p.paid_at, verifiedAt: p.verified_at, createdAt: p.created_at, gateway: p.gateway_response })),
    supplier: atts.map((a: any) => ({ attemptNo: a.attempt_no, supplier: a.supplier, requestId: a.request_id, supplierReference: a.supplier_reference, status: a.status, sentAt: a.started_at, finishedAt: a.completed_at, error: a.error_message })),
  };
}

async function recordAttention(db: Queryable, orderId: number, why: string) {
  const r = await orderRecord(orderId, db);
  if (!r) return;
  const pay = r.paystack.find((p: any) => p.status === 'success') ?? r.paystack[r.paystack.length - 1];
  const t = (d: any) => (d ? new Date(d).toISOString().replace('T', ' ').slice(0, 19) + ' UTC' : 'n/a');
  const msg = `Record to check: ${why}. ${r.paymentSource === 'wallet' ? 'Paid from wallet' : `Paystack ref ${pay?.reference ?? 'none'} (${pay?.status ?? 'no payment'}, GHS ${(Number(pay?.amountMinor ?? r.amountMinor) / 100).toFixed(2)}, paid ${t(pay?.paidAt ?? r.paidAt)})`}; placed ${t(r.placedAt)}; ${r.network} ${r.gb ?? '?'}GB to ${r.recipient}.`;
  await addEvent(db, orderId, 'attention_record', msg, { type: 'system' }, r);
}

// ---------- Pricing (server is the only source of truth) ----------
export interface Quote { productId: number; kind: 'data' | 'airtime'; network: string; name: string; faceValueMinor: number | null; priceMinor: number; feeMinor: number; totalMinor: number; expectedCostMinor: number | null; currency: string }

export async function quote(productId: number, amountMinor: number | undefined, db: Queryable = pool): Promise<{ quote: Quote; product: any }> {
  const product = await one(`SELECT p.*, n.is_active AS network_active, s.is_enabled AS supplier_on, s.adapter AS supplier_adapter FROM products p JOIN networks n ON n.code = p.network_code LEFT JOIN suppliers s ON s.id = p.supplier_id WHERE p.id = $1`, [productId], db);
  // MTN Express has its own status and is sold only while its supplier is on, because no other supplier can send it.
  const express = product?.status === 'express' && product.supplier_on && isAdapterReady(product.supplier_adapter);
  if (!product || !(product.status === 'live' || express) || !product.network_active) throw new HttpError(404, 'This product is not available right now', 'product_unavailable');
  if (product.sold_out) throw new HttpError(409, 'Sorry, this bundle is out of stock right now. Please choose another size.', 'out_of_stock');
  if (product.kind === 'data') {
    const fee = Number(product.fee_minor);
    return { product, quote: { productId: product.id, kind: 'data', network: product.network_code, name: product.name, faceValueMinor: null, priceMinor: product.price_minor, feeMinor: fee, totalMinor: product.price_minor + fee, expectedCostMinor: product.cost_minor, currency: product.currency } };
  }
  if (!Number.isInteger(amountMinor) || amountMinor! <= 0) throw new HttpError(400, 'Enter an airtime amount', 'amount_required');
  if (amountMinor! < product.airtime_min_minor || amountMinor! > product.airtime_max_minor) {
    throw new HttpError(400, `Airtime amount must be between ${formatGhs(product.airtime_min_minor)} and ${formatGhs(product.airtime_max_minor)}`, 'amount_out_of_range');
  }
  const fee = bpsOf(amountMinor!, product.airtime_fee_bps);
  const cost = product.airtime_cost_bps === null ? null : bpsOf(amountMinor!, product.airtime_cost_bps);
  return { product, quote: { productId: product.id, kind: 'airtime', network: product.network_code, name: product.name, faceValueMinor: amountMinor!, priceMinor: amountMinor!, feeMinor: fee, totalMinor: amountMinor! + fee, expectedCostMinor: cost, currency: product.currency } };
}

// ---------- Create order + start payment ----------
export type PayMethod = 'mobile_money' | 'card' | 'wallet';
export interface CreateOrderInput { giftCode?: string; idempotencyKey: string; productId: number; networkCode: string; recipientPhone: string; amountMinor?: number; email?: string; contactPhone?: string; referralCode?: string; paymentMethod?: PayMethod; storeSlug?: string; promoCode?: string; promoCodes?: string[]; inviteToken?: string; trialAccepted?: boolean; refundMomo?: string; /** Only makes the order: a list of orders shares one payment, started by paygroups.ts. */ noPayment?: boolean }

export interface PriceInput { productId: number; amountMinor?: number; storeSlug?: string; promoCodes?: string[]; recipientPhone?: string | null; contactPhone?: string | null; email?: string | null; inviteToken?: string }

/**
 * Works out what a purchase costs, in one place for the checkout preview and the order itself:
 * retail (or the store's price and store promo), then a platform promo code, then the "cheaper prices" referral
 * reward (main site only), then any invite-a-friend credit for the buyer's phone. Store and platform promo codes
 * only stack when the admin allows it. With lock=true (inside the order transaction) the promo and credit rows are locked.
 */
export async function priceOrder(ctx: Ctx, input: PriceInput, db?: Queryable, lock = false) {
  const { quote: qt, product } = await quote(input.productId, input.amountMinor, db);
  const codes = Array.from(new Set((input.promoCodes || []).map(normalizeCode).filter(Boolean)));
  let storeCode: string | undefined; const platformCodes: string[] = [];
  const storeAgent = input.storeSlug ? await agentBySlug(input.storeSlug, db) : null;
  for (const c of codes) {
    // A store's own codes, or (for a reseller's store) a code their agent made for the team.
    if (storeAgent && !storeCode && await one(`SELECT 1 FROM store_promos WHERE code = $2 AND ((agent_id = $1 AND audience = 'customers') OR (agent_id = $3 AND audience = 'subagents')) LIMIT 1`,
      [storeAgent.id, c, storeAgent.parent_agent_id ?? 0], db)) storeCode = c;
    else platformCodes.push(c);
  }
  // MTN Express has a small profit, so codes and discounts stay for the normal bundles. The customer keeps them.
  const express = product.category === 'express';
  if (express && platformCodes.length) throw new HttpError(400, `Promo codes do not work on ${LINE_NAME[lineOf(product)!]}. You can still use yours on a normal bundle.`, 'promo_express', { promo_code: `Promo codes do not work on ${LINE_NAME[lineOf(product)!]}` });
  if (platformCodes.length > 1) throw new HttpError(400, 'Use one promo code per order', 'promo_one');
  if (storeCode && platformCodes.length && !(await getSetting('rewards'))?.promos?.allow_stacking) throw new HttpError(409, 'Only one promo code can be used per order', 'promo_no_stacking', { promo_code: 'Only one promo code per order' });
  const store = input.storeSlug ? await storeQuote(input.storeSlug, input.productId, ctx.user?.id ?? null, db, storeCode) : null;
  if (store) { qt.priceMinor = store.totalMinor; qt.feeMinor = 0; qt.totalMinor = store.totalMinor; }
  let total = qt.totalMinor;
  const lines: { label: string; minor: number }[] = [];
  if (store?.discountMinor) lines.push({ label: `Store promo ${storeCode}`, minor: store.discountMinor });
  let platform: { promo: any; discountMinor: number } | null = null;
  if (platformCodes[0]) {
    platform = await platformPromo(platformCodes[0], { userId: ctx.user?.id ?? null, email: ctx.user?.email ?? input.email ?? null, productId: input.productId, network: qt.network, totalMinor: total, phones: [input.recipientPhone, input.contactPhone, ctx.user?.phone].filter(Boolean) as string[] }, db, lock);
    if (!platform) throw new HttpError(400, 'This promo code is not valid', 'promo_invalid', { promo_code: 'This promo code is not valid' });
    total -= platform.discountMinor;
    lines.push({ label: `Promo ${platform.promo.code}`, minor: platform.discountMinor });
  }
  const rewardBps = store || express ? 0 : await rewardDiscountBps(ctx.user?.id, db);
  const rewardDiscount = Math.min(bpsOf(total, rewardBps), total - 1);
  if (rewardDiscount > 0) { total -= rewardDiscount; lines.push({ label: 'Referral reward', minor: rewardDiscount }); }
  const phones = [input.recipientPhone, input.contactPhone, ctx.user?.phone].filter(Boolean) as string[];
  let credit: { id: number; minor: number } | null = null;
  const credits = express ? [] : await availableInviteCredits(phones, db);
  const inviteMin = Number((await getSetting('rewards'))?.invite?.min_order_minor ?? 0);
  if (credits[0] && total > 1 && total >= inviteMin) {
    if (lock) await one('SELECT id FROM invite_rewards WHERE id = $1 FOR UPDATE', [credits[0].id], db);
    credit = { id: Number(credits[0].id), minor: Math.min(Number(credits[0].amount_minor), total - 1) };
    total -= credit.minor;
    lines.push({ label: 'Invite credit', minor: credit.minor });
  }
  // Spin & win credit won by this phone (guests), used automatically on any store.
  let phoneCredit: { id: number; minor: number } | null = null;
  // Rewards on this phone (Spin & win, or a claimed code): an amount, a percent, or a free bundle (that bundle only).
  const pcs = (express ? [] : await availablePhoneCredits(phones, db)).filter((c: any) => c.kind !== 'bundle' || Number(c.product_id) === Number(input.productId));
  const pc = pcs.find((c: any) => c.kind === 'bundle') ?? pcs[0];
  if (pc && total > 1) {
    if (lock) await one('SELECT id FROM phone_credits WHERE id = $1 FOR UPDATE', [pc.id], db);
    const raw = pc.kind === 'percent' ? bpsOf(total, Number(pc.value_bps)) : pc.kind === 'bundle' ? total : Number(pc.amount_minor);
    phoneCredit = { id: Number(pc.id), minor: Math.max(0, Math.min(raw, total - 1)) };
    if (phoneCredit.minor > 0) {
      total -= phoneCredit.minor;
      lines.push({ label: pc.source === 'claim' ? `Code ${pc.code_label || 'reward'}` : 'Spin & win credit', minor: phoneCredit.minor });
    } else phoneCredit = null;
  }
  let inviteTokenId: number | null = null;
  if (input.inviteToken) {
    const t = await one('SELECT id, phone FROM invite_tokens WHERE token = $1', [input.inviteToken.toUpperCase()], db);
    if (t && !phones.includes(t.phone)) inviteTokenId = Number(t.id);
  }
  return { qt, product, store, platform, rewardDiscount, credit, phoneCredit, inviteTokenId, totalMinor: total, lines };
}

/**
 * One order at a time per number: a new order is refused while the last paid order for that number is still being delivered
 * (paid, queued, processing or needs checking). It frees up the moment that order is delivered, failed or refunded, or
 * after the limit set in Settings (up to 24 hours, so one stuck order cannot block a customer for ever). 0 = switched off.
 */
export async function openOrderForNumber(phone: string, db: Queryable = pool): Promise<{ reference: string; mins: number; gapMin: number } | null> {
  const limits = await getSetting('limits');
  const general = Number((limits as any)?.same_number_minutes ?? 0);
  // DataSika refuses a second order for a number while the first is still open, so there the rule is strict (until delivered, 24 hours at most).
  const sika = Number((limits as any)?.same_number_datasika_minutes ?? 1440);
  // DataMart: 15 minutes, then a new order for the same number is allowed.
  const mart = Number((limits as any)?.same_number_datamart_minutes ?? 15);
  if (!(general > 0) && !(sika > 0) && !(mart > 0)) return null;
  const busy = await one<{ ref: string; mins: number; w: number }>(`SELECT x.reference AS ref, x.w, ceil((x.w - extract(epoch FROM now() - COALESCE(x.paid_at, x.created_at)) / 60))::int AS mins FROM (
      SELECT o.reference, o.paid_at, o.created_at, o.id, CASE WHEN s.adapter LIKE 'datasika%' THEN $3::int WHEN s.adapter LIKE 'datamart%' THEN $4::int ELSE $2::int END AS w
      FROM orders o LEFT JOIN suppliers s ON s.id = o.supplier_id WHERE o.recipient_phone = $1 AND o.status IN ('paid','queued','processing','needs_review')) x
    WHERE x.w > 0 AND COALESCE(x.paid_at, x.created_at) > now() - make_interval(mins => x.w) ORDER BY x.w DESC, x.id DESC LIMIT 1`, [phone, general, sika, mart], db);
  return busy ? { reference: busy.ref, mins: Math.max(1, busy.mins), gapMin: busy.w } : null;
}
/** Paid orders for this number that are still not delivered, however old (2 weeks at most). Only used to warn before paying again. */
export async function stillWaiting(phone: string, db: Queryable = pool): Promise<{ count: number; since: string; busy: string | null } | null> {
  const r = await one<any>(`SELECT count(*)::int AS n, min(COALESCE(paid_at, created_at)) AS since FROM orders WHERE recipient_phone = $1 AND status IN ('paid','queued','processing','needs_review') AND COALESCE(paid_at, created_at) > now() - interval '14 days'`, [phone], db);
  if (!r || !Number(r.n)) return null;
  const b = await openOrderForNumber(phone, db);
  return { count: Number(r.n), since: new Date(r.since).toISOString(), busy: b ? numberBusyText(b) : null };
}
export function numberBusyText(b: { mins: number; gapMin: number }) {
  return b.gapMin >= 1440 ? 'The last order for this number is still being delivered. You can order again as soon as it is delivered.'
    : `The last order for this number is still being delivered. You can order again as soon as it is delivered, or in about ${b.mins} minute${b.mins === 1 ? '' : 's'}.`;
}
export async function assertNumberFree(phone: string, db: Queryable = pool) {
  const busy = await openOrderForNumber(phone, db);
  if (busy) throw new HttpError(409, numberBusyText(busy), 'same_number_recent');
}

const INSTANT_NO = 'This number cannot receive MTN Instant. Nothing was charged. Please buy the normal MTN bundle for it.';
const INSTANT_UNSURE = 'We could not check this number for MTN Instant right now, so we did not take your money. Check again, or buy the normal MTN bundle for it.';
/**
 * MTN Instant works only on some numbers, so money is taken only for a number that surely can: the supplier's check says yes, or it
 * received MTN Instant before. A no and a "not sure" both stop here, before payment, and point to the normal bundle of the same size.
 */
export async function instantNumber(p: { supplier_product_code: string | null; adapter: string | null; data_mb: number | null }, phone: string): Promise<'yes' | 'no' | 'unsure'> {
  const h = await one<any>(`SELECT max(t.started_at) FILTER (WHERE t.status = 'success') AS ok, max(t.started_at) FILTER (WHERE t.error_message ILIKE '%not eligible to buy MTN Instant%') AS no
    FROM delivery_attempts t JOIN orders o ON o.id = t.order_id JOIN products x ON x.id = o.product_id WHERE o.recipient_phone = $1 AND x.supplier_product_code = 'INSTANT' AND t.started_at > now() - interval '90 days'`, [phone]);
  const a = p.adapter ? adapterFor(p.adapter) : null; const says = a?.canReceive ? await a.canReceive({ requestId: 'check', kind: 'data', network: 'MTN', recipient: phone, productCode: p.supplier_product_code, dataMb: p.data_mb } as DeliveryRequest) : null;
  if (says !== null) return says ? 'yes' : 'no'; if (h?.no && (!h.ok || h.no > h.ok)) return 'no'; return h?.ok ? 'yes' : 'unsure';
}
export async function assertInstantNumber(productId: number, phone: string) {
  const p = await one<any>(`SELECT p.supplier_product_code, p.data_mb, s.adapter FROM products p LEFT JOIN suppliers s ON s.id = p.supplier_id WHERE p.id = $1 AND p.category = 'express' AND p.supplier_product_code = 'INSTANT'`, [productId]); if (!p) return;
  const can = await instantNumber(p, phone); if (can === 'yes') return;
  const msg = can === 'no' ? INSTANT_NO : INSTANT_UNSURE; const same = await one<any>(`SELECT id FROM products WHERE status = 'live' AND NOT sold_out AND kind = 'data' AND network_code = 'MTN' AND data_mb = $1 AND COALESCE(category, '') <> 'express' ORDER BY price_minor, id LIMIT 1`, [p.data_mb]);
  throw new HttpError(422, msg, 'instant_not_allowed', { recipient_phone: msg, ...(can === 'unsure' ? { again: '1' } : {}), ...(same ? { normal_product: String(same.id), normal_mb: String(p.data_mb) } : {}) });
}

export async function createOrder(ctx: Ctx, input: CreateOrderInput) {
  const maintenance = await getSetting('maintenance');
  if (maintenance?.enabled && !can(ctx.user, 'settings.manage')) throw new HttpError(503, maintenance.message || 'Purchases are paused for maintenance', 'maintenance');
  // Numbers the supplier says are not verified are not sold to (the owner can switch this off in Settings).
  const prod = await one('SELECT p.kind, p.category, p.supplier_product_code, s.adapter FROM products p LEFT JOIN suppliers s ON s.id = p.supplier_id WHERE p.id = $1', [input.productId]);
  if (prod?.category === 'express' && input.recipientPhone) await assertInstantNumber(input.productId, input.recipientPhone);
  const numChk = prod?.kind === 'data' && input.recipientPhone ? await checkNumber(input.recipientPhone, input.networkCode, PAY_WAIT_MS) : null;
  const numBlocked = numChk ? await numberBlocked(numChk) : false;
  // Every number the supplier calls unverified is saved for the admin, whether we stop the sale or let it through.
  if (numChk && supplierUnverified(numChk)) await recordBlockedNumber(input.recipientPhone!, input.networkCode, 'checkout', input.storeSlug, numBlocked, numberState(numChk));
  let trial: { accepted_at: string; refund_momo: string } | null = null;
  if (numBlocked) {
    const small = Number((await one('SELECT data_mb FROM products WHERE id = $1', [input.productId]))?.data_mb ?? 0);
    const canTry = !numChk?.pending && (await trialEnabled()) && small > 0 && small <= TRIAL_MAX_MB;
    if (!canTry) {
      const msg = numChk?.pending ? UNVERIFIED_PENDING_TEXT : UNVERIFIED_BLOCK_TEXT;
      throw new HttpError(422, msg, 'number_unverified', { recipient_phone: msg });
    }
    if (!input.trialAccepted || !input.refundMomo) throw new HttpError(422, TRIAL_WARNING, 'number_unverified_trial', { recipient_phone: TRIAL_WARNING });
    // One open trial per number: a second one waits until the first is delivered, failed or refunded.
    const open = await one(`SELECT reference FROM orders WHERE recipient_phone = $1 AND product_snapshot ? 'trial' AND status IN ('paid','queued','processing','needs_review') AND idempotency_key <> $2 LIMIT 1`, [input.recipientPhone, input.idempotencyKey]);
    if (open) throw new HttpError(409, 'A trial order for this number is still being delivered. Please wait until it is delivered.', 'trial_open');
    trial = { accepted_at: new Date().toISOString(), refund_momo: input.refundMomo };
  }
  // Agent store checkout offers Mobile Money only; a card request is turned into Mobile Money.
  if (input.storeSlug && input.paymentMethod === 'card') input = { ...input, paymentMethod: 'mobile_money' };
  const fromWallet = input.paymentMethod === 'wallet';
  if (fromWallet) {
    if (!ctx.user) throw new HttpError(401, 'Log in to pay from your wallet', 'unauthenticated');
    if (!(await getSetting('wallet'))?.enabled) throw new HttpError(503, 'Paying from the wallet is switched off right now. Please pay with Mobile Money.', 'wallet_disabled');
  } else if (!paymentProvider()) {
    throw new HttpError(503, 'Online payments are not switched on yet. Please check back soon.', 'payments_unavailable');
  }

  // Idempotent replay: same key returns the same order (never a second charge).
  const existing = await one('SELECT * FROM orders WHERE idempotency_key = $1', [input.idempotencyKey]);
  if (existing) return replayExisting(ctx, existing, input);

  // A guest does not have to give an email: a private placeholder stands in (Paystack needs one) and no mail is ever sent to it.
  const email = ctx.user ? ctx.user.email : input.email || noEmailFor(input.contactPhone ?? input.recipientPhone);

  const priceIn: PriceInput = { productId: input.productId, amountMinor: input.amountMinor, storeSlug: input.storeSlug, promoCodes: [...(input.promoCodes || []), ...(input.promoCode ? [input.promoCode] : [])],
    recipientPhone: input.recipientPhone, contactPhone: input.contactPhone ?? null, email, inviteToken: input.inviteToken };
  // First pass (no locks) for clear validation errors; the order transaction prices it again with locks.
  const first = await priceOrder(ctx, priceIn);
  const { qt, product, store } = first;
  if (qt.network !== input.networkCode) throw new HttpError(400, 'The selected product is for a different network', 'network_mismatch');

  const limits = await getSetting('limits');
  if (qt.totalMinor > limits.max_order_minor) throw new HttpError(400, `Orders above ${formatGhs(limits.max_order_minor)} are not allowed`, 'limit_exceeded');
  const recent = await one<{ n: number }>(`SELECT count(*)::int AS n FROM orders WHERE recipient_phone = $1 AND created_at > now() - interval '24 hours' AND status NOT IN ('pending_payment','expired','payment_failed')`, [input.recipientPhone]);
  if ((recent?.n ?? 0) >= limits.max_orders_per_recipient_per_day) throw new HttpError(429, 'This number has reached the daily purchase limit. Please try again tomorrow or contact support.', 'recipient_limit');

  await assertNumberFree(input.recipientPhone);

  let agent: { id: number; commission_bps: number | null } | undefined;
  const agentSettings = await getSetting('agents');
  if (input.referralCode && agentSettings?.enabled && !store) {
    agent = await one(`SELECT id, commission_bps FROM agents WHERE referral_code = $1 AND status = 'active' AND (user_id IS NULL OR user_id <> $2)`, [input.referralCode.toUpperCase(), ctx.user?.id ?? 0]);
  }
  const giftLink = input.storeSlug ? null : await linkForOrder(input.giftCode); // a friend's free data link (main site only)
  const commission = agent ? bpsOf(qt.priceMinor, agent.commission_bps ?? agentSettings.default_commission_bps) : 0;

  const snapshot = { name: product.name, kind: product.kind, network: product.network_code, data_mb: product.data_mb, validity_label: product.validity_label, category: product.category, ...(trial ? { trial } : {}) };
  let order: any;
  for (let i = 0; i < 5 && !order; i++) {
    const reference = `AIG${humanCode(7)}`;
    try {
      order = await tx(async (db) => {
        const pr = await priceOrder(ctx, priceIn, db, true);
        qt.totalMinor = pr.totalMinor;
        const o = await one(`INSERT INTO orders (reference, idempotency_key, access_token_hash, user_id, contact_email, contact_phone, recipient_phone, network_code, product_id, kind,
              product_snapshot, face_value_minor, price_minor, fee_minor, total_minor, expected_cost_minor, currency, agent_id, agent_commission_minor, is_test, client_ip)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21) RETURNING *`,
          [reference, input.idempotencyKey, sha256(accessToken('order', reference)), ctx.user?.id ?? null, email, input.contactPhone ?? ctx.user?.phone ?? null, input.recipientPhone,
            qt.network, qt.productId, qt.kind, snapshot, qt.faceValueMinor, qt.priceMinor, qt.feeMinor, qt.totalMinor, qt.expectedCostMinor, qt.currency,
            agent?.id ?? null, commission, paymentsMode() !== 'live', ctx.ip], db);
        await addEvent(db, o.id, 'created', `Order created for ${qt.name} to ${input.recipientPhone}`, { type: ctx.user ? 'customer' : 'system', userId: ctx.user?.id }, { total_minor: qt.totalMinor, discounts: pr.lines });
        if (giftLink) { await db.query('UPDATE orders SET gift_link_id = $2 WHERE id = $1', [o.id, giftLink]); o.gift_link_id = giftLink; }
        if (trial) await addEvent(db, o.id, 'trial_accepted', `Trial order for an unverified number. The customer accepted this warning: "${TRIAL_WARNING}" Refund Mobile Money number: ${trial.refund_momo}.`, { type: 'customer', userId: ctx.user?.id }, trial);
        if (pr.platform || pr.rewardDiscount || pr.credit || pr.inviteTokenId) {
          await db.query(`UPDATE orders SET platform_promo_id = $2, platform_discount_minor = $3, reward_discount_minor = $4, invite_credit_minor = $5, invite_token_id = $6 WHERE id = $1`,
            [o.id, pr.platform ? pr.platform.promo.id : null, pr.platform?.discountMinor ?? 0, pr.rewardDiscount, pr.credit?.minor ?? 0, pr.inviteTokenId]);
          Object.assign(o, { invite_token_id: pr.inviteTokenId, invite_credit_minor: pr.credit?.minor ?? 0 });
          if (pr.credit) {
            const r2 = await db.query(`UPDATE invite_rewards SET status = 'reserved', used_order_id = $2 WHERE id = $1 AND status = 'available'`, [pr.credit.id, o.id]);
            if (!r2.rowCount) throw new HttpError(409, 'Your invite credit was just used on another order. Please try again.', 'credit_used');
          }
        }
        if (pr.phoneCredit) {
          await reservePhoneCredit(db, pr.phoneCredit.id, Number(o.id));
          await db.query('UPDATE orders SET phone_credit_id = $2, phone_credit_minor = $3 WHERE id = $1', [o.id, pr.phoneCredit.id, pr.phoneCredit.minor]);
        }
        if (store) {
          if (store.promoId) {
            // Lock the promo so two buyers cannot both take its last use.
            await db.query('SELECT id FROM store_promos WHERE id = $1 FOR UPDATE', [store.promoId]);
            if (store.promoMaxUses !== null && (await promoUses(store.promoId, db)) >= store.promoMaxUses) throw new HttpError(409, 'This promo code has just been used up', 'promo_used_up');
          }
          await db.query(`UPDATE orders SET via_store = true, agent_id = $2, agent_cost_minor = $3, agent_profit_minor = $4, parent_agent_id = $5, parent_cost_minor = $6, parent_profit_minor = $7, promo_id = $8, discount_minor = $9 WHERE id = $1`,
            [o.id, store.agent.id, store.agentCostMinor, store.agentProfitMinor, store.parentAgentId, store.parentCostMinor, store.parentProfitMinor, store.promoId, store.discountMinor]);
          Object.assign(o, { via_store: true, agent_id: store.agent.id, agent_profit_minor: store.agentProfitMinor, parent_agent_id: store.parentAgentId, parent_profit_minor: store.parentProfitMinor });
          await addEvent(db, o.id, 'store_sale', `Sold through ${store.agent.store_name} (/store/${store.agent.slug})${store.ownPurchase ? ' (bought by the store owner)' : ''}`, { type: 'system' },
            { agent_profit_minor: store.agentProfitMinor, parent_profit_minor: store.parentProfitMinor });
        }
        if (fromWallet) {
          // Same transaction: if the balance is too low the whole order is rolled back, so nothing is left half-paid.
          const left = await debitForOrder(db, ctx.user!.id, o.id, qt.totalMinor, reference);
          await transition(db, o, 'paid', { type: 'customer', userId: ctx.user!.id }, 'payment_confirmed', `Paid ${formatGhs(qt.totalMinor)} from the customer's wallet`, { source: 'wallet', balance_after_minor: left }, "paid_at = now(), payment_source = 'wallet'");
          o.payment_source = 'wallet';
          await enqueue('fulfil', { orderId: o.id }, { uniqueKey: `fulfil:${o.id}` }, db);
        }
        return o;
      });
    } catch (e) {
      if (isUniqueViolation(e, 'orders_idempotency_key_key')) {
        const again = await one('SELECT * FROM orders WHERE idempotency_key = $1', [input.idempotencyKey]);
        return replayExisting(ctx, again, input);
      }
      if (!isUniqueViolation(e, 'orders_reference_key')) throw e;
    }
  }
  if (fromWallet || input.noPayment) return presentCheckout(order, null);
  const payment = await startPayment(order, input.paymentMethod as 'mobile_money' | 'card' | undefined);
  return presentCheckout(order, payment.authorization_url);
}

async function replayExisting(ctx: Ctx, existing: any, input: CreateOrderInput) {
  const same = existing.product_id === input.productId && existing.recipient_phone === input.recipientPhone &&
    (existing.kind === 'data' || existing.face_value_minor === input.amountMinor) && (existing.user_id ?? null) === (ctx.user?.id ?? null);
  if (!same) throw conflict('This checkout was already used for a different purchase. Please refresh the page.', 'idempotency_mismatch');
  if (existing.status === 'pending_payment' && existing.payment_source !== 'wallet' && !input.noPayment) {
    const pay = await one(`SELECT * FROM payments WHERE order_id = $1 AND status = 'initialized' ORDER BY id DESC LIMIT 1`, [existing.id]);
    const method = input.paymentMethod === 'wallet' ? undefined : input.paymentMethod;
    const url = pay?.authorization_url ?? (await startPayment(existing, method)).authorization_url;
    return presentCheckout(existing, url);
  }
  return presentCheckout(existing, null);
}

function presentCheckout(order: any, authorizationUrl: string | null) {
  return { reference: order.reference, accessToken: accessToken('order', order.reference), status: order.status, totalMinor: order.total_minor, authorizationUrl, isTest: order.is_test, paymentSource: order.payment_source ?? 'paystack' };
}

/** Initialises a payment attempt with the provider. The provider reference is unique per attempt. */
export async function startPayment(order: any, method?: 'mobile_money' | 'card') {
  const provider = paymentProvider();
  if (!provider) throw new HttpError(503, 'Online payments are not switched on yet.', 'payments_unavailable');
  const n = (await one<{ n: number }>('SELECT count(*)::int AS n FROM payments WHERE order_id = $1', [order.id]))!.n + 1;
  const providerRef = `${order.reference}-${n}`;
  const payment = await one(`INSERT INTO payments (order_id, provider, provider_reference, amount_minor, currency, is_test) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [order.id, provider.name, providerRef, order.total_minor, order.currency, order.is_test]);
  try {
    const token = accessToken('order', order.reference);
    const init = await provider.initialize({
      reference: providerRef, amountMinor: order.total_minor, email: order.contact_email,
      callbackUrl: `${config.publicBaseUrl}/order/${order.reference}?t=${token}&paid=1`,
      channels: method ? [method] : undefined,
      metadata: { order_reference: order.reference, product: order.product_snapshot?.name, recipient: order.recipient_phone, cancel_action: `${config.publicBaseUrl}/order/${order.reference}?t=${token}` },
    });
    return (await one(`UPDATE payments SET authorization_url = $2, access_code = $3, updated_at = now() WHERE id = $1 RETURNING *`, [payment.id, init.authorizationUrl, init.accessCode]))!;
  } catch (e) {
    await q(`UPDATE payments SET status = 'failed', gateway_response = $2, updated_at = now() WHERE id = $1`, [payment.id, e instanceof Error ? e.message.slice(0, 300) : 'init failed']);
    if (e instanceof PaymentUnavailable) throw new HttpError(502, 'We could not reach the payment provider. Please try again in a moment.', 'payment_init_failed');
    throw e;
  }
}

/** Customer asks to pay again for an unpaid order. Previous attempts are verified first so nobody pays twice. */
export async function retryPayment(order: any, method?: 'mobile_money' | 'card') {
  const pending = await q(`SELECT provider_reference FROM payments WHERE order_id = $1 AND status = 'initialized'`, [order.id]);
  for (const p of pending) await confirmPayment(p.provider_reference, 'verify');
  const fresh = (await one('SELECT * FROM orders WHERE id = $1', [order.id]))!;
  if (!['pending_payment', 'payment_failed'].includes(fresh.status)) return presentCheckout(fresh, null);
  if (fresh.status === 'payment_failed') await tx((db) => transition(db, fresh, 'pending_payment', { type: 'customer', userId: fresh.user_id }, 'payment_retry', 'Customer is trying to pay again'));
  const pay = await startPayment(fresh, method);
  return presentCheckout(fresh, pay.authorization_url);
}

// ---------- Payment confirmation (webhook, return page, reconciliation) ----------
const paygroups = () => import('./paygroups.js');
/** What Paystack knows a payment by: its own reference, or the shared one when a list of orders was paid together. */
async function paystackRef(p: { provider_reference: string; group_id?: unknown }, db?: Queryable): Promise<string> {
  return p.group_id ? (await one('SELECT reference FROM payment_groups WHERE id = $1', [p.group_id], db))!.reference : p.provider_reference;
}
export async function confirmPayment(providerRef: string, source: 'webhook' | 'verify' | 'reconcile' | 'admin'): Promise<string> {
  const provider = paymentProvider();
  if (!provider) return 'payments_not_configured';
  const pay = await one('SELECT * FROM payments WHERE provider_reference = $1', [providerRef]);
  if (!pay) return (await paygroups()).confirmGroup(providerRef, source); // a list of orders paid together
  if (pay.group_id) return (await paygroups()).confirmGroup((await one('SELECT reference FROM payment_groups WHERE id = $1', [pay.group_id]))!.reference, source);
  if (pay.status === 'success') return 'already_confirmed';

  const v = await provider.verify(providerRef); // official server-side verification — never trust the browser
  return tx(async (db) => {
    const p = (await one('SELECT * FROM payments WHERE id = $1 FOR UPDATE', [pay.id], db))!;
    if (p.status === 'success') return 'already_confirmed';
    const order = (await one('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [p.order_id], db))!;
    const actor: Actor = { type: 'payment_provider' };

    if (v.found && v.status === 'success') {
      const matches = v.amountMinor === p.amount_minor && (v.currency || '').toUpperCase() === p.currency;
      await db.query(`UPDATE payments SET status = 'success', channel = $2, gateway_response = $3, provider_fees_minor = $4, paid_at = COALESCE($5::timestamptz, now()), payer = $6, verified_at = now(), updated_at = now() WHERE id = $1`,
        [p.id, v.channel, v.gatewayResponse, v.feesMinor, v.paidAt, v.payer ?? null]);
      if (!matches) {
        await addEvent(db, order.id, 'payment_amount_mismatch', `Payment ${providerRef} verified with ${v.currency} ${v.amountMinor} but order expected ${p.currency} ${p.amount_minor}`, actor, { source });
        if (['pending_payment', 'payment_failed', 'expired'].includes(order.status)) {
          await transition(db, order, 'paid', actor, 'payment_confirmed', 'Payment received but amount did not match — needs review', { source }, 'paid_at = now()');
          await transition(db, order, 'needs_review', { type: 'system' }, 'review_required', 'Paid amount does not match the order total. Check before delivering.');
        }
        alertAdmins('Payment amount mismatch', `Order ${order.reference}: verified ${v.amountMinor} vs expected ${p.amount_minor}`);
        return 'amount_mismatch';
      }
      if (['pending_payment', 'payment_failed', 'expired'].includes(order.status)) {
        await transition(db, order, 'paid', actor, 'payment_confirmed', `Payment verified with Paystack (${v.channel || 'unknown channel'})`, { source, provider_reference: providerRef }, 'paid_at = now()');
        await enqueue('fulfil', { orderId: order.id }, { uniqueKey: `fulfil:${order.id}` }, db);
        return 'confirmed';
      }
      // The order was already paid through another attempt: this is a duplicate payment. Flag it for a refund review.
      await db.query(`INSERT INTO refunds (order_id, payment_id, amount_minor, reason, status, requested_by_type) VALUES ($1,$2,$3,$4,'requested','admin') ON CONFLICT DO NOTHING`,
        [order.id, p.id, p.amount_minor, `Duplicate payment ${providerRef} — order was already paid`]);
      await addEvent(db, order.id, 'duplicate_payment', `A second payment (${providerRef}) was received for this order. A refund request was created for review.`, actor, { source });
      alertAdmins('Duplicate payment received', `Order ${order.reference} received a second payment ${providerRef}.`);
      return 'duplicate_payment';
    }

    const ageMin = (Date.now() - new Date(p.created_at).getTime()) / 60000;
    if (v.found && (v.status === 'failed' || v.status === 'reversed' || (v.status === 'abandoned' && ageMin > 120))) {
      const st = v.status === 'reversed' ? 'reversed' : v.status === 'abandoned' ? 'abandoned' : 'failed';
      await db.query(`UPDATE payments SET status = $2, gateway_response = $3, verified_at = now(), updated_at = now() WHERE id = $1 AND status = 'initialized'`, [p.id, st, v.gatewayResponse]);
      if (order.status === 'pending_payment' && st === 'failed') {
        await transition(db, order, 'payment_failed', actor, 'payment_failed', `Payment was not completed: ${v.gatewayResponse || 'declined'}`);
      }
      return 'payment_' + st;
    }
    if (!v.found && ageMin > 180) {
      await db.query(`UPDATE payments SET status = 'abandoned', verified_at = now(), updated_at = now() WHERE id = $1 AND status = 'initialized'`, [p.id]);
      return 'payment_abandoned';
    }
    await db.query('UPDATE payments SET verified_at = now() WHERE id = $1', [p.id]);
    return 'still_pending';
  });
}

// ---------- Fulfilment ----------
/** How many times an order waits for a supplier wallet top-up before it is marked failed (first 3 a minute apart, then every 5 minutes: about 8 hours). */
const LOW_BALANCE_MAX_TRIES = 100;
const RETRY_LATER_MAX_TRIES = 12;
/** A new number the supplier is still checking: tried again every 5 minutes, about an hour in all. Then it is marked failed so it can be refunded or sent another way. */
const NUMBER_CHECK_MAX_TRIES = 12;
const NUMBER_CHECK_WAIT_MS = 5 * 60_000;
function deliveryRequest(order: any, product: any, requestId: string): DeliveryRequest {
  return { requestId, kind: order.kind, network: order.network_code, recipient: order.recipient_phone, productCode: product.supplier_product_code, faceValueMinor: order.face_value_minor, dataMb: product.data_mb ?? null };
}

export type RouteSource = 'admin' | 'bundle' | 'network' | 'default';
/**
 * Which supplier delivers an order. Most specific rule wins:
 *   admin (sent from the hold list) > bundle (product's own supplier) > network rule > default supplier.
 * Pure function so the priority is easy to test and reason about.
 */
export function pickSupplierId(o: { routeSupplierId: number | null; productSupplierId: number | null; network: string },
  routing: { default_supplier_id: number | null; networks: Record<string, number | null>; services?: Record<string, number | null> } | null | undefined, service?: string): { supplierId: number | null; source: RouteSource | null } {
  if (o.routeSupplierId) return { supplierId: o.routeSupplierId, source: 'admin' };
  if (o.productSupplierId) return { supplierId: o.productSupplierId, source: 'bundle' };
  const svc = service ? routing?.services?.[service] ?? null : null;
  if (svc) return { supplierId: svc, source: 'network' };
  const net = routing?.networks?.[o.network] ?? null;
  if (net) return { supplierId: net, source: 'network' };
  if (routing?.default_supplier_id) return { supplierId: routing.default_supplier_id, source: 'default' };
  return { supplierId: null, source: null };
}

export async function resolveSupplier(db: Queryable, order: any, product: any) {
  const routing = await getSetting('routing').catch(() => null);
  const pick = pickSupplierId({ routeSupplierId: order.route_supplier_id ? Number(order.route_supplier_id) : null, productSupplierId: product.supplier_id ? Number(product.supplier_id) : null, network: order.network_code }, routing, product.kind === 'airtime' ? 'AIRTIME' : undefined);
  const supplier = pick.supplierId ? await one('SELECT * FROM suppliers WHERE id = $1', [pick.supplierId], db) : null;
  return { supplier, source: supplier ? pick.source : null };
}

export async function fulfil(orderId: number, opts: { retry?: boolean } = {}) {
  const plan = await tx(async (db) => {
    const order = await one('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId], db);
    if (!order) return null;
    if (!(order.status === 'paid' || (order.status === 'queued' && opts.retry))) return null;
    const product = (await one('SELECT * FROM products WHERE id = $1', [order.product_id], db))!;
    if (order.status === 'paid' && order.kind === 'data' && !order.product_snapshot?.trial && (await getSetting('agents'))?.hold_unverified_numbers) {
      const chk = await checkNumber(order.recipient_phone, order.network_code);
      // Only a real "not verified" from the supplier is held. A number still being checked (Mohammed's rule), or one nobody can check
      // (a first order, or Telecel and AirtelTigo), goes straight through: being new here is not a reason to hold it.
      if (supplierUnverified(chk) && !chk.pending) {
        await recordBlockedNumber(order.recipient_phone, order.network_code, 'held', null, false);
        await transition(db, order, 'needs_review', { type: 'system' }, 'unverified_number', 'Unverified number: held for the admin to process or refund. It is not sent automatically.');
        return null;
      }
    }
    const { supplier, source } = await resolveSupplier(db, order, product);
    const adapter = supplier ? adapterFor(supplier.adapter) : null;
    // When the admin picked a supplier other than the bundle's usual one, the bundle's saved supplier code is not valid there: send by bundle size instead.
    const prodForSend = source === 'admin' && supplier && product.supplier_id && Number(product.supplier_id) !== Number(supplier.id) ? { ...product, supplier_product_code: null } : product;
    const preview = deliveryRequest(order, prodForSend, '');
    const autoReady = !!supplier && (supplier.is_enabled || source === 'admin') && isAdapterReady(supplier.adapter) &&
      (adapter?.unsupported ? adapter.unsupported(preview) === null : (order.kind === 'airtime' || !!prodForSend.supplier_product_code));

    const last = await one(`SELECT * FROM delivery_attempts WHERE order_id = $1 ORDER BY attempt_no DESC LIMIT 1`, [order.id], db);
    if (last && ['sending', 'pending', 'unknown'].includes(last.status)) {
      await transition(db, order, 'needs_review', { type: 'system' }, 'review_required', 'A previous supplier request has no final result. Check with the supplier before doing anything else.');
      return null;
    }
    if (!autoReady) {
      if (product.manual_fulfilment_allowed) {
        if (order.status !== 'queued') await transition(db, order, 'queued', { type: 'system' }, 'awaiting_manual', 'Waiting for an admin to deliver this order manually', null, "fulfilment_mode = 'manual'");
        else await db.query(`UPDATE orders SET fulfilment_mode = 'manual', updated_at = now() WHERE id = $1`, [order.id]);
        return null;
      }
      await transition(db, order, 'needs_review', { type: 'system' }, 'review_required', 'No connected supplier for this product and manual delivery is not allowed');
      return null;
    }
    const attemptNo = (last?.attempt_no ?? 0) + 1;
    const requestId = `${order.reference}-A${attemptNo}`;
    const req = deliveryRequest(order, prodForSend, requestId);
    const attempt = await one(`INSERT INTO delivery_attempts (order_id, attempt_no, supplier_id, request_id, request_summary) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [order.id, attemptNo, supplier.id, requestId, { kind: req.kind, network: req.network, recipient: req.recipient, product_code: req.productCode, face_value_minor: req.faceValueMinor }], db);
    await transition(db, order, 'processing', { type: 'system' }, 'delivery_requested', `Delivery request ${requestId} sent to ${supplier.name}`, { route: source }, "fulfilment_mode = 'auto', supplier_id = $4, route_source = $5", [supplier.id, source]);
    return { attemptId: attempt!.id as number, req, adapter: supplier.adapter as string };
  });
  if (!plan) return;
  let result: DeliveryResult;
  try {
    result = await adapterFor(plan.adapter)!.deliver(plan.req);
  } catch (e) {
    // Network errors and timeouts mean the supplier MAY have delivered. Never assume either way.
    result = { outcome: 'unknown', message: e instanceof Error ? e.message : 'supplier error' };
  }
  await applyDeliveryResult(plan.attemptId, result);
}

const lastBalanceRefresh = new Map<number, number>();
/** Re-reads one supplier's wallet balance (read-only) and stores it, so the admin pages and low-balance warnings stay current. */
export async function refreshSupplierBalance(supplierId: number, minAgeMs = 20_000) {
  if (Date.now() - (lastBalanceRefresh.get(supplierId) ?? 0) < minAgeMs) return;
  lastBalanceRefresh.set(supplierId, Date.now());
  const s = await one('SELECT id, adapter FROM suppliers WHERE id = $1 AND is_enabled', [supplierId]);
  const a = s ? adapterFor(s.adapter) : null;
  if (!s || !a?.automated) return;
  const res = await a.testConnection().catch(() => null);
  const bal = (res as any)?.balanceMinor ?? null;
  if (res?.ok && bal !== null) await q('UPDATE suppliers SET balance_minor = $2, balance_checked_at = now() WHERE id = $1', [s.id, bal]);
}
export async function refreshAllSupplierBalances() {
  for (const s of await q('SELECT id FROM suppliers WHERE is_enabled')) await refreshSupplierBalance(Number(s.id), 60_000).catch((e) => log.warn('balance refresh failed', { err: e }));
}

/** Ghana time (GMT), exact to the minute: used in admin alerts so the placed, paid, delivered and failed times are always clear. */
const accraTime = (d: Date | string | null | undefined) => (d ? new Date(d).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Africa/Accra' }) : 'not yet');
const orderLine = (o: any) => `${o.reference} (${o.product_snapshot?.name ?? 'bundle'} to ${o.recipient_phone})`;

/** `late` = the supplier first said failed and now says delivered: the order is corrected to delivered. */
export async function applyDeliveryResult(attemptId: number, result: DeliveryResult, late = false) {
  // The supplier's wallet changes whenever it takes or finishes an order: refresh the balance shown to the admin.
  void one('SELECT supplier_id FROM delivery_attempts WHERE id = $1', [attemptId]).then((r) => r && refreshSupplierBalance(Number(r.supplier_id))).catch(() => {});
  const followUp = await tx(async (db) => {
    const attempt = await one('SELECT a.*, s.adapter, s.name AS supplier_name FROM delivery_attempts a JOIN suppliers s ON s.id = a.supplier_id WHERE a.id = $1 FOR UPDATE OF a', [attemptId], db);
    if (!attempt || !(['sending', 'pending', 'unknown'].includes(attempt.status) || (late && attempt.status === 'failed' && result.outcome === 'success'))) return null;
    const order = (await one('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [attempt.order_id], db))!;
    if (late && order.status !== 'failed') return null; // refunded, sent again or already corrected in the meantime
    const final = result.outcome === 'success' || result.outcome === 'failed';
    await db.query(`UPDATE delivery_attempts SET status = $2, supplier_reference = COALESCE($3, supplier_reference), response_summary = $4, error_message = $5, completed_at = CASE WHEN $6 THEN now() ELSE completed_at END WHERE id = $1`,
      [attemptId, result.outcome, result.supplierReference ?? null, { outcome: result.outcome, message: result.message ?? null }, result.outcome === 'success' ? null : result.message ?? null, final]);
    const actor: Actor = { type: 'supplier' };
    if (result.outcome === 'success') {
      if (!['processing', 'needs_review', 'queued', ...(late ? ['failed'] : [])].includes(order.status)) return null;
      await transition(db, order, 'successful', actor, 'delivered', `Supplier confirmed delivery${result.supplierReference ? ` (ref ${result.supplierReference})` : ''}`, null,
        'delivered_at = LEAST(now(), GREATEST(COALESCE($6::timestamptz, now()), COALESCE(paid_at, created_at))), supplier_reference = $4, actual_cost_minor = COALESCE($5, expected_cost_minor)', [result.supplierReference ?? null, result.costMinor ?? null, result.deliveredAt ?? null]);
      await onDelivered(db, order);
      return null;
    }
    if (result.outcome === 'failed') {
      if (!['processing', 'needs_review', 'queued'].includes(order.status)) return null;
      // Our wallet at the supplier is empty: nothing was sent. Hold the order and try again automatically after a top-up,
      // instead of telling the customer it failed.
      if (result.lowBalance && order.status === 'processing' && Number(attempt.attempt_no) < LOW_BALANCE_MAX_TRIES) {
        await transition(db, order, 'queued', { type: 'system' }, 'delivery_delayed', `${attempt.supplier_name} wallet is empty. The order is waiting and will be sent automatically after a top-up (try ${attempt.attempt_no}).`);
        return { lowBalance: true, orderId: Number(order.id), tryNo: Number(attempt.attempt_no), reference: order.reference as string, supplier: attempt.supplier_name as string };
      }
      if (result.numberChecking && order.status === 'processing' && Number(attempt.attempt_no) < NUMBER_CHECK_MAX_TRIES) {
        await transition(db, order, 'queued', { type: 'system' }, 'delivery_delayed', `${attempt.supplier_name} is still checking this number, so nothing was sent or charged. It will be sent automatically when the check finishes (try ${attempt.attempt_no} of ${NUMBER_CHECK_MAX_TRIES}, every 5 minutes).`);
        return { retryLater: true, orderId: Number(order.id), tryNo: Number(attempt.attempt_no), waitMs: NUMBER_CHECK_WAIT_MS };
      }
      // The supplier will not serve this number (or its check never finished). Nothing was sent or charged. The admin decides: send it another way, or tap Refund needed.
      if (result.numberRefused && order.status === 'processing') {
        await transition(db, order, 'needs_review', { type: 'system' }, 'number_refused', `${attempt.supplier_name} did not accept this number, so nothing was sent or charged. Send it with another supplier, or tap Refund needed. (${result.message || 'no reason given'})`);
        alertAdmins(`Number not accepted: ${order.reference}`, `${attempt.supplier_name} did not accept ${order.recipient_phone} for ${orderLine(order)}. Nothing was sent or charged. Open the order to send it with another supplier or tap Refund needed.`);
        return null;
      }
      // The supplier already has an identical order for this number in progress, so it took nothing. Wait and try again (customer keeps seeing "Sending").
      if (result.retryLater && order.status === 'processing' && Number(attempt.attempt_no) < RETRY_LATER_MAX_TRIES) {
        await transition(db, order, 'queued', { type: 'system' }, 'delivery_delayed', `${attempt.supplier_name} already has an order for this number in progress, so nothing was sent or charged. This one will be sent automatically after it finishes (try ${attempt.attempt_no}).`);
        return { retryLater: true, orderId: Number(order.id), tryNo: Number(attempt.attempt_no) };
      }
      if (result.retryLater) {
        await transition(db, order, 'needs_review', { type: 'system' }, 'review_required', `${attempt.supplier_name} still has an earlier order for this number open. Check it there, then send this one again or refund it.`);
        alertAdmins('Delivery needs review', `Order ${order.reference}: the supplier still shows an earlier order for this number in progress.`);
        return null;
      }
      await transition(db, order, 'failed', actor, 'delivery_failed', `Supplier says the top-up was not delivered: ${result.message || 'no reason given'}`);
      await notify({ userId: order.user_id, email: order.contact_email, orderId: order.id, type: 'order_failed', title: `Pending: order ${order.reference}`, body: `Your ${order.product_snapshot?.name} to ${order.recipient_phone} is pending. Your payment is safe. Our team will send it again or refund you in full. Reference: ${order.reference}` }, db);
      alertAdmins(`Order ${order.reference} FAILED`, `${orderLine(order)} failed at ${attempt.supplier_name}${/refund/i.test(String(result.message)) ? ' and the supplier refunded it' : ''}: ${result.message || 'no reason given'}. Placed ${accraTime(order.created_at)}, paid ${accraTime(order.paid_at)}, failed ${accraTime(new Date())}. Open the order and use Send again to try a different supplier, or refund the customer.`);
      return null;
    }
    if (result.outcome === 'pending') {
      await addEvent(db, order.id, 'delivery_pending', `Supplier accepted the request and is processing it${result.supplierReference ? ` (ref ${result.supplierReference})` : ''}`, actor);
      if (!adapterFor(attempt.adapter)?.checkStatus) alertAdmins('Delivery waiting for confirmation', `Order ${order.reference}: ${attempt.supplier_name} accepted it but has not confirmed delivery. Check the supplier dashboard, then record the result.`);
      return { check: true, adapter: attempt.adapter };
    }
    // unknown
    if (order.status === 'processing') {
      await transition(db, order, 'needs_review', { type: 'system' }, 'review_required', `Supplier result is unknown (${result.message || 'no response'}). It will NOT be retried automatically — check with ${attempt.supplier_name} first.`);
    }
    alertAdmins('Delivery needs review', `Order ${order.reference}: supplier outcome unknown.`);
    return { check: true, adapter: attempt.adapter };
  });
  const later = followUp as { retryLater?: boolean; orderId: number; tryNo: number; waitMs?: number } | null;
  if (later?.retryLater) {
    await enqueue('fulfil', { orderId: later.orderId, retry: true }, { uniqueKey: `retrylater:${later.orderId}:${later.tryNo}`, delayMs: later.waitMs ?? 3 * 60_000 });
    return;
  }
  const held = followUp as { lowBalance?: boolean; orderId: number; tryNo: number; reference: string; supplier: string } | null;
  if (held?.lowBalance) {
    // First retries come quickly (the owner may be topping up right now), then every 5 minutes for about 8 hours.
    const delayMs = held.tryNo <= 3 ? 60_000 : 5 * 60_000;
    await enqueue('fulfil', { orderId: held.orderId, retry: true }, { uniqueKey: `lowbal:${held.orderId}:${held.tryNo}`, delayMs });
    alertAdmins(`${held.supplier} wallet is empty`, `Top up your ${held.supplier} wallet now. Order ${held.reference} is paid and waiting. It will be delivered automatically after you top up.`);
    return;
  }
  const chk = followUp as { check?: boolean; adapter: string } | null;
  if (chk?.check && adapterFor(chk.adapter)?.checkStatus) {
    await enqueue('check_delivery', { attemptId, n: 1 }, { uniqueKey: `check:${attemptId}:1`, delayMs: 15_000 });
  }
}

async function onDelivered(db: Queryable, order: any) {
  // The data arrived after the customer had asked for the money back: the request closes by itself, so it can never be paid by mistake.
  // A payment made twice is another matter and stays open.
  const closed = await db.query(`UPDATE refunds SET status = 'rejected', reviewed_at = now(), notes = 'Closed by itself: the order was delivered', updated_at = now() WHERE order_id = $1 AND status = 'requested' AND reason NOT LIKE 'Duplicate payment%' RETURNING id`, [order.id]);
  if (closed.rowCount) await addEvent(db, order.id, 'refund_closed', 'The order was delivered, so the open refund request was closed. No money was sent.', { type: 'system' });
  // Rewards first: an invite reward earned on a store sale is paid out of that sale's agent profit.
  await rewardsOnDelivered(db, order);
  await creditStoreProfit(db, order);
  if (order.agent_id && order.agent_commission_minor > 0 && !order.via_store) {
    await db.query(`INSERT INTO agent_ledger (agent_id, order_id, type, amount_minor, note) VALUES ($1,$2,'commission',$3,$4) ON CONFLICT (order_id) WHERE type = 'commission' DO NOTHING`,
      [order.agent_id, order.id, order.agent_commission_minor, `Commission for ${order.reference}`]);
  }
  // A supplier test placed by an owner has no customer: tell the owner who placed it, with how long it took.
  if (!order.user_id && order.product_snapshot?.admin_user_id) {
    const sup = order.supplier_id ? await one<{ name: string }>('SELECT name FROM suppliers WHERE id = $1', [order.supplier_id], db) : null;
    const mins = Math.max(1, Math.round((Date.now() - new Date(order.created_at).getTime()) / 60_000));
    await notify({ userId: Number(order.product_snapshot.admin_user_id), orderId: order.id, type: 'order_delivered', title: `Test delivered in ${mins} min${sup ? ` (${sup.name})` : ''}`, body: `${order.product_snapshot?.name} to ${order.recipient_phone} arrived ${mins} minute${mins === 1 ? '' : 's'} after you sent it${sup ? ` through ${sup.name}` : ''}. Reference: ${order.reference}` }, db).catch((e) => log.warn('test delivered notice failed', { err: e }));
  }
  await notify({ userId: order.user_id, email: order.contact_email, orderId: order.id, type: 'order_delivered', title: `Delivered: ${order.product_snapshot?.name} to ${order.recipient_phone}`, body: `Your ${order.product_snapshot?.name} to ${order.recipient_phone} was delivered. Reference: ${order.reference}` }, db);
  await notifyStoreDelivered(db, order).catch((e) => log.warn('store delivered notice failed', { err: e }));
}

export async function checkDelivery(attemptId: number, n: number) {
  const a = await one('SELECT a.*, s.adapter FROM delivery_attempts a JOIN suppliers s ON s.id = a.supplier_id WHERE a.id = $1', [attemptId]);
  if (!a || !['pending', 'unknown', 'sending', 'failed'].includes(a.status)) return;
  const adapter = adapterFor(a.adapter);
  if (!adapter?.checkStatus) return;
  const order = (await one('SELECT * FROM orders WHERE id = $1', [a.order_id]))!;
  const late = a.status === 'failed';
  if (late && order.status !== 'failed') return;
  const product = (await one('SELECT * FROM products WHERE id = $1', [order.product_id]))!;
  let r: DeliveryResult;
  try { r = await adapter.checkStatus(deliveryRequest(order, product, a.request_id), a.supplier_reference); } catch (e) { r = { outcome: 'unknown', message: e instanceof Error ? e.message : 'status check failed' }; }
  if (r.outcome === 'success' || (r.outcome === 'failed' && !late)) return applyDeliveryResult(attemptId, r, late);
  if (late) {
    await q(`UPDATE delivery_attempts SET response_summary = COALESCE(response_summary, '{}'::jsonb) || jsonb_build_object('checkedAt', $2::text) WHERE id = $1`, [attemptId, new Date().toISOString()]);
    return;
  }
  // Keep the latest supplier answer visible to admins (e.g. "DataMart: waiting").
  // A request that never got an answer, and that the supplier does not know, is not being sent. It must never read as Sending.
  const missing = a.status === 'unknown' && !!r.notListed; if (missing) r = { ...r, outcome: 'unknown' };
  const at = new Date().toISOString();
  await q(`UPDATE delivery_attempts SET response_summary = $2, supplier_reference = COALESCE(supplier_reference, $3) WHERE id = $1`,
    [attemptId, { outcome: r.outcome, message: r.message ?? null, checks: n, checkedAt: at, workingAt: missing ? null : r.outcome === 'pending' ? at : a.response_summary?.workingAt ?? null, ...(missing ? { missing: true } : {}) }, r.supplierReference ?? null]);
  // Every 15-30s for the first half hour, so the site shows "Delivered" within seconds of the supplier.
  // After that recheckOpenDeliveries() keeps asking until the supplier gives a final answer.
  if (n < QUICK_CHECKS) await enqueue('check_delivery', { attemptId, n: n + 1 }, { uniqueKey: `check:${attemptId}:${n + 1}`, delayMs: 30_000 });
}
const QUICK_CHECKS = 60;

/**
 * Runs every minute. Asks the supplier again about every order that has no final answer, for up to 14 days, wherever the
 * order sits (sending or under review), so a late delivery always shows by itself: every 2 minutes for 6 hours, every 5
 * minutes for the first day, then every 15 minutes. Orders the supplier called failed are asked about again for 3 days,
 * in case the supplier delivered them after all. It only reads the supplier's status; it never sends or charges anything.
 */
export async function recheckOpenDeliveries(max = 20) {
  const due = await q(`SELECT a.id, o.id AS order_id, o.status, a.status AS attempt_status, a.started_at < now() - interval '24 hours'
        AND NOT EXISTS (SELECT 1 FROM order_events e WHERE e.order_id = o.id AND e.event_type = 'admin_sending' AND e.created_at > now() - interval '7 days') AS day_old
      FROM delivery_attempts a JOIN orders o ON o.id = a.order_id JOIN suppliers s ON s.id = a.supplier_id
     WHERE a.started_at BETWEEN now() - interval '14 days' AND now() - interval '30 minutes'
       AND (a.supplier_reference IS NOT NULL OR split_part(s.adapter, ':', 1) = 'datamart')
       AND ((a.status IN ('pending','unknown') AND o.status IN ('processing','needs_review','queued')
             AND COALESCE((a.response_summary->>'checkedAt')::timestamptz, a.started_at) < now() - CASE WHEN a.started_at > now() - interval '6 hours' THEN interval '2 minutes' WHEN a.started_at > now() - interval '24 hours' THEN interval '5 minutes' ELSE interval '15 minutes' END)
         OR (a.status = 'failed' AND o.status = 'failed' AND a.supplier_reference IS NOT NULL AND a.started_at > now() - interval '3 days'
             AND NOT EXISTS (SELECT 1 FROM delivery_attempts n WHERE n.order_id = a.order_id AND n.attempt_no > a.attempt_no)
             AND COALESCE((a.response_summary->>'checkedAt')::timestamptz, a.completed_at, a.started_at) < now() - interval '15 minutes'))
     ORDER BY COALESCE((a.response_summary->>'checkedAt')::timestamptz, a.started_at) LIMIT $1`, [max]);
  for (const a of due) {
    try {
      await checkDelivery(Number(a.id), QUICK_CHECKS);
      // A supplier that says it has the order is sending it, so the order reads Sending for as long as the supplier says so, and one that sat
      // under review goes back to Sending by itself. Under review only after a full day without a clear answer from the supplier (the last
      // clear one over 6 hours old, so one bad minute at the supplier moves nothing). The owner is told about every order that takes over a
      // day (see watch.ts). Once the admin has said it is sending, it does not come back for a week. It is still checked, and still turns
      // Delivered by itself.
      const said = await one<{ now: boolean; lately: boolean; missing: boolean; supplier: string }>(`SELECT response_summary->>'outcome' = 'pending' AS now, COALESCE(response_summary->>'missing', '') = 'true' AND status = 'unknown' AS missing, (SELECT name FROM suppliers WHERE id = supplier_id) AS supplier, COALESCE((response_summary->>'workingAt')::timestamptz > now() - interval '6 hours', false) AS lately
          FROM delivery_attempts WHERE id = $1 AND status IN ('pending','unknown')`, [a.id]);
      const working = !!(said?.now || said?.lately);
      if (said?.now && a.status === 'needs_review') await tx(async (db) => {
        const o = (await one('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [a.order_id], db))!; if (o.status !== 'needs_review') return;
        const latest = await one<{ id: string }>('SELECT id FROM delivery_attempts WHERE order_id = $1 ORDER BY attempt_no DESC LIMIT 1', [o.id], db);
        // Only a review the website opened by itself. One the admin set by hand stays until the admin changes it.
        const ev = await one<{ event_type: string }>(`SELECT event_type FROM order_events WHERE order_id = $1 AND to_status = 'needs_review' ORDER BY id DESC LIMIT 1`, [o.id], db);
        if (String(latest?.id) === String(a.id) && ev?.event_type === 'review_required') await transition(db, o, 'processing', { type: 'system' }, 'supplier_sending', 'The supplier has this order and is still sending it, so it shows Sending again. It turns to Delivered by itself.');
      });
      if (said?.missing && a.status === 'processing') { const back = await tx(async (db) => {
        const o = (await one('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [a.order_id], db))!; if (o.status !== 'processing') return null;
        const latest = await one<{ id: string }>('SELECT id FROM delivery_attempts WHERE order_id = $1 ORDER BY attempt_no DESC LIMIT 1', [o.id], db); if (String(latest?.id) !== String(a.id)) return null;
        // When the admin himself said it is sending, his word stays.
        if (await one(`SELECT 1 FROM order_events WHERE order_id = $1 AND event_type = 'admin_sending' AND created_at > now() - interval '7 days'`, [o.id], db)) return null;
        await transition(db, o, 'needs_review', { type: 'system' }, 'review_required', `${said.supplier} does not have this order. Our request got no answer from them, but they may still have taken the money. Ask ${said.supplier} about this number first. Use Send again or refund only after they say no money was taken, so you never pay twice.`); return o;
      }); if (back) alertAdmins(`Order ${back.reference} is not at ${said.supplier}`, `${orderLine(back)}: the customer paid, but ${said.supplier} does not show the order. Ask them about this number first: was the money taken, and will they send it? Use Send again or refund only after they say no money was taken, so you never pay twice.`); continue; }
      if (a.day_old && !working && a.status === 'processing') await tx(async (db) => {
        const o = (await one('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [a.order_id], db))!;
        if (o.status === 'processing') await transition(db, o, 'needs_review', { type: 'system' }, 'review_required', `The supplier has not confirmed delivery after 24 hours. We keep checking, and it turns to Delivered by itself if they deliver it.`);
      });
    } catch (e) { log.warn('delivery recheck failed', { attemptId: Number(a.id), err: e }); }
  }
  return due.length;
}

// ---------- Periodic housekeeping ----------
let servicesWarm = 0;
export async function periodicTasks() {
  // 1) Payments still "initialized": ask Paystack directly (covers missed or delayed webhooks, bad networks).
  await reconcileOpenPayments();
  // 1b) Wallet top-ups still open after 5 minutes: same check.
  await reconcileDeposits().catch((e) => log.warn('deposit reconcile failed', { err: e }));
  await reconcileFeePayments().catch((e) => log.warn('fee reconcile failed', { err: e }));
  await reconcileServicePayments().catch((e) => log.warn('service payment reconcile failed', { err: e }));
  await clearUnpaidAfa().catch((e) => log.warn('unpaid AFA cleanup failed', { err: e }));
  // 1c) Keep the services list (AFA, checkers, MashUp) warm, so no customer waits for the supplier to answer.
  if (!config.isTest && Date.now() - servicesWarm > 4 * 60_000) { servicesWarm = Date.now(); void servicesCatalog().catch(() => {}); }
  // 2) Expire unpaid orders (only when no payment attempt is still open).
  const limits = await getSetting('limits');
  const expiring = await q(`SELECT o.* FROM orders o WHERE o.status IN ('pending_payment','payment_failed') AND o.created_at < now() - make_interval(mins => $1)
      AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id AND p.status = 'initialized' AND p.created_at > now() - interval '3 hours') LIMIT 100`, [limits.order_expiry_minutes]);
  for (const o of expiring) {
    await tx(async (db) => {
      const cur = (await one('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [o.id], db))!;
      if (['pending_payment', 'payment_failed'].includes(cur.status)) {
        await transition(db, cur, 'expired', { type: 'system' }, 'expired', 'Order expired without a completed payment');
        await releaseInviteCredit(db, Number(cur.id));
      }
    }).catch((e) => log.warn('expire failed', { err: e }));
  }
  // 3) Supplier requests stuck in "sending" (process crashed mid-request) become "unknown" and go to review.
  const stuck = await q(`SELECT id FROM delivery_attempts WHERE status = 'sending' AND started_at < now() - interval '5 minutes' LIMIT 50`);
  for (const a of stuck) await applyDeliveryResult(a.id, { outcome: 'unknown', message: 'No response recorded (server restarted during the request)' });
  // 4) Refunds being processed by Paystack: check their status.
  await reconcileRefunds();
  await (await import('./payouts.js')).reconcileTransfers().catch((e) => log.warn('transfer reconcile failed', { err: e }));
  await fillPayers().catch((e) => log.warn('payer lookup failed', { err: e }));
  // 5) Daily phone notification run (once per day after the configured hour).
  await scheduleDailyPush().catch((e) => log.warn('daily push schedule failed', { err: e }));
  // 6b) The website looks for its own problems: wrong prices, a stopped supplier, orders that do not move.
  await (await import('./watch.js')).watchSite().catch((e) => log.warn('site check failed', { err: e }));
  // 6c) "Please be patient": once, to the person whose own order takes long.
  await (await import('./patience.js')).patienceMessages().catch((e) => log.warn('patience messages failed', { err: e }));
  // 7) Slow supplier: sent, accepted, but still not delivered after 15 minutes. One alert an hour per supplier.
  await checkSlowSuppliers().catch((e) => log.warn('slow supplier check failed', { err: e }));
  await (await import('./shaizy.js')).speedNews().catch((e) => log.warn('speed news failed', { err: e }));
  await checkFasterSupplier().catch((e) => log.warn('supplier speed check failed', { err: e }));
  await birthdayGreetings().catch((e) => log.warn('birthday greetings failed', { err: e }));
  await (await import('./supplierready.js')).keepChecking().catch((e) => log.warn('number queue failed', { err: e }));
  await unpaidOrderAlerts().catch((e) => log.warn('unpaid order alerts failed', { err: e }));
  await pollServiceOrders().catch((e) => log.warn('service orders poll failed', { err: e }));
  await fillMissingCosts().catch((e) => log.warn('cost fill failed', { err: e }));
  await refreshAllSupplierBalances().catch((e) => log.warn('supplier balances failed', { err: e }));
  // 6) Owners' daily report on their phones (yesterday's orders and sales), once each morning.
  await scheduleOwnerReport().catch((e) => log.warn('owner report schedule failed', { err: e }));
  await scheduleEndOfDayReport().catch((e) => log.warn('closing totals schedule failed', { err: e }));
  await agentRenewalReminders().catch((e) => log.warn('renewal reminders failed', { err: e }));
}

const SLOW_AFTER_MINUTES = 15;
const lastSlowAlert = new Map<number, number>();
/** Suppliers we told the admins were slow: when one is back to fast deliveries, the admins hear about that too. */
const slowSince = new Map<number, number>();
const FAST_WITHIN_MINUTES = 10;
/** Tells the admins when a supplier (DataMart, Data Sika...) has orders it accepted but has not delivered for too long. */
export async function checkSlowSuppliers() {
  const rows = await q<{ id: number; name: string; n: number; oldest: number }>(`
    SELECT s.id, s.name, count(*)::int AS n, (extract(epoch FROM now() - min(a.started_at)) / 60)::int AS oldest
    FROM delivery_attempts a JOIN suppliers s ON s.id = a.supplier_id JOIN orders o ON o.id = a.order_id
    WHERE a.status = 'pending' AND a.started_at < now() - make_interval(mins => $1) AND a.started_at > now() - interval '12 hours' AND NOT o.is_test AND o.status = 'processing'
    GROUP BY s.id, s.name`, [SLOW_AFTER_MINUTES]);
  for (const r of rows) {
    const last = lastSlowAlert.get(Number(r.id)) ?? 0;
    if (!slowSince.has(Number(r.id))) slowSince.set(Number(r.id), Date.now());
    if (Date.now() - last < 4 * 3600_000) continue;
    if (await one('SELECT 1 FROM site_problems WHERE key = $1 AND fixed_at IS NULL', [`stop:${r.id}`])) continue; // already told, more clearly
    // One alert every 4 hours, never between 10pm and 6am, and an update of the website does not repeat it.
    const hour = new Date().getUTCHours(); if (!config.isTest && (hour < 6 || hour >= 22)) continue;
    if ((await q(`SELECT 1 FROM notifications WHERE type = 'admin_alert' AND title = $1 AND created_at > now() - interval '4 hours' LIMIT 1`, [`${r.name} is slow`])).length) continue;
    lastSlowAlert.set(Number(r.id), Date.now());
    await alertAdmins(`${r.name} is slow`, `${r.n} order${r.n === 1 ? '' : 's'} sent to ${r.name} ${r.n === 1 ? 'has' : 'have'} not been delivered for over ${SLOW_AFTER_MINUTES} minutes (oldest ${r.oldest} min). Check the supplier, or send new orders to another supplier in Suppliers & routing. You can also post a Delivery alert in Admin, Settings, so customers know.`);
  }
  // Back to fast: a supplier we flagged as slow, with nothing waiting too long, whose latest delivery came in quickly.
  const slowIds = new Set(rows.map((r) => Number(r.id)));
  for (const [sid, since] of [...slowSince]) {
    if (slowIds.has(sid)) continue;
    const d = await one<{ minutes: number; name: string }>(`SELECT (extract(epoch FROM o.delivered_at - o.paid_at) / 60)::int AS minutes, s.name
        FROM orders o JOIN suppliers s ON s.id = o.supplier_id
        WHERE o.supplier_id = $1 AND o.status = 'successful' AND o.delivered_at > to_timestamp($2) AND o.paid_at IS NOT NULL AND NOT o.is_test
        ORDER BY o.delivered_at DESC LIMIT 1`, [sid, since / 1000]);
    if (Date.now() - since > 6 * 3600_000) slowSince.delete(sid);
    if (!d) continue;
    if (Number(d.minutes) <= FAST_WITHIN_MINUTES) { slowSince.delete(sid); await alertAdmins(`${d.name} is fast again`, `Deliveries through ${d.name} are quick again: the latest order arrived in ${d.minutes} min. You can post a "Fast delivery" notice in Admin, Settings, so customers know.`); }
  }
}

let lastSpeedAlert = 0;
const SPEED_WINDOW_HOURS = 3, SPEED_MIN_ORDERS = 5, SPEED_COOLDOWN_HOURS = 3;
/** Tells the admins when DataMart is clearly delivering faster than Data Sika (by at least a quarter and a minute), so they can send more orders its way. */
export async function checkFasterSupplier() {
  if (Date.now() - lastSpeedAlert < SPEED_COOLDOWN_HOURS * 3600_000) return;
  const rows = await q<{ code: string; n: number; median: number }>(`
    SELECT s.code, count(*)::int AS n,
      (percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM o.delivered_at - o.paid_at)) / 60)::float AS median
    FROM orders o JOIN suppliers s ON s.id = o.supplier_id
    WHERE s.code IN ('datamart', 'datasika') AND o.delivered_at > now() - make_interval(hours => $1) AND o.paid_at IS NOT NULL AND o.delivered_at > o.paid_at AND NOT o.is_test
    GROUP BY s.code`, [SPEED_WINDOW_HOURS]);
  const dm = rows.find((r) => r.code === 'datamart'), ds = rows.find((r) => r.code === 'datasika');
  if (!dm || !ds || dm.n < SPEED_MIN_ORDERS || ds.n < SPEED_MIN_ORDERS) return;
  const m = (v: number) => `${Math.round(Number(v) * 10) / 10} min`;
  const faster = (a: typeof dm, b: typeof dm) => Number(a.median) <= Number(b.median) * 0.75 && Number(b.median) - Number(a.median) >= 1;
  const [fast, slow, fn, sn] = faster(dm, ds) ? [dm, ds, 'DataMart', 'Data Sika'] : faster(ds, dm) ? [ds, dm, 'Data Sika', 'DataMart'] : [null, null, '', ''];
  if (!fast || !slow) return;
  lastSpeedAlert = Date.now();
  await alertAdmins(`${fn} is faster than ${sn}`, `In the last ${SPEED_WINDOW_HOURS} hours ${fn} delivered in ${m(fast.median)} on average (${fast.n} orders). ${sn} took ${m(slow.median)} (${slow.n} orders). ${fn} is running faster right now, so you can send more orders its way in Suppliers & routing.`);
}

/** Older refunds: asks Paystack once which number or card paid, so the record can say where the money went. Read only. */
export async function fillPayers(max = 5) {
  const provider = paymentProvider(); if (!provider) return;
  for (const p of await q(`SELECT DISTINCT p.id, p.provider_reference, p.group_id FROM payments p JOIN refunds r ON r.order_id = p.order_id WHERE p.status = 'success' AND p.payer IS NULL ORDER BY p.id DESC LIMIT $1`, [max])) {
    const v = await provider.verify(await paystackRef(p as any)).catch(() => null);
    if (v?.found) await q('UPDATE payments SET payer = $2 WHERE id = $1 AND payer IS NULL', [p.id, v.payer ?? '']);
  }
}

export async function reconcileRefunds() {
  const provider = paymentProvider();
  if (!provider) return;
  const rows = await q(`SELECT * FROM refunds WHERE status = 'processing' AND provider_refund_id IS NOT NULL ORDER BY id LIMIT 50`);
  for (const r of rows) {
    const st = await provider.refundStatus(r.provider_refund_id).catch(() => 'unknown' as const);
    if (st === 'processed' || st === 'failed') await finishRefund(r.id, st, 'reconcile');
  }
}

export async function finishRefund(refundId: number, outcome: 'processed' | 'failed', source: string) {
  await tx(async (db) => {
    const r = await one('SELECT * FROM refunds WHERE id = $1 FOR UPDATE', [refundId], db);
    if (!r || r.status !== 'processing') return;
    await db.query(`UPDATE refunds SET status = $2, processed_at = CASE WHEN $2 = 'processed' THEN now() ELSE processed_at END, updated_at = now() WHERE id = $1`, [r.id, outcome]);
    const order = (await one('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [r.order_id], db))!;
    if (order.status === 'refund_pending') {
      if (outcome === 'processed') {
        await transition(db, order, 'refunded', { type: 'payment_provider' }, 'refunded', `Refund of ${formatGhs(r.amount_minor)} completed by Paystack`, { source });
        await reverseStoreProfit(db, order);
        await rewardsOnRefund(db, order);
        alertAdmins(`Order ${order.reference} failed and refunded`, `${orderLine(order)} failed and ${formatGhs(r.amount_minor)} was refunded to the customer. Placed ${accraTime(order.created_at)}, paid ${accraTime(order.paid_at)}, refunded ${accraTime(new Date())}.`);
        await notify({ userId: order.user_id, email: order.contact_email, orderId: order.id, type: 'order_refunded', title: `Refunded: order ${order.reference}`, body: `This order failed and we refunded ${formatGhs(r.amount_minor)} to your Mobile Money or card. Reference: ${order.reference}` }, db);
      } else {
        await transition(db, order, 'failed', { type: 'payment_provider' }, 'refund_failed', 'Paystack could not complete the refund. An admin needs to follow up.', { source });
        alertAdmins('Refund failed', `Refund for ${order.reference} failed at Paystack.`);
      }
    } else {
      await addEvent(db, order.id, outcome === 'processed' ? 'refund_processed' : 'refund_failed', `Refund #${r.id} (${formatGhs(r.amount_minor)}) ${outcome}`, { type: 'payment_provider' }, { source });
    }
  });
}

// ---------- Admin actions (every one is audited) ----------
/** With the supplier for over a day: the admin may settle it by hand after asking the supplier, the same as an order under review. */
export const longSending = (o: { status: string; paid_at: Date | string | null }) => o.status === 'processing' && !!o.paid_at && Date.now() - new Date(o.paid_at).getTime() > 24 * 3600_000;
async function loadForUpdate(db: Queryable, reference: string) {
  const o = await one('SELECT * FROM orders WHERE reference = $1 FOR UPDATE', [reference], db);
  if (!o) throw notFound('Order not found');
  return o;
}

export async function adminRecordDelivery(ctx: Ctx, reference: string, input: { confirmationReference?: string | null; note: string }) {
  const admin: Actor = { type: 'admin', userId: ctx.user!.id };
  await tx(async (db) => {
    const o = await loadForUpdate(db, reference);
    // An order the admin moved to Sending without the supplier's order number cannot be followed by us, so the admin finishes it.
    const byHand = o.status === 'processing' && !!(await one(`SELECT 1 FROM delivery_attempts WHERE order_id = $1 AND status = 'pending' AND supplier_reference IS NULL AND attempt_no = (SELECT max(attempt_no) FROM delivery_attempts WHERE order_id = $1)`, [o.id], db));
    if (!byHand && !longSending(o) && !['queued', 'needs_review', 'failed'].includes(o.status)) throw conflict(`Delivery can't be recorded while the order is "${STATUS_LABEL[o.status as OrderStatus]}"`);
    const product = (await one('SELECT manual_fulfilment_allowed FROM products WHERE id = $1', [o.product_id], db))!;
    const last = await one('SELECT * FROM delivery_attempts WHERE order_id = $1 ORDER BY attempt_no DESC LIMIT 1', [o.id], db);
    // Only a request that is being sent right now blocks the admin. A supplier that accepted the order ("pending") but whose
    // result we are no longer tracking is settled the same way as an unknown one: the admin checked the supplier's own list.
    if (last && last.status === 'sending') throw conflict('A supplier request is still in progress for this order. Wait for its result.');
    const resolvingUnknown = last?.status === 'unknown' || last?.status === 'pending';
    if (!resolvingUnknown && !product.manual_fulfilment_allowed) throw conflict('Manual delivery is not allowed for this product');
    if (resolvingUnknown) {
      await db.query(`UPDATE delivery_attempts SET status = 'success', supplier_reference = COALESCE($2, supplier_reference), completed_at = now(), error_message = NULL WHERE id = $1`, [last.id, input.confirmationReference || null]);
    }
    const before = { status: o.status };
    await transition(db, o, 'successful', admin, resolvingUnknown ? 'review_resolved_delivered' : 'manual_delivery_recorded',
      `${resolvingUnknown ? 'Admin confirmed with the supplier that it was delivered' : 'Admin recorded manual delivery'}: ${input.note}${input.confirmationReference ? ` (confirmation ${input.confirmationReference})` : ''}`,
      { confirmation_reference: input.confirmationReference || null }, 'delivered_at = now(), supplier_reference = COALESCE($4, supplier_reference), actual_cost_minor = COALESCE(actual_cost_minor, expected_cost_minor)', [input.confirmationReference || null]);
    await onDelivered(db, o);
    await audit(ctx, 'order.record_delivery', 'order', o.reference, before, { status: 'successful', ...input }, db);
  });
}

export async function adminMarkFailed(ctx: Ctx, reference: string, input: { reason: string; supplierChecked?: boolean }) {
  await tx(async (db) => {
    const o = await loadForUpdate(db, reference);
    if (!['queued', 'needs_review'].includes(o.status) && !longSending(o)) throw conflict(`Only queued orders, orders under review, or orders sending for over a day can be marked failed`);
    const last = await one('SELECT * FROM delivery_attempts WHERE order_id = $1 ORDER BY attempt_no DESC LIMIT 1', [o.id], db);
    if (last && last.status === 'sending') throw conflict('A supplier request is still in progress. Wait for its result.');
    if (last?.status === 'unknown' || last?.status === 'pending') {
      if (!input.supplierChecked) throw conflict('Confirm you checked with the supplier that this top-up was NOT delivered.', 'supplier_check_required');
      await db.query(`UPDATE delivery_attempts SET status = 'failed', completed_at = now(), error_message = $2 WHERE id = $1`, [last.id, `Admin confirmed not delivered: ${input.reason}`]);
    }
    await transition(db, o, 'failed', { type: 'admin', userId: ctx.user!.id }, 'marked_failed', `Admin marked delivery as failed: ${input.reason}`);
    await audit(ctx, 'order.mark_failed', 'order', o.reference, { status: last?.status }, input, db);
    await notify({ userId: o.user_id, email: o.contact_email, orderId: o.id, type: 'order_failed', title: `Pending: order ${o.reference}`, body: `Your order is pending. Your payment is safe. Our team will send it again or refund you in full. Reference: ${o.reference}` }, db);
  });
}

export async function adminRetry(ctx: Ctx, reference: string) {
  await tx(async (db) => {
    const o = await loadForUpdate(db, reference);
    if (o.status !== 'failed') throw conflict('Only failed orders can be retried');
    const openRefund = await one(`SELECT 1 FROM refunds WHERE order_id = $1 AND status IN ('requested','approved','processing','processed')`, [o.id], db);
    if (openRefund) throw conflict('This order has a refund in progress or completed');
    const last = await one('SELECT * FROM delivery_attempts WHERE order_id = $1 ORDER BY attempt_no DESC LIMIT 1', [o.id], db);
    if (last && last.status !== 'failed') throw conflict('The last supplier request is not a confirmed failure. Resolve it before retrying.');
    const n = (await one<{ n: number }>('SELECT count(*)::int AS n FROM order_events WHERE order_id = $1 AND event_type = $2', [o.id, 'retry_requested'], db))!.n + 1;
    await transition(db, o, 'queued', { type: 'admin', userId: ctx.user!.id }, 'retry_requested', `Admin requested delivery retry #${n}`);
    await enqueue('fulfil', { orderId: o.id, retry: true }, { uniqueKey: `fulfil:${o.id}:retry:${n}` }, db);
    await audit(ctx, 'order.retry', 'order', o.reference, null, { retry: n }, db);
  });
}

export async function adminEscalate(ctx: Ctx, reference: string, note: string) {
  await tx(async (db) => {
    const o = await loadForUpdate(db, reference);
    await db.query('UPDATE orders SET escalated = true, updated_at = now() WHERE id = $1', [o.id]);
    await addEvent(db, o.id, 'escalated', `Escalated: ${note}`, { type: 'admin', userId: ctx.user!.id });
    await audit(ctx, 'order.escalate', 'order', o.reference, null, { note }, db);
  });
}

/** Asks Paystack about every payment that is still open after 90 seconds. If the money arrived (bad network, missed webhook) the order is marked paid and sending starts by itself. */
export async function reconcileOpenPayments() {
  const stale = await q(`SELECT provider_reference FROM payments WHERE status = 'initialized' AND created_at < now() - interval '90 seconds' AND created_at > now() - interval '3 days' AND (verified_at IS NULL OR verified_at < now() - interval '60 seconds') ORDER BY id LIMIT 50`);
  const asked = new Set<string>(); // a payment shared by a list of orders is asked about once, not once per order
  const again = (ref: string) => { const g = /^(BP[A-Z0-9]{8})-/.exec(ref)?.[1]; if (!g) return false; if (asked.has(g)) return true; asked.add(g); return false; };
  for (const p of stale) { if (again(p.provider_reference)) continue; try { await confirmPayment(p.provider_reference, 'reconcile'); } catch (e) { log.warn('reconcile failed', { ref: p.provider_reference, err: e }); } }
  // An unpaid order never dies in silence: for 3 days we ask Paystack again every hour. If the money shows late, the order is paid and sent by itself.
  const late = await q(`UPDATE payments SET verified_at = now() WHERE id IN (SELECT p.id FROM payments p JOIN orders o ON o.id = p.order_id WHERE p.status IN ('abandoned','failed') AND o.status IN ('pending_payment','payment_failed','expired')
      AND p.created_at > now() - interval '3 days' AND p.verified_at < now() - interval '1 hour' ORDER BY p.verified_at LIMIT 15) RETURNING provider_reference`);
  for (const p of late) { if (again(p.provider_reference)) continue; try { await confirmPayment(p.provider_reference, 'reconcile'); } catch (e) { log.warn('late payment check failed', { ref: p.provider_reference, err: e }); } }
}

/**
 * Paid orders of the same amount close in time. When somebody shows a Mobile Money message for an order Paystack calls unpaid, the money
 * is very often on one of these: they tried again, sometimes for another number.
 */
async function sameAmountPaid(o: any) {
  return q(`SELECT o2.reference, o2.recipient_phone AS phone, o2.product_snapshot->>'name' AS product, o2.status, o2.paid_at, o2.delivered_at
      FROM orders o2 WHERE o2.id <> $1 AND o2.payment_source = 'paystack' AND o2.total_minor = $2 AND o2.paid_at BETWEEN $3::timestamptz - interval '2 hours' AND $3::timestamptz + interval '6 hours'
      ORDER BY abs(extract(epoch FROM o2.paid_at - $3::timestamptz)) LIMIT 4`, [o.id, o.total_minor, o.created_at]);
}

/** Store owner / reseller / parent agent presses "Check payment" on one of their own unpaid orders. */
export async function agentVerifyPayment(ctx: Ctx, agentId: number, reference: string) {
  const o = await one('SELECT * FROM orders WHERE reference = $1 AND agent_id = $2 AND via_store', [reference, agentId]);
  if (!o) throw notFound('Order not found');
  return verifyOrderPayment(o);
}
/** The same button for the admin, on any unpaid order. Paystack decides: an order is only marked paid when Paystack says so. */
export async function adminVerifyPayment(ctx: Ctx, reference: string) {
  const o = await one('SELECT * FROM orders WHERE reference = $1', [reference]);
  if (!o) throw notFound('Order not found');
  const r = await verifyOrderPayment(o);
  await audit(ctx, 'order.verify_payment', 'order', o.reference, { status: o.status }, r);
  return UNPAID_STATES.includes(r.status) ? { ...r, amountMinor: Number(o.total_minor), similar: (await sameAmountPaid(o)).map((x: any) => ({ reference: x.reference, phone: x.phone, product: x.product, status: x.status, paidAt: x.paid_at, deliveredAt: x.delivered_at })) } : r;
}
const UNPAID_STATES = ['pending_payment', 'payment_failed', 'expired'];
async function verifyOrderPayment(o: any) {
  if (!['pending_payment', 'payment_failed', 'expired'].includes(o.status)) return { status: o.status, result: 'already_paid' };
  const pays = await q(`SELECT provider_reference FROM payments WHERE order_id = $1 AND status IN ('initialized','abandoned','failed') ORDER BY id DESC LIMIT 5`, [o.id]);
  let result = 'no_payment_started';
  for (const p of pays) { result = await confirmPayment(p.provider_reference, 'verify'); if (result === 'confirmed') break; }
  const fresh = await one('SELECT status FROM orders WHERE id = $1', [o.id]);
  return { status: fresh!.status, result };
}

export async function adminReconcile(ctx: Ctx, reference: string) {
  const o = await one('SELECT * FROM orders WHERE reference = $1', [reference]);
  if (!o) throw notFound('Order not found');
  const pays = await q(`SELECT provider_reference FROM payments WHERE order_id = $1 AND status = 'initialized'`, [o.id]);
  const results: Record<string, string> = {};
  for (const p of pays) results[p.provider_reference] = await confirmPayment(p.provider_reference, 'admin');
  const prov = paymentProvider();
  if (prov) {
    for (const p of await q(`SELECT p.provider_reference, p.group_id, COALESCE(g.amount_minor, p.amount_minor) AS amount_minor FROM payments p LEFT JOIN payment_groups g ON g.id = p.group_id WHERE p.order_id = $1 AND p.status = 'success'`, [o.id])) {
      try {
        const v = await prov.verify(await paystackRef(p));
        results[p.provider_reference] = v.found && v.status === 'success'
          ? `Paystack confirms this payment is paid (${v.amountMinor !== null ? formatGhs(v.amountMinor) : 'amount n/a'}${v.channel ? ', ' + v.channel : ''})${v.amountMinor !== null && Number(v.amountMinor) !== Number(p.amount_minor) ? ' WARNING: amount differs from our record' : ''}`
          : `Paystack says: ${v.found ? v.status : 'not found'}. Our record says paid. Check Paystack before sending.`;
      } catch { results[p.provider_reference] = 'Could not reach Paystack to double-check'; }
    }
  }
  const attempts = await q(`SELECT id FROM delivery_attempts WHERE order_id = $1 AND status IN ('pending','unknown')`, [o.id]);
  for (const a of attempts) await checkDelivery(a.id, 99);
  await tx(async (db) => {
    await addEvent(db, o.id, 'reconciled', `Admin ran reconciliation (${Object.keys(results).length} payment checks, ${attempts.length} supplier checks)`, { type: 'admin', userId: ctx.user!.id }, results);
    await audit(ctx, 'order.reconcile', 'order', o.reference, null, results, db);
  });
  return results;
}

/** A refund that was asked for ("Refund needed", or by the customer) and is still waiting. The Refund button pays that one, it does not open a second. */
async function waitingRefund(db: Queryable, orderId: number) {
  return one(`SELECT * FROM refunds WHERE order_id = $1 AND status IN ('requested','approved') AND reason NOT LIKE 'Duplicate payment%' ORDER BY id DESC LIMIT 1 FOR UPDATE`, [orderId], db);
}

/** The owner pays refunds himself by Mobile Money: Paystack must never send any (Settings, Refund policy). Wallet orders still go back to the wallet. */
export const refundByHand = async () => !!(await getSetting('policies')).refund_by_hand;

/** Starts a refund with Paystack. Blocked whenever the top-up may have been delivered. */
export async function adminRefund(ctx: Ctx, reference: string, input: { reason: string; refundId?: number }) {
  const src = await one<{ payment_source: string }>('SELECT payment_source FROM orders WHERE reference = $1', [reference]);
  if (src?.payment_source === 'wallet') return adminRefundToWallet(ctx, reference, input);
  if (await refundByHand()) throw conflict('Refunds are paid by hand here, so Paystack sends nothing. Send the money by Mobile Money, then tap I have sent the money.');
  const provider = paymentProvider();
  if (!provider) throw new HttpError(503, 'Payments are not configured', 'payments_unavailable');
  const prep = await tx(async (db) => {
    const o = await loadForUpdate(db, reference);
    let refund = input.refundId ? await one('SELECT * FROM refunds WHERE id = $1 AND order_id = $2 FOR UPDATE', [input.refundId, o.id], db) : await waitingRefund(db, o.id);
    if (input.refundId && !refund) throw notFound('Refund request not found');
    const isDuplicate = refund?.payment_id && refund.reason?.startsWith('Duplicate payment');
    if (!isDuplicate) {
      if (o.status !== 'failed') throw conflict(o.status === 'needs_review' ? 'Resolve the review first: confirm with the supplier whether it was delivered.' : `Refunds are only allowed for failed deliveries (order is "${STATUS_LABEL[o.status as OrderStatus]}")`);
      const unresolved = await one(`SELECT 1 FROM delivery_attempts WHERE order_id = $1 AND status IN ('sending','pending','unknown')`, [o.id], db);
      if (unresolved) throw conflict('A supplier request has no final result — it may have been delivered. Resolve it first.');
    }
    const payment = refund?.payment_id ? await one('SELECT * FROM payments WHERE id = $1', [refund.payment_id], db) : await one(`SELECT * FROM payments WHERE order_id = $1 AND status = 'success' ORDER BY id LIMIT 1`, [o.id], db);
    if (!payment || payment.status !== 'success') throw conflict('No verified payment to refund');
    if (refund) {
      if (!['requested', 'approved'].includes(refund.status)) throw conflict('This refund was already handled');
      await db.query(`UPDATE refunds SET status = 'processing', reviewed_by_user_id = $2, reviewed_at = now(), notes = $3, updated_at = now() WHERE id = $1`, [refund.id, ctx.user!.id, input.reason]);
    } else {
      try {
        refund = await one(`INSERT INTO refunds (order_id, payment_id, amount_minor, reason, status, requested_by_type, requested_by_user_id, reviewed_by_user_id, reviewed_at)
            VALUES ($1,$2,$3,$4,'processing','admin',$5,$5,now()) RETURNING *`, [o.id, payment.id, payment.amount_minor, input.reason, ctx.user!.id], db);
      } catch (e) {
        if (isUniqueViolation(e)) throw conflict('A refund for this order is already being sent. Check the Refunds box on this order.');
        throw e;
      }
    }
    if (!isDuplicate) await transition(db, o, 'refund_pending', { type: 'admin', userId: ctx.user!.id }, 'refund_started', `Refund of ${formatGhs(payment.amount_minor)} started: ${input.reason}`);
    await audit(ctx, 'order.refund', 'order', o.reference, { status: o.status }, { refund_id: refund!.id, reason: input.reason }, db);
    return { refundId: refund!.id as number, providerRef: await paystackRef(payment as any, db), amount: payment.amount_minor as number, isDuplicate };
  });
  const r = await provider.refund(prep.providerRef, prep.amount, input.reason);
  if (r.ok) {
    await q(`UPDATE refunds SET provider_refund_id = $2, updated_at = now() WHERE id = $1`, [prep.refundId, r.refundId]);
    if (r.status === 'processed') await finishRefund(prep.refundId, 'processed', 'provider');
    return { ok: true, message: 'Refund submitted to Paystack' };
  }
  await tx(async (db) => {
    await db.query(`UPDATE refunds SET status = 'failed', notes = COALESCE(notes,'') || $2, updated_at = now() WHERE id = $1`, [prep.refundId, ` | Paystack: ${r.message}`]);
    const o = (await one('SELECT * FROM orders WHERE reference = $1 FOR UPDATE', [reference], db))!;
    if (o.status === 'refund_pending') await transition(db, o, 'failed', { type: 'payment_provider' }, 'refund_failed', `Paystack rejected the refund: ${r.message}`);
  });
  throw new HttpError(502, `Paystack did not accept the refund: ${r.message}`, 'refund_rejected');
}

/** Orders paid from the wallet are refunded straight back into the wallet, in one transaction, exactly once. */
async function adminRefundToWallet(ctx: Ctx, reference: string, input: { reason: string; refundId?: number }) {
  const admin: Actor = { type: 'admin', userId: ctx.user!.id };
  await tx(async (db) => {
    const o = await loadForUpdate(db, reference);
    if (o.status !== 'failed') throw conflict(o.status === 'needs_review' ? 'Resolve the review first: confirm with the supplier whether it was delivered.' : `Refunds are only allowed for failed deliveries (order is "${STATUS_LABEL[o.status as OrderStatus]}")`);
    const unresolved = await one(`SELECT 1 FROM delivery_attempts WHERE order_id = $1 AND status IN ('sending','pending','unknown')`, [o.id], db);
    if (unresolved) throw conflict('A supplier request has no final result — it may have been delivered. Resolve it first.');
    if (!o.user_id) throw conflict('This wallet order has no customer account to refund to');
    let refund = input.refundId ? await one('SELECT * FROM refunds WHERE id = $1 AND order_id = $2 FOR UPDATE', [input.refundId, o.id], db) : await waitingRefund(db, o.id);
    if (input.refundId && !refund) throw notFound('Refund request not found');
    if (refund) {
      if (!['requested', 'approved'].includes(refund.status)) throw conflict('This refund was already handled');
      await db.query(`UPDATE refunds SET status = 'processed', reviewed_by_user_id = $2, reviewed_at = now(), processed_at = now(), notes = $3, updated_at = now() WHERE id = $1`, [refund.id, ctx.user!.id, `Refunded to wallet: ${input.reason}`]);
    } else {
      try {
        refund = await one(`INSERT INTO refunds (order_id, amount_minor, reason, status, requested_by_type, requested_by_user_id, reviewed_by_user_id, reviewed_at, processed_at, notes)
            VALUES ($1,$2,$3,'processed','admin',$4,$4,now(),now(),'Refunded to wallet') RETURNING *`, [o.id, o.total_minor, input.reason, ctx.user!.id], db);
      } catch (e) {
        if (isUniqueViolation(e)) throw conflict('A refund for this order is already being sent. Check the Refunds box on this order.');
        throw e;
      }
    }
    const credited = await creditRefund(db, Number(o.user_id), Number(o.id), Number(o.total_minor), o.reference, ctx.user!.id);
    if (!credited) throw conflict('This order was already refunded to the wallet');
    await transition(db, o, 'refund_pending', admin, 'refund_started', `Refund of ${formatGhs(o.total_minor)} to the customer's wallet: ${input.reason}`);
    await transition(db, o, 'refunded', admin, 'refunded', `${formatGhs(o.total_minor)} returned to the customer's wallet`, { source: 'wallet' });
    await reverseStoreProfit(db, o);
    await rewardsOnRefund(db, o);
    await audit(ctx, 'order.refund', 'order', o.reference, { status: 'failed' }, { refund_id: refund!.id, reason: input.reason, to: 'wallet' }, db);
    await notify({ userId: o.user_id, email: o.contact_email, orderId: o.id, type: 'order_refunded', title: `Refunded: order ${o.reference}`, body: `This order failed and we returned ${formatGhs(o.total_minor)} to your AIG Data Solution wallet. You can use it for your next purchase.` }, db);
  });
  return { ok: true, message: 'Refunded to the customer\'s wallet' };
}

/**
 * Admin moves a paid order to "Unverified": internally needs_review. Used when the network is
 * registering a first-time or held number. The customer sees "Unverified" straight away.
 */
export async function adminSetRegistering(ctx: Ctx, reference: string, note: string) {
  await tx(async (db) => {
    const o = await loadForUpdate(db, reference);
    if (!['paid', 'queued', 'processing'].includes(o.status)) throw conflict(`Only orders that are being sent can be set to Reviewing (order is "${STATUS_LABEL[o.status as OrderStatus]}")`);
    const before = { status: o.status };
    await transition(db, o, 'needs_review', { type: 'admin', userId: ctx.user!.id }, 'marked_registering', `Admin set the order to Reviewing (new number): ${note}`, { unverified: true });
    await audit(ctx, 'order.set_registering', 'order', o.reference, before, { status: 'needs_review', note }, db);
    await notify({ userId: o.user_id, email: o.contact_email, orderId: o.id, type: 'order_registering', title: `Reviewing: order ${o.reference}`,
      body: `The network is registering ${o.recipient_phone} before the bundle can land. A first delivery to a new number can take longer. Your payment is safe. Reference: ${o.reference}` }, db);
  });
}

/**
 * Cancels a held order (Unverified / needs review, or waiting in the queue before anything was sent) so the
 * buyer can be refunded. Refused while a supplier request might still deliver it. The order fails, a refund
 * request is opened (wallet orders are refunded to the wallet at once), and who cancelled is recorded.
 */
type CancelRole = 'customer' | 'agent' | 'sub_agent' | 'admin';
async function cancelHeld(ctx: Ctx, reference: string, role: CancelRole, who: string, reason: string, guard: (o: any) => boolean) {
  const res = await tx(async (db) => {
    const o = await one('SELECT * FROM orders WHERE reference = $1 FOR UPDATE', [reference], db);
    if (!o || !guard(o)) throw notFound('Order not found');
    if (!['needs_review', 'queued'].includes(o.status)) throw conflict('Only orders that are held (Reviewing or waiting to be sent) can be cancelled');
    const unresolved = await one(`SELECT 1 FROM delivery_attempts WHERE order_id = $1 AND status IN ('sending','pending','unknown','success')`, [o.id], db);
    if (unresolved) throw conflict('The supplier may still deliver this order, so it cannot be cancelled now. Ask AIG Data support to check it.');
    const heldStatus = o.status;
    const actor: Actor = role === 'admin' ? { type: 'admin', userId: ctx.user!.id } : { type: 'customer', userId: ctx.user!.id };
    await transition(db, o, 'failed', actor, role === 'admin' ? 'cancelled_by_admin' : role === 'customer' ? 'cancelled_by_customer' : 'cancelled_by_agent', `Cancelled by ${who} for a refund: ${reason}`, { role },
      'cancelled_by_user_id = $4, cancelled_at = now(), cancelled_by_role = $5, cancel_reason = $6', [ctx.user!.id, role, reason]);
    const pay = o.payment_source === 'wallet' ? null : await one(`SELECT id FROM payments WHERE order_id = $1 AND status = 'success' ORDER BY id LIMIT 1`, [o.id], db);
    const refund = await one(`INSERT INTO refunds (order_id, payment_id, amount_minor, reason, status, requested_by_type, requested_by_user_id) VALUES ($1,$2,$3,$4,'requested',$5,$6) ON CONFLICT DO NOTHING RETURNING id`,
      [o.id, pay?.id ?? null, o.total_minor, `Cancelled by ${who}: ${reason}`, role === 'admin' ? 'admin' : 'customer', ctx.user!.id], db);
    await audit(ctx, `order.${role}_cancel`, 'order', o.reference, { status: heldStatus }, { status: 'failed', reason, role }, db);
    await notify({ userId: o.user_id, email: o.contact_email, orderId: o.id, type: 'order_failed', title: `Cancelled: order ${o.reference}`, body: `This order was cancelled while it was held, so a refund has been requested. Reference: ${o.reference}` }, db);
    return { refundId: refund?.id ? Number(refund.id) : null, wallet: o.payment_source === 'wallet' && !!o.user_id, paid: !!pay };
  });
  alertAdmins('Order cancelled', `${who} cancelled held order ${reference} and asked for a refund.`);
  return res;
}

/** An agent or reseller cancels a held order from their own store. */
export async function agentCancelOrder(ctx: Ctx, reference: string, reason: string) {
  const agent = await agentByUser(ctx.user!.id);
  if (!agent) throw new HttpError(403, 'This is for agents only', 'forbidden');
  const role: CancelRole = agent.parent_agent_id ? 'sub_agent' : 'agent';
  await cancelHeld(ctx, reference, role, `${role === 'sub_agent' ? 'reseller' : 'agent'} ${agent.store_name} (${ctx.user!.full_name})`, reason,
    (o) => Number(o.agent_id) === Number(agent.id) && !!o.via_store);
}

/** A signed-in customer cancels their own held order. */
export async function customerCancelOrder(ctx: Ctx, reference: string, reason: string) {
  await cancelHeld(ctx, reference, 'customer', `customer ${ctx.user!.full_name}`, reason, (o) => Number(o.user_id) === Number(ctx.user!.id));
}

/** Admin cancels a held order and the money goes back at once: to the wallet, or through Paystack to the Mobile Money or card that paid. */
export async function adminCancelOrder(ctx: Ctx, reference: string, reason: string, sendMoney = true) {
  const r = await cancelHeld(ctx, reference, 'admin', `admin ${ctx.user!.full_name}`, reason, () => true);
  if (r.wallet && r.refundId) await adminRefundToWallet(ctx, reference, { reason, refundId: r.refundId });
  else if (r.refundId && r.paid && (!sendMoney || await refundByHand())) {
    // Paid by hand: tell the customer now and ask for the Mobile Money number. No money moves.
    const o = await one('SELECT * FROM orders WHERE reference = $1', [reference]);
    await tellRefundNeeded(o, Number(o!.total_minor), true).catch((e) => log.warn('refund notice failed', { err: e }));
  } else if (r.refundId && r.paid) {
    try { await adminRefund(ctx, reference, { reason, refundId: r.refundId }); } catch (e) {
      const why = e instanceof HttpError ? e.message : 'Paystack did not answer.';
      throw new HttpError(502, `The order is cancelled, but the money was NOT sent. ${why} Open the order and tap Refund (send the money).`, 'refund_not_sent');
    }
  }
}

/**
 * Admin puts a held order back on its way ("Sending"), optionally to a chosen supplier (hold list).
 * The chosen supplier must be connected and switched on, and no earlier supplier request may still be open.
 */
export async function adminSendAgain(ctx: Ctx, reference: string, input: { note: string; supplierId?: number | null; supplierChecked?: boolean }) {
  const admin: Actor = { type: 'admin', userId: ctx.user!.id };
  await tx(async (db) => {
    const o = await loadForUpdate(db, reference);
    // An order still "Delivering" can be sent again only when the admin has checked with the supplier and ticked the box.
    const okStatus = ['paid', 'queued', 'needs_review', 'failed'].includes(o.status) || (o.status === 'processing' && !!input.supplierChecked);
    if (!okStatus) throw conflict(o.status === 'processing' ? 'This order is still being delivered. Check on the supplier site. If it was NOT delivered there, tick "I checked with the supplier: it was not delivered" and confirm again.' : `Only held, waiting or failed orders can be sent again (order is "${STATUS_LABEL[o.status as OrderStatus]}")`);
    if (!o.paid_at) throw conflict('This order is not paid yet, so it cannot be sent. Use "Check Paystack / supplier" first.');
    if (o.status === 'failed') {
      const openRefund = await one(`SELECT 1 FROM refunds WHERE order_id = $1 AND status IN ('requested','approved','processing','processed')`, [o.id], db);
      if (openRefund) throw conflict('This order already has a refund in progress or completed, so it cannot be sent again.');
    }
    const open = await q(`SELECT id, attempt_no FROM delivery_attempts WHERE order_id = $1 AND status IN ('sending','pending','unknown')`, [o.id], db);
    if (open.length) {
      if (!input.supplierChecked) throw conflict('The supplier has not given a final answer for this order. Check on the supplier site. If it was NOT delivered there, tick "I checked with the supplier: it was not delivered" and send again. If it was delivered, mark it Delivered instead.', 'supplier_check_required');
      await db.query(`UPDATE delivery_attempts SET status = 'failed', error_message = 'Closed by admin: checked with the supplier and it was not delivered', completed_at = now() WHERE order_id = $1 AND status IN ('sending','pending','unknown')`, [o.id]);
      await addEvent(db, o.id, 'attempt_closed', `Admin checked with the supplier and confirmed the earlier request (${open.length}) was not delivered`, admin);
    }
    if (!input.supplierChecked) { const h = await sentByHand(o.reference, db); if (h) throw conflict(`You already sent ${h.product} to ${o.recipient_phone} by hand after this order was paid (${h.reference}). If that was for this order, mark it Delivered. If this is a different order, tick "I checked with the supplier: it was not delivered" and send again.`, 'sent_by_hand'); }
    let supplierName: string | null = null;
    if (input.supplierId) {
      const s = await one('SELECT * FROM suppliers WHERE id = $1', [input.supplierId], db);
      if (!s || !s.is_enabled || !isAdapterReady(s.adapter)) throw conflict('That supplier is not connected and switched on, so it cannot take orders.');
      supplierName = s.name;
    }
    const set = input.supplierId ? 'route_supplier_id = $4' : '';
    const params = input.supplierId ? [input.supplierId] : [];
    const msg = `Admin sent the order again${supplierName ? ` to ${supplierName}` : ''}: ${input.note}`;
    if (o.status !== 'queued') await transition(db, o, 'queued', admin, 'admin_requeued', msg, { supplier_id: input.supplierId ?? null }, set, params);
    else {
      if (input.supplierId) await db.query('UPDATE orders SET route_supplier_id = $2, updated_at = now() WHERE id = $1', [o.id, input.supplierId]);
      await addEvent(db, o.id, 'admin_requeued', msg, admin, { supplier_id: input.supplierId ?? null });
    }
    await enqueue('fulfil', { orderId: o.id, retry: true }, { uniqueKey: `fulfil:${o.id}:send:${Date.now()}:${Math.random().toString(36).slice(2, 7)}` }, db);
    await audit(ctx, 'order.send_again', 'order', o.reference, { status: o.status }, { supplier_id: input.supplierId ?? null, note: input.note, closed_open_attempts: open.length }, db);
  });
}

/**
 * The supplier's own page shows the order as processing, but we never got its number back (their answer timed out), so it sat
 * under review. The admin says it is being sent. With the supplier's order number we follow it by ourselves until Delivered.
 */
export async function adminMarkSending(ctx: Ctx, reference: string, input: { supplierReference?: string | null }) {
  const admin: Actor = { type: 'admin', userId: ctx.user!.id }; const sref = input.supplierReference?.trim() || null; let attemptId = 0;
  await tx(async (db) => {
    const o = await loadForUpdate(db, reference);
    if (o.status !== 'needs_review') throw conflict(`Only an order under Reviewing can be moved to Sending (this one is "${STATUS_LABEL[o.status as OrderStatus]}")`);
    const last = await one(`SELECT a.*, s.name AS supplier_name FROM delivery_attempts a JOIN suppliers s ON s.id = a.supplier_id WHERE a.order_id = $1 ORDER BY a.attempt_no DESC LIMIT 1`, [o.id], db);
    if (!last || !['unknown', 'pending'].includes(last.status)) throw conflict('No supplier has this order right now, so it is not being sent. Choose a supplier and send it instead.', 'not_sent');
    if (sref) {
      const used = await one(`SELECT o.reference FROM delivery_attempts a JOIN orders o ON o.id = a.order_id WHERE a.supplier_reference = $1 AND a.supplier_id = $2 AND a.order_id <> $3`, [sref, last.supplier_id, o.id], db);
      if (used) throw conflict(`That supplier order number already belongs to ${used.reference}. Please check it again.`, 'ref_used');
    }
    await db.query(`UPDATE delivery_attempts SET status = 'pending', supplier_reference = COALESCE($2, supplier_reference), error_message = $3 WHERE id = $1`, [last.id, sref, `${last.supplier_name} has the order (confirmed by the admin). Waiting for delivery.`]);
    await transition(db, o, 'processing', admin, 'admin_sending', `Admin confirmed ${last.supplier_name} is sending it${sref ? ` (supplier order ${sref})` : ''}`);
    await audit(ctx, 'order.mark_sending', 'order', o.reference, { status: 'needs_review' }, { status: 'processing', supplier_reference: sref }, db);
    attemptId = sref || last.supplier_reference ? Number(last.id) : 0;
  });
  if (attemptId) await enqueue('check_delivery', { attemptId, n: 1 }, { uniqueKey: `check:${attemptId}:sending:${Date.now()}` });
  return { tracked: !!attemptId };
}

export type AdminTarget = 'delivered' | 'failed' | 'sending' | 'registering';
/** One entry point for the four states an admin can set; the customer and agent see the new word at once. */
export async function adminSetState(ctx: Ctx, reference: string, target: AdminTarget, input: { note: string; supplierChecked?: boolean; confirmationReference?: string | null; supplierId?: number | null }) {
  if (target === 'delivered') return adminRecordDelivery(ctx, reference, { note: input.note, confirmationReference: input.confirmationReference ?? null });
  if (target === 'failed') return adminMarkFailed(ctx, reference, { reason: input.note, supplierChecked: input.supplierChecked });
  if (target === 'registering') return adminSetRegistering(ctx, reference, input.note);
  return adminSendAgain(ctx, reference, { note: input.note, supplierId: input.supplierId ?? null, supplierChecked: input.supplierChecked });
}

// ---------- Job registration ----------
registerJob('fulfil', async (p) => fulfil(Number(p.orderId), { retry: !!p.retry }));
registerJob('check_delivery', async (p) => checkDelivery(Number(p.attemptId), Number(p.n || 1)));

/** Agents whose birthday is today (Ghana time is UTC): the agent gets a greeting and the owners are told to wish them well. Once a year each. */
export async function birthdayGreetings() {
  const now = new Date();
  const md = now.toISOString().slice(5, 10);
  const year = now.getUTCFullYear();
  const rows = await q<any>(`UPDATE agents SET birthday_greeted_year = $2 WHERE birth_date IS NOT NULL AND substr(birth_date, 6, 5) = $1 AND status IN ('active','paused') AND COALESCE(birthday_greeted_year, 0) < $2
      RETURNING id, user_id, store_name, name`, [md, year]);
  if (!rows.length) return;
  const staff = (await q<{ id: number }>(`SELECT id FROM users WHERE role <> 'customer' AND status = 'active'`)).map((u) => Number(u.id)); const bySms = !!((await getSetting('agents')) as any)?.birthday_sms;
  for (const a of rows) {
    if (bySms) await (await import('./birthdays.js')).birthdaySms(null, Number(a.id), now).catch((e) => log.warn('birthday sms failed', { err: e }));
    const first = String(a.name || '').trim().split(/\s+/)[0] || 'friend';
    const title = `Happy birthday, ${first}! \u{1F382}`;
    const body = 'Everyone at AIG Data Solution wishes you a blessed year ahead. Thank you for selling with us.';
    await notify({ userId: Number(a.user_id), type: 'birthday', title, body });
    await queueUserPush([Number(a.user_id)], { title, body, url: '/agent', tag: 'birthday' }, `birthday:${a.id}:${year}`);
    for (const sid of staff) await notify({ userId: sid, type: 'birthday', title: `\u{1F382} Birthday today: ${a.store_name || a.name}`, body: `${a.name} is celebrating a birthday today. Open Agents, Birthdays, to send an SMS or free data.` }).catch(() => {});
    if (staff.length) await queueUserPush(staff, { title: `\u{1F382} Birthday today: ${a.store_name || a.name}`, body: `${a.name} (${a.store_name || 'agent'}) is celebrating a birthday today. Send an SMS or free data.`, url: '/admin/agents?tab=birthdays', tag: 'birthday-admin' }, `birthday-admin:${a.id}:${year}`);
  }
}

/**
 * An order was started but not paid within 10 minutes: tell the owners and staff once, with the order, the numbers and the
 * Paystack reference, so a customer who got stuck (or paid the wrong way) can be followed up.
 */
export async function unpaidOrderAlerts() {
  const rows = await q<any>(`UPDATE orders o SET unpaid_alerted_at = now()
      WHERE o.status = 'pending_payment' AND o.unpaid_alerted_at IS NULL AND o.created_at < now() - interval '10 minutes' AND o.created_at > now() - interval '12 hours'
        AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id AND p.status = 'success')
      RETURNING o.id, o.reference, o.recipient_phone, o.contact_phone, o.contact_email, o.total_minor, o.network_code, o.created_at, o.is_test, o.payment_source,
        o.product_snapshot->>'name' AS product, (SELECT u.full_name FROM users u WHERE u.id = o.user_id) AS buyer, (SELECT a.user_id FROM agents a WHERE a.id = o.agent_id) AS store_user,
        (SELECT p.provider_reference FROM payments p WHERE p.order_id = o.id ORDER BY p.id DESC LIMIT 1) AS pay_ref,
        (SELECT p.channel FROM payments p WHERE p.order_id = o.id ORDER BY p.id DESC LIMIT 1) AS pay_channel`);
  if (!rows.length) return;
  const staff = (await q<{ id: number }>(`SELECT id FROM users WHERE role IN ('owner', 'admin') AND status = 'active'`)).map((u) => Number(u.id));
  for (const o of rows) {
    const t = new Date(o.created_at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Accra' });
    const contact = o.contact_phone || (String(o.contact_email || '').startsWith('guest') ? null : o.contact_email) || 'guest';
    const title = `Unpaid order at ${t}: ${o.product || 'bundle'} ${o.network_code}`;
    const body = `Order ${o.reference}${o.is_test ? ' (test)' : ''} was started at ${t} but not paid. Bundle: ${o.product || '?'} ${o.network_code} for ${o.recipient_phone}, GHS ${(Number(o.total_minor) / 100).toFixed(2)}. Customer: ${o.buyer ? o.buyer + ', ' : ''}${contact}. Payment ref: ${o.pay_ref || 'none'}${o.pay_channel ? ' (' + o.pay_channel + ')' : ''}.`;
    await q(`INSERT INTO order_events (order_id, event_type, message, actor_type, data) VALUES ($1,'unpaid_alert',$2,'system',$3)`, [o.id, `Not paid 10 minutes after it was started at ${t}. Admins were notified. Paystack ref: ${o.pay_ref || 'none'}.`, JSON.stringify({ payRef: o.pay_ref, recipient: o.recipient_phone, contact: contact })]).catch(() => {});
    for (const sid of staff) await notify({ userId: sid, type: 'unpaid_order', title, body }).catch(() => {});
    if (staff.length) await queueUserPush(staff, { title, body, url: '/admin/orders', tag: 'unpaid-order' }, `unpaid:${o.id}`);
    // The store owner is told too (bundle, number, amount, time only). The record with the payment reference stays with the admins.
    if (o.store_user) {
      const sbody = `An order from your store was started at ${t} but not paid: ${o.product || 'bundle'} ${o.network_code} for ${o.recipient_phone}, GHS ${(Number(o.total_minor) / 100).toFixed(2)}.`;
      await notify({ userId: Number(o.store_user), type: 'unpaid_order', title, body: sbody }).catch(() => {});
      await queueUserPush([Number(o.store_user)], { title, body: sbody, url: '/agent', tag: 'unpaid-order' }, `unpaid-store:${o.id}`).catch(() => {});
    }
  }
}


/** The admin sent the refund by hand (for example to the customer's Mobile Money) and marks the failed order as refunded. */
export async function adminMarkRefunded(ctx: Ctx, reference: string, input: { note: string; refundId?: number }) {
  await tx(async (db) => {
    const o = await loadForUpdate(db, reference);
    // The customer paid twice for one order: only the second payment goes back, and the order itself stays as it is.
    const twice = input.refundId ? await one(`SELECT * FROM refunds WHERE id = $1 AND order_id = $2 AND reason LIKE 'Duplicate payment%' FOR UPDATE`, [input.refundId, o.id], db) : null;
    if (twice) {
      if (!['requested', 'approved'].includes(twice.status)) throw conflict('This refund was already handled');
      await db.query(`UPDATE refunds SET status = 'processed', reviewed_by_user_id = $2, reviewed_at = now(), processed_at = now(), notes = $3, updated_at = now() WHERE id = $1`, [twice.id, ctx.user!.id, `Refunded by hand: ${input.note}`]);
      await addEvent(db, o.id, 'refund_processed', `Admin sent back the second payment (${formatGhs(twice.amount_minor)}) by hand: ${input.note}`, { type: 'admin', userId: ctx.user!.id });
      await audit(ctx, 'order.mark_refunded', 'order', o.reference, null, input, db);
      return;
    }
    if (o.status !== 'failed') throw conflict(o.status === 'refunded' ? 'This order is already marked as refunded.' : 'Only a failed order can be marked as refunded. Mark the delivery as failed first.');
    const unresolved = await one(`SELECT 1 FROM delivery_attempts WHERE order_id = $1 AND status IN ('sending','pending','unknown')`, [o.id], db);
    if (unresolved) throw conflict('A supplier request has no final result. It may have been delivered. Resolve it first.');
    const payment = await one(`SELECT * FROM payments WHERE order_id = $1 AND status = 'success' ORDER BY id LIMIT 1`, [o.id], db);
    const open = await one(`SELECT id, status FROM refunds WHERE order_id = $1 AND status NOT IN ('rejected','failed') ORDER BY id DESC LIMIT 1 FOR UPDATE`, [o.id], db);
    if (open && !['requested', 'approved'].includes(open.status)) throw conflict('A refund is already open for this order.');
    const amount = Number(payment?.amount_minor ?? o.total_minor);
    if (open) {
      // A request is already waiting (from the customer or from you): this closes it as refunded.
      await db.query(`UPDATE refunds SET status = 'processed', reviewed_by_user_id = $2, reviewed_at = now(), processed_at = now(), notes = $3, updated_at = now() WHERE id = $1`, [open.id, ctx.user!.id, `Refunded by hand: ${input.note}`]);
    } else {
      await db.query(`INSERT INTO refunds (order_id, payment_id, amount_minor, reason, status, requested_by_type, requested_by_user_id, reviewed_by_user_id, reviewed_at, processed_at, notes)
      VALUES ($1,$2,$3,$4,'processed','admin',$5,$5,now(),now(),$4)`, [o.id, payment?.id ?? null, amount, `Refunded by hand: ${input.note}`, ctx.user!.id]);
    }
    await transition(db, o, 'refund_pending', { type: 'admin', userId: ctx.user!.id }, 'refund_started', `Admin refunded ${formatGhs(amount)} by hand: ${input.note}`);
    await transition(db, o, 'refunded', { type: 'admin', userId: ctx.user!.id }, 'refunded', `Marked as refunded by the admin (${formatGhs(amount)}). ${input.note}`);
    await reverseStoreProfit(db, o);
    await rewardsOnRefund(db, o);
    await audit(ctx, 'order.mark_refunded', 'order', o.reference, null, input, db);
    await notify({ userId: o.user_id, email: o.contact_email, orderId: o.id, type: 'order_refunded', title: `Refunded: order ${o.reference}`, body: `This order could not be delivered and your ${formatGhs(amount)} has been refunded.` });
  });
}


// ---------- Refund requests and investigation marks ----------
export const REFUND_WAIT_HOURS = 24;

/** When the order last became failed (null if never). */
export async function failedSince(orderId: number, db: Queryable = pool): Promise<Date | null> {
  const e = await one<{ created_at: Date }>(`SELECT created_at FROM order_events WHERE order_id = $1 AND (to_status = 'failed' OR event_type = 'number_refused') ORDER BY id DESC LIMIT 1`, [orderId], db);
  return e ? new Date(e.created_at) : null;
}

/** What the customer can do about a failed order: ask for a refund once it has been failed for 24 hours. */
/**
 * The note the admin typed when refunding, for the customer to read. What a customer typed, how a refund was paid by hand,
 * who did it and what Paystack answered are left out, and any phone number inside the note is hidden.
 */
export function refundWords(r: { reason?: string | null; notes?: string | null; requested_by_type?: string | null } | null | undefined): string | null {
  if (!r) return null;
  const clean = (v: string) => v.split(' | Paystack:')[0]!.replace(/^(Refunded to wallet|Refund needed|Cancelled by admin[^:]*):\s*/i, '').replace(/\+?\d[\d\s-]{6,}\d/g, '•••').trim();
  const usable = (v: string) => v.length >= 5 && !/^(Refunded by hand|Refunded to wallet$|Duplicate payment|Cancelled by|Customer request|Refund approved after review$)/i.test(v);
  const said = [r.notes || '', r.requested_by_type === 'admin' ? r.reason || '' : ''].map(clean).find(usable);
  return said ? said.slice(0, 300) : null;
}
/** The refund notes for a list of orders whose money is going back, by reference. */
export async function refundWordsFor(rows: { reference: string; status: string }[]): Promise<Map<string, string>> {
  const refs = rows.filter((o) => ['failed', 'refund_pending', 'refunded'].includes(o.status)).map((o) => o.reference);
  if (!refs.length) return new Map();
  const found = await q(`SELECT DISTINCT ON (o.id) o.reference, r.reason, r.notes, r.requested_by_type FROM refunds r JOIN orders o ON o.id = r.order_id WHERE o.reference = ANY($1::text[]) AND r.status IN ('requested','approved','processing','processed') ORDER BY o.id, r.id DESC`, [refs]);
  return new Map(found.map((r: any) => [r.reference, refundWords(r)] as const).filter((x): x is readonly [string, string] => !!x[1]));
}
// By hand we need a Mobile Money number. Through Paystack the money goes back to whoever paid, so the transaction ID is enough.
const refundStateSql = (byHand: boolean) => `CASE WHEN o.payment_source = 'wallet' THEN 'wallet' WHEN r.status = 'requested' AND r.payout_momo IS NULL${byHand ? '' : ' AND r.proof_txn IS NULL'} THEN 'number' ELSE 'waiting' END`;
/** For lists: marks each failed order that has an open refund (o.refund_state), so its status says Refund and not Pending. */
export async function withRefundState<T extends { reference: string; status: string }>(rows: T[]): Promise<(T & { refund_state?: RefundState })[]> {
  const refs = rows.filter((o) => o.status === 'failed').map((o) => o.reference);
  if (!refs.length) return rows;
  const found = await q(`SELECT DISTINCT ON (o.id) o.reference, ${refundStateSql(await refundByHand())} AS s FROM refunds r JOIN orders o ON o.id = r.order_id WHERE o.reference = ANY($1::text[]) AND r.status IN ('requested','approved','processing') ORDER BY o.id, r.id DESC`, [refs]);
  const m = new Map(found.map((r: any) => [r.reference, r.s as RefundState]));
  return rows.map((o) => (m.has(o.reference) ? { ...o, refund_state: m.get(o.reference) } : o));
}
export async function refundOffer(o: any, db: Queryable = pool): Promise<{ canRequest: boolean; hoursLeft: number; needsMomo: boolean; needsTxn?: boolean; numberNeeded?: boolean }> {
  const paid = o.payment_source !== 'wallet'; const byHand = paid && await refundByHand();
  // Only an order that customers see as Pending. Sending, Reviewing, Delivered and unpaid orders have no refund button.
  if (o.status !== 'failed' || !o.paid_at) return { canRequest: false, hoursLeft: 0, needsMomo: false };
  const open = await one(`SELECT status, payout_momo, proof_txn FROM refunds WHERE order_id = $1 AND status NOT IN ('rejected','failed') ORDER BY id DESC LIMIT 1`, [o.id], db);
  // The admin already decided to refund: no 24 hour wait, we only need to know where to send the money.
  if (open?.status === 'requested' && !open.payout_momo && (byHand || !open.proof_txn) && paid && o.status === 'failed') return { canRequest: true, hoursLeft: 0, needsMomo: byHand, needsTxn: !open.proof_txn, numberNeeded: true };
  if (open) return { canRequest: false, hoursLeft: 0, needsMomo: false };
  const since = await failedSince(Number(o.id), db);
  const left = since ? Math.max(0, Math.ceil(REFUND_WAIT_HOURS - (Date.now() - since.getTime()) / 3_600_000)) : REFUND_WAIT_HOURS;
  return { canRequest: left === 0, hoursLeft: left, needsMomo: byHand, needsTxn: paid };
}

/** The customer asks for their money back on an order that stayed failed for 24 hours. Goes to the admin; nothing is paid automatically. */
export async function customerRequestRefund(ctx: Ctx, reference: string, input: { momo?: string | null; name?: string | null; paidTime?: string | null; txnId?: string | null }) {
  await tx(async (db) => {
    let o = await loadForUpdate(db, reference);
    if (o.status !== 'failed') throw conflict(o.status === 'successful' ? 'This order was already delivered, so it cannot be refunded.' : 'Only an order that shows Pending can ask for a refund.');
    const offer = await refundOffer(o, db);
    if (!offer.canRequest) throw conflict(offer.hoursLeft > 0 ? `You can ask for a refund after ${REFUND_WAIT_HOURS} hours. Please check again in about ${offer.hoursLeft} hour${offer.hoursLeft === 1 ? '' : 's'}.` : 'A refund is already being handled for this order.');
    const unresolved = await one(`SELECT 1 FROM delivery_attempts WHERE order_id = $1 AND status IN ('sending','pending','unknown')`, [o.id], db);
    if (unresolved) throw conflict('We are still checking this order with the supplier. Please try again later.');
    if (offer.needsMomo && (!input.momo || !input.name)) throw new HttpError(400, 'Enter the Mobile Money number and the name on it', 'momo_required');
    if (offer.needsTxn && !input.txnId) throw new HttpError(400, 'Enter the transaction ID from your Mobile Money message, so we know you are the one who paid', 'proof_required');
    const payment = await one(`SELECT id, amount_minor FROM payments WHERE order_id = $1 AND status = 'success' ORDER BY id LIMIT 1`, [o.id], db);
    const amount = Number(payment?.amount_minor ?? o.total_minor);
    if (offer.numberNeeded) {
      await db.query(`UPDATE refunds SET payout_momo = $2, payout_name = $3, proof_time = COALESCE($4, proof_time), proof_txn = COALESCE($5, proof_txn), updated_at = now() WHERE id = (SELECT id FROM refunds WHERE order_id = $1 AND status = 'requested' AND payout_momo IS NULL ORDER BY id DESC LIMIT 1)`,
        [o.id, input.momo ?? null, input.name ?? null, input.paidTime ?? null, input.txnId ?? null]);
    } else try {
      await db.query(`INSERT INTO refunds (order_id, payment_id, amount_minor, reason, status, requested_by_type, requested_by_user_id, payout_momo, payout_name, proof_time, proof_txn)
        VALUES ($1,$2,$3,$4,'requested','customer',$5,$6,$7,$8,$9)`, [o.id, payment?.id ?? null, amount, `Customer asked for a refund (failed for ${REFUND_WAIT_HOURS}+ hours)`, ctx.user?.id ?? null, input.momo ?? null, input.name ?? null, input.paidTime ?? null, input.txnId ?? null]);
    } catch (e) {
      if (isUniqueViolation(e)) throw conflict('A refund is already being handled for this order.');
      throw e;
    }
    await addEvent(db, o.id, 'refund_requested', offer.needsMomo ? `Customer asked for a refund to MoMo ${input.momo} (${input.name})${input.paidTime ? `, says they paid at ${input.paidTime}` : ''}${input.txnId ? `, MoMo ID ${input.txnId}` : ''}` : offer.needsTxn || offer.numberNeeded ? `Customer sent the refund details, transaction ID ${input.txnId}${input.paidTime ? `, says they paid at ${input.paidTime}` : ''}` : 'Customer asked for a refund to their wallet', { type: 'customer', userId: ctx.user?.id ?? null });
    await alertAdmins(offer.numberNeeded ? `Refund details received: ${o.reference}` : `Refund asked: ${o.reference}`, `${offer.numberNeeded ? 'Send' : 'A customer asked for'} a refund of ${formatGhs(amount)} on ${o.reference}${offer.needsMomo ? ` to MoMo ${input.momo} (${input.name})` : ''}.${offer.needsMomo && offer.numberNeeded ? ' After you send it, open the order and tap I have sent the money.' : !offer.needsMomo && offer.needsTxn !== undefined ? ' Open Cancelled & refunds, check it and tap Approve and send.' : ''}`).catch(() => {});
  });
}

/** The admin marks a failed order as needing a refund before the customer can ask (for example inside the first 24 hours). */
export async function adminRefundNeeded(ctx: Ctx, reference: string, input: { note: string; momo?: string | null; name?: string | null; supplierChecked?: boolean }) {
  const told = await tx(async (db) => {
    let o = await loadForUpdate(db, reference);
    if (o.status === 'needs_review' || o.status === 'queued' || longSending(o)) {
      // Orders "Being checked": the admin says it was not delivered. Close the open supplier request, then mark it failed.
      const last = await one('SELECT * FROM delivery_attempts WHERE order_id = $1 ORDER BY attempt_no DESC LIMIT 1', [o.id], db);
      if (last && last.status === 'sending') throw conflict('A supplier request is still in progress. Wait for its result.');
      if (last?.status === 'unknown' || last?.status === 'pending') {
        if (!input.supplierChecked) throw conflict('Confirm you checked with the supplier that this order was NOT delivered.', 'supplier_check_required');
        await db.query(`UPDATE delivery_attempts SET status = 'failed', completed_at = now(), error_message = $2 WHERE id = $1`, [last.id, `Admin confirmed not delivered: ${input.note}`]);
      }
      await transition(db, o, 'failed', { type: 'admin', userId: ctx.user!.id }, 'marked_failed', `Admin marked delivery as failed (refund needed): ${input.note}`);
      o = await loadForUpdate(db, reference);
    }
    if (o.status !== 'failed') throw conflict('Only a failed order or an order being checked can be marked as needing a refund.');
    const unresolved = await one(`SELECT 1 FROM delivery_attempts WHERE order_id = $1 AND status IN ('sending','pending','unknown')`, [o.id], db);
    if (unresolved) throw conflict('A supplier request has no final result. It may have been delivered. Resolve it first.');
    const payment = await one(`SELECT id, amount_minor FROM payments WHERE order_id = $1 AND status = 'success' ORDER BY id LIMIT 1`, [o.id], db);
    const amount = Number(payment?.amount_minor ?? o.total_minor);
    try {
      await db.query(`INSERT INTO refunds (order_id, payment_id, amount_minor, reason, status, requested_by_type, requested_by_user_id, payout_momo, payout_name)
        VALUES ($1,$2,$3,$4,'requested','admin',$5,$6,$7)`, [o.id, payment?.id ?? null, amount, `Refund needed: ${input.note}`, ctx.user!.id, input.momo || null, input.name || null]);
    } catch (e) {
      if (isUniqueViolation(e)) throw conflict('A refund is already open for this order.');
      throw e;
    }
    await addEvent(db, o.id, 'refund_needed', `Admin marked a refund as needed: ${input.note}`, { type: 'admin', userId: ctx.user!.id });
    await audit(ctx, 'order.refund_needed', 'order', o.reference, null, input, db);
    return { o, amount, needNumber: o.payment_source !== 'wallet' && !input.momo };
  });
  await tellRefundNeeded(told.o, told.amount, told.needNumber).catch((e) => log.warn('refund notice failed', { err: e }));
}

/** Tells the buyer (in the app, on their phone, by email and by SMS) and the agent and reseller of the store that the money is going back, and what to do. */
async function tellRefundNeeded(o: any, amount: number, needNumber: boolean) {
  const byHand = await refundByHand();
  const what = `${o.product_snapshot?.name ?? 'bundle'} to ${o.recipient_phone}`;
  const link = `${config.publicBaseUrl}/track?ref=${o.reference}`;
  const todo = needNumber ? (byHand ? 'Send us the Mobile Money number for your refund' : 'The money goes back to the number or card that paid. Send us the transaction ID') : o.payment_source === 'wallet' ? 'The money goes back to your wallet' : 'The money will be sent to your Mobile Money number';
  const title = `Refund for order ${o.reference}`;
  const body = `Your ${what} was not delivered, so we are giving you back ${formatGhs(amount)}. ${todo}${needNumber ? `: ${link}` : '.'}`;
  await notify({ userId: o.user_id, orderId: o.id, type: 'order_refund', title, body });
  if (o.contact_email) void sendEmail(String(o.contact_email), title, body);
  const u = o.user_id ? await one('SELECT phone FROM users WHERE id = $1', [o.user_id]) : null;
  const phone = o.contact_phone || u?.phone || o.recipient_phone;
  const ms = await getSetting('messaging'); const sms = smsProvider(ms.sms_provider);
  if (phone && sms.connected()) void sms.send([String(phone)], `AIG Data: your ${what} was not delivered. We are refunding ${formatGhs(amount)}. ${needNumber ? byHand ? `Send your MoMo number here: ${link}` : `Send your transaction ID here: ${link}` : `${todo}.`}`, ms.sender_id || 'AIG').then((r) => { if (!r.ok) log.warn('refund sms not sent', { message: r.message }); });
  if (!o.via_store) return;
  for (const id of [o.agent_id, o.parent_agent_id].filter(Boolean)) {
    const ag = await one('SELECT user_id FROM agents WHERE id = $1', [id]);
    if (!ag || Number(ag.user_id) === Number(o.user_id)) continue;
    const t = `Refund needed: order ${o.reference}`;
    const b = `${what}, sold ${Number(id) === Number(o.agent_id) ? 'in your store' : 'by your reseller'}, was not delivered. The customer gets ${formatGhs(amount)} back.${needNumber ? ` Ask them to open ${link} and send their ${byHand ? 'Mobile Money number' : 'transaction ID'}.` : ''}`;
    await notify({ userId: Number(ag.user_id), type: 'store_refund', title: t, body: b });
    await queueUserPush([Number(ag.user_id)], { title: '💸 ' + t, body: b, url: '/agent/orders', tag: `store-refund-${o.reference}` }, `push-store-refund:${o.id}:${id}`);
  }
}

/** Put an order under investigation (or take it off). The customer sees "Under investigation" on their order. */
export async function adminSetInvestigation(ctx: Ctx, reference: string, input: { on: boolean; note: string }) {
  await tx(async (db) => {
    const o = await loadForUpdate(db, reference);
    if (input.on) await db.query(`UPDATE orders SET investigating_at = COALESCE(investigating_at, now()), investigation_note = $2, updated_at = now() WHERE id = $1`, [o.id, input.note]);
    else await db.query(`UPDATE orders SET investigating_at = NULL, investigation_note = NULL, updated_at = now() WHERE id = $1`, [o.id]);
    await addEvent(db, o.id, input.on ? 'investigation_started' : 'investigation_ended', input.on ? `Admin put this order under investigation: ${input.note}` : `Admin finished the investigation: ${input.note}`, { type: 'admin', userId: ctx.user!.id });
    await audit(ctx, input.on ? 'order.investigate' : 'order.investigate_end', 'order', o.reference, null, input, db);
  });
}
