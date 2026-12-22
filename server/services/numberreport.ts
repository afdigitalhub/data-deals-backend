import { q, one } from '../db/pool.js';
import { STATUS_LABEL, type OrderStatus } from './orders.js';

/** Everything the system knows about one phone number: orders, delivery times, failures, refunds, and unverified flags.
 *  Shown to the team before they reply to a chat, so they can see the problem first. */
export async function numberReport(phone: string) {
  const p = String(phone || '').replace(/\D/g, '');
  if (p.length < 9) return null;
  const tail = p.slice(-9); // matches 0241234567 and 233241234567
  const orders = await q(`SELECT o.reference, o.status, o.network_code, o.product_snapshot->>'name' AS product, o.total_minor, o.created_at, o.paid_at, o.delivered_at, o.is_test,
        (SELECT r.status FROM refunds r WHERE r.order_id = o.id ORDER BY r.id DESC LIMIT 1) AS refund_status,
        (SELECT e.message FROM order_events e WHERE e.order_id = o.id AND e.to_status IN ('failed','needs_review') ORDER BY e.id DESC LIMIT 1) AS last_problem
      FROM orders o
      WHERE (right(regexp_replace(o.recipient_phone, '\\D', '', 'g'), 9) = $1 OR right(regexp_replace(COALESCE(o.contact_phone, ''), '\\D', '', 'g'), 9) = $1)
        AND o.status <> 'pending_payment'
      ORDER BY o.created_at DESC LIMIT 30`, [tail]);
  const blocked = await q(`SELECT network_code, attempts, last_seen, blocked FROM blocked_numbers WHERE right(regexp_replace(phone, '\\D', '', 'g'), 9) = $1 ORDER BY last_seen DESC LIMIT 5`, [tail]).catch(() => []);
  const real = orders.filter((o: any) => !o.is_test);
  const count = (f: (o: any) => boolean) => real.filter(f).length;
  const stuck = ['paid', 'queued', 'processing', 'needs_review'];
  const issues: string[] = [];
  const failed = count((o) => ['failed', 'refund_pending', 'refunded'].includes(o.status));
  if (failed) issues.push(`${failed} failed or refunded order${failed === 1 ? '' : 's'}`);
  const waiting = count((o) => stuck.includes(o.status));
  if (waiting) issues.push(`${waiting} paid order${waiting === 1 ? ' is' : 's are'} still not delivered`);
  const unverified = count((o) => o.status === 'needs_review');
  if (unverified) issues.push(`${unverified} order${unverified === 1 ? '' : 's'} on hold as Unverified`);
  if (blocked.some((b: any) => b.blocked)) issues.push('The supplier says this number is not verified for data');
  const slow = real.filter((o: any) => o.status === 'successful' && o.delivered_at && o.paid_at && (+new Date(o.delivered_at) - +new Date(o.paid_at)) > 30 * 60_000).length;
  if (slow) issues.push(`${slow} order${slow === 1 ? '' : 's'} took over 30 minutes to arrive`);
  return {
    phone: p,
    totals: { orders: real.length, delivered: count((o) => o.status === 'successful'), failed, waiting, spentMinor: real.filter((o: any) => o.status === 'successful').reduce((s: number, o: any) => s + Number(o.total_minor), 0) },
    issues,
    blocked: blocked.map((b: any) => ({ network: b.network_code, attempts: Number(b.attempts), lastSeen: b.last_seen, blocked: !!b.blocked })),
    orders: orders.slice(0, 12).map((o: any) => ({
      reference: o.reference, product: o.product, network: o.network_code, status: o.status, statusLabel: STATUS_LABEL[o.status as OrderStatus] ?? o.status, totalMinor: Number(o.total_minor),
      placedAt: o.created_at, paidAt: o.paid_at, deliveredAt: o.delivered_at, refundStatus: o.refund_status ?? null, problem: o.last_problem ?? null, isTest: !!o.is_test,
    })),
  };
}
