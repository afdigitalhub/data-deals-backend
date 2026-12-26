// Price lock and pay later: the customer's pages and the owner's controls.
import { z } from 'zod';
import { zId, zText } from '../lib/util.js';
import { HttpError, forbidden, type Ctx, type Router } from '../http/core.js';
import { rateLimit } from '../http/security.js';
import { requirePerm, requireUser } from '../auth/sessions.js';
import { adminCredit, adminEntry, creditView, saveAccount, saveSetting, startRepay } from '../services/credit.js';
import { adminPlans, endSub, mySubs, publicPlans, savePlan, startPlan } from '../services/plans.js';
import { walletBalance } from '../services/wallet.js';

const ownerOnly = (ctx: Ctx) => { if (ctx.user!.role !== 'owner') throw forbidden('Only the owner can do this'); };
const active = (ctx: Ctx) => { if (ctx.user!.status !== 'active') throw new HttpError(403, 'Your account is restricted. Please contact support.', 'restricted'); };
const zKey = z.string().regex(/^[A-Za-z0-9-]{8,64}$/); const zPay = z.enum(['wallet', 'mobile_money', 'card']); const zMoney = z.number().int().min(100, 'Enter at least GHS 1').max(10_000_000);
export function registerPlanRoutes(r: Router) {
  r.get('/api/price-lock', async (ctx) => ({ plans: await publicPlans(), mine: ctx.user ? await mySubs(ctx.user.id) : [], balanceMinor: ctx.user ? await walletBalance(ctx.user.id) : null }));
  r.post('/api/price-lock', requireUser, rateLimit('price-lock', 10, 10 * 60_000), async (ctx) => { active(ctx); const b = z.object({ plan_id: z.number().int().positive(), pay: zPay, fee_minor: zMoney, key: zKey }).parse(ctx.body); return startPlan(ctx, b.plan_id, b.pay, b.key, b.fee_minor); });
  r.get('/api/admin/price-lock', requirePerm('analytics.view'), async () => adminPlans());
  const zPlan = z.object({ name: zText(60, 3), days: z.number().int().min(7, 'Use at least 7 days').max(366), fee_minor: zMoney, max_orders: z.number().int().min(1).max(1000), is_active: z.boolean(), prices: z.record(z.string().regex(/^\d{1,12}$/), z.number().int().min(10).max(10_000_000)).refine((p) => Object.keys(p).length > 0, 'Choose at least one bundle').refine((p) => Object.keys(p).length <= 60, 'Up to 60 bundles') });
  const plan = (ctx: Ctx) => { const b = zPlan.parse(ctx.body); return { name: b.name, days: b.days, feeMinor: b.fee_minor, maxOrders: b.max_orders, prices: b.prices, isActive: b.is_active }; };
  r.post('/api/admin/price-lock/plans', requirePerm('settings.manage'), async (ctx) => { ownerOnly(ctx); ctx.json(201, { id: await savePlan(ctx, null, plan(ctx)) }); });
  r.put('/api/admin/price-lock/plans/:id', requirePerm('settings.manage'), async (ctx) => { ownerOnly(ctx); return { id: await savePlan(ctx, zId.parse(ctx.params.id), plan(ctx)) }; });
  r.post('/api/admin/price-lock/subs/:id/end', requirePerm('settings.manage'), async (ctx) => { ownerOnly(ctx); const b = z.object({ reason: zText(200, 5) }).parse(ctx.body); return { refundMinor: await endSub(ctx, zId.parse(ctx.params.id), b.reason) }; });

  r.get('/api/account/pay-later', requireUser, async (ctx) => ({ credit: await creditView(ctx.user!.id), balanceMinor: await walletBalance(ctx.user!.id) }));
  r.post('/api/account/pay-later/repay', requireUser, rateLimit('repay', 10, 10 * 60_000), async (ctx) => { const b = z.object({ amount_minor: z.number().int().min(1).max(10_000_000), pay: zPay, key: zKey }).parse(ctx.body); return startRepay(ctx, b.amount_minor, b.pay, b.key); });
  r.get('/api/admin/pay-later', requirePerm('analytics.view'), async () => adminCredit());
  r.put('/api/admin/pay-later', requirePerm('settings.manage'), async (ctx) => { ownerOnly(ctx); await saveSetting(ctx, z.object({ enabled: z.boolean(), days: z.number().int().min(1).max(60), checked_rules: z.boolean() }).parse(ctx.body)); return { ok: true }; });
  r.put('/api/admin/pay-later/:id', requirePerm('settings.manage'), async (ctx) => { ownerOnly(ctx); const b = z.object({ limit_minor: z.number().int().min(0).max(10_000_000), days: z.number().int().min(1).max(60), status: z.enum(['active', 'stopped']), note: z.string().trim().max(200).nullable().optional() }).parse(ctx.body); await saveAccount(ctx, zId.parse(ctx.params.id), { limitMinor: b.limit_minor, days: b.days, status: b.status, note: b.note || null }); return { ok: true }; });
  r.post('/api/admin/pay-later/:id/entry', requirePerm('settings.manage'), async (ctx) => { ownerOnly(ctx); const b = z.object({ kind: z.enum(['repay', 'lost']), amount_minor: z.number().int().min(1).max(10_000_000), note: zText(200, 3), key: zKey }).parse(ctx.body); await adminEntry(ctx, zId.parse(ctx.params.id), { kind: b.kind, amountMinor: b.amount_minor, note: b.note, key: b.key }); return { ok: true }; });
}
