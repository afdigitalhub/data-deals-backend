import { config } from '../config.js';
// Stage 5 shopping routes: live delivery card, number check, bulk orders.
import { memo } from '../lib/memo.js';
import { z } from 'zod';
import { q } from '../db/pool.js';
import { maskPhone, zNetwork } from '../lib/util.js';
import { HttpError, type Ctx, type Router } from '../http/core.js';
import { rateLimit } from '../http/security.js';
import { requireUser } from '../auth/sessions.js';
import { liveDelivery, type EtaNetwork } from '../services/eta.js';
import { checkNumber, numberBlocked, numberState } from '../services/numbers.js';
import { customerStatus } from '../services/status.js';
import { getSetting } from '../services/settings.js';
import { makeNumberList, myNumberList, readNumberList } from '../services/numberlists.js';
import { checkStoreBulk, getGroup, startStoreBulk } from '../services/paygroups.js';
import { checkBulk, detectNetwork, getBatch, startBulk, zBulkText } from '../services/bulk.js';

const phoneIn = z.string().trim().max(20).transform((v, c) => {
  const d = v.replace(/[^\d+]/g, '');
  const local = /^\+?233\d{9}$/.test(d) ? '0' + d.replace(/^\+?233/, '') : /^[2-5]\d{8}$/.test(d) ? '0' + d : d;
  if (!/^0[2-5]\d{8}$/.test(local)) { c.addIssue({ code: 'custom', message: 'Enter a Ghana number like 0244123456' }); return z.NEVER; }
  return local;
});

/** Limits for visitors only. The team checks customers' numbers all day, and many phones share one network address, so going over is never treated as an attack. */
const visitorLimit = (name: string, max: number, ms: number) => { const l = rateLimit(name, max, ms); return (ctx: Ctx) => { if (!ctx.user || ctx.user.role === 'customer') l(ctx); }; };

export function registerShopRoutes(r: Router) {
  // The delivery card above the bundles: per network, live from recent deliveries, or the owner's typed minutes.
  r.get('/api/public/delivery', rateLimit('delivery', 120, 60_000), async (ctx) => {
    const out = await memo('delivery', config.isTest ? 0 : 15_000, async () => {
      const s = await getSetting('eta');
      const networks: Record<string, unknown> = {};
      if (s?.enabled) for (const n of ['MTN', 'AT', 'TELECEL'] as EtaNetwork[]) { const d = await liveDelivery(n); if (d) networks[n] = d; }
      return { enabled: !!s?.enabled, mode: (s as any)?.mode === 'fixed' ? 'fixed' : 'live', look: (s as any)?.look || 'auto', networks };
    });
    ctx.json(200, out, { 'Cache-Control': 'public, max-age=20' });
  });

  // Number check: the network the number belongs to, Verified / Not verified, and anything on hold for that
  // number only (masked). Tight limits stop anyone from scraping numbers.
  r.post('/api/public/number-check', visitorLimit('number-check', 40, 10 * 60_000), visitorLimit('number-check-day', 300, 24 * 3600_000), async (ctx) => {
    const b = z.object({ phone: phoneIn, network: zNetwork.optional().nullable() }).parse(ctx.body);
    const detected = await detectNetwork(b.phone);
    const c = await checkNumber(b.phone, b.network ?? detected);
    const held = await q(`SELECT status, network_code, product_snapshot->>'name' AS product, paid_at FROM orders
      WHERE recipient_phone = $1 AND status IN ('queued','needs_review') AND paid_at > now() - interval '30 days' ORDER BY paid_at DESC LIMIT 10`, [b.phone]);
    return {
      phone: maskPhone(b.phone), detectedNetwork: detected, chosenNetwork: b.network ?? null,
      networkMatches: !b.network || !detected ? null : b.network === detected,
      state: numberState(c), blocked: await numberBlocked(c), status: c.status, verified: c.status === 'verified',
      onHold: held.length > 0, held: held.map((o) => { const s = customerStatus(o.status); return { network: o.network_code, product: o.product, status: s.status, label: s.label, since: o.paid_at }; }),
    };
  });

  // ---------- Many numbers: checked in the background until the network answers, even when the page is closed ----------
  r.post('/api/numbers/lists', visitorLimit('number-list', 10, 10 * 60_000), visitorLimit('number-list-day', 40, 24 * 3600_000), async (ctx) => {
    const b = z.object({ text: z.string().max(6000), store: z.string().trim().max(30).nullable().optional() }).parse(ctx.body);
    return makeNumberList(ctx, b.text, b.store?.toLowerCase() || null);
  });
  r.get('/api/numbers/lists/:ref', rateLimit('number-list-view', 300, 10 * 60_000), async (ctx) => readNumberList(String(ctx.params.ref).toUpperCase(), ctx.query.get('t') || ''));
  r.get('/api/numbers/mine', requireUser, async (ctx) => myNumberList(ctx));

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
  // Bulk on a store link: no account, one Mobile Money payment for the whole list.
  r.post('/api/store/:slug/bulk/check', rateLimit('store-bulk-check', 25, 10 * 60_000), async (ctx) => {
    const b = z.object({ text: zBulkText, network: zNetwork.nullable().optional() }).parse(ctx.body);
    return checkStoreBulk(String(ctx.params.slug).toLowerCase(), b.text, b.network ?? null);
  });
  r.post('/api/store/:slug/bulk/orders', rateLimit('store-bulk-order', 8, 10 * 60_000), async (ctx) => {
    const b = z.object({ text: zBulkText, network: zNetwork.nullable().optional(), contact_phone: phoneIn.nullable().optional(), expected_total_minor: z.number().int().positive(), idempotency_key: z.string().regex(/^[A-Za-z0-9-]{16,56}$/) }).parse(ctx.body);
    return startStoreBulk(ctx, { slug: String(ctx.params.slug).toLowerCase(), text: b.text, network: b.network ?? null, contactPhone: b.contact_phone ?? null, expectedTotalMinor: b.expected_total_minor, idempotencyKey: b.idempotency_key });
  });
  r.get('/api/store/:slug/bulk/:ref', rateLimit('store-bulk-view', 200, 10 * 60_000), async (ctx) => getGroup(String(ctx.params.slug).toLowerCase(), String(ctx.params.ref).toUpperCase(), ctx.query.get('t') || ''));
  r.get('/api/bulk/batches/:ref', requireUser, async (ctx) => getBatch(ctx, String(ctx.params.ref).toUpperCase()));
  r.get('/api/bulk/batches', requireUser, async (ctx) => ({
    batches: await q(`SELECT reference, status, total_minor, jsonb_array_length(lines) AS lines, created_at, placed_at FROM bulk_batches WHERE user_id = $1 ORDER BY id DESC LIMIT 20`, [ctx.user!.id]),
  }));
}
