// Emergency control: lock the website, pause a network, a payment method or a supplier, sign everybody out, and the alert rules.
import { z } from 'zod';
import { one, q } from '../db/pool.js';
import { receiptCode, safeEqual } from '../lib/crypto.js';
import { clearMemo } from '../lib/memo.js';
import { maskPhone, zText } from '../lib/util.js';
import { forbidden, notFound, type Ctx, type Router } from '../http/core.js';
import { rateLimit } from '../http/security.js';
import { requirePerm } from '../auth/sessions.js';
import { audit } from '../services/audit.js';
import { getSetting, getSettings, putSetting } from '../services/settings.js';
import { lockSite, signOutAll, unlockSite, watchBalances } from '../services/guard.js';
import { withRefundState } from '../services/orders.js';
import { customerStatus } from '../services/status.js';

const ownerOnly = (ctx: Ctx) => { if (ctx.user!.role !== 'owner') throw forbidden('Only the owner can do this'); };

export function registerGuardRoutes(r: Router) {
  r.get('/api/admin/guard', requirePerm('orders.view'), async (ctx) => {
    const s = await getSettings();
    return {
      owner: ctx.user!.role === 'owner', guard: s.guard, paused: !!s.maintenance?.enabled, refundByHand: s.policies?.refund_by_hand === true,
      networks: await q('SELECT code, name, is_active AS "on" FROM networks ORDER BY sort_order'),
      suppliers: (await q<any>(`SELECT id, name, adapter, is_enabled, balance_minor, notes FROM suppliers WHERE adapter NOT IN ('manual','sandbox') ORDER BY id`)).map((x) => ({ id: Number(x.id), name: x.name, on: x.is_enabled, notes: x.notes, balanceMinor: x.balance_minor === null ? null : Number(x.balance_minor) })),
      waiting: (await one<{ n: number }>(`SELECT count(*)::int AS n FROM orders WHERE status IN ('paid','queued')`))!.n,
      signedIn: (await one<{ n: number }>(`SELECT count(DISTINCT user_id)::int AS n FROM sessions WHERE revoked_at IS NULL AND expires_at > now()`))!.n,
      priceChanges: await q(`SELECT s.name AS supplier, p.network_code AS network, p.gb::float AS gb, p.previous_minor::int AS "wasMinor", p.price_minor::int AS "nowMinor", p.changed_at AS at FROM supplier_prices p JOIN suppliers s ON s.id = p.supplier_id WHERE p.changed_at > now() - interval '14 days' ORDER BY p.changed_at DESC LIMIT 20`),
    };
  });

  r.put('/api/admin/guard', requirePerm('settings.manage'), async (ctx) => {
    ownerOnly(ctx);
    const b = z.object({ pay_momo: z.boolean(), pay_card: z.boolean(), pay_wallet: z.boolean(), confirm_number: z.boolean(), low_balance_minor: z.number().int().min(0).max(100_000_000), price_alerts: z.boolean(), auto_refund_failed: z.boolean(), auto_refund_after_minutes: z.number().int().min(15, 'Use at least 15 minutes').max(2880, 'Use at most 48 hours') }).partial().strict().parse(ctx.body);
    const before = await getSetting('guard'); const next = { ...before, ...b } as any;
    await putSetting('guard', next, ctx.user!.id); clearMemo('config');
    await audit(ctx, 'guard.update', 'setting', 'guard', before, next);
    if (b.low_balance_minor !== undefined) await watchBalances().catch(() => {});
    return { ok: true, guard: next };
  });

  r.put('/api/admin/guard/networks/:code', requirePerm('settings.manage'), async (ctx) => {
    ownerOnly(ctx);
    const { on } = z.object({ on: z.boolean() }).parse(ctx.body); const code = ctx.params.code!.toUpperCase();
    const n = await one<any>('SELECT code, is_active FROM networks WHERE code = $1', [code]); if (!n) throw notFound('Network not found');
    await q('UPDATE networks SET is_active = $2 WHERE code = $1', [code, on]); clearMemo('config'); clearMemo('products');
    await audit(ctx, 'guard.network', 'network', code, { on: n.is_active }, { on });
    return { ok: true };
  });

  r.post('/api/admin/guard/lock', requirePerm('settings.manage'), async (ctx) => {
    ownerOnly(ctx);
    const b = z.object({ reason: zText(200, 3) }).parse(ctx.body);
    await lockSite(ctx, b.reason); return { ok: true };
  });
  r.post('/api/admin/guard/unlock', requirePerm('settings.manage'), rateLimit('guard-unlock', 8, 15 * 60_000), async (ctx) => {
    ownerOnly(ctx);
    const b = z.object({ password: z.string().min(1).max(200) }).parse(ctx.body);
    await unlockSite(ctx, b.password); return { ok: true };
  });
  r.post('/api/admin/guard/sign-out-all', requirePerm('settings.manage'), async (ctx) => { ownerOnly(ctx); return { ok: true, signedOut: await signOutAll(ctx) }; });

  // Anyone holding a receipt can check that it is real. The code cannot be guessed, and the phone number is hidden.
  r.get('/api/public/receipt/:ref/:code', rateLimit('receipt', 30, 10 * 60_000), async (ctx) => {
    const ref = ctx.params.ref!.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 24);
    if (!safeEqual(receiptCode(ref), ctx.params.code!.toUpperCase())) throw notFound('This receipt is not from us');
    const o = await one<any>(`SELECT * FROM orders WHERE reference = $1 AND paid_at IS NOT NULL`, [ref]);
    if (!o) throw notFound('This receipt is not from us');
    const st = (await withRefundState([o]))[0]!.refund_state ?? null; const s = customerStatus(o.status, st, !!o.free_code_id);
    ctx.json(200, { receipt: { reference: o.reference, product: o.product_snapshot?.name ?? null, network: o.network_code, phone: maskPhone(o.recipient_phone), totalMinor: Number(o.total_minor), paidAt: o.paid_at, deliveredAt: o.delivered_at,
      status: s.status, statusLabel: s.refundNote ?? s.label, isTest: o.is_test } }, { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' });
  });
}
