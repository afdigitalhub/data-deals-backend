// Report to Supplier: the admin writes a complaint about an order, picks the supplier, and it is filed under that
// supplier's own channel. Each supplier has its own WhatsApp / email contact; the reply and status are tracked here.
import { z } from 'zod';
import { one, q } from '../db/pool.js';
import { zId, zText } from '../lib/util.js';
import { notFound, type Router } from '../http/core.js';
import { requirePerm } from '../auth/sessions.js';
import { audit } from '../services/audit.js';

const waDigits = (v: string | null) => (v || '').replace(/\D/g, '').replace(/^0/, '233');

function composed(c: { supplier: string; order_reference: string | null; supplier_reference: string | null; recipient_phone: string | null; subject: string; message: string; brand: string }) {
  const lines = [`Hello ${c.supplier}, a complaint from ${c.brand}:`, `*${c.subject}*`];
  if (c.order_reference) lines.push(`Our order: ${c.order_reference}`);
  if (c.supplier_reference) lines.push(`Your reference: ${c.supplier_reference}`);
  if (c.recipient_phone) lines.push(`Number: ${c.recipient_phone}`);
  lines.push('', c.message, '', 'Please reply with the result. Thank you.');
  return lines.join('\n');
}

export function registerComplaintRoutes(r: Router) {
  r.get('/api/admin/supplier-complaints', requirePerm('orders.view'), async (ctx) => {
    const sid = Number(ctx.query.get('supplier') || 0) || null;
    const rows = await q(`SELECT c.*, s.name AS supplier_name, s.contact_whatsapp, s.contact_email, u.full_name AS by_name
      FROM supplier_complaints c JOIN suppliers s ON s.id = c.supplier_id LEFT JOIN users u ON u.id = c.created_by
      WHERE ($1::int IS NULL OR c.supplier_id = $1) ORDER BY (c.status IN ('open','sent')) DESC, c.id DESC LIMIT 200`, [sid]);
    const suppliers = await q(`SELECT id, name, contact_whatsapp, contact_email, (SELECT count(*)::int FROM supplier_complaints c WHERE c.supplier_id = s.id AND c.status IN ('open','sent')) AS open_count
      FROM suppliers s WHERE adapter <> 'sandbox' ORDER BY id`);
    return {
      suppliers,
      complaints: rows.map((c: any) => {
        const text = composed({ supplier: c.supplier_name, order_reference: c.order_reference, supplier_reference: c.supplier_reference, recipient_phone: c.recipient_phone, subject: c.subject, message: c.message, brand: 'AIG Data Solution' });
        return { ...c, whatsappUrl: c.contact_whatsapp ? `https://wa.me/${waDigits(c.contact_whatsapp)}?text=${encodeURIComponent(text)}` : null, emailUrl: c.contact_email ? `mailto:${c.contact_email}?subject=${encodeURIComponent(c.subject)}&body=${encodeURIComponent(text)}` : null, text };
      }),
    };
  });

  // Paid orders the supplier has accepted but not delivered for too long, one ready message per supplier. Only reads; nothing is changed or sent.
  r.get('/api/admin/supplier-waiting', requirePerm('orders.view'), async (ctx) => {
    const want = Number(ctx.query.get('hours')); const hours = [6, 12, 24, 48].includes(want) ? want : 12;
    const rows = await q<any>(`SELECT s.id AS supplier_id, s.name, s.contact_whatsapp, s.contact_email, o.reference, o.status, o.recipient_phone, o.network_code, o.total_minor,
        o.product_snapshot->>'name' AS bundle, a.supplier_reference, a.started_at
      FROM orders o JOIN LATERAL (SELECT * FROM delivery_attempts x WHERE x.order_id = o.id ORDER BY x.attempt_no DESC LIMIT 1) a ON true JOIN suppliers s ON s.id = a.supplier_id
      WHERE o.status IN ('processing','needs_review') AND a.status IN ('pending','unknown') AND a.supplier_reference IS NOT NULL AND NOT o.is_test
        AND a.started_at < now() - make_interval(hours => $1) ORDER BY s.id, a.started_at LIMIT 500`, [hours]);
    const day = (d: any) => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'Africa/Accra' });
    const by = new Map<number, any[]>(); for (const x of rows) by.set(Number(x.supplier_id), [...(by.get(Number(x.supplier_id)) ?? []), x]);
    return { hours, suppliers: [...by.values()].map((list) => {
      const s = list[0]; const n = list.length; const lines: string[] = []; let last = '';
      for (const x of list) { const d = day(x.started_at); if (d !== last) { lines.push('', `${d}:`); last = d; } lines.push(x.supplier_reference); }
      const text = [`Hello ${s.name} Technical Team,`, '', n === 1 ? 'This order is still on "processing". The customer has not received the data.' : `These ${n} orders are still on "processing". The customers have not received their data.`, ...lines, '',
        `Please check ${n === 1 ? 'it' : 'each one'} today and either:`, '1. Deliver the data, or', '2. Mark it failed and refund our wallet, so we can refund the customer.', '', `Please reply with the result${n === 1 ? '' : ' for each order'}.`, '', 'Thank you.', 'AIG Data Solution'].join('\n');
      const wa = waDigits(s.contact_whatsapp);
      return { id: Number(s.supplier_id), name: s.name, count: n, paidMinor: list.reduce((m, x) => m + Number(x.total_minor), 0), oldest: s.started_at, text, codes: list.map((x) => x.supplier_reference).join('\n'),
        whatsappUrl: wa ? `https://wa.me/${wa}?text=${encodeURIComponent(text)}` : null,
        emailUrl: s.contact_email ? `mailto:${s.contact_email}?subject=${encodeURIComponent(`${n} order${n === 1 ? '' : 's'} still processing: AIG Data Solution`)}&body=${encodeURIComponent(text)}` : null,
        orders: list.map((x) => ({ reference: x.reference, supplierReference: x.supplier_reference, phone: x.recipient_phone, bundle: x.bundle, network: x.network_code, status: x.status, at: x.started_at })) };
    }) };
  });

  r.post('/api/admin/supplier-complaints', requirePerm('orders.fulfil'), async (ctx) => {
    const b = z.object({ supplier_id: zId, order_reference: z.string().trim().max(30).optional().nullable(), subject: zText(120, 3), message: zText(1500, 3) }).parse(ctx.body);
    const s = await one('SELECT id FROM suppliers WHERE id = $1', [b.supplier_id]);
    if (!s) throw notFound('Supplier not found');
    let order: any = null, supRef: string | null = null;
    if (b.order_reference) {
      order = await one('SELECT id, reference, recipient_phone FROM orders WHERE reference = $1', [b.order_reference.toUpperCase()]);
      if (!order) throw notFound('Order not found');
      const att = await one('SELECT supplier_reference FROM delivery_attempts WHERE order_id = $1 AND supplier_id = $2 AND supplier_reference IS NOT NULL ORDER BY attempt_no DESC LIMIT 1', [order.id, b.supplier_id]);
      supRef = att?.supplier_reference ?? null;
    }
    const row = await one(`INSERT INTO supplier_complaints (supplier_id, order_id, order_reference, supplier_reference, recipient_phone, subject, message, created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, [b.supplier_id, order?.id ?? null, order?.reference ?? null, supRef, order?.recipient_phone ?? null, b.subject, b.message, ctx.user!.id]);
    await audit(ctx, 'supplier.complaint', 'supplier', b.supplier_id, null, { complaint: row!.id, order: order?.reference ?? null });
    ctx.json(201, { id: Number(row!.id) });
  });

  r.patch('/api/admin/supplier-complaints/:id', requirePerm('orders.fulfil'), async (ctx) => {
    const id = zId.parse(ctx.params.id);
    const b = z.object({ status: z.enum(['open', 'sent', 'replied', 'resolved']), reply: z.string().trim().max(1500).optional().nullable() }).parse(ctx.body);
    const row = await one(`UPDATE supplier_complaints SET status = $2, reply = COALESCE($3, reply), replied_at = CASE WHEN $3 IS NOT NULL AND $3 <> '' THEN now() ELSE replied_at END, updated_at = now() WHERE id = $1 RETURNING id`, [id, b.status, b.reply ?? null]);
    if (!row) throw notFound('Complaint not found');
    await audit(ctx, 'supplier.complaint_update', 'supplier_complaint', id, null, { status: b.status });
    return { ok: true };
  });

  r.patch('/api/admin/suppliers/:id/contact', requirePerm('suppliers.manage'), async (ctx) => {
    const id = zId.parse(ctx.params.id);
    const b = z.object({ contact_whatsapp: z.string().trim().max(20).regex(/^[0-9+ ]*$/, 'Digits only').nullable(), contact_email: z.string().trim().max(120).email().or(z.literal('')).nullable() }).parse(ctx.body);
    const row = await one('UPDATE suppliers SET contact_whatsapp = $2, contact_email = $3, updated_at = now() WHERE id = $1 RETURNING id', [id, b.contact_whatsapp || null, b.contact_email || null]);
    if (!row) throw notFound('Supplier not found');
    await audit(ctx, 'supplier.contact', 'supplier', id, null, b);
    return { ok: true };
  });
}
