import { memo } from '../lib/memo.js';
import { z } from 'zod';
import { paymentsMode } from '../config.js';
import { one, q, isUniqueViolation } from '../db/pool.js';
import { accessToken, getDummyHash, hashPassword, humanCode, randomToken, safeEqual, sha256, verifyPassword } from '../lib/crypto.js';
import { log } from '../lib/log.js';
import { maskPhone, normalizeGhPhone, page, zEmail, zId, zName, zNetwork, zPassword, zPhone, zText } from '../lib/util.js';
import { HttpError, conflict, notFound, type Ctx, type Router } from '../http/core.js';
import { hit, loginFailure, rateLimit } from '../http/security.js';
import { passkeyList, registrationOptions, registrationVerify, loginOptions, loginVerify } from '../services/passkeys.js';
import { createSession, destroySession, permissionsFor, requireUser, revokeAllSessions, type SessionUser } from '../auth/sessions.js';
import { paymentProvider } from '../payments/provider.js';
import { audit } from '../services/audit.js';
import { alertAdmins, emailConfigured, sendEmail } from '../services/notify.js';
import { assertInstantNumber, confirmPayment, createOrder, customerRequestRefund, priceOrder, refundOffer, retryPayment, stillWaiting, withRefundState, refundWordsFor } from '../services/orders.js';
import { attachReferral } from '../services/rewards.js';
import { publicGift } from '../services/refgift.js';
import { customerStatus, customerTimeline } from '../services/status.js';
import { estimateAll, estimateDelivery } from '../services/eta.js';
import { trackServices } from '../services/serviceorders.js';
import { checkNumber, numberBlocked, numberState, recordBlockedNumber, registeredName, supplierUnverified, trialEnabled } from '../services/numbers.js';
import { verifySecondFactor } from '../services/totp.js';
import { assertNotLocked, clearFailedLogins, recordFailedLogin, recordStaffDevice } from '../services/security.js';
import { storeQuote, phoneBelongsToAgent } from '../services/agents.js';
import { getSetting, getSettings, foundersOf, channelOf } from '../services/settings.js';
import { config } from '../config.js';
import { expressOn, expressProducts } from '../services/express.js';
import { tx } from '../db/pool.js';

const publicUser = (u: SessionUser) => ({ id: u.id, email: u.email, fullName: u.full_name, phone: u.phone, role: u.role, permissions: permissionsFor(u), twoStep: !!u.totp });

function publicProduct(p: any) {
  return {
    id: p.id, kind: p.kind, network: p.network_code, name: p.name, category: p.category, dataMb: p.data_mb, validity: p.validity_label,
    priceMinor: p.price_minor, feeMinor: p.fee_minor, currency: p.currency, soldOut: !!p.sold_out,
    airtimeMinMinor: p.airtime_min_minor, airtimeMaxMinor: p.airtime_max_minor, airtimeFeeBps: p.airtime_fee_bps,
  };
}

/**
 * Customer-safe view of an order (no internal costs, no admin notes). The status is the customer word:
 * once paid it is only ever sending, registering, delivered or failed.
 */
export async function publicOrder(o: any) {
  const events = await q(`SELECT event_type, to_status, created_at FROM order_events WHERE order_id = $1 AND to_status IS NOT NULL ORDER BY id`, [o.id]);
  const payment = await one(`SELECT channel, status, paid_at FROM payments WHERE order_id = $1 AND status = 'success' ORDER BY id LIMIT 1`, [o.id]);
  const refund = await one(`SELECT status, amount_minor, created_at, notes, provider_refund_id FROM refunds WHERE order_id = $1 ORDER BY id DESC LIMIT 1`, [o.id]);
  const offer = await refundOffer(o);
  const refundState = (await withRefundState([o]))[0]!.refund_state ?? null;
  const cs = customerStatus(o.status, refundState, !!o.free_code_id);
  const store = o.via_store && o.agent_id ? await one('SELECT store_name, slug, whatsapp_group FROM agents WHERE id = $1', [o.agent_id]) : null;
  const eta = cs.status === 'sending' ? await estimateDelivery(o.network_code) : null;
  return {
    reference: o.reference, status: cs.status, statusLabel: cs.label, refundNote: cs.refundNote, kind: o.kind, network: o.network_code,
    product: o.product_snapshot, recipientPhone: o.recipient_phone, faceValueMinor: o.face_value_minor,
    priceMinor: Number(o.price_minor) + Number(o.discount_minor ?? 0), feeMinor: o.fee_minor, totalMinor: o.total_minor, currency: o.currency, discountMinor: Number(o.discount_minor ?? 0),
    discounts: [
      ...(Number(o.discount_minor) > 0 ? [{ label: 'Store promo', minor: Number(o.discount_minor) }] : []),
      ...(Number(o.platform_discount_minor) > 0 ? [{ label: 'Promo code', minor: Number(o.platform_discount_minor) }] : []),
      ...(Number(o.reward_discount_minor) > 0 ? [{ label: 'Referral reward', minor: Number(o.reward_discount_minor) }] : []),
      ...(Number(o.invite_credit_minor) > 0 ? [{ label: 'Invite credit', minor: Number(o.invite_credit_minor) }] : []),
    ],
    isTest: o.is_test, createdAt: o.created_at, paidAt: o.paid_at, deliveredAt: o.delivered_at,
    paymentChannel: o.payment_source === 'wallet' ? 'wallet' : payment?.channel ?? null, paymentSource: o.payment_source ?? 'paystack', contactEmail: o.contact_email,
    timeline: customerTimeline(events),
    investigating: !!o.investigating_at, refundState: o.status === 'failed' ? refundState : null,
    refundReason: (await refundWordsFor([o])).get(o.reference) ?? null,
    refundOffer: o.status === 'failed' || offer.canRequest || offer.hoursLeft > 0 ? offer : null,
    refund: refund ? { slow: !!refund.provider_refund_id, status: refund.status, amountMinor: refund.amount_minor, requestedAt: refund.created_at, toWallet: o.payment_source === 'wallet' } : null,
    eta: eta ? { minutes: eta.minutes, text: eta.text, source: eta.source } : null,
    store: store ? { name: store.store_name, slug: store.slug, whatsappGroup: store.whatsapp_group || null } : null,
  };
}

/** Guest access: the order link carries an HMAC token. Signed-in owners and staff don't need it. */
export async function loadOrderForViewer(ctx: Ctx, reference: string) {
  const o = await one('SELECT * FROM orders WHERE reference = $1', [String(reference).toUpperCase()]);
  if (!o) throw notFound('Order not found');
  const token = ctx.query.get('t') || String(ctx.req.headers['x-order-token'] || '');
  const owner = ctx.user && o.user_id === ctx.user.id;
  const staff = ctx.user && ctx.user.role !== 'customer' && ctx.user.status === 'active';
  if (!owner && !staff && !(token && safeEqual(sha256(token), o.access_token_hash))) throw notFound('Order not found');
  return o;
}

const checkoutSchema = z.object({
  idempotency_key: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/, 'Invalid checkout session'),
  product_id: zId,
  network_code: zNetwork,
  recipient_phone: zPhone,
  amount_minor: z.number().int().positive().optional(),
  email: zEmail.optional(),
  contact_phone: zPhone.optional(),
  referral_code: z.string().trim().max(20).optional(),
  gift_code: z.string().trim().max(12).optional(),
  payment_method: z.enum(['mobile_money', 'card', 'wallet']).optional(),
  store_slug: z.string().trim().toLowerCase().max(30).optional(),
  promo_code: z.string().trim().max(24).optional(),
  promo_codes: z.array(z.string().trim().max(24)).max(2).optional(),
  invite_token: z.string().trim().max(16).optional(),
  group_slug: z.string().trim().toLowerCase().max(30).optional(),
  payer_phone: zPhone.optional(),
  trial_accepted: z.boolean().optional(),
  signed_in: z.boolean().optional(),
  refund_momo: zPhone.optional(),
});

export function registerPublicRoutes(r: Router) {
  r.get('/api/health', async () => {
    await q('SELECT 1');
    return { ok: true };
  });

  r.get('/api/public/config', async (ctx) => {
    const { s, networks, express, instant } = await memo('config', config.isTest ? 0 : 8_000, async () => ({ s: await getSettings(), express: await expressOn(), instant: await expressOn('instant'), networks: await q('SELECT code, name, prefixes FROM networks WHERE is_active ORDER BY sort_order') }));
    const mode = paymentsMode();
    ctx.json(200, {
      business: { name: s.business.name, tagline: s.business.tagline, supportEmail: s.business.support_email, supportPhone: s.business.support_phone, whatsappNumber: s.business.whatsapp_number, whatsappChannel: channelOf(s.business), address: s.business.address, showFounders: s.business.show_founders, founders: s.business.show_founders ? foundersOf(s.business) : [] },
      maintenance: s.maintenance,
      notice: s.notice?.enabled && s.notice.message ? { enabled: true, message: s.notice.message } : { enabled: false, message: '' },
      referGift: await publicGift(),
      netBreak: { title: s.netbreak?.title || '', text: s.netbreak?.text || '', off: !!s.netbreak?.off },
      noCharge: s.nocharge?.enabled !== false && s.nocharge?.message ? { enabled: true, message: s.nocharge.message } : { enabled: false, message: '' },
      networks,
      payments: { enabled: mode !== 'not_configured', testMode: mode !== 'live' },
      agentsEnabled: !!s.agents?.enabled,
      communityOn: s.community?.enabled !== false,
      offers: { spin: s.offers?.spin !== false, promo: s.offers?.promo !== false, free: s.offers?.free !== false },
      spinOn: s.rewards?.spin?.enabled !== false, spinMinOrderMinor: Number(s.rewards?.spin?.min_order_minor ?? 0),
      shaizyOn: s.shaizy?.enabled !== false,
      expressOn: express,
      instantOn: instant,
      wallet: { enabled: !!s.wallet?.enabled, minDepositMinor: s.wallet?.min_deposit_minor ?? 100, maxDepositMinor: s.wallet?.max_deposit_minor ?? 500000 },
      refundWindowDays: s.policies.refund_window_days,
      paymentNumbers: s.business.payment_numbers ?? [],
      brand: { primary: s.brand?.primary ?? '#0A3D2C', accent: s.brand?.accent ?? '#E0B040', shortName: s.brand?.short_name ?? 'AIG Data', logoUrl: s.brand?.logo_asset_id ? `/api/public/media/${s.brand.logo_asset_id}` : null },
      homepage: s.homepage ? { kicker: s.homepage.kicker, headline: s.homepage.headline, lead: s.homepage.lead,
        banner: s.homepage.banner?.enabled ? { title: s.homepage.banner.title, text: s.homepage.banner.text, ctaLabel: s.homepage.banner.cta_label, ctaUrl: s.homepage.banner.cta_url, imageUrl: s.homepage.banner.image_asset_id ? `/api/public/media/${s.homepage.banner.image_asset_id}` : null } : null,
        welcome: s.homepage.welcome?.enabled && s.homepage.welcome.text ? { text: s.homepage.welcome.text, bg: s.homepage.welcome.bg, color: s.homepage.welcome.color, font: s.homepage.welcome.font } : null,
        heroPhotosOff: !!s.homepage.hero_photos_off,
        heroPhotos: (s.homepage.hero_photos ?? []).map((f: any) => `/api/public/media/${f.image_asset_id}`),
        flyers: (s.homepage.flyers ?? []).map((f: any) => ({ imageUrl: `/api/public/media/${f.image_asset_id}`, link: f.link || '' })) } : null,
      marquee: s.marquee ? { enabled: !!s.marquee.enabled, liveFacts: !!s.marquee.live_facts, items: s.marquee.items ?? [] } : { enabled: false, liveFacts: false, items: [] },
      customPages: Object.fromEntries(Object.entries(s.pages ?? {}).map(([k, v]) => [k, !!v])),
    }, { 'Cache-Control': 'public, max-age=30' });
  });

  r.get('/api/public/products', async (ctx) => {
    const kind = ctx.query.get('kind');
    const network = ctx.query.get('network');
    const rows = await memo(`products:${kind || ''}:${network || ''}`, config.isTest ? 0 : 8_000, () => q(`SELECT p.* FROM products p JOIN networks n ON n.code = p.network_code AND n.is_active
       WHERE p.status = 'live' AND ($1::text IS NULL OR p.kind = $1) AND ($2::text IS NULL OR p.network_code = $2)
       ORDER BY n.sort_order, p.kind, p.sort_order, p.price_minor NULLS LAST, p.id`, [kind || null, network || null]));
    ctx.json(200, { products: rows.map(publicProduct) }, { 'Cache-Control': 'public, max-age=60' });
  });

  // MTN Express is a separate package: it is never in the normal list above.
  r.get('/api/public/express', async (ctx) => {
    const rows = await memo('express', config.isTest ? 0 : 8_000, () => expressProducts(undefined, 'express'));
    ctx.json(200, { products: rows.map(publicProduct) }, { 'Cache-Control': 'public, max-age=30' });
  });
  r.get('/api/public/instant', async (ctx) => {
    const rows = await memo('instant', config.isTest ? 0 : 8_000, () => expressProducts(undefined, 'instant'));
    ctx.json(200, { products: rows.map(publicProduct) }, { 'Cache-Control': 'public, max-age=30' });
  });

  // ---------- Checkout ----------
  r.post('/api/checkout/quote', rateLimit('quote', 120, 60_000), async (ctx) => {
    const b = z.object({
      product_id: zId, amount_minor: z.number().int().positive().optional(), store_slug: z.string().trim().toLowerCase().max(30).optional(),
      promo_code: z.string().trim().max(24).optional(), promo_codes: z.array(z.string().trim().max(24)).max(2).optional(),
      recipient_phone: zPhone.optional(), contact_phone: zPhone.optional(), email: zEmail.optional(), invite_token: z.string().trim().max(16).optional(),
    }).parse(ctx.body);
    // Promo code guessing: at most 30 tries with a code per 10 minutes from one address.
    if ((b.promo_code || b.promo_codes?.length) && !(config.isTest && process.env.RATE_LIMITS !== 'on')) hit(`promo-try:${ctx.ip}`, 30, 10 * 60_000);
    // A number that cannot receive MTN Instant is told at once, before the payment choices.
    if (b.recipient_phone) await assertInstantNumber(b.product_id, b.recipient_phone);
    const pr = await priceOrder(ctx, { productId: b.product_id, amountMinor: b.amount_minor, storeSlug: b.store_slug || undefined, promoCodes: [...(b.promo_codes || []), ...(b.promo_code ? [b.promo_code] : [])],
      recipientPhone: b.recipient_phone ?? null, contactPhone: b.contact_phone ?? null, email: b.email ?? null, inviteToken: b.invite_token });
    const qt = pr.qt;
    const storeDiscount = pr.store?.discountMinor ?? 0;
    return { quote: { express: pr.product.category === 'express', productId: qt.productId, kind: qt.kind, network: qt.network, name: qt.name, faceValueMinor: qt.faceValueMinor, priceMinor: qt.priceMinor + storeDiscount, feeMinor: qt.feeMinor,
      totalMinor: pr.totalMinor, currency: qt.currency, discountMinor: storeDiscount, discounts: pr.lines, waiting: b.recipient_phone ? await stillWaiting(b.recipient_phone).catch(() => null) : null } };
  });

  // Number check before payment: "verified" (we have delivered to it before) or "not verified" (first delivery
  // can take longer while the network registers the number). Payment is allowed either way.
  r.post('/api/checkout/recipient-check', rateLimit('recipient-check', 200, 10 * 60_000), async (ctx) => {
    const b = z.object({ phone: zPhone, network: zNetwork.optional() }).parse(ctx.body);
    const c = await checkNumber(b.phone, b.network ?? null);
    // The registered name is for signed-in people on the website only; guests and store links get the Verified badge alone.
    const name = ctx.user ? await registeredName(b.phone, b.network ?? null) : null;
    const blocked = await numberBlocked(c);
    if (supplierUnverified(c) && !c.slow) await recordBlockedNumber(c.phone, b.network ?? null, 'check', null, blocked, numberState(c));
    return { phone: c.phone, state: numberState(c), status: c.status, verified: c.status === 'verified', firstTime: c.status !== 'verified', blocked, pending: !!c.pending, ...(c.slow ? { slow: true } : {}), trial: blocked && !c.pending && (await trialEnabled()), ...(name ? { name } : {}) };
  });

  // Estimated delivery time per network (empty when the owner has switched it off).
  r.get('/api/public/eta', rateLimit('eta', 120, 60_000), async (ctx) => {
    const e = await memo('eta', config.isTest ? 0 : 15_000, () => estimateAll());
    ctx.json(200, { enabled: e.enabled, networks: Object.fromEntries(Object.entries(e.networks).map(([k, v]) => [k, { minutes: v!.minutes, text: v!.text, source: v!.source }])) }, { 'Cache-Control': 'public, max-age=30' });
  });

  r.post('/api/checkout/orders', rateLimit('checkout', 150, 10 * 60_000), async (ctx) => {
    const b = checkoutSchema.parse(ctx.body);
    // The page was opened with a login that has ended since: never go on quietly at the price for visitors.
    if (b.signed_in && !ctx.user) throw new HttpError(401, 'Your login has ended. Please log in again, then pay.', 'unauthenticated');
    if (ctx.user && ctx.user.status !== 'active') throw new HttpError(403, 'Your account is restricted. Please contact support.', 'restricted');
    const res = await createOrder(ctx, {
      idempotencyKey: b.idempotency_key, productId: b.product_id, networkCode: b.network_code, recipientPhone: b.recipient_phone,
      amountMinor: b.amount_minor, email: b.email, contactPhone: b.contact_phone, referralCode: b.referral_code, giftCode: b.gift_code, paymentMethod: b.payment_method, storeSlug: b.store_slug || undefined, promoCode: b.promo_code || undefined, promoCodes: b.promo_codes, trialAccepted: b.trial_accepted, refundMomo: b.refund_momo, inviteToken: b.invite_token || undefined,
    });
    // Link-group attribution: only main-site orders (agent store orders count under the agent's own group).
    if (b.payer_phone) await q(`UPDATE payments SET gateway_response = COALESCE(gateway_response, '') || $2 WHERE order_id = (SELECT id FROM orders WHERE reference = $1) AND gateway_response IS NULL`, [res.reference, `payer ${b.payer_phone}`]);
    if (b.group_slug && !b.store_slug) await q(`UPDATE orders SET group_id = (SELECT id FROM sales_groups WHERE slug = $2 AND active) WHERE reference = $1 AND agent_id IS NULL AND group_id IS NULL`, [res.reference, b.group_slug]);
    return res;
  });

  r.get('/api/orders/:ref', rateLimit('order-view', 120, 60_000), async (ctx) => {
    let o = await loadOrderForViewer(ctx, ctx.params.ref);
    // While waiting for payment, check with Paystack directly (throttled), in case the webhook is delayed.
    if (['pending_payment', 'payment_failed'].includes(o.status)) {
      const pay = await one(`SELECT provider_reference, verified_at FROM payments WHERE order_id = $1 AND status = 'initialized' ORDER BY id DESC LIMIT 1`, [o.id]);
      if (pay && (!pay.verified_at || Date.now() - new Date(pay.verified_at).getTime() > 8_000)) {
        try { await confirmPayment(pay.provider_reference, 'verify'); } catch (e) { log.warn('verify on view failed', { err: e }); }
        o = (await one('SELECT * FROM orders WHERE id = $1', [o.id]))!;
      }
    }
    return { order: await publicOrder(o) };
  });

  // Guest order tracking: the order number plus the phone number used on the order (recipient or contact).
  r.post('/api/orders/track', rateLimit('track', 15, 10 * 60_000), async (ctx) => {
    const b = z.object({ reference: z.string().trim().min(6).max(20), phone: zPhone }).parse(ctx.body);
    const reference = b.reference.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!(config.isTest && process.env.RATE_LIMITS !== 'on')) hit(`track-ref:${reference}`, 10, 60 * 60_000);
    const o = await one(`SELECT reference FROM orders WHERE reference = $1 AND (recipient_phone = $2 OR contact_phone = $2)`, [reference, b.phone]);
    if (!o) throw notFound('We could not find an order with that order number and phone number. Check both and try again.');
    return { reference: o.reference, accessToken: accessToken('order', o.reference) };
  });

  // Track with just the order number OR just the number the data was bought for (never the buyer's own number). Shows status and times only (no receipt, no details).
  r.post('/api/orders/lookup', rateLimit('lookup', 15, 10 * 60_000), rateLimit('lookup-day', 80, 24 * 3600_000), async (ctx) => {
    const b = z.object({ reference: z.string().trim().max(20).optional().nullable(), phone: z.string().trim().max(20).optional().nullable() }).parse(ctx.body);
    const ref = (b.reference || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const phone = b.phone ? normalizeGhPhone(b.phone) : null;
    if (!ref && !phone) throw new HttpError(400, 'Type the number that gets the data, or the order number', 'need_one');
    if (ref && ref.length < 6) throw new HttpError(400, 'That order number looks too short. It starts with AIG.', 'bad_ref');
    if (b.phone && !phone) throw new HttpError(400, 'Enter a valid Ghana mobile number, e.g. 0241234567', 'bad_phone');
    const rows = await q(`SELECT reference, status, network_code, recipient_phone, total_minor, free_code_id, EXISTS (SELECT 1 FROM refunds r WHERE r.order_id = orders.id AND r.provider_refund_id IS NOT NULL) AS via_paystack, product_snapshot->>'name' AS product, created_at, paid_at, delivered_at FROM orders
      WHERE status NOT IN ('pending_payment','expired','payment_failed') AND (($1::text IS NOT NULL AND reference = $1) OR ($1::text IS NULL AND recipient_phone = $2 AND created_at > now() - interval '60 days'))
      ORDER BY created_at DESC LIMIT 10`, [ref || null, phone]);
    const services = await trackServices(ref || null, phone);
    if (!rows.length && !services.length) throw notFound(ref ? 'We could not find an order with that number.' : 'No data was ordered for that number in the last 60 days. Type the number that was to get the data, or the order number.');
    const words = await refundWordsFor(rows as any[]);
    const data = (await withRefundState(rows as any[])).map((o: any) => { const s = customerStatus(o.status, o.refund_state, !!o.free_code_id); return { refundState: o.status === 'failed' ? o.refund_state ?? null : null, refundMinor: o.status === 'failed' && o.refund_state ? Number(o.total_minor) : null, reference: o.reference, status: s.status, statusLabel: s.label, refundNote: s.refundNote, refundReason: words.get(o.reference) ?? null, refundSlow: o.via_paystack === true, network: o.network_code, product: o.product, placedAt: o.created_at, paidAt: o.paid_at ?? null, deliveredAt: o.delivered_at ?? null, recipient: o.recipient_phone ? String(o.recipient_phone).replace(/^(\d{3})\d+(\d{3})$/, '$1****$2') : null }; });
    // The owner's rule: a customer reads "Delivered" here without the hour. Agents, resellers and the team also see when.
    const seesTime = !!ctx.user && (ctx.user.role !== 'customer' || !!(await one(`SELECT 1 AS x FROM agents WHERE user_id = $1 AND status IN ('active','paused')`, [ctx.user.id])));
    if (!seesTime) for (const o of [...data, ...services] as any[]) o.deliveredAt = null;
    return { orders: [...data, ...services].sort((x: any, y: any) => new Date(y.placedAt).getTime() - new Date(x.placedAt).getTime()).slice(0, 10) };
  });

  // A customer whose order stayed failed for 24 hours asks for their money back. It goes to the admin; nothing is paid automatically.
  r.post('/api/orders/:ref/refund-request', rateLimit('refund-request', 6, 60 * 60_000), async (ctx) => {
    const o = await loadOrderForViewer(ctx, ctx.params.ref);
    const b = z.object({ momo: zPhone.optional(), name: zName.optional(), paid_time: z.string().trim().max(40).optional(), txn_id: z.string().trim().max(40).optional() }).parse(ctx.body || {});
    await customerRequestRefund(ctx, o.reference, { momo: b.momo ?? null, name: b.name ?? null, paidTime: b.paid_time || null, txnId: b.txn_id || null });
    return { ok: true, order: await publicOrder((await one('SELECT * FROM orders WHERE id = $1', [o.id]))!) };
  });

  r.post('/api/orders/:ref/pay', rateLimit('pay-again', 60, 10 * 60_000), async (ctx) => {
    const o = await loadOrderForViewer(ctx, ctx.params.ref);
    if (!['pending_payment', 'payment_failed'].includes(o.status)) throw conflict('This order no longer needs payment');
    const m = z.object({ payment_method: z.enum(['mobile_money', 'card']).optional() }).parse(ctx.body || {});
    return retryPayment(o, m.payment_method);
  });

  // ---------- Auth ----------
  r.post('/api/auth/register', rateLimit('register', 10, 60 * 60_000), async (ctx) => {
    const b = z.object({ full_name: zName, email: zEmail, phone: zPhone, password: zPassword, ref: z.string().trim().max(12).optional() }).parse(ctx.body);
    if (await phoneBelongsToAgent(b.phone, null)) throw conflict('This phone number already belongs to an agent or reseller account. Please log in instead.', 'phone_is_agent');
    const hash = await hashPassword(b.password);
    let user: SessionUser | undefined;
    try {
      user = await tx(async (db) => {
        const u = await one(`INSERT INTO users (email, phone, full_name, password_hash) VALUES ($1,$2,$3,$4) RETURNING id, email, full_name, phone, role, status`, [b.email, b.phone, b.full_name, hash], db);
        if (b.ref) await attachReferral(db, { id: u.id, phone: u.phone }, b.ref);
        return u;
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw conflict('An account with this email already exists. Try logging in.', 'email_taken');
      throw e;
    }
    await createSession(ctx, user!);
    ctx.json(201, { user: publicUser(user!) });
  });

  r.post('/api/auth/login', rateLimit('login-ip', 20, 15 * 60_000), async (ctx) => {
    const b = z.object({ email: zEmail, password: z.string().min(1).max(200) }).parse(ctx.body);
    if (!(config.isTest && process.env.RATE_LIMITS !== 'on')) hit(`login-email:${b.email}`, 8, 15 * 60_000);
    const row = await one(`SELECT id, email, full_name, phone, role, status, password_hash, totp_enabled_at, locked_until FROM users WHERE lower(email) = $1`, [b.email]);
    assertNotLocked(row);
    // Staff logins get a tighter limit per address (they unlock the dashboard).
    if (row && row.role !== 'customer' && !(config.isTest && process.env.RATE_LIMITS !== 'on')) { hit(`staff-login:${ctx.ip}`, 10, 15 * 60_000); hit(`staff-login-email:${b.email}`, 5, 15 * 60_000); }
    const ok = row ? await verifyPassword(b.password, row.password_hash) : (await verifyPassword(b.password, await getDummyHash()), false);
    if (!ok) loginFailure(ctx.ip, b.email);
    if (row && !ok) await recordFailedLogin(Number(row.id));
    if (!row || !ok) throw new HttpError(401, 'Email or password is incorrect', 'bad_credentials');
    if (row.status !== 'active') throw new HttpError(403, 'Your account is restricted. Please contact support.', 'restricted');
    await clearFailedLogins(Number(row.id));
    const { password_hash, totp_enabled_at, locked_until, ...user } = row;
    if (totp_enabled_at) {
      // Password is right; the session is only created after the authenticator (or backup) code.
      const challenge = randomToken(32);
      await q(`INSERT INTO login_challenges (user_id, token_hash, expires_at) VALUES ($1,$2, now() + interval '5 minutes')`, [user.id, sha256(challenge)]);
      return { twoFactor: true, challenge };
    }
    await createSession(ctx, { ...user, totp: false });
    await q('UPDATE users SET last_login_at = now() WHERE id = $1', [user.id]);
    await recordStaffDevice(ctx, user);
    if (user.role !== 'customer') await audit({ ...ctx, user } as Ctx, 'admin.login', 'user', user.id, null, { ip: ctx.ip });
    return { user: publicUser(user) };
  });

  r.post('/api/auth/login/2fa', rateLimit('login-2fa', 20, 15 * 60_000), async (ctx) => {
    const b = z.object({ challenge: z.string().min(20).max(100), code: z.string().trim().min(6).max(20) }).parse(ctx.body);
    const ch = await one(`SELECT * FROM login_challenges WHERE token_hash = $1`, [sha256(b.challenge)]);
    if (!ch || ch.used_at || new Date(ch.expires_at) < new Date() || ch.attempts >= 5) throw new HttpError(401, 'This sign-in has expired. Enter your email and password again.', 'challenge_expired');
    await q('UPDATE login_challenges SET attempts = attempts + 1 WHERE id = $1', [ch.id]);
    const used = await verifySecondFactor(Number(ch.user_id), b.code);
    if (!used) throw new HttpError(401, 'That code is not right. Use the newest code from your authenticator app, or a backup code.', 'bad_code');
    const done = await q('UPDATE login_challenges SET used_at = now() WHERE id = $1 AND used_at IS NULL RETURNING id', [ch.id]);
    if (!done.length) throw new HttpError(401, 'This sign-in has expired. Enter your email and password again.', 'challenge_expired');
    const user = await one(`SELECT id, email, full_name, phone, role, status FROM users WHERE id = $1`, [ch.user_id]);
    if (!user || user.status !== 'active') throw new HttpError(403, 'Your account is restricted. Please contact support.', 'restricted');
    await createSession(ctx, { ...user, totp: true });
    await q('UPDATE users SET last_login_at = now() WHERE id = $1', [user.id]);
    await recordStaffDevice(ctx, user);
    if (user.role !== 'customer') await audit({ ...ctx, user } as Ctx, 'admin.login', 'user', user.id, null, { ip: ctx.ip, second_step: used });
    return { user: publicUser(user) };
  });

  // ---------- Fingerprint login (passkeys) ----------
  r.post('/api/auth/passkey/login/options', rateLimit('pk-login-opt', 30, 15 * 60_000), async (ctx) => loginOptions(ctx));
  r.post('/api/auth/passkey/login', rateLimit('pk-login', 20, 15 * 60_000), async (ctx) => {
    const b = z.object({ challenge_id: z.string().min(10).max(80), response: z.any() }).parse(ctx.body);
    const user = await loginVerify(ctx, b.challenge_id, b.response);
    await createSession(ctx, { ...user, totp: false });
    await q('UPDATE users SET last_login_at = now() WHERE id = $1', [user.id]);
    return { user: publicUser(user) };
  });
  r.get('/api/account/passkeys', requireUser, async (ctx) => { const u = ctx.user!; return { passkeys: await passkeyList(u.id), allowed: u.role === 'customer' }; });
  r.post('/api/account/passkeys/options', requireUser, rateLimit('pk-reg-opt', 20, 15 * 60_000), async (ctx) => {
    const u = ctx.user!;
    if (u.role !== 'customer') throw new HttpError(403, 'Staff accounts sign in with a password and code.', 'passkey_staff');
    return registrationOptions(ctx, u);
  });
  r.post('/api/account/passkeys', requireUser, rateLimit('pk-reg', 20, 15 * 60_000), async (ctx) => {
    const u = ctx.user!;
    const b = z.object({ challenge_id: z.string().min(10).max(80), response: z.any(), name: z.string().trim().max(60).optional() }).parse(ctx.body);
    await registrationVerify(ctx, u.id, b.challenge_id, b.response, b.name || null);
    return { ok: true };
  });
  r.post('/api/account/passkeys/:id/delete', requireUser, async (ctx) => {
    const u = ctx.user!;
    await q('DELETE FROM passkeys WHERE id = $1 AND user_id = $2', [zId.parse(ctx.params.id), u.id]);
    return { ok: true };
  });

  r.post('/api/auth/logout', async (ctx) => { await destroySession(ctx); return { ok: true }; });

  r.get('/api/auth/me', async (ctx) => ({ user: ctx.user ? publicUser(ctx.user) : null }));

  r.post('/api/auth/forgot', rateLimit('forgot', 5, 60 * 60_000), async (ctx) => {
    const b = z.object({ email: zEmail }).parse(ctx.body);
    const u = await one(`SELECT id, email FROM users WHERE lower(email) = $1 AND status = 'active'`, [b.email]);
    if (u && emailConfigured()) {
      const token = randomToken(32);
      await q(`INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES ($1,$2, now() + interval '1 hour')`, [u.id, sha256(token)]);
      await sendEmail(u.email, 'Reset your AIG Data Solution password', `Use this link within 1 hour to choose a new password:\n\n${config.publicBaseUrl}/reset-password?token=${token}\n\nIf you didn't ask for this, ignore this email.`);
    }
    // Same answer whether or not the account exists (prevents account discovery).
    return { ok: true, emailAvailable: emailConfigured() };
  });

  r.post('/api/auth/reset', rateLimit('reset', 10, 60 * 60_000), async (ctx) => {
    const b = z.object({ token: z.string().min(20).max(100), password: zPassword }).parse(ctx.body);
    const hash = await hashPassword(b.password);
    await tx(async (db) => {
      const t = await one(`SELECT * FROM password_reset_tokens WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() FOR UPDATE`, [sha256(b.token)], db);
      if (!t) throw new HttpError(400, 'This reset link is invalid or has expired. Please request a new one.', 'bad_token');
      await db.query('UPDATE password_reset_tokens SET used_at = now() WHERE id = $1', [t.id]);
      await db.query('UPDATE users SET password_hash = $2, password_changed_at = now(), updated_at = now(), failed_logins = 0, locked_until = NULL WHERE id = $1', [t.user_id, hash]);
      await revokeAllSessions(t.user_id, null, db);
    });
    return { ok: true };
  });

  r.get('/api/auth/invite/:token', rateLimit('invite', 20, 60 * 60_000), async (ctx) => {
    const inv = await one(`SELECT role, label, expires_at FROM admin_invites WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now()`, [sha256(ctx.params.token)]);
    if (!inv) throw notFound('This invite link is invalid, expired or already used.');
    return { invite: { role: inv.role, label: inv.label, expiresAt: inv.expires_at } };
  });

  r.post('/api/auth/invite/:token', rateLimit('invite', 20, 60 * 60_000), async (ctx) => {
    const b = z.object({ full_name: zName, email: zEmail, phone: zPhone, password: zPassword }).parse(ctx.body);
    const hash = await hashPassword(b.password);
    const user = await tx(async (db) => {
      const inv = await one(`SELECT * FROM admin_invites WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() FOR UPDATE`, [sha256(ctx.params.token)], db);
      if (!inv) throw notFound('This invite link is invalid, expired or already used.');
      const existing = await one(`SELECT id FROM users WHERE lower(email) = $1`, [b.email], db);
      if (existing) throw conflict('An account with this email already exists. Ask the owner to change that account\'s role instead.', 'email_taken');
      const u = await one(`INSERT INTO users (email, phone, full_name, password_hash, role) VALUES ($1,$2,$3,$4,$5) RETURNING id, email, full_name, phone, role, status`, [b.email, b.phone, b.full_name, hash, inv.role], db);
      await db.query('UPDATE admin_invites SET used_at = now(), used_by_user_id = $2 WHERE id = $1', [inv.id, u.id]);
      await audit({ ...ctx, user: u } as Ctx, 'team.invite_accepted', 'user', u.id, null, { role: inv.role, label: inv.label }, db);
      return u as SessionUser;
    });
    await createSession(ctx, user);
    ctx.json(201, { user: publicUser(user) });
  });

  // ---------- Support (guests and customers) ----------
  r.post('/api/support/tickets', rateLimit('ticket', 8, 60 * 60_000), async (ctx) => {
    const b = z.object({
      name: zName.optional(), email: zEmail.optional(), phone: zPhone.optional(),
      category: z.enum(['general', 'order', 'failed_transaction', 'refund', 'account']),
      subject: zText(150, 3), message: zText(4000, 10),
      order_reference: z.string().trim().max(20).optional(), order_token: z.string().max(64).optional(),
    }).parse(ctx.body);
    const email = ctx.user?.email ?? b.email;
    if (!email) throw new HttpError(400, 'Enter your email so we can reply', 'email_required');
    let orderId: number | null = null;
    let order: any = null;
    if (b.order_reference) {
      order = await one('SELECT * FROM orders WHERE reference = $1', [b.order_reference.toUpperCase()]);
      const allowed = order && ((ctx.user && order.user_id === ctx.user.id) || (b.order_token && safeEqual(sha256(b.order_token), order.access_token_hash)) || order.contact_email === email.toLowerCase());
      if (!allowed) throw new HttpError(400, 'We could not find that order for your email. Check the reference.', 'order_not_found');
      orderId = order.id;
    }
    if (['refund', 'failed_transaction'].includes(b.category) && !orderId) throw new HttpError(400, 'Add the order reference for refund or failed-transaction reports', 'order_required');
    // Only an order that was paid and did not arrive can ask for its money back. Anything else can still be written about, as "An order".
    if (b.category === 'refund' && order.status !== 'failed') {
      const write = 'If something is wrong, choose "An order" above and write to us.';
      throw conflict(order.status === 'successful' ? `This order was already delivered to ${order.recipient_phone}, so it cannot be refunded. Please check the data balance on that SIM. ${write}`
        : ['refunded', 'refund_pending'].includes(order.status) ? 'The money for this order was already returned or is on its way back.'
        : ['pending_payment', 'payment_failed', 'expired'].includes(order.status) ? `We did not receive a payment for this order, so there is nothing to refund. ${write}`
        : `This order is not finished yet, so it cannot be refunded now. Only an order that shows Pending can ask for a refund. ${write}`, order.status === 'successful' ? 'already_delivered' : 'not_refundable');
    }
    const ticket = await tx(async (db) => {
      let t: any;
      for (let i = 0; i < 5 && !t; i++) {
        const reference = `T${humanCode(7)}`;
        try {
          t = await one(`INSERT INTO support_tickets (reference, access_token_hash, user_id, name, email, phone, order_id, category, subject) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
            [reference, sha256(accessToken('ticket', reference)), ctx.user?.id ?? null, b.name ?? ctx.user?.full_name ?? null, email, b.phone ?? ctx.user?.phone ?? null, orderId, b.category, b.subject], db);
        } catch (e) { if (!isUniqueViolation(e, 'support_tickets_reference_key')) throw e; }
      }
      await db.query(`INSERT INTO support_messages (ticket_id, author_type, author_user_id, body) VALUES ($1,'customer',$2,$3)`, [t.id, ctx.user?.id ?? null, b.message]);
      // A refund request on a failed delivery is recorded for admin review (never auto-refunded).
      if (b.category === 'refund' && order && order.status === 'failed' && order.payment_source === 'wallet') {
        await db.query(`INSERT INTO refunds (order_id, amount_minor, reason, status, requested_by_type, requested_by_user_id) VALUES ($1,$2,$3,'requested','customer',$4) ON CONFLICT DO NOTHING`,
          [order.id, order.total_minor, `Customer request (ticket ${t.reference}): ${b.subject}`, ctx.user?.id ?? null]);
      } else if (b.category === 'refund' && order && order.status === 'failed') {
        const pay = await one(`SELECT id, amount_minor FROM payments WHERE order_id = $1 AND status = 'success' ORDER BY id LIMIT 1`, [order.id], db);
        if (pay) await db.query(`INSERT INTO refunds (order_id, payment_id, amount_minor, reason, status, requested_by_type, requested_by_user_id) VALUES ($1,$2,$3,$4,'requested','customer',$5) ON CONFLICT DO NOTHING`,
          [order.id, pay.id, pay.amount_minor, `Customer request (ticket ${t.reference}): ${b.subject}`, ctx.user?.id ?? null]);
      }
      return t;
    });
    alertAdmins(`New support message ${ticket.reference}`, `${b.name ?? ctx.user?.full_name ?? 'A customer'} wrote: ${b.subject}${order ? ` (order ${order.reference})` : ''}`).catch(() => {});
    ctx.json(201, { ticket: { reference: ticket.reference, accessToken: accessToken('ticket', ticket.reference), status: ticket.status } });
  });

  r.get('/api/support/tickets/:ref', rateLimit('ticket-view', 60, 60_000), async (ctx) => {
    const t = await loadTicketForViewer(ctx, ctx.params.ref);
    const messages = await q(`SELECT author_type, body, created_at FROM support_messages WHERE ticket_id = $1 ORDER BY id`, [t.id]);
    const order = t.order_id ? await one('SELECT reference FROM orders WHERE id = $1', [t.order_id]) : null;
    return { ticket: { reference: t.reference, subject: t.subject, category: t.category, status: t.status, createdAt: t.created_at, orderReference: order?.reference ?? null, messages } };
  });

  r.post('/api/support/tickets/:ref/messages', rateLimit('ticket-reply', 20, 60 * 60_000), async (ctx) => {
    const t = await loadTicketForViewer(ctx, ctx.params.ref);
    const b = z.object({ message: zText(4000, 2) }).parse(ctx.body);
    if (t.status === 'closed') throw conflict('This ticket is closed. Please open a new one.');
    await q(`INSERT INTO support_messages (ticket_id, author_type, author_user_id, body) VALUES ($1,'customer',$2,$3)`, [t.id, ctx.user?.id ?? null, b.message]);
    await q(`UPDATE support_tickets SET status = 'open', updated_at = now() WHERE id = $1`, [t.id]);
    alertAdmins(`Support reply ${t.reference}`, `A customer replied on ticket ${t.reference}: ${t.subject}`).catch(() => {});
    return { ok: true };
  });
}

async function loadTicketForViewer(ctx: Ctx, reference: string) {
  const t = await one('SELECT * FROM support_tickets WHERE reference = $1', [String(reference).toUpperCase()]);
  if (!t) throw notFound('Ticket not found');
  const token = ctx.query.get('t') || String(ctx.req.headers['x-ticket-token'] || '');
  const owner = ctx.user && t.user_id === ctx.user.id;
  if (!owner && !(token && safeEqual(sha256(token), t.access_token_hash))) throw notFound('Ticket not found');
  return t;
}

export { publicProduct };
