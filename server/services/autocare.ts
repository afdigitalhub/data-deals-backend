// Automatic care for paid orders: refunds an order whose number the supplier will not serve yet, and tells the customer when that number is ready.
import { one, q, tx } from '../db/pool.js';
import { log } from '../lib/log.js';
import { HttpError, type Ctx } from '../http/core.js';
import { adapterFor, datasikaNumberCheckDetail } from '../suppliers/adapters.js';
import { formatGhs } from '../lib/util.js';
import { alertAdmins, notify } from './notify.js';
import { registerJob } from './jobs.js';
import { locked } from './guard.js';
import { adminRefund, checkDelivery, deliveryRequest, markForAutoRefund, refundByHand } from './orders.js';
import { getSetting } from './settings.js';

/** The refund functions take the staff member who pressed the button. Here nobody did: the system is recorded instead. */
const SYSTEM = { user: null, ip: null } as unknown as Ctx;

/** Sends the money of a failed order back the way it came. False = it needs the admin, who has been told. */
async function sendBack(o: any, reason: string): Promise<boolean> {
  try {
    await adminRefund(SYSTEM, o.reference, { reason });
  } catch (e) {
    const why = e instanceof HttpError ? e.message : 'no answer from Paystack';
    log.warn('auto refund failed', { ref: o.reference, err: e });
    // The refund may already be with Paystack (the answer was lost): never start a second one. The admin checks it.
    await q(`INSERT INTO refunds (order_id, payment_id, amount_minor, reason, status, requested_by_type)
        SELECT $1, (SELECT id FROM payments WHERE order_id = $1 AND status = 'success' ORDER BY id LIMIT 1), $2, $3, 'requested', 'admin'
        WHERE EXISTS (SELECT 1 FROM orders WHERE id = $1 AND status = 'failed') ON CONFLICT DO NOTHING`,
      [o.id, o.total_minor, `Automatic refund did not go through: ${why}`]);
    alertAdmins(`Refund needs you: ${o.reference}`, `The automatic refund of ${formatGhs(Number(o.total_minor))} for ${o.reference} is not confirmed (${why}). Check Paystack first, then finish it in Payments & refunds.`);
    return false;
  }
  return true;
}

/**
 * The supplier did not accept the number, so nothing was sent and nothing was charged. The money goes back the way it came:
 * wallet orders to the wallet, Mobile Money and card orders through Paystack. If Paystack refuses, the order lands in the
 * admin's refund list instead, so it can never be forgotten.
 */
export async function autoRefund(orderId: number) {
  if ((await getSetting('limits'))?.auto_refund_number !== true) return;
  const o = await markForAutoRefund(orderId);
  if (!o) return;
  if (!(await sendBack(o, 'The network is still verifying this number'))) return;
  await notify({ userId: o.user_id, email: o.contact_email, orderId: Number(o.id), type: 'order_number_wait', title: `Refund for ${o.reference}`, body: `The network is still verifying ${o.recipient_phone}, so we could not send this bundle. Your ${formatGhs(Number(o.total_minor))} is going back to ${o.payment_source === 'wallet' ? 'your wallet' : 'the Mobile Money or card you paid with'}. We will tell you when the number is ready.` });
  await q(`INSERT INTO number_watch (order_id, user_id, phone, network_code) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [o.id, o.user_id, o.recipient_phone, o.network_code]);
}
/**
 * An order the supplier surely did not deliver, that nobody sent again or refunded in the meantime. The supplier is asked one last time:
 * only a clear "not delivered" sends the money back. Any doubt goes to the admin.
 */
export async function autoRefundFailed(orderId: number) {
  const g = await getSetting('guard'); if (!g?.auto_refund_failed) return;
  if (await locked() || await refundByHand()) return;
  const o = await one<any>(`SELECT o.* FROM orders o WHERE o.id = $1 AND o.status = 'failed' AND o.paid_at IS NOT NULL AND o.free_code_id IS NULL AND NOT EXISTS (SELECT 1 FROM refunds r WHERE r.order_id = o.id AND r.status NOT IN ('rejected','failed'))
      AND NOT EXISTS (SELECT 1 FROM delivery_attempts a WHERE a.order_id = o.id AND a.status IN ('sending','pending','unknown','success'))`, [orderId]);
  if (!o || (o.payment_source === 'wallet' && !o.user_id)) return;
  const product = await one<any>('SELECT * FROM products WHERE id = $1', [o.product_id]);
  for (const a of await q<any>('SELECT a.*, s.adapter, s.name FROM delivery_attempts a JOIN suppliers s ON s.id = a.supplier_id WHERE a.order_id = $1 AND a.supplier_reference IS NOT NULL ORDER BY a.id', [o.id])) {
    const ad = adapterFor(a.adapter); if (!ad?.checkStatus) continue;
    const r = await ad.checkStatus(deliveryRequest(o, product, a.request_id), a.supplier_reference).catch(() => ({ outcome: 'unknown' as const }));
    if (r.outcome === 'success') { await checkDelivery(Number(a.id), 99); return; }
    if (r.outcome !== 'failed') { alertAdmins(`Refund needs you: ${o.reference}`, `${a.name} no longer gives a clear answer about ${o.reference}, so the money was not sent back by itself. Check there, then refund it or send it again.`); return; }
  }
  if (await sendBack(o, 'We could not deliver this order')) alertAdmins(`Refunded by itself: ${o.reference}`, `${formatGhs(Number(o.total_minor))} is going back to the customer for ${o.reference}. The supplier confirmed it was not delivered.`);
}
registerJob('auto_refund_failed', async (p) => autoRefundFailed(Number(p.orderId)));
registerJob('auto_refund', async (p) => autoRefund(Number(p.orderId)));

/** Looks again at refunded numbers every 6 hours, for 30 days. When the supplier accepts one, its customer is told once. */
export async function checkWatchedNumbers(check: (phone: string) => Promise<{ status: string; pending?: boolean } | null> = datasikaNumberCheckDetail) {
  await q(`UPDATE number_watch SET status = 'closed' WHERE status = 'waiting' AND created_at < now() - interval '30 days'`);
  const rows = await q<any>(`SELECT w.*, o.reference FROM number_watch w JOIN orders o ON o.id = w.order_id
      WHERE w.status = 'waiting' AND (w.checked_at IS NULL OR w.checked_at < now() - interval '6 hours') AND w.created_at < now() - interval '1 hour' ORDER BY w.checked_at NULLS FIRST LIMIT 10`);
  if (!rows.length) return;
  const sika = !!process.env.DATASIKA_API_KEY && !!(await one(`SELECT 1 FROM suppliers WHERE adapter = 'datasika' AND is_enabled`));
  for (const w of rows) {
    await q('UPDATE number_watch SET checked_at = now() WHERE id = $1', [w.id]);
    // Delivered since then (any supplier), or the supplier now says yes.
    let ready = !!(await one(`SELECT 1 FROM orders WHERE recipient_phone = $1 AND network_code = $2 AND status = 'successful' AND delivered_at > $3`, [w.phone, w.network_code, w.created_at]));
    if (!ready && sika && w.network_code === 'MTN') { const r = await check(w.phone).catch(() => null); ready = r?.status === 'verified' && !r.pending; }
    if (!ready) continue;
    await tx(async (db) => {
      const won = await db.query(`UPDATE number_watch SET status = 'ready', ready_at = now() WHERE id = $1 AND status = 'waiting' RETURNING id`, [w.id]);
      if (won.rowCount) await notify({ userId: w.user_id, orderId: Number(w.order_id), type: 'order_number_ready', title: `${w.phone} is ready`, body: `The network has finished verifying ${w.phone}. You can buy data for it now.` }, db);
    });
  }
}
