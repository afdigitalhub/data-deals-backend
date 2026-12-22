import { z } from 'zod';
import { HttpError, type Router } from '../http/core.js';
import { rateLimit } from '../http/security.js';
import { requirePerm, requireUser } from '../auth/sessions.js';
import { one } from '../db/pool.js';
import { zId, zPhone, zText } from '../lib/util.js';
import { getSetting, putSetting } from '../services/settings.js';
import { audit } from '../services/audit.js';
import { SERVICES, saveStoreMarkups, startStoreService, storeMarkups, storeOrderPayAgain, storeOrderView, storeServicesCatalog } from '../services/storeservices.js';
import { agentByUser } from '../services/agents.js';
import { zEmail } from '../lib/util.js';
import { REGIONS, adminServiceAction, adminServiceOrders, buyChecker, buyMashup, ecgMeters, myServiceOrders, payEcg, payWater, publicCatalog, registerAfa, servicesCatalog, viewFor, waterVerify } from '../services/serviceorders.js';

export function registerServiceRoutes(r: Router) {
  r.get('/api/services', rateLimit('services', 120, 60_000), async (ctx) => ctx.json(200, await publicCatalog(), { 'Cache-Control': 'no-store' }));

  const mustBeActive = (ctx: any) => { if (ctx.user!.status !== 'active') throw new HttpError(403, 'Your account is restricted. Please contact support.', 'restricted'); };
  r.post('/api/services/checker', requireUser, rateLimit('svc-checker', 10, 10 * 60_000), async (ctx) => {
    mustBeActive(ctx);
    const b = z.object({ checker_id: z.string().trim().min(8).max(80), quantity: z.number().int().min(1).max(25), phone: zPhone.optional().nullable() }).parse(ctx.body);
    const u = await one<any>('SELECT email FROM users WHERE id = $1', [ctx.user!.id]);
    ctx.json(201, { order: await buyChecker(ctx.user!.id, u?.email ?? null, { checkerId: b.checker_id, quantity: b.quantity, phone: b.phone ?? null }) });
  });
  r.post('/api/services/mashup', requireUser, rateLimit('svc-mashup', 10, 10 * 60_000), async (ctx) => {
    mustBeActive(ctx);
    const b = z.object({ combo_cost: z.number().int().min(1).max(1000), phone: zPhone }).parse(ctx.body);
    ctx.json(201, { order: await buyMashup(ctx.user!.id, { comboCost: b.combo_cost, phone: b.phone }) });
  });
  r.post('/api/services/afa', requireUser, rateLimit('svc-afa', 6, 10 * 60_000), async (ctx) => {
    mustBeActive(ctx);
    const b = z.object({
      full_name: zText(80, 3), phone: zPhone, id_number: z.string().trim().toUpperCase().regex(/^GHA-\d{9}-\d$/, 'Ghana Card number looks like GHA-123456789-0'),
      dob: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter the date of birth'), region: z.enum(REGIONS as [string, ...string[]]), town: zText(60, 2), occupation: zText(60, 2),
    }).parse(ctx.body);
    const age = (Date.now() - new Date(b.dob).getTime()) / (365.25 * 86400_000);
    if (!(age >= 18 && age < 110)) throw new HttpError(400, 'The person must be 18 or older', 'bad_dob');
    ctx.json(201, { order: await registerAfa(ctx.user!.id, { fullName: b.full_name, phone: b.phone, idNumber: b.id_number, dob: b.dob, region: b.region, town: b.town, occupation: b.occupation }) });
  });
  r.get('/api/services/ecg/meters', requireUser, rateLimit('ecg-meters', 15, 10 * 60_000), async (ctx) => {
    const phone = zPhone.parse(ctx.query.get('phone') || '');
    return ecgMeters(phone);
  });
  r.post('/api/services/ecg', requireUser, rateLimit('svc-ecg', 10, 10 * 60_000), async (ctx) => {
    mustBeActive(ctx);
    const b = z.object({ phone: zPhone, meter: z.string().trim().min(4).max(30), amount_minor: z.number().int() }).parse(ctx.body);
    ctx.json(201, { order: await payEcg(ctx.user!.id, { phone: b.phone, meter: b.meter, amountMinor: b.amount_minor }) });
  });
  r.get('/api/services/water/verify', requireUser, rateLimit('water-verify', 15, 10 * 60_000), async (ctx) => {
    const phone = zPhone.parse(ctx.query.get('phone') || '');
    const meter = z.string().trim().min(4).max(30).parse(ctx.query.get('meter') || '');
    return waterVerify(meter, phone);
  });
  r.post('/api/services/water', requireUser, rateLimit('svc-water', 10, 10 * 60_000), async (ctx) => {
    mustBeActive(ctx);
    const b = z.object({ phone: zPhone, meter: z.string().trim().min(4).max(30), session_id: z.string().trim().min(4).max(100), amount_minor: z.number().int(), account_name: z.string().trim().max(100).optional().nullable() }).parse(ctx.body);
    ctx.json(201, { order: await payWater(ctx.user!.id, { phone: b.phone, meter: b.meter, sessionId: b.session_id, amountMinor: b.amount_minor, accountName: b.account_name ?? null }) });
  });
  r.get('/api/services/orders', requireUser, async (ctx) => ({ orders: await myServiceOrders(ctx.user!.id) }));
  r.get('/api/services/orders/:ref', requireUser, async (ctx) => ({ order: await viewFor(ctx.user!.id, String(ctx.params.ref)) }));


  // ---------- Store links: visitors pay with MoMo or card (no login, no wallet); the store adds its own markup ----------
  r.get('/api/store/:slug/services', rateLimit('store-services', 120, 60_000), async (ctx) => ctx.json(200, await storeServicesCatalog(String(ctx.params.slug)), { 'Cache-Control': 'no-store' }));
  const guestAfa = z.object({
    full_name: zText(80, 3), phone: zPhone, id_number: z.string().trim().toUpperCase().regex(/^GHA-\d{9}-\d$/, 'Ghana Card number looks like GHA-123456789-0'),
    dob: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter the date of birth'), region: z.enum(REGIONS as [string, ...string[]]), town: zText(60, 2), occupation: zText(60, 2), email: zEmail.optional().nullable(),
  });
  r.post('/api/store/:slug/services/afa', rateLimit('store-svc-afa', 8, 10 * 60_000), async (ctx) => {
    const b = guestAfa.parse(ctx.body);
    const age = (Date.now() - new Date(b.dob).getTime()) / (365.25 * 86400_000);
    if (!(age >= 18 && age < 110)) throw new HttpError(400, 'The person must be 18 or older', 'bad_dob');
    ctx.json(201, await startStoreService(String(ctx.params.slug), { kind: 'afa', fullName: b.full_name, phone: b.phone, idNumber: b.id_number, dob: b.dob, region: b.region, town: b.town, occupation: b.occupation }, b.email, b.phone));
  });
  r.post('/api/store/:slug/services/checker', rateLimit('store-svc-checker', 10, 10 * 60_000), async (ctx) => {
    const b = z.object({ checker_id: z.string().trim().min(8).max(80), quantity: z.number().int().min(1).max(25), phone: zPhone.optional().nullable(), email: zEmail.optional().nullable() }).parse(ctx.body);
    ctx.json(201, await startStoreService(String(ctx.params.slug), { kind: 'checker', checkerId: b.checker_id, quantity: b.quantity, phone: b.phone ?? null }, b.email, b.phone ?? null));
  });
  r.post('/api/store/:slug/services/mashup', rateLimit('store-svc-mashup', 10, 10 * 60_000), async (ctx) => {
    const b = z.object({ combo_cost: z.number().int().min(1).max(1000), phone: zPhone, email: zEmail.optional().nullable() }).parse(ctx.body);
    ctx.json(201, await startStoreService(String(ctx.params.slug), { kind: 'mashup', comboCost: b.combo_cost, phone: b.phone }, b.email, b.phone));
  });
  r.get('/api/store-services/orders/:ref', rateLimit('store-svc-view', 120, 60_000), async (ctx) => ctx.json(200, { order: await storeOrderView(String(ctx.params.ref), String(ctx.query.get('t') || '')) }, { 'Cache-Control': 'no-store' }));
  r.post('/api/store-services/orders/:ref/pay', rateLimit('store-svc-pay', 10, 10 * 60_000), async (ctx) => ctx.json(200, await storeOrderPayAgain(String(ctx.params.ref), String(ctx.query.get('t') || ''))));

  // The store owner's own prices for these services (an agent or a reseller sets their own).
  r.get('/api/agent/service-prices', requireUser, async (ctx) => {
    const a = await agentByUser(ctx.user!.id);
    if (!a || a.status === 'rejected') throw new HttpError(403, 'This is for agents only', 'forbidden');
    const cat = await servicesCatalog();
    const m = await storeMarkups(Number(a.id));
    return { markups: m, base: { afa: cat.afa.available ? cat.afa.priceMinor : null, checker: cat.checker.items[0]?.priceMinor ?? null, mashup: cat.mashup.items[0]?.priceMinor ?? null }, services: SERVICES };
  });
  r.put('/api/agent/service-prices', requireUser, rateLimit('agent-svc-prices', 30, 60 * 60_000), async (ctx) => {
    const a = await agentByUser(ctx.user!.id);
    if (!a || a.status === 'rejected') throw new HttpError(403, 'This is for agents only', 'forbidden');
    const b = z.object({ afa_minor: z.number().int().optional(), checker_minor: z.number().int().optional(), mashup_minor: z.number().int().optional() }).parse(ctx.body);
    return { markups: await saveStoreMarkups(Number(a.id), { afa: b.afa_minor, checker: b.checker_minor, mashup: b.mashup_minor }) };
  });

  // ---------- Admin ----------
  r.get('/api/admin/services', requirePerm('orders.view'), async () => ({ settings: await getSetting('services'), orders: await adminServiceOrders(), catalog: await servicesCatalog() }));
  r.put('/api/admin/services/settings', requirePerm('settings.manage'), async (ctx) => {
    const b = z.object({ checker_enabled: z.boolean(), afa_enabled: z.boolean(), checker_markup_minor: z.number().int().min(0).max(100_000), afa_markup_minor: z.number().int().min(0).max(100_000), bills_enabled: z.boolean(), bills_fee_minor: z.number().int().min(0).max(100_000), mashup_enabled: z.boolean(), mashup_markup_minor: z.number().int().min(0).max(100_000) }).parse(ctx.body);
    const before = await putSetting('services', b, ctx.user!.id);
    await audit(ctx, 'services.update', 'setting', 'services', before, b);
    return { ok: true };
  });
  r.post('/api/admin/services/orders/:id', requirePerm('orders.fulfil'), async (ctx) => {
    const b = z.object({ action: z.enum(['check', 'refund', 'delivered']), note: z.string().trim().max(300).optional().nullable() }).parse(ctx.body);
    return adminServiceAction(ctx, zId.parse(ctx.params.id), b.action, b.note ?? null);
  });
}
