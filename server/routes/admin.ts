import { z } from 'zod';
import { rateLimit } from '../http/security.js';
import { promoOverview, startPromo, stopPromo } from '../services/orderspin.js';
import { EXPIRY_MINUTES, batchCodes, generateCodes, listBatches } from '../services/freecodes.js';
import { config, paymentsMode } from '../config.js';
import { one, q, tx } from '../db/pool.js';
import { randomToken, sha256 } from '../lib/crypto.js';
import { dateRange, isNoEmail, maskEmail, maskPhone, page, zId, zNetwork, zPhone, zText, formatGhs } from '../lib/util.js';
import { HttpError, conflict, forbidden, notFound, type Ctx, type Router } from '../http/core.js';
import { TRANSFER_OPEN, checkTransfer, payoutOverview, sendWithdrawal } from '../services/payouts.js';
import { can, requirePerm, requireStaff, revokeAllSessions } from '../auth/sessions.js';
import { adapterFor } from '../suppliers/adapters.js';
import { assertBonusPrizeFits, bonusOn } from '../services/bonus.js';
import { checkMargins } from '../services/margin.js';
import { audit } from '../services/audit.js';
import { alertAdmins, emailConfigured, notify } from '../services/notify.js';
import { adminClearWithdrawPin } from '../services/withdrawsecurity.js';
import { dailyReport, isoDay } from '../services/report.js';
import { audit as booksAudit } from '../services/books.js';
import {
  STATUS_LABEL, adminEscalate, adminMarkFailed, adminReconcile, adminVerifyPayment, adminRecordDelivery, adminMarkRefunded, adminRefund, adminRefundNeeded, adminSetInvestigation, adminRetry, adminSetRegistering, type OrderStatus,
  orderRecord,
} from '../services/orders.js';
import { adminAdjustWallet, confirmDeposit, walletBalance } from '../services/wallet.js';
import { clearEtaCache } from '../services/eta.js';
import { AGENT_LEVEL_LABEL, createAgentVouchers, adminAgentPlan, adminAgentStatus, agentBalance, leaderboard, storePrices, type AgentRow } from '../services/agents.js';
import { morningReport, morningStatus } from '../services/morning.js';
import { adminWheel, nextWheelSettings } from '../services/agentwheel.js';
import { getSetting, getSettings, putSetting, settingSchemas, type SettingKey } from '../services/settings.js';
import { smsStatus } from '../services/messaging.js';
import { smsProvider } from '../services/sms.js';
import { queueUserPush } from '../services/push.js';

const MONEY_IN = `('paid','queued','processing','successful','failed','needs_review','refund_pending','refunded')`;

const productSchema = z.object({
  kind: z.enum(['data', 'airtime']),
  network_code: zNetwork,
  name: zText(80, 2),
  category: z.enum(['daily', 'weekly', 'monthly', 'non_expiry', 'other', 'airtime']),
  data_mb: z.number().int().positive().max(10_000_000).nullable().optional(),
  validity_label: z.string().trim().max(40).nullable().optional(),
  price_minor: z.number().int().positive().max(10_000_000).nullable().optional(),
  fee_minor: z.number().int().min(0).max(1_000_000).default(0),
  cost_minor: z.number().int().min(0).max(10_000_000).nullable().optional(),
  airtime_min_minor: z.number().int().positive().nullable().optional(),
  airtime_max_minor: z.number().int().positive().max(10_000_000).nullable().optional(),
  airtime_fee_bps: z.number().int().min(0).max(5000).default(0),
  airtime_cost_bps: z.number().int().min(0).max(20000).nullable().optional(),
  manual_fulfilment_allowed: z.boolean().default(true),
  supplier_id: z.number().int().positive().nullable().optional(),
  supplier_product_code: z.string().trim().max(80).nullable().optional(),
  sort_order: z.number().int().min(0).max(100000).default(0),
  admin_note: z.string().trim().max(500).nullable().optional(),
}).superRefine((p, c) => {
  if (p.kind === 'data' && !p.price_minor) c.addIssue({ code: 'custom', path: ['price_minor'], message: 'Customer price is required for data bundles' });
  // The fee is added on top of the price. A big one is nearly always a price typed in the wrong box, and customers would see a double price.
  if (p.kind === 'data' && p.price_minor && p.fee_minor * 5 > p.price_minor) c.addIssue({ code: 'custom', path: ['fee_minor'], message: `The extra fee is added on top, so customers would pay GHS ${((p.price_minor + p.fee_minor) / 100).toFixed(2)}. Leave the fee at 0 and put your price in Customer price.` });
  if (p.kind === 'airtime') {
    if (!p.airtime_min_minor || !p.airtime_max_minor) c.addIssue({ code: 'custom', path: ['airtime_min_minor'], message: 'Set minimum and maximum airtime amounts' });
    else if (p.airtime_max_minor < p.airtime_min_minor) c.addIssue({ code: 'custom', path: ['airtime_max_minor'], message: 'Maximum must be at least the minimum' });
  }
});

const PRODUCT_COLS = ['kind', 'network_code', 'name', 'category', 'data_mb', 'validity_label', 'price_minor', 'fee_minor', 'cost_minor', 'airtime_min_minor', 'airtime_max_minor',
  'airtime_fee_bps', 'airtime_cost_bps', 'manual_fulfilment_allowed', 'supplier_id', 'supplier_product_code', 'sort_order', 'admin_note'] as const;

function adminOrderRow(o: any, ctx: Ctx) {
  const full = can(ctx.user, 'orders.fulfil');
  return {
    reference: o.reference, status: o.status, statusLabel: STATUS_LABEL[o.status as OrderStatus], kind: o.kind, network: o.network_code,
    product: o.product_snapshot?.name, recipientPhone: full ? o.recipient_phone : maskPhone(o.recipient_phone),
    customer: o.customer_name ? `${o.customer_name}` : 'Guest', customerEmail: isNoEmail(o.contact_email) ? '' : full ? o.contact_email : maskEmail(o.contact_email),
    totalMinor: o.total_minor, paymentStatus: o.payment_source === 'wallet' ? 'wallet' : o.payment_status || 'none', supplierReference: o.supplier_reference, fulfilmentMode: o.fulfilment_mode,
    payRef: o.pay_ref ?? null, paidAt: o.paid_at ?? null, gb: o.product_snapshot?.data_mb ? Math.round((Number(o.product_snapshot.data_mb) / 1024) * 100) / 100 : null,
    escalated: o.escalated, investigating: !!o.investigating_at, isTest: o.is_test, createdAt: o.created_at, deliveredAt: o.delivered_at ?? null, updatedAt: o.updated_at,
    cancelledBy: o.cancelled_at ? o.cancelled_by_name || 'Agent' : null, cancelledByRole: o.cancelled_by_role ?? null, cancelledAt: o.cancelled_at ?? null,
    store: o.via_store ? o.store_name ?? 'Agent store' : null, sellerRole: o.via_store ? (o.store_is_reseller ? 'Sub agent' : 'Agent') : null, parentStore: o.via_store && o.store_is_reseller ? o.parent_store ?? null : null, discountMinor: Number(o.discount_minor ?? 0),
  };
}

export function registerAdminRoutes(r: Router) {
  // ---------- Overview & analytics ----------
  r.get('/api/admin/daily-report', requirePerm('analytics.view'), async () => {
    const now = new Date();
    const [today, yesterday] = await Promise.all([dailyReport(isoDay(now)), dailyReport(isoDay(new Date(now.getTime() - 86_400_000)))]);
    return { today, yesterday };
  });
  // Sales made through agent stores, split into agents and sub agents: today, last 7 days, last 30 days.
  r.get('/api/admin/agent-revenue', requirePerm('analytics.view'), async () => {
    const rows = await q(`SELECT (a.parent_agent_id IS NOT NULL) AS is_sub,
        count(DISTINCT a.id)::int AS stores,
        count(*) FILTER (WHERE o.created_at >= date_trunc('day', now()))::int AS d_orders,
        COALESCE(sum(o.total_minor) FILTER (WHERE o.created_at >= date_trunc('day', now())), 0)::bigint AS d_sales,
        count(*) FILTER (WHERE o.created_at >= date_trunc('day', now()) - interval '6 days')::int AS w_orders,
        COALESCE(sum(o.total_minor) FILTER (WHERE o.created_at >= date_trunc('day', now()) - interval '6 days'), 0)::bigint AS w_sales,
        count(*)::int AS m_orders, COALESCE(sum(o.total_minor), 0)::bigint AS m_sales
      FROM orders o JOIN agents a ON a.id = o.agent_id
      WHERE o.is_test = false AND o.status = 'successful' AND o.created_at >= date_trunc('day', now()) - interval '29 days'
      GROUP BY 1`);
    const top = await q(`SELECT a.store_name, a.slug, (a.parent_agent_id IS NOT NULL) AS is_sub, count(*)::int AS orders, COALESCE(sum(o.total_minor), 0)::bigint AS sales
      FROM orders o JOIN agents a ON a.id = o.agent_id
      WHERE o.is_test = false AND o.status = 'successful' AND o.created_at >= date_trunc('day', now()) - interval '29 days'
      GROUP BY a.id ORDER BY sum(o.total_minor) DESC LIMIT 8`);
    const pick = (sub: boolean) => {
      const x = rows.find((y: any) => Boolean(y.is_sub) === sub) as any;
      return { stores: Number(x?.stores ?? 0),
        day: { orders: Number(x?.d_orders ?? 0), salesMinor: Number(x?.d_sales ?? 0) },
        week: { orders: Number(x?.w_orders ?? 0), salesMinor: Number(x?.w_sales ?? 0) },
        month: { orders: Number(x?.m_orders ?? 0), salesMinor: Number(x?.m_sales ?? 0) } };
    };
    return { agents: pick(false), subAgents: pick(true),
      top: top.map((t: any) => ({ store: t.store_name, slug: t.slug, isSub: Boolean(t.is_sub), orders: Number(t.orders), salesMinor: Number(t.sales) })) };
  });
  // Supplier performance, profit breakdowns and customer numbers for one period (default last 30 days).
  r.get('/api/admin/insights', requirePerm('analytics.view'), async (ctx) => {
    const { from, to } = dateRange(ctx.query, 30);
    const includeTest = ctx.query.get('test') === '1';
    const p = [from, to, includeTest];
    const base = `o.created_at BETWEEN $1 AND $2 AND ($3 OR NOT o.is_test)`;
    const counted = `('paid','queued','processing','successful','needs_review')`;
    const suppliers = await q(`SELECT s.id, s.name, s.is_enabled, s.balance_minor,
        count(a.id)::int AS attempts,
        count(a.id) FILTER (WHERE a.status = 'success')::int AS delivered,
        count(a.id) FILTER (WHERE a.status = 'failed')::int AS failed,
        count(a.id) FILTER (WHERE a.status IN ('sending','pending','unknown'))::int AS waiting,
        COALESCE(round(avg(extract(epoch FROM a.completed_at - a.started_at)) FILTER (WHERE a.status = 'success' AND a.completed_at IS NOT NULL))::int, NULL) AS avg_seconds,
        (SELECT COALESCE(sum(COALESCE(o.actual_cost_minor, o.expected_cost_minor)),0)::bigint FROM orders o WHERE o.supplier_id = s.id AND o.status = 'successful' AND ${base}) AS wholesale_minor
      FROM suppliers s LEFT JOIN delivery_attempts a ON a.supplier_id = s.id AND a.started_at BETWEEN $1 AND $2
        AND ($3 OR NOT EXISTS (SELECT 1 FROM orders t WHERE t.id = a.order_id AND t.is_test))
      GROUP BY s.id ORDER BY s.id`, p);
    const profitCols = `count(*)::int AS orders, COALESCE(sum(o.total_minor),0)::bigint AS sales_minor,
        COALESCE(sum(COALESCE(o.actual_cost_minor, o.expected_cost_minor)),0)::bigint AS cost_minor,
        COALESCE(sum(o.total_minor - COALESCE(o.actual_cost_minor, o.expected_cost_minor)),0)::bigint AS profit_minor,
        count(*) FILTER (WHERE COALESCE(o.actual_cost_minor, o.expected_cost_minor) IS NULL)::int AS no_cost`;
    const delivered = `${base} AND o.status = 'successful'`;
    const profit = {
      byNetwork: await q(`SELECT o.network_code AS label, ${profitCols} FROM orders o WHERE ${delivered} GROUP BY 1 ORDER BY profit_minor DESC`, p),
      byProduct: await q(`SELECT COALESCE(o.product_snapshot->>'name', 'Other') AS label, o.network_code AS network, ${profitCols} FROM orders o WHERE ${delivered} GROUP BY 1, 2 ORDER BY profit_minor DESC LIMIT 15`, p),
      bySupplier: await q(`SELECT COALESCE(s.name, 'Not set') AS label, ${profitCols} FROM orders o LEFT JOIN suppliers s ON s.id = o.supplier_id WHERE ${delivered} GROUP BY 1 ORDER BY profit_minor DESC`, p),
      byChannel: await q(`SELECT CASE WHEN o.agent_id IS NOT NULL THEN 'Agent sales' WHEN o.payment_source = 'wallet' THEN 'Wallet purchases' ELSE 'Website' END AS label, ${profitCols} FROM orders o WHERE ${delivered} GROUP BY 1 ORDER BY profit_minor DESC`, p),
    };
    const span = Math.max(1, to.getTime() - from.getTime());
    const prevFrom = new Date(from.getTime() - span);
    const cp = [from, to, includeTest, prevFrom];
    const customers = await one(`WITH po AS (
        SELECT o.user_id, o.created_at, o.total_minor FROM orders o WHERE o.user_id IS NOT NULL AND o.status IN ${counted} AND ($3 OR NOT o.is_test)),
      inr AS (SELECT user_id, count(*)::int AS n, sum(total_minor)::bigint AS spent, min(created_at) AS first_in FROM po WHERE created_at BETWEEN $1 AND $2 GROUP BY user_id),
      ever AS (SELECT user_id, min(created_at) AS first_ever, max(created_at) AS last_ever FROM po GROUP BY user_id),
      prev AS (SELECT DISTINCT user_id FROM po WHERE created_at >= $4 AND created_at < $1)
      SELECT (SELECT count(*) FROM inr)::int AS active,
        (SELECT count(*) FROM inr JOIN ever USING (user_id) WHERE ever.first_ever BETWEEN $1 AND $2)::int AS new_customers,
        (SELECT count(*) FROM inr WHERE n >= 2)::int AS repeat_customers,
        (SELECT count(*) FROM ever WHERE last_ever < now() - interval '30 days')::int AS inactive,
        (SELECT count(*) FROM prev)::int AS prev_active,
        (SELECT count(*) FROM prev WHERE user_id IN (SELECT user_id FROM inr))::int AS kept,
        (SELECT count(*) FROM users WHERE role = 'customer')::int AS accounts`, cp);
    const top = await q(`SELECT u.id, u.full_name, u.phone, count(*)::int AS orders, sum(o.total_minor)::bigint AS spent_minor, max(o.created_at) AS last_order
      FROM orders o JOIN users u ON u.id = o.user_id WHERE ${base} AND o.status IN ${counted} GROUP BY u.id ORDER BY spent_minor DESC LIMIT 10`, p);
    const retention = customers.prev_active > 0 ? Math.round((customers.kept / customers.prev_active) * 100) : null;
    return { from, to, suppliers, profit, customers: { ...customers, retentionPct: retention }, top: top.map((t: any) => ({ name: t.full_name, phone: maskPhone(t.phone), orders: t.orders, spentMinor: t.spent_minor, lastOrder: t.last_order })) };
  });

  r.get('/api/admin/overview', requirePerm('analytics.view'), async (ctx) => {
    const { from, to } = dateRange(ctx.query, 30);
    const includeTest = ctx.query.get('test') === '1';
    const p = [from, to, includeTest];
    const base = `created_at BETWEEN $1 AND $2 AND ($3 OR NOT is_test)`;
    const totals = await one(`SELECT count(*)::int AS orders,
        count(*) FILTER (WHERE status = 'successful')::int AS successful,
        count(*) FILTER (WHERE status IN ('paid','queued','processing'))::int AS pending_delivery,
        count(*) FILTER (WHERE status = 'needs_review')::int AS needs_review,
        count(*) FILTER (WHERE status = 'failed')::int AS failed,
        count(*) FILTER (WHERE status IN ('pending_payment'))::int AS awaiting_payment,
        COALESCE(sum(total_minor) FILTER (WHERE status IN ${MONEY_IN}),0)::bigint AS gross_sales,
        COALESCE(sum(total_minor) FILTER (WHERE status = 'successful'),0)::bigint AS delivered_sales,
        COALESCE(sum(COALESCE(actual_cost_minor, expected_cost_minor)) FILTER (WHERE status = 'successful'),0)::bigint AS supplier_cost,
        count(*) FILTER (WHERE status = 'successful' AND COALESCE(actual_cost_minor, expected_cost_minor) IS NULL)::int AS successful_without_cost,
        COALESCE(sum(total_minor - COALESCE(actual_cost_minor, expected_cost_minor)) FILTER (WHERE status = 'successful' AND COALESCE(actual_cost_minor, expected_cost_minor) IS NOT NULL),0)::bigint AS gross_margin
      FROM orders WHERE ${base}`, p);
    const refunds = await one(`SELECT COALESCE(sum(r.amount_minor) FILTER (WHERE r.status = 'processed'),0)::bigint AS refunded,
        count(*) FILTER (WHERE r.status IN ('requested','approved','processing'))::int AS open_refunds
      FROM refunds r JOIN orders o ON o.id = r.order_id WHERE r.created_at BETWEEN $1 AND $2 AND ($3 OR NOT o.is_test)`, p);
    const fees = await one(`SELECT COALESCE(sum(py.provider_fees_minor),0)::bigint AS payment_fees FROM payments py JOIN orders o ON o.id = py.order_id
      WHERE py.status = 'success' AND py.paid_at BETWEEN $1 AND $2 AND ($3 OR NOT py.is_test)`, p);
    const trend = await q(`SELECT to_char(date_trunc('day', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,
        COALESCE(sum(total_minor) FILTER (WHERE status IN ${MONEY_IN}),0)::bigint AS sales, count(*) FILTER (WHERE status = 'successful')::int AS delivered
      FROM orders WHERE ${base} GROUP BY 1 ORDER BY 1`, p);
    const byNetwork = await q(`SELECT network_code AS network, count(*)::int AS orders, COALESCE(sum(total_minor),0)::bigint AS sales
      FROM orders WHERE ${base} AND status IN ${MONEY_IN} GROUP BY 1 ORDER BY sales DESC`, p);
    const byProduct = await q(`SELECT product_snapshot->>'name' AS product, network_code AS network, count(*)::int AS orders, COALESCE(sum(total_minor),0)::bigint AS sales
      FROM orders WHERE ${base} AND status IN ${MONEY_IN} GROUP BY 1, 2 ORDER BY sales DESC LIMIT 10`, p);
    const recent = await q(`SELECT o.*, u.full_name AS customer_name, (SELECT status FROM payments py WHERE py.order_id = o.id ORDER BY (py.status='success') DESC, py.id DESC LIMIT 1) AS payment_status
      FROM orders o LEFT JOIN users u ON u.id = o.user_id WHERE ($1 OR NOT o.is_test) ORDER BY o.created_at DESC LIMIT 8`, [includeTest]);
    const queue = await one(`SELECT count(*) FILTER (WHERE status = 'queued' AND fulfilment_mode = 'manual')::int AS manual_queue,
        count(*) FILTER (WHERE status = 'needs_review')::int AS reviews, count(*) FILTER (WHERE status = 'failed')::int AS failed_orders, count(*) FILTER (WHERE escalated AND status NOT IN ('successful','refunded'))::int AS escalated
      FROM orders WHERE ($1 OR NOT is_test)`, [includeTest]);
    const tickets = await one(`SELECT count(*)::int AS open FROM support_tickets WHERE status = 'open'`);
    return { range: { from, to }, totals, refunds, fees, trend, byNetwork, byProduct, recent: recent.map((o) => adminOrderRow(o, ctx)), queue, openTickets: tickets!.open };
  });

  // ---------- Products ----------
  r.get('/api/admin/products', requirePerm('orders.view'), async () => ({
    products: await q(`SELECT p.*, s.name AS supplier_name, ac.price_minor AS agent_price_minor FROM products p LEFT JOIN suppliers s ON s.id = p.supplier_id LEFT JOIN agent_cost_prices ac ON ac.product_id = p.id ORDER BY p.network_code, p.kind, p.sort_order, p.id`),
    agentDiscountBps: (await getSettings()).agents?.default_discount_bps ?? 0,
  }));

  r.post('/api/admin/products', requirePerm('products.manage'), async (ctx) => {
    const b = productSchema.parse(ctx.body);
    const cols = PRODUCT_COLS.filter((c) => (b as any)[c] !== undefined);
    const row = await tx(async (db) => {
      const created = await one(`INSERT INTO products (${cols.join(',')}, status, created_by, updated_by) VALUES (${cols.map((_, i) => '$' + (i + 1)).join(',')}, 'draft', $${cols.length + 1}, $${cols.length + 1}) RETURNING *`,
        [...cols.map((c) => (b as any)[c]), ctx.user!.id], db);
      await audit(ctx, 'product.create', 'product', created.id, null, created, db);
      return created;
    });
    ctx.json(201, { product: row });
  });

  r.put('/api/admin/products/:id', requirePerm('products.manage'), async (ctx) => {
    const id = zId.parse(ctx.params.id);
    const b = productSchema.parse(ctx.body);
    const row = await tx(async (db) => {
      const before = await one('SELECT * FROM products WHERE id = $1 FOR UPDATE', [id], db);
      if (!before) throw notFound('Product not found');
      if (before.kind !== b.kind) throw conflict('Product type cannot be changed. Create a new product instead.');
      const vals = PRODUCT_COLS.map((c) => ((b as any)[c] === undefined ? null : (b as any)[c]));
      const after = await one(`UPDATE products SET ${PRODUCT_COLS.map((c, i) => `${c} = $${i + 2}`).join(', ')}, updated_by = $${PRODUCT_COLS.length + 2}, updated_at = now() WHERE id = $1 RETURNING *`,
        [id, ...vals, ctx.user!.id], db);
      await audit(ctx, 'product.update', 'product', id, before, after, db);
      return after;
    });
    await checkMargins().catch(() => {});
    return { product: row };
  });

  r.post('/api/admin/products/:id/stock', requirePerm('products.manage'), async (ctx) => {
    const id = zId.parse(ctx.params.id);
    const { sold_out } = z.object({ sold_out: z.boolean() }).parse(ctx.body);
    if (!sold_out && (await one('SELECT margin_hold FROM products WHERE id = $1', [id]))?.margin_hold) throw conflict('This bundle was stopped because its profit is below your minimum. Open Minimum profit to set a new price or sell it anyway.');
    const row = await tx(async (db) => {
      const before = await one('SELECT * FROM products WHERE id = $1 FOR UPDATE', [id], db);
      if (!before) throw notFound('Product not found');
      const after = await one('UPDATE products SET sold_out = $2, margin_hold = false, updated_by = $3, updated_at = now() WHERE id = $1 RETURNING *', [id, sold_out, ctx.user!.id], db);
      await audit(ctx, sold_out ? 'product.out_of_stock' : 'product.back_in_stock', 'product', id, { sold_out: before.sold_out }, { sold_out }, db);
      return after;
    });
    return { product: row };
  });
  r.post('/api/admin/products/:id/status', requirePerm('products.manage'), async (ctx) => {
    const id = zId.parse(ctx.params.id);
    const { status, confirm_pricing } = z.object({ status: z.enum(['draft', 'live', 'paused']), confirm_pricing: z.boolean().optional() }).parse(ctx.body);
    const row = await tx(async (db) => {
      const before = await one('SELECT * FROM products WHERE id = $1 FOR UPDATE', [id], db);
      if (!before) throw notFound('Product not found');
      if (status === 'live') {
        if (!confirm_pricing) throw conflict('Confirm that the price is correct and approved for live sale', 'confirm_required');
        const sup = before.supplier_id ? await one('SELECT * FROM suppliers WHERE id = $1', [before.supplier_id], db) : null;
        const auto = sup && sup.is_enabled && adapterFor(sup.adapter)?.automated;
        if (!auto && !before.manual_fulfilment_allowed) throw conflict('This product has no connected supplier and manual delivery is off, so orders could not be delivered.');
      }
      const after = await one('UPDATE products SET status = $2, updated_by = $3, updated_at = now() WHERE id = $1 RETURNING *', [id, status, ctx.user!.id], db);
      await audit(ctx, `product.${status === 'live' ? 'go_live' : status === 'paused' ? 'pause' : 'draft'}`, 'product', id, { status: before.status }, { status }, db);
      return after;
    });
    if (status === 'live') await checkMargins().catch(() => {});
    return { product: row };
  });

  r.get('/api/admin/products/:id/history', requirePerm('orders.view'), async (ctx) => ({
    history: await q(`SELECT a.id, a.action, a.before_data, a.after_data, a.created_at, u.full_name AS actor FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_user_id
      WHERE a.entity_type = 'product' AND a.entity_id = $1 ORDER BY a.id DESC LIMIT 100`, [String(zId.parse(ctx.params.id))]),
  }));

  // ---------- Orders ----------
  r.get('/api/admin/orders', requirePerm('orders.view'), async (ctx) => {
    const { limit, offset, page: pg, pageSize } = page(ctx.query, 25);
    const status = ctx.query.get('status') || null;
    const network = ctx.query.get('network') || null;
    const search = (ctx.query.get('q') || '').trim() || null;
    const queue = ctx.query.get('queue');
    const includeTest = ctx.query.get('test') !== '0';
    const { from, to } = dateRange(ctx.query, 3650);
    // Who sold it: 'main' (the main website), 'store' (any agent or reseller store), or one agent / reseller by id.
    const sellerRaw = ctx.query.get('seller') || '';
    const sellerId = /^\d+$/.test(sellerRaw) ? Number(sellerRaw) : null;
    const sellerMode = sellerRaw === 'main' || sellerRaw === 'store' ? sellerRaw : null;
    const rows = await q(`SELECT o.*, u.full_name AS customer_name, cu.full_name AS cancelled_by_name, st.store_name AS store_name, (st.parent_agent_id IS NOT NULL) AS store_is_reseller, pst.store_name AS parent_store,
        (SELECT status FROM payments py WHERE py.order_id = o.id ORDER BY (py.status='success') DESC, py.id DESC LIMIT 1) AS payment_status,
        (SELECT py.provider_reference FROM payments py WHERE py.order_id = o.id ORDER BY (py.status='success') DESC, py.id DESC LIMIT 1) AS pay_ref,
        count(*) OVER()::int AS total
      FROM orders o LEFT JOIN users u ON u.id = o.user_id LEFT JOIN users cu ON cu.id = o.cancelled_by_user_id LEFT JOIN agents st ON st.id = o.agent_id AND o.via_store LEFT JOIN agents pst ON pst.id = st.parent_agent_id
      WHERE ($1::text IS NULL OR o.status = $1 OR ($1 = 'unpaid' AND o.status IN ('pending_payment','payment_failed','expired'))) AND ($2::text IS NULL OR o.network_code = $2)
        AND ($3::text IS NULL OR o.reference ILIKE '%' || $3 || '%' OR o.recipient_phone LIKE '%' || $3 || '%' OR o.contact_email ILIKE '%' || $3 || '%' OR o.supplier_reference ILIKE '%' || $3 || '%' OR EXISTS (SELECT 1 FROM payments sp WHERE sp.order_id = o.id AND sp.provider_reference ILIKE '%' || $3 || '%') OR EXISTS (SELECT 1 FROM delivery_attempts sa WHERE sa.order_id = o.id AND (sa.supplier_reference ILIKE '%' || $3 || '%' OR sa.request_id ILIKE '%' || $3 || '%')) OR st.store_name ILIKE '%' || $3 || '%')
        AND ($10::text IS NULL OR ($10 = 'main' AND NOT o.via_store) OR ($10 = 'store' AND o.via_store))
        AND ($11::bigint IS NULL OR (o.via_store AND o.agent_id = $11))
        AND ($4::text IS NULL OR ($4 = 'manual' AND o.status = 'queued' AND o.fulfilment_mode = 'manual') OR ($4 = 'review' AND o.status = 'needs_review') OR ($4 = 'failed' AND o.status = 'failed') OR ($4 = 'escalated' AND o.escalated AND o.status NOT IN ('successful','refunded')) OR ($4 = 'cancelled' AND o.cancelled_at IS NOT NULL) OR ($4 = 'trial' AND o.product_snapshot ? 'trial'))
        AND o.created_at BETWEEN $5 AND $6 AND ($7 OR NOT o.is_test)
      ORDER BY o.created_at ${queue ? 'ASC' : 'DESC'} LIMIT $8 OFFSET $9`, [status, network, search, queue || null, from, to, includeTest, limit, offset, sellerMode, sellerId]);
    const sellers = await q(`SELECT id, store_name, (parent_agent_id IS NOT NULL) AS reseller FROM agents WHERE slug IS NOT NULL AND status <> 'rejected' ORDER BY store_name`);
    return { orders: rows.map((o) => adminOrderRow(o, ctx)), sellers: sellers.map((x: any) => ({ id: Number(x.id), name: x.store_name, reseller: !!x.reseller })), page: pg, pageSize, total: rows[0]?.total ?? 0 };
  });

  r.get('/api/admin/orders/:ref', requirePerm('orders.view'), async (ctx) => {
    const o = await one(`SELECT o.*, u.full_name AS customer_name, u.email AS customer_email, u.id AS customer_id, a.referral_code AS agent_code,
        a.store_name AS agent_store, a.slug AS agent_slug, pa.store_name AS parent_store, cu.full_name AS cancelled_by_name
      FROM orders o LEFT JOIN users u ON u.id = o.user_id LEFT JOIN agents a ON a.id = o.agent_id LEFT JOIN agents pa ON pa.id = o.parent_agent_id
      LEFT JOIN users cu ON cu.id = o.cancelled_by_user_id WHERE o.reference = $1`, [ctx.params.ref.toUpperCase()]);
    if (!o) throw notFound('Order not found');
    const full = can(ctx.user, 'orders.fulfil');
    const [events, payments, attempts, refunds, tickets, product] = await Promise.all([
      q(`SELECT e.*, u.full_name AS actor_name FROM order_events e LEFT JOIN users u ON u.id = e.actor_user_id WHERE e.order_id = $1 ORDER BY e.id`, [o.id]),
      q(`SELECT id, provider, provider_reference, amount_minor, currency, status, channel, gateway_response, provider_fees_minor, is_test, verified_at, paid_at, created_at FROM payments WHERE order_id = $1 ORDER BY id`, [o.id]),
      q(`SELECT a.*, s.name AS supplier_name FROM delivery_attempts a JOIN suppliers s ON s.id = a.supplier_id WHERE a.order_id = $1 ORDER BY a.attempt_no`, [o.id]),
      q(`SELECT r.*, u.full_name AS reviewed_by FROM refunds r LEFT JOIN users u ON u.id = r.reviewed_by_user_id WHERE r.order_id = $1 ORDER BY r.id`, [o.id]),
      q(`SELECT reference, subject, status, created_at FROM support_tickets WHERE order_id = $1 ORDER BY id`, [o.id]),
      one(`SELECT id, name, manual_fulfilment_allowed, supplier_id, supplier_product_code FROM products WHERE id = $1`, [o.product_id]),
    ]);
    const last = attempts[attempts.length - 1];
    const byHand = o.payment_source !== 'wallet' && !!(await getSetting('policies')).refund_by_hand;
    const actions = {
      refundByHand: byHand,
      recordDelivery: full && (['queued', 'needs_review', 'failed'].includes(o.status)) && !(last && last.status === 'sending') && (product!.manual_fulfilment_allowed || last?.status === 'unknown' || last?.status === 'pending'),
      markFailed: full && ['queued', 'needs_review'].includes(o.status) && !(last && last.status === 'sending'),
      setRegistering: full && ['paid', 'queued', 'processing'].includes(o.status),
      sendAgain: full && ['paid', 'queued', 'needs_review', 'failed'].includes(o.status) && !!o.paid_at && !refunds.some((x: any) => ['requested', 'approved', 'processing', 'processed'].includes(x.status) && !x.reason.startsWith('Duplicate')),
      openRequest: !!(last && ['sending', 'pending', 'unknown'].includes(last.status)),
      cancel: full && ['queued', 'needs_review'].includes(o.status) && !attempts.some((a: any) => ['sending', 'pending', 'unknown', 'success'].includes(a.status)),
      retry: full && o.status === 'failed' && (!last || last.status === 'failed') && !refunds.some((x: any) => ['requested', 'approved', 'processing', 'processed'].includes(x.status) && !x.reason.startsWith('Duplicate')),
      refund: !byHand && can(ctx.user, 'refunds.manage') && o.status === 'failed' && !attempts.some((a: any) => ['sending', 'pending', 'unknown'].includes(a.status)) && (o.payment_source !== 'wallet' || !!o.user_id),
      refundToWallet: o.payment_source === 'wallet',
      refundNeeded: can(ctx.user, 'refunds.manage') && !o.free_code_id && (o.status === 'failed' || (['needs_review', 'queued'].includes(o.status) && !!o.paid_at && !(last && last.status === 'sending'))) && !refunds.some((x: any) => ['requested', 'approved', 'processing', 'processed'].includes(x.status)),
      investigate: can(ctx.user, 'orders.fulfil'),
      reconcile: full,
      escalate: true,
      supplierCheckRequired: last?.status === 'unknown' || (last?.status === 'pending' && o.status !== 'processing'),
    };
    return {
      order: {
        ...o, recipient_phone: full ? o.recipient_phone : maskPhone(o.recipient_phone), contact_email: isNoEmail(o.contact_email) ? '' : full ? o.contact_email : maskEmail(o.contact_email),
        access_token_hash: undefined, idempotency_key: undefined, statusLabel: STATUS_LABEL[o.status as OrderStatus],
      },
      product, events, payments, attempts, refunds, tickets, actions, record: full ? await orderRecord(Number(o.id)) : null,
    };
  });

  const note = zText(500, 5);
  r.post('/api/admin/orders/:ref/record-delivery', requirePerm('orders.fulfil'), async (ctx) => {
    const b = z.object({ confirmation_reference: z.string().trim().max(100).nullable().optional(), note, confirm: z.literal(true, { error: 'Tick the box to confirm the recipient actually received it' }) }).parse(ctx.body);
    await adminRecordDelivery(ctx, ctx.params.ref.toUpperCase(), { confirmationReference: b.confirmation_reference, note: b.note });
    return { ok: true };
  });
  r.post('/api/admin/orders/:ref/mark-failed', requirePerm('orders.fulfil'), async (ctx) => {
    const b = z.object({ reason: note, supplier_checked: z.boolean().optional() }).parse(ctx.body);
    await adminMarkFailed(ctx, ctx.params.ref.toUpperCase(), { reason: b.reason, supplierChecked: b.supplier_checked });
    return { ok: true };
  });
  r.post('/api/admin/orders/:ref/set-registering', requirePerm('orders.fulfil'), async (ctx) => {
    const b = z.object({ note }).parse(ctx.body);
    await adminSetRegistering(ctx, ctx.params.ref.toUpperCase(), b.note);
    return { ok: true };
  });
  r.post('/api/admin/orders/:ref/retry', requirePerm('orders.fulfil'), async (ctx) => { await adminRetry(ctx, ctx.params.ref.toUpperCase()); return { ok: true }; });
  r.post('/api/admin/orders/:ref/escalate', requirePerm('orders.view'), async (ctx) => {
    const b = z.object({ note }).parse(ctx.body);
    await adminEscalate(ctx, ctx.params.ref.toUpperCase(), b.note);
    return { ok: true };
  });
  r.post('/api/admin/orders/:ref/verify-payment', requirePerm('orders.fulfil'), async (ctx) => adminVerifyPayment(ctx, ctx.params.ref.toUpperCase()));
  r.post('/api/admin/orders/:ref/reconcile', requirePerm('orders.fulfil'), async (ctx) => ({ results: await adminReconcile(ctx, ctx.params.ref.toUpperCase()) }));
  r.post('/api/admin/orders/:ref/mark-refunded', requirePerm('refunds.manage'), async (ctx) => {
    const b = z.object({ note: note, refund_id: z.number().int().positive().optional() }).parse(ctx.body);
    await adminMarkRefunded(ctx, ctx.params.ref.toUpperCase(), { note: b.note, refundId: b.refund_id });
    return { ok: true };
  });
  r.post('/api/admin/orders/:ref/refund-needed', requirePerm('refunds.manage'), async (ctx) => {
    const b = z.object({ note, momo: zPhone.optional().nullable(), name: z.string().trim().max(80).optional().nullable(), supplierChecked: z.boolean().optional() }).parse(ctx.body);
    await adminRefundNeeded(ctx, ctx.params.ref.toUpperCase(), { note: b.note, momo: b.momo ?? null, name: b.name ?? null, supplierChecked: !!b.supplierChecked });
    return { ok: true };
  });
  r.post('/api/admin/orders/:ref/investigate', requirePerm('orders.fulfil'), async (ctx) => {
    const b = z.object({ on: z.boolean(), note }).parse(ctx.body);
    await adminSetInvestigation(ctx, ctx.params.ref.toUpperCase(), b);
    return { ok: true };
  });
  // "Verified always": the number is treated as verified from now on (a trial order was delivered, or the admin decided).
  r.post('/api/admin/numbers/verified', requirePerm('orders.fulfil'), async (ctx) => {
    const b = z.object({ phone: zPhone, note: z.string().trim().max(200).optional() }).parse(ctx.body);
    await q(`INSERT INTO verified_numbers (phone, note, added_by) VALUES ($1,$2,$3) ON CONFLICT (phone) DO UPDATE SET note = EXCLUDED.note`, [b.phone, b.note ?? null, ctx.user!.id]);
    await q(`UPDATE blocked_numbers SET blocked = false WHERE phone = $1`, [b.phone]).catch(() => {});
    await audit(ctx, 'number.verified_always', 'number', b.phone, null, b);
    return { ok: true };
  });

  r.get('/api/admin/numbers/verified', requirePerm('orders.view'), async () => ({
    items: await q(`SELECT phone, note, created_at FROM verified_numbers ORDER BY created_at DESC LIMIT 100`),
  }));
  r.delete('/api/admin/numbers/verified/:phone', requirePerm('orders.fulfil'), async (ctx) => {
    const phone = zPhone.parse(ctx.params.phone);
    await q(`DELETE FROM verified_numbers WHERE phone = $1`, [phone]);
    await audit(ctx, 'number.verified_removed', 'number', phone, null, {});
    return { ok: true };
  });

  r.post('/api/admin/orders/:ref/refund', requirePerm('refunds.manage'), async (ctx) => {
    const b = z.object({ reason: note, refund_id: z.number().int().positive().optional() }).parse(ctx.body);
    return adminRefund(ctx, ctx.params.ref.toUpperCase(), { reason: b.reason, refundId: b.refund_id });
  });

  // ---------- Payments, webhooks, refunds ----------
  r.get('/api/admin/payments', requirePerm('payments.view'), async (ctx) => {
    const { limit, offset, page: pg, pageSize } = page(ctx.query, 30);
    const status = ctx.query.get('status') || null;
    const search = (ctx.query.get('q') || '').trim() || null;
    const rows = await q(`SELECT py.id, py.provider_reference, py.amount_minor, py.currency, py.status, py.channel, py.gateway_response, py.provider_fees_minor, py.is_test, py.verified_at, py.paid_at, py.created_at,
        o.reference AS order_reference, o.status AS order_status, count(*) OVER()::int AS total
      FROM payments py JOIN orders o ON o.id = py.order_id
      WHERE ($1::text IS NULL OR py.status = $1) AND ($2::text IS NULL OR py.provider_reference ILIKE '%' || $2 || '%' OR o.reference ILIKE '%' || $2 || '%')
      ORDER BY py.id DESC LIMIT $3 OFFSET $4`, [status, search, limit, offset]);
    const summary = await one(`SELECT count(*) FILTER (WHERE status = 'success' AND NOT is_test)::int AS live_success, COALESCE(sum(amount_minor) FILTER (WHERE status = 'success' AND NOT is_test),0)::bigint AS live_received,
        COALESCE(sum(provider_fees_minor) FILTER (WHERE status = 'success' AND NOT is_test),0)::bigint AS live_fees,
        count(*) FILTER (WHERE status = 'failed')::int AS failed, count(*) FILTER (WHERE status = 'initialized')::int AS open FROM payments`);
    return { payments: rows, summary, page: pg, pageSize, total: rows[0]?.total ?? 0 };
  });

  r.get('/api/admin/payment-events', requirePerm('payments.view'), async (ctx) => {
    const { limit, offset } = page(ctx.query, 50);
    return { events: await q(`SELECT id, provider, event_type, provider_reference, signature_valid, processing_result, received_at, processed_at FROM payment_events ORDER BY id DESC LIMIT $1 OFFSET $2`, [limit, offset]) };
  });

  r.get('/api/admin/refunds', requirePerm('payments.view'), async (ctx) => ({
    refunds: await q(`SELECT r.*, o.reference AS order_reference, o.status AS order_status, u.full_name AS reviewed_by FROM refunds r JOIN orders o ON o.id = r.order_id
      LEFT JOIN users u ON u.id = r.reviewed_by_user_id WHERE ($1::text IS NULL OR r.status = $1) ORDER BY r.id DESC LIMIT 200`, [ctx.query.get('status') || null]),
  }));

  r.post('/api/admin/refunds/:id/reject', requirePerm('refunds.manage'), async (ctx) => {
    const id = zId.parse(ctx.params.id);
    const b = z.object({ note }).parse(ctx.body);
    await tx(async (db) => {
      const rf = await one('SELECT * FROM refunds WHERE id = $1 FOR UPDATE', [id], db);
      if (!rf) throw notFound('Refund not found');
      if (rf.status !== 'requested') throw conflict('Only open requests can be rejected');
      await db.query(`UPDATE refunds SET status = 'rejected', reviewed_by_user_id = $2, reviewed_at = now(), notes = $3, updated_at = now() WHERE id = $1`, [id, ctx.user!.id, b.note]);
      await audit(ctx, 'refund.reject', 'refund', id, { status: rf.status }, { status: 'rejected', note: b.note }, db);
    });
    return { ok: true };
  });

  r.get('/api/admin/reconciliation', requirePerm('payments.view'), async (ctx) => {
    const { from, to } = dateRange(ctx.query, 7);
    const rows = await q(`SELECT to_char(date_trunc('day', py.paid_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day, count(*)::int AS payments, COALESCE(sum(py.amount_minor),0)::bigint AS received,
        COALESCE(sum(py.provider_fees_minor),0)::bigint AS fees,
        count(*) FILTER (WHERE o.status = 'successful')::int AS delivered, count(*) FILTER (WHERE o.status IN ('failed','needs_review','queued','processing','paid'))::int AS unresolved,
        count(*) FILTER (WHERE o.status IN ('refunded','refund_pending'))::int AS refunded
      FROM payments py JOIN orders o ON o.id = py.order_id WHERE py.status = 'success' AND NOT py.is_test AND py.paid_at BETWEEN $1 AND $2 GROUP BY 1 ORDER BY 1 DESC`, [from, to]);
    const issues = await q(`SELECT o.reference, o.status, o.total_minor, o.updated_at FROM orders o WHERE NOT o.is_test AND o.status IN ('needs_review','failed','refund_pending') ORDER BY o.updated_at LIMIT 100`);
    return { days: rows, issues };
  });

  // ---------- Suppliers ----------
  r.get('/api/admin/suppliers', requirePerm('orders.view'), async () => {
    const rows = await q(`SELECT s.*, (SELECT count(*)::int FROM products p WHERE p.supplier_id = s.id) AS products,
        (SELECT count(*)::int FROM delivery_attempts a WHERE a.supplier_id = s.id) AS attempts,
        (SELECT count(*)::int FROM delivery_attempts a WHERE a.supplier_id = s.id AND a.status IN ('failed','unknown')) AS problem_attempts
      FROM suppliers s ORDER BY s.id`);
    return {
      suppliers: rows.map((s) => {
        const a = adapterFor(s.adapter);
        const missing = a ? a.missingConfig() : ['Unknown adapter'];
        return { ...s, automated: !!a?.automated, missingConfig: missing, connectionStatus: !a?.automated ? 'manual' : missing.length ? 'not_connected' : s.last_check_ok ? 'connected' : s.last_check_at ? 'check_failed' : 'untested' };
      }),
    };
  });

  // What this supplier charges us per bundle, next to our retail price (read-only, places no order).
  r.get('/api/admin/suppliers/:id/prices', requirePerm('suppliers.manage'), async (ctx) => {
    const s = await one('SELECT * FROM suppliers WHERE id = $1', [zId.parse(ctx.params.id)]);
    if (!s) throw notFound('Supplier not found');
    const a = adapterFor(s.adapter);
    if (!a?.priceList) return { ok: false, message: String(s.adapter).startsWith('datahub') ? 'Datahub does not share its prices through the connection, so none can be shown here. Look at your prices on the Datahub website and set your own selling prices under Products.' : 'This supplier has no price list to show.', items: [] };
    const res = await a.priceList().catch((e) => ({ ok: false, message: e instanceof Error ? e.message : 'failed', items: [] as any[] }));
    const ours = await q(`SELECT p.network_code, p.data_mb, (p.price_minor + p.fee_minor)::bigint AS retail FROM products p WHERE p.kind = 'data' AND p.status = 'live'`);
    const items = res.items.map((i: any) => {
      const mine = ours.find((o: any) => o.network_code === i.network && i.gb && o.data_mb === Math.round(i.gb * 1024));
      return { network: i.network, label: i.label, gb: i.gb, costMinor: i.priceMinor, retailMinor: mine ? Number(mine.retail) : null, marginMinor: mine ? Number(mine.retail) - i.priceMinor : null };
    }).sort((x: any, y: any) => x.network.localeCompare(y.network) || (x.gb ?? 0) - (y.gb ?? 0));
    return { ok: res.ok, message: res.message, items };
  });
  // The owner's daily/weekly audit: money in, what each supplier store used and has left, and profit.
  r.get('/api/admin/books', requirePerm('analytics.view'), async (ctx) => {
    const range = ctx.query.get('range') === 'week' ? 'week' : 'day';
    return booksAudit(range, ctx.query.get('day') || isoDay(new Date()), { liveBalances: ctx.query.get('live') === '1' });
  });
  r.post('/api/admin/books/topups', requirePerm('suppliers.manage'), async (ctx) => {
    const b = z.object({ supplier_id: zId, amount: z.number().positive().max(1_000_000), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), note: z.string().trim().max(200).optional() }).parse(ctx.body);
    if (!(await one('SELECT 1 FROM suppliers WHERE id = $1', [b.supplier_id]))) throw notFound('Supplier not found');
    const row = await one(`INSERT INTO supplier_topups (supplier_id, amount_minor, topped_up_at, note, created_by) VALUES ($1, $2, COALESCE($3::date, CURRENT_DATE) + (now()::time), $4, $5) RETURNING id`,
      [b.supplier_id, Math.round(b.amount * 100), b.date ?? null, b.note || null, ctx.user?.id ?? null]);
    await audit(ctx, 'supplier.topup', 'supplier', b.supplier_id, null, { amountMinor: Math.round(b.amount * 100) });
    return { ok: true, id: Number(row.id) };
  });
  r.delete('/api/admin/books/topups/:id', requirePerm('suppliers.manage'), async (ctx) => {
    const id = zId.parse(ctx.params.id);
    await q('DELETE FROM supplier_topups WHERE id = $1', [id]);
    await audit(ctx, 'supplier.topup_removed', 'supplier_topup', id, null, null);
    return { ok: true };
  });
  r.post('/api/admin/suppliers/:id/test', requirePerm('suppliers.manage'), async (ctx) => {
    const s = await one('SELECT * FROM suppliers WHERE id = $1', [zId.parse(ctx.params.id)]);
    if (!s) throw notFound('Supplier not found');
    const a = adapterFor(s.adapter);
    const res = a ? await a.testConnection().catch((e) => ({ ok: false, message: e instanceof Error ? e.message : 'failed', balanceMinor: null })) : { ok: false, message: 'Unknown adapter' };
    const balance = (res as any).balanceMinor ?? null;
    await q(`UPDATE suppliers SET last_check_at = now(), last_check_ok = $2, last_check_message = $3, balance_minor = $4, balance_checked_at = CASE WHEN $4::bigint IS NULL THEN balance_checked_at ELSE now() END, updated_at = now() WHERE id = $1`,
      [s.id, res.ok, res.message, balance]);
    await audit(ctx, 'supplier.test', 'supplier', s.id, null, res);
    return { result: res };
  });

  r.patch('/api/admin/suppliers/:id', requirePerm('suppliers.manage'), async (ctx) => {
    const id = zId.parse(ctx.params.id);
    const b = z.object({ is_enabled: z.boolean(), notes: z.string().trim().max(1000).nullable() }).parse(ctx.body);
    const before = await one('SELECT * FROM suppliers WHERE id = $1', [id]);
    if (!before) throw notFound('Supplier not found');
    if (b.is_enabled && adapterFor(before.adapter)?.automated && adapterFor(before.adapter)!.missingConfig().length) throw conflict('This supplier is not connected yet, so it cannot be enabled.');
    await q('UPDATE suppliers SET is_enabled = $2, notes = $3, updated_at = now() WHERE id = $1', [id, b.is_enabled, b.notes]);
    await audit(ctx, 'supplier.update', 'supplier', id, { is_enabled: before.is_enabled, notes: before.notes }, b);
    return { ok: true };
  });

  r.get('/api/admin/suppliers/:id/attempts', requirePerm('orders.view'), async (ctx) => ({
    attempts: await q(`SELECT a.id, a.attempt_no, a.request_id, a.status, a.supplier_reference, a.error_message, a.started_at, a.completed_at, o.reference AS order_reference
      FROM delivery_attempts a JOIN orders o ON o.id = a.order_id WHERE a.supplier_id = $1 ORDER BY a.id DESC LIMIT 100`, [zId.parse(ctx.params.id)]),
  }));

  // ---------- Customers ----------
  r.get('/api/admin/customers', requirePerm('customers.view'), async (ctx) => {
    const { limit, offset, page: pg, pageSize } = page(ctx.query, 25);
    const search = (ctx.query.get('q') || '').trim() || null;
    const kind = ['customer', 'agent', 'subagent', 'suspended'].includes(ctx.query.get('kind') || '') ? ctx.query.get('kind')! : null;
    const full = can(ctx.user, 'customers.restrict');
    const rows = await q(`SELECT u.id, u.full_name, u.email, u.phone, u.status, u.created_at, u.last_login_at,
        ag.id AS agent_id, ag.status AS agent_status, ag.store_name,
        CASE WHEN ag.id IS NULL THEN 'Customer' WHEN ag.parent_agent_id IS NOT NULL THEN 'Sub-agent' ELSE 'Agent' END AS kind,
        (SELECT count(*)::int FROM orders o WHERE o.user_id = u.id AND o.status IN ${MONEY_IN}) AS paid_orders,
        (SELECT COALESCE(sum(total_minor),0)::bigint FROM orders o WHERE o.user_id = u.id AND o.status = 'successful') AS spent,
        (SELECT COALESCE(sum(amount_minor),0)::bigint FROM wallet_ledger l WHERE l.user_id = u.id) AS wallet_minor,
        count(*) OVER()::int AS total
      FROM users u LEFT JOIN agents ag ON ag.user_id = u.id
      WHERE u.role = 'customer' AND u.email NOT LIKE 'deleted-%@deleted.invalid'
        AND ($1::text IS NULL OR u.full_name ILIKE '%' || $1 || '%' OR u.email ILIKE '%' || $1 || '%' OR u.phone LIKE '%' || $1 || '%' OR ag.store_name ILIKE '%' || $1 || '%')
        AND ($4::text IS NULL OR ($4 = 'customer' AND ag.id IS NULL) OR ($4 = 'agent' AND ag.id IS NOT NULL AND ag.parent_agent_id IS NULL)
             OR ($4 = 'subagent' AND ag.parent_agent_id IS NOT NULL) OR ($4 = 'suspended' AND u.status = 'restricted'))
      ORDER BY u.created_at DESC LIMIT $2 OFFSET $3`, [search, limit, offset, kind]);
    return { customers: rows.map((c) => ({ ...c, email: full ? c.email : maskEmail(c.email), phone: full ? c.phone : maskPhone(c.phone) })), page: pg, pageSize, total: rows[0]?.total ?? 0 };
  });

  r.get('/api/admin/customers/:id', requirePerm('customers.view'), async (ctx) => {
    const id = zId.parse(ctx.params.id);
    const u = await one(`SELECT id, full_name, email, phone, role, status, restricted_reason, created_at, last_login_at FROM users WHERE id = $1`, [id]);
    if (!u) throw notFound('Customer not found');
    const agent = await one(`SELECT a.id, a.store_name, a.slug, a.status, a.parent_agent_id, p.store_name AS parent_store FROM agents a LEFT JOIN agents p ON p.id = a.parent_agent_id WHERE a.user_id = $1`, [id]);
    const orders = await q(`SELECT o.*, NULL AS customer_name, (SELECT status FROM payments py WHERE py.order_id = o.id ORDER BY (py.status='success') DESC, py.id DESC LIMIT 1) AS payment_status FROM orders o WHERE o.user_id = $1 ORDER BY o.created_at DESC LIMIT 50`, [id]);
    const tickets = await q(`SELECT reference, subject, status, created_at FROM support_tickets WHERE user_id = $1 ORDER BY id DESC LIMIT 50`, [id]);
    const actions = await q(`SELECT a.action, a.after_data, a.created_at, x.full_name AS actor FROM audit_logs a LEFT JOIN users x ON x.id = a.actor_user_id WHERE a.entity_type = 'user' AND a.entity_id = $1 ORDER BY a.id DESC LIMIT 50`, [String(id)]);
    const full = can(ctx.user, 'customers.restrict');
    const ledger = await q(`SELECT l.id, l.type, l.amount_minor, l.note, l.created_at, o.reference AS order_reference, d.reference AS deposit_reference, x.full_name AS created_by_name
      FROM wallet_ledger l LEFT JOIN orders o ON o.id = l.order_id LEFT JOIN wallet_deposits d ON d.id = l.deposit_id LEFT JOIN users x ON x.id = l.created_by
      WHERE l.user_id = $1 ORDER BY l.id DESC LIMIT 100`, [id]);
    const deposits = await q(`SELECT reference, amount_minor, status, channel, created_at, paid_at FROM wallet_deposits WHERE user_id = $1 AND status <> 'success' ORDER BY id DESC LIMIT 20`, [id]);
    return {
      customer: { ...u, email: full ? u.email : maskEmail(u.email), phone: full ? u.phone : maskPhone(u.phone) }, agent, canDelete: can(ctx.user, 'team.manage'), orders: orders.map((o) => adminOrderRow(o, ctx)), tickets, actions,
      wallet: { balanceMinor: await walletBalance(id), ledger, openDeposits: deposits, canAdjust: can(ctx.user, 'refunds.manage') },
    };
  });

  // Manual wallet adjustment (e.g. a MoMo transfer received outside Paystack, or a correction). Reason required, audited.
  r.post('/api/admin/customers/:id/wallet', requirePerm('refunds.manage'), async (ctx) => {
    const id = zId.parse(ctx.params.id);
    const b = z.object({ amount_minor: z.number().int().refine((v) => v !== 0, 'Enter an amount other than zero').refine((v) => Math.abs(v) <= 1_000_000, 'At most GHS 10,000.00 at a time'), reason: zText(300, 5) }).parse(ctx.body);
    return adminAdjustWallet(ctx, id, b.amount_minor, b.reason);
  });

  r.get('/api/admin/wallet/deposits', requirePerm('payments.view'), async (ctx) => {
    const { limit, offset, page: pg, pageSize } = page(ctx.query, 30);
    const status = ctx.query.get('status') || null;
    const rows = await q(`SELECT d.id, d.reference, d.amount_minor, d.status, d.channel, d.gateway_response, d.provider_fees_minor, d.is_test, d.created_at, d.paid_at, d.verified_at,
        u.id AS user_id, u.full_name, count(*) OVER()::int AS total
      FROM wallet_deposits d JOIN users u ON u.id = d.user_id WHERE ($1::text IS NULL OR d.status = $1) ORDER BY d.id DESC LIMIT $2 OFFSET $3`, [status, limit, offset]);
    const summary = await one(`SELECT COALESCE(sum(amount_minor) FILTER (WHERE status = 'success' AND NOT is_test),0)::bigint AS live_received,
        (SELECT COALESCE(sum(amount_minor),0)::bigint FROM wallet_ledger) AS total_balances, count(*) FILTER (WHERE status = 'needs_review')::int AS needs_review FROM wallet_deposits`);
    return { deposits: rows, summary, page: pg, pageSize, total: rows[0]?.total ?? 0 };
  });

  r.post('/api/admin/wallet/deposits/:ref/check', requirePerm('payments.view'), async (ctx) => {
    const result = await confirmDeposit(String(ctx.params.ref).toUpperCase(), 'admin');
    await audit(ctx, 'wallet.deposit_check', 'wallet_deposit', ctx.params.ref, null, { result });
    return { result };
  });

  r.post('/api/admin/customers/:id/restrict', requirePerm('customers.restrict'), async (ctx) => {
    const id = zId.parse(ctx.params.id);
    const b = z.object({ reason: note }).parse(ctx.body);
    await tx(async (db) => {
      const u = await one('SELECT * FROM users WHERE id = $1 FOR UPDATE', [id], db);
      if (!u) throw notFound('User not found');
      if (u.role !== 'customer' && !can(ctx.user, 'team.manage')) throw forbidden('Only owners can restrict team members');
      if (u.id === ctx.user!.id) throw conflict('You cannot restrict your own account');
      if (u.role === 'owner') {
        const owners = await one<{ n: number }>(`SELECT count(*)::int AS n FROM users WHERE role = 'owner' AND status = 'active'`, [], db);
        if (owners!.n <= 1) throw conflict('You cannot restrict the last active owner');
      }
      await db.query(`UPDATE users SET status = 'restricted', restricted_reason = $2, updated_at = now() WHERE id = $1`, [id, b.reason]);
      await db.query(`UPDATE agents SET status = 'suspended', updated_at = now() WHERE user_id = $1 AND status IN ('active','paused')`, [id]);
      await revokeAllSessions(id, null, db);
      await audit(ctx, 'user.restrict', 'user', id, { status: u.status }, { status: 'restricted', reason: b.reason }, db);
    });
    return { ok: true };
  });

  r.post('/api/admin/customers/:id/restore', requirePerm('customers.restrict'), async (ctx) => {
    const id = zId.parse(ctx.params.id);
    await tx(async (db) => {
      const u = await one('SELECT * FROM users WHERE id = $1 FOR UPDATE', [id], db);
      if (!u) throw notFound('User not found');
      if (u.role !== 'customer' && !can(ctx.user, 'team.manage')) throw forbidden('Only owners can restore team members');
      await db.query(`UPDATE users SET status = 'active', restricted_reason = NULL, updated_at = now() WHERE id = $1`, [id]);
      await db.query(`UPDATE agents SET status = 'active', updated_at = now() WHERE user_id = $1 AND status = 'suspended'`, [id]);
      await audit(ctx, 'user.restore', 'user', id, { status: u.status }, { status: 'active' }, db);
    });
    return { ok: true };
  });

  // Close an account for good: the person can never sign in again and their personal details are wiped.
  // Money and order history is kept (it is the shop's record), shown as "Deleted account".
  r.post('/api/admin/customers/:id/delete', requirePerm('team.manage'), async (ctx) => {
    const id = zId.parse(ctx.params.id);
    const b = z.object({ confirm: z.literal('DELETE'), reason: note }).parse(ctx.body);
    await tx(async (db) => {
      const u = await one('SELECT * FROM users WHERE id = $1 FOR UPDATE', [id], db);
      if (!u) throw notFound('Account not found');
      if (u.role !== 'customer') throw forbidden('Team members are removed from the Team page');
      if (u.id === ctx.user!.id) throw conflict('You cannot delete your own account');
      const bal = await walletBalance(id);
      if (bal !== 0) throw conflict(`This account still has ${(bal / 100).toFixed(2)} GHS in its wallet. Clear it (refund or adjust) first.`);
      const open = await one<{ n: number }>(`SELECT count(*)::int AS n FROM orders WHERE user_id = $1 AND status IN ('paid','queued','processing','needs_review','refund_pending')`, [id], db);
      if (open!.n > 0) throw conflict(`This account has ${open!.n} order(s) still being handled. Finish them first.`);
      const ag = await one<{ id: number }>('SELECT id FROM agents WHERE user_id = $1 FOR UPDATE', [id], db);
      if (ag) {
        const ab = await agentBalance(ag.id, db);
        if (ab !== 0) throw conflict(`This agent still has ${(ab / 100).toFixed(2)} GHS profit balance. Pay out or adjust it first.`);
        const wd = await one<{ n: number }>(`SELECT count(*)::int AS n FROM agent_withdrawals WHERE agent_id = $1 AND status IN ('requested','processing')`, [ag.id], db);
        if (wd!.n > 0) throw conflict('This agent has a withdrawal waiting. Pay or reject it first.');
        const subs = await one<{ n: number }>(`SELECT count(*)::int AS n FROM agents WHERE parent_agent_id = $1 AND status IN ('active','pending','paused','suspended','pending_payment')`, [ag.id], db);
        if (subs!.n > 0) throw conflict('This agent still has sub-agents. Delete or move them first.');
        await db.query(`UPDATE agents SET status = 'rejected', name = 'Deleted account', phone = '', store_name = 'Closed store', slug = 'closed-' || id, updated_at = now() WHERE id = $1`, [ag.id]);
      }
      await db.query(`UPDATE users SET full_name = 'Deleted account', email = $2, phone = NULL, password_hash = $3, status = 'restricted', restricted_reason = $4, updated_at = now() WHERE id = $1`,
        [id, `deleted-${id}@deleted.invalid`, 'x:' + randomToken(24), 'Deleted: ' + b.reason]);
      await db.query('DELETE FROM push_subscriptions WHERE user_id = $1', [id]);
      await revokeAllSessions(id, null, db);
      await audit(ctx, 'user.delete', 'user', id, { name: u.full_name, was_agent: !!ag }, { reason: b.reason }, db);
    });
    return { ok: true };
  });

  r.post('/api/admin/customers/:id/reset-link', requirePerm('customers.restrict'), async (ctx) => {
    const id = zId.parse(ctx.params.id);
    const u = await one('SELECT id, role FROM users WHERE id = $1', [id]);
    if (!u) throw notFound('User not found');
    if (u.role !== 'customer' && !can(ctx.user, 'team.manage')) throw forbidden();
    const token = randomToken(32);
    await q(`INSERT INTO password_reset_tokens (user_id, token_hash, created_by_admin_id, expires_at) VALUES ($1,$2,$3, now() + interval '24 hours')`, [id, sha256(token), ctx.user!.id]);
    await audit(ctx, 'user.reset_link', 'user', id, null, { expires_hours: 24 });
    return { link: `${config.publicBaseUrl}/reset-password?token=${token}`, expiresInHours: 24 };
  });

  // ---------- Support ----------
  r.get('/api/admin/tickets', requirePerm('support.reply'), async (ctx) => {
    const status = ctx.query.get('status') || null;
    return {
      tickets: await q(`SELECT t.id, t.reference, t.subject, t.category, t.status, t.email, t.name, t.created_at, t.updated_at, o.reference AS order_reference,
          (SELECT author_type FROM support_messages m WHERE m.ticket_id = t.id ORDER BY m.id DESC LIMIT 1) AS last_author
        FROM support_tickets t LEFT JOIN orders o ON o.id = t.order_id WHERE ($1::text IS NULL OR t.status = $1)
        ORDER BY CASE t.status WHEN 'open' THEN 0 WHEN 'awaiting_customer' THEN 1 ELSE 2 END, t.updated_at DESC LIMIT 200`, [status]),
    };
  });

  r.get('/api/admin/tickets/:ref', requirePerm('support.reply'), async (ctx) => {
    const t = await one(`SELECT t.*, o.reference AS order_reference, o.status AS order_status FROM support_tickets t LEFT JOIN orders o ON o.id = t.order_id WHERE t.reference = $1`, [ctx.params.ref.toUpperCase()]);
    if (!t) throw notFound('Ticket not found');
    const messages = await q(`SELECT m.author_type, m.body, m.created_at, u.full_name AS author_name FROM support_messages m LEFT JOIN users u ON u.id = m.author_user_id WHERE m.ticket_id = $1 ORDER BY m.id`, [t.id]);
    return { ticket: { ...t, access_token_hash: undefined }, messages };
  });

  r.post('/api/admin/tickets/:ref/reply', requirePerm('support.reply'), async (ctx) => {
    const b = z.object({ message: zText(4000, 2), status: z.enum(['open', 'awaiting_customer', 'resolved', 'closed']).optional() }).parse(ctx.body);
    await tx(async (db) => {
      const t = await one('SELECT * FROM support_tickets WHERE reference = $1 FOR UPDATE', [ctx.params.ref.toUpperCase()], db);
      if (!t) throw notFound('Ticket not found');
      await db.query(`INSERT INTO support_messages (ticket_id, author_type, author_user_id, body) VALUES ($1,'admin',$2,$3)`, [t.id, ctx.user!.id, b.message]);
      await db.query(`UPDATE support_tickets SET status = $2, updated_at = now() WHERE id = $1`, [t.id, b.status ?? 'awaiting_customer']);
      if (t.user_id) await db.query(`INSERT INTO notifications (user_id, type, title, body) VALUES ($1,'ticket_reply',$2,$3)`, [t.user_id, `Reply on ticket ${t.reference}`, b.message.slice(0, 300)]);
      await audit(ctx, 'ticket.reply', 'ticket', t.reference, { status: t.status }, { status: b.status ?? 'awaiting_customer' }, db);
    });
    return { ok: true };
  });

  r.post('/api/admin/tickets/:ref/status', requirePerm('support.reply'), async (ctx) => {
    const b = z.object({ status: z.enum(['open', 'awaiting_customer', 'resolved', 'closed']) }).parse(ctx.body);
    const t = await one('SELECT * FROM support_tickets WHERE reference = $1', [ctx.params.ref.toUpperCase()]);
    if (!t) throw notFound('Ticket not found');
    await q(`UPDATE support_tickets SET status = $2, updated_at = now() WHERE id = $1`, [t.id, b.status]);
    await q(`INSERT INTO support_messages (ticket_id, author_type, author_user_id, body) VALUES ($1,'system',$2,$3)`, [t.id, ctx.user!.id, `Status changed to ${b.status.replace('_', ' ')}`]);
    await audit(ctx, 'ticket.status', 'ticket', t.reference, { status: t.status }, b);
    return { ok: true };
  });

  // ---------- Settings & integrations ----------
  r.get('/api/admin/settings', requirePerm('orders.view'), async () => {
    const s = await getSettings();
    const suppliers = await q('SELECT code, name, is_enabled, adapter, last_check_ok FROM suppliers ORDER BY id');
    return {
      settings: s,
      integrations: {
        payments: { provider: 'Paystack', mode: paymentsMode(), webhookUrl: `${config.publicBaseUrl}/api/webhooks/paystack`, callbackUrl: `${config.publicBaseUrl}/order/…` },
        email: { configured: emailConfigured(), provider: 'Resend' },
        sms: await smsStatus().then((x) => ({ configured: x.connected, note: x.connected ? `${x.name} connected` : `${x.name} not connected (${x.envKey})` })),
        suppliers: suppliers.map((x) => ({ ...x, connected: adapterFor(x.adapter)?.automated ? adapterFor(x.adapter)!.missingConfig().length === 0 && !!x.last_check_ok : null })),
        publicBaseUrl: config.publicBaseUrl,
      },
    };
  });

  // The owner's morning report: how it is set, whether each copy really went out, and a look at it before morning.
  r.get('/api/admin/morning-report', requirePerm('analytics.view'), async () => morningStatus());
  r.get('/api/admin/morning-report/preview', requirePerm('analytics.view'), rateLimit('morning-preview', 20, 10 * 60_000), async () => morningReport(new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)));
  r.put('/api/admin/morning-report', requirePerm('settings.manage'), async (ctx) => {
    const b = settingSchemas.morning_report.parse(ctx.body); const before = await putSetting('morning_report', b, ctx.user!.id); await audit(ctx, 'settings.update', 'setting', 'morning_report', before, b); return morningStatus();
  });
  r.put('/api/admin/settings/:key', requirePerm('settings.manage'), async (ctx) => {
    const key = ctx.params.key as SettingKey;
    const schema = settingSchemas[key];
    if (!schema) throw notFound('Unknown setting');
    if (key === 'business' && ctx.user!.role !== 'owner' && (ctx.body?.show_founders !== undefined)) {
      const cur = (await getSettings()).business;
      if (ctx.body.show_founders !== cur.show_founders) throw forbidden('Only owners can change whether founders are shown publicly');
    }
    if (key === 'pay_later') throw forbidden('Use Admin → Pay later to change it');
    if (key === 'bonus') throw forbidden('Use Admin → Referral bonus wallet to change it');
    if (key === 'margin') throw forbidden('Use Admin → Minimum profit to change it');
    if (key === 'guard') throw forbidden('Use Admin → Emergency control to change it');
    if (key === 'agent_wheel') throw forbidden('Use Admin → Agents → Spin wheel to change it');
    if (key === 'security' || key === 'routing') throw forbidden(key === 'security' ? 'Use Admin → Security to change two-step settings' : 'Use Admin → Suppliers & routing to change routing');
    const value = schema.parse(ctx.body) as any;
    if (key === 'rewards') await assertBonusPrizeFits(value.referral?.join_bonus, await bonusOn());
    const assetIds = key === 'brand' ? [value.logo_asset_id] : key === 'homepage' ? [value.banner?.image_asset_id, ...(value.flyers ?? []).map((f: any) => f.image_asset_id)] : [];
    for (const id of assetIds.filter(Boolean)) if (!(await one('SELECT 1 FROM site_assets WHERE id = $1', [id]))) throw notFound('Uploaded image not found. Upload it again.');
    const before = await putSetting(key, value, ctx.user!.id);
    if (key === 'eta') clearEtaCache();
    await audit(ctx, 'settings.update', 'setting', key, before, value);
    return { ok: true, value };
  });

  // ---------- Team (owners only) ----------
  r.get('/api/admin/team', requirePerm('team.manage'), async () => ({
    members: await q(`SELECT id, full_name, email, phone, role, status, last_login_at, created_at FROM users WHERE role <> 'customer' ORDER BY created_at`),
    invites: await q(`SELECT i.id, i.label, i.role, i.expires_at, i.used_at, i.created_at, u.full_name AS used_by FROM admin_invites i LEFT JOIN users u ON u.id = i.used_by_user_id ORDER BY i.id DESC LIMIT 50`),
  }));

  r.post('/api/admin/team/invites', requirePerm('team.manage'), async (ctx) => {
    const b = z.object({ label: zText(80, 2), role: z.enum(['support', 'admin', 'owner']) }).parse(ctx.body);
    const token = randomToken(32);
    const inv = await one(`INSERT INTO admin_invites (token_hash, role, label, expires_at, created_by_user_id) VALUES ($1,$2,$3, now() + interval '72 hours', $4) RETURNING id, expires_at`, [sha256(token), b.role, b.label, ctx.user!.id]);
    await audit(ctx, 'team.invite', 'admin_invite', inv.id, null, b);
    alertAdmins('New team invite made', `${ctx.user!.full_name} made an invite link for "${b.label}" as ${b.role}. If this was not you, change your password now and tell us at once, before the link is used.`);
    return { link: `${config.publicBaseUrl}/admin/invite/${token}`, expiresAt: inv.expires_at };
  });

  r.post('/api/admin/team/:id/role', requirePerm('team.manage'), async (ctx) => {
    const id = zId.parse(ctx.params.id);
    const b = z.object({ role: z.enum(['customer', 'support', 'admin', 'owner']) }).parse(ctx.body);
    await tx(async (db) => {
      const u = await one('SELECT * FROM users WHERE id = $1 FOR UPDATE', [id], db);
      if (!u) throw notFound('User not found');
      if (u.id === ctx.user!.id) throw conflict('You cannot change your own role');
      if (u.role === 'owner' && b.role !== 'owner') {
        const owners = await one<{ n: number }>(`SELECT count(*)::int AS n FROM users WHERE role = 'owner' AND status = 'active'`, [], db);
        if (owners!.n <= 1) throw conflict('There must always be at least one owner');
      }
      await db.query('UPDATE users SET role = $2, updated_at = now() WHERE id = $1', [id, b.role]);
      await revokeAllSessions(id, null, db);
      await audit(ctx, 'team.role_change', 'user', id, { role: u.role }, { role: b.role }, db);
      alertAdmins('A team role was changed', `${ctx.user!.full_name} changed ${u.full_name} from ${u.role} to ${b.role}. If this was not you, change your password now.`);
    });
    return { ok: true };
  });

  // ---------- Audit log ----------
  r.get('/api/admin/audit', requirePerm('audit.view'), async (ctx) => {
    const { limit, offset, page: pg, pageSize } = page(ctx.query, 50);
    const rows = await q(`SELECT a.id, a.action, a.entity_type, a.entity_id, a.before_data, a.after_data, a.ip, a.created_at, u.full_name AS actor, count(*) OVER()::int AS total
      FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_user_id WHERE ($1::text IS NULL OR a.entity_type = $1) ORDER BY a.id DESC LIMIT $2 OFFSET $3`, [ctx.query.get('entity') || null, limit, offset]);
    return { entries: rows, page: pg, pageSize, total: rows[0]?.total ?? 0 };
  });

  // ---------- Agents ----------
  r.get('/api/admin/agents', requirePerm('agents.manage'), async (ctx) => {
    const status = ctx.query.get('status') || null;
    const includeTest = paymentsMode() !== 'live';
    return {
      agents: await q(`SELECT a.id, a.user_id, a.birth_date, a.name, a.phone, a.referral_code, a.status, a.store_name, a.slug, a.plan, a.fee_minor, a.paid_until, a.parent_agent_id, a.level, a.commission_bps, a.created_at,
          u.email, p.store_name AS parent_store,
          COALESCE((SELECT sum(amount_minor) FROM agent_ledger l WHERE l.agent_id = a.id),0)::bigint AS balance_minor,
          (SELECT count(*)::int FROM orders o WHERE o.agent_id = a.id AND o.via_store AND o.status = 'successful' AND ($2 OR NOT o.is_test)) AS sales,
          (SELECT COALESCE(sum(total_minor),0)::bigint FROM orders o WHERE o.agent_id = a.id AND o.via_store AND o.status = 'successful' AND ($2 OR NOT o.is_test)) AS sales_minor,
          (SELECT count(*)::int FROM agents s WHERE s.parent_agent_id = a.id AND s.status <> 'rejected') AS subagents,
          COALESCE((SELECT sum(amount_minor) FROM agent_ledger l WHERE l.agent_id = a.id AND l.type IN ('sale_profit','profit_reversal')),0)::bigint AS own_profit_minor,
          COALESCE((SELECT sum(amount_minor) FROM agent_ledger l WHERE l.agent_id = a.id AND l.type = 'sub_profit'),0)::bigint AS team_profit_minor
        FROM agents a LEFT JOIN users u ON u.id = a.user_id LEFT JOIN agents p ON p.id = a.parent_agent_id
        WHERE ($1::text IS NULL OR a.status = $1) ORDER BY (a.status = 'pending') DESC, a.id DESC`, [status, includeTest]),
      withdrawals: await q(`SELECT w.*, a.name AS agent_name, a.store_name, a.referral_code,
          COALESCE((SELECT sum(amount_minor) FROM agent_ledger l WHERE l.agent_id = a.id AND l.type IN ('sale_profit','sub_profit','sub_fee','profit_reversal')),0)::bigint AS earned_minor,
          COALESCE((SELECT sum(amount_minor) FROM agent_ledger l WHERE l.agent_id = a.id),0)::bigint AS balance_minor
        FROM agent_withdrawals w JOIN agents a ON a.id = w.agent_id ORDER BY (w.status IN ('requested','processing')) DESC, w.id DESC LIMIT 200`),
      profitTotals: await one(`SELECT COALESCE(sum(amount_minor) FILTER (WHERE l.type IN ('sale_profit','profit_reversal') AND a.parent_agent_id IS NULL),0)::bigint AS agents_minor,
          COALESCE(sum(amount_minor) FILTER (WHERE l.type IN ('sale_profit','profit_reversal') AND a.parent_agent_id IS NOT NULL),0)::bigint AS subagents_minor,
          COALESCE(sum(amount_minor) FILTER (WHERE l.type = 'sub_profit'),0)::bigint AS from_team_minor,
          COALESCE(-sum(amount_minor) FILTER (WHERE l.type = 'withdrawal'),0)::bigint AS withdrawn_minor
        FROM agent_ledger l JOIN agents a ON a.id = l.agent_id`),
      counts: await one(`SELECT count(*) FILTER (WHERE status = 'pending')::int AS pending, count(*) FILTER (WHERE status = 'active')::int AS active,
          (SELECT count(*)::int FROM agent_withdrawals WHERE status IN ('requested','processing')) AS open_withdrawals FROM agents`),
      legacyAgents: (await one(`SELECT to_regclass('legacy_agents') IS NOT NULL AS has`))!.has ? (await one<{ n: number }>('SELECT count(*)::int AS n FROM legacy_agents'))!.n : 0,
    };
  });


  // ---------- Alerts for the owner and admins ----------
  // The same alerts that go to email and phone. Each person reads and clears only their own. Stopped hacking attempts are kept apart so they never hide money.
  const HACK = `n.title = 'Blocked a hacking attempt'`; const MINE = `n.user_id = $1 AND n.channel = 'in_app' AND n.type IN ('admin_alert','owner_report','subagent_applied')`;
  const zKind = z.enum(['work', 'security']).catch('work');
  r.get('/api/admin/alerts/count', requireStaff, async (ctx) => ({ unread: (await one<{ n: number }>(`SELECT count(*)::int AS n FROM notifications n WHERE ${MINE} AND NOT ${HACK} AND n.read_at IS NULL`, [ctx.user!.id]))!.n }));
  r.get('/api/admin/alerts', requireStaff, async (ctx) => {
    const kind = zKind.parse(ctx.query.get('kind') ?? 'work');
    const rows = await q(`SELECT n.id, n.title, n.body, n.read_at, n.created_at FROM notifications n WHERE ${MINE} AND ${kind === 'security' ? '' : 'NOT '}${HACK} ORDER BY n.id DESC LIMIT 100`, [ctx.user!.id]);
    return { alerts: rows.map((x: any) => ({ id: Number(x.id), kind, title: x.title, body: x.body, read: !!x.read_at, at: x.created_at })) };
  });
  r.post('/api/admin/alerts/read', requireStaff, async (ctx) => {
    const b = z.object({ kind: z.enum(['work', 'security']), up_to: zId }).parse(ctx.body);
    await q(`UPDATE notifications n SET read_at = now() WHERE ${MINE} AND ${b.kind === 'security' ? '' : 'NOT '}${HACK} AND n.id <= $2 AND n.read_at IS NULL`, [ctx.user!.id, b.up_to]);
    return { ok: true };
  });

  // ---------- Announcement banners for agents and resellers ----------
  const annItem = z.object({
    id: z.string().trim().min(1).max(20), title: z.string().trim().max(80), text: z.string().trim().min(1, 'Write the announcement').max(600),
    audience: z.enum(['all', 'agents', 'resellers', 'customers', 'everyone']), tone: z.enum(['green', 'gold', 'blue', 'red']),
    link_label: z.string().trim().max(30).optional(), active: z.boolean(),
    link_url: z.string().trim().max(300).regex(/^(\/[A-Za-z0-9\-_/?=&#.%]*|https:\/\/[^\s]+)?$/, 'The link must start with / or https://').optional(),
    ends_at: z.string().trim().max(40).optional(),
  });
  r.get('/api/admin/agent-announcements', requirePerm('agents.manage'), async () => ({ items: (await getSetting('agents'))?.announcements ?? [] }));
  r.put('/api/admin/agent-announcements', requirePerm('agents.manage'), async (ctx) => {
    const b = z.object({ items: z.array(annItem).max(10) }).parse(ctx.body);
    const cur = await getSetting('agents');
    await putSetting('agents', { ...cur, announcements: b.items } as any, ctx.user!.id);
    await audit(ctx, 'agents.announcements', 'setting', 'agents', null, { count: b.items.length });
    return { ok: true };
  });

  // ---------- Numbers we could not take payment for (not verified by the supplier) ----------
  r.get('/api/admin/blocked-numbers', requirePerm('orders.view'), async (ctx) => {
    const term = String(ctx.query?.get?.('q') ?? '').replace(/\D/g, '');
    const rows = await q(`SELECT b.id, b.phone, b.network_code, b.attempts, b.first_seen, b.last_seen, b.last_source, b.blocked, b.state, a.store_name,
        EXISTS (SELECT 1 FROM orders o WHERE o.recipient_phone = b.phone AND o.status = 'successful' AND o.delivered_at > b.first_seen) AS verified_since
      FROM blocked_numbers b LEFT JOIN agents a ON a.id = b.last_store_id
      WHERE ($1 = '' OR b.phone LIKE '%' || $1 || '%') ORDER BY b.last_seen DESC LIMIT 1000`, [term]);
    return { total: rows.length, items: rows.map((x: any) => ({ id: Number(x.id), phone: x.phone, network: x.network_code, attempts: Number(x.attempts), firstSeen: x.first_seen, lastSeen: x.last_seen, source: x.last_source, blocked: x.blocked !== false, state: x.state || null, store: x.store_name || null, verifiedSince: !!x.verified_since })) };
  });

  // Numbers that paid but could not receive data: kept for good, so the owner can call them back once the number is verified.
  r.get('/api/admin/blocked-numbers/refunded', requirePerm('orders.view'), async (ctx) => {
    const term = String(ctx.query?.get?.('q') ?? '').replace(/\D/g, '');
    const rows = await q(`SELECT DISTINCT ON (o.recipient_phone) o.recipient_phone AS phone, o.network_code, o.reference, o.status, o.total_minor, o.contact_phone, o.created_at, o.product_snapshot->>'name' AS product, u.full_name, a.store_name,
        (SELECT count(*)::int FROM orders x WHERE x.recipient_phone = o.recipient_phone AND x.paid_at IS NOT NULL AND x.status IN ('failed','refund_pending','refunded')) AS n,
        (SELECT max(d.delivered_at) FROM orders d WHERE d.recipient_phone = o.recipient_phone AND d.status = 'successful' AND d.delivered_at > o.created_at) AS delivered_since,
        EXISTS (SELECT 1 FROM verified_numbers v WHERE v.phone = o.recipient_phone) AS always_ok
      FROM orders o LEFT JOIN users u ON u.id = o.user_id LEFT JOIN agents a ON a.id = o.agent_id AND o.via_store
     WHERE o.kind = 'data' AND o.paid_at IS NOT NULL AND NOT o.is_test AND o.status IN ('failed','refund_pending','refunded') AND ($1 = '' OR o.recipient_phone LIKE '%' || $1 || '%')
       AND (EXISTS (SELECT 1 FROM delivery_attempts t WHERE t.order_id = o.id AND t.error_message ~ '\\[number_(not_verified|not_eligible|check_unavailable)\\]') OR EXISTS (SELECT 1 FROM refunds r WHERE r.order_id = o.id AND r.reason ~* 'verif'))
     ORDER BY o.recipient_phone, o.id DESC LIMIT 2000`, [term]);
    rows.sort((x: any, y: any) => +new Date(y.created_at) - +new Date(x.created_at));
    return { items: rows.map((x: any) => ({ phone: x.phone, network: x.network_code, reference: x.reference, status: x.status, amountMinor: Number(x.total_minor), product: x.product, contactPhone: x.contact_phone, name: x.full_name || null, store: x.store_name || null, orders: x.n, date: x.created_at, okNow: !!x.delivered_since || !!x.always_ok })) };
  });

  // ---------- Free data codes (platform) ----------
  r.get('/api/admin/free-codes', requirePerm('agents.manage'), async () => {
    const s = await getSetting('agents');
    const products = await q(`SELECT id, network_code, data_mb FROM products WHERE kind = 'data' AND status = 'live' AND data_mb IS NOT NULL AND data_mb <= 51200 ORDER BY network_code, data_mb`);
    return { batches: await listBatches(null), products: products.map((p) => ({ id: Number(p.id), network: p.network_code, gb: p.data_mb / 1024 })), expiries: EXPIRY_MINUTES,
      settings: { claimEnabled: s?.free_claim_enabled !== false, minOrdersCustomer: s?.free_min_orders_customer ?? 0, windowDays: s?.free_window_days ?? 0, minOrdersAgent: s?.free_min_orders_agent ?? 0, holdUnverified: !!s?.hold_unverified_numbers } };
  });
  r.get('/api/admin/free-codes/:id', requirePerm('agents.manage'), async (ctx) => ({ codes: await batchCodes(Number(ctx.params.id) || 0, null) }));
  r.post('/api/admin/free-codes', requirePerm('agents.manage'), async (ctx) => {
    const b = z.object({ product_id: zId, qty: z.number().int().min(1).max(200), expires_minutes: z.number().int() }).parse(ctx.body);
    ctx.json(201, await generateCodes({ ctx, owner: null, productId: b.product_id, qty: b.qty, expiresMinutes: b.expires_minutes, payFrom: 'wallet' }));
  });
  r.put('/api/admin/free-codes/settings', requirePerm('agents.manage'), async (ctx) => {
    const b = z.object({ claim_enabled: z.boolean(), min_orders_customer: z.number().int().min(0).max(1000), min_orders_agent: z.number().int().min(0).max(1000), window_days: z.number().int().min(0).max(365).optional(), hold_unverified: z.boolean().optional() }).parse(ctx.body);
    const cur = await getSetting('agents');
    await putSetting('agents', { ...cur, free_claim_enabled: b.claim_enabled, free_min_orders_customer: b.min_orders_customer, free_min_orders_agent: b.min_orders_agent, ...(b.window_days === undefined ? {} : { free_window_days: b.window_days }), ...(b.hold_unverified === undefined ? {} : { hold_unverified_numbers: b.hold_unverified }) } as any, ctx.user!.id);
    await audit(ctx, 'freecodes.settings', 'setting', 'agents', null, b);
    return { ok: true };
  });

  // ---------- Platform spin wheel (budget + own prizes) ----------
  r.get('/api/admin/spin-promo', requirePerm('agents.manage'), async () => ({ ...(await promoOverview(null)),
    products: (await q(`SELECT network_code, data_mb FROM products WHERE kind = 'data' AND status = 'live' AND data_mb IS NOT NULL AND data_mb <= 51200 ORDER BY network_code, data_mb`)).map((p) => ({ network: p.network_code, gb: p.data_mb / 1024 })) }));
  r.post('/api/admin/spin-promo', requirePerm('agents.manage'), async (ctx) => {
    const b = z.object({ budget_minor: z.number().int().positive().max(10_000_000), try_again_weight: z.number().int().min(0).max(100).default(50),
      prizes: z.array(z.object({ network: zNetwork, gb: z.number().min(0.5).max(50), weight: z.number().int().min(1).max(100) })).min(1).max(8) }).parse(ctx.body);
    await startPromo(ctx.user!.id, null, { budgetMinor: b.budget_minor, payFrom: 'platform', prizes: b.prizes, tryAgainWeight: b.try_again_weight });
    await audit(ctx, 'spinpromo.start', 'spin_promo', null, null, { budget_minor: b.budget_minor });
    return { ok: true };
  });
  // The reward wheel for agents and sub agents.
  r.get('/api/admin/agent-wheel', requirePerm('agents.manage'), async () => adminWheel());
  r.put('/api/admin/agent-wheel', requirePerm('agents.manage'), async (ctx) => {
    const b = settingSchemas.agent_wheel.omit({ counts_from: true }).parse(ctx.body); const v = await nextWheelSettings(b);
    const before = await putSetting('agent_wheel', v as any, ctx.user!.id); await audit(ctx, 'settings.update', 'setting', 'agent_wheel', before, v); return adminWheel();
  });
  r.post('/api/admin/spin-promo/stop', requirePerm('agents.manage'), async () => { await stopPromo(null); return { ok: true }; });

  // ---------- Group links and sales reconciliation ----------
  r.get('/api/group/:slug', rateLimit('group-view', 120, 60_000), async (ctx) => {
    const g = await one('SELECT name, slug FROM sales_groups WHERE slug = $1 AND active', [String(ctx.params.slug).toLowerCase()]);
    if (!g) throw notFound('This group link is not active');
    return { group: { name: g.name, slug: g.slug } };
  });
  r.get('/api/admin/groups', requirePerm('agents.manage'), async () => {
    const live = paymentsMode() === 'live';
    const rows = await q(`SELECT g.id, g.name, g.slug, g.active, g.created_at,
        (SELECT count(*)::int FROM agents a WHERE a.group_id = g.id AND a.status = 'active') AS agents,
        COALESCE(d.orders, 0) AS orders, COALESCE(d.sales, 0)::bigint AS sales, COALESCE(d.mb, 0)::numeric AS mb,
        COALESCE(d.link_orders, 0) AS link_orders
      FROM sales_groups g LEFT JOIN (
        SELECT gid, count(*)::int AS orders, sum(total_minor) AS sales, sum(COALESCE((product_snapshot->>'data_mb')::numeric, 0)) AS mb, count(*) FILTER (WHERE direct)::int AS link_orders FROM (
          SELECT o.group_id AS gid, o.total_minor, o.product_snapshot, true AS direct FROM orders o WHERE o.group_id IS NOT NULL AND o.status = 'successful' AND ($1 OR NOT o.is_test)
          UNION ALL
          SELECT a.group_id, o.total_minor, o.product_snapshot, false FROM orders o JOIN agents a ON a.id = o.agent_id WHERE a.group_id IS NOT NULL AND o.status = 'successful' AND ($1 OR NOT o.is_test)
        ) x GROUP BY gid) d ON d.gid = g.id
      ORDER BY COALESCE(d.sales, 0) DESC, g.id`, [!live]);
    const t = await one(`SELECT
        COALESCE(sum(total_minor), 0)::bigint AS total, count(*)::int AS orders,
        COALESCE(sum(total_minor) FILTER (WHERE agent_id IS NULL AND group_id IS NULL), 0)::bigint AS main_sales, count(*) FILTER (WHERE agent_id IS NULL AND group_id IS NULL)::int AS main_orders,
        COALESCE(sum(total_minor) FILTER (WHERE agent_id IS NOT NULL), 0)::bigint AS agent_sales, count(*) FILTER (WHERE agent_id IS NOT NULL)::int AS agent_orders,
        COALESCE(sum(total_minor) FILTER (WHERE agent_id IS NULL AND group_id IS NOT NULL), 0)::bigint AS group_sales, count(*) FILTER (WHERE agent_id IS NULL AND group_id IS NOT NULL)::int AS group_orders
      FROM orders WHERE status = 'successful' AND ($1 OR NOT is_test)`, [!live]);
    const groups = rows.map((g, i) => ({ id: Number(g.id), name: g.name, slug: g.slug, active: g.active, agents: g.agents, orders: g.orders, salesMinor: Number(g.sales), dataGb: Math.round(Number(g.mb) / 1024 * 10) / 10, linkOrders: g.link_orders, rank: i + 1 }));
    return { groups, best: groups.find((g) => g.orders > 0)?.name ?? null, totals: { totalMinor: Number(t!.total), orders: t!.orders, mainMinor: Number(t!.main_sales), mainOrders: t!.main_orders, agentMinor: Number(t!.agent_sales), agentOrders: t!.agent_orders, groupMinor: Number(t!.group_sales), groupOrders: t!.group_orders, adds: Number(t!.main_sales) + Number(t!.agent_sales) + Number(t!.group_sales) === Number(t!.total) } };
  });
  r.get('/api/admin/groups/:id', requirePerm('agents.manage'), async (ctx) => {
    const id = Number(ctx.params.id) || 0;
    const live = paymentsMode() === 'live';
    const g = await one('SELECT id, name, slug FROM sales_groups WHERE id = $1', [id]);
    if (!g) throw notFound('Group not found');
    const members = await q(`SELECT a.id, a.store_name, a.slug, u.full_name,
        (SELECT count(*)::int FROM orders o WHERE o.agent_id = a.id AND o.status = 'successful' AND ($2 OR NOT o.is_test)) AS orders,
        (SELECT COALESCE(sum(o.total_minor), 0)::bigint FROM orders o WHERE o.agent_id = a.id AND o.status = 'successful' AND ($2 OR NOT o.is_test)) AS sales
      FROM agents a JOIN users u ON u.id = a.user_id WHERE a.group_id = $1 AND a.status = 'active' ORDER BY 6 DESC`, [id, !live]);
    return { group: g, members: members.map((m) => ({ id: Number(m.id), storeName: m.store_name, slug: m.slug, name: m.full_name, orders: m.orders, salesMinor: Number(m.sales) })) };
  });
  r.post('/api/admin/groups', requirePerm('agents.manage'), async (ctx) => {
    const b = z.object({ name: zText(40, 3) }).parse(ctx.body);
    const slug = b.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'group';
    let row;
    for (let i = 0; i < 5 && !row; i++) {
      try { row = await one('INSERT INTO sales_groups (name, slug) VALUES ($1,$2) RETURNING id, name, slug', [b.name, i ? `${slug}-${i + 1}` : slug]); } catch (e: any) { if (e?.code !== '23505') throw e; }
    }
    if (!row) throw conflict('Could not make a unique link. Try another name.');
    await audit(ctx, 'group.create', 'group', row.id, null, { name: b.name });
    ctx.json(201, { group: row });
  });
  r.post('/api/admin/groups/:id/active', requirePerm('agents.manage'), async (ctx) => {
    const b = z.object({ active: z.boolean() }).parse(ctx.body);
    await q('UPDATE sales_groups SET active = $2 WHERE id = $1', [Number(ctx.params.id) || 0, b.active]);
    return { ok: true };
  });

  r.get('/api/admin/agents/leaderboard', requirePerm('agents.manage'), async () => leaderboard(null, 50));

  r.get('/api/admin/agents/:id', requirePerm('agents.manage'), async (ctx) => {
    const id = zId.parse(ctx.params.id);
    const a = await one<AgentRow & { email: string; full_name: string; user_phone: string }>(`SELECT a.*, u.email, u.full_name, u.phone AS user_phone FROM agents a JOIN users u ON u.id = a.user_id WHERE a.id = $1`, [id]);
    if (!a) throw notFound('Agent not found');
    const [parent, subs, ledger, fees, orders, withdrawals] = await Promise.all([
      a.parent_agent_id ? one('SELECT id, store_name, slug FROM agents WHERE id = $1', [a.parent_agent_id]) : null,
      q(`SELECT s.id, s.store_name, s.slug, s.status, s.created_at, (SELECT COALESCE(sum(total_minor),0)::bigint FROM orders o WHERE o.agent_id = s.id AND o.status = 'successful') AS sales_minor FROM agents s WHERE s.parent_agent_id = $1 ORDER BY s.id`, [id]),
      q(`SELECT l.id, l.type, l.amount_minor, l.note, l.created_at, o.reference AS order_reference FROM agent_ledger l LEFT JOIN orders o ON o.id = l.order_id WHERE l.agent_id = $1 ORDER BY l.id DESC LIMIT 100`, [id]),
      q(`SELECT reference, kind, method, amount_minor, agent_share_minor, platform_share_minor, status, created_at, paid_at FROM agent_fee_payments WHERE agent_id = $1 ORDER BY id DESC LIMIT 20`, [id]),
      q(`SELECT reference, status, total_minor, agent_profit_minor, recipient_phone, created_at FROM orders WHERE agent_id = $1 AND via_store ORDER BY id DESC LIMIT 20`, [id]),
      q(`SELECT id, amount_minor, fee_minor, momo_network, momo_number, momo_name, status, payout_reference, created_at FROM agent_withdrawals WHERE agent_id = $1 ORDER BY id DESC LIMIT 20`, [id]),
    ]);
    const history = await q(`SELECT a.action, a.after_data, a.created_at, u.full_name AS actor FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_user_id WHERE a.entity_type = 'agent' AND a.entity_id = $1 ORDER BY a.id DESC LIMIT 30`, [String(id)]);
    return { agent: { ...a, logo_data: undefined, hasLogo: !!a.logo_data }, parent, subagents: subs, ledger, fees, orders, withdrawals, history, balanceMinor: await agentBalance(id) };
  });

  r.post('/api/admin/agents/:id/status', requirePerm('agents.manage'), async (ctx) => {
    const b = z.object({ action: z.enum(['approve', 'reject', 'pause', 'restore']), note: zText(300, 3) }).parse(ctx.body);
    return adminAgentStatus(ctx, zId.parse(ctx.params.id), b.action, b.note);
  });

  // Override what an agent did to a reseller: withdrawals hold, or bring a removed reseller back.
  r.post('/api/admin/agents/:id/controls', requirePerm('agents.manage'), async (ctx) => {
    const id = zId.parse(ctx.params.id);
    const b = z.object({ action: z.enum(['block_withdrawals', 'unblock_withdrawals', 'reinstate']), note: zText(300, 3) }).parse(ctx.body);
    await tx(async (db) => {
      const a = await one('SELECT id, status, withdrawals_blocked, removed_at FROM agents WHERE id = $1 FOR NO KEY UPDATE', [id], db);
      if (!a) throw notFound('Agent not found');
      if (b.action === 'reinstate') {
        if (!a.removed_at) throw conflict('This agent was not removed');
        await db.query(`UPDATE agents SET removed_at = NULL, removed_by = NULL, status = 'active', store_open = true, status_note = NULL, updated_at = now() WHERE id = $1`, [id]);
      } else await db.query('UPDATE agents SET withdrawals_blocked = $2, updated_at = now() WHERE id = $1', [id, b.action === 'block_withdrawals']);
      await audit(ctx, `agent.${b.action}`, 'agent', id, a, { action: b.action, note: b.note, by_admin: true }, db);
    });
    return { ok: true };
  });

  // Reseller fees: what each paid, and the platform and agent shares.
  r.get('/api/admin/sub-fees', requirePerm('agents.manage'), async () => ({
    fees: await q(`SELECT f.reference, f.kind, f.amount_minor, f.platform_share_minor, f.agent_share_minor, f.paid_at, s.store_name AS subagent, p.store_name AS agent
      FROM agent_fee_payments f JOIN agents s ON s.id = f.agent_id LEFT JOIN agents p ON p.id = f.payee_agent_id
      WHERE f.kind IN ('sub_registration','sub_renewal') AND f.status = 'success' ORDER BY f.id DESC LIMIT 200`),
    totals: await one(`SELECT COALESCE(sum(amount_minor),0)::bigint AS platform_minor, count(*)::int AS n FROM platform_ledger WHERE type = 'sub_fee_share'`),
  }));

  // Admin: change an agent's or reseller's login email or store name; clear a forgotten withdrawal PIN.
  r.post('/api/admin/agents/:id/profile', requirePerm('agents.manage'), async (ctx) => {
    const id = zId.parse(ctx.params.id);
    const b = z.object({ email: z.string().trim().toLowerCase().email('Enter a valid email').optional(), store_name: zText(40, 3).optional(), clear_pin: z.boolean().optional() }).parse(ctx.body);
    const a = await one<any>('SELECT a.id, a.user_id, a.store_name, u.email FROM agents a JOIN users u ON u.id = a.user_id WHERE a.id = $1', [id]);
    if (!a) throw notFound('Agent not found');
    if (b.email && b.email !== String(a.email).toLowerCase()) {
      const taken = await one('SELECT id FROM users WHERE lower(email) = $1 AND id <> $2', [b.email, a.user_id]);
      if (taken) throw new HttpError(409, 'Another account already uses that email', 'email_taken', { email: 'Already in use' });
      await q('UPDATE users SET email = $2, updated_at = now() WHERE id = $1', [a.user_id, b.email]);
      await audit(ctx, 'agent.email_changed', 'agent', id, { email: a.email }, { email: b.email });
      alertAdmins('Agent email changed', `An admin changed the login email of ${a.store_name} from ${a.email} to ${b.email}.`);
    }
    if (b.store_name && b.store_name !== a.store_name) {
      await q('UPDATE agents SET store_name = $2, updated_at = now() WHERE id = $1', [id, b.store_name]);
      await audit(ctx, 'agent.store_renamed', 'agent', id, { store_name: a.store_name }, { store_name: b.store_name });
    }
    if (b.clear_pin) await adminClearWithdrawPin(ctx, Number(a.user_id));
    return { ok: true };
  });
  r.get('/api/admin/agent-vouchers', requirePerm('agents.manage'), async () => {
    const rows = await q(`SELECT v.id, v.code, v.note, v.created_at, v.redeemed_at, v.void_at, a.store_name FROM agent_vouchers v LEFT JOIN agents a ON a.id = v.redeemed_agent_id ORDER BY v.id DESC LIMIT 200`);
    return { vouchers: rows };
  });
  r.post('/api/admin/agent-vouchers', requirePerm('agents.manage'), async (ctx) => {
    const b = z.object({ count: z.number().int().min(1).max(50), note: z.string().trim().max(80).optional() }).parse(ctx.body);
    return { codes: await createAgentVouchers(ctx, b.count, b.note || null) };
  });
  r.post('/api/admin/agent-vouchers/:id/void', requirePerm('agents.manage'), async (ctx) => {
    await q('UPDATE agent_vouchers SET void_at = now() WHERE id = $1 AND redeemed_at IS NULL', [zId.parse(ctx.params.id)]);
    return { ok: true };
  });
  r.post('/api/admin/agents/:id/plan', requirePerm('agents.manage'), async (ctx) => {
    const b = z.object({ plan: z.enum(['free', 'one_time', 'monthly']), fee_minor: z.number().int().min(0).max(10_000_000), paid_until: z.string().datetime().nullable().optional() }).parse(ctx.body);
    await adminAgentPlan(ctx, zId.parse(ctx.params.id), { plan: b.plan, feeMinor: b.fee_minor, paidUntil: b.paid_until });
    return { ok: true };
  });

  // Standard, VIP or Super. Only the shop's own team can change it, never the agent.
  r.post('/api/admin/agents/:id/level', requirePerm('agents.manage'), async (ctx) => {
    const id = zId.parse(ctx.params.id);
    const b = z.object({ level: z.enum(['standard', 'vip', 'super']) }).parse(ctx.body);
    const a = await tx(async (db) => {
      const cur = await one('SELECT id, user_id, level, parent_agent_id FROM agents WHERE id = $1 FOR NO KEY UPDATE', [id], db);
      if (!cur) throw notFound('Agent not found');
      if (cur.parent_agent_id) throw conflict('A sub agent gets prices from their own agent, so they have no level.');
      if (cur.level === b.level) return null;
      await db.query('UPDATE agents SET level = $2, updated_at = now() WHERE id = $1', [id, b.level]);
      await audit(ctx, 'agent.level', 'agent', id, { level: cur.level }, { level: b.level }, db);
      return cur;
    });
    if (a) await notify({ userId: Number(a.user_id), type: 'agent_level', title: `You are now a ${AGENT_LEVEL_LABEL[b.level]}`, body: 'Your agent prices have been updated. Open Products & prices to see them.' }).catch(() => {});
    return { ok: true };
  });

  // Agent cost prices: per bundle, or (when empty) retail minus the default agent discount in Settings.
  r.get('/api/admin/agent-pricing', requirePerm('agents.manage'), async () => {
    const s = (await getSettings()).agents;
    const rows = await q(`SELECT p.id, p.network_code, p.name, p.data_mb, (p.price_minor + p.fee_minor)::bigint AS retail, p.cost_minor, c.price_minor AS agent_cost
      FROM products p JOIN networks n ON n.code = p.network_code LEFT JOIN agent_cost_prices c ON c.product_id = p.id
      WHERE p.status = 'live' AND p.kind = 'data' ORDER BY n.sort_order, p.sort_order, p.price_minor`);
    return { defaultDiscountBps: s?.default_discount_bps ?? 0, products: rows.map((r) => ({ id: Number(r.id), network: r.network_code, name: r.name, dataMb: r.data_mb, retailMinor: Number(r.retail), supplierCostMinor: r.cost_minor === null ? null : Number(r.cost_minor), agentCostMinor: r.agent_cost === null ? null : Number(r.agent_cost), effectiveCostMinor: r.agent_cost !== null ? Number(r.agent_cost) : Number(r.retail) - Math.floor((Number(r.retail) * (s?.default_discount_bps ?? 0) + 5000) / 10000) })) };
  });
  r.put('/api/admin/agent-pricing', requirePerm('agents.manage'), async (ctx) => {
    const b = z.object({ items: z.array(z.object({ product_id: z.number().int().positive(), price_minor: z.number().int().positive().max(10_000_000).nullable() })).min(1).max(300) }).parse(ctx.body);
    await tx(async (db) => {
      for (const it of b.items) {
        const before = await one('SELECT price_minor FROM agent_cost_prices WHERE product_id = $1', [it.product_id], db);
        if (it.price_minor === null) await db.query('DELETE FROM agent_cost_prices WHERE product_id = $1', [it.product_id]);
        else await db.query(`INSERT INTO agent_cost_prices (product_id, price_minor, updated_by) VALUES ($1,$2,$3) ON CONFLICT (product_id) DO UPDATE SET price_minor = EXCLUDED.price_minor, updated_by = EXCLUDED.updated_by, updated_at = now()`, [it.product_id, it.price_minor, ctx.user!.id]);
        await audit(ctx, 'agent_pricing.update', 'product', it.product_id, before ?? null, { agent_cost_minor: it.price_minor }, db);
      }
    });
    await checkMargins().catch(() => {});
    return { ok: true };
  });

  r.post('/api/admin/agents/:id', requirePerm('agents.manage'), async (ctx) => {
    const id = zId.parse(ctx.params.id);
    const b = z.object({ status: z.enum(['active', 'suspended']), commission_bps: z.number().int().min(0).max(5000).nullable() }).parse(ctx.body);
    const before = await one('SELECT status, commission_bps FROM agents WHERE id = $1', [id]);
    if (!before) throw notFound('Agent not found');
    await q('UPDATE agents SET status = $2, commission_bps = $3 WHERE id = $1', [id, b.status, b.commission_bps]);
    await audit(ctx, 'agent.update', 'agent', id, before, b);
    return { ok: true };
  });

  r.post('/api/admin/withdrawals/:id', requirePerm('agents.manage'), async (ctx) => {
    const id = zId.parse(ctx.params.id);
    const b = z.object({ action: z.enum(['processing', 'paid', 'rejected']), payout_reference: z.string().trim().max(100).optional(), note: z.string().trim().max(300).optional() }).parse(ctx.body);
    if (b.action === 'paid' && !b.payout_reference) throw new HttpError(400, 'Enter the Mobile Money transaction ID you paid with');
    let agentUserId: number | null = null; let amount = 0; let fee = 0;
    await tx(async (db) => {
      const w = await one('SELECT w.*, a.user_id AS agent_user_id FROM agent_withdrawals w JOIN agents a ON a.id = w.agent_id WHERE w.id = $1 FOR UPDATE OF w', [id], db);
      if (!w) throw notFound('Withdrawal not found');
      if (w.status === 'paid' || w.status === 'rejected') throw conflict('Already processed');
      if (TRANSFER_OPEN.includes(w.transfer_state)) throw conflict('Paystack is sending this one. Wait for its answer, or tap Check.');
      if (b.action === 'processing' && w.status !== 'requested') throw conflict('Already being processed');
      agentUserId = w.agent_user_id ? Number(w.agent_user_id) : null; amount = Number(w.amount_minor); fee = Number(w.fee_minor || 0);
      if (b.action === 'processing') await db.query(`UPDATE agent_withdrawals SET status = 'processing', processed_by = $2 WHERE id = $1`, [id, ctx.user!.id]);
      else await db.query(`UPDATE agent_withdrawals SET status = $2, payout_reference = $3, note = $4, processed_by = $5, processed_at = now() WHERE id = $1`, [id, b.action, b.payout_reference ?? null, b.note ?? null, ctx.user!.id]);
      if (b.action === 'rejected') await db.query(`INSERT INTO agent_ledger (agent_id, withdrawal_id, type, amount_minor, note, created_by) VALUES ($1,$2,'reversal',$3,'Withdrawal rejected',$4)`, [w.agent_id, w.id, w.amount_minor, ctx.user!.id]);
      await audit(ctx, `withdrawal.${b.action}`, 'agent_withdrawal', id, { status: w.status }, b, db);
    });
    if (agentUserId) {
      const text = b.action === 'processing' ? ['Withdrawal is being processed', `Your withdrawal of ${formatGhs(amount - fee)} is being paid now.`]
        : b.action === 'paid' ? null
        : ['Withdrawal not paid', `Your withdrawal of ${formatGhs(amount)} was returned to your profit.${b.note ? ` ${b.note}` : ''}`];
      if (text) notify({ userId: agentUserId, type: 'withdrawal', title: text[0], body: text[1] }).catch(() => {});
    }
    return { ok: true };
  });

  // Approve one withdrawal and let Paystack send it; ask Paystack again; and the switch between Paystack and by hand.
  r.get('/api/admin/withdrawals/overview', requirePerm('agents.manage'), async () => payoutOverview());
  r.post('/api/admin/withdrawals/:id/send', requirePerm('agents.manage'), async (ctx) => {
    if (!can(ctx.user, 'refunds.manage')) throw new HttpError(403, 'Only people who can send refunds can send withdrawals', 'forbidden');
    return sendWithdrawal(ctx, zId.parse(ctx.params.id));
  });
  r.post('/api/admin/withdrawals/:id/check', requirePerm('agents.manage'), async (ctx) => {
    const w = await one('SELECT transfer_ref FROM agent_withdrawals WHERE id = $1', [zId.parse(ctx.params.id)]);
    if (!w?.transfer_ref) throw notFound('Paystack was not asked to send this one');
    return { state: await checkTransfer(w.transfer_ref) };
  });
  r.post('/api/admin/pay-mode', requirePerm('settings.manage'), async (ctx) => {
    const b = z.object({ what: z.enum(['refunds', 'withdrawals']), by: z.enum(['hand', 'paystack']) }).parse(ctx.body);
    if (b.what === 'refunds') { const cur = await getSetting('policies'); await putSetting('policies', { ...cur, refund_by_hand: b.by === 'hand' } as any, ctx.user!.id); }
    else { const cur = await getSetting('agents'); await putSetting('agents', { ...cur, withdraw_by: b.by } as any, ctx.user!.id); }
    await audit(ctx, 'pay_mode', 'setting', b.what, null, b);
    return { ok: true };
  });

  // Payout receipt: one tap sends the agent an app notification, a phone push and a text message.
  r.post('/api/admin/withdrawals/:id/receipt', requirePerm('agents.manage'), async (ctx) => {
    const id = zId.parse(ctx.params.id);
    const w = await one(`SELECT w.*, a.user_id AS agent_user_id, a.name AS agent_name, a.store_name, a.phone AS agent_phone,
        COALESCE((SELECT sum(amount_minor) FROM agent_ledger l WHERE l.agent_id = a.id AND l.type IN ('sale_profit','sub_profit','sub_fee','profit_reversal')),0)::bigint AS earned_minor
      FROM agent_withdrawals w JOIN agents a ON a.id = w.agent_id WHERE w.id = $1`, [id]);
    if (!w) throw notFound('Withdrawal not found');
    if (w.status !== 'paid') throw conflict('Mark the withdrawal as paid first');
    const business = (w.store_name || w.agent_name || 'Agent').toString().slice(0, 40);
    const paid = formatGhs(Number(w.amount_minor) - Number(w.fee_minor || 0));
    const earned = formatGhs(Number(w.earned_minor));
    const title = 'Payment sent to your Mobile Money';
    const body = `${business}: you have earned ${earned} so far. ${paid} has been paid to ${w.momo_number}. Payment ID: ${w.payout_reference}.`;
    const smsOnly = !!(ctx.body as any)?.smsOnly;
    if (w.agent_user_id && !smsOnly) {
      await notify({ userId: Number(w.agent_user_id), type: 'withdrawal', title, body });
      queueUserPush([Number(w.agent_user_id)], { title: '💸 ' + title, body, url: '/agent/profit', tag: 'withdrawal' } as any, `wd-receipt-${id}-${Date.now()}`).catch(() => {});
    }
    const sms = await smsStatus();
    let smsResult = 'not_connected';
    let smsWhy = '';
    const phone = w.agent_phone || w.momo_number;
    if (sms.connected && phone) {
      const r = await smsProvider(sms.provider).send([phone], `${body} RICHIE’S DATA CENTER`, sms.senderId);
      smsResult = r.ok ? 'sent' : 'failed';
      if (!r.ok) smsWhy = r.message;
    }
    await q('UPDATE agent_withdrawals SET receipt_sent_at = now(), receipt_sms = $2 WHERE id = $1', [id, smsResult]);
    await audit(ctx, 'withdrawal.receipt', 'agent_withdrawal', id, null, { sms: smsResult, why: smsWhy || undefined });
    return { ok: true, sms: smsResult, smsWhy };
  });

  // Staff session info (used by the dashboard shell)
  r.get('/api/admin/me', requireStaff, async (ctx) => ({ user: ctx.user }));
}
