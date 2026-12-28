import { config } from '../config.js';
// Stage 5 shopping routes: live delivery card, number check, bulk orders.
import { memo } from '../lib/memo.js';
import { z } from 'zod';
import { q } from '../db/pool.js';
import { maskPhone, zNetwork } from '../lib/util.js';
import { HttpError, type Ctx, type Router } from '../http/core.js';
import { rateLimit } from '../http/security.js';
import { requireUser } from '../auth/sessions.js';
import { bundleTimes, liveDelivery, type EtaNetwork } from '../services/eta.js';
import { ASK_WAIT_MS, checkNumber, numberBlocked, numberState, type NumberCheck } from '../services/numbers.js';
import { customerStatus } from '../services/status.js';
import { getSetting } from '../services/settings.js';
import { CART_MAX, checkBulk, checkCart, detectNetwork, getBatch, startBulk, zBulkText } from '../services/bulk.js';

const phoneIn = z.string().trim().max(20).transform((v, c) => {
  const d = v.replace(/[^\d+]/g, '');
  const local = /^\+?233\d{9}$/.test(d) ? '0' + d.replace(/^\+?233/, '') : /^[2-5]\d{8}$/.test(d) ? '0' + d : d;
  if (!/^0[2-5]\d{8}$/.test(local)) { c.addIssue({ code: 'custom', message: 'Enter a Ghana number like 0244123456' }); return z.NEVER; }
  return local;
});

/** Limits for visitors only. The team checks customers' numbers all day, and many phones share one network address, so going over is never treated as an attack. */
const visitorLimit = (name: string, max: number, ms: number) => { const l = rateLimit(name, max, ms); return (ctx: Ctx) => { if (!ctx.user || ctx.user.role === 'customer') l(ctx); }; };
/** What the check page says: with no answer from the supplier the number is "checking", never called new or refused. */
const askedState = (c: NumberCheck) => (c.noAnswer ? 'checking' : numberState(c));

export function registerShopRoutes(r: Router) {
  // The delivery card above the bundles: per network, live from recent deliveries, or the owner's typed minutes.
  r.get('/api/public/delivery', rateLimit('delivery', 120, 60_000), async (ctx) => {
    const out = await memo('delivery', config.isTest ? 0 : 15_000, async () => {
      const s = await getSetting('eta');
      const networks: Record<string, unknown> = {};
      if (s?.enabled) for (const n of ['MTN', 'AT', 'TELECEL'] as EtaNetwork[]) { const d = await liveDelivery(n); if (d) networks[n] = d; }
      return { enabled: !!s?.enabled, mode: (s as any)?.mode === 'fixed' ? 'fixed' : 'live', look: (s as any)?.look || 'auto', networks, bundles: s?.enabled && (s as any)?.mode !== 'fixed' ? await bundleTimes() : {} };
    });
    ctx.json(200, out, { 'Cache-Control': 'public, max-age=20' });
  });

  // Number check: the network the number belongs to, Verified / Not verified, and anything on hold for that
  // number only (masked). Tight limits stop anyone from scraping numbers.
  r.post('/api/public/number-check', visitorLimit('number-check', 40, 10 * 60_000), visitorLimit('number-check-day', 300, 24 * 3600_000), async (ctx) => {
    const b = z.object({ phone: phoneIn, network: zNetwork.optional().nullable() }).parse(ctx.body);
    const detected = await detectNetwork(b.phone);
    const c = await checkNumber(b.phone, b.network ?? detected, ASK_WAIT_MS);
    const held = await q(`SELECT status, network_code, product_snapshot->>'name' AS product, paid_at FROM orders
      WHERE recipient_phone = $1 AND status IN ('queued','needs_review') AND paid_at > now() - interval '30 days' ORDER BY paid_at DESC LIMIT 10`, [b.phone]);
    return {
      phone: maskPhone(b.phone), detectedNetwork: detected, chosenNetwork: b.network ?? null,
      networkMatches: !b.network || !detected ? null : b.network === detected,
      state: askedState(c), blocked: await numberBlocked(c), status: c.status, verified: c.status === 'verified',
      onHold: held.length > 0, held: held.map((o) => { const s = customerStatus(o.status); return { network: o.network_code, product: o.product, status: s.status, label: s.label, since: o.paid_at }; }),
    };
  });

  // Many numbers in one check. The supplier is asked once for the whole list, and nothing is kept or ordered.
  r.post('/api/public/number-check/many', visitorLimit('number-many', 20, 10 * 60_000), visitorLimit('number-many-day', 100, 24 * 3600_000), async (ctx) => {
    const b = z.object({ numbers: z.array(z.string().trim().max(40)).min(1, 'Type the numbers first').max(50, 'Up to 50 numbers at a time') }).parse(ctx.body);
    const seen = new Set<string>(); const list = b.numbers.map((n) => { const p = phoneIn.safeParse(n); return p.success ? { phone: p.data, ok: true } : { phone: n, ok: false }; }).filter((x) => !seen.has(x.phone) && !!seen.add(x.phone));
    return { results: await Promise.all(list.map(async (x) => {
      if (!x.ok) return { phone: x.phone, state: 'invalid' };
      const net = await detectNetwork(x.phone); if (net && net !== 'MTN') return { phone: x.phone, state: 'other' };
      return { phone: x.phone, state: askedState(await checkNumber(x.phone, net, ASK_WAIT_MS)) };
    })) };
  });

  // ---------- Bulk orders ----------
  r.post('/api/bulk/check', requireUser, rateLimit('bulk-check', 40, 10 * 60_000), async (ctx) => {
    const b = z.object({ text: zBulkText, network: zNetwork.nullable().optional() }).parse(ctx.body);
    return checkBulk(ctx, b.text, b.network ?? null);
  });
  r.post('/api/bulk/orders', requireUser, rateLimit('bulk-order', 10, 10 * 60_000), async (ctx) => {
    const b = z.object({
      text: zBulkText, network: zNetwork.nullable().optional(), pay: z.enum(['wallet', 'mobile_money', 'card']),
      expected_total_minor: z.number().int().positive(), idempotency_key: z.string().regex(/^[A-Za-z0-9-]{16,64}$/),
    }).parse(ctx.body);
    if (ctx.user!.status !== 'active') throw new HttpError(403, 'Your account is restricted. Please contact support.', 'restricted');
    return startBulk(ctx, { text: b.text, network: b.network ?? null, pay: b.pay, expectedTotalMinor: b.expected_total_minor, idempotencyKey: b.idempotency_key });
  });
  // ---------- Cart: different bundles and numbers, one payment ----------
  const zItems = z.array(z.object({ product_id: z.number().int().positive(), phone: z.string().trim().max(20) })).min(1, 'Your cart is empty').max(CART_MAX, `Up to ${CART_MAX} bundles in one cart`);
  r.post('/api/cart/check', rateLimit('cart-check', 60, 10 * 60_000), async (ctx) => {
    const b = z.object({ items: zItems }).parse(ctx.body);
    return checkCart(ctx, b.items.map((i) => ({ productId: i.product_id, phone: i.phone })));
  });
  r.post('/api/cart/orders', requireUser, rateLimit('cart-order', 10, 10 * 60_000), async (ctx) => {
    const b = z.object({ items: zItems, pay: z.enum(['wallet', 'mobile_money', 'card']), expected_total_minor: z.number().int().positive(), idempotency_key: z.string().regex(/^[A-Za-z0-9-]{16,64}$/) }).parse(ctx.body);
    if (ctx.user!.status !== 'active') throw new HttpError(403, 'Your account is restricted. Please contact support.', 'restricted');
    return startBulk(ctx, { text: '', network: null, items: b.items.map((i) => ({ productId: i.product_id, phone: i.phone })), pay: b.pay, expectedTotalMinor: b.expected_total_minor, idempotencyKey: b.idempotency_key });
  });
  r.get('/api/bulk/batches/:ref', requireUser, async (ctx) => getBatch(ctx, String(ctx.params.ref).toUpperCase()));
  r.get('/api/bulk/batches', requireUser, async (ctx) => ({
    batches: await q(`SELECT reference, status, total_minor, jsonb_array_length(lines) AS lines, created_at, placed_at FROM bulk_batches WHERE user_id = $1 ORDER BY id DESC LIMIT 20`, [ctx.user!.id]),
  }));
}
