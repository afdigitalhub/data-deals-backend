import { withRefundState } from '../services/orders.js';
import { z } from 'zod';
import { one, q, tx, isUniqueViolation } from '../db/pool.js';
import { hashPassword, humanCode, verifyPassword } from '../lib/crypto.js';
import { page, zEmail, zId, zName, zNetwork, zPassword, zPhone, zText } from '../lib/util.js';
import { HttpError, conflict, notFound, type Router } from '../http/core.js';
import { rateLimit } from '../http/security.js';
import { requireUser, revokeAllSessions } from '../auth/sessions.js';
import { getSetting } from '../services/settings.js';
import { publicOrder } from './public.js';
import { customerStatus } from '../services/status.js';
import { confirmDeposit, startDeposit, walletBalance, walletTransactions } from '../services/wallet.js';
import { paymentsMode } from '../config.js';
import { todayTotals } from '../services/today.js';

const orderRow = (o: any) => {
  const cs = customerStatus(o.status, o.refund_state);
  return { reference: o.reference, productId: o.product_id ?? null, status: cs.status, statusLabel: cs.label, refundNote: cs.refundNote, refundState: o.refund_state ?? null, kind: o.kind, network: o.network_code, product: o.product_snapshot, recipientPhone: o.recipient_phone, totalMinor: o.total_minor, deliveredAt: o.delivered_at ?? null, faceValueMinor: o.face_value_minor, createdAt: o.created_at, isTest: o.is_test };
};

export function registerAccountRoutes(r: Router) {
  r.get('/api/account/profile', requireUser, async (ctx) => {
    const u = await one('SELECT id, email, phone, full_name, role, created_at, last_login_at FROM users WHERE id = $1', [ctx.user!.id]);
    return { profile: { id: u.id, email: u.email, phone: u.phone, fullName: u.full_name, role: u.role, createdAt: u.created_at, lastLoginAt: u.last_login_at } };
  });

  r.patch('/api/account/profile', requireUser, async (ctx) => {
    const b = z.object({ full_name: zName, phone: zPhone, email: zEmail, current_password: z.string().max(200).optional() }).parse(ctx.body);
    const u = await one('SELECT email, password_hash FROM users WHERE id = $1', [ctx.user!.id]);
    if (b.email !== u.email.toLowerCase()) {
      if (!b.current_password || !(await verifyPassword(b.current_password, u.password_hash))) throw new HttpError(400, 'Enter your current password to change your email', 'password_required');
    }
    try {
      await q('UPDATE users SET full_name = $2, phone = $3, email = $4, updated_at = now() WHERE id = $1', [ctx.user!.id, b.full_name, b.phone, b.email]);
    } catch (e) {
      if (isUniqueViolation(e)) throw conflict('That email is already used by another account', 'email_taken');
      throw e;
    }
    return { ok: true };
  });

  r.post('/api/account/password', requireUser, rateLimit('pw-change', 10, 60 * 60_000), async (ctx) => {
    const b = z.object({ current_password: z.string().min(1).max(200), new_password: zPassword }).parse(ctx.body);
    const u = await one('SELECT password_hash FROM users WHERE id = $1', [ctx.user!.id]);
    if (!(await verifyPassword(b.current_password, u.password_hash))) throw new HttpError(400, 'Current password is incorrect', 'bad_password');
    const hash = await hashPassword(b.new_password);
    await q('UPDATE users SET password_hash = $2, password_changed_at = now(), updated_at = now() WHERE id = $1', [ctx.user!.id, hash]);
    await revokeAllSessions(ctx.user!.id, ctx.sessionId);
    return { ok: true };
  });

  r.get('/api/account/sessions', requireUser, async (ctx) => {
    const rows = await q(`SELECT id, ip, user_agent, created_at, last_seen_at FROM sessions WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now() ORDER BY last_seen_at DESC`, [ctx.user!.id]);
    return { sessions: rows.map((s) => ({ ...s, current: s.id === ctx.sessionId })) };
  });

  r.post('/api/account/sessions/revoke-others', requireUser, async (ctx) => {
    await revokeAllSessions(ctx.user!.id, ctx.sessionId);
    return { ok: true };
  });

  r.get('/api/account/orders', requireUser, async (ctx) => {
    const { limit, offset, page: p, pageSize } = page(ctx.query, 20);
    // Search by phone number or AIG reference only; filter by status and network. Always limited to this person's own orders.
    const f = ctx.query.get('status') || '';
    const statusSql: Record<string, string> = { delivered: `status = 'successful'`, sending: `status IN ('paid','queued','processing')`, registering: `status = 'needs_review'`, failed: `status IN ('failed','refund_pending','refunded')` };
    const rawQ = (ctx.query.get('q') || '').trim();
    const byRef = /[a-zA-Z]/.test(rawQ) ? rawQ.toUpperCase().replace(/[^A-Z0-9]/g, '') || null : null;
    const byPhone = byRef ? null : rawQ.replace(/\D/g, '') || null;
    const net = ['MTN', 'AT', 'TELECEL'].includes(ctx.query.get('network') || '') ? ctx.query.get('network') : null;
    const rows = await q(`SELECT reference, product_id, status, kind, network_code, product_snapshot, recipient_phone, total_minor, face_value_minor, created_at, delivered_at, is_test,
        count(*) OVER()::int AS total FROM orders WHERE user_id = $1 ${statusSql[f] ? `AND ${statusSql[f]}` : ''}
        AND ($4::text IS NULL OR reference LIKE '%' || $4 || '%') AND ($5::text IS NULL OR recipient_phone LIKE '%' || $5 || '%') AND ($6::text IS NULL OR network_code = $6)
        ORDER BY created_at DESC LIMIT $2 OFFSET $3`, [ctx.user!.id, limit, offset, byRef, byPhone, net]);
    return {
      orders: (await withRefundState(rows as any[])).map(orderRow),
      page: p, pageSize, total: rows[0]?.total ?? 0,
    };
  });

  // Dashboard numbers — real figures from this customer's own orders only.
  r.get('/api/account/summary', requireUser, async (ctx) => {
    const s = await one(`SELECT
        count(*) FILTER (WHERE status = 'successful')::int AS delivered,
        count(*) FILTER (WHERE created_at >= date_trunc('day', now()))::int AS orders_today,
        count(*) FILTER (WHERE status = 'successful' AND delivered_at >= date_trunc('month', now()))::int AS delivered_month,
        COALESCE(sum(total_minor) FILTER (WHERE status = 'successful' AND delivered_at >= date_trunc('month', now())), 0)::bigint AS spent_month_minor,
        COALESCE(sum((product_snapshot->>'data_mb')::int) FILTER (WHERE kind = 'data' AND status = 'successful' AND delivered_at >= date_trunc('month', now())), 0)::bigint AS data_month_mb,
        count(*) FILTER (WHERE status IN ('paid','queued','processing','needs_review'))::int AS in_progress,
        count(*)::int AS total_orders
      FROM orders WHERE user_id = $1 AND is_test = false`, [ctx.user!.id]);
    const saved = await one('SELECT count(*)::int AS n FROM saved_recipients WHERE user_id = $1', [ctx.user!.id]);
    return { summary: {
      delivered: s.delivered, ordersToday: s.orders_today, deliveredThisMonth: s.delivered_month,
      spentThisMonthMinor: Number(s.spent_month_minor), dataThisMonthMb: Number(s.data_month_mb),
      inProgress: s.in_progress, totalOrders: s.total_orders, savedNumbers: saved.n,
    } };
  });

  // Customer dashboard in one call: wallet balance, today's numbers (Ghana time = UTC) and the 5 latest orders.
  r.get('/api/account/today', requireUser, async (ctx) => {
    const [t, balanceMinor] = await Promise.all([todayTotals({ userId: Number(ctx.user!.id) }), walletBalance(ctx.user!.id)]);
    return { today: { ...t, balanceMinor } };
  });

  r.get('/api/account/dashboard', requireUser, async (ctx) => {
    const uid = ctx.user!.id;
    // While the shop takes test payments every order is a test order, so show them; in live mode only real orders count.
    const includeTest = paymentsMode() !== 'live';
    const today = `date_trunc('day', now() AT TIME ZONE 'Africa/Accra') AT TIME ZONE 'Africa/Accra'`;
    const [s, money, recent, balance] = await Promise.all([
      one(`SELECT
          count(*) FILTER (WHERE created_at >= ${today} AND status NOT IN ('pending_payment','payment_failed','expired'))::int AS orders_today,
          COALESCE(sum((product_snapshot->>'data_mb')::bigint) FILTER (WHERE kind = 'data' AND status = 'successful' AND delivered_at >= ${today}), 0)::bigint AS data_today_mb,
          COALESCE(sum(total_minor) FILTER (WHERE paid_at >= ${today} AND status IN ('paid','queued','processing','needs_review','successful','failed')), 0)::bigint AS spent_today_minor,
          count(*) FILTER (WHERE status IN ('paid','queued','processing','needs_review'))::int AS in_progress,
          count(*)::int AS total_orders
        FROM orders WHERE user_id = $1 AND ($2 OR NOT is_test)`, [uid, includeTest]),
      one(`SELECT COALESCE(sum(amount_minor) FILTER (WHERE type = 'deposit'), 0)::bigint AS deposits FROM wallet_ledger WHERE user_id = $1`, [uid]),
      q(`SELECT * FROM orders WHERE user_id = $1 AND status NOT IN ('expired') ORDER BY created_at DESC LIMIT 5`, [uid]),
      walletBalance(uid),
    ]);
    return { dashboard: {
      balanceMinor: balance, ordersToday: s.orders_today, dataTodayMb: Number(s.data_today_mb), spentTodayMinor: Number(s.spent_today_minor),
      totalDepositsMinor: Number(money.deposits), inProgress: s.in_progress, totalOrders: s.total_orders, recentOrders: (await withRefundState(recent as any[])).map(orderRow),
    } };
  });

  // ---------- Wallet ----------
  r.get('/api/account/wallet', requireUser, async (ctx) => {
    const { limit, offset, page: p, pageSize } = page(ctx.query, 20);
    const [balance, list] = await Promise.all([walletBalance(ctx.user!.id), walletTransactions(ctx.user!.id, limit, offset)]);
    return { balanceMinor: balance, transactions: list.transactions, page: p, pageSize, total: list.total };
  });

  r.post('/api/account/wallet/deposits', requireUser, rateLimit('deposit', 10, 10 * 60_000), async (ctx) => {
    const b = z.object({ amount_minor: z.number().int('Enter the amount in cedis and pesewas').positive('Enter an amount'), payment_method: z.enum(['mobile_money', 'card']).optional(), momo_id: z.number().int().positive().optional() }).parse(ctx.body);
    // A saved Mobile Money number travels with the payment so support can match it; Paystack still asks for it on its page.
    const from = b.momo_id ? await one('SELECT network, number FROM user_momo_numbers WHERE id = $1 AND user_id = $2', [b.momo_id, ctx.user!.id]) : null;
    return startDeposit(ctx, b.amount_minor, b.payment_method, undefined, from ? { network: from.network, number: from.number } : null);
  });

  // The page Paystack sends the customer back to: checks the top-up with Paystack (throttled) and returns its status.
  r.get('/api/account/wallet/deposits/:ref', requireUser, rateLimit('deposit-view', 60, 60_000), async (ctx) => {
    const ref = String(ctx.params.ref).toUpperCase();
    let d = await one('SELECT * FROM wallet_deposits WHERE reference = $1 AND user_id = $2', [ref, ctx.user!.id]);
    if (!d) throw notFound('Top-up not found');
    if (d.status === 'initialized' && (!d.verified_at || Date.now() - new Date(d.verified_at).getTime() > 5_000)) {
      try { await confirmDeposit(ref, 'verify'); } catch { /* Paystack unreachable: try again on the next poll */ }
      d = await one('SELECT * FROM wallet_deposits WHERE id = $1', [d.id]);
    }
    const status = d.status === 'success' ? 'credited' : d.status === 'initialized' || d.status === 'needs_review' ? 'pending' : 'failed';
    return { deposit: { reference: d.reference, amountMinor: Number(d.amount_minor), status, createdAt: d.created_at, paidAt: d.paid_at, isTest: d.is_test }, balanceMinor: await walletBalance(ctx.user!.id) };
  });

  r.get('/api/account/orders/:ref', requireUser, async (ctx) => {
    const o = await one('SELECT * FROM orders WHERE reference = $1 AND user_id = $2', [ctx.params.ref.toUpperCase(), ctx.user!.id]);
    if (!o) throw notFound('Order not found');
    return { order: await publicOrder(o) };
  });

  // Saved recipients
  r.get('/api/account/recipients', requireUser, async (ctx) => ({ recipients: await q('SELECT id, label, phone, network_code AS network FROM saved_recipients WHERE user_id = $1 ORDER BY label', [ctx.user!.id]) }));
  r.post('/api/account/recipients', requireUser, async (ctx) => {
    const b = z.object({ label: zText(40), phone: zPhone, network: zNetwork.nullable().optional() }).parse(ctx.body);
    const count = await one<{ n: number }>('SELECT count(*)::int AS n FROM saved_recipients WHERE user_id = $1', [ctx.user!.id]);
    if (count!.n >= 50) throw conflict('You can save up to 50 numbers');
    try {
      const row = await one('INSERT INTO saved_recipients (user_id, label, phone, network_code) VALUES ($1,$2,$3,$4) RETURNING id, label, phone, network_code AS network', [ctx.user!.id, b.label, b.phone, b.network ?? null]);
      ctx.json(201, { recipient: row });
    } catch (e) {
      if (isUniqueViolation(e)) throw conflict('This number is already saved');
      throw e;
    }
  });
  r.delete('/api/account/recipients/:id', requireUser, async (ctx) => {
    await q('DELETE FROM saved_recipients WHERE id = $1 AND user_id = $2', [zId.parse(ctx.params.id), ctx.user!.id]);
    return { ok: true };
  });

  // Notifications
  r.get('/api/account/notifications', requireUser, async (ctx) => ({
    notifications: await q(`SELECT n.id, n.type, n.title, n.body, n.read_at, n.created_at, o.reference AS order_reference FROM notifications n LEFT JOIN orders o ON o.id = n.order_id
      WHERE n.user_id = $1 AND n.channel = 'in_app' ORDER BY n.id DESC LIMIT 50`, [ctx.user!.id]),
  }));
  r.post('/api/account/notifications/read', requireUser, async (ctx) => {
    await q('UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL', [ctx.user!.id]);
    return { ok: true };
  });

  // Support tickets
  r.get('/api/account/tickets', requireUser, async (ctx) => ({
    tickets: await q(`SELECT t.reference, t.subject, t.category, t.status, t.created_at, t.updated_at,
        (SELECT author_type FROM support_messages m WHERE m.ticket_id = t.id ORDER BY m.id DESC LIMIT 1) AS last_author
      FROM support_tickets t WHERE t.user_id = $1 ORDER BY t.updated_at DESC LIMIT 100`, [ctx.user!.id]),
  }));

  // Agent programme
  r.get('/api/account/agent', requireUser, async (ctx) => {
    const s = await getSetting('agents');
    const agent = await one('SELECT * FROM agents WHERE user_id = $1', [ctx.user!.id]);
    if (!agent) return { enabled: !!s.enabled, agent: null };
    const bal = await one<{ balance: number; earned: number; sales: number }>(`SELECT COALESCE(sum(amount_minor),0)::bigint AS balance,
        COALESCE(sum(amount_minor) FILTER (WHERE type = 'commission'),0)::bigint AS earned, count(*) FILTER (WHERE type = 'commission')::int AS sales
      FROM agent_ledger WHERE agent_id = $1`, [agent.id]);
    const withdrawals = await q('SELECT id, amount_minor, momo_number, status, created_at, processed_at FROM agent_withdrawals WHERE agent_id = $1 ORDER BY id DESC LIMIT 20', [agent.id]);
    return { enabled: !!s.enabled, agent: { referralCode: agent.referral_code, status: agent.status, commissionBps: agent.commission_bps ?? s.default_commission_bps, balanceMinor: bal!.balance, earnedMinor: bal!.earned, sales: bal!.sales, minWithdrawalMinor: s.min_withdrawal_minor, withdrawals } };
  });

  // Becoming an agent, withdrawals and the store live in routes/agent.ts (the agent portal).
}
