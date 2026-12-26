// Scheduled orders for customers, and for the admin on their behalf.
import { z } from 'zod';
import { one, q } from '../db/pool.js';
import { zId } from '../lib/util.js';
import { HttpError, notFound, type Ctx, type Router } from '../http/core.js';
import { rateLimit } from '../http/security.js';
import { requirePerm, requireUser } from '../auth/sessions.js';
import { changeSchedule, createSchedule, listSchedules, stopSchedule } from '../services/schedules.js';
import { walletBalance } from '../services/wallet.js';

const zBody = z.object({ product_id: z.number().int().positive(), phone: z.string().trim().min(9).max(20), repeat: z.enum(['once', 'daily', 'weekly', 'monthly']), at: z.string().datetime({ offset: true }), times: z.number().int().min(1).max(366).nullable().default(null), any_price: z.boolean().default(false) });
const input = (ctx: Ctx) => { const b = zBody.parse(ctx.body); return { productId: b.product_id, phone: b.phone, repeat: b.repeat, at: b.at, times: b.times, anyPrice: b.any_price }; };
const active = (ctx: Ctx) => { if (ctx.user!.status !== 'active') throw new HttpError(403, 'Your account is restricted. Please contact support.', 'restricted'); };
export function registerScheduleRoutes(r: Router) {
  r.get('/api/account/schedules', requireUser, async (ctx) => ({ schedules: await listSchedules(ctx.user!.id), balanceMinor: await walletBalance(ctx.user!.id) }));
  r.post('/api/account/schedules', requireUser, rateLimit('schedule', 30, 60 * 60_000), async (ctx) => { active(ctx); ctx.json(201, { id: await createSchedule(ctx, ctx.user!.id, input(ctx)) }); });
  r.put('/api/account/schedules/:id', requireUser, rateLimit('schedule', 30, 60 * 60_000), async (ctx) => { active(ctx); await changeSchedule(ctx, zId.parse(ctx.params.id), ctx.user!.id, input(ctx)); return { ok: true }; });
  r.delete('/api/account/schedules/:id', requireUser, async (ctx) => { await stopSchedule(ctx, zId.parse(ctx.params.id), ctx.user!.id); return { ok: true }; });

  r.get('/api/admin/schedules', requirePerm('orders.view'), async (ctx) => ({ schedules: await listSchedules(null, ctx.query.get('all') === '1' ? 'all' : 'open', 300) }));
  r.get('/api/admin/schedules/customers', requirePerm('orders.fulfil'), async (ctx) => {
    const s = (ctx.query.get('q') || '').trim().slice(0, 60); if (s.length < 3) return { customers: [] };
    return { customers: (await q<any>(`SELECT u.id, u.full_name, u.phone, (SELECT COALESCE(sum(amount_minor), 0) FROM wallet_ledger w WHERE w.user_id = u.id)::bigint AS b FROM users u WHERE u.status = 'active' AND u.role = 'customer' AND (u.full_name ILIKE '%' || $1 || '%' OR u.phone LIKE '%' || $1 || '%' OR u.email ILIKE $1 || '%') ORDER BY u.full_name LIMIT 8`, [s.replace(/[%_\\]/g, '\\$&')])).map((u) => ({ id: Number(u.id), name: u.full_name, phone: u.phone, walletMinor: Number(u.b) })) };
  });
  r.post('/api/admin/schedules', requirePerm('orders.fulfil'), async (ctx) => {
    const id = z.object({ user_id: z.number().int().positive() }).passthrough().parse(ctx.body).user_id; if (!(await one(`SELECT 1 FROM users WHERE id = $1 AND role = 'customer'`, [id]))) throw notFound('Customer not found');
    ctx.json(201, { id: await createSchedule(ctx, id, input(ctx)) });
  });
  r.put('/api/admin/schedules/:id', requirePerm('orders.fulfil'), async (ctx) => { await changeSchedule(ctx, zId.parse(ctx.params.id), null, input(ctx)); return { ok: true }; });
  r.delete('/api/admin/schedules/:id', requirePerm('orders.fulfil'), async (ctx) => { await stopSchedule(ctx, zId.parse(ctx.params.id), null); return { ok: true }; });
}
