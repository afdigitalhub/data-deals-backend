// "Send from a supplier": the owner places orders by hand through any connected supplier, like ordering for someone.
// The cost is taken from that supplier's own wallet (the money already deposited there). No customer payment is taken.
// Each number becomes a real order so it is tracked, status-checked and shown in the order list like any other,
// but it is marked as a test order so it never counts as a sale in the money reports.
import { one, q, tx } from '../db/pool.js';
import { accessToken, humanCode, sha256 } from '../lib/crypto.js';
import { formatGhs, noEmailFor, normalizeGhPhone } from '../lib/util.js';
import { HttpError, type Ctx } from '../http/core.js';
import { DB_EXPRESS, DH_INSTANT, adapterFor, isAdapterReady, type DeliveryRequest, type DeliveryResult } from '../suppliers/adapters.js';
import { addEvent, applyDeliveryResult, openOrderForNumber, transition } from './orders.js';
import { audit } from './audit.js';
import { lineOf } from './express.js';

export const ADMIN_SEND_MAX = 30;
const sellsInstant = (adapter: unknown) => /^datahub(:|$)/.test(String(adapter));
const sellsExpress = (adapter: unknown) => /^(databosshub|myztadata)(:|$)/.test(String(adapter));

export interface AdminSendInput { supplierId: number; productId: number; phones: string[]; batchKey: string; note?: string | null; confirm: boolean }

function requestFor(product: any, recipient: string, requestId: string): DeliveryRequest {
  // Product codes belong to whichever supplier the bundle is normally routed to, so they are not reused here:
  // the supplier is told the bundle size (GB) and each adapter turns that into its own plan.
  // MTN Express and MTN Instant are the exceptions: their codes only mean something at their own suppliers (checked before sending).
  return { requestId, kind: 'data', network: product.network_code, recipient, productCode: ({ express: DB_EXPRESS, instant: DH_INSTANT } as const)[lineOf(product)!] ?? null, faceValueMinor: null, dataMb: product.data_mb ?? null };
}

/** Checks everything BEFORE anything is sent. Returns the clean list of numbers, the supplier and the bundle. */
export async function previewAdminSend(input: Pick<AdminSendInput, 'supplierId' | 'productId' | 'phones'>) {
  const supplier = await one('SELECT * FROM suppliers WHERE id = $1', [input.supplierId]);
  if (!supplier) throw new HttpError(404, 'That supplier does not exist', 'not_found');
  const adapter = adapterFor(supplier.adapter);
  if (!adapter?.automated) throw new HttpError(400, 'Choose a connected supplier API. Manual delivery is done from the hold list.', 'bad_request');
  if (!isAdapterReady(supplier.adapter)) throw new HttpError(409, `${supplier.name} is not connected yet: its API key is missing in Render.`, 'supplier_not_ready');
  const product = await one('SELECT * FROM products WHERE id = $1', [input.productId]);
  if (!product || product.kind !== 'data') throw new HttpError(400, 'Choose a data bundle', 'bad_request');
  if (!product.data_mb) throw new HttpError(400, 'That bundle has no data size set', 'bad_request');
  if (lineOf(product) === 'instant' && !sellsInstant(supplier.adapter)) throw new HttpError(400, 'MTN Instant can only be sent through Datahub', 'unsupported');
  if (lineOf(product) === 'express' && !sellsExpress(supplier.adapter)) throw new HttpError(400, 'MTN Express can only be sent through DataBossHub or MyZtaData', 'unsupported');

  const phones: string[] = []; const bad: string[] = [];
  for (const raw of input.phones) {
    const p = normalizeGhPhone(raw);
    if (!p) { if (String(raw).trim()) bad.push(String(raw).trim()); continue; }
    if (!phones.includes(p)) phones.push(p);
  }
  if (bad.length) throw new HttpError(400, `These are not valid Ghana numbers: ${bad.slice(0, 5).join(', ')}${bad.length > 5 ? '…' : ''}`, 'bad_phone');
  if (!phones.length) throw new HttpError(400, 'Enter at least one phone number', 'bad_request');
  if (phones.length > ADMIN_SEND_MAX) throw new HttpError(400, `You can send up to ${ADMIN_SEND_MAX} numbers at a time`, 'too_many');
  const busyRows: { phone: string; reference: string }[] = [];
  for (const ph of phones) { const b = await openOrderForNumber(ph); if (b) busyRows.push({ phone: ph, reference: b.reference }); }
  if (busyRows.length) throw new HttpError(409, `Still being delivered, wait for these first: ${busyRows.slice(0, 5).map((r) => `${r.phone} (${r.reference})`).join(', ')}`, 'number_busy');
  const why = adapter.unsupported?.(requestFor(product, phones[0]!, 'preview'));
  if (why) throw new HttpError(400, `${supplier.name} cannot send this bundle: ${why}`, 'unsupported');

  const balance = supplier.balance_minor === null || supplier.balance_minor === undefined ? null : Number(supplier.balance_minor);
  const costEach = product.cost_minor === null || product.cost_minor === undefined ? null : Number(product.cost_minor);
  const totalCost = costEach === null ? null : costEach * phones.length;
  return { supplier, product, phones, balanceMinor: balance, costEachMinor: costEach, totalCostMinor: totalCost,
    lowBalance: balance !== null && totalCost !== null && balance < totalCost };
}

export async function adminSend(ctx: Ctx, input: AdminSendInput) {
  const pv = await previewAdminSend(input);
  if (!input.confirm) return { preview: true as const, supplier: pv.supplier.name, product: pv.product.name, phones: pv.phones, costEachMinor: pv.costEachMinor, totalCostMinor: pv.totalCostMinor, balanceMinor: pv.balanceMinor, lowBalance: pv.lowBalance };
  if (pv.lowBalance) throw new HttpError(409, `${pv.supplier.name} balance (${formatGhs(pv.balanceMinor!)}) is lower than the cost (${formatGhs(pv.totalCostMinor!)}). Top up there first.`, 'low_balance');

  const adapter = adapterFor(pv.supplier.adapter)!;
  const results: { phone: string; reference: string | null; ok: boolean; message: string }[] = [];
  const actor = { type: 'admin' as const, userId: ctx.user!.id };
  for (let i = 0; i < pv.phones.length; i++) {
    const phone = pv.phones[i]!;
    const key = `adminsend:${input.batchKey}:${pv.supplier.id}:${pv.product.id}:${phone}`;
    const dup = await one('SELECT reference, status FROM orders WHERE idempotency_key = $1', [key]);
    if (dup) { results.push({ phone, reference: dup.reference, ok: true, message: 'Already sent in this batch (not sent twice)' }); continue; }
    try {
      const plan = await tx(async (db) => {
        const reference = `AIG${humanCode(7)}`;
        const cost = pv.costEachMinor ?? 0;
        const snapshot = { name: pv.product.name, kind: 'data', network: pv.product.network_code, data_mb: pv.product.data_mb, validity_label: pv.product.validity_label, category: pv.product.category, admin_placed: true, admin_user_id: ctx.user!.id };
        const price = Math.max(1, Number(pv.product.price_minor) || cost || 1);
        const o = await one(`INSERT INTO orders (reference, idempotency_key, access_token_hash, user_id, contact_email, contact_phone, recipient_phone, network_code, product_id, kind,
            product_snapshot, face_value_minor, price_minor, fee_minor, total_minor, expected_cost_minor, currency, is_test, client_ip)
          VALUES ($1,$2,$3,NULL,$4,$5,$5,$6,$7,'data',$8,NULL,$9,0,$9,$10,'GHS',true,$11) RETURNING *`,
          [reference, key, sha256(accessToken('order', reference)), noEmailFor(phone), phone, pv.product.network_code, pv.product.id, snapshot, price, pv.costEachMinor, ctx.ip], db);
        await addEvent(db, o.id, 'created', `Placed by the owner from the dashboard through ${pv.supplier.name}: ${pv.product.name} to ${phone}`, actor, { admin_send: true, note: input.note ?? null });
        await transition(db, o, 'paid', actor, 'payment_confirmed', `Paid from the owner's ${pv.supplier.name} wallet (no customer payment)`, { source: 'supplier_wallet' }, "paid_at = now(), payment_source = 'wallet'");
        const requestId = `${reference}-A1`;
        const attempt = await one(`INSERT INTO delivery_attempts (order_id, attempt_no, supplier_id, request_id, request_summary) VALUES ($1,1,$2,$3,$4) RETURNING id`,
          [o.id, pv.supplier.id, requestId, { kind: 'data', network: pv.product.network_code, recipient: phone, admin_send: true }], db);
        await transition(db, o, 'processing', actor, 'delivery_requested', `Delivery request ${requestId} sent to ${pv.supplier.name}`, { route: 'admin' }, "fulfilment_mode = 'auto', supplier_id = $4, route_supplier_id = $4, route_source = 'admin'", [pv.supplier.id]);
        return { attemptId: Number(attempt!.id), reference, req: requestFor(pv.product, phone, requestId) };
      });
      let result: DeliveryResult;
      try { result = await adapter.deliver(plan.req); }
      catch (e) { result = { outcome: 'unknown', message: e instanceof Error ? e.message : 'supplier error' }; }
      await applyDeliveryResult(plan.attemptId, result);
      const word = result.outcome === 'success' ? 'Delivered' : result.outcome === 'pending' ? 'Sent. The supplier is still delivering' : result.outcome === 'failed' ? `Not delivered: ${result.message || 'the supplier refused it'}` : 'Result unknown. Check this order before sending again';
      results.push({ phone, reference: plan.reference, ok: result.outcome === 'success' || result.outcome === 'pending', message: word });
    } catch (e) {
      results.push({ phone, reference: null, ok: false, message: e instanceof HttpError ? e.message : 'Could not start this one' });
    }
  }
  await audit(ctx, 'order.admin_send', 'supplier', String(pv.supplier.id), null, { product: pv.product.name, count: pv.phones.length, ok: results.filter((r) => r.ok).length, note: input.note ?? null });
  return { preview: false as const, supplier: pv.supplier.name, product: pv.product.name, results, ok: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length };
}

/** Everything the page needs: connected suppliers with balances, and the live data bundles. */
export async function adminSendOptions() {
  const sups = (await q('SELECT * FROM suppliers ORDER BY id')).filter((s) => adapterFor(s.adapter)?.automated && isAdapterReady(s.adapter))
    .map((s) => ({ id: Number(s.id), name: s.name as string, express: sellsExpress(s.adapter), instant: sellsInstant(s.adapter), isEnabled: !!s.is_enabled, balanceMinor: s.balance_minor === null ? null : Number(s.balance_minor) }));
  const prods = (await q(`SELECT id, network_code, name, category, supplier_product_code, data_mb, cost_minor, price_minor, status FROM products WHERE kind = 'data' AND data_mb IS NOT NULL AND status <> 'draft' ORDER BY network_code, data_mb`))
    .map((p) => ({ id: Number(p.id), network: p.network_code as string, name: p.name as string, express: lineOf(p) === 'express', instant: lineOf(p) === 'instant', gb: Number(p.data_mb) / 1024, costMinor: p.cost_minor === null ? null : Number(p.cost_minor), status: p.status }));
  const recent = (await q(`SELECT o.reference, o.recipient_phone, o.status, o.created_at, o.delivered_at, o.product_snapshot->>'name' AS product, s.name AS supplier
      FROM orders o LEFT JOIN suppliers s ON s.id = o.supplier_id
      WHERE o.is_test AND o.user_id IS NULL AND o.product_snapshot->>'admin_placed' = 'true' ORDER BY o.id DESC LIMIT 12`))
    .map((o) => ({ reference: o.reference as string, phone: o.recipient_phone as string, status: o.status as string, product: o.product as string | null, supplier: o.supplier as string | null,
      sentAt: o.created_at as string, deliveredAt: (o.delivered_at as string | null) ?? null,
      minutes: o.delivered_at ? Math.max(0, Math.round((new Date(o.delivered_at).getTime() - new Date(o.created_at).getTime()) / 60000)) : null }));
  return { suppliers: sups, products: prods, recent };
}
