import { z } from 'zod';
import { zNetwork, zPhone } from '../lib/util.js';
import { type Router } from '../http/core.js';
import { rateLimit } from '../http/security.js';
import { requireUser } from '../auth/sessions.js';
import { addMomo, ensurePaymentCode, listMomo, membership, removeMomo } from '../services/membership.js';

export function registerMembershipRoutes(r: Router) {
  r.get('/api/account/membership', requireUser, async (ctx) => ({ membership: await membership(ctx.user!.id), momo: await listMomo(ctx.user!.id) }));
  r.post('/api/account/payment-code', requireUser, rateLimit('pay-code', 10, 60 * 60_000), async (ctx) => ({ paymentCode: await ensurePaymentCode(ctx.user!.id) }));
  r.get('/api/account/momo', requireUser, async (ctx) => ({ momo: await listMomo(ctx.user!.id) }));
  r.post('/api/account/momo', requireUser, rateLimit('momo-add', 20, 60 * 60_000), async (ctx) => {
    const b = z.object({ network: zNetwork, number: zPhone, label: z.string().trim().max(40).nullable().optional() }).parse(ctx.body);
    ctx.json(201, { momo: await addMomo(ctx.user!.id, { network: b.network, number: b.number, label: b.label || null }) });
  });
  r.delete('/api/account/momo/:id', requireUser, async (ctx) => { await removeMomo(ctx.user!.id, Number(ctx.params.id) || 0); return { ok: true }; });
}
