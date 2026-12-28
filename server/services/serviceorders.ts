// Result checkers and AFA registration. Customers pay from their wallet; a supplier (Data Sika) delivers.
// Statuses shown to everyone: sending, delivered, failed, unverified. Money moves exactly once each way.
import { one, q, tx, type Queryable } from '../db/pool.js';
import { humanCode } from '../lib/crypto.js';
import { log } from '../lib/log.js';
import { config } from '../config.js';
import { formatGhs, normalizeGhPhone } from '../lib/util.js';
import { HttpError, conflict, notFound } from '../http/core.js';
import { datamartBuyChecker, datamartCheckerStatus, datamartCheckers, datamartMashupBuy, datamartMashupCatalog, datamartMashupStatus, datamartReady, datasikaAfaRegister, datasikaBuyChecker, datasikaEcgMeters, datasikaPayEcg, datasikaPayWater, datasikaWaterVerify, datasikaServiceReady, datasikaServiceStatus, datasikaServices, type ServiceBuy } from '../suppliers/adapters.js';
import { getSetting } from './settings.js';
import { lockWallet, insufficient } from './wallet.js';
import { alertAdmins, notify } from './notify.js';
import { paymentProvider } from '../payments/provider.js';
import { audit } from './audit.js';

export type Kind = 'checker' | 'afa' | 'electricity' | 'water' | 'mashup';
const ROUTE_KEY: Record<Kind, 'CHECKER' | 'AFA' | 'BILLS' | 'MASHUP'> = { checker: 'CHECKER', afa: 'AFA', electricity: 'BILLS', water: 'BILLS', mashup: 'MASHUP' };
export const REGIONS = ['Greater Accra', 'Ashanti', 'Western', 'Western North', 'Central', 'Eastern', 'Volta', 'Oti', 'Northern', 'Savannah', 'North East', 'Upper East', 'Upper West', 'Bono', 'Bono East', 'Ahafo'];

/** The supplier that handles a service: the admin's choice in Suppliers & routing, else any switched-on Data Sika. */
export async function supplierFor(kind: Kind): Promise<{ id: number; name: string; adapter: string } | null> {
  if (kind === 'mashup') {
    const picked: any = await getSetting('routing').catch(() => null);
    const want = picked?.services?.MASHUP ?? null;
    const rows = await q<{ id: number; name: string; adapter: string; is_enabled: boolean }>(`SELECT id, name, adapter, is_enabled FROM suppliers WHERE adapter LIKE 'datamart%' AND is_enabled ORDER BY id`);
    // The supplier chosen under Suppliers & routing, otherwise any switched-on DataMart.
    const m = rows.find((r) => Number(r.id) === Number(want) && datamartReady(r.adapter)) ?? rows.find((r) => datamartReady(r.adapter));
    return m ? { id: Number(m.id), name: m.name, adapter: m.adapter } : null;
  }
  const routing: any = await getSetting('routing').catch(() => null);
  const chosen = routing?.services?.[ROUTE_KEY[kind]] ?? null;
  // Result checkers can also come from DataMart. Data Sika keeps its place when both are on and nothing was chosen.
  const rows = await q<{ id: number; name: string; adapter: string; is_enabled: boolean }>(chosen ? 'SELECT id, name, adapter, is_enabled FROM suppliers WHERE id = $1' : `SELECT id, name, adapter, is_enabled FROM suppliers WHERE (adapter LIKE 'datasika%' OR adapter LIKE 'datamart%') AND is_enabled ORDER BY adapter LIKE 'datasika%' DESC, id`, chosen ? [chosen] : []);
  const s = rows.find((r) => r.is_enabled && (datasikaServiceReady(r.adapter) || (kind === 'checker' && isDatamart(r.adapter) && datamartReady(r.adapter))));
  return s ? { id: Number(s.id), name: s.name, adapter: s.adapter } : null;
}

const isDatamart = (adapter: string) => adapter.split(':')[0] === 'datamart';
/** One card or several, from whichever supplier sells them. */
export async function buyCheckerFrom(adapter: string, reference: string, b: { checkerId: string; quantity: number; phone: string | null; accountPhone?: string | null; email: string | null }): Promise<ServiceBuy> {
  if (!isDatamart(adapter)) return datasikaBuyChecker(adapter, reference, { checkerId: b.checkerId, quantity: b.quantity, phone: b.phone, email: b.email });
  // DataMart always wants a number. When the buyer gave none, nobody is texted and the card is shown on the order page.
  const shop: any = b.phone || b.accountPhone ? null : await getSetting('business').catch(() => null);
  const phone = b.phone || b.accountPhone || normalizeGhPhone(shop?.support_phone || '') || normalizeGhPhone(shop?.whatsapp_number || '');
  if (!phone) return { outcome: 'failed', message: 'No phone number to give DataMart (nothing was sent)' };
  return datamartBuyChecker(adapter, reference, { checkerId: b.checkerId, quantity: b.quantity, phone, text: !!b.phone });
}
const askStatus = (o: any) => (o.kind === 'mashup' ? datamartMashupStatus(o.adapter, o.supplier_reference) : o.kind === 'checker' && isDatamart(o.adapter) ? datamartCheckerStatus(o.adapter, o.supplier_reference, Number(o.quantity)) : datasikaServiceStatus(o.adapter, o.supplier_reference));

const mashCache = new Map<string, { at: number; v: any }>();
async function mashupCatalogFor(adapter: string) {
  const hit = mashCache.get(adapter);
  if (hit && Date.now() - hit.at < 120_000) return hit.v;
  const load = datamartMashupCatalog(adapter).then((v) => { mashCache.set(adapter, { at: Date.now(), v }); return v; });
  // A good list that is a few minutes old is shown at once while the new one loads, so the page never waits for the supplier.
  if (hit?.v?.ok && Date.now() - hit.at < 5 * 60_000) { load.catch(() => {}); return hit.v; }
  return load;
}
const cache = new Map<string, { at: number; v: any }>();
async function catalogFor(adapter: string) {
  const hit = cache.get(adapter);
  if (hit && Date.now() - hit.at < 60_000) return hit.v;
  const load = (isDatamart(adapter) ? datamartCheckers(adapter) : datasikaServices(adapter)).then((v) => { cache.set(adapter, { at: Date.now(), v }); return v; });
  // A good list that is a few minutes old is shown at once while the new one loads, so the page never waits for the supplier.
  if (hit?.v?.ok && Date.now() - hit.at < 5 * 60_000) { load.catch(() => {}); return hit.v; }
  return load;
}

/** Which extra services are on sale, for the menu. Kept from the last look at the suppliers and refreshed behind the page, so no page ever waits for a supplier. */
let onSale = { mashup: false, checker: false }, onSaleAt = 0;
export function servicesOnSale() {
  if (!config.isTest && Date.now() - onSaleAt > 120_000) { onSaleAt = Date.now(); void servicesCatalog().catch(() => {}); }
  return onSale;
}

/** What customers see: what is on sale and the price. Prices are cost + the admin's markup. */
export async function servicesCatalog() {
  const s: any = await getSetting('services');
  const cfg = { checker_enabled: s?.checker_enabled ?? true, afa_enabled: s?.afa_enabled ?? true, checker_markup_minor: s?.checker_markup_minor ?? 200, afa_markup_minor: s?.afa_markup_minor ?? 300, bills_enabled: s?.bills_enabled ?? true, bills_fee_minor: s?.bills_fee_minor ?? 100, mashup_enabled: s?.mashup_enabled ?? true, mashup_markup_minor: s?.mashup_markup_minor ?? 100 };
  const out: any = { checker: { available: false, items: [] as any[], reason: '' }, afa: { available: false, priceMinor: 0, regions: REGIONS, reason: '' }, bills: { electricity: false, water: false, feeMinor: cfg.bills_fee_minor, reason: '' } };
  out.mashup = { available: false, items: [] as any[], reason: '', markupMinor: cfg.mashup_markup_minor };
  if (!cfg.mashup_enabled) out.mashup.reason = 'MTN MashUp is switched off right now.';
  else {
    const ms = await supplierFor('mashup');
    if (!ms) out.mashup.reason = 'MTN MashUp is being connected. Please check back soon.';
    else {
      const mc = await mashupCatalogFor(ms.adapter);
      if (!mc.ok) out.mashup.reason = mc.message.includes('not switched on') ? 'MTN MashUp is being connected. Please check back soon.' : 'MTN MashUp is not reachable right now. Please try again in a few minutes.';
      else if (!mc.open) out.mashup.reason = 'MTN MashUp is closed for a short while. Please try again later.';
      else { out.mashup.items = mc.packages.map((p: any) => ({ ...p, costMinor: p.priceMinor, priceMinor: p.priceMinor + cfg.mashup_markup_minor })); out.mashup.available = out.mashup.items.length > 0; if (!out.mashup.available) out.mashup.reason = 'No MashUp packages are on sale right now.'; }
    }
  }
  if (!cfg.bills_enabled) out.bills.reason = 'Bill payments are switched off right now.';
  else {
    const bs = await supplierFor('electricity');
    if (!bs) out.bills.reason = 'Bill payments are being connected. Please check back soon.';
    else {
      const bc = await catalogFor(bs.adapter);
      if (!bc.ok) out.bills.reason = 'Bill payments are not reachable right now. Please try again in a few minutes.';
      else { out.bills.electricity = !!bc.electricityOn; out.bills.water = !!bc.waterOn; if (!bc.electricityOn && !bc.waterOn) { out.bills.reason = 'Bill payments are not available right now.'; out.bills.seen = (bc as any).seen ?? []; } }
    }
  }
  for (const kind of ['checker', 'afa'] as Kind[]) {
    const enabled = kind === 'checker' ? cfg.checker_enabled : cfg.afa_enabled;
    if (!enabled) { out[kind].reason = 'This service is switched off right now.'; continue; }
    const sup = await supplierFor(kind);
    if (!sup) { out[kind].reason = 'This service is being connected. Please check back soon.'; continue; }
    const cat = await catalogFor(sup.adapter);
    if (!cat.ok) { out[kind].reason = 'This service is not reachable right now. Please try again in a few minutes.'; continue; }
    if (kind === 'checker') {
      out.checker.items = cat.checkers.filter((c: any) => c.inStock).map((c: any) => ({ id: c.id, name: c.name, priceMinor: c.costMinor + cfg.checker_markup_minor, costMinor: c.costMinor, stock: c.stock ?? null }));
      out.checker.available = cat.checkersOn && out.checker.items.length > 0;
      if (!out.checker.available) out.checker.reason = 'Result checkers are out of stock right now.';
    } else {
      out.afa.available = cat.afaOn && cat.afaCostMinor !== null;
      out.afa.priceMinor = (cat.afaCostMinor ?? 0) + cfg.afa_markup_minor; out.afa.costMinor = cat.afaCostMinor ?? 0;
      if (!out.afa.available) out.afa.reason = 'AFA registration is not available right now.';
    }
  }
  onSale = { mashup: !!out.mashup.available, checker: !!out.checker.available }; onSaleAt = Date.now();
  return out;
}
export const publicCatalog = async () => {
  const c = await servicesCatalog();
  return { checker: { available: c.checker.available, reason: c.checker.reason, items: c.checker.items.map((i: any) => ({ id: i.id, name: i.name, priceMinor: i.priceMinor })) }, afa: { available: c.afa.available, reason: c.afa.reason, priceMinor: c.afa.priceMinor, regions: REGIONS }, bills: { electricity: c.bills.electricity, water: c.bills.water, feeMinor: c.bills.feeMinor, reason: c.bills.reason }, mashup: { available: c.mashup.available, reason: c.mashup.reason, items: c.mashup.items.map((i: any) => ({ comboCost: i.comboCost, title: i.title, mb: i.mb, onnetMins: i.onnetMins, offnetMins: i.offnetMins, sms: i.sms, validityDays: i.validityDays, priceMinor: i.priceMinor })) } };
};

/** Refused before any money moves when the supplier has fewer cards than asked. */
export function enoughCards(item: any, quantity: number) { if (typeof item.stock === 'number' && item.stock < quantity) throw new HttpError(409, `Only ${item.stock} left. Choose ${item.stock} or fewer.`, 'low_stock'); }

async function refundOnce(db: Queryable, o: any, adminId: number | null) {
  const cur = await one<any>('SELECT * FROM service_orders WHERE id = $1 FOR UPDATE', [o.id], db);
  if (!cur || cur.refunded) return false;
  if (!cur.user_id) {
    // A visitor who paid on a store link: the money goes back to their MoMo or card (see refundGuestPayment), not to a wallet.
    await db.query('UPDATE service_orders SET refund_pending = true, updated_at = now() WHERE id = $1', [cur.id]);
    return true;
  }
  await lockWallet(db, Number(cur.user_id));
  await db.query(`INSERT INTO wallet_ledger (user_id, type, amount_minor, service_order_id, note, created_by) VALUES ($1,'refund',$2,$3,$4,$5)`, [cur.user_id, cur.price_minor, cur.id, `Refund for ${cur.title} ${cur.reference}`, adminId]);
  await db.query('UPDATE service_orders SET refunded = true, updated_at = now() WHERE id = $1', [cur.id]);
  return true;
}

export async function settle(orderId: number, r: ServiceBuy | { outcome: 'success' | 'failed' | 'pending' | 'unknown'; message: string; items?: any[]; supplierReference?: string | null; costMinor?: number | null; lowBalance?: boolean }) {
  const res: any = r;
  await tx(async (db) => {
    const o = await one<any>('SELECT * FROM service_orders WHERE id = $1 FOR UPDATE', [orderId], db);
    if (!o || ['delivered', 'failed'].includes(o.status)) return;
    if (res.outcome === 'success') {
      await creditStoreProfit(db, o);
      await db.query(`UPDATE service_orders SET pending_input = NULL WHERE id = $1`, [o.id]);
      await db.query(`UPDATE service_orders SET status = 'delivered', result = $2, supplier_reference = COALESCE($3, supplier_reference), cost_minor = COALESCE($4, cost_minor), note = $5, updated_at = now() WHERE id = $1`, [o.id, res.items || res.token ? { items: res.items ?? null, token: res.token ?? null } : null, res.supplierReference ?? null, res.costMinor ?? null, res.message]);
      if (o.user_id) await notify({ userId: Number(o.user_id), orderId: null, type: 'service_delivered', title: `${o.title} ready`, body: o.kind === 'mashup' ? `Your MTN MashUp package for ${o.input?.phone} (order ${o.reference}) was delivered.` : o.kind === 'electricity' ? `Your ECG token for order ${o.reference} is ready. Open the order to see it.` : o.kind === 'water' ? `Your Ghana Water payment ${o.reference} went through.` : o.kind === 'checker' ? `Your ${o.title} PIN is ready. Open order ${o.reference} to see it.` : `Your AFA registration ${o.reference} was confirmed by MTN.` }, db);
    } else if (res.outcome === 'failed') {
      await db.query(`UPDATE service_orders SET status = 'failed', note = $2, pending_input = NULL, updated_at = now() WHERE id = $1`, [o.id, res.message]);
      await refundOnce(db, o, null);
      if (o.user_id) await notify({ userId: Number(o.user_id), orderId: null, type: 'service_failed', title: `${o.title} failed`, body: `${o.reference} did not go through. ${formatGhs(Number(o.price_minor))} was returned to your wallet.` }, db);
    } else if (res.outcome === 'pending') {
      await db.query(`UPDATE service_orders SET status = 'sending', supplier_reference = COALESCE($2, supplier_reference), cost_minor = COALESCE($3, cost_minor), note = $4, updated_at = now() WHERE id = $1`, [o.id, res.supplierReference ?? null, res.costMinor ?? null, res.message]);
    } else {
      await db.query(`UPDATE service_orders SET status = 'unverified', note = $2, supplier_reference = COALESCE(supplier_reference, $3), updated_at = now() WHERE id = $1`, [o.id, res.message, res.supplierReference ?? null]);
    }
  });
  if (res.outcome === 'failed') await refundGuestPayment(orderId).catch((e) => log.warn('guest refund failed', { orderId, err: e }));
  if (res.outcome === 'unknown') alertAdmins('Service order needs checking', `A paid order is Reviewing: ${res.message}. Open Admin → Services to check it.`).catch(() => {});
  if (res.outcome === 'failed' && res.lowBalance) alertAdmins('Supplier wallet is empty', 'A checker or AFA order failed because the supplier wallet is empty. Top it up.').catch(() => {});
}

async function create(userId: number, kind: Kind, title: string, quantity: number, priceMinor: number, input: Record<string, unknown>, supplierId: number) {
  const reference = `SV${humanCode(8)}`;
  return tx(async (db) => {
    const bal = await lockWallet(db, userId);
    if (bal < priceMinor) throw insufficient(bal, priceMinor);
    const o = await one<any>(`INSERT INTO service_orders (reference, user_id, kind, title, quantity, price_minor, input, supplier_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`, [reference, userId, kind, title, quantity, priceMinor, input, supplierId], db);
    await db.query(`INSERT INTO wallet_ledger (user_id, type, amount_minor, service_order_id, note) VALUES ($1,'purchase',$2,$3,$4)`, [userId, -priceMinor, o.id, `Payment for ${title} ${reference}`]);
    return o;
  });
}

export async function buyChecker(userId: number, email: string | null, b: { checkerId: string; quantity: number; phone?: string | null }) {
  const cat = await servicesCatalog();
  if (!cat.checker.available) throw new HttpError(503, cat.checker.reason || 'Result checkers are not available right now', 'service_off');
  const item = cat.checker.items.find((i: any) => i.id === b.checkerId);
  if (!item) throw notFound('That checker is not on sale right now');
  enoughCards(item, b.quantity);
  const sup = (await supplierFor('checker'))!; const me = await one<any>('SELECT phone FROM users WHERE id = $1', [userId]);
  const o = await create(userId, 'checker', item.name, b.quantity, item.priceMinor * b.quantity, { checker_id: item.id, phone: b.phone ?? null }, sup.id);
  const r = await buyCheckerFrom(sup.adapter, o.reference, { checkerId: item.id, quantity: b.quantity, phone: b.phone ?? null, accountPhone: me?.phone ?? null, email });
  await settle(Number(o.id), r);
  return viewFor(userId, o.reference);
}

export async function registerAfa(userId: number, b: { fullName: string; phone: string; idNumber: string; dob: string; region: string; town: string; occupation: string }) {
  const cat = await servicesCatalog();
  if (!cat.afa.available) throw new HttpError(503, cat.afa.reason || 'AFA registration is not available right now', 'service_off');
  const sup = (await supplierFor('afa'))!;
  const o = await create(userId, 'afa', 'MTN AFA registration', 1, cat.afa.priceMinor, { full_name: b.fullName, phone: b.phone, region: b.region, town: b.town, id_last4: b.idNumber.slice(-4) }, sup.id);
  const r = await datasikaAfaRegister(sup.adapter, o.reference, b);
  await settle(Number(o.id), r);
  return viewFor(userId, o.reference);
}

async function billCfg(kind: 'electricity' | 'water') {
  const cat = await servicesCatalog();
  if (!cat.bills[kind]) throw new HttpError(503, cat.bills.reason || 'This bill cannot be paid right now', 'service_off');
  const sup = (await supplierFor(kind))!;
  return { feeMinor: Number(cat.bills.feeMinor), sup };
}
function amountOk(n: number) { if (!Number.isInteger(n) || n < 100 || n > 500000) throw new HttpError(400, 'Amount must be between GHS 1 and GHS 5,000', 'bad_amount'); }
export async function ecgMeters(phone: string) { const { sup } = await billCfg('electricity'); return datasikaEcgMeters(sup.adapter, phone); }
export async function waterVerify(meter: string, phone: string) { const { sup } = await billCfg('water'); return datasikaWaterVerify(sup.adapter, meter, phone); }
export async function payEcg(userId: number, b: { phone: string; meter: string; amountMinor: number }) {
  amountOk(b.amountMinor);
  const { feeMinor, sup } = await billCfg('electricity');
  const o = await create(userId, 'electricity', 'ECG electricity', 1, b.amountMinor + feeMinor, { phone: b.phone, meter: b.meter, amount_minor: b.amountMinor, fee_minor: feeMinor }, sup.id);
  await settle(Number(o.id), await datasikaPayEcg(sup.adapter, o.reference, b));
  return viewFor(userId, o.reference);
}
export async function payWater(userId: number, b: { phone: string; meter: string; sessionId: string; amountMinor: number; accountName?: string | null }) {
  amountOk(b.amountMinor);
  const { feeMinor, sup } = await billCfg('water');
  const o = await create(userId, 'water', 'Ghana Water bill', 1, b.amountMinor + feeMinor, { phone: b.phone, meter: b.meter, amount_minor: b.amountMinor, fee_minor: feeMinor, account_name: b.accountName ?? null }, sup.id);
  await settle(Number(o.id), await datasikaPayWater(sup.adapter, o.reference, b));
  return viewFor(userId, o.reference);
}

export async function buyMashup(userId: number, b: { comboCost: number; phone: string }) {
  const cat = await servicesCatalog();
  if (!cat.mashup.available) throw new HttpError(503, cat.mashup.reason || 'MTN MashUp is not available right now', 'service_off');
  const item = cat.mashup.items.find((i: any) => i.comboCost === b.comboCost);
  if (!item) throw notFound('That MashUp package is not on sale right now');
  const sup = (await supplierFor('mashup'))!;
  const o = await create(userId, 'mashup', item.title, 1, item.priceMinor, { phone: b.phone, combo_cost: item.comboCost, mb: item.mb, onnet_mins: item.onnetMins, offnet_mins: item.offnetMins, sms: item.sms, validity_days: item.validityDays }, sup.id);
  await settle(Number(o.id), await datamartMashupBuy(sup.adapter, o.reference, { phone: b.phone, comboCost: item.comboCost }));
  return viewFor(userId, o.reference);
}

const LABEL: Record<string, string> = { awaiting_payment: 'Waiting for payment', payment_failed: 'Not paid', sending: 'Sending', delivered: 'Delivered', failed: 'Failed', unverified: 'Reviewing' };
export function present(o: any) {
  return { guest: !o.user_id, reference: o.reference, kind: o.kind, title: o.title, quantity: o.quantity, priceMinor: Number(o.price_minor), status: o.status, statusLabel: LABEL[o.status], refunded: !!o.refunded, createdAt: o.created_at, updatedAt: o.updated_at,
    items: o.status === 'delivered' ? o.result?.items ?? null : null,
    token: o.status === 'delivered' ? o.result?.token ?? null : null,
    detail: o.kind === 'mashup' ? { phone: o.input?.phone ?? null, mb: o.input?.mb ?? null, onnetMins: o.input?.onnet_mins ?? null, offnetMins: o.input?.offnet_mins ?? null, sms: o.input?.sms ?? null, validityDays: o.input?.validity_days ?? null } : o.kind === 'afa' ? { phone: o.input?.phone, name: o.input?.full_name } : o.kind === 'electricity' || o.kind === 'water' ? { phone: o.input?.phone ?? null, meter: o.input?.meter ?? null, name: o.input?.account_name ?? null, amountMinor: o.input?.amount_minor ?? null } : { phone: o.input?.phone ?? null },
    message: o.kind === 'electricity' && o.status === 'delivered' && !o.result?.token ? 'Paid. The token is still coming from ECG. It will show here and be texted to the phone.' : o.status === 'awaiting_payment' ? 'We are waiting for your payment. If you have already paid, this page updates by itself.' : o.status === 'payment_failed' ? 'The payment was not completed, so nothing was charged. You can try again.' : o.status === 'failed' ? (!o.user_id ? (o.refunded ? 'It did not go through. Your payment is being returned to your Mobile Money or card.' : 'It did not go through. Your payment will be returned to you. We are on it.') : o.refunded ? 'It did not go through. Your money is back in your wallet.' : 'It did not go through.') : o.status === 'unverified' ? 'We are checking this with the supplier. You will be told as soon as it is confirmed, or your money is returned.' : o.status === 'sending' ? 'Sending now. This page updates by itself.' : null };
}
export async function viewFor(userId: number, reference: string) {
  const o = await one<any>('SELECT * FROM service_orders WHERE reference = $1 AND user_id = $2', [reference.toUpperCase(), userId]);
  if (!o) throw notFound('Order not found');
  return present(o);
}
export async function myServiceOrders(userId: number) {
  return (await q('SELECT * FROM service_orders WHERE user_id = $1 ORDER BY id DESC LIMIT 50', [userId])).map(present);
}

/** Every minute: ask the supplier about AFA registrations still being processed. */
export async function pollServiceOrders() {
  const open = await q<any>(`SELECT o.*, s.adapter FROM service_orders o JOIN suppliers s ON s.id = o.supplier_id WHERE o.status = 'sending' AND o.supplier_reference IS NOT NULL AND o.updated_at < now() - interval '50 seconds' ORDER BY o.id LIMIT 30`);
  for (const o of open) {
    try {
      const r: any = await askStatus(o);
      if (r.outcome === 'success' || r.outcome === 'failed') await settle(Number(o.id), r);
      else await q('UPDATE service_orders SET updated_at = now() WHERE id = $1', [o.id]);
    } catch (e) { log.warn('service poll failed', { ref: o.reference, err: e }); }
  }
  // ECG sometimes pays before the token is issued: the token follows on the status call. Keep asking for up to 2 hours.
  const noToken = await q<any>(`SELECT o.*, s.adapter FROM service_orders o JOIN suppliers s ON s.id = o.supplier_id WHERE o.kind = 'electricity' AND o.status = 'delivered' AND o.supplier_reference IS NOT NULL AND (o.result IS NULL OR o.result->>'token' IS NULL) AND o.created_at > now() - interval '2 hours' AND o.updated_at < now() - interval '50 seconds' ORDER BY o.id LIMIT 20`);
  for (const o of noToken) {
    try {
      const r = await datasikaServiceStatus(o.adapter, o.supplier_reference);
      if (r.token) { await q(`UPDATE service_orders SET result = $2, updated_at = now() WHERE id = $1`, [o.id, { items: null, token: r.token }]); if (o.user_id) await notify({ userId: Number(o.user_id), orderId: null, type: 'service_delivered', title: 'ECG token ready', body: `Your ECG token for order ${o.reference} is ready. Open the order to see it.` }); }
      else await q('UPDATE service_orders SET updated_at = now() WHERE id = $1', [o.id]);
    } catch (e) { log.warn('token poll failed', { ref: o.reference, err: e }); }
  }
  // A checker/AFA order that never got an answer at all and is older than 10 minutes becomes Reviewing.
  await q(`UPDATE service_orders SET status = 'unverified', note = COALESCE(note, 'No supplier answer recorded'), updated_at = now() WHERE status = 'sending' AND supplier_reference IS NULL AND updated_at < now() - interval '10 minutes'`);
  // Visitors whose refund could not be sent the first time: try again (at most every 10 minutes).
  const owed = await q<any>(`SELECT id FROM service_orders WHERE refund_pending AND NOT refunded AND user_id IS NULL AND updated_at < now() - interval '10 minutes' ORDER BY id LIMIT 10`);
  for (const o of owed) await refundGuestPayment(Number(o.id)).catch((e) => log.warn('guest refund retry failed', { id: o.id, err: e }));
}

// ---------- Admin ----------
export async function adminServiceOrders() {
  const rows = await q<any>(`SELECT o.*, u.full_name, u.email, s.name AS supplier_name, (SELECT store_name FROM agents WHERE id = o.store_agent_id) AS store_name FROM service_orders o LEFT JOIN users u ON u.id = o.user_id LEFT JOIN suppliers s ON s.id = o.supplier_id ORDER BY (o.status IN ('unverified','sending')) DESC, o.id DESC LIMIT 200`);
  return rows.map((o) => ({ ...present(o), id: Number(o.id), customer: o.full_name ?? (o.guest_phone ? `Guest ${o.guest_phone}` : 'Guest'), store: o.store_name ?? null, markupMinor: Number(o.markup_minor ?? 0), email: o.email ?? o.guest_email, supplier: o.supplier_name, supplierReference: o.supplier_reference, note: o.note, input: o.input, costMinor: o.cost_minor === null ? null : Number(o.cost_minor), items: o.result?.items ?? null }));
}
export async function adminServiceAction(ctx: any, id: number, action: 'check' | 'refund' | 'delivered', note: string | null) {
  const o = await one<any>('SELECT o.*, s.adapter FROM service_orders o LEFT JOIN suppliers s ON s.id = o.supplier_id WHERE o.id = $1', [id]);
  if (!o) throw notFound('Order not found');
  if (action === 'check') {
    if (!o.supplier_reference || !o.adapter) throw conflict('There is no supplier reference to check. Ask the supplier with Report to supplier, then refund or mark delivered.');
    await settle(id, await askStatus(o));
  } else if (action === 'refund') {
    if (o.status === 'delivered') throw conflict('This order was delivered');
    if (o.refunded) throw conflict('Already refunded');
    await tx(async (db) => { await db.query(`UPDATE service_orders SET status = 'failed', note = $2, pending_input = NULL, updated_at = now() WHERE id = $1`, [id, note || 'Refunded by admin']); await refundOnce(db, o, ctx.user.id); });
    await refundGuestPayment(id);
  } else {
    if (o.status === 'failed' && o.refunded) throw conflict('This order was already refunded');
    await tx(async (db) => {
      const cur = await one<any>('SELECT * FROM service_orders WHERE id = $1 FOR UPDATE', [id], db);
      if (cur && cur.status !== 'delivered') await creditStoreProfit(db, cur);
      await db.query(`UPDATE service_orders SET status = 'delivered', note = $2, pending_input = NULL, updated_at = now() WHERE id = $1`, [id, note || 'Confirmed by admin']);
    });
  }
  await audit(ctx, `service_order.${action}`, 'service_order', id, { status: o.status }, { note });
  return { ok: true };
}


// ---------- Store-link orders: the store owner's profit, and refunds to the visitor ----------
/** Credits the store's own markup, once, in the same transaction that marks the order delivered. */
export async function creditStoreProfit(db: Queryable, o: any) {
  const markup = Number(o.markup_minor ?? 0);
  if (!o.store_agent_id || markup <= 0) return;
  await db.query(`INSERT INTO agent_ledger (agent_id, type, amount_minor, note, ref) VALUES ($1,'service_profit',$2,$3,$4) ON CONFLICT DO NOTHING`,
    [o.store_agent_id, markup, `Profit on ${o.title} ${o.reference}`, `svcprofit-${o.id}`]);
}

/** Sends a failed store-link order's payment back to the visitor through the payment provider, once. */
export async function refundGuestPayment(orderId: number) {
  const o = await one<any>('SELECT * FROM service_orders WHERE id = $1', [orderId]);
  if (!o || o.user_id || o.refunded || !o.refund_pending) return false;
  const pay = await one<any>(`SELECT * FROM service_payments WHERE service_order_id = $1 AND status = 'success' ORDER BY id LIMIT 1`, [orderId]);
  if ((await getSetting('policies')).refund_by_hand) {
    // The owner sends refunds himself: tell him once, with what he needs. Paystack sends nothing.
    await q(`UPDATE service_orders SET refund_pending = false, note = $2, updated_at = now() WHERE id = $1`, [orderId, `Refund to send by hand: GHS ${(Number(pay?.amount_minor ?? o.price_minor) / 100).toFixed(2)}`]);
    alertAdmins('Refund to send by hand', `${o.title} ${o.reference} failed. Send GHS ${(Number(pay?.amount_minor ?? o.price_minor) / 100).toFixed(2)} back by Mobile Money.${o.guest_phone ? ` Contact: ${o.guest_phone}.` : ''}`).catch(() => {});
    return false;
  }
  const provider = paymentProvider();
  if (!pay || !provider) { alertAdmins('Refund needed', `Order ${o.reference} failed and the payment could not be refunded automatically. Refund it from the payment provider.`).catch(() => {}); return false; }
  if (pay.provider_refund_id) { await q('UPDATE service_orders SET refunded = true, updated_at = now() WHERE id = $1 AND NOT refunded', [orderId]); return true; }
  const r = await provider.refund(pay.reference, Number(pay.amount_minor), `Refund for ${o.title} ${o.reference}`);
  if (!r.ok) { alertAdmins('Refund could not be sent', `Order ${o.reference}: ${r.message}. The system will try again; if it keeps failing, refund it from the payment provider.`).catch(() => {}); await q('UPDATE service_orders SET updated_at = now() WHERE id = $1', [orderId]); return false; }
  await q('UPDATE service_payments SET provider_refund_id = $2, updated_at = now() WHERE id = $1', [pay.id, r.refundId ?? 'requested']);
  await q('UPDATE service_orders SET refunded = true, updated_at = now() WHERE id = $1', [orderId]);
  return true;
}
