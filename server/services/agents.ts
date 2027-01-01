import { assertOffer } from './offers.js';
import { config, paymentsMode } from '../config.js';
import { randomToken, sha256 } from '../lib/crypto.js';
import { emailConfigured, sendEmail } from './notify.js';
import { queueUserPush } from './push.js';
import { smsStatus } from './messaging.js';
import { smsProvider } from './sms.js';
import { one, q, tx, isUniqueViolation, type Queryable } from '../db/pool.js';
import { humanCode } from '../lib/crypto.js';
import { log } from '../lib/log.js';
import { bpsOf, formatGhs } from '../lib/util.js';
import { HttpError, conflict, notFound, type Ctx } from '../http/core.js';
import { paymentProvider, PaymentUnavailable } from '../payments/provider.js';
import { audit } from './audit.js';
import { expressProducts } from './express.js';
import { alertAdmins, notify } from './notify.js';
import { getSetting } from './settings.js';
import { insufficient, lockWallet } from './wallet.js';
import { freeStoreProgress } from './rewards.js';

// Agent stores and resellers.
// Money rules (same as the wallet): agent earnings live in the append-only agent_ledger; every debit locks the
// agent row first and a database trigger refuses any debit that would take earnings below zero. Profit is only
// credited when an order is delivered, exactly once per order and agent (unique index), never for test orders
// while the shop is live, and reversed if a delivered sale is ever refunded.

export const FEE_PREFIX = 'AF';
export const isFeeReference = (ref: string) => ref.startsWith(FEE_PREFIX);
const MONTH_DAYS = 30;
const RESERVED_SLUGS = new Set(['admin', 'api', 'store', 'join', 'agent', 'agents', 'account', 'login', 'register', 'checkout', 'order', 'track', 'support', 'aig', 'aigdata', 'help', 'about', 'www', 'assets']);

export const slugOk = (s: string) => /^[a-z0-9](?:[a-z0-9-]{1,28}[a-z0-9])$/.test(s) && !RESERVED_SLUGS.has(s) && !s.includes('--');

export type AgentRow = {
  id: number; user_id: number; name: string; phone: string; referral_code: string; status: string; store_name: string | null; slug: string | null;
  whatsapp: string | null; whatsapp_group?: string | null; app_color?: string | null; store_description?: string | null; free_claim_enabled?: boolean; logo_data: string | null; store_open: boolean; spin_enabled?: boolean; invite_enabled?: boolean; withdrawals_blocked?: boolean; removed_at?: Date | null; recruit_plan?: string; parent_agent_id: number | null; plan: string; fee_minor: number; paid_until: Date | null;
  recruit_fee_minor: number; birth_date?: string | null; birthday_greeted_year?: number | null; max_subagents: number; auto_approve_subagents: boolean; created_at: Date;
};

/** A monthly agent or reseller whose paid month has ended: the store link keeps selling, the dashboard stays locked until they renew. */
export function agentLapsed(a: AgentRow): boolean {
  return a.status === 'active' && (a.plan === 'monthly' || a.plan === 'sub_monthly') && (!a.paid_until || new Date(a.paid_until).getTime() < Date.now());
}

/** Why a store is not selling right now, or null when it is open. */
export function storeClosedReason(a: AgentRow): null | 'pending' | 'paused' | 'lapsed' | 'closed' {
  if (a.status === 'pending' || a.status === 'pending_payment' || a.status === 'rejected') return 'pending';
  if (a.status !== 'active') return 'paused';
  // A lapsed monthly plan does NOT close the store: customers can still buy. Only the owner's dashboard is locked (agentLapsed).
  if (!a.store_open) return 'closed';
  return null;
}

export async function agentByUser(userId: number, db?: Queryable): Promise<AgentRow | undefined> {
  return one<AgentRow>('SELECT * FROM agents WHERE user_id = $1', [userId], db);
}
export async function agentBySlug(slug: string, db?: Queryable): Promise<AgentRow | undefined> {
  return one<AgentRow>('SELECT * FROM agents WHERE lower(slug) = lower($1)', [slug], db);
}

// ---------- Prices ----------
export interface StorePrice {
  productId: number; network: string; name: string; dataMb: number | null; validity: string | null; category: string;
  retailMinor: number; costMinor: number; parentCostMinor: number | null; sellMinor: number; subPriceMinor: number | null; subFloorMinor: number | null; ownStoreMinor?: number | null; customSell: boolean; customSub: boolean; soldOut: boolean;
}

/**
 * Prices for every live data bundle as seen by one agent:
 * - top-level agent cost = admin agent price, or retail minus the default agent discount
 * - reseller cost = the agent's reseller price (never below the agent's own store price), or that store price
 * - selling price = the agent's own price (never below cost), or retail (never below cost)
 */
export async function storePrices(agent: AgentRow, db?: Queryable, opts: { express?: boolean } = {}): Promise<StorePrice[]> {
  // MTN Express is only added where the caller asks for it (the store, its checkout and the agent's price list).
  // Bulk lists, wheels and free codes never ask, so they can never pick it.
  const express = opts.express ? (await expressProducts(db)).map((p) => Number(p.id)) : [];
  const s = await getSetting('agents');
  const bps = s?.default_discount_bps ?? 500;
  const topId = agent.parent_agent_id ?? agent.id;
  const rows = await q(`SELECT p.id, p.network_code, p.name, p.sold_out, p.data_mb, p.validity_label, p.category, (p.price_minor + p.fee_minor)::bigint AS retail, n.sort_order,
        tc.price_minor AS admin_cost, par_sell.price_minor AS parent_sell, sp_parent.price_minor AS parent_sub_price, mine.price_minor AS my_sell, my_sub.price_minor AS my_sub_price
      FROM products p JOIN networks n ON n.code = p.network_code AND n.is_active
      LEFT JOIN agent_cost_prices tc ON tc.product_id = p.id
      LEFT JOIN agent_sub_prices sp_parent ON sp_parent.agent_id = $1 AND sp_parent.product_id = p.id AND $3
      LEFT JOIN agent_prices par_sell ON par_sell.agent_id = $1 AND par_sell.product_id = p.id
      LEFT JOIN agent_prices mine ON mine.agent_id = $2 AND mine.product_id = p.id
      LEFT JOIN agent_sub_prices my_sub ON my_sub.agent_id = $2 AND my_sub.product_id = p.id
      WHERE (p.status = 'live' OR p.id = ANY($4)) AND p.kind = 'data'
      ORDER BY n.sort_order, p.sort_order, p.price_minor, p.id`, [topId, agent.id, !!agent.parent_agent_id, express], db);
  return rows.map((r) => {
    const retail = Number(r.retail);
    // MTN Express never takes the default agent discount: its profit is too small for it.
    const topCost = r.admin_cost !== null ? Number(r.admin_cost) : r.category === 'express' ? retail : retail - bpsOf(retail, bps);
    const isSub = !!agent.parent_agent_id;
    // A reseller's cost is the agent's own store price (admin price plus what the agent added), never below it.
    const parentFloor = Math.max(topCost, r.parent_sell !== null ? Number(r.parent_sell) : topCost);
    // The agent may price a reseller anywhere from the admin price upward, even below his own store price (a reseller discount).
    const cost = isSub ? (r.parent_sub_price !== null ? Math.max(topCost, Number(r.parent_sub_price)) : parentFloor) : topCost;
    const sell = Math.max(cost, r.my_sell !== null ? Number(r.my_sell) : retail);
    const ownFloor = Math.max(topCost, r.my_sell !== null ? Number(r.my_sell) : topCost);
    const subPrice = isSub ? null : (r.my_sub_price !== null ? Math.max(topCost, Number(r.my_sub_price)) : ownFloor);
    return {
      productId: Number(r.id), network: r.network_code, name: r.name, dataMb: r.data_mb, validity: r.validity_label, category: r.category,
      retailMinor: retail, costMinor: cost, parentCostMinor: isSub ? topCost : null, sellMinor: sell, subPriceMinor: subPrice, subFloorMinor: isSub ? null : topCost, ownStoreMinor: isSub ? null : ownFloor,
      customSell: r.my_sell !== null, customSub: r.my_sub_price !== null, soldOut: !!r.sold_out,
    };
  });
}

// ---------- Store promo codes ----------
export const normalizeCode = (c: string) => c.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');

/** Orders that count as a use of a promo: everything except unpaid orders that expired or failed payment. */
export async function promoUses(promoId: number, db?: Queryable) {
  const r = await one<{ n: number }>(`SELECT count(*)::int AS n FROM orders WHERE promo_id = $1 AND status NOT IN ('expired','payment_failed')`, [promoId], db);
  return r!.n;
}

/**
 * Checks a store promo code and works out the discount for one bundle. The discount comes out of the agent's
 * profit only: it is capped so the store never sells below the agent's cost.
 */
export async function promoFor(agent: AgentRow, price: StorePrice, code: string, db?: Queryable) {
  await assertOffer('promo');
  const c = normalizeCode(code);
  const promo = await one(`SELECT * FROM store_promos WHERE agent_id = $1 AND code = $2 AND audience = 'customers'`, [agent.id, c], db);
  const bad = (m: string) => new HttpError(400, m, 'promo_invalid', { promo_code: m });
  if (!promo || !promo.active) throw bad('This promo code is not valid for this store');
  if (promo.expires_at && new Date(promo.expires_at).getTime() < Date.now()) throw bad('This promo code has expired');
  if (promo.max_uses !== null && (await promoUses(Number(promo.id), db)) >= promo.max_uses) throw bad('This promo code has been used up');
  const raw = promo.kind === 'percent' ? bpsOf(price.sellMinor, Number(promo.value)) : Number(promo.value);
  const discount = Math.min(raw, price.sellMinor - price.costMinor);
  if (discount <= 0) throw bad('This promo code cannot be used on this bundle');
  return { promo, discountMinor: discount };
}

/** A code an agent made for their resellers. Capped at the agent's own profit on the sale, so the platform price is never cut. */
export async function teamPromoFor(parentId: number, price: StorePrice, parentProfit: number, code: string, db?: Queryable) {
  await assertOffer('promo');
  const c = normalizeCode(code);
  const promo = await one(`SELECT * FROM store_promos WHERE agent_id = $1 AND code = $2 AND audience = 'subagents'`, [parentId, c], db);
  const bad = (m: string) => new HttpError(400, m, 'promo_invalid', { promo_code: m });
  if (!promo || !promo.active) throw bad('This code is not valid for your team');
  if (promo.expires_at && new Date(promo.expires_at).getTime() < Date.now()) throw bad('This promo code has expired');
  if (promo.max_uses !== null && (await promoUses(Number(promo.id), db)) >= promo.max_uses) throw bad('This promo code has been used up');
  const raw = promo.kind === 'percent' ? bpsOf(price.costMinor, Number(promo.value)) : Number(promo.value);
  const discount = Math.min(raw, parentProfit);
  if (discount <= 0) throw bad('This code cannot be used on this bundle');
  return { promo, discountMinor: discount };
}

/** Price, cost and profit split for one store sale. The store owner buying for themself pays the store price and earns the profit. */
export async function storeQuote(slug: string, productId: number, buyerUserId: number | null, db?: Queryable, promoCode?: string) {
  const agent = await agentBySlug(slug, db);
  if (!agent) throw notFound('This store does not exist');
  const closed = storeClosedReason(agent);
  if (closed) throw new HttpError(409, 'This store is closed right now. You can still buy on the main AIG Data Solution website.', 'store_closed');
  const price = (await storePrices(agent, db, { express: true })).find((p) => p.productId === productId);
  if (!price) throw new HttpError(404, 'This bundle is not sold in this store', 'product_unavailable');
  if (price.soldOut) throw new HttpError(409, 'Sorry, this bundle is out of stock right now. Please choose another size.', 'out_of_stock');
  // The store owner buying from their own store pays the same store price as everyone and earns the profit like any sale.
  const ownPurchase = buyerUserId !== null && Number(agent.user_id) === buyerUserId;
  const parentProfit = agent.parent_agent_id && price.parentCostMinor !== null ? price.costMinor - price.parentCostMinor : 0;
  if (ownPurchase && promoCode && agent.parent_agent_id) {
    // A reseller using a team code from their agent buys at cost; the discount comes out of the agent's team profit only.
    const team = await teamPromoFor(Number(agent.parent_agent_id), price, parentProfit, promoCode, db).catch(() => null);
    if (team) {
      const t = price.costMinor - team.discountMinor;
      return {
        agent, price, totalMinor: t, ownPurchase, promoId: Number(team.promo.id), promoMaxUses: team.promo.max_uses ?? null, discountMinor: team.discountMinor,
        agentCostMinor: price.costMinor, agentProfitMinor: 0,
        parentAgentId: agent.parent_agent_id, parentCostMinor: price.parentCostMinor, parentProfitMinor: parentProfit - team.discountMinor,
      };
    }
  }
  const promo = promoCode ? await promoFor(agent, price, promoCode, db) : null;
  const total = price.sellMinor - (promo?.discountMinor ?? 0);
  return {
    agent, price, totalMinor: total, ownPurchase, promoId: promo ? Number(promo.promo.id) : null, promoMaxUses: promo?.promo.max_uses ?? null, discountMinor: promo?.discountMinor ?? 0,
    agentCostMinor: price.costMinor, agentProfitMinor: total - price.costMinor,
    parentAgentId: agent.parent_agent_id, parentCostMinor: price.parentCostMinor,
    parentProfitMinor: parentProfit,
  };
}

// ---------- Profit on delivery / reversal on refund ----------
/** Credits store profit when an order is delivered. Exactly once (unique index); never for test orders when live. */
export async function creditStoreProfit(db: Queryable, order: any) {
  if (!order.via_store || !order.agent_id) return;
  if (paymentsMode() === 'live' && order.is_test) return;
  const rows: [number, string, number][] = [];
  if (Number(order.agent_profit_minor) > 0) rows.push([Number(order.agent_id), 'sale_profit', Number(order.agent_profit_minor)]);
  if (order.parent_agent_id && Number(order.parent_profit_minor) > 0) rows.push([Number(order.parent_agent_id), 'sub_profit', Number(order.parent_profit_minor)]);
  for (const [agentId, type, amount] of rows) {
    await db.query(`INSERT INTO agent_ledger (agent_id, order_id, type, amount_minor, note) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
      [agentId, order.id, type, amount, `${type === 'sale_profit' ? 'Profit' : 'Reseller profit'} on ${order.reference}`]);
  }
}

/** Takes back any profit credited for an order that is later refunded. Exactly once per agent and order. */
export async function reverseStoreProfit(db: Queryable, order: any) {
  if (!order.via_store) return;
  const credited = await q(`SELECT agent_id, sum(amount_minor)::bigint AS amt FROM agent_ledger WHERE order_id = $1 AND type IN ('sale_profit','sub_profit') GROUP BY agent_id`, [order.id], db);
  for (const c of credited) {
    if (Number(c.amt) <= 0) continue;
    await db.query(`INSERT INTO agent_ledger (agent_id, order_id, type, amount_minor, note) VALUES ($1,$2,'profit_reversal',$3,$4) ON CONFLICT DO NOTHING`,
      [c.agent_id, order.id, -Number(c.amt), `Profit reversed: ${order.reference} was refunded`]);
    const bal = await agentBalance(Number(c.agent_id), db);
    if (bal < 0) alertAdmins('Agent balance below zero', `Agent #${c.agent_id} owes ${formatGhs(-bal)} after the refund of ${order.reference}.`);
  }
}

export async function agentBalance(agentId: number, db?: Queryable): Promise<number> {
  const r = await one<{ b: number }>('SELECT COALESCE(sum(amount_minor), 0)::bigint AS b FROM agent_ledger WHERE agent_id = $1', [agentId], db);
  return Number(r?.b ?? 0);
}
async function lockAgent(db: Queryable, agentId: number) {
  // NO KEY UPDATE: serialises money changes for this agent without blocking order inserts that reference it.
  const a = await one<AgentRow>('SELECT * FROM agents WHERE id = $1 FOR NO KEY UPDATE', [agentId], db);
  if (!a) throw notFound('Agent not found');
  return a;
}

// ---------- Becoming an agent ----------
export interface ApplyInput { storeName: string; whatsapp: string; slug: string; parentSlug?: string; payWith?: 'wallet' | 'mobile_money' | 'card'; skipPayment?: boolean }

/** True when this phone number already belongs to an agent or reseller (their login phone or agent phone), other than the given user. */
export async function phoneBelongsToAgent(phone: string, exceptUserId: number | null, db?: any): Promise<boolean> {
  const row = await one(`SELECT 1 FROM agents a LEFT JOIN users u ON u.id = a.user_id
    WHERE a.status <> 'rejected' AND ($2::bigint IS NULL OR a.user_id IS DISTINCT FROM $2) AND (a.phone = $1 OR u.phone = $1) LIMIT 1`, [phone, exceptUserId], db);
  return !!row;
}

export async function applyAgent(ctx: Ctx, input: ApplyInput) {
  const s = await getSetting('agents');
  if (!s?.enabled) throw conflict('The agent programme is not open yet');
  const user = ctx.user!;
  const slug = input.slug.toLowerCase();
  if (!slugOk(slug)) throw new HttpError(400, 'Store link: use 3 to 30 letters, numbers or dashes', 'bad_slug', { slug: 'Use 3 to 30 letters, numbers or dashes' });
  for (const ph of new Set([user.phone, input.whatsapp].filter(Boolean) as string[])) {
    if (await phoneBelongsToAgent(ph, user.id)) throw new HttpError(409, 'This phone number already belongs to an agent or reseller account. Each person can have only one. Please log in to that account.', 'phone_is_agent', { whatsapp: 'Already used by another agent or reseller' });
  }
  const existing = await agentByUser(user.id);
  if (existing && existing.status !== 'pending_payment') throw conflict(existing.status === 'rejected' ? 'Your application was not approved. Please contact support.' : 'You already have an agent account');

  const created = await tx(async (db) => {
    let parent: AgentRow | undefined;
    if (input.parentSlug) {
      parent = await agentBySlug(input.parentSlug, db);
      if (!parent || parent.parent_agent_id || parent.status !== 'active') throw notFound('This recruitment link is not active');
      if (Number(parent.user_id) === user.id) throw conflict('You cannot join your own team');
      await lockAgent(db, parent.id);
      const n = await one<{ n: number }>(`SELECT count(*)::int AS n FROM agents WHERE parent_agent_id = $1 AND status NOT IN ('rejected')`, [parent.id], db);
      if (n!.n >= parent.max_subagents) throw conflict('This team is full right now. Ask the agent to make room.', 'team_full');
    }
    // Resellers pay the fee their agent set, kept inside the range the admin allows.
    let fee = parent ? subFeeFor(parent, s) : s.plan === 'free' ? 0 : s.fee_minor;
    const plan = parent ? 'sub' : s.plan; // resellers always pay once (or join free): no monthly reseller fees
    // Refer & earn reward: enough referral sales opens a store free once (the first fee is waived).
    let freeStore = false;
    if (!parent && fee > 0) {
      const fs = await freeStoreProgress(user.id, db);
      if (fs.eligible && !fs.used) { freeStore = true; fee = 0; await db.query('UPDATE users SET free_store_used_at = now() WHERE id = $1', [user.id]); }
    }
    const status = fee > 0 ? 'pending_payment' : (parent ? parent.auto_approve_subagents : s.auto_approve) ? 'active' : 'pending';
    if (existing) {
      // Started earlier but never paid: refresh the details and try paying again.
      return (await one<AgentRow>(`UPDATE agents SET store_name = $2, slug = $3, whatsapp = $4, parent_agent_id = $5, plan = $6, fee_minor = $7, status = $8, updated_at = now() WHERE id = $1 RETURNING *`,
        [existing.id, input.storeName, slug, input.whatsapp, parent?.id ?? null, plan, fee, status], db))!;
    }
    for (let i = 0; i < 5; i++) {
      try {
        await db.query('SAVEPOINT agent_ins');
        const a = await one<AgentRow>(`INSERT INTO agents (user_id, name, phone, referral_code, store_name, slug, whatsapp, parent_agent_id, plan, fee_minor, status, approved_at, paid_until)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, CASE WHEN $11 = 'active' THEN now() END, CASE WHEN $12 AND $9 = 'monthly' THEN now() + interval '${MONTH_DAYS} days' END) RETURNING *`,
          [user.id, user.full_name, user.phone || input.whatsapp, `AG${humanCode(6)}`, input.storeName, slug, input.whatsapp, parent?.id ?? null, plan, freeStore ? s.fee_minor : fee, status, freeStore], db);
        await db.query('RELEASE SAVEPOINT agent_ins');
        return a!;
      } catch (e) {
        await db.query('ROLLBACK TO SAVEPOINT agent_ins');
        if (isUniqueViolation(e, 'agents_slug_uq')) throw new HttpError(409, 'That store link is taken. Try another.', 'slug_taken', { slug: 'That store link is taken' });
        if (isUniqueViolation(e, 'agents_user_id_key')) throw conflict('You already have an agent account');
        if (!isUniqueViolation(e, 'agents_referral_code_key')) throw e;
      }
    }
    throw new HttpError(500, 'Could not create the agent account, please try again');
  }).catch((e) => {
    if (isUniqueViolation(e, 'agents_slug_uq')) throw new HttpError(409, 'That store link is taken. Try another.', 'slug_taken', { slug: 'That store link is taken' });
    throw e;
  });

  if (created.status === 'active' && !created.parent_agent_id) alertAdmins('New agent', `${created.store_name} (${created.slug}) joined as an agent.`);
  if (created.parent_agent_id) {
    const par = await one<{ user_id: number }>('SELECT user_id FROM agents WHERE id = $1', [created.parent_agent_id]);
    if (par) await notify({ userId: Number(par.user_id), type: 'subagent_applied', title: created.status === 'active' ? 'New reseller joined your team' : 'New reseller waiting for your approval', body: `${created.store_name} (${created.slug}) ${created.status === 'active' ? 'joined' : 'applied to join'} your team.${created.status === 'active' ? '' : ' Open Resellers to approve.'}` }).catch(() => {});
  }
  if (created.status === 'pending' && !created.parent_agent_id) alertAdmins('Agent waiting for approval', `${created.store_name} (${created.slug}) applied${created.parent_agent_id ? ' as a reseller' : ''}.`);
  let payment: { reference: string; authorizationUrl: string | null; paid: boolean } | null = null;
  if (created.status === 'pending_payment' && !input.skipPayment) payment = await payAgentFee(ctx, created, created.parent_agent_id ? 'sub_registration' : 'signup', input.payWith ?? 'mobile_money');
  const fresh = (await one<AgentRow>('SELECT * FROM agents WHERE id = $1', [created.id]))!;
  return { agent: fresh, payment };
}

/** The reseller fee an agent charges, kept inside the admin's range. */
export function subFeeFor(parent: AgentRow, s: any): number {
  const min = Number(s?.sub_fee_min_minor ?? 1000); const max = Number(s?.sub_fee_max_minor ?? 8000);
  return Math.min(max, Math.max(min, Number(parent.recruit_fee_minor)));
}
/** Platform share rounded to the pesewa; the agent gets the rest, so the two always add up to the fee. */
export function splitSubFee(amountMinor: number, platformBps: number) {
  const platformShare = Math.round((amountMinor * platformBps) / 10000);
  return { platformShare, agentShare: amountMinor - platformShare };
}

/** Starts (Paystack) or completes (wallet) a fee payment. Wallet payments debit the wallet in the same transaction. */
export async function payAgentFee(ctx: Ctx, agent: AgentRow, kind: 'signup' | 'renewal' | 'sub_registration' | 'sub_renewal', payWith: 'wallet' | 'mobile_money' | 'card') {
  const amount = Number(agent.fee_minor);
  if (amount <= 0) throw conflict('There is no fee to pay');
  const payee = kind === 'sub_registration' || kind === 'sub_renewal' ? agent.parent_agent_id : null;
  const isTest = paymentsMode() !== 'live';
  if (payWith === 'wallet') {
    const ref = await tx(async (db) => {
      const bal = await lockWallet(db, ctx.user!.id);
      if (bal < amount) throw insufficient(bal, amount);
      const pay = (await insertFeePayment(db, agent, kind, 'wallet', amount, payee, isTest))!;
      await db.query(`UPDATE agent_fee_payments SET status = 'success', paid_at = now(), verified_at = now(), channel = 'wallet' WHERE id = $1`, [pay.id]);
      await db.query(`INSERT INTO wallet_ledger (user_id, type, amount_minor, fee_payment_id, note) VALUES ($1,'agent_fee',$2,$3,$4)`,
        [ctx.user!.id, -amount, pay.id, `${kind === 'renewal' ? 'Store renewal' : kind === 'sub_registration' ? 'Reseller registration fee' : kind === 'sub_renewal' ? 'Reseller monthly fee' : 'Agent sign-up fee'} ${pay.reference}`]);
      await applyFeeEffects(db, { ...pay, status: 'success' });
      return pay.reference as string;
    });
    return { reference: ref, authorizationUrl: null, paid: true };
  }
  const provider = paymentProvider();
  if (!provider) throw new HttpError(503, 'Online payments are not switched on yet. Pay from your wallet instead.', 'payments_unavailable');
  const pay = (await insertFeePayment(undefined, agent, kind, 'paystack', amount, payee, isTest))!;
  try {
    const init = await provider.initialize({
      reference: pay.reference, amountMinor: amount, email: ctx.user!.email, callbackUrl: `${config.publicBaseUrl}/agent?fee=${pay.reference}`,
      channels: [payWith], metadata: { purpose: 'agent_fee', kind, fee_reference: pay.reference, cancel_action: `${config.publicBaseUrl}/agent?fee=${pay.reference}` },
    });
    await q(`UPDATE agent_fee_payments SET authorization_url = $2, updated_at = now() WHERE id = $1`, [pay.id, init.authorizationUrl]);
    return { reference: pay.reference as string, authorizationUrl: init.authorizationUrl, paid: false };
  } catch (e) {
    await q(`UPDATE agent_fee_payments SET status = 'failed', gateway_response = $2, updated_at = now() WHERE id = $1`, [pay.id, e instanceof Error ? e.message.slice(0, 300) : 'init failed']);
    if (e instanceof PaymentUnavailable) throw new HttpError(502, 'We could not reach the payment provider. Please try again in a moment.', 'payment_init_failed');
    throw e;
  }
}

async function insertFeePayment(db: Queryable | undefined, agent: AgentRow, kind: string, method: string, amount: number, payee: number | null, isTest: boolean) {
  for (let i = 0; i < 5; i++) {
    try {
      return await one(`INSERT INTO agent_fee_payments (reference, agent_id, user_id, kind, method, amount_minor, payee_agent_id, is_test) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [`${FEE_PREFIX}${humanCode(10)}`, agent.id, agent.user_id, kind, method, amount, payee, isTest], db);
    } catch (e) { if (!isUniqueViolation(e, 'agent_fee_payments_reference_key')) throw e; }
  }
  throw new HttpError(500, 'Could not start the payment, please try again');
}

/** What a successful fee does: activate (or queue for approval), extend a monthly plan, pay the recruiting agent. Idempotent. */
async function applyFeeEffects(db: Queryable, pay: any) {
  const agent = await lockAgent(db, Number(pay.agent_id));
  const s = await getSetting('agents');
  const sets: string[] = [];
  if (agent.status === 'pending_payment') {
    let next = 'pending';
    if (agent.parent_agent_id) {
      const parent = await one<AgentRow>('SELECT * FROM agents WHERE id = $1', [agent.parent_agent_id], db);
      if (parent?.auto_approve_subagents) next = 'active';
    } else if (s?.auto_approve) next = 'active';
    sets.push(`status = '${next}'`);
    if (next === 'active') sets.push('approved_at = now()');
  }
  if ((agent.plan === 'monthly' && (pay.kind === 'signup' || pay.kind === 'renewal')) || (agent.plan === 'sub_monthly' && (pay.kind === 'sub_registration' || pay.kind === 'sub_renewal'))) {
    sets.push(`paid_until = GREATEST(COALESCE(paid_until, now()), now()) + interval '${MONTH_DAYS} days'`);
  }
  if (sets.length) await db.query(`UPDATE agents SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, [agent.id]);
  if ((pay.kind === 'sub_registration' || pay.kind === 'sub_renewal') && pay.payee_agent_id) {
    // Split every reseller fee: the platform's share (default 30%) and the agent's share (default 70%), exactly once.
    const { agentShare, platformShare } = splitSubFee(Number(pay.amount_minor), s?.sub_fee_platform_bps ?? 3000);
    const label = `${pay.kind === 'sub_renewal' ? 'Monthly fee' : 'Registration fee'} from ${agent.store_name || agent.name}`;
    const ins = await db.query(`INSERT INTO platform_ledger (type, amount_minor, fee_payment_id, agent_id, note) VALUES ('sub_fee_share',$1,$2,$3,$4) ON CONFLICT DO NOTHING`,
      [platformShare, pay.id, pay.payee_agent_id, `Platform share of ${label}`]);
    if (agentShare > 0) await db.query(`INSERT INTO agent_ledger (agent_id, type, amount_minor, fee_payment_id, note) VALUES ($1,'sub_fee',$2,$3,$4) ON CONFLICT DO NOTHING`,
      [pay.payee_agent_id, agentShare, pay.id, `${label} (your ${100 - (s?.sub_fee_platform_bps ?? 3000) / 100}%)`]);
    if (ins.rowCount) await db.query('UPDATE agent_fee_payments SET agent_share_minor = $2, platform_share_minor = $3 WHERE id = $1', [pay.id, agentShare, platformShare]);
  }
  await notify({ userId: Number(agent.user_id), type: 'agent_fee', title: `Payment received: ${formatGhs(Number(pay.amount_minor))}`, body: pay.kind === 'renewal' ? 'Your store has been renewed for another month.' : 'Thank you. Your agent account is being set up.' }, db);
}


// ---------- Month vouchers (made by the admin, free of charge) ----------
export async function createAgentVouchers(ctx: Ctx, count: number, note: string | null) {
  const codes: string[] = [];
  await tx(async (db) => {
    while (codes.length < count) {
      const code = `AGM-${humanCode(4)}-${humanCode(4)}`;
      const r = await db.query('INSERT INTO agent_vouchers (code, note, created_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [code, note, ctx.user?.id ?? null]);
      if (r.rowCount) codes.push(code);
    }
    await audit(ctx, 'agent_voucher.create', 'agent_voucher', 0, null, { count, note }, db);
  });
  return codes;
}

/** Uses a voucher: opens a store that is waiting for payment, or adds one month to a monthly plan. One use only. */
export async function redeemAgentVoucher(ctx: Ctx, agentId: number, rawCode: string) {
  const code = rawCode.trim().toUpperCase().replace(/\s+/g, '');
  return tx(async (db) => {
    const v = await one<any>('SELECT * FROM agent_vouchers WHERE code = $1 FOR UPDATE', [code], db);
    if (!v || v.void_at) throw conflict('That code is not valid. Check it and try again.');
    if (v.redeemed_at) throw conflict('That code has already been used.');
    const a = await lockAgent(db, agentId);
    if (a.parent_agent_id) throw conflict('Reseller fees are paid to your agent. This code is for agents.');
    const sets: string[] = [];
    if (a.status === 'pending_payment') sets.push(`status = 'active'`, 'approved_at = now()');
    else if (a.plan !== 'monthly') throw conflict('Your plan does not need renewing.');
    else if (a.status !== 'active') throw conflict('Your store is not active, so this code cannot be used now.');
    if (a.plan === 'monthly') sets.push(`paid_until = GREATEST(COALESCE(paid_until, now()), now()) + interval '${MONTH_DAYS * Number(v.months)} days'`);
    if (!sets.length) throw conflict('Your plan does not need renewing.');
    await db.query(`UPDATE agents SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, [a.id]);
    await db.query('UPDATE agent_vouchers SET redeemed_agent_id = $2, redeemed_at = now() WHERE id = $1', [v.id, a.id]);
    await notify({ userId: Number(a.user_id), type: 'agent_fee', title: 'Code accepted', body: a.status === 'pending_payment' ? 'Your store is open. Welcome!' : 'Your store has been renewed for another month.' }, db);
    return { opened: a.status === 'pending_payment' };
  });
}

/** Confirms a Paystack fee payment with Paystack's API and applies it exactly once. */
export async function confirmFeePayment(reference: string, source: string): Promise<string> {
  const provider = paymentProvider();
  if (!provider) return 'payments_not_configured';
  const pay = await one('SELECT * FROM agent_fee_payments WHERE reference = $1', [reference]);
  if (!pay) return 'unknown_reference';
  if (pay.status === 'success') return 'already_applied';
  if (pay.status === 'needs_review' || pay.method !== 'paystack') return pay.status;
  const v = await provider.verify(reference);
  const outcome = await tx(async (db) => {
    const p = (await one('SELECT * FROM agent_fee_payments WHERE id = $1 FOR UPDATE', [pay.id], db))!;
    if (p.status === 'success') return 'already_applied';
    if (v.found && v.status === 'success') {
      if (v.amountMinor !== Number(p.amount_minor) || (v.currency || '').toUpperCase() !== p.currency) {
        await db.query(`UPDATE agent_fee_payments SET status = 'needs_review', gateway_response = $2, verified_at = now(), updated_at = now() WHERE id = $1`, [p.id, `Paid ${v.currency} ${v.amountMinor}, expected ${p.amount_minor}`]);
        return 'amount_mismatch';
      }
      await db.query(`UPDATE agent_fee_payments SET status = 'success', channel = $2, gateway_response = $3, paid_at = COALESCE($4::timestamptz, now()), verified_at = now(), updated_at = now() WHERE id = $1`, [p.id, v.channel, v.gatewayResponse, v.paidAt]);
      await applyFeeEffects(db, { ...p, status: 'success' });
      log.info('agent fee applied', { reference, source });
      return 'applied';
    }
    const ageMin = (Date.now() - new Date(p.created_at).getTime()) / 60000;
    if (v.found && (v.status === 'failed' || v.status === 'reversed' || (v.status === 'abandoned' && ageMin > 120))) {
      await db.query(`UPDATE agent_fee_payments SET status = $2, verified_at = now(), updated_at = now() WHERE id = $1 AND status = 'initialized'`, [p.id, v.status === 'abandoned' ? 'abandoned' : 'failed']);
      return 'payment_failed';
    }
    if (!v.found && ageMin > 180) { await db.query(`UPDATE agent_fee_payments SET status = 'abandoned', updated_at = now() WHERE id = $1 AND status = 'initialized'`, [p.id]); return 'abandoned'; }
    await db.query('UPDATE agent_fee_payments SET verified_at = now() WHERE id = $1', [p.id]);
    return 'still_pending';
  });
  if (outcome === 'amount_mismatch') alertAdmins('Agent fee amount mismatch', `Fee payment ${reference}: Paystack amount differs. It was NOT applied.`);
  return outcome;
}

export async function reconcileFeePayments() {
  const stale = await q(`SELECT reference FROM agent_fee_payments WHERE status = 'initialized' AND method = 'paystack' AND created_at < now() - interval '5 minutes' AND created_at > now() - interval '3 days'
      AND (verified_at IS NULL OR verified_at < now() - interval '4 minutes') LIMIT 50`);
  for (const p of stale) { try { await confirmFeePayment(p.reference, 'reconcile'); } catch (e) { log.warn('fee reconcile failed', { err: e }); } }
}

// ---------- Withdrawals ----------
/** Withdrawal limits for an agent or a reseller (resellers use their own limits when the admin set them). */
export function withdrawLimits(s: any, isSub: boolean) {
  const min = isSub && Number(s?.sub_min_withdrawal_minor) > 0 ? Number(s.sub_min_withdrawal_minor) : Number(s?.min_withdrawal_minor ?? 0);
  const max = isSub && Number(s?.sub_max_withdrawal_minor) > 0 ? Number(s.sub_max_withdrawal_minor) : Number(s?.max_withdrawal_minor ?? 0);
  return { min, max };
}

/** Service charge on a withdrawal, in basis points. 3% unless the owner changes it in Settings. */
export function withdrawFeeBps(s: any): number { const v = s?.withdraw_fee_bps; return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 300; }
export const withdrawFee = (amountMinor: number, bps: number) => Math.round((amountMinor * bps) / 10000);

export async function requestWithdrawal(agentId: number, input: { amountMinor: number; network: string; number: string; name: string }) {
  const s = await getSetting('agents');
  const who = await one<any>('SELECT parent_agent_id FROM agents WHERE id = $1', [agentId]);
  const lim = withdrawLimits(s, !!who?.parent_agent_id);
  if (input.amountMinor < lim.min) throw new HttpError(400, `The smallest withdrawal is ${formatGhs(lim.min)}`, 'below_minimum');
  if (lim.max > 0 && input.amountMinor > lim.max) throw new HttpError(400, `The most you can withdraw at once is ${formatGhs(lim.max)}`, 'above_maximum');
  return tx(async (db) => {
    const a = await lockAgent(db, agentId);
    if ((a as any).withdrawals_blocked) throw new HttpError(403, 'Withdrawals are on hold for this account. Please talk to your agent or AIG Data support.', 'withdrawals_blocked');
    // Removed resellers can still take out what they earned.
    if (a.status !== 'active' && !(a as any).removed_at) throw conflict('Withdrawals are available once your agent account is active');
    const bal = await agentBalance(agentId, db);
    if (bal < input.amountMinor) throw new HttpError(409, `You can withdraw up to ${formatGhs(Math.max(0, bal))}`, 'insufficient_balance');
    const fee = withdrawFee(input.amountMinor, withdrawFeeBps(s));
    const w = await one(`INSERT INTO agent_withdrawals (agent_id, amount_minor, fee_minor, momo_number, momo_network, momo_name) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [agentId, input.amountMinor, fee, input.number, input.network, input.name], db);
    await db.query(`INSERT INTO agent_ledger (agent_id, withdrawal_id, type, amount_minor, note) VALUES ($1,$2,'withdrawal',$3,'Withdrawal request')`, [agentId, w.id, -input.amountMinor]);
    // The number makes every request its own alert: alerts with the same title are sent once an hour, and money must never wait for that.
    alertAdmins(`Withdrawal request ${w.id}: ${a.store_name || a.name}, ${formatGhs(input.amountMinor)}`, `${a.store_name || a.name} asked to withdraw ${formatGhs(input.amountMinor)}. Send ${formatGhs(input.amountMinor - fee)} (after the ${formatGhs(fee)} service charge) to ${input.network} ${input.number}.`);
    return { id: Number(w.id), balanceMinor: bal - input.amountMinor, feeMinor: fee, netMinor: input.amountMinor - fee };
  });
}

// Move profit into the agent's own wallet, so it can be spent on data. Both sides in one transaction.
export async function transferProfitToWallet(ctx: Ctx, agentId: number, amountMinor: number) {
  if (!Number.isInteger(amountMinor) || amountMinor < 100) throw new HttpError(400, `The smallest transfer is ${formatGhs(100)}`, 'below_minimum');
  return tx(async (db) => {
    const a = await lockAgent(db, agentId);
    if ((a as any).withdrawals_blocked) throw new HttpError(403, 'Transfers are on hold for this account. Please talk to your agent or AIG Data support.', 'withdrawals_blocked');
    if (a.status !== 'active') throw conflict('Transfers are available once your agent account is active');
    const userId = Number((a as any).user_id);
    const profit = await agentBalance(agentId, db);
    if (profit < amountMinor) throw new HttpError(409, `You can move up to ${formatGhs(Math.max(0, profit))}`, 'insufficient_balance');
    const wallet = await lockWallet(db, userId);
    await db.query(`INSERT INTO agent_ledger (agent_id, type, amount_minor, note) VALUES ($1,'adjustment',$2,'Moved to my wallet')`, [agentId, -amountMinor]);
    await db.query(`INSERT INTO wallet_ledger (user_id, type, amount_minor, note, created_by) VALUES ($1,'adjustment',$2,'Moved from my sales profit',$1)`, [userId, amountMinor]);
    await audit(ctx, 'agent.profit_to_wallet', 'agent', agentId, { profit, wallet }, { profit: profit - amountMinor, wallet: wallet + amountMinor, amountMinor }, db);
    return { profitMinor: profit - amountMinor, walletMinor: wallet + amountMinor };
  });
}

// ---------- Admin: approve / reject / pause / restore / plan ----------
export async function adminAgentStatus(ctx: Ctx, agentId: number, action: 'approve' | 'reject' | 'pause' | 'restore', note: string) {
  return tx(async (db) => {
    const a = await lockAgent(db, agentId);
    if (action === 'approve' && a.status === 'pending_payment' && a.parent_agent_id) throw conflict('Resellers pay their own agent, so only that agent can open this store.');
    const allowed: Record<string, string[]> = { approve: ['pending', 'pending_payment'], reject: ['pending', 'pending_payment'], pause: ['active'], restore: ['paused', 'suspended'] };
    if (!allowed[action].includes(a.status)) throw conflict(`This agent is "${a.status.replace('_', ' ')}", so it cannot be ${action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : action === 'pause' ? 'paused' : 'restored'}`);
    const to = action === 'approve' || action === 'restore' ? 'active' : action === 'reject' ? 'rejected' : 'paused';
    await db.query(`UPDATE agents SET status = $2, status_note = $3, approved_at = CASE WHEN $2 = 'active' AND approved_at IS NULL THEN now() ELSE approved_at END,
        approved_by = CASE WHEN $4 = 'approve' THEN $5 ELSE approved_by END, updated_at = now(),
        paid_until = CASE WHEN $6 AND plan = 'monthly' THEN GREATEST(COALESCE(paid_until, now()), now() + interval '${MONTH_DAYS} days') ELSE paid_until END WHERE id = $1`, [a.id, to, note, action, ctx.user!.id, action === 'approve' && a.status === 'pending_payment']);
    await audit(ctx, `agent.${action}`, 'agent', a.id, { status: a.status }, { status: to, note }, db);
    await notify({ userId: Number(a.user_id), type: 'agent_status', title: action === 'approve' ? 'Your store is approved' : action === 'restore' ? 'Your store is open again' : action === 'pause' ? 'Your store is paused' : 'Agent application not approved',
      body: action === 'approve' || action === 'restore' ? `Your store link is ready: ${config.publicBaseUrl}/store/${a.slug}` : note }, db);
    return { status: to };
  });
}

export async function adminAgentPlan(ctx: Ctx, agentId: number, input: { plan: 'free' | 'one_time' | 'monthly'; feeMinor: number; paidUntil?: string | null }) {
  return tx(async (db) => {
    const a = await lockAgent(db, agentId);
    if (a.parent_agent_id) throw conflict('Resellers are on their agent\'s plan');
    await db.query(`UPDATE agents SET plan = $2, fee_minor = $3, paid_until = CASE WHEN $4::boolean THEN $5::timestamptz ELSE paid_until END, updated_at = now() WHERE id = $1`,
      [a.id, input.plan, input.feeMinor, input.paidUntil !== undefined, input.paidUntil ?? null]);
    // Waiting only for the fee, and the owner has just taken the fee away: nothing is left to pay, so the store opens.
    const opened = a.status === 'pending_payment' && (input.plan === 'free' || input.feeMinor === 0);
    if (opened) await db.query(`UPDATE agents SET status = 'active', approved_at = COALESCE(approved_at, now()), approved_by = $2, updated_at = now(),
        paid_until = CASE WHEN plan = 'monthly' THEN GREATEST(COALESCE(paid_until, now()), now() + interval '${MONTH_DAYS} days') ELSE paid_until END WHERE id = $1`, [a.id, ctx.user!.id]);
    await audit(ctx, 'agent.plan', 'agent', a.id, { plan: a.plan, fee_minor: a.fee_minor, paid_until: a.paid_until, status: a.status }, { ...input, ...(opened ? { status: 'active' } : {}) }, db);
    if (opened) await notify({ userId: Number(a.user_id), type: 'agent_status', title: 'Your store is open', body: `You do not need to pay. Your store link is ready: ${config.publicBaseUrl}/store/${a.slug}` }, db);
    return { opened };
  });
}

/**
 * The owner lifts a reseller out of an agent's team: from now on he is an agent of his own, buying at the agent price. Login, store link,
 * prices, customers and earnings stay. Sales already made keep the agent they were made under, so nobody loses profit already earned.
 */
export async function adminMakeFullAgent(ctx: Ctx, agentId: number) {
  return tx(async (db) => {
    const a = await lockAgent(db, agentId);
    if (!a.parent_agent_id) throw conflict(`${a.store_name || a.name} is already an agent`);
    if (a.removed_at) throw conflict('This person was removed from the team. Tap Bring back first.');
    if (a.status === 'rejected') throw conflict('This application was rejected');
    const parent = await one<any>('SELECT id, user_id, store_name FROM agents WHERE id = $1', [a.parent_agent_id], db); const waiting = ['pending', 'pending_payment'].includes(a.status);
    await db.query(`UPDATE agents SET parent_agent_id = NULL, plan = 'free', fee_minor = 0, paid_until = NULL, status = CASE WHEN $2 THEN 'active' ELSE status END, approved_at = CASE WHEN $2 THEN COALESCE(approved_at, now()) ELSE approved_at END,
        approved_by = CASE WHEN $2 THEN $3 ELSE approved_by END, updated_at = now() WHERE id = $1`, [a.id, waiting, ctx.user!.id]);
    await audit(ctx, 'agent.made_full_agent', 'agent', a.id, { parent_agent_id: Number(a.parent_agent_id), plan: a.plan, status: a.status }, { parent_agent_id: null, plan: 'free', status: waiting ? 'active' : a.status }, db);
    if (a.user_id) await notify({ userId: Number(a.user_id), type: 'agent_status', title: 'You are now an agent', body: `You no longer sell under ${parent?.store_name || 'another agent'}. You buy at the agent price, and you can invite your own resellers. Your login, store link, customers and profit stay the same. Please check your prices.` }, db);
    if (parent?.user_id) await notify({ userId: Number(parent.user_id), type: 'agent_status', title: `${a.store_name} left your team`, body: `${a.store_name} is now an agent on their own. The profit you already earned from their sales stays yours. New sales will not add to your profit.` }, db);
    return { storeName: (a.store_name || a.name) as string };
  });
}

/** The owner turns a customer account into an agent. Same login, orders and wallet; the store opens at once and nothing is charged. */
export async function adminMakeAgent(ctx: Ctx, userId: number, input: { storeName: string; slug: string; whatsapp: string }) {
  const slug = input.slug.toLowerCase();
  if (!slugOk(slug)) throw new HttpError(400, 'Store link: use 3 to 30 letters, numbers or dashes', 'bad_slug', { slug: 'Use 3 to 30 letters, numbers or dashes' });
  return tx(async (db) => {
    const u = await one<any>('SELECT id, full_name, phone, role, status FROM users WHERE id = $1 FOR UPDATE', [userId], db);
    if (!u) throw notFound('Account not found');
    if (u.status !== 'active') throw conflict('This account is suspended. Reactivate it first.');
    const had = await one<any>('SELECT id, store_name, status FROM agents WHERE user_id = $1', [userId], db);
    if (had) throw conflict(had.status === 'pending_payment' || had.status === 'pending' ? `This person already applied as "${had.store_name}". Open that store under Agents and tap Open store now.` : `This person already has the store "${had.store_name}".`);
    for (const ph of new Set([u.phone, input.whatsapp].filter(Boolean) as string[])) {
      if (await phoneBelongsToAgent(ph, userId)) throw new HttpError(409, 'That phone number already belongs to another agent or reseller', 'phone_is_agent', { whatsapp: 'Already used by another agent or reseller' });
    }
    for (let i = 0; i < 5; i++) {
      try {
        await db.query('SAVEPOINT agent_ins');
        const a = (await one<AgentRow>(`INSERT INTO agents (user_id, name, phone, referral_code, store_name, slug, whatsapp, plan, fee_minor, status, approved_at, approved_by)
            VALUES ($1,$2,$3,$4,$5,$6,$7,'free',0,'active',now(),$8) RETURNING *`, [userId, u.full_name, u.phone || input.whatsapp, `AG${humanCode(6)}`, input.storeName, slug, input.whatsapp, ctx.user!.id], db))!;
        await db.query('RELEASE SAVEPOINT agent_ins');
        await audit(ctx, 'agent.made_by_admin', 'agent', a.id, null, { user_id: userId, store_name: input.storeName, slug }, db);
        await notify({ userId, type: 'agent_status', title: 'You are now an agent', body: `Your store ${input.storeName} is open. Log in the same way as before. Your store link: ${config.publicBaseUrl}/store/${slug}` }, db);
        return { agentId: Number(a.id), slug };
      } catch (e) {
        await db.query('ROLLBACK TO SAVEPOINT agent_ins');
        if (isUniqueViolation(e, 'agents_slug_uq')) throw new HttpError(409, 'That store link is taken. Try another.', 'slug_taken', { slug: 'That store link is taken' });
        if (!isUniqueViolation(e, 'agents_referral_code_key')) throw e;
      }
    }
    throw new HttpError(500, 'Could not open the store, please try again');
  });
}

// ---------- Leaderboard (Sunday to Saturday, Ghana time) ----------
/** Agents and resellers are ranked apart, so a reseller competes only with other resellers. */
export type BoardKind = 'agent' | 'sub';
export async function leaderboard(viewerAgentId: number | null, limit = 20, kind: BoardKind = 'agent', period: 'week' | 'last' = 'week', forOwner = false) {
  const includeTest = paymentsMode() !== 'live';
  const thisWeek = `(date_trunc('week', (now() AT TIME ZONE 'Africa/Accra') + interval '1 day') - interval '1 day') AT TIME ZONE 'Africa/Accra'`;
  const start = period === 'last' ? `(${thisWeek}) - interval '7 days'` : thisWeek;
  const until = period === 'last' ? `AND o.delivered_at < ${thisWeek}` : '';
  const rows = await q(`WITH s AS (
      SELECT a.id, (SELECT COALESCE(p.store_name, p.name) FROM agents p WHERE p.id = a.parent_agent_id) AS under, COALESCE(a.store_name, a.name) AS store_name, a.slug, COALESCE(sum(o.total_minor), 0)::bigint AS sales, count(o.id)::int AS orders
      FROM agents a JOIN orders o ON o.agent_id = a.id AND o.via_store AND o.status = 'successful' AND o.delivered_at >= ${start} ${until} AND ($1 OR NOT o.is_test)
      WHERE a.status = 'active' AND (a.parent_agent_id IS NOT NULL) = $2 GROUP BY a.id)
    SELECT *, rank() OVER (ORDER BY sales DESC, orders DESC)::int AS rank FROM s ORDER BY rank, id`, [includeTest, kind === 'sub']);
  const weekStart = await one<{ d: Date }>(`SELECT ${start} AS d`);
  const me = viewerAgentId ? rows.find((r) => Number(r.id) === viewerAgentId) : null;
  return {
    weekStart: weekStart!.d, kind, period,
    top: rows.slice(0, limit).map((r) => ({ rank: r.rank, storeName: r.store_name, salesMinor: Number(r.sales), orders: r.orders, isYou: Number(r.id) === viewerAgentId, ...(forOwner ? { id: Number(r.id), under: r.under ?? null } : {}) })),
    you: me ? { rank: me.rank, salesMinor: Number(me.sales), orders: me.orders } : viewerAgentId ? { rank: null, salesMinor: 0, orders: 0 } : null,
    total: rows.length,
  };
}

/**
 * An agent asks for a reseller's password to be reset. The link goes straight to the reseller (email, or SMS when
 * connected). The agent never sees the link, a code or a password.
 */
export async function sendSubagentReset(_ctx: Ctx, s: { user_id: number; email: string; full_name: string; phone: string; whatsapp: string | null }): Promise<'email' | 'sms' | 'not_sent'> {
  const sms = await smsStatus().catch(() => null);
  const canEmail = emailConfigured() && !config.isTest;
  if (!canEmail && !sms?.connected) return 'not_sent';
  const token = randomToken(32);
  await q(`INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES ($1,$2, now() + interval '1 hour')`, [s.user_id, sha256(token)]);
  const link = `${config.publicBaseUrl}/reset-password?token=${token}`;
  if (canEmail && (await sendEmail(s.email, 'Reset your AIG Data Solution password', `Hello ${s.full_name.split(' ')[0]},\n\nYour agent asked us to help you set a new password. Use this link within 1 hour:\n\n${link}\n\nIf you did not expect this, you can ignore it.`))) return 'email';
  if (sms?.connected) {
    const r = await smsProvider(sms.provider).send([s.phone || s.whatsapp || ''], `AIG Data: set a new password within 1 hour: ${link}`, sms.senderId);
    if (r.ok) return 'sms';
  }
  return 'not_sent';
}

/**
 * Renewal warnings for monthly agents and resellers: one a week before the month ends, one when it has ended.
 * Each is sent once per month-end (remembered in renew_reminded_for / renew_ended_for).
 */
export async function agentRenewalReminders() {
  const soon = await q<any>(`UPDATE agents a SET renew_reminded_for = a.paid_until FROM users u
    WHERE u.id = a.user_id AND a.status = 'active' AND a.removed_at IS NULL AND a.plan IN ('monthly','sub_monthly') AND a.paid_until IS NOT NULL
      AND a.paid_until > now() AND a.paid_until <= now() + interval '7 days' AND a.renew_reminded_for IS DISTINCT FROM a.paid_until
    RETURNING a.id, a.user_id, a.store_name, a.paid_until, u.email`);
  for (const r of soon) {
    const days = Math.max(1, Math.ceil((new Date(r.paid_until).getTime() - Date.now()) / 86_400_000));
    const title = `Your monthly plan ends in ${days} day${days === 1 ? '' : 's'}`;
    const body = `Please renew ${r.store_name || 'your store'} before it ends. If it ends, your store link keeps working for customers, but you cannot open your dashboard until you renew. Open Agent, then tap Renew.`;
    await notify({ userId: Number(r.user_id), email: r.email, type: 'agent_renewal', title, body }).catch(() => {});
    await queueUserPush([Number(r.user_id)], { title: `⏰ ${title}`, body, tag: 'agent_renewal', url: '/agent' }, `renew-soon-${r.id}-${new Date(r.paid_until).getTime()}`).catch(() => {});
  }
  const ended = await q<any>(`UPDATE agents a SET renew_ended_for = a.paid_until FROM users u
    WHERE u.id = a.user_id AND a.status = 'active' AND a.removed_at IS NULL AND a.plan IN ('monthly','sub_monthly') AND a.paid_until IS NOT NULL
      AND a.paid_until <= now() AND a.renew_ended_for IS DISTINCT FROM a.paid_until
    RETURNING a.id, a.user_id, a.store_name, a.paid_until, u.email`);
  for (const r of ended) {
    const title = 'Your monthly plan has ended';
    const body = `Your store link still works and customers can still buy. Your dashboard is locked until you renew. Open Agent and tap Renew.`;
    await notify({ userId: Number(r.user_id), email: r.email, type: 'agent_renewal', title, body }).catch(() => {});
    await queueUserPush([Number(r.user_id)], { title: `🔒 ${title}`, body, tag: 'agent_renewal', url: '/agent' }, `renew-ended-${r.id}-${new Date(r.paid_until).getTime()}`).catch(() => {});
  }
  return { soon: soon.length, ended: ended.length };
}
