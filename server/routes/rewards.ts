import { z } from 'zod';
import { config } from '../config.js';
import { one, q } from '../db/pool.js';
import { zText, zNetwork, zPhone, page } from '../lib/util.js';
import { adminClaims, claimAvailability, claimCode } from '../services/claims.js';
import { claimFree, freeAvailable } from '../services/freecodes.js';
import { adminCheckBuyer, adminGifts, adminRefuseGift, adminSendGift, changeNumber, claimGift, seeLink, startLink } from '../services/refgift.js';
import { conflict, notFound, type Router } from '../http/core.js';
import { rateLimit } from '../http/security.js';
import { requirePerm, requireUser } from '../auth/sessions.js';
import { audit } from '../services/audit.js';
import { getSetting } from '../services/settings.js';
import { loadOrderForViewer } from './public.js';
import { safeEqual, sha256 } from '../lib/crypto.js';
import { REASON_TEXT, claimPrize, orderSpinStatus, prizeClaim, spinOrder } from '../services/orderspin.js';
import {
  adminCreatePromo, adminFlagReferral, claimPromo, claimStatus, customerLeaderboard, freeStoreProgress, inviteTokenFor, myPromoCodes, referralSummary,
  setRewardChoice, spin, spinStatus,
} from '../services/rewards.js';

export function registerRewardRoutes(r: Router) {
  // ---------- Customers, agents and resellers ----------
  r.get('/api/rewards/referral', requireUser, async (ctx) => ({ referral: await referralSummary(ctx.user!.id), link: `${config.publicBaseUrl}/register?ref=` }));
  // Refer friends, get free data. Open to everybody: a guest is known by the key their phone keeps, or the number they gave.
  const zWho = z.object({ code: z.string().trim().max(12).optional(), key: z.string().max(64).optional(), phone: zPhone.optional() });
  r.post('/api/gift-link', rateLimit('gift-link', 12, 10 * 60_000), async (ctx) => ({ gift: await startLink(ctx, z.object({ phone: zPhone }).parse(ctx.body).phone) }));
  r.post('/api/gift-link/see', rateLimit('gift-link-see', 90, 60_000), async (ctx) => { const b = zWho.parse(ctx.body || {}); return { gift: await seeLink(ctx, b.code ?? null, b) }; });
  r.post('/api/gift-link/number', rateLimit('gift-link', 12, 10 * 60_000), async (ctx) => { const b = z.object({ code: z.string().trim().max(12), key: z.string().max(64), phone: zPhone }).parse(ctx.body); return { gift: await changeNumber(ctx, b.code, b.key, b.phone) }; });
  r.post('/api/gift-link/gifts/:id/claim', rateLimit('prize-claim', 15, 10 * 60_000), async (ctx) => ({ gift: await claimGift(ctx, Number(ctx.params.id) || 0, zWho.parse(ctx.body || {})) }));
  r.get('/api/admin/rewards/gifts', requirePerm('customers.view'), async () => adminGifts());
  r.post('/api/admin/rewards/gifts/:id/send', requirePerm('orders.fulfil'), async (ctx) => adminSendGift(ctx, Number(ctx.params.id) || 0));
  r.post('/api/admin/rewards/gifts/:id/refuse', requirePerm('orders.fulfil'), async (ctx) => { await adminRefuseGift(ctx, Number(ctx.params.id) || 0, z.object({ note: zText(200, 3) }).parse(ctx.body).note); return { ok: true }; });
  r.post('/api/admin/rewards/friends/:id', requirePerm('orders.fulfil'), async (ctx) => { await adminCheckBuyer(ctx, Number(ctx.params.id) || 0, z.object({ allow: z.boolean() }).parse(ctx.body).allow); return { ok: true }; });
  r.post('/api/rewards/referral/choice', requireUser, async (ctx) => {
    const b = z.object({ choice: z.enum(['commission', 'discount']) }).parse(ctx.body);
    await setRewardChoice(ctx.user!.id, b.choice);
    return { referral: await referralSummary(ctx.user!.id) };
  });
  r.get('/api/rewards/promos', requireUser, async (ctx) => ({ claim: await claimStatus(ctx.user!.id), codes: await myPromoCodes(ctx.user!.id) }));
  r.post('/api/rewards/claim', requireUser, rateLimit('claim', 10, 60 * 60_000), async (ctx) => ({ claim: await claimPromo(ctx.user!.id) }));
  r.get('/api/rewards/spin', requireUser, async (ctx) => {
    const st = await spinStatus(ctx.user!.id);
    const recent = await q(`SELECT s.id, s.phone, s.free_code_id, s.prize_label, s.prize_kind, s.created_at, p.code FROM spins s LEFT JOIN promo_codes p ON p.id = s.promo_code_id OR p.spin_id = s.id WHERE s.user_id = $1 ORDER BY s.id DESC LIMIT 10`, [ctx.user!.id]);
    return { spin: st, recent: await Promise.all(recent.map(async (x: any) => ({ id: Number(x.id), prize_label: x.prize_label, prize_kind: x.prize_kind, created_at: x.created_at, code: x.code, claim: await prizeClaim(x) }))) };
  });
  r.post('/api/rewards/spin', requireUser, rateLimit('spin', 30, 10 * 60_000), async (ctx) => spin(ctx.user!.id));
  r.post('/api/rewards/spins/:id/claim', requireUser, rateLimit('prize-claim', 15, 10 * 60_000), async (ctx) => {
    const b = z.object({ phone: zPhone.nullish() }).parse(ctx.body || {});
    return { claim: await claimPrize(ctx, await one('SELECT * FROM spins WHERE id = $1 AND user_id = $2', [Number(ctx.params.id) || 0, ctx.user!.id]), b.phone ?? null) };
  });
  r.get('/api/rewards/leaderboard', rateLimit('cust-lb', 60, 60_000), async (ctx) => customerLeaderboard(ctx.user?.id ?? null, (['top', 'improved', 'both'].includes(ctx.query.get('mode') || '') ? ctx.query.get('mode') : 'top') as any));
  // Small summary for the dashboard: spins waiting and whether the free promo is ready.
  r.get('/api/rewards/summary', requireUser, async (ctx) => {
    const [sp, cl, fs] = await Promise.all([spinStatus(ctx.user!.id), claimStatus(ctx.user!.id), freeStoreProgress(ctx.user!.id)]);
    return { spinsAvailable: sp.available, spinEnabled: sp.enabled, claim: { enabled: cl.enabled, done: cl.done, required: cl.required, unlocked: cl.unlocked, claimed: !!cl.claimed }, freeStoreEligible: fs.eligible && !fs.used };
  });

  // Invite a friend from a paid order page (guests too, with the order link token).
  r.get('/api/orders/:ref/invite', rateLimit('invite-link', 60, 60_000), async (ctx) => {
    const s = await getSetting('rewards');
    const o = await loadOrderForViewer(ctx, ctx.params.ref);
    if (!s?.invite?.enabled || ['pending_payment', 'payment_failed', 'expired'].includes(o.status)) return { invite: null };
    const phone = o.contact_phone || o.recipient_phone;
    const token = await inviteTokenFor(phone, o.user_id ?? null);
    const store = o.via_store && o.agent_id ? await one('SELECT slug, invite_enabled FROM agents WHERE id = $1', [o.agent_id]) : null;
    if (store && store.invite_enabled === false) return { invite: null }; // the store owner switched invites off
    const link = `${config.publicBaseUrl}/i/${token}${store?.slug ? `?store=${store.slug}` : ''}`;
    return { invite: { token, link, amountMinor: s.invite.amount_minor, paidByStore: !!store } };
  });

  /** The share button on the pages: the visitor's own invite link, for the website or for the store they are looking at. Known by the account, or for a guest by their last paid order. */
  r.get('/api/invite', rateLimit('invite-link', 60, 60_000), async (ctx) => {
    const s = await getSetting('rewards');
    if (!s?.invite?.enabled) return { invite: null };
    let phone = ctx.user?.phone ?? null; let userId = ctx.user?.id ?? null;
    const ref = (ctx.query.get('ref') || '').slice(0, 20);
    if (!phone && ref) {
      const o = await loadOrderForViewer(ctx, ref).catch(() => null);
      if (o && !['pending_payment', 'payment_failed', 'expired'].includes(o.status)) { phone = o.contact_phone || o.recipient_phone; userId = userId ?? o.user_id ?? null; }
    }
    if (!phone) return { invite: null };
    const slug = (ctx.query.get('store') || '').toLowerCase().slice(0, 40);
    const store = slug ? await one(`SELECT slug, invite_enabled FROM agents WHERE slug = $1 AND status = 'active'`, [slug]) : null;
    if (slug && (!store || store.invite_enabled === false)) return { invite: null };
    const token = await inviteTokenFor(phone, userId);
    return { invite: { link: `${config.publicBaseUrl}/i/${token}${store ? `?store=${store.slug}` : ''}`, amountMinor: s.invite.amount_minor, paidByStore: !!store } };
  });

  // ---------- Admin ----------
  r.get('/api/admin/rewards/referrals', requirePerm('customers.view'), async (ctx) => {
    const { limit, offset, page: pg, pageSize } = page(ctx.query, 30);
    const status = ctx.query.get('status') || null;
    const rows = await q(`SELECT r.*, a.full_name AS referrer_name, a.phone AS referrer_phone, b.full_name AS referred_name, b.phone AS referred_phone,
        COALESCE((SELECT sum(amount_minor) FROM referral_commissions c WHERE c.referral_id = r.id AND c.status = 'paid'), 0)::bigint AS paid_minor,
        COALESCE((SELECT sum(amount_minor) FROM referral_commissions c WHERE c.referral_id = r.id AND c.status = 'held'), 0)::bigint AS held_minor,
        count(*) OVER()::int AS total
      FROM referrals r JOIN users a ON a.id = r.referrer_user_id JOIN users b ON b.id = r.referred_user_id
      WHERE ($1::text IS NULL OR ($1 = 'flagged' AND r.flagged) OR r.status = $1) ORDER BY r.id DESC LIMIT $2 OFFSET $3`, [status, limit, offset]);
    return { referrals: rows, page: pg, pageSize, total: rows[0]?.total ?? 0 };
  });
  r.post('/api/admin/rewards/referrals/:id/flag', requirePerm('customers.restrict'), async (ctx) => {
    const b = z.object({ flagged: z.boolean(), note: zText(300, 3) }).parse(ctx.body);
    await adminFlagReferral(ctx, Number(ctx.params.id) || 0, b.flagged, b.note);
    return { ok: true };
  });

  r.get('/api/admin/promos', requirePerm('analytics.view'), async () => ({
    promos: await q(`SELECT p.*, (SELECT count(*)::int FROM orders o WHERE o.platform_promo_id = p.id AND o.status NOT IN ('expired','payment_failed')) AS uses,
        (SELECT count(*)::int FROM promo_claims c WHERE c.promo_id = p.id) AS claims,
        (SELECT count(*)::int FROM phone_credits pc WHERE pc.promo_id = p.id AND pc.status = 'used') AS claims_used,
        (SELECT COALESCE(sum(platform_discount_minor), 0)::bigint FROM orders o WHERE o.platform_promo_id = p.id AND o.status = 'successful') AS given_minor, u.full_name AS owner
      FROM promo_codes p LEFT JOIN users u ON u.id = p.personal_user_id ORDER BY (p.source = 'admin') DESC, p.id DESC LIMIT 300`),
  }));
  r.post('/api/admin/promos', requirePerm('settings.manage'), async (ctx) => {
    const b = z.object({
      code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{3,24}$/, 'Use 3 to 24 letters or numbers'),
      kind: z.enum(['percent', 'fixed']), value: z.number().int().positive(),
      min_order_minor: z.number().int().min(0).max(10_000_000).default(0),
      max_uses: z.number().int().positive().nullable().default(null), max_per_customer: z.number().int().positive().nullable().default(null),
      expires_at: z.string().datetime().nullable().default(null), networks: z.array(zNetwork).nullable().default(null), product_ids: z.array(z.number().int().positive()).nullable().default(null),
      min_delivered_orders: z.number().int().min(0).max(1000).default(0), note: z.string().trim().max(200).nullable().default(null),
      // Campaign codes are shared outside the site and claimed with a phone number in "Claim a code".
      campaign: z.boolean().default(false), reward_kind: z.enum(['amount', 'percent', 'bundle']).nullable().default(null),
      audience: z.enum(['all', 'customers', 'agents']).default('all'), min_delivered_agent: z.number().int().min(0).max(10_000).default(0),
      max_claims: z.number().int().positive().nullable().default(null), reward_days: z.number().int().min(1).max(365).default(30),
    }).refine((v) => v.kind === 'fixed' || v.value <= 10000, { message: 'At most 100%', path: ['value'] })
      .refine((v) => !v.campaign || v.reward_kind !== 'bundle' || (v.product_ids?.length === 1), { message: 'Choose the one bundle this code gives free', path: ['product_ids'] })
      .parse(ctx.body);
    ctx.json(201, { promo: await adminCreatePromo(ctx, b) });
  });
  r.get('/api/admin/promos/:id/claims', requirePerm('analytics.view'), async (ctx) => ({ claims: await adminClaims(Number(ctx.params.id) || 0) }));

  // ---------- Claim a code (anyone, with the phone number that should get the reward) ----------
  r.post('/api/claim', rateLimit('claim-code', 20, 10 * 60_000), async (ctx) => {
    const b = z.object({ code: z.string().trim().min(1, 'Type the code').max(30), phone: zPhone }).parse(ctx.body);
    return { claim: await claimCode(ctx, b) };
  });
  r.post('/api/free/claim', rateLimit('free-claim', 15, 10 * 60_000), async (ctx) => {
    const b = z.object({ code: z.string().trim().min(4).max(20), phone: zPhone, store_slug: z.string().trim().toLowerCase().max(30).optional() }).parse(ctx.body);
    return { claim: await claimFree(ctx, { code: b.code, phone: b.phone, storeSlug: b.store_slug || undefined }) };
  });
  r.get('/api/free/available', rateLimit('free-available', 120, 60_000), async (ctx) => ({ available: await freeAvailable(String(ctx.query.get('store') || '').toLowerCase() || undefined) }));
  r.get('/api/claim/available', rateLimit('claim-available', 120, 60_000), async (ctx) => ({ available: await claimAvailability(ctx) }));

  r.post('/api/admin/promos/:id', requirePerm('settings.manage'), async (ctx) => {
    const b = z.object({ active: z.boolean() }).parse(ctx.body);
    const row = await one('UPDATE promo_codes SET active = $2 WHERE id = $1 RETURNING id', [Number(ctx.params.id) || 0, b.active]);
    if (!row) throw conflict('Promo code not found');
    await audit(ctx, b.active ? 'promo.enable' : 'promo.disable', 'promo_code', row.id, null, b);
    return { ok: true };
  });
  r.get('/api/admin/rewards/spins', requirePerm('analytics.view'), async () => ({
    spins: await q(`SELECT s.id, s.prize_label, s.prize_kind, s.cost_minor, s.agent_covered_minor, s.capped, s.created_at, s.user_id IS NULL AS guest,
        COALESCE(u.full_name, CASE WHEN s.phone IS NOT NULL THEN 'Guest ' || left(s.phone, 3) || '••••' || right(s.phone, 3) END) AS full_name,
        p.code, o.reference, ag.store_name, pc.status AS credit_status
      FROM spins s LEFT JOIN users u ON u.id = s.user_id LEFT JOIN promo_codes p ON p.id = s.promo_code_id OR p.spin_id = s.id
        LEFT JOIN orders o ON o.id = s.order_id LEFT JOIN agents ag ON ag.id = o.agent_id AND o.via_store LEFT JOIN phone_credits pc ON pc.spin_id = s.id
      ORDER BY s.id DESC LIMIT 200`),
    today: await one(`SELECT count(*)::int AS spins, COALESCE(sum(cost_minor), 0)::bigint AS spent FROM spins WHERE day = (now() AT TIME ZONE 'Africa/Accra')::date`),
  }));
  // ---------- Spin after payment (guests and account holders, main site and stores) ----------
  // Only whoever holds the order's receipt link (or the logged-in buyer) can spin. Staff cannot spin for anyone.
  const orderForSpinner = async (ctx: any) => {
    const o = await one('SELECT * FROM orders WHERE reference = $1', [String(ctx.params.ref).toUpperCase()]);
    const token = ctx.query.get('t') || String(ctx.req.headers['x-order-token'] || '');
    const owner = o && ctx.user && Number(o.user_id) === ctx.user.id;
    if (!o || (!owner && !(token && safeEqual(sha256(token), o.access_token_hash)))) throw notFound('Order not found');
    return o;
  };
  r.get('/api/orders/:ref/spin', rateLimit('order-spin-view', 60, 60_000), async (ctx) => {
    const o = await orderForSpinner(ctx);
    const st = await orderSpinStatus(o);
    return { spin: { ...st, reasonText: st.state === 'unavailable' ? REASON_TEXT[st.reason!] : null, guest: !o.user_id } };
  });
  r.post('/api/orders/:ref/spin', rateLimit('order-spin', 10, 10 * 60_000), async (ctx) => {
    const o = await orderForSpinner(ctx);
    return spinOrder(Number(o.id));
  });
  // The free data won on this order's spin: the holder of the receipt link (or the logged-in buyer) claims it once.
  r.post('/api/orders/:ref/spin/claim', rateLimit('prize-claim', 15, 10 * 60_000), async (ctx) => {
    const b = z.object({ phone: zPhone.nullish() }).parse(ctx.body || {}); const o = await orderForSpinner(ctx);
    return { claim: await claimPrize(ctx, await one('SELECT * FROM spins WHERE order_id = $1', [o.id]), b.phone ?? null) };
  });

  r.get('/api/admin/rewards/invites', requirePerm('analytics.view'), async () => ({
    invites: await q(`SELECT i.*, o.reference, a.store_name FROM invite_rewards i JOIN orders o ON o.id = i.order_id LEFT JOIN agents a ON a.id = i.agent_id ORDER BY i.id DESC LIMIT 200`),
  }));
}
