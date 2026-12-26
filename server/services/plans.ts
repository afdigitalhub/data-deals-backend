// Price lock: a customer pays once and buys chosen bundles at fixed prices for some days, up to a number of orders that is shown before paying.
// If the supplier's price rises so much that a locked price would break the owner's minimum profit, that bundle is paused, the owner is told, and nobody is charged more by surprise.
import { one, q, tx, type Queryable } from '../db/pool.js';
import { clearMemo } from '../lib/memo.js';
import { config } from '../config.js';
import { formatGhs } from '../lib/util.js';
import { HttpError, conflict, notFound, type Ctx } from '../http/core.js';
import { agentByUser } from './agents.js';
import { audit } from './audit.js';
import { enqueue, registerJob } from './jobs.js';
import { feeOn, marginRows, wanted, type MarginRule } from './margin.js';
import { alertAdmins, notify } from './notify.js';
import { queueUserPush } from './push.js';
import { getSetting } from './settings.js';
import { insufficient, lockWallet, startDeposit } from './wallet.js';

const DAY = 86_400_000; const date = (d: Date | string) => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const COUNTS = `status NOT IN ('expired','payment_failed','refunded','refund_pending')`;
/** Would this price keep the owner's minimum profit today? Bundles without a known supplier price pass: there is nothing to compare with. */
async function priceSafety(prices: Record<string, number>) {
  const r = (await getSetting('margin')) as MarginRule; const rows = await marginRows(); const bad: Record<string, { cost: number; profit: number; name: string }> = {};
  if (r?.enabled) for (const [id, p] of Object.entries(prices)) { const m = rows.find((x) => x.id === Number(id)); if (!m || m.costMinor === null) continue; const profit = p - m.costMinor - feeOn(p, r.fee_bps); if (profit < wanted(p, r, m.ownMinMinor)) bad[id] = { cost: m.costMinor, profit, name: `${m.network} ${m.name}` }; }
  return bad;
}
const activeSub = (userId: number, db?: Queryable, lock = false) => one<any>(`SELECT * FROM price_subs WHERE user_id = $1 AND status = 'active' AND starts_at <= now() AND ends_at > now() ORDER BY id LIMIT 1${lock ? ' FOR UPDATE' : ''}`, [userId], db);
const usedOf = async (id: number, db?: Queryable) => (await one<{ n: number }>(`SELECT count(*)::int AS n FROM orders WHERE price_sub_id = $1 AND ${COUNTS}`, [id], db))!.n;
const told = new Map<string, number>();

export interface Locks { subId: number; left: number; prices: Record<string, number> }
/** The locked prices this customer can use now. Paused bundles are left out. */
export async function locksFor(userId: number | null | undefined, db?: Queryable, lock = false): Promise<Locks | null> {
  if (!userId) return null; const s = await activeSub(userId, db, lock); if (!s) return null;
  const left = Number(s.max_orders) - await usedOf(Number(s.id), db); if (left <= 0) return null;
  const prices = { ...s.prices } as Record<string, number>; const bad = await priceSafety(prices);
  for (const [id, b] of Object.entries(bad)) {
    delete prices[id]; const k = `${id}:${b.cost}`;
    if (Date.now() - (told.get(k) ?? 0) > DAY) { told.set(k, Date.now()); alertAdmins('Price lock: a bundle was paused', `${b.name} now costs you ${formatGhs(b.cost)}. The locked price ${formatGhs(Number(s.prices[id]))} would leave ${formatGhs(b.profit)}, below your minimum profit. Customers with a price lock pay the normal price for it until your cost goes down. In Price lock you can return the unused days to a customer.`).catch(() => {}); }
  }
  return { subId: Number(s.id), left, prices };
}

// ---------- Plans (owner) ----------
export interface PlanInput { name: string; days: number; feeMinor: number; maxOrders: number; prices: Record<string, number>; isActive: boolean }
export async function savePlan(ctx: Ctx, id: number | null, b: PlanInput) {
  const ids = Object.keys(b.prices).map(Number); const ps = await q<any>(`SELECT id, name, network_code, (price_minor + fee_minor)::bigint AS retail FROM products WHERE id = ANY($1::bigint[]) AND kind = 'data'`, [ids]);
  if (ps.length !== ids.length) throw new HttpError(400, 'One of the bundles is not on your list any more', 'bad_bundle');
  if (b.isActive) for (const p of ps) if (b.prices[String(p.id)]! > Number(p.retail)) throw new HttpError(400, `${p.network_code} ${p.name}: the locked price is higher than today's price (${formatGhs(Number(p.retail))}). Nobody gains from that.`, 'too_high');
  const bad = b.isActive ? Object.values(await priceSafety(b.prices)) : []; if (bad.length) throw new HttpError(409, `${bad.map((x) => `${x.name} would leave ${formatGhs(x.profit)}`).join(', ')}. That is below your minimum profit. Raise the locked price or leave it out.`, 'below_minimum');
  const vals = [b.name, b.days, b.feeMinor, b.maxOrders, JSON.stringify(b.prices), b.isActive]; const before = id ? await one<any>('SELECT * FROM price_plans WHERE id = $1', [id]) : null; if (id && !before) throw notFound('Plan not found');
  const r = id ? await one<any>('UPDATE price_plans SET name = $1, days = $2, fee_minor = $3, max_orders = $4, prices = $5, is_active = $6, updated_at = now() WHERE id = $7 RETURNING *', [...vals, id]) : await one<any>('INSERT INTO price_plans (name, days, fee_minor, max_orders, prices, is_active, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *', [...vals, ctx.user!.id]);
  await audit(ctx, id ? 'price_plan.change' : 'price_plan.create', 'price_plan', r.id, before, r); clearMemo('config'); return Number(r.id);
}
const withBundles = async (rows: any[]) => { const ids = [...new Set(rows.flatMap((r) => Object.keys(r.prices)))]; const ps = await q<any>(`SELECT id, name, network_code, data_mb, status, sold_out, (price_minor + fee_minor)::bigint AS retail FROM products WHERE id = ANY($1::bigint[]) ORDER BY network_code, data_mb`, [ids]);
  return (prices: Record<string, number>) => ps.filter((p) => prices[String(p.id)] !== undefined).map((p) => ({ productId: Number(p.id), network: p.network_code, name: p.name, dataMb: p.data_mb, priceMinor: Number(prices[String(p.id)]), normalMinor: Number(p.retail), onSale: p.status === 'live' && !p.sold_out })); };
export async function publicPlans() {
  const rows = await q<any>('SELECT * FROM price_plans WHERE is_active ORDER BY days, fee_minor'); const f = await withBundles(rows);
  return rows.map((r) => ({ id: Number(r.id), name: r.name, days: r.days, feeMinor: Number(r.fee_minor), maxOrders: r.max_orders, bundles: f(r.prices) }));
}
export async function adminPlans() {
  const plans = await q<any>(`SELECT p.*, (SELECT count(*) FROM price_subs s WHERE s.plan_id = p.id AND s.status = 'active' AND s.ends_at > now())::int AS subs FROM price_plans p ORDER BY p.id DESC`); const f = await withBundles(plans);
  const subs = await q<any>(`SELECT s.*, u.full_name, u.phone, (SELECT count(*) FROM orders o WHERE o.price_sub_id = s.id AND o.${COUNTS})::int AS used, (SELECT COALESCE(sum(price_lock_minor), 0) FROM orders o WHERE o.price_sub_id = s.id AND o.status = 'successful')::bigint AS saved FROM price_subs s JOIN users u ON u.id = s.user_id ORDER BY (s.status = 'active' AND s.ends_at > now()) DESC, s.id DESC LIMIT 200`);
  const all: Record<string, number> = {}; for (const s of subs) if (s.status === 'active' && new Date(s.ends_at) > new Date()) for (const [k, v] of Object.entries(s.prices)) all[k] = Math.min(all[k] ?? Infinity, Number(v));
  return { plans: plans.map((r) => ({ id: Number(r.id), name: r.name, days: r.days, feeMinor: Number(r.fee_minor), maxOrders: r.max_orders, isActive: r.is_active, subs: r.subs, bundles: f(r.prices) })), paused: Object.values(await priceSafety(all)),
    subs: subs.map((s) => ({ id: Number(s.id), customer: s.full_name, phone: s.phone, name: s.name, feeMinor: Number(s.fee_minor), startsAt: s.starts_at, endsAt: s.ends_at, maxOrders: s.max_orders, used: s.used, savedMinor: Number(s.saved), state: s.status === 'cancelled' ? 'cancelled' : new Date(s.ends_at) <= new Date() ? 'ended' : new Date(s.starts_at) > new Date() ? 'next' : 'active', refundMinor: s.refund_minor === null ? null : Number(s.refund_minor) })),
    margin: (await marginRows()).map((m) => ({ id: m.id, network: m.network, name: m.name, dataMb: m.dataMb, priceMinor: m.priceMinor, needMinor: m.needMinor, costMinor: m.costMinor })) };
}

// ---------- Customer ----------
export async function mySubs(userId: number) {
  const rows = await q<any>(`SELECT * FROM price_subs WHERE user_id = $1 AND status = 'active' AND ends_at > now() - interval '30 days' ORDER BY ends_at DESC LIMIT 5`, [userId]); const f = await withBundles(rows); const out = [];
  for (const s of rows) { const now = Date.now(); const on = new Date(s.starts_at).getTime() <= now && new Date(s.ends_at).getTime() > now; const live = on ? await locksFor(userId) : null;
    out.push({ id: Number(s.id), planId: Number(s.plan_id), name: s.name, startsAt: s.starts_at, endsAt: s.ends_at, state: on ? 'active' : new Date(s.ends_at).getTime() <= now ? 'ended' : 'next', maxOrders: s.max_orders, used: await usedOf(Number(s.id)), bundles: f(s.prices).map((b) => ({ ...b, paused: on && !!live && live.prices[String(b.productId)] === undefined })) }); }
  return out;
}
async function canTake(userId: number, planId: number, db?: Queryable) {
  const p = await one<any>('SELECT * FROM price_plans WHERE id = $1 AND is_active', [planId], db); if (!p) throw notFound('This plan is not available any more');
  if ((await agentByUser(userId, db))?.status === 'active') throw conflict('You already buy at agent prices, so you do not need a price lock.', 'agent');
  const cur = await q<any>(`SELECT * FROM price_subs WHERE user_id = $1 AND status = 'active' AND ends_at > now() ORDER BY ends_at DESC`, [userId], db); let from = new Date();
  if (cur.length > 1) throw conflict(`You already renewed. Your price lock runs until ${date(cur[0].ends_at)}.`, 'already');
  if (cur[0]) { if (new Date(cur[0].ends_at).getTime() - Date.now() > 7 * DAY) throw conflict(`You have a price lock until ${date(cur[0].ends_at)}. You can renew in its last 7 days.`, 'already'); from = new Date(cur[0].ends_at); }
  return { p, from };
}
export async function subscribe(userId: number, planId: number, ref: string, feeMinor: number) {
  const s = await tx(async (db) => {
    const bal = await lockWallet(db, userId); const was = await one<any>('SELECT * FROM price_subs WHERE pay_ref = $1', [ref], db); if (was) return { ...was, again: true };
    const { p, from } = await canTake(userId, planId, db); const fee = Number(p.fee_minor); if (fee !== feeMinor) throw conflict(`The price of this plan is now ${formatGhs(fee)}. Please look at it again.`, 'price_changed'); if (bal < fee) throw insufficient(bal, fee);
    const r = await one<any>(`INSERT INTO price_subs (user_id, plan_id, name, days, fee_minor, max_orders, prices, starts_at, ends_at, pay_ref) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8::timestamptz + make_interval(days => $4), $9) RETURNING *`, [userId, planId, p.name, p.days, fee, p.max_orders, JSON.stringify(p.prices), from, ref], db);
    await db.query(`INSERT INTO wallet_ledger (user_id, type, amount_minor, reward_ref, note) VALUES ($1,'plan',$2,$3,$4)`, [userId, -fee, `plan:${r.id}`, `Price lock: ${p.name}`]);
    await notify({ userId, type: 'price_lock', title: 'Your price lock is on', body: `${p.name}: your locked prices ${from.getTime() > Date.now() + 60_000 ? `start on ${date(from)} and ` : ''}last until ${date(r.ends_at)}, for up to ${p.max_orders} orders.` }, db);
    await enqueue('price_lock_end', { id: Number(r.id) }, { uniqueKey: `plk:${r.id}:3`, delayMs: Math.max(0, new Date(r.ends_at).getTime() - 3 * DAY - Date.now()) }, db);
    await enqueue('price_lock_end', { id: Number(r.id), over: true }, { uniqueKey: `plk:${r.id}:0`, delayMs: Math.max(0, new Date(r.ends_at).getTime() - Date.now()) + 60_000 }, db);
    return r;
  });
  if (!s.again) alertAdmins('New price lock customer', `${s.name}, ${formatGhs(Number(s.fee_minor))}, until ${date(s.ends_at)}.`).catch(() => {});
  return { id: Number(s.id), endsAt: s.ends_at };
}
export async function startPlan(ctx: Ctx, planId: number, pay: 'wallet' | 'mobile_money' | 'card', key: string, feeMinor: number) {
  const { p } = await canTake(ctx.user!.id, planId); if (Number(p.fee_minor) !== feeMinor) throw conflict(`The price of this plan is now ${formatGhs(Number(p.fee_minor))}. Please look at it again.`, 'price_changed');
  if (pay === 'wallet') return { ...(await subscribe(ctx.user!.id, planId, `w:${ctx.user!.id}:${key}`, feeMinor)), authorizationUrl: null };
  const d = await startDeposit(ctx, feeMinor, pay, `${config.publicBaseUrl}/price-lock?paid=1`); await addGoal(d.reference, ctx.user!.id, 'plan', { planId, feeMinor }); return { authorizationUrl: d.authorizationUrl, reference: d.reference };
}
registerJob('price_lock_end', async (j) => {
  const s = await one<any>(`SELECT * FROM price_subs WHERE id = $1 AND status = 'active'`, [Number(j.id)]); if (!s) return; const uid = Number(s.user_id);
  if (await one(`SELECT 1 FROM price_subs WHERE user_id = $1 AND status = 'active' AND ends_at > $2`, [uid, s.ends_at])) return; // already renewed
  const plan = await one('SELECT 1 FROM price_plans WHERE id = $1 AND is_active', [s.plan_id]); const title = j.over ? 'Your price lock has ended' : `Your price lock ends on ${date(s.ends_at)}`; const body = j.over ? 'Normal prices are back.' : `${plan ? 'Renew now and your prices continue without a break.' : 'After that you pay normal prices.'}`;
  await notify({ userId: uid, type: 'price_lock', title, body }); await queueUserPush([uid], { title, body, url: '/price-lock', tag: 'price-lock' }, `plk-push:${s.id}:${j.over ? 0 : 3}`).catch(() => {});
});
/** The owner ends a price lock early: the days that are left go back to the customer's wallet. */
export async function endSub(ctx: Ctx, id: number, reason: string) {
  const out = await tx(async (db) => {
    const s = await one<any>('SELECT * FROM price_subs WHERE id = $1 FOR UPDATE', [id], db); if (!s) throw notFound('Not found'); const now = Date.now(); const a = new Date(s.starts_at).getTime(); const z = new Date(s.ends_at).getTime();
    if (s.status !== 'active' || z <= now) throw conflict('This price lock is already over.'); const back = Math.round(Number(s.fee_minor) * Math.min(1, (z - Math.max(now, a)) / (z - a)));
    await db.query(`UPDATE price_subs SET status = 'cancelled', refund_minor = $2, cancelled_at = now() WHERE id = $1`, [id, back]);
    if (back > 0) { await lockWallet(db, Number(s.user_id)); await db.query(`INSERT INTO wallet_ledger (user_id, type, amount_minor, reward_ref, note) VALUES ($1,'plan_refund',$2,$3,$4)`, [s.user_id, back, `planback:${id}`, 'Price lock: unused days']); }
    await audit(ctx, 'price_sub.end', 'price_sub', id, { status: 'active' }, { refund_minor: back, reason }, db);
    await notify({ userId: Number(s.user_id), type: 'price_lock', title: 'Your price lock was ended', body: `${reason} ${formatGhs(back)} for the days you did not use is in your wallet.` }, db); return back;
  });
  return out;
}

// ---------- Payments with a purpose ----------
export async function addGoal(ref: string, userId: number, kind: 'plan' | 'credit', data: object) { await q('INSERT INTO deposit_goals (deposit_reference, user_id, kind, data) VALUES ($1,$2,$3,$4)', [ref, userId, kind, JSON.stringify(data)]); }
export async function reachGoal(ref: string) {
  const g = await one<any>(`SELECT g.* FROM deposit_goals g JOIN wallet_deposits d ON d.reference = g.deposit_reference AND d.status = 'success' WHERE g.deposit_reference = $1 AND g.done_at IS NULL`, [ref]); if (!g) return; const uid = Number(g.user_id); let result = 'done';
  try { if (g.kind === 'plan') await subscribe(uid, Number(g.data.planId), `d:${ref}`, Number(g.data.feeMinor)); else await (await import('./credit.js')).repay(uid, Number(g.data.amountMinor), `d:${ref}`, 'Paid with Mobile Money'); }
  catch (e) { if (!(e instanceof HttpError)) throw e; result = e.message; await notify({ userId: uid, type: 'price_lock', title: 'Your payment is in your wallet', body: `${e.message} Your money is safe in your wallet.` }); }
  await q('UPDATE deposit_goals SET done_at = now(), result = $2 WHERE deposit_reference = $1', [ref, result.slice(0, 300)]);
}
/** Safety net: a payment that arrived but was not finished (a restart, for example). */
export async function sweepGoals() { for (const g of await q<{ r: string }>(`SELECT g.deposit_reference AS r FROM deposit_goals g JOIN wallet_deposits d ON d.reference = g.deposit_reference AND d.status = 'success' WHERE g.done_at IS NULL AND g.created_at > now() - interval '30 days' LIMIT 50`)) await reachGoal(g.r); }
registerJob('deposit_goal', async (j) => reachGoal(String(j.ref)));
