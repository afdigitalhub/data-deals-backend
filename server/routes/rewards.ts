import { z } from 'zod';
import { config } from '../config.js';
import { one, q } from '../db/pool.js';
import { zText, zNetwork, page } from '../lib/util.js';
import { conflict, type Router } from '../http/core.js';
import { rateLimit } from '../http/security.js';
import { requirePerm, requireUser } from '../auth/sessions.js';
import { audit } from '../services/audit.js';
import { getSetting } from '../services/settings.js';
import { loadOrderForViewer } from './public.js';
import {
  adminCreatePromo, adminFlagReferral, claimPromo, claimStatus, customerLeaderboard, freeStoreProgress, inviteTokenFor, myPromoCodes, referralSummary,
  setRewardChoice, spin, spinStatus,
} from '../services/rewards.js';

export function registerRewardRoutes(r: Router) {
  // ---------- Customers, agents and sub-agents ----------
  r.get('/api/rewards/referral', requireUser, async (ctx) => ({ referral: await referralSummary(ctx.user!.id), link: `${config.publicBaseUrl}/register?ref=` }));
  r.post('/api/rewards/referral/choice', requireUser, async (ctx) => {
    const b = z.object({ choice: z.enum(['commission', 'discount']) }).parse(ctx.body);
    await setRewardChoice(ctx.user!.id, b.choice);
    return { referral: await referralSummary(ctx.user!.id) };
  });
  r.get('/api/rewards/promos', requireUser, async (ctx) => ({ claim: await claimStatus(ctx.user!.id), codes: await myPromoCodes(ctx.user!.id) }));
  r.post('/api/rewards/claim', requireUser, rateLimit('claim', 10, 60 * 60_000), async (ctx) => ({ claim: await claimPromo(ctx.user!.id) }));
  r.get('/api/rewards/spin', requireUser, async (ctx) => {
    const st = await spinStatus(ctx.user!.id);
    const recent = await q(`SELECT s.prize_label, s.prize_kind, s.created_at, p.code FROM spins s LEFT JOIN promo_codes p ON p.id = s.promo_code_id WHERE s.user_id = $1 ORDER BY s.id DESC LIMIT 10`, [ctx.user!.id]);
    return { spin: st, recent };
  });
  r.post('/api/rewards/spin', requireUser, rateLimit('spin', 30, 10 * 60_000), async (ctx) => spin(ctx.user!.id));
  r.get('/api/rewards/leaderboard', rateLimit('cust-lb', 60, 60_000), async (ctx) => customerLeaderboard(ctx.user?.id ?? null));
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
    const store = o.via_store && o.agent_id ? await one('SELECT slug FROM agents WHERE id = $1', [o.agent_id]) : null;
    const link = `${config.publicBaseUrl}/i/${token}${store?.slug ? `?store=${store.slug}` : ''}`;
    return { invite: { token, link, amountMinor: s.invite.amount_minor } };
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
    }).refine((v) => v.kind === 'fixed' || v.value <= 10000, { message: 'At most 100%', path: ['value'] }).parse(ctx.body);
    ctx.json(201, { promo: await adminCreatePromo(ctx, b) });
  });
  r.post('/api/admin/promos/:id', requirePerm('settings.manage'), async (ctx) => {
    const b = z.object({ active: z.boolean() }).parse(ctx.body);
    const row = await one('UPDATE promo_codes SET active = $2 WHERE id = $1 RETURNING id', [Number(ctx.params.id) || 0, b.active]);
    if (!row) throw conflict('Promo code not found');
    await audit(ctx, b.active ? 'promo.enable' : 'promo.disable', 'promo_code', row.id, null, b);
    return { ok: true };
  });
  r.get('/api/admin/rewards/spins', requirePerm('analytics.view'), async () => ({
    spins: await q(`SELECT s.id, s.prize_label, s.prize_kind, s.cost_minor, s.capped, s.created_at, u.full_name, p.code FROM spins s JOIN users u ON u.id = s.user_id LEFT JOIN promo_codes p ON p.id = s.promo_code_id ORDER BY s.id DESC LIMIT 200`),
    today: await one(`SELECT count(*)::int AS spins, COALESCE(sum(cost_minor), 0)::bigint AS spent FROM spins WHERE day = (now() AT TIME ZONE 'Africa/Accra')::date`),
  }));
  r.get('/api/admin/rewards/invites', requirePerm('analytics.view'), async () => ({
    invites: await q(`SELECT i.*, o.reference, a.store_name FROM invite_rewards i JOIN orders o ON o.id = i.order_id LEFT JOIN agents a ON a.id = i.agent_id ORDER BY i.id DESC LIMIT 200`),
  }));
}
