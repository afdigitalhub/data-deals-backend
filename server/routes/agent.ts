import { assertOffer } from '../services/offers.js';
import { agentWheel, spinAgentWheel } from '../services/agentwheel.js';
import { withRefundState } from '../services/orders.js';
import { todayTotals } from '../services/today.js';
import { z } from 'zod';
import { EXPIRY_MINUTES, batchCodes, freeAvailable, generateCodes, listBatches } from '../services/freecodes.js';
import { promoOverview, startPromo, stopPromo } from '../services/orderspin.js';
import { walletBalance } from '../services/wallet.js';
import { paymentsMode } from '../config.js';
import { one, q, tx } from '../db/pool.js';
import { formatGhs, isNoEmail } from '../lib/util.js';
import { humanCode } from '../lib/crypto.js';
import { page, zId, zPhone, zText, zNetwork } from '../lib/util.js';
import { HttpError, conflict, forbidden, notFound, type Ctx, type Router } from '../http/core.js';
import { rateLimit } from '../http/security.js';
import { requireUser } from '../auth/sessions.js';
import { audit } from '../services/audit.js';
import { notify } from '../services/notify.js';
import { sendWithdrawCode, setWithdrawPin, verifyWithdrawAuth, withdrawSecurityStatus } from '../services/withdrawsecurity.js';
import { getSetting } from '../services/settings.js';
import { customerStatus } from '../services/status.js';
import { estimateAll } from '../services/eta.js';
import { agentCancelOrder, agentVerifyPayment } from '../services/orders.js';
import {
  agentBalance, agentBySlug, agentByUser, applyAgent, normalizeCode, promoUses, storeQuote, confirmFeePayment, leaderboard, payAgentFee, requestWithdrawal, transferProfitToWallet, slugOk, storeClosedReason, storePrices, type AgentRow,
  redeemAgentVoucher, subFeeFor, splitSubFee, sendSubagentReset, withdrawLimits, withdrawFeeBps, agentLapsed,
} from '../services/agents.js';

const zSlug = z.string().trim().toLowerCase().min(3, 'Use at least 3 characters').max(30, 'Use at most 30 characters').refine(slugOk, 'Use letters, numbers and single dashes only');
const zStoreName = zText(40, 3);
const zMoney = z.number().int().positive().max(10_000_000);
const zLogo = z.string().max(150_000, 'The logo is too large. Use a picture under 100 KB.').regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/, 'Use a PNG, JPG or WebP picture').nullable();

/** Public-safe view of a store (no phone numbers except the WhatsApp the agent chose to show). */
function storeView(a: AgentRow) {
  return { storeName: a.store_name || a.name, slug: a.slug, whatsapp: a.whatsapp, logo: a.logo_data, description: a.store_description || null, closedReason: storeClosedReason(a), isSubAgent: !!a.parent_agent_id, whatsappGroup: a.whatsapp_group || null, freeClaimEnabled: a.free_claim_enabled !== false, appColor: a.app_color || null };
}

function agentView(a: AgentRow, extra: Record<string, unknown> = {}) {
  return {
    id: Number(a.id), status: a.status, storeName: a.store_name, slug: a.slug, whatsapp: a.whatsapp, whatsappGroup: a.whatsapp_group || null, appColor: a.app_color || null, description: a.store_description || null, freeClaimEnabled: a.free_claim_enabled !== false, logo: a.logo_data, storeOpen: a.store_open, spinEnabled: a.spin_enabled !== false, inviteEnabled: a.invite_enabled !== false, isSubAgent: !!a.parent_agent_id,
    plan: a.plan, feeMinor: Number(a.fee_minor), paidUntil: a.paid_until, closedReason: storeClosedReason(a), lapsed: agentLapsed(a), recruitFeeMinor: Number(a.recruit_fee_minor),
    maxSubagents: a.max_subagents, autoApproveSubagents: a.auto_approve_subagents, referralCode: a.referral_code, birthDate: a.birth_date ?? null, createdAt: a.created_at, ...extra,
  };
}

async function requireAgent(ctx: Ctx, allowLapsed = false): Promise<AgentRow> {
  requireUser(ctx);
  const a = await agentByUser(ctx.user!.id);
  if (!a || a.status === 'rejected') throw forbidden('This is for agents only');
  // Monthly plan ended: the store keeps selling, but the dashboard is locked until they renew.
  if (!allowLapsed && agentLapsed(a)) throw new HttpError(402, 'Your monthly plan has ended. Renew to open your dashboard again. Your store link still works for customers.', 'subscription_lapsed');
  return a;
}

export function registerAgentRoutes(r: Router) {
  // ---------- Public: store and recruitment pages ----------
  r.get('/api/store/:slug', rateLimit('store', 120, 60_000), async (ctx) => {
    const a = await agentBySlug(String(ctx.params.slug));
    if (!a || ['pending', 'pending_payment', 'rejected'].includes(a.status)) throw notFound('This store does not exist');
    let joinSlug = a.slug;
    if (a.parent_agent_id) joinSlug = null; // resellers cannot recruit, so their store has no reseller invitation
    const view = { ...storeView(a), joinSlug, freeData: (await freeAvailable(a.slug || undefined)).enabled };
    if (view.closedReason) return { store: view, products: [], eta: { enabled: false, networks: {} } };
    const own = !!ctx.user && Number(a.user_id) === ctx.user.id;
    const prices = await storePrices(a, undefined, { express: true });
    const eta = await estimateAll();
    return {
      store: { ...view, ownStore: own },
      products: prices.map((p) => ({ id: p.productId, network: p.network, name: p.name, dataMb: p.dataMb, validity: p.validity, category: p.category, priceMinor: p.sellMinor, soldOut: p.soldOut })),
      eta: { enabled: eta.enabled, networks: Object.fromEntries(Object.entries(eta.networks).map(([k, v]) => [k, { minutes: v!.minutes, text: v!.text, source: v!.source }])) },
    };
  });

  // A phone app for one store: the same website, installed so it opens straight on that store.
  r.get('/api/store/:slug/manifest.webmanifest', rateLimit('store', 120, 60_000), async (ctx) => {
    const a = await agentBySlug(String(ctx.params.slug));
    if (!a || ['pending', 'pending_payment', 'rejected'].includes(a.status)) throw notFound('This store does not exist');
    const name = String(a.store_name || a.name || 'Data store').slice(0, 45);
    const color = /^#[0-9a-fA-F]{6}$/.test(String(a.app_color || '')) ? String(a.app_color) : '#303F9F';
    const body = {
      id: `/store/${a.slug}`, name, short_name: name.length > 14 ? name.slice(0, 14).trim() : name, description: `Buy data bundles from ${name}.`, categories: ['shopping'],
      start_url: `/store/${a.slug}?source=pwa`, scope: '/', display: 'standalone', background_color: color, theme_color: color,
      icons: [{ src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }, { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' }, { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }],
    };
    ctx.sent = true;
    ctx.res.writeHead(200, { 'Content-Type': 'application/manifest+json; charset=utf-8', 'Cache-Control': 'public, max-age=300' });
    ctx.res.end(JSON.stringify(body));
  });

  // Flyers an agent or reseller put on their own store link (shown to customers, newest last).
  r.get('/api/store/:slug/flyers', rateLimit('store', 120, 60_000), async (ctx) => {
    const a = await agentBySlug(String(ctx.params.slug));
    if (!a || ['pending', 'pending_payment', 'rejected'].includes(a.status)) throw notFound('This store does not exist');
    // Only the small list goes here; each picture is its own cacheable file so it is saved on the phone after the first look.
    const rows = await q(`SELECT id, link_url FROM store_flyers WHERE agent_id = $1 ORDER BY position, id LIMIT 5`, [a.id]);
    ctx.json(200, { flyers: rows.map((f: any) => ({ id: Number(f.id), image: `/api/store/${encodeURIComponent(String(ctx.params.slug))}/flyers/${Number(f.id)}/image`, link: f.link_url || null })) }, { 'Cache-Control': 'public, max-age=30' });
  });

  r.get('/api/store/:slug/flyers/:id/image', rateLimit('store', 240, 60_000), async (ctx) => {
    const a = await agentBySlug(String(ctx.params.slug));
    if (!a || ['pending', 'pending_payment', 'rejected'].includes(a.status)) throw notFound('This store does not exist');
    const f = await one<{ image_data: string }>(`SELECT image_data FROM store_flyers WHERE id = $1 AND agent_id = $2`, [Number(ctx.params.id) || 0, a.id]);
    const m = f && /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/s.exec(f.image_data);
    if (!m) throw notFound('Flyer not found');
    const bytes = Buffer.from(m[2], 'base64');
    ctx.res.writeHead(200, { 'Content-Type': m[1], 'Cache-Control': 'public, max-age=31536000, immutable', 'Content-Length': String(bytes.length), 'X-Content-Type-Options': 'nosniff' });
    ctx.res.end(bytes);
  });

  r.get('/api/join/:slug', rateLimit('join', 60, 60_000), async (ctx) => {
    const a = await agentBySlug(String(ctx.params.slug));
    if (!a || a.parent_agent_id || a.status !== 'active') throw notFound('This recruitment link is not active');
    const n = await one<{ n: number }>(`SELECT count(*)::int AS n FROM agents WHERE parent_agent_id = $1 AND status <> 'rejected'`, [a.id]);
    return { team: { storeName: a.store_name || a.name, slug: a.slug, feeMinor: subFeeFor(a, await getSetting('agents')), feePlan: 'one_time', autoApprove: a.auto_approve_subagents, full: n!.n >= a.max_subagents } };
  });

  // ---------- Becoming an agent ----------
  r.get('/api/agent/programme', async (ctx) => {
    const s = await getSetting('agents');
    const mine = ctx.user ? await agentByUser(ctx.user.id) : null;
    return { programme: { enabled: !!s?.enabled, plan: s?.plan ?? 'free', feeMinor: s?.plan === 'free' ? 0 : s?.fee_minor ?? 0, autoApprove: !!s?.auto_approve, freeCodeEnabled: s?.free_code_enabled !== false, defaultDiscountBps: s?.default_discount_bps ?? 0 }, agent: mine ? agentView(mine, mine.parent_agent_id ? { ...(await (async () => { const pr = await one<{ store_name: string; whatsapp: string | null }>('SELECT store_name, whatsapp FROM agents WHERE id = $1', [mine.parent_agent_id]); return { parentName: pr?.store_name ?? null, parentWhatsapp: pr?.whatsapp ?? null }; })()) } : {}) : null };
  });

  r.get('/api/agent/slug-check', rateLimit('slug', 60, 60_000), async (ctx) => {
    const slug = String(ctx.query.get('slug') || '').toLowerCase();
    if (!slugOk(slug)) return { ok: false, reason: 'Use 3 to 30 letters, numbers or dashes' };
    const taken = await agentBySlug(slug);
    return { ok: !taken || (!!ctx.user && Number(taken.user_id) === ctx.user.id), reason: taken ? 'That link is taken' : null };
  });

  r.post('/api/agent/apply', requireUser, rateLimit('agent-apply', 10, 60 * 60_000), async (ctx) => {
    const b = z.object({ store_name: zStoreName, whatsapp: zPhone, slug: zSlug, parent_slug: z.string().trim().max(30).optional(), pay_with: z.enum(['wallet', 'mobile_money', 'card']).optional(), code: z.string().trim().max(40).optional(), group_slug: z.string().trim().toLowerCase().max(30).optional() }).parse(ctx.body);
    if (b.code && !b.parent_slug && (await getSetting('agents'))?.free_code_enabled === false) throw new HttpError(409, 'Free registration codes are switched off right now.');
    const r2 = await applyAgent(ctx, { storeName: b.store_name, whatsapp: b.whatsapp, slug: b.slug, parentSlug: b.parent_slug, payWith: b.pay_with, skipPayment: !!b.code && !b.parent_slug });
    if (b.code && !b.parent_slug && r2.agent.status === 'pending_payment') { await redeemAgentVoucher(ctx, r2.agent.id, b.code); r2.agent = (await agentByUser(ctx.user!.id))!; }
    if (b.group_slug) await q(`UPDATE agents SET group_id = (SELECT id FROM sales_groups WHERE slug = $2 AND active) WHERE id = $1 AND group_id IS NULL`, [r2.agent.id, b.group_slug]);
    ctx.json(201, { agent: agentView(r2.agent), payment: r2.payment });
  });

  // Pay the sign-up fee again (first try failed) or renew a monthly store.
  r.post('/api/agent/pay', requireUser, rateLimit('agent-pay', 10, 10 * 60_000), async (ctx) => {
    const a = await requireAgent(ctx, true);
    const b = z.object({ pay_with: z.enum(['wallet', 'mobile_money', 'card']) }).parse(ctx.body);
    if (a.status === 'pending_payment') return { payment: await payAgentFee(ctx, a, a.parent_agent_id ? 'sub_registration' : 'signup', b.pay_with) };
    if (a.plan === 'sub_monthly') {
      // Monthly reseller fee: the current amount set by their agent, split with the platform.
      const parent = (await one<AgentRow>('SELECT * FROM agents WHERE id = $1', [a.parent_agent_id]))!;
      const fee = subFeeFor(parent, await getSetting('agents'));
      await q('UPDATE agents SET fee_minor = $2 WHERE id = $1', [a.id, fee]);
      return { payment: await payAgentFee(ctx, { ...a, fee_minor: fee }, 'sub_renewal', b.pay_with) };
    }
    if (a.plan !== 'monthly') throw conflict('There is nothing to pay');
    return { payment: await payAgentFee(ctx, a, 'renewal', b.pay_with) };
  });

  r.post('/api/agent/redeem', requireUser, rateLimit('agent-redeem', 8, 10 * 60_000), async (ctx) => {
    const a = await requireAgent(ctx, true);
    const b = z.object({ code: z.string().trim().min(4).max(40) }).parse(ctx.body);
    return redeemAgentVoucher(ctx, a.id, b.code);
  });

  r.get('/api/agent/fees/:ref', requireUser, async (ctx) => {
    const a = await requireAgent(ctx);
    let p = await one('SELECT * FROM agent_fee_payments WHERE reference = $1 AND agent_id = $2', [String(ctx.params.ref).toUpperCase(), a.id]);
    if (!p) throw notFound('Payment not found');
    if (p.status === 'initialized') { try { await confirmFeePayment(p.reference, 'verify'); } catch { /* try again on next poll */ } p = await one('SELECT * FROM agent_fee_payments WHERE id = $1', [p.id]); }
    const fresh = (await agentByUser(ctx.user!.id))!;
    return { payment: { reference: p.reference, amountMinor: Number(p.amount_minor), status: p.status === 'success' ? 'paid' : p.status === 'initialized' ? 'pending' : 'failed', kind: p.kind }, agent: agentView(fresh) };
  });

  // ---------- Portal: dashboard ----------
  r.get('/api/agent/today', requireUser, async (ctx) => {
    const a = await requireAgent(ctx);
    const [t, balanceMinor, p] = await Promise.all([todayTotals({ userId: Number(ctx.user!.id), agentId: Number(a.id) }), walletBalance(ctx.user!.id),
      one(`SELECT COALESCE(sum(amount_minor), 0)::bigint AS profit FROM agent_ledger WHERE agent_id = $1 AND type IN ('sale_profit','sub_profit','profit_reversal','sub_fee')
        AND created_at >= date_trunc('day', now() AT TIME ZONE 'Africa/Accra') AT TIME ZONE 'Africa/Accra'`, [a.id])]);
    const way = await sendingProfit(Number(a.id), `date_trunc('day', now() AT TIME ZONE 'Africa/Accra') AT TIME ZONE 'Africa/Accra'`);
    // All the profit this agent has made so far. Withdrawing it does not lower this number.
    const all = await one(`SELECT COALESCE(sum(amount_minor), 0)::bigint AS profit FROM agent_ledger WHERE agent_id = $1 AND type IN ('sale_profit','sub_profit','profit_reversal','sub_fee')`, [a.id]);
    const allWay = await sendingProfit(Number(a.id), `'-infinity'::timestamptz`);
    return { today: { ...t, balanceMinor, profitMinor: Number(p!.profit) + way, sendingProfitMinor: way, totalProfitMinor: Number(all!.profit) + allWay, totalSendingProfitMinor: allWay } };
  });

  r.get('/api/agent/dashboard', requireUser, async (ctx) => {
    const a = await requireAgent(ctx);
    const includeTest = paymentsMode() !== 'live';
    const periods = { today: `date_trunc('day', now() AT TIME ZONE 'Africa/Accra') AT TIME ZONE 'Africa/Accra'`, week: `(date_trunc('week', (now() AT TIME ZONE 'Africa/Accra') + interval '1 day') - interval '1 day') AT TIME ZONE 'Africa/Accra'`, month: `date_trunc('month', now() AT TIME ZONE 'Africa/Accra') AT TIME ZONE 'Africa/Accra'`, all: `'-infinity'::timestamptz` };
    const stats: Record<string, unknown> = {};
    for (const [k, since] of Object.entries(periods)) {
      const o = await one(`SELECT COALESCE(sum(total_minor) FILTER (WHERE status = 'successful'), 0)::bigint AS revenue,
          count(*) FILTER (WHERE status IN ('paid','queued','processing','needs_review','successful'))::int AS orders,
          count(DISTINCT lower(contact_email)) FILTER (WHERE status IN ('paid','queued','processing','needs_review','successful'))::int AS customers
        FROM orders WHERE agent_id = $1 AND via_store AND created_at >= ${since} AND ($2 OR NOT is_test)`, [a.id, includeTest]);
      const p = await one(`SELECT COALESCE(sum(amount_minor), 0)::bigint AS profit FROM agent_ledger WHERE agent_id = $1 AND type IN ('sale_profit','sub_profit','profit_reversal','sub_fee') AND created_at >= ${since}`, [a.id]);
      stats[k] = { revenueMinor: Number(o.revenue), orders: o.orders, customers: o.customers, profitMinor: Number(p.profit) + await sendingProfit(Number(a.id), since) };
    }
    const money = await one(`SELECT
        COALESCE(sum(amount_minor) FILTER (WHERE type IN ('sale_profit','sub_profit','profit_reversal','sub_fee','commission')), 0)::bigint AS earned,
        COALESCE(-sum(amount_minor) FILTER (WHERE type = 'withdrawal'), 0)::bigint AS withdrawn,
        COALESCE(sum(amount_minor) FILTER (WHERE type = 'sub_profit'), 0)::bigint AS sub_profit
      FROM agent_ledger WHERE agent_id = $1`, [a.id]);
    const pending = await one(`SELECT COALESCE(sum(CASE WHEN agent_id = $1 THEN agent_profit_minor ELSE 0 END + CASE WHEN parent_agent_id = $1 THEN parent_profit_minor ELSE 0 END), 0)::bigint AS p
      FROM orders WHERE (agent_id = $1 OR parent_agent_id = $1) AND via_store AND status IN ('paid','processing') AND ($2 OR NOT is_test)`, [a.id, includeTest]);
    const subs = await one(`SELECT count(*) FILTER (WHERE status = 'active')::int AS active, count(*) FILTER (WHERE status IN ('pending','pending_payment'))::int AS pending,
        (SELECT COALESCE(sum(total_minor), 0)::bigint FROM orders WHERE parent_agent_id = $1 AND status = 'successful' AND ($2 OR NOT is_test)) AS sub_sales
      FROM agents WHERE parent_agent_id = $1`, [a.id, includeTest]);
    const recent = await q(`SELECT reference, status, network_code, product_snapshot, recipient_phone, total_minor, agent_profit_minor, created_at FROM orders WHERE agent_id = $1 AND via_store AND status NOT IN ('pending_payment','expired','payment_failed') ORDER BY created_at DESC LIMIT 5`, [a.id]);
    const lb = await leaderboard(Number(a.id), 3, a.parent_agent_id ? 'sub' : 'agent');
    return {
      agent: agentView(a), stats,
      money: { availableMinor: await agentBalance(Number(a.id)), walletMinor: await walletBalance(ctx.user!.id), pendingMinor: Number(pending.p), totalEarnedMinor: Number(money.earned), withdrawnMinor: Number(money.withdrawn), subProfitMinor: Number(money.sub_profit) },
      subAgents: { active: subs.active, pending: subs.pending, salesMinor: Number(subs.sub_sales) },
      recentOrders: (await withRefundState(recent as any[])).map(agentOrderRow), rank: lb.you,
    };
  });

  // Announcement banners the owner wrote for agents and resellers.
  r.get('/api/agent/announcements', requireUser, async (ctx) => {
    const a = await requireAgent(ctx);
    const s = await getSetting('agents');
    const now = Date.now();
    const mine = a.parent_agent_id ? 'resellers' : 'agents';
    return { items: (s?.announcements ?? []).filter((x: any) => x.active && (x.audience === 'all' || x.audience === 'everyone' || x.audience === mine) && (!x.ends_at || new Date(x.ends_at).getTime() > now))
      .map((x: any) => ({ id: x.id, title: x.title, text: x.text, tone: x.tone, show: x.show === 'popup' ? 'popup' : 'bar', linkLabel: x.link_label || null, linkUrl: x.link_url || null })) };
  });

  // Announcements the owner wrote for customers (audience "customers" or "everyone"). Public: no sign-in needed.
  r.get('/api/public/announcements', rateLimit('pub-ann', 120, 60_000), async () => {
    const s = await getSetting('agents');
    const now = Date.now();
    return { items: (s?.announcements ?? []).filter((x: any) => x.active && (x.audience === 'customers' || x.audience === 'everyone') && (!x.ends_at || new Date(x.ends_at).getTime() > now))
      .map((x: any) => ({ id: x.id, title: x.title, text: x.text, tone: x.tone, show: x.show === 'popup' ? 'popup' : 'bar', linkLabel: x.link_label || null, linkUrl: x.link_url || null })) };
  });

  // ---------- Portal: products & pricing ----------
  r.get('/api/agent/products', requireUser, async (ctx) => {
    const a = await requireAgent(ctx);
    return { products: await storePrices(a, undefined, { express: true }), isSubAgent: !!a.parent_agent_id };
  });

  const priceItems = z.object({ items: z.array(z.object({ product_id: z.number().int().positive(), price_minor: zMoney.nullable() })).min(1).max(300) });
  async function savePrices(ctx: Ctx, table: 'agent_prices' | 'agent_sub_prices') {
    const a = await requireAgent(ctx);
    if (table === 'agent_sub_prices' && a.parent_agent_id) throw forbidden('Resellers cannot have their own resellers');
    const b = priceItems.parse(ctx.body);
    const prices = new Map((await storePrices(a, undefined, { express: true })).map((p) => [p.productId, p]));
    const errors: Record<string, string> = {};
    for (const it of b.items) {
      const p = prices.get(it.product_id);
      if (!p) { errors[String(it.product_id)] = 'This bundle is not on sale'; continue; }
      const floor = table === 'agent_sub_prices' ? p.subFloorMinor ?? p.costMinor : p.costMinor;
      if (it.price_minor !== null && it.price_minor < floor) errors[String(it.product_id)] = table === 'agent_sub_prices' ? `Must be at least the admin price, ${formatGhs(floor)}` : `Must be at least your cost, ${formatGhs(floor)}`;
    }
    if (Object.keys(errors).length) throw new HttpError(400, 'Some prices are below your cost price. Fix them and save again.', 'below_cost', errors);
    await tx(async (db) => {
      for (const it of b.items) {
        if (it.price_minor === null) await db.query(`DELETE FROM ${table} WHERE agent_id = $1 AND product_id = $2`, [a.id, it.product_id]);
        else await db.query(`INSERT INTO ${table} (agent_id, product_id, price_minor) VALUES ($1,$2,$3) ON CONFLICT (agent_id, product_id) DO UPDATE SET price_minor = EXCLUDED.price_minor, updated_at = now()`, [a.id, it.product_id, it.price_minor]);
      }
    });
    return { products: await storePrices(a, undefined, { express: true }) };
  }
  r.put('/api/agent/prices', requireUser, async (ctx) => savePrices(ctx, 'agent_prices'));
  r.put('/api/agent/sub-prices', requireUser, async (ctx) => savePrices(ctx, 'agent_sub_prices'));

  // "Apply markup to all": price = cost + fixed GHS amount, or cost + a percentage, for every bundle.
  r.post('/api/agent/markup', requireUser, async (ctx) => {
    const a = await requireAgent(ctx);
    const b = z.object({ target: z.enum(['sell', 'sub']).default('sell'), mode: z.enum(['fixed', 'percent']), value: z.number().min(0).max(100_000) }).parse(ctx.body);
    if (b.mode === 'percent' && b.value > 500) throw new HttpError(400, 'Use a markup of at most 500%');
    if (b.target === 'sub' && a.parent_agent_id) throw forbidden('Resellers cannot have their own resellers');
    const table = b.target === 'sub' ? 'agent_sub_prices' : 'agent_prices';
    const prices = await storePrices(a, undefined, { express: true });
    await tx(async (db) => {
      for (const p of prices) {
        const base = b.target === 'sub' ? p.ownStoreMinor ?? p.costMinor : p.costMinor;
        const price = b.mode === 'fixed' ? base + Math.round(b.value * 100) : base + Math.round((base * b.value) / 100);
        await db.query(`INSERT INTO ${table} (agent_id, product_id, price_minor) VALUES ($1,$2,$3) ON CONFLICT (agent_id, product_id) DO UPDATE SET price_minor = EXCLUDED.price_minor, updated_at = now()`, [a.id, p.productId, price]);
      }
    });
    return { products: await storePrices(a, undefined, { express: true }) };
  });

  // ---------- Portal: orders ----------
  r.get('/api/agent/orders', requireUser, async (ctx) => {
    const a = await requireAgent(ctx);
    const { limit, offset, page: pg, pageSize } = page(ctx.query, 20);
    const f = ctx.query.get('status') || '';
    const statusSql: Record<string, string> = {
      delivered: `status = 'successful'`, sending: `status IN ('paid','queued','processing')`, registering: `status = 'needs_review'`, failed: `status IN ('failed','refund_pending','refunded')`, unpaid: `status IN ('pending_payment','expired','payment_failed')`,
    };
    const rawQ = (ctx.query.get('q') || '').trim();
    const byRef = /[a-zA-Z]/.test(rawQ) ? rawQ.toUpperCase().replace(/[^A-Z0-9]/g, '') || null : null;
    const search = byRef ? null : rawQ.replace(/\D/g, '') || null;
    const rows = await q(`SELECT o.*, count(*) OVER()::int AS total,
        (SELECT p.provider_reference FROM payments p WHERE p.order_id = o.id ORDER BY (p.status = 'success') DESC, p.id DESC LIMIT 1) AS pay_ref,
        EXISTS (SELECT 1 FROM delivery_attempts d WHERE d.order_id = o.id AND d.status IN ('sending','pending','unknown')) AS unresolved
      FROM orders o WHERE o.agent_id = $1 AND o.via_store AND ($7 OR o.status NOT IN ('pending_payment','expired','payment_failed'))
        ${statusSql[f] ? `AND ${statusSql[f]}` : ''} AND ($2::text IS NULL OR o.recipient_phone LIKE '%' || $2 || '%' OR o.contact_phone LIKE '%' || $2 || '%')
        AND ($5::text IS NULL OR o.reference LIKE '%' || $5 || '%')
        AND ($6::text IS NULL OR o.network_code = $6)
      ORDER BY o.created_at DESC LIMIT $3 OFFSET $4`, [a.id, search, limit, offset, byRef, ['MTN', 'AT', 'TELECEL'].includes(ctx.query.get('network') || '') ? ctx.query.get('network') : null, f === '' || f === 'unpaid']);
    return { orders: (await withRefundState(rows as any[])).map(agentOrderRow), page: pg, pageSize, total: rows[0]?.total ?? 0 };
  });

  r.post('/api/agent/orders/:ref/cancel', requireUser, rateLimit('agent-cancel', 20, 60 * 60_000), async (ctx) => {
    await requireAgent(ctx);
    const b = z.object({ reason: zText(300, 5) }).parse(ctx.body);
    await agentCancelOrder(ctx, String(ctx.params.ref).toUpperCase(), b.reason);
    return { ok: true };
  });

  r.post('/api/agent/orders/:ref/verify-payment', requireUser, rateLimit('agent-verify', 60, 60 * 60_000), async (ctx) => {
    const a = await requireAgent(ctx);
    return agentVerifyPayment(ctx, a.id, String(ctx.params.ref).toUpperCase());
  });

  // ---------- Portal: customers ----------
  r.get('/api/agent/customers', requireUser, async (ctx) => {
    const a = await requireAgent(ctx);
    const rows = await q(`SELECT lower(o.contact_email) AS email, max(u.full_name) AS name, count(*)::int AS orders,
        COALESCE(sum(o.total_minor) FILTER (WHERE o.status = 'successful'), 0)::bigint AS spent, max(o.created_at) AS last_order,
        COALESCE(sum(COALESCE((o.product_snapshot->>'data_mb')::numeric, 0)) FILTER (WHERE o.status = 'successful'), 0)::numeric AS mb,
        (array_agg(o.recipient_phone ORDER BY o.created_at DESC))[1] AS last_number
      FROM orders o LEFT JOIN users u ON u.id = o.user_id
      WHERE o.agent_id = $1 AND o.via_store AND o.status NOT IN ('pending_payment','expired','payment_failed') AND (o.user_id IS NULL OR o.user_id <> $2)
      GROUP BY lower(o.contact_email) ORDER BY max(o.created_at) DESC LIMIT 500`, [a.id, ctx.user!.id]);
    const list = rows.map((c) => ({ name: c.name ?? (isNoEmail(c.email) ? `Guest ${c.last_number}` : null), email: c.email, orders: c.orders, spentMinor: Number(c.spent), dataGb: Math.round(Number(c.mb) / 1024 * 10) / 10, lastOrderAt: c.last_order, lastNumber: c.last_number }));
    const ranked = [...list].sort((x, y) => y.dataGb - x.dataGb || y.spentMinor - x.spentMinor);
    return { customers: list.map((c) => ({ ...c, rank: ranked.indexOf(c) + 1 })) };
  });


  // ---------- Portal: messages to resellers and customers (in-app notification) ----------
  r.post('/api/agent/message', requireUser, rateLimit('agent-msg', 20, 60 * 60_000), async (ctx) => {
    const a = await requireAgent(ctx);
    const b = z.object({ audience: z.enum(['subagents', 'subagent', 'customers', 'customer']), target: z.string().trim().max(120).optional(), title: zText(80, 2), body: zText(500, 2) }).parse(ctx.body);
    let ids: number[] = [];
    if (b.audience.startsWith('subagent')) {
      if (a.parent_agent_id) throw forbidden('Resellers cannot message a team');
      const rows = await q(`SELECT s.user_id FROM agents s WHERE s.parent_agent_id = $1 AND s.status = 'active' AND s.removed_at IS NULL AND ($2::bigint IS NULL OR s.id = $2)`, [a.id, b.audience === 'subagent' ? (Number(b.target) || 0) : null]);
      ids = rows.map((x) => Number(x.user_id));
    } else {
      const rows = await q(`SELECT DISTINCT o.user_id FROM orders o WHERE o.agent_id = $1 AND o.via_store AND o.user_id IS NOT NULL AND o.user_id <> $2 AND ($3::text IS NULL OR lower(o.contact_email) = lower($3))`, [a.id, ctx.user!.id, b.audience === 'customer' ? (b.target || '') : null]);
      ids = rows.map((x) => Number(x.user_id));
    }
    if (!ids.length) throw new HttpError(404, 'Nobody with an account to send this to. Use the WhatsApp link instead.', 'no_recipients');
    const from = a.store_name || a.name;
    await q(`INSERT INTO notifications (user_id, type, title, body, channel, status) SELECT unnest($1::bigint[]), 'agent_message', $2, $3, 'in_app', 'sent'`, [ids, `${b.title} (${from})`, b.body]);
    return { sent: ids.length };
  });


  // ---------- Portal: free data codes ----------
  r.get('/api/agent/free-codes', requireUser, async (ctx) => {
    const a = await requireAgent(ctx);
    const prices = await storePrices(a);
    return { batches: await listBatches(Number(a.id)), claimEnabled: a.free_claim_enabled !== false, balances: { walletMinor: await walletBalance(ctx.user!.id), profitMinor: await agentBalance(Number(a.id)) },
      products: prices.filter((p) => p.dataMb && p.dataMb <= 50 * 1024).map((p) => ({ id: p.productId, network: p.network, gb: p.dataMb! / 1024, costMinor: p.costMinor })), expiries: EXPIRY_MINUTES };
  });
  r.get('/api/agent/free-codes/:id', requireUser, async (ctx) => {
    const a = await requireAgent(ctx);
    return { codes: await batchCodes(Number(ctx.params.id) || 0, Number(a.id)) };
  });
  r.post('/api/agent/free-codes', requireUser, rateLimit('free-gen', 20, 60 * 60_000), async (ctx) => {
    const a = await requireAgent(ctx);
    if (a.status !== 'active') throw conflict('Your agent account is not active yet');
    const b = z.object({ product_id: zId, qty: z.number().int().min(1).max(100), expires_minutes: z.number().int(), pay_from: z.enum(['wallet', 'profit']) }).parse(ctx.body);
    ctx.json(201, await generateCodes({ ctx, owner: a, productId: b.product_id, qty: b.qty, expiresMinutes: b.expires_minutes, payFrom: b.pay_from }));
  });
  r.post('/api/agent/free-claim', requireUser, async (ctx) => {
    const a = await requireAgent(ctx);
    const b = z.object({ enabled: z.boolean() }).parse(ctx.body);
    await q('UPDATE agents SET free_claim_enabled = $2 WHERE id = $1', [a.id, b.enabled]);
    return { ok: true };
  });


  // ---------- Portal: my own spin wheel (budget + own prizes) ----------
  const spinBody = z.object({ budget_minor: zMoney, pay_from: z.enum(['wallet', 'profit']), try_again_weight: z.number().int().min(0).max(100).default(50),
    prizes: z.array(z.object({ network: zNetwork, gb: z.number().min(0.5).max(50), weight: z.number().int().min(1).max(100) })).min(1).max(8) });
  r.get('/api/agent/spin-promo', requireUser, async (ctx) => {
    const a = await requireAgent(ctx);
    const prods = await storePrices(a);
    return { ...(await promoOverview(Number(a.id))), balances: { walletMinor: await walletBalance(ctx.user!.id), profitMinor: await agentBalance(Number(a.id)) },
      products: prods.filter((p) => p.dataMb && p.dataMb <= 50 * 1024).map((p) => ({ network: p.network, gb: p.dataMb! / 1024, costMinor: p.costMinor })) };
  });
  r.post('/api/agent/spin-promo', requireUser, async (ctx) => {
    const a = await requireAgent(ctx);
    if (a.status !== 'active') throw conflict('Your agent account is not active yet');
    const b = spinBody.parse(ctx.body);
    await startPromo(ctx.user!.id, Number(a.id), { budgetMinor: b.budget_minor, payFrom: b.pay_from, prizes: b.prizes, tryAgainWeight: b.try_again_weight });
    return { ok: true };
  });
  // The admin's reward wheel: spins earned by delivered store orders.
  r.get('/api/agent/reward-wheel', requireUser, async (ctx) => ({ wheel: await agentWheel(await requireAgent(ctx)) }));
  r.post('/api/agent/reward-wheel/spin', requireUser, rateLimit('reward-wheel', 20, 10 * 60_000), async (ctx) => { const a = await requireAgent(ctx); return { result: await spinAgentWheel(ctx, a), wheel: await agentWheel(a) }; });
  r.post('/api/agent/spin-promo/stop', requireUser, async (ctx) => { const a = await requireAgent(ctx); await stopPromo(Number(a.id)); return { ok: true }; });

  // ---------- Portal: withdrawals ----------
  r.get('/api/agent/withdrawals', requireUser, async (ctx) => {
    const a = await requireAgent(ctx);
    const s = await getSetting('agents');
    const list = await q(`SELECT id, amount_minor, fee_minor, momo_number, momo_network, momo_name, status, payout_reference, note, created_at, processed_at FROM agent_withdrawals WHERE agent_id = $1 ORDER BY id DESC LIMIT 50`, [a.id]);
    return { availableMinor: await agentBalance(Number(a.id)), feeBps: withdrawFeeBps(s), minWithdrawalMinor: withdrawLimits(s, !!a.parent_agent_id).min, maxWithdrawalMinor: withdrawLimits(s, !!a.parent_agent_id).max, withdrawals: list };
  });
  // Profit summary and history for the Profit & withdrawals page.
  r.get('/api/agent/profit', requireUser, async (ctx) => {
    const a = await requireAgent(ctx);
    const t = await one(`SELECT
        COALESCE(sum(amount_minor) FILTER (WHERE type = 'sale_profit'), 0)::bigint AS own,
        COALESCE(sum(amount_minor) FILTER (WHERE type = 'sub_profit'), 0)::bigint AS team,
        COALESCE(sum(amount_minor) FILTER (WHERE type = 'sub_fee'), 0)::bigint AS fees,
        COALESCE(sum(amount_minor) FILTER (WHERE type = 'profit_reversal'), 0)::bigint AS reversed,
        COALESCE(-sum(amount_minor) FILTER (WHERE type = 'withdrawal'), 0)::bigint AS withdrawn
      FROM agent_ledger WHERE agent_id = $1`, [a.id]);
    const pending = await one(`SELECT COALESCE(sum(CASE WHEN agent_id = $1 THEN agent_profit_minor ELSE 0 END + CASE WHEN parent_agent_id = $1 THEN parent_profit_minor ELSE 0 END), 0)::bigint AS p
      FROM orders WHERE (agent_id = $1 OR parent_agent_id = $1) AND via_store AND status IN ('paid','processing') AND NOT is_test`, [a.id]);
    const rows = await q(`SELECT l.id, l.type, l.amount_minor, l.note, l.created_at FROM agent_ledger l WHERE l.agent_id = $1 ORDER BY l.id DESC LIMIT 100`, [a.id]);
    const waiting = await q(`SELECT reference, product_snapshot->>'name' AS product, recipient_phone, status, created_at,
        (CASE WHEN agent_id = $1 THEN agent_profit_minor ELSE 0 END + CASE WHEN parent_agent_id = $1 THEN parent_profit_minor ELSE 0 END)::bigint AS profit
      FROM orders WHERE (agent_id = $1 OR parent_agent_id = $1) AND via_store AND status IN ('paid','processing') AND NOT is_test ORDER BY created_at DESC LIMIT 50`, [a.id]);
    const s = await getSetting('agents');
    return {
      waiting: waiting.filter((w: any) => Number(w.profit) > 0).map((w: any) => ({ reference: w.reference, product: w.product, phone: w.recipient_phone, profitMinor: Number(w.profit), createdAt: w.created_at })),
      isSubAgent: !!a.parent_agent_id,
      availableMinor: await agentBalance(Number(a.id)), walletMinor: await walletBalance(ctx.user!.id), pendingMinor: Number(pending?.p ?? 0),
      ownProfitMinor: Number(t!.own) + Number(t!.reversed), teamProfitMinor: Number(t!.team), feesMinor: Number(t!.fees), withdrawnMinor: Number(t!.withdrawn),
      minWithdrawalMinor: withdrawLimits(s, !!a.parent_agent_id).min, maxWithdrawalMinor: withdrawLimits(s, !!a.parent_agent_id).max,
      history: rows.map((l: any) => ({ id: Number(l.id), type: l.type, amountMinor: Number(l.amount_minor), note: l.note, createdAt: l.created_at })),
    };
  });
  r.post('/api/agent/profit/transfer', requireUser, rateLimit('agent-transfer', 20, 60 * 60_000), async (ctx) => {
    const a = await requireAgent(ctx);
    const b = z.object({ amount_minor: zMoney }).parse(ctx.body);
    ctx.json(200, await transferProfitToWallet(ctx, Number(a.id), b.amount_minor));
  });
  r.post('/api/agent/withdrawals', requireUser, rateLimit('agent-withdraw', 10, 60 * 60_000), async (ctx) => {
    const a = await requireAgent(ctx);
    const b = z.object({ amount_minor: zMoney, network: zNetwork, number: zPhone, name: zText(80, 3), pin: z.string().trim().max(8).optional(), code: z.string().trim().max(8).optional() }).parse(ctx.body);
    await verifyWithdrawAuth(Number((a as any).user_id), { pin: b.pin || undefined, code: b.code || undefined });
    ctx.json(201, await requestWithdrawal(Number(a.id), { amountMinor: b.amount_minor, network: b.network, number: b.number, name: b.name }));
  });

  // Withdrawal PIN / emailed code
  r.get('/api/agent/withdraw-security', requireUser, async (ctx) => { await requireAgent(ctx); return withdrawSecurityStatus(ctx.user!.id); });
  r.post('/api/agent/withdraw-pin', requireUser, rateLimit('withdraw-pin', 6, 60 * 60_000), async (ctx) => {
    await requireAgent(ctx);
    const b = z.object({ password: z.string().min(1).max(200), pin: z.string().trim().max(8), old_pin: z.string().trim().max(8).optional() }).parse(ctx.body);
    return setWithdrawPin(ctx, ctx.user!.id, { password: b.password, pin: b.pin, oldPin: b.old_pin });
  });
  r.post('/api/agent/withdraw-code', requireUser, rateLimit('withdraw-code', 5, 60 * 60_000), async (ctx) => { await requireAgent(ctx); return sendWithdrawCode(ctx.user!.id); });

  // ---------- Portal: store settings ----------
  r.patch('/api/agent/store', requireUser, async (ctx) => {
    const a = await requireAgent(ctx);
    const b = z.object({ store_name: zStoreName, whatsapp: zPhone, store_open: z.boolean(), logo: zLogo.optional(), spin_enabled: z.boolean().optional(), invite_enabled: z.boolean().optional(), store_description: z.string().trim().max(160, 'Keep it under 160 characters').optional(), app_color: z.string().regex(/^(#[0-9a-fA-F]{6})?$/, 'Pick a colour from the list').optional(), whatsapp_group: z.string().trim().max(200).regex(/^(https:\/\/(chat\.whatsapp\.com|whatsapp\.com\/channel)\/[A-Za-z0-9_\-?=&./]+)?$/, 'Paste a WhatsApp group or channel link (https://chat.whatsapp.com/...)').optional() }).parse(ctx.body);
    if (b.logo) {
      // Check the real file type, not just what the data: URL claims (no SVG, no scripts).
      const bytes = Buffer.from(b.logo.split(',')[1] || '', 'base64');
      const real = bytes[0] === 0x89 && bytes[1] === 0x50 ? 'png' : bytes[0] === 0xff && bytes[1] === 0xd8 ? 'jpeg' : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP' ? 'webp' : null;
      if (!real || !b.logo.startsWith(`data:image/${real};`)) throw new HttpError(400, 'That file is not a real PNG, JPG or WebP picture', 'bad_image');
    }
    await q(`UPDATE agents SET store_name = $2, whatsapp = $3, store_open = $4, logo_data = CASE WHEN $5::boolean THEN $6 ELSE logo_data END, spin_enabled = COALESCE($7, spin_enabled), whatsapp_group = CASE WHEN $8::boolean THEN NULLIF($9,'') ELSE whatsapp_group END, invite_enabled = COALESCE($10, invite_enabled), app_color = CASE WHEN $13::boolean THEN NULLIF($14,'') ELSE app_color END, store_description = CASE WHEN $11::boolean THEN NULLIF($12,'') ELSE store_description END, updated_at = now() WHERE id = $1`,
      [a.id, b.store_name, b.whatsapp, b.store_open, b.logo !== undefined, b.logo ?? null, b.spin_enabled ?? null, b.whatsapp_group !== undefined, b.whatsapp_group ?? '', b.invite_enabled ?? null, b.store_description !== undefined, b.store_description ?? '', b.app_color !== undefined, b.app_color ?? '']);
    return { agent: agentView((await agentByUser(ctx.user!.id))!) };
  });

  // ---------- Portal: my birthday (the app and the owners send greetings on the day) ----------
  r.put('/api/agent/birthday', requireUser, rateLimit('agent-birthday', 10, 60 * 60_000), async (ctx) => {
    const a = await requireAgent(ctx);
    const b = z.object({ birth_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose your date of birth') }).parse(ctx.body);
    const d = new Date(`${b.birth_date}T00:00:00Z`);
    const ok = !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === b.birth_date;
    const age = (Date.now() - d.getTime()) / (365.25 * 86_400_000);
    if (!ok || age < 13 || age > 100) throw new HttpError(400, 'Please check the date of birth', 'bad_dob', { birth_date: 'Please check the date of birth' });
    await q('UPDATE agents SET birth_date = $2, birthday_greeted_year = CASE WHEN birth_date IS DISTINCT FROM $2 THEN NULL ELSE birthday_greeted_year END WHERE id = $1', [a.id, b.birth_date]);
    return { agent: agentView((await agentByUser(ctx.user!.id))!) };
  });

  // ---------- Portal: flyers on my store link ----------
  const zFlyer = z.object({
    image: z.string().max(560_000, 'That picture is too large. Choose a smaller one.').regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/, 'Use a PNG, JPG or WebP picture'),
    link: z.string().trim().max(200).regex(/^(https:\/\/[^\s]+)?$/, 'A link must start with https://').optional().nullable(),
  });
  r.get('/api/agent/flyers', requireUser, async (ctx) => {
    const a = await requireAgent(ctx);
    const rows = await q(`SELECT id, image_data, link_url FROM store_flyers WHERE agent_id = $1 ORDER BY position, id`, [a.id]);
    return { flyers: rows.map((f: any) => ({ id: Number(f.id), image: f.image_data, link: f.link_url || null })), max: 5 };
  });
  r.post('/api/agent/flyers', requireUser, async (ctx) => {
    const a = await requireAgent(ctx);
    const b = zFlyer.parse(ctx.body);
    const bytes = Buffer.from(b.image.split(',')[1] || '', 'base64');
    const real = bytes[0] === 0x89 && bytes[1] === 0x50 ? 'png' : bytes[0] === 0xff && bytes[1] === 0xd8 ? 'jpeg' : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP' ? 'webp' : null;
    if (!real || !b.image.startsWith(`data:image/${real};`)) throw new HttpError(400, 'That file is not a real PNG, JPG or WebP picture', 'bad_image');
    const n = await one<{ n: number }>('SELECT count(*)::int AS n FROM store_flyers WHERE agent_id = $1', [a.id]);
    if ((n?.n ?? 0) >= 5) throw new HttpError(409, 'You can have up to 5 flyers. Remove one first.', 'flyer_limit');
    const row = await one<{ id: string }>(`INSERT INTO store_flyers (agent_id, image_data, link_url, position) VALUES ($1,$2,NULLIF($3,''),$4) RETURNING id`, [a.id, b.image, b.link ?? '', n?.n ?? 0]);
    ctx.json(201, { id: Number(row!.id) });
  });
  r.delete('/api/agent/flyers/:id', requireUser, async (ctx) => {
    const a = await requireAgent(ctx);
    await q('DELETE FROM store_flyers WHERE id = $1 AND agent_id = $2', [Number(ctx.params.id) || 0, a.id]);
    return { ok: true };
  });

  // ---------- Portal: resellers (top-level agents only) ----------
  async function requireRecruiter(ctx: Ctx) {
    const a = await requireAgent(ctx);
    if (a.parent_agent_id) throw forbidden('Resellers cannot recruit others');
    return a;
  }
  r.get('/api/agent/subagents', requireUser, async (ctx) => {
    const a = await requireRecruiter(ctx);
    const includeTest = paymentsMode() !== 'live';
    const term = String(ctx.query.get('q') || '').trim().toLowerCase().slice(0, 60);
    const rows = await q(`SELECT s.id, s.store_name, s.slug, s.status, s.created_at, s.withdrawals_blocked, s.removed_at, s.plan, s.paid_until, u.full_name, u.phone, u.email,
        (SELECT count(*)::int FROM orders o WHERE o.agent_id = s.id AND o.status = 'successful' AND ($2 OR NOT o.is_test)) AS delivered,
        (SELECT COALESCE(sum(o.total_minor), 0)::bigint FROM orders o WHERE o.agent_id = s.id AND o.status = 'successful' AND ($2 OR NOT o.is_test)) AS sales,
        (SELECT COALESCE(sum(COALESCE((o.product_snapshot->>'data_mb')::numeric, 0)), 0)::numeric FROM orders o WHERE o.agent_id = s.id AND o.status = 'successful' AND ($2 OR NOT o.is_test)) AS mb,
        (SELECT count(DISTINCT lower(o.contact_email))::int FROM orders o WHERE o.agent_id = s.id AND o.via_store AND o.status = 'successful') AS customers,
        (SELECT COALESCE(sum(l.amount_minor), 0)::bigint FROM agent_ledger l JOIN orders o ON o.id = l.order_id WHERE l.agent_id = $1 AND o.agent_id = s.id AND l.type IN ('sub_profit','profit_reversal')) AS my_profit,
        (SELECT COALESCE(sum(l.amount_minor), 0)::bigint FROM agent_ledger l JOIN agent_fee_payments f ON f.id = l.fee_payment_id WHERE l.agent_id = $1 AND f.agent_id = s.id AND l.type = 'sub_fee') AS my_fees,
        (SELECT COALESCE(sum(amount_minor), 0)::bigint FROM agent_ledger WHERE agent_id = s.id) AS balance
      FROM agents s JOIN users u ON u.id = s.user_id WHERE s.parent_agent_id = $1
        AND ($3 = '' OR lower(s.store_name) LIKE '%' || $3 || '%' OR lower(u.full_name) LIKE '%' || $3 || '%' OR u.phone LIKE '%' || $3 || '%' OR lower(s.slug) LIKE '%' || $3 || '%')
      ORDER BY (s.status = 'pending') DESC, s.created_at DESC`, [a.id, includeTest, term]);
    const st = await getSetting('agents');
    return {
      settings: { recruitFeeMinor: Number(a.recruit_fee_minor), recruitPlan: a.recruit_plan ?? 'one_time', maxSubagents: a.max_subagents, autoApprove: a.auto_approve_subagents, slug: a.slug,
        feeMinMinor: Number(st?.sub_fee_min_minor ?? 1000), feeMaxMinor: Number(st?.sub_fee_max_minor ?? 8000), platformBps: Number(st?.sub_fee_platform_bps ?? 3000) },
      subagents: rows.map((x) => ({
        id: Number(x.id), storeName: x.store_name, slug: x.slug, status: x.removed_at ? 'removed' : x.status, name: x.full_name, phone: x.phone, createdAt: x.created_at,
        delivered: x.delivered, customers: x.customers, dataGb: Math.round(Number(x.mb) / 1024 * 10) / 10, salesMinor: Number(x.sales), myProfitMinor: Number(x.my_profit), myFeesMinor: Number(x.my_fees), balanceMinor: Number(x.balance),
        withdrawalsBlocked: x.withdrawals_blocked, plan: x.plan, paidUntil: x.paid_until,
      })),
      fees: await q(`SELECT f.reference, f.kind, f.amount_minor, f.agent_share_minor, f.platform_share_minor, f.paid_at, s.store_name FROM agent_fee_payments f JOIN agents s ON s.id = f.agent_id
        WHERE f.payee_agent_id = $1 AND f.status = 'success' ORDER BY f.id DESC LIMIT 30`, [a.id]),
    };
  });
  r.patch('/api/agent/recruitment', requireUser, async (ctx) => {
    const a = await requireRecruiter(ctx);
    const st = await getSetting('agents');
    const min = Number(st?.sub_fee_min_minor ?? 1000); const max = Number(st?.sub_fee_max_minor ?? 8000);
    const b = z.object({
      recruit_fee_minor: z.number().int().min(min, `The lowest fee you can set is ${formatGhs(min)}`).max(max, `The highest fee you can set is ${formatGhs(max)}`),
      // Agents can only charge a one-time joining fee or nothing. An old 'monthly' value from a stale page is stored as one-time.
      recruit_plan: z.enum(['one_time', 'monthly']).default('one_time').transform(() => 'one_time' as const),
      max_subagents: z.number().int().min(0).max(1000), auto_approve: z.boolean(),
    }).parse(ctx.body);
    await q(`UPDATE agents SET recruit_fee_minor = $2, max_subagents = $3, auto_approve_subagents = $4, recruit_plan = $5, updated_at = now() WHERE id = $1`, [a.id, b.recruit_fee_minor, b.max_subagents, b.auto_approve, b.recruit_plan]);
    await audit(ctx, 'agent.recruitment', 'agent', a.id, { fee: a.recruit_fee_minor, plan: a.recruit_plan }, b);
    return { ok: true, split: splitSubFee(b.recruit_fee_minor, Number(st?.sub_fee_platform_bps ?? 3000)) };
  });
  // What one of my resellers has been doing: their recent orders and what I earned from them.
  r.get('/api/agent/subagents/:id/activity', requireUser, async (ctx) => {
    const a = await requireRecruiter(ctx);
    const id = Number(ctx.params.id) || 0;
    const s = await one<any>('SELECT s.id, s.store_name, s.slug, s.status, s.created_at, u.full_name, u.phone, u.email FROM agents s JOIN users u ON u.id = s.user_id WHERE s.id = $1 AND s.parent_agent_id = $2', [id, a.id]);
    if (!s) throw notFound('Reseller not found');
    const [orders, earned] = await Promise.all([
      q(`SELECT o.* FROM orders o WHERE o.agent_id = $1 AND o.via_store ORDER BY o.id DESC LIMIT 25`, [id]),
      q(`SELECT l.type, l.amount_minor, l.created_at, l.note FROM agent_ledger l LEFT JOIN orders o ON o.id = l.order_id WHERE l.agent_id = $1 AND l.type IN ('sub_profit','sub_fee') AND (o.agent_id = $2 OR l.type = 'sub_fee') ORDER BY l.id DESC LIMIT 15`, [a.id, id]),
    ]);
    return { sub: { id: Number(s.id), storeName: s.store_name, slug: s.slug, status: s.status, name: s.full_name, phone: s.phone, email: s.email, joinedAt: s.created_at }, orders: (await withRefundState(orders as any[])).map(agentOrderRow), earned: earned.map((e: any) => ({ type: e.type, amountMinor: Number(e.amount_minor), createdAt: e.created_at, note: e.note })) };
  });
  r.post('/api/agent/subagents/:id/:action', requireUser, rateLimit('subagent-action', 60, 10 * 60_000), async (ctx) => {
    const a = await requireRecruiter(ctx);
    const action = String(ctx.params.action);
    if (!['approve', 'reject', 'pause', 'restore', 'block_withdrawals', 'unblock_withdrawals', 'remove', 'reset_password'].includes(action)) throw notFound();
    const id = Number(ctx.params.id) || 0;
    if (action === 'reset_password') {
      const s = await one<AgentRow & { email: string; full_name: string }>('SELECT a.*, u.email, u.full_name FROM agents a JOIN users u ON u.id = a.user_id WHERE a.id = $1 AND a.parent_agent_id = $2', [id, a.id]);
      if (!s) throw notFound('Reseller not found');
      const sent = await sendSubagentReset(ctx, s);
      await audit(ctx, 'subagent.reset_password', 'agent', s.id, null, { by_agent: a.id, sent });
      return { ok: true, sent };
    }
    await tx(async (db) => {
      const s = await one<AgentRow>('SELECT * FROM agents WHERE id = $1 AND parent_agent_id = $2 FOR NO KEY UPDATE', [id, a.id], db);
      if (!s) throw notFound('Reseller not found');
      if (s.removed_at) throw conflict('This reseller was removed');
      if (action === 'block_withdrawals' || action === 'unblock_withdrawals') {
        await db.query('UPDATE agents SET withdrawals_blocked = $2, updated_at = now() WHERE id = $1', [s.id, action === 'block_withdrawals']);
      } else if (action === 'remove') {
        // The store closes; earnings stay payable; order history is kept.
        await db.query(`UPDATE agents SET status = 'suspended', removed_at = now(), removed_by = $2, store_open = false, status_note = 'Removed by their agent', updated_at = now() WHERE id = $1`, [s.id, ctx.user!.id]);
        await notify({ userId: Number(s.user_id), type: 'agent', title: 'Your store was closed by your agent', body: `${a.store_name} removed you from their team. Your order history stays, and you can still withdraw what you earned.` }, db);
      } else {
        const from: Record<string, string[]> = { approve: ['pending'], reject: ['pending', 'pending_payment'], pause: ['active'], restore: ['paused'] };
        if (!from[action].includes(s.status)) throw conflict(`This reseller is ${s.status.replace('_', ' ')}`);
        const to = action === 'approve' || action === 'restore' ? 'active' : action === 'reject' ? 'rejected' : 'paused';
        await db.query(`UPDATE agents SET status = $2, approved_at = CASE WHEN $2 = 'active' AND approved_at IS NULL THEN now() ELSE approved_at END, status_note = CASE WHEN $2 = 'paused' THEN 'Paused by their agent' ELSE status_note END, updated_at = now() WHERE id = $1`, [s.id, to]);
      }
      await audit(ctx, `subagent.${action}`, 'agent', s.id, { status: s.status, withdrawals_blocked: s.withdrawals_blocked }, { action, by_agent: a.id }, db);
    });
    return { ok: true };
  });
  // Add a reseller by hand: the person must already have an AIG Data Solution account.
  r.post('/api/agent/subagents', requireUser, async (ctx) => {
    const a = await requireRecruiter(ctx);
    if (a.status !== 'active') throw conflict('Your agent account is not active yet');
    const b = z.object({ email: z.string().trim().toLowerCase().email('Enter their account email'), store_name: zStoreName, slug: zSlug }).parse(ctx.body);
    const u = await one('SELECT id, full_name, phone FROM users WHERE lower(email) = $1 AND role = $2', [b.email, 'customer']);
    if (!u) throw new HttpError(404, 'No customer account uses that email. Ask them to create an account first.', 'no_account', { email: 'No account with this email' });
    const created = await tx(async (db) => {
      const n = await one<{ n: number }>(`SELECT count(*)::int AS n FROM agents WHERE parent_agent_id = $1 AND status <> 'rejected'`, [a.id], db);
      if (n!.n >= a.max_subagents) throw conflict('You have reached your maximum number of resellers');
      if (await one('SELECT 1 FROM agents WHERE user_id = $1', [u.id], db)) throw conflict('This person is already an agent');
      if (await agentBySlug(b.slug, db)) throw new HttpError(409, 'That store link is taken', 'slug_taken', { slug: 'That store link is taken' });
      const row = await one(`INSERT INTO agents (user_id, name, phone, referral_code, store_name, slug, whatsapp, parent_agent_id, plan, status, approved_at)
          VALUES ($1,$2,$3,$4,$5,$6,$3,$7,'sub','active',now()) RETURNING id`, [u.id, u.full_name, u.phone || '', `AG${humanCode(6)}`, b.store_name, b.slug, a.id], db);
      await audit(ctx, 'subagent.add', 'agent', row.id, null, { parent: a.id, email: b.email }, db);
      return row;
    });
    ctx.json(201, { id: Number(created.id) });
  });

  // ---------- Leaderboard (the admin can switch it off) ----------
  r.get('/api/agent/leaderboard', requireUser, async (ctx) => {
    const a = await requireAgent(ctx);
    const s = await getSetting('agents');
    if (s?.leaderboard_enabled === false) return { enabled: false, top: [], you: null, weekStart: null, total: 0 };
    return { enabled: true, ...(await leaderboard(Number(a.id), 20, a.parent_agent_id ? 'sub' : 'agent')) };
  });

  // ---------- Store promo codes ----------
  const promoBody = z.object({
    code: z.string().trim().transform(normalizeCode).refine((c) => /^[A-Z0-9]{3,20}$/.test(c), 'Use 3 to 20 letters or numbers'),
    kind: z.enum(['percent', 'fixed']),
    value: z.number().positive('Enter the discount').max(100_000),
    max_uses: z.number().int().positive().max(100_000).nullable().optional(),
    expires_at: z.string().datetime().nullable().optional(),
    active: z.boolean().default(true),
    audience: z.enum(['customers', 'subagents']).default('customers'),
  }).superRefine((v, c) => { if (v.kind === 'percent' && v.value > 100) c.addIssue({ code: 'custom', path: ['value'], message: 'At most 100%' }); });
  const promoRow = async (p: any) => ({ id: Number(p.id), code: p.code, audience: p.audience ?? 'customers', kind: p.kind, value: p.kind === 'percent' ? Number(p.value) / 100 : Number(p.value) / 100, maxUses: p.max_uses, uses: await promoUses(Number(p.id)), expiresAt: p.expires_at, active: p.active, createdAt: p.created_at });
  r.get('/api/agent/promos', requireUser, async (ctx) => {
    const a = await requireAgent(ctx);
    const rows = await q('SELECT * FROM store_promos WHERE agent_id = $1 ORDER BY active DESC, id DESC', [a.id]);
    return { promos: await Promise.all(rows.map(promoRow)) };
  });
  r.post('/api/agent/promos', requireUser, async (ctx) => {
    const a = await requireAgent(ctx);
    const b = promoBody.parse(ctx.body);
    if (b.audience === 'subagents' && a.parent_agent_id) throw forbidden('Resellers cannot make team codes');
    await assertOffer('promo');
    const value = Math.round(b.value * 100); // percent -> basis points; GHS -> pesewas
    try {
      const row = await one(`INSERT INTO store_promos (agent_id, code, kind, value, max_uses, expires_at, active, audience) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`, [a.id, b.code, b.kind, value, b.max_uses ?? null, b.expires_at ?? null, b.active, b.audience]);
      ctx.json(201, { promo: await promoRow(row) });
    } catch (e: any) {
      if (e?.code === '23505') throw new HttpError(409, 'You already have a promo code with that name', 'code_taken', { code: 'Already used in your store' });
      throw e;
    }
  });
  r.patch('/api/agent/promos/:id', requireUser, async (ctx) => {
    const a = await requireAgent(ctx);
    const b = z.object({ active: z.boolean() }).parse(ctx.body);
    const row = await one('UPDATE store_promos SET active = $3, updated_at = now() WHERE id = $1 AND agent_id = $2 RETURNING *', [Number(ctx.params.id) || 0, a.id, b.active]);
    if (!row) throw notFound('Promo code not found');
    return { promo: await promoRow(row) };
  });
  // Customers check a store promo code before paying.
  r.post('/api/store/:slug/promo', rateLimit('promo-check', 30, 10 * 60_000), async (ctx) => {
    const b = z.object({ code: z.string().trim().min(1).max(20), product_id: z.number().int().positive() }).parse(ctx.body);
    const st = await storeQuote(String(ctx.params.slug), b.product_id, ctx.user?.id ?? null, undefined, b.code);
    return { code: normalizeCode(b.code), discountMinor: st.discountMinor, totalMinor: st.totalMinor };
  });
}

/** Profit on paid orders that are still being sent. It shows in the agent's profit at once, and leaves by itself when an order fails or is refunded. */
/** Profit on orders being sent right now. An order that is on hold, under review or failed adds nothing until it is sending again or delivered (Mohammed's rule, same as the admin box). */
async function sendingProfit(agentId: number, since: string): Promise<number> {
  const x = await one(`SELECT COALESCE(sum(CASE WHEN agent_id = $1 THEN agent_profit_minor ELSE 0 END + CASE WHEN parent_agent_id = $1 THEN parent_profit_minor ELSE 0 END), 0)::bigint AS p
    FROM orders WHERE (agent_id = $1 OR parent_agent_id = $1) AND via_store AND status IN ('paid','processing') AND paid_at >= ${since} AND ($2 OR NOT is_test)`, [agentId, paymentsMode() !== 'live']);
  return Number(x?.p ?? 0);
}
function agentOrderRow(o: any) {
  const cs = customerStatus(o.status, o.refund_state);
  return {
    reference: o.reference, status: cs.status, statusLabel: cs.label, refundNote: cs.refundNote, network: o.network_code, product: o.product_snapshot?.name, dataMb: o.product_snapshot?.category === 'express' ? null : o.product_snapshot?.data_mb ?? null, // null = show its full name, "MTN Express 1GB"
    recipientPhone: o.recipient_phone, totalMinor: Number(o.total_minor), profitMinor: Number(o.agent_profit_minor), createdAt: o.created_at, deliveredAt: o.delivered_at ?? null, paidAt: o.paid_at ?? null,
    cancelled: !!o.cancelled_at, canVerify: ['pending_payment', 'payment_failed', 'expired'].includes(o.status), canCancel: o.status === 'needs_review' && o.unresolved === false,
  };
}

