// Stage 4 admin power: supplier routing, hold list, order control, cancellations and refunds, messages,
// saved contacts, uploaded images, two-step login. Every change is audited.
import { REPEAT } from '../services/repeats.js';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { one, q, tx } from '../db/pool.js';
import { log } from '../lib/log.js';
import { alertAdmins } from '../services/notify.js';
import { writeBackup } from '../services/backup.js';
import { verifyPassword } from '../lib/crypto.js';
import { maskPhone, zId, zText } from '../lib/util.js';
import { HttpError, conflict, forbidden, notFound, type Ctx, type Router } from '../http/core.js';
import { rateLimit } from '../http/security.js';
import { can, requirePerm, requireStaff, requireUser, revokeAllSessions } from '../auth/sessions.js';
import { ADAPTER_TYPES, MAX_API_SUPPLIERS, adapterFor, isAdapterReady, isApiAdapter } from '../suppliers/adapters.js';
import { audit } from '../services/audit.js';
import { adminSend, adminSendOptions } from '../services/adminsend.js';
import { TRANSFER_FEE_MINOR } from '../services/payouts.js';
import { adminCancelOrder, adminSetState, refundByHand, customerCancelOrder } from '../services/orders.js';
import { customerStatus } from '../services/status.js';
import { getSetting, getSettings, putSetting } from '../services/settings.js';
import { queueGuestPush } from '../services/push.js';
import { clearEtaCache } from '../services/eta.js';
import { clearMemo } from '../lib/memo.js';
import { listAudience, previewMessage, sendMessage, smsStatus, zAudience, zMessage } from '../services/messaging.js';
import { isEnforcedRole, newSecret, matchTotp, openSecret, otpauthUri, replaceBackupCodes, sealSecret, verifySecondFactor } from '../services/totp.js';

// ---------- Shared helpers ----------
/** CSV with spreadsheet-formula protection (cells starting with = + - @ are prefixed with a quote). */
export function toCsv(header: string[], rows: unknown[][]): string {
  const cell = (v: unknown) => {
    let s = v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [header, ...rows].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}
function sendCsv(ctx: Ctx, name: string, body: string) {
  ctx.sent = true;
  ctx.res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' });
  ctx.res.end('\uFEFF' + body);
}
const money = (m: number | string | null) => (m === null || m === undefined ? '' : (Number(m) / 100).toFixed(2));
const range = (ctx: Ctx) => {
  const f = ctx.query.get('from'); const t = ctx.query.get('to');
  const from = f && /^\d{4}-\d{2}-\d{2}$/.test(f) ? new Date(`${f}T00:00:00Z`) : new Date(Date.now() - 365 * 86400_000);
  const to = t && /^\d{4}-\d{2}-\d{2}$/.test(t) ? new Date(`${t}T23:59:59.999Z`) : new Date(Date.now() + 60_000);
  return { from, to };
};

function supplierView(s: any) {
  const a = adapterFor(s.adapter);
  const missing = a ? a.missingConfig() : ['Unknown adapter'];
  const type = String(s.adapter).split(':')[0];
  const status = !a?.automated ? 'manual' : a.waiting && missing.length ? 'waiting' : missing.length ? 'not_connected' : s.last_check_ok ? 'connected' : s.last_check_at ? 'check_failed' : 'untested';
  return {
    id: s.id, code: s.code, name: s.name, adapter: s.adapter, type, isEnabled: s.is_enabled, notes: s.notes, status, waiting: a?.waiting ?? null,
    missingConfig: missing, ready: isAdapterReady(s.adapter), api: isApiAdapter(s.adapter),
    lastCheckAt: s.last_check_at, lastCheckOk: s.last_check_ok, lastCheckMessage: s.last_check_message, balanceMinor: s.balance_minor === null ? null : Number(s.balance_minor), balanceCheckedAt: s.balance_checked_at,
    ordersHandled: Number(s.orders_handled ?? 0),
  };
}

// ---------- Hold list ----------
/** Being sent this moment: the website is working on it or is about to. If that takes over 5 minutes something is wrong, so it counts as on hold again. */
const GOING = `o.status IN ('paid','queued') AND EXISTS (SELECT 1 FROM jobs j WHERE j.type = 'fulfil' AND j.payload->>'orderId' = o.id::text
    AND ((j.status = 'pending' AND j.run_at BETWEEN now() - interval '5 minutes' AND now() + interval '5 seconds') OR (j.status = 'running' AND j.locked_at > now() - interval '5 minutes')))`;
const HELD = `(o.status IN ('queued','needs_review') OR (o.status = 'paid' AND o.paid_at < now() - interval '5 minutes')) AND NOT (${GOING})`;
export type HoldReason = 'registering' | 'supplier_check' | 'wallet_empty' | 'waiting_manual' | 'waiting';
function holdReason(o: any): HoldReason {
  if (o.status === 'needs_review') return o.last_event === 'marked_registering' ? 'registering' : o.last_attempt === 'unknown' ? 'supplier_check' : 'registering';
  if (o.last_event === 'delivery_delayed') return 'wallet_empty';
  if (o.fulfilment_mode === 'manual') return 'waiting_manual';
  return 'waiting';
}
export const HOLD_LABEL: Record<HoldReason, string> = {
  registering: 'Reviewing (new number)', supplier_check: 'Supplier result unknown', wallet_empty: 'Supplier wallet empty', waiting_manual: 'Waiting for manual delivery', waiting: 'Waiting to be sent',
};

async function heldOrders(where: string, params: unknown[]) {
  return q(`SELECT o.id, o.reference, o.status, o.network_code, o.recipient_phone, o.product_snapshot->>'name' AS product, o.total_minor, o.paid_at, o.created_at, o.fulfilment_mode,
      o.supplier_id, o.route_supplier_id, s.name AS supplier_name, rs.name AS route_supplier_name, o.is_test, o.payment_source, o.via_store,
      u.full_name AS customer_name, ag.store_name, (SELECT p.provider_reference FROM payments p WHERE p.order_id = o.id ORDER BY (p.status = 'success') DESC, p.id DESC LIMIT 1) AS pay_ref, o.product_snapshot->>'data_mb' AS data_mb,
      (SELECT e.event_type FROM order_events e WHERE e.order_id = o.id ORDER BY e.id DESC LIMIT 1) AS last_event,
      (SELECT a.status FROM delivery_attempts a WHERE a.order_id = o.id ORDER BY a.attempt_no DESC LIMIT 1) AS last_attempt,
      ${REPEAT} AS repeat, NOT EXISTS (SELECT 1 FROM orders d WHERE d.recipient_phone = o.recipient_phone AND d.status = 'successful') AS first_time
    FROM orders o LEFT JOIN suppliers s ON s.id = o.supplier_id LEFT JOIN suppliers rs ON rs.id = o.route_supplier_id
      LEFT JOIN users u ON u.id = o.user_id LEFT JOIN agents ag ON ag.id = o.agent_id AND o.via_store
    WHERE (${HELD}) ${where} ORDER BY o.paid_at DESC NULLS LAST, o.id DESC LIMIT 500`, params);
}

const zRefs = z.array(z.string().trim().toUpperCase().regex(/^[A-Z0-9]{6,20}$/)).min(1, 'Select at least one order').max(100, 'At most 100 orders at a time');
const zBulk = z.object({
  references: zRefs,
  action: z.enum(['delivered', 'failed', 'sending', 'registering', 'send_to', 'cancel']),
  supplier_id: z.number().int().positive().nullable().optional(),
  note: zText(300, 3),
  supplier_checked: z.boolean().optional(),
  confirmation_reference: z.string().trim().max(80).nullable().optional(),
});

export function registerControlRoutes(r: Router) {
  // ---------- Suppliers and routing ----------
  r.get('/api/admin/routing', requirePerm('orders.view'), async () => {
    const rows = await q(`SELECT s.*, (SELECT count(*)::int FROM orders o WHERE o.supplier_id = s.id) AS orders_handled FROM suppliers s ORDER BY s.id`);
    const products = await q(`SELECT id, network_code AS network, name, kind, status, supplier_id, supplier_product_code FROM products WHERE status <> 'draft' OR supplier_id IS NOT NULL ORDER BY network_code, kind, sort_order, id`);
    return {
      routing: await getSetting('routing'),
      suppliers: rows.map(supplierView),
      adapterTypes: ADAPTER_TYPES, maxApi: MAX_API_SUPPLIERS,
      products: products.map((p) => ({ id: Number(p.id), network: p.network, name: p.name, kind: p.kind, status: p.status, supplierId: p.supplier_id, productCode: p.supplier_product_code })),
    };
  });

  r.put('/api/admin/routing', requirePerm('suppliers.manage'), async (ctx) => {
    const ref = z.number().int().positive().nullable();
    const b = z.object({ default_supplier_id: ref, networks: z.object({ MTN: ref, AT: ref, TELECEL: ref }), services: z.object({ AIRTIME: ref, EXPRESS: ref, AFA: ref, CHECKER: ref, BILLS: ref, MASHUP: ref }).default({ AIRTIME: null, EXPRESS: null, AFA: null, CHECKER: null, BILLS: null, MASHUP: null }) }).parse(ctx.body);
    const ids = [b.default_supplier_id, b.networks.MTN, b.networks.AT, b.networks.TELECEL, ...Object.values(b.services)].filter((x): x is number => !!x);
    if (ids.length) {
      const found = await q('SELECT id FROM suppliers WHERE id = ANY($1::int[])', [ids]);
      if (found.length !== new Set(ids).size) throw notFound('Supplier not found');
    }
    const before = await putSetting('routing', b, ctx.user!.id);
    clearEtaCache(); clearMemo('delivery'); clearMemo('eta');
    await audit(ctx, 'routing.update', 'setting', 'routing', before, b);
    return { ok: true, routing: b };
  });

  r.put('/api/admin/routing/products', requirePerm('suppliers.manage'), async (ctx) => {
    const b = z.object({ items: z.array(z.object({ product_id: z.number().int().positive(), supplier_id: z.number().int().positive().nullable() })).min(1).max(500) }).parse(ctx.body);
    await tx(async (db) => {
      for (const it of b.items) {
        const p = await one('SELECT id, supplier_id FROM products WHERE id = $1 FOR UPDATE', [it.product_id], db);
        if (!p) throw notFound('Bundle not found');
        if (it.supplier_id && !(await one('SELECT 1 FROM suppliers WHERE id = $1', [it.supplier_id], db))) throw notFound('Supplier not found');
        if ((p.supplier_id ?? null) === it.supplier_id) continue;
        await db.query('UPDATE products SET supplier_id = $2, updated_by = $3, updated_at = now() WHERE id = $1', [it.product_id, it.supplier_id, ctx.user!.id]);
        await audit(ctx, 'routing.bundle', 'product', it.product_id, { supplier_id: p.supplier_id }, { supplier_id: it.supplier_id }, db);
      }
    });
    return { ok: true };
  });

  r.post('/api/admin/suppliers', requirePerm('suppliers.manage'), async (ctx) => {
    const b = z.object({
      name: zText(60, 2),
      type: z.enum(['datamart', 'remadata', 'datasika', 'databosshub', 'ecube', 'datahub', 'myztadata']),
      env_prefix: z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9_]{1,30}$/, 'Use capital letters, numbers and _ (e.g. DATAMART2)').nullable().optional(),
    }).parse(ctx.body);
    const existing = await q<{ adapter: string }>('SELECT adapter FROM suppliers');
    if (existing.filter((s) => isApiAdapter(s.adapter)).length >= MAX_API_SUPPLIERS) throw conflict(`You can connect up to ${MAX_API_SUPPLIERS} supplier APIs. Remove or reuse one first.`, 'supplier_limit');
    const key = b.env_prefix ? `${b.type}:${b.env_prefix}` : b.type;
    if (existing.some((s) => s.adapter === key)) throw conflict(b.env_prefix ? 'A connection already uses these keys' : 'This supplier is already added. For a second account, give it its own key prefix (e.g. DATAMART2).');
    const code = `${b.type}-${createHash('sha1').update(key + Date.now()).digest('hex').slice(0, 6)}`;
    const row = await one(`INSERT INTO suppliers (code, name, adapter, is_enabled, networks, notes) VALUES ($1,$2,$3,false,ARRAY['MTN','TELECEL','AT'],$4) RETURNING *`,
      [code, b.name, key, b.env_prefix ? `Keys: ${b.env_prefix}_API_KEY (and optional ${b.env_prefix}_API_SECRET) in Render.` : null]);
    await audit(ctx, 'supplier.create', 'supplier', row!.id, null, { name: b.name, adapter: key });
    return { supplier: supplierView(row) };
  });

  // Remove a supplier connection that was never used: switched off, no orders or history, not in routing, no product tied to it.
  r.delete('/api/admin/suppliers/:id', requirePerm('suppliers.manage'), async (ctx) => {
    const id = zId.parse(ctx.params.id);
    const sup = await one('SELECT * FROM suppliers WHERE id = $1', [id]);
    if (!sup) throw notFound('Supplier not found');
    if (!isApiAdapter(sup.adapter)) throw conflict('This built-in connection cannot be removed.');
    if (sup.is_enabled) throw conflict('Switch it off first, then remove it.');
    const routing: any = await getSetting('routing');
    const inRouting = [routing?.default_supplier_id, ...Object.values(routing?.networks ?? {}), ...Object.values(routing?.services ?? {})].some((x) => Number(x) === id);
    if (inRouting) throw conflict('It is still chosen in Supplier routing. Change the routing first.');
    const used = await one(`SELECT (SELECT count(*) FROM products WHERE supplier_id = $1)::int AS p`, [id]);
    if (used && used.p > 0) throw conflict(`${used.p} bundle(s) are still set to send through it. Change them first.`);
    try { await q('DELETE FROM suppliers WHERE id = $1', [id]); }
    catch (e: any) { if (e?.code === '23503') throw conflict('It has orders or history, so it cannot be removed. Leave it switched off instead.'); throw e; }
    await audit(ctx, 'supplier.remove', 'supplier', id, { name: sup.name, adapter: sup.adapter }, null);
    return { ok: true };
  });

  // ---------- Hold list ----------
  r.get('/api/admin/holds', requirePerm('orders.view'), async (ctx) => {
    const includeTest = ctx.query.get('test') === '1';
    const rows = await heldOrders(includeTest ? '' : 'AND NOT o.is_test', []);
    const groups = new Map<string, any>();
    for (const o of rows) {
      const reason = holdReason(o);
      const k = `${o.recipient_phone}|${o.network_code}`;
      if (!groups.has(k)) groups.set(k, { phone: o.recipient_phone, network: o.network_code, firstTime: o.first_time, orders: [] });
      groups.get(k).orders.push({
        reference: o.reference, status: o.status, word: customerStatus(o.status).label, reason, reasonLabel: HOLD_LABEL[reason], product: o.product, totalMinor: Number(o.total_minor),
        paidAt: o.paid_at, placedAt: o.created_at, payRef: o.pay_ref, gb: o.data_mb ? Math.round((Number(o.data_mb) / 1024) * 100) / 100 : null, supplier: o.supplier_name, routedTo: o.route_supplier_name, customer: o.customer_name, store: o.store_name, isTest: o.is_test, payment: o.payment_source,
        repeat: o.repeat ?? null, canSend: o.last_attempt !== 'unknown' && o.last_attempt !== 'pending' && o.last_attempt !== 'sending',
      });
    }
    const counts: Record<string, number> = {};
    for (const o of rows) { const r0 = holdReason(o); counts[r0] = (counts[r0] ?? 0) + 1; }
    const suppliers = (await q('SELECT * FROM suppliers ORDER BY id')).map(supplierView).filter((s) => s.api && s.isEnabled && s.ready);
    const sending = (await one<{ n: number }>(`SELECT count(*)::int AS n FROM orders o WHERE (o.status = 'processing' OR (${GOING})) AND o.paid_at IS NOT NULL ${includeTest ? '' : 'AND NOT o.is_test'}`))!.n;
    return { groups: [...groups.values()], total: rows.length, sending, counts, firstTime: rows.filter((o) => o.first_time).length, suppliers };
  });

  r.post('/api/admin/orders/bulk', requirePerm('orders.fulfil'), async (ctx) => {
    const b = zBulk.parse(ctx.body);
    if (b.action === 'send_to' && !b.supplier_id) throw new HttpError(400, 'Choose a supplier', 'bad_request');
    const results: { reference: string; ok: boolean; error?: string }[] = [];
    for (const ref of [...new Set(b.references)]) {
      try {
        if (b.action === 'cancel') await adminCancelOrder(ctx, ref, b.note, can(ctx.user, 'refunds.manage'));
        else await adminSetState(ctx, ref, b.action === 'send_to' ? 'sending' : b.action, { note: b.note, supplierChecked: b.supplier_checked, confirmationReference: b.confirmation_reference ?? null, supplierId: b.action === 'send_to' ? b.supplier_id : null });
        results.push({ reference: ref, ok: true });
      } catch (e) {
        results.push({ reference: ref, ok: false, error: e instanceof HttpError ? e.message : 'Something went wrong' });
        if (!(e instanceof HttpError)) throw e;
      }
    }
    return { results, ok: results.filter((x) => x.ok).length, failed: results.filter((x) => !x.ok).length };
  });

  // ---------- Send from a supplier (the owner orders by hand; cost comes from the supplier's own wallet) ----------
  r.get('/api/admin/send-options', requirePerm('orders.fulfil'), async () => adminSendOptions());
  r.post('/api/admin/send-from-supplier', requirePerm('orders.fulfil'), async (ctx) => {
    const b = z.object({
      supplier_id: z.number().int().positive(), product_id: z.number().int().positive(),
      phones: z.array(z.string().trim().max(30)).min(1).max(60), batch_key: z.string().trim().min(8).max(80),
      note: z.string().trim().max(200).nullable().optional(), confirm: z.boolean().default(false),
    }).parse(ctx.body);
    return adminSend(ctx, { supplierId: b.supplier_id, productId: b.product_id, phones: b.phones, batchKey: b.batch_key, note: b.note ?? null, confirm: b.confirm });
  });

  // ---------- Cancelled orders and refunds ----------
  /** The search box: any part of an order number, phone number, name, store or Paystack reference. A phone may be typed with spaces or +233. */
  const findBy = (ctx: Ctx) => {
    const t = (ctx.query.get('q') || '').trim().slice(0, 80); const esc = (v: string) => `%${v.replace(/[\\%_]/g, '\\$&')}%`; if (!t) return { find: null, phone: null };
    const d = /^[+\d\s()-]+$/.test(t) ? t.replace(/\D/g, '').replace(/^(00)?233(?=\d)/, '0') : ''; return { find: esc(t), phone: d.length >= 3 ? esc(d) : null };
  };
  r.get('/api/admin/cancelled', requirePerm('orders.view'), async (ctx) => {
    const role = ctx.query.get('role'); const s = findBy(ctx);
    const { from, to } = range(ctx);
    const rows = await q(`SELECT o.reference, o.cancelled_at, o.cancelled_by_role, o.cancel_reason, o.total_minor, o.network_code, o.recipient_phone, o.product_snapshot->>'name' AS product,
        o.status, o.payment_source, cu.full_name AS cancelled_by, ag.store_name, r.status AS refund_status, r.id AS refund_id
      FROM orders o LEFT JOIN users cu ON cu.id = o.cancelled_by_user_id LEFT JOIN agents ag ON ag.id = o.agent_id
        LEFT JOIN LATERAL (SELECT id, status FROM refunds WHERE order_id = o.id ORDER BY id DESC LIMIT 1) r ON true
      WHERE o.cancelled_at IS NOT NULL AND ($1::text IS NULL OR o.cancelled_by_role = $1) AND o.cancelled_at BETWEEN $2 AND $3
        AND ($4::text IS NULL OR concat_ws(' ', o.reference, o.recipient_phone, o.contact_phone, cu.full_name, ag.store_name) ILIKE $4 OR ($5::text IS NOT NULL AND (o.recipient_phone LIKE $5 OR o.contact_phone LIKE $5)))
      ORDER BY o.cancelled_at DESC LIMIT 1000`, [role && ['customer', 'agent', 'sub_agent', 'admin'].includes(role) ? role : null, from, to, s.find, s.phone]);
    const list = rows.map((o) => ({
      reference: o.reference, cancelledAt: o.cancelled_at, role: o.cancelled_by_role || 'agent', by: o.cancelled_by, store: o.store_name, reason: o.cancel_reason,
      totalMinor: Number(o.total_minor), network: o.network_code, recipient: o.recipient_phone, product: o.product, payment: o.payment_source, refundStatus: o.refund_status,
    }));
    if (ctx.query.get('format') === 'csv') {
      return sendCsv(ctx, 'cancelled-orders.csv', toCsv(['Reference', 'Cancelled at', 'Cancelled by', 'Role', 'Store', 'Reason', 'Network', 'Number', 'Bundle', 'Amount (GHS)', 'Paid with', 'Refund'],
        list.map((o) => [o.reference, o.cancelledAt, o.by, o.role, o.store, o.reason, o.network, o.recipient, o.product, money(o.totalMinor), o.payment, o.refundStatus])));
    }
    return { cancelled: list };
  });

  // Every withdrawal ever asked, for the owner's own records.
  r.get('/api/admin/withdrawals/records', requirePerm('agents.manage'), async (ctx) => {
    const rows = await q(`SELECT w.*, a.store_name, a.name AS agent_name, p.store_name AS parent_store, u.full_name AS by_name FROM agent_withdrawals w JOIN agents a ON a.id = w.agent_id LEFT JOIN agents p ON p.id = a.parent_agent_id LEFT JOIN users u ON u.id = w.processed_by ORDER BY w.id DESC`);
    const m = (v: unknown) => (Number(v ?? 0) / 100).toFixed(2); const t = (d: any) => (d ? new Date(d).toISOString().slice(0, 16).replace('T', ' ') : '');
    sendCsv(ctx, 'withdrawals.csv', toCsv(['No', 'Asked', 'Store', 'Agent', 'Under agent', 'Asked for (GHS)', 'Your charge (GHS)', 'Sent (GHS)', 'Paystack charge (GHS)', 'Network', 'MoMo number', 'Name', 'Status', 'Paid by', 'Paid at', 'Reference', 'Handled by', 'Note'],
      rows.map((w: any) => [w.id, t(w.created_at), w.store_name, w.agent_name, w.parent_store ?? '', m(w.amount_minor), m(w.fee_minor), w.status === 'paid' ? m(Number(w.amount_minor) - Number(w.fee_minor || 0)) : '', w.transfer_state === 'success' ? m(TRANSFER_FEE_MINOR) : '', w.momo_network ?? '', w.momo_number, w.momo_name ?? '', w.status, w.status === 'paid' ? (w.transfer_state === 'success' ? 'Paystack' : 'By hand') : '', t(w.processed_at), w.payout_reference ?? '', w.by_name ?? '', w.note ?? w.transfer_error ?? ''])));
  });
  // The smallest and largest withdrawal, set by the owner next to the requests. One rule for agents and resellers.
  r.put('/api/admin/withdraw-limits', requirePerm('settings.manage'), async (ctx) => {
    const b = z.object({ min_minor: z.number().int().min(100, 'The smallest can not be below GHS 1').max(10_000_000), max_minor: z.number().int().min(0).max(100_000_000) }).refine((v) => !v.max_minor || v.max_minor >= v.min_minor, { message: 'The largest must be more than the smallest', path: ['max_minor'] }).parse(ctx.body);
    const cur = await getSetting('agents'); await putSetting('agents', { ...cur, min_withdrawal_minor: b.min_minor, max_withdrawal_minor: b.max_minor, sub_min_withdrawal_minor: 0, sub_max_withdrawal_minor: 0 } as any, ctx.user!.id);
    await audit(ctx, 'withdraw_limits', 'setting', 'agents', { min: cur?.min_withdrawal_minor, max: cur?.max_withdrawal_minor }, b); return { ok: true };
  });
  r.get('/api/admin/refunds/all', requirePerm('payments.view'), async (ctx) => {
    const status = ctx.query.get('status');
    const method = ctx.query.get('method');
    const supplierId = Number(ctx.query.get('supplier')) || null; const s = findBy(ctx);
    const { from, to } = range(ctx);
    const rows = await q(`SELECT r.id, r.amount_minor, r.reason, r.status, r.created_at, r.processed_at, r.requested_by_type, r.provider_refund_id, r.proof_txn, r.proof_time, r.payout_momo, r.payout_name, CASE WHEN r.status IN ('requested','approved') THEN ${REPEAT} END AS repeat, o.status AS order_status, o.delivered_at, o.paid_at, o.contact_phone, o.product_snapshot->>'name' AS product, p.provider_reference AS pay_ref, NULLIF(COALESCE(p.payer, (SELECT x.payer FROM payments x WHERE x.order_id = o.id AND x.status = 'success' ORDER BY x.id LIMIT 1)), '') AS payer, r.notes,
        CASE WHEN o.payment_source = 'wallet' THEN 'wallet' ELSE 'paystack' END AS method,
        o.reference, o.network_code, o.recipient_phone, s.name AS supplier, s.id AS supplier_id, rq.full_name AS requested_by, rv.full_name AS reviewed_by
      FROM refunds r JOIN orders o ON o.id = r.order_id LEFT JOIN suppliers s ON s.id = o.supplier_id LEFT JOIN payments p ON p.id = r.payment_id
        LEFT JOIN users rq ON rq.id = r.requested_by_user_id LEFT JOIN users rv ON rv.id = r.reviewed_by_user_id
      WHERE ($1::text IS NULL OR r.status = $1) AND ($2::text IS NULL OR (CASE WHEN o.payment_source = 'wallet' THEN 'wallet' ELSE 'paystack' END) = $2)
        AND ($3::int IS NULL OR o.supplier_id = $3) AND (r.created_at BETWEEN $4 AND $5 OR $8) AND (NOT $8 OR (r.status IN ('requested','approved') AND NOT o.is_test))
        AND ($6::text IS NULL OR concat_ws(' ', o.reference, o.recipient_phone, o.contact_phone, rq.full_name, r.payout_momo, r.payout_name, r.proof_txn, r.provider_refund_id, p.provider_reference, p.payer) ILIKE $6
          OR ($7::text IS NOT NULL AND (o.recipient_phone LIKE $7 OR o.contact_phone LIKE $7 OR r.payout_momo LIKE $7)))
      ORDER BY r.id DESC LIMIT 2000`, [status || null, method === 'wallet' || method === 'paystack' ? method : null, supplierId, from, to, s.find, s.phone, ctx.query.get('open') === '1']);
    const list = rows.map((x) => ({
      id: Number(x.id), reference: x.reference, amountMinor: Number(x.amount_minor), reason: x.reason, status: x.status, method: x.method, createdAt: x.created_at, processedAt: x.processed_at,
      network: x.network_code, recipient: x.recipient_phone, supplier: x.supplier, supplierId: x.supplier_id, requestedBy: x.requested_by || (x.requested_by_type === 'admin' ? 'Admin' : 'Customer'), reviewedBy: x.reviewed_by,
      repeat: x.repeat ?? null, txnId: x.proof_txn, paidTime: x.proof_time, momo: x.payout_momo, momoName: x.payout_name, paidAt: x.paid_at, contactPhone: x.contact_phone, product: x.product, payRef: x.pay_ref, sentRef: x.provider_refund_id, payer: x.payer,
      sentTo: x.status !== 'processed' && x.status !== 'processing' ? null : x.method === 'wallet' ? 'Wallet on this website' : x.provider_refund_id ? (x.payer || 'The same MoMo or card that paid') : x.payout_momo ? `${x.payout_momo}${x.payout_name ? ` (${x.payout_name})` : ''}, by hand` : `By hand${x.notes ? `: ${String(x.notes).replace(/^Refunded by hand:\s*/, '')}` : ''}`,
      canSend: ['requested', 'approved'].includes(x.status) && (x.order_status === 'failed' || String(x.reason).startsWith('Duplicate payment')), deliveredAt: x.delivered_at, delivered: x.order_status === 'successful' && !String(x.reason).startsWith('Duplicate payment'),
    }));
    if (ctx.query.get('format') === 'csv') {
      return sendCsv(ctx, 'refunds.csv', toCsv(['Refund', 'Order', 'Created', 'Status', 'Method', 'Amount (GHS)', 'Reason', 'Supplier', 'Network', 'Number', 'Requested by', 'Handled by', 'Sent at', 'Sent to', 'Paystack ref'],
        list.map((x) => [x.id, x.reference, x.createdAt, x.status, x.method === 'wallet' ? 'Wallet' : 'Paystack', money(x.amountMinor), x.reason, x.supplier, x.network, x.recipient, x.requestedBy, x.reviewedBy, x.processedAt, x.sentTo, x.sentRef])));
    }
    const totals = { count: list.length, amountMinor: list.reduce((a, x) => a + x.amountMinor, 0), processedMinor: list.filter((x) => x.status === 'processed').reduce((a, x) => a + x.amountMinor, 0) };
    const suppliers = await q('SELECT id, name FROM suppliers ORDER BY id');
    return { byHand: await refundByHand(), canRefund: can(ctx.user, 'refunds.manage'), refunds: list, totals, suppliers };
  });

  // ---------- Messages ----------
  r.get('/api/admin/messages', requirePerm('customers.view'), async () => ({
    campaigns: await q(`SELECT c.*, u.full_name AS sent_by FROM message_campaigns c LEFT JOIN users u ON u.id = c.created_by ORDER BY c.id DESC LIMIT 50`),
    sms: await smsStatus(),
    agents: await q(`SELECT id, COALESCE(store_name, name) AS name, parent_agent_id IS NOT NULL AS is_sub FROM agents WHERE status IN ('active','paused') ORDER BY store_name NULLS LAST, id LIMIT 500`),
  }));
  r.post('/api/admin/messages/preview', requirePerm('customers.view'), async (ctx) => {
    const b = z.object({ audience: zAudience, kind: z.enum(['promo', 'service']), body: z.string().max(640).default(''), skip_told: z.boolean().optional() }).parse(ctx.body);
    return { preview: await previewMessage(b) };
  });
  // The number customers are told to contact. One place, so somebody else can take over the line.
  r.post('/api/admin/messages/support-number', requirePerm('settings.manage'), async (ctx) => {
    const b = z.object({ phone: z.string().trim().regex(/^0[2-5]\d{8}$/, 'Enter a number like 0244123456') }).parse(ctx.body); const m = await getSetting('messaging'); if (!m) throw conflict('Save the text message settings first');
    const before = await putSetting('messaging', { ...m, support_phone: b.phone }, ctx.user!.id); await audit(ctx, 'setting.update', 'setting', 'messaging', before as any, { support_phone: b.phone });
    return { supportPhone: b.phone };
  });
  r.post('/api/admin/messages/audience', requirePerm('customers.view'), async (ctx) => {
    const b = z.object({ audience: zAudience }).parse(ctx.body);
    return await listAudience(b.audience);
  });
  r.post('/api/admin/messages/send', requirePerm('settings.manage'), rateLimit('msg-send', 30, 60 * 60_000), async (ctx) => {
    const b = zMessage.parse(ctx.body);
    return { result: await sendMessage(ctx, b) };
  });

  // One-tap delivery alert: sets the notice bar for every page and (optionally) sends a phone/in-app message to everyone.
  r.post('/api/admin/delivery-alert', requirePerm('settings.manage'), rateLimit('delivery-alert', 20, 60 * 60_000), async (ctx) => {
    const b = z.object({ message: z.string().trim().min(3, 'Type the message').max(240), push: z.boolean().default(false) }).parse(ctx.body);
    const before = await putSetting('notice', { enabled: true, message: b.message }, ctx.user!.id);
    await audit(ctx, 'settings.update', 'setting', 'notice', before, { enabled: true, message: b.message });
    let sent: number | null = null;
    if (b.push) {
      const res: any = await sendMessage(ctx, { audience: { type: 'everyone' }, kind: 'service', channels: ['in_app'], title: 'Delivery update', body: b.message });
      await queueGuestPush({ title: 'Delivery update', body: b.message.slice(0, 160), url: '/', tag: `alert-${Date.now()}` }, `alert:${Date.now()}`).catch(() => {});
      sent = Number(res?.inApp ?? res?.in_app ?? res?.recipients ?? 0) || 0;
    }
    return { ok: true, sent };
  });
  r.delete('/api/admin/delivery-alert', requirePerm('settings.manage'), async (ctx) => {
    const cur = await getSetting('notice');
    const before = await putSetting('notice', { enabled: false, message: (cur as any)?.message ?? '' }, ctx.user!.id);
    await audit(ctx, 'settings.update', 'setting', 'notice', before, { enabled: false });
    return { ok: true };
  });

  // ---------- Saved contacts ----------
  r.get('/api/admin/contacts', requirePerm('customers.view'), async (ctx) => {
    const role = ctx.query.get('role') || 'all';
    const rows = await q(`SELECT u.id, u.full_name, u.phone, u.email, u.created_at, u.promo_opt_out,
        CASE WHEN a.id IS NULL THEN 'customer' WHEN a.parent_agent_id IS NULL THEN 'agent' ELSE 'sub_agent' END AS role,
        a.store_name, pa.store_name AS parent_store,
        (SELECT max(o.paid_at) FROM orders o WHERE o.user_id = u.id) AS last_order_at,
        (SELECT count(*)::int FROM orders o WHERE o.user_id = u.id AND o.status = 'successful') AS delivered
      FROM users u LEFT JOIN agents a ON a.user_id = u.id AND a.status NOT IN ('rejected') LEFT JOIN agents pa ON pa.id = a.parent_agent_id
      WHERE u.role = 'customer' ORDER BY u.created_at DESC`);
    const want = role === 'customers' ? 'customer' : role === 'agents' ? 'agent' : role === 'subagents' ? 'sub_agent' : null;
    const list = rows.filter((x) => !want || x.role === want).map((x) => ({
      id: Number(x.id), name: x.full_name, phone: x.phone, email: x.email, role: x.role, store: x.store_name, parentStore: x.parent_store, lastOrderAt: x.last_order_at, delivered: x.delivered, joinedAt: x.created_at, promoOptOut: x.promo_opt_out,
    }));
    if (ctx.query.get('format') === 'csv') {
      await audit(ctx, 'contacts.export', 'user', null, null, { role, rows: list.length });
      return sendCsv(ctx, `contacts-${role}.csv`, toCsv(['Name', 'Phone', 'Email', 'Role', 'Store', 'Under agent', 'Last order', 'Delivered orders', 'Joined', 'Promotions off'],
        list.map((x) => [x.name, x.phone, x.email, x.role === 'sub_agent' ? 'Reseller' : x.role === 'agent' ? 'Agent' : 'Customer', x.store, x.parentStore, x.lastOrderAt, x.delivered, x.joinedAt, x.promoOptOut ? 'yes' : 'no'])));
    }
    const counts = { all: rows.length, customers: rows.filter((x) => x.role === 'customer').length, agents: rows.filter((x) => x.role === 'agent').length, subagents: rows.filter((x) => x.role === 'sub_agent').length };
    return { contacts: list.slice(0, 300), counts, total: list.length };
  });

  // ---------- Uploaded images (logo, banner) ----------
  r.post('/api/admin/assets', requirePerm('settings.manage'), rateLimit('asset-upload', 30, 60 * 60_000), async (ctx) => {
    const b = z.object({ kind: z.enum(['logo', 'banner', 'page']), data: z.string().min(20).max(1_100_000) }).parse(ctx.body);
    const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(b.data);
    if (!m) throw new HttpError(400, 'Upload a PNG, JPG or WebP image', 'bad_image');
    const bytes = Buffer.from(m[2], 'base64');
    if (bytes.length > 800 * 1024) throw new HttpError(400, 'Image is too large. Use one under 800 KB.', 'too_large');
    const sniff = bytes.subarray(0, 12);
    const real = sniff[0] === 0x89 && sniff[1] === 0x50 ? 'image/png' : sniff[0] === 0xff && sniff[1] === 0xd8 ? 'image/jpeg' : sniff.toString('ascii', 0, 4) === 'RIFF' && sniff.toString('ascii', 8, 12) === 'WEBP' ? 'image/webp' : null;
    if (!real || real !== m[1]) throw new HttpError(400, 'That file is not a valid PNG, JPG or WebP image', 'bad_image');
    const dims = real === 'image/png' && bytes.length > 24 ? { w: bytes.readUInt32BE(16), h: bytes.readUInt32BE(20) } : { w: null, h: null };
    const row = await one(`INSERT INTO site_assets (kind, mime, bytes, sha256, width, height, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [b.kind, real, bytes, createHash('sha256').update(bytes).digest('hex'), dims.w, dims.h, ctx.user!.id]);
    await audit(ctx, 'asset.upload', 'site_asset', row!.id, null, { kind: b.kind, bytes: bytes.length });
    return { id: Number(row!.id), url: `/api/public/media/${row!.id}` };
  });

  r.get('/api/public/media/:id', async (ctx) => {
    const a = await one('SELECT mime, bytes, sha256 FROM site_assets WHERE id = $1', [zId.parse(ctx.params.id)]);
    if (!a) throw notFound('Image not found');
    ctx.sent = true;
    ctx.res.writeHead(200, { 'Content-Type': a.mime, 'Cache-Control': 'public, max-age=31536000, immutable', ETag: `"${a.sha256.slice(0, 16)}"`, 'Content-Length': String(a.bytes.length), 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'" });
    ctx.res.end(ctx.method === 'HEAD' ? undefined : a.bytes);
  });

  // The site's current logo (the one set in Settings), for the opening screen. Falls back to the standard icon.
  r.get('/api/public/brand-logo', async (ctx) => {
    const b: any = await getSetting('brand').catch(() => null);
    const a = b?.logo_asset_id ? await one('SELECT mime, bytes, sha256 FROM site_assets WHERE id = $1', [Number(b.logo_asset_id)]) : null;
    ctx.sent = true;
    if (!a) { ctx.res.writeHead(302, { Location: '/icons/icon-192.png', 'Cache-Control': 'public, max-age=60' }); ctx.res.end(); return; }
    ctx.res.writeHead(200, { 'Content-Type': a.mime, 'Cache-Control': 'public, max-age=300', ETag: `"${a.sha256.slice(0, 16)}"`, 'Content-Length': String(a.bytes.length) });
    ctx.res.end(ctx.method === 'HEAD' ? undefined : a.bytes);
  });

  r.get('/api/public/page/:key', async (ctx) => {
    const key = ctx.params.key;
    if (!['about', 'terms', 'privacy', 'refund_policy', 'faq'].includes(key)) throw notFound('Page not found');
    const pages = await getSetting('pages').catch(() => null);
    ctx.json(200, { key, text: (pages as any)?.[key] ?? null }, { 'Cache-Control': 'public, max-age=30' });
  });

  // ---------- Hold status (customers, agents, resellers) ----------
  // A customer types a number and sees only that number's held orders: masked number, bundle and word. No names,
  // emails, references or other numbers are ever returned.
  r.get('/api/public/hold-status', rateLimit('hold-check', 20, 10 * 60_000), async (ctx) => {
    const raw = String(ctx.query.get('phone') || '').replace(/\D/g, '');
    const phone = raw.startsWith('233') && raw.length === 12 ? `0${raw.slice(3)}` : raw;
    if (!/^0[2-5]\d{8}$/.test(phone)) throw new HttpError(400, 'Enter a number like 0244123456', 'bad_phone');
    const rows = await q(`SELECT o.status, o.network_code, o.product_snapshot->>'name' AS product, o.paid_at FROM orders o
      WHERE o.recipient_phone = $1 AND o.status IN ('queued','needs_review') AND o.paid_at > now() - interval '30 days' ORDER BY o.paid_at DESC LIMIT 20`, [phone]);
    return {
      phone: maskPhone(phone), onHold: rows.length > 0,
      orders: rows.map((o) => { const c = customerStatus(o.status); return { network: o.network_code, product: o.product, status: c.status, label: c.label, since: o.paid_at }; }),
    };
  });

  r.get('/api/agent/holds', requireUser, async (ctx) => {
    const a = await one('SELECT id FROM agents WHERE user_id = $1 AND status IN (\'active\',\'paused\')', [ctx.user!.id]);
    if (!a) throw forbidden('This is for agents only');
    const rows = await heldOrders('AND o.agent_id = $1 AND o.via_store', [a.id]);
    return {
      orders: rows.map((o) => {
        const c = customerStatus(o.status);
        return { reference: o.reference, network: o.network_code, recipient: o.recipient_phone, product: o.product, status: c.status, label: c.label, since: o.paid_at, totalMinor: Number(o.total_minor),
          firstTime: o.first_time, canCancel: o.last_attempt !== 'unknown' && o.last_attempt !== 'pending' && o.last_attempt !== 'sending' && o.last_attempt !== 'success' };
      }),
    };
  });

  // ---------- Customers: promotions opt-out, cancel a held order ----------
  r.get('/api/account/preferences', requireUser, async (ctx) => {
    const u = await one('SELECT promo_opt_out FROM users WHERE id = $1', [ctx.user!.id]);
    return { promoOptOut: !!u?.promo_opt_out };
  });
  r.post('/api/account/preferences', requireUser, async (ctx) => {
    const b = z.object({ promo_opt_out: z.boolean() }).parse(ctx.body);
    await q('UPDATE users SET promo_opt_out = $2, updated_at = now() WHERE id = $1', [ctx.user!.id, b.promo_opt_out]);
    return { promoOptOut: b.promo_opt_out };
  });
  r.post('/api/account/orders/:ref/cancel', requireUser, rateLimit('cust-cancel', 10, 60 * 60_000), async (ctx) => {
    const b = z.object({ reason: zText(300, 3) }).parse(ctx.body);
    await customerCancelOrder(ctx, String(ctx.params.ref).toUpperCase(), b.reason);
    return { ok: true };
  });

  // ---------- Two-step verification (staff) ----------
  // What the guard has noticed lately: who was blocked, why, and for how long.
  r.get('/api/admin/security/events', requireStaff, async () => {
    const events = await q(`SELECT id, ip, kind, reason, hours, created_at FROM security_events ORDER BY id DESC LIMIT 40`);
    const active = await one(`SELECT count(*)::int AS n, count(*) FILTER (WHERE attack)::int AS attackers FROM banned_ips WHERE until > now()`);
    const week = await one(`SELECT count(*)::int AS n FROM security_events WHERE created_at > now() - interval '7 days'`);
    return { events, blockedNow: active?.n ?? 0, attackersNow: active?.attackers ?? 0, weekCount: week?.n ?? 0 };
  });
  r.get('/api/admin/security', requireStaff, async (ctx) => {
    const me = await one('SELECT totp_enabled_at, (SELECT count(*)::int FROM backup_codes b WHERE b.user_id = users.id AND b.used_at IS NULL) AS backup_left FROM users WHERE id = $1', [ctx.user!.id]);
    const sec = await getSetting('security');
    const team = ctx.user!.role === 'owner' ? await q(`SELECT id, full_name, role, totp_enabled_at IS NOT NULL AS two_step FROM users WHERE role <> 'customer' AND status = 'active' ORDER BY id`) : [];
    return { me: { enabled: !!me?.totp_enabled_at, enabledAt: me?.totp_enabled_at ?? null, backupCodesLeft: me?.backup_left ?? 0, enforced: isEnforcedRole(ctx.user!.role) && !!sec?.require_staff_2fa }, requireStaff2fa: !!sec?.require_staff_2fa, team };
  });

  // The same two-step setup serves staff and (optionally) customers.
  for (const [base, guard] of [['/api/admin/security', requireStaff], ['/api/account/security', requireUser]] as const) {
  r.post(`${base}/2fa/start`, guard, rateLimit('2fa-start', 10, 60 * 60_000), async (ctx) => {
    const u = await one('SELECT email, totp_enabled_at FROM users WHERE id = $1', [ctx.user!.id]);
    if (u.totp_enabled_at) throw conflict('Two-step verification is already on');
    const secret = newSecret();
    await q('UPDATE users SET totp_pending_enc = $2 WHERE id = $1', [ctx.user!.id, sealSecret(secret)]);
    const name = (await getSetting('brand').catch(() => null))?.short_name || 'AIG Data';
    return { secret, uri: otpauthUri(secret, u.email, name) };
  });

  r.post(`${base}/2fa/confirm`, guard, rateLimit('2fa-confirm', 10, 15 * 60_000), async (ctx) => {
    const b = z.object({ code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code') }).parse(ctx.body);
    const codes = await tx(async (db) => {
      const u = await one('SELECT totp_pending_enc, totp_enabled_at FROM users WHERE id = $1 FOR UPDATE', [ctx.user!.id], db);
      if (u.totp_enabled_at) throw conflict('Two-step verification is already on');
      if (!u.totp_pending_enc) throw conflict('Start the setup again');
      const secret = openSecret(u.totp_pending_enc);
      const st = matchTotp(secret, b.code);
      if (st === null) throw new HttpError(400, 'That code is not right. Check the time on your phone and try the newest code.', 'bad_code');
      await db.query('UPDATE users SET totp_secret_enc = totp_pending_enc, totp_pending_enc = NULL, totp_enabled_at = now(), totp_last_step = $2 WHERE id = $1', [ctx.user!.id, st]);
      const list = await replaceBackupCodes(ctx.user!.id, db);
      await audit(ctx, 'security.2fa_on', 'user', ctx.user!.id, null, { method: 'totp' }, db);
      return list;
    });
    // Other sessions were opened without the second step: close them.
    await revokeAllSessions(ctx.user!.id, ctx.sessionId);
    return { ok: true, backupCodes: codes };
  });

  r.post(`${base}/2fa/backup-codes`, guard, rateLimit('2fa-backup', 5, 60 * 60_000), async (ctx) => {
    const b = z.object({ code: z.string().trim().min(6).max(20) }).parse(ctx.body);
    if (!(await verifySecondFactor(ctx.user!.id, b.code))) throw new HttpError(400, 'That code is not right', 'bad_code');
    const codes = await replaceBackupCodes(ctx.user!.id);
    await audit(ctx, 'security.backup_codes', 'user', ctx.user!.id, null, { regenerated: true });
    return { backupCodes: codes };
  });

  // The owner's own copy of everything, whenever he wants it. Owner only, with a fresh code from his Authenticator app.
  if (base.startsWith('/api/admin')) r.post('/api/admin/backup', guard, rateLimit('backup-file', 6, 60 * 60_000), async (ctx) => {
    if (ctx.user!.role !== 'owner') throw new HttpError(403, 'Only the owner can download a backup', 'forbidden');
    const b = z.object({ code: z.string().trim().min(6).max(20) }).parse(ctx.body);
    if (!(await one('SELECT 1 FROM users WHERE id = $1 AND totp_enabled_at IS NOT NULL', [ctx.user!.id]))) throw new HttpError(400, 'Turn on two-step verification first, then download the backup.', 'need_2fa');
    if (!(await verifySecondFactor(ctx.user!.id, b.code))) throw new HttpError(400, 'That code is not right', 'bad_code');
    await audit(ctx, 'backup.download', 'system', null, null, null);
    alertAdmins('A backup was downloaded', `${ctx.user!.full_name || 'An owner'} downloaded a full copy of the records. If this was not you, change your password now.`).catch(() => {});
    ctx.sent = true;
    ctx.res.writeHead(200, { 'Content-Type': 'application/gzip', 'Content-Disposition': `attachment; filename="aig-backup-${new Date().toISOString().slice(0, 10)}.jsonl.gz"`, 'Cache-Control': 'no-store' });
    try { await writeBackup(ctx.res); } catch (e) { log.warn('backup download stopped', { err: e }); ctx.res.destroy(); }
  });

  r.post(`${base}/2fa/disable`, guard, rateLimit('2fa-disable', 5, 60 * 60_000), async (ctx) => {
    const b = z.object({ password: z.string().min(1).max(200), code: z.string().trim().min(6).max(20) }).parse(ctx.body);
    const sec = await getSetting('security');
    if (sec?.require_staff_2fa && isEnforcedRole(ctx.user!.role)) throw conflict('Two-step verification is required for owners and admins. An owner can turn the requirement off first.');
    const u = await one('SELECT password_hash FROM users WHERE id = $1', [ctx.user!.id]);
    if (!(await verifyPassword(b.password, u.password_hash))) throw new HttpError(400, 'Password is incorrect', 'bad_password');
    if (!(await verifySecondFactor(ctx.user!.id, b.code))) throw new HttpError(400, 'That code is not right', 'bad_code');
    await q('UPDATE users SET totp_secret_enc = NULL, totp_pending_enc = NULL, totp_enabled_at = NULL, totp_last_step = NULL WHERE id = $1', [ctx.user!.id]);
    await q('DELETE FROM backup_codes WHERE user_id = $1', [ctx.user!.id]);
    await audit(ctx, 'security.2fa_off', 'user', ctx.user!.id, null, null);
    return { ok: true };
  });

  }
  r.get('/api/account/security', requireUser, async (ctx) => {
    const me = await one('SELECT totp_enabled_at, (SELECT count(*)::int FROM backup_codes b WHERE b.user_id = users.id AND b.used_at IS NULL) AS backup_left FROM users WHERE id = $1', [ctx.user!.id]);
    return { me: { enabled: !!me?.totp_enabled_at, enabledAt: me?.totp_enabled_at ?? null, backupCodesLeft: me?.backup_left ?? 0, enforced: false } };
  });

  r.put('/api/admin/security/require', requireStaff, async (ctx) => {
    if (ctx.user!.role !== 'owner') throw forbidden('Only owners can change this');
    const b = z.object({ require_staff_2fa: z.boolean() }).parse(ctx.body);
    if (b.require_staff_2fa) {
      const me = await one('SELECT totp_enabled_at FROM users WHERE id = $1', [ctx.user!.id]);
      if (!me?.totp_enabled_at) throw conflict('Turn on two-step verification for your own account first, so you are not locked out.');
    }
    const before = await putSetting('security', b, ctx.user!.id);
    await audit(ctx, 'settings.update', 'setting', 'security', before, b);
    return { ok: true };
  });
}

/**
 * Owners and admins who have not set up two-step verification while it is required can only reach the setup
 * screens. Everything else under /api/admin answers 403 two_factor_setup_required.
 */
export async function enforceStaffTwoStep(ctx: Ctx) {
  if (!ctx.user || !ctx.path.startsWith('/api/admin/') || !isEnforcedRole(ctx.user.role) || ctx.user.totp) return;
  if (ctx.path === '/api/admin/me' || ctx.path.startsWith('/api/admin/security')) return;
  const sec = await getSettings().then((s) => s.security).catch(() => null);
  if (sec?.require_staff_2fa) throw new HttpError(403, 'Set up two-step verification to continue.', 'two_factor_setup_required');
}

