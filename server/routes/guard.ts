// Emergency control: lock the website, pause a network, a payment method or a supplier, sign everybody out, and the alert rules.
import { z } from 'zod';
import { one, q } from '../db/pool.js';
import { receiptCode, safeEqual } from '../lib/crypto.js';
import { clearMemo } from '../lib/memo.js';
import { maskPhone, zId, zText } from '../lib/util.js';
import { forbidden, notFound, type Ctx, type Router } from '../http/core.js';
import { rateLimit } from '../http/security.js';
import { requirePerm } from '../auth/sessions.js';
import { audit } from '../services/audit.js';
import { approvePrice, checkMargins, marginRows, sellAnyway } from '../services/margin.js';
import { assertBonusPrizeFits, bonusBalance, bonusOverview, clearBonusMemo, moveBonus } from '../services/bonus.js';
import { daySummary } from '../services/daysummary.js';
import { giveWaiting, rewardsSettings } from '../services/rewards.js';
import { liveDeliveries } from '../services/livepage.js';
import { memo } from '../lib/memo.js';
import { config } from '../config.js';
import { getSetting, getSettings, putSetting, settingSchemas } from '../services/settings.js';
import { lockSite, signOutAll, unlockSite, watchBalances } from '../services/guard.js';
import { withRefundState } from '../services/orders.js';
import { customerStatus } from '../services/status.js';

const ownerOnly = (ctx: Ctx) => { if (ctx.user!.role !== 'owner') throw forbidden('Only the owner can do this'); };

export function registerGuardRoutes(r: Router) {
  r.get('/api/admin/guard', requirePerm('orders.view'), async (ctx) => {
    const s = await getSettings();
    return {
      owner: ctx.user!.role === 'owner', guard: s.guard, paused: !!s.maintenance?.enabled, livePage: s.live_page?.enabled !== false, refundByHand: s.policies?.refund_by_hand === true,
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

  r.get('/api/admin/summary', requirePerm('analytics.view'), async (ctx) => ({ summary: await daySummary(ctx.query.get('day')) }));

  // ---------- Referral bonus wallet ----------
  r.get('/api/admin/bonus', requirePerm('analytics.view'), async (ctx) => {
    const page = Math.max(1, Math.min(10_000, Number(ctx.query.get('page')) || 1));
    const rows = await q(`SELECT * FROM (SELECT b.id::int, b.type, b.amount_minor::int AS "amountMinor", b.note, b.created_at AS at, u.full_name AS "for", c.full_name AS "by", (sum(b.amount_minor) OVER (ORDER BY b.id))::int AS "leftMinor" FROM bonus_ledger b LEFT JOIN users u ON u.id = b.user_id LEFT JOIN users c ON c.id = b.created_by) t ORDER BY id DESC LIMIT 26 OFFSET $1`, [(page - 1) * 25]);
    return { owner: ctx.user!.role === 'owner', setting: await getSetting('bonus'), ...(await bonusOverview()), rows: rows.slice(0, 25), more: rows.length > 25 };
  });
  r.post('/api/admin/bonus/move', requirePerm('settings.manage'), async (ctx) => {
    ownerOnly(ctx);
    const b = z.object({ kind: z.enum(['add', 'take']), amount_minor: z.number().int().min(100, 'Enter at least GHS 1').max(100_000_000), note: z.string().trim().max(200).nullable().optional(), key: z.string().regex(/^[A-Za-z0-9-]{8,64}$/) }).parse(ctx.body);
    const balanceMinor = await moveBonus(ctx, { kind: b.kind, amountMinor: b.amount_minor, note: b.note || null, key: b.key }); clearBonusMemo();
    const given = b.kind === 'add' ? await giveWaiting() : 0;
    return { ok: true, balanceMinor: given ? await bonusBalance() : balanceMinor, given };
  });
  r.put('/api/admin/bonus', requirePerm('settings.manage'), async (ctx) => {
    ownerOnly(ctx);
    const b = settingSchemas.bonus.parse(ctx.body); await assertBonusPrizeFits((await rewardsSettings()).referral.join_bonus, b.enabled);
    const before = await putSetting('bonus', b as any, ctx.user!.id); clearBonusMemo(); await audit(ctx, 'settings.update', 'setting', 'bonus', before, b);
    return { ok: true, given: await giveWaiting() };
  });

  // ---------- Minimum profit ----------
  r.get('/api/admin/margin', requirePerm('analytics.view'), async () => ({ rule: await getSetting('margin'), items: await marginRows() }));
  r.put('/api/admin/margin', requirePerm('products.manage'), async (ctx) => {
    ownerOnly(ctx);
    const b = settingSchemas.margin.parse(ctx.body); const before = await putSetting('margin', b as any, ctx.user!.id);
    await audit(ctx, 'settings.update', 'setting', 'margin', before, b);
    return { ok: true, ...(await checkMargins()) };
  });
  r.put('/api/admin/margin/:id', requirePerm('products.manage'), async (ctx) => {
    const id = zId.parse(ctx.params.id); const b = z.object({ min_profit_minor: z.number().int().min(0).max(100_000).nullable() }).parse(ctx.body);
    const was = await one<any>('SELECT min_profit_minor FROM products WHERE id = $1', [id]); if (!was) throw notFound('Bundle not found');
    await q('UPDATE products SET min_profit_minor = $2, updated_at = now() WHERE id = $1', [id, b.min_profit_minor]); await audit(ctx, 'product.min_profit', 'product', id, was, b); await checkMargins();
    return { ok: true };
  });
  r.post('/api/admin/margin/:id/price', requirePerm('products.manage'), async (ctx) => { const b = z.object({ price_minor: z.number().int().min(10).max(1_000_000) }).parse(ctx.body); await approvePrice(ctx, zId.parse(ctx.params.id), b.price_minor); return { ok: true }; });
  r.post('/api/admin/margin/:id/allow', requirePerm('products.manage'), async (ctx) => { ownerOnly(ctx); await sellAnyway(ctx, zId.parse(ctx.params.id)); return { ok: true }; });

  r.get('/api/public/live', rateLimit('live-page', 120, 10 * 60_000), async (ctx) => ctx.json(200, await memo('live-page', config.isTest ? 0 : 20_000, liveDeliveries), { 'Cache-Control': 'public, max-age=15' }));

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
