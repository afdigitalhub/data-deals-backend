// "Please be patient": when somebody's own paid order takes long, they are told once, before they worry or order again.
import { q } from '../db/pool.js';
import { notify } from './notify.js';
import { queueUserPush } from './push.js';

const AFTER_MIN = 45;
export async function patienceMessages(now = new Date()): Promise<number> {
  const h = now.getUTCHours(); if (h < 6 || h >= 21) return 0; // Ghana time: nobody is woken up for this
  // Marked first, so a message can never go out twice. Only today's waiting orders: very old ones are for the team, not for a message.
  const rows = await q(`UPDATE orders SET patience_at = now() WHERE id IN (SELECT id FROM orders WHERE status IN ('paid','queued','processing') AND patience_at IS NULL AND NOT is_test AND kind = 'data'
      AND paid_at < now() - make_interval(mins => $1) AND paid_at > now() - interval '12 hours' ORDER BY id LIMIT 200 FOR UPDATE SKIP LOCKED) RETURNING id, user_id, reference, recipient_phone, network_code, product_snapshot->>'name' AS product`, [AFTER_MIN]);
  const net = (c: string) => (c === 'AT' ? 'AirtelTigo' : c === 'TELECEL' ? 'Telecel' : c);
  const calm = 'Your order keeps its place and your money is safe. Please do not order again. If it cannot be delivered, you get a full refund.';
  const byUser = new Map<number, any[]>(); let sent = 0;
  for (const o of rows) {
    if (o.user_id) { byUser.set(Number(o.user_id), [...(byUser.get(Number(o.user_id)) ?? []), o]); continue; }
    await notify({ userId: null, orderId: Number(o.id), type: 'order_patience', title: 'Your data is still on the way', body: `${net(o.network_code)} is slow right now, so ${o.product} to ${o.recipient_phone} is taking longer. ${calm}` }); sent++;
  }
  // Somebody with many orders waiting gets one message about all of them, and at most one in three hours.
  for (const [userId, list] of byUser) {
    if ((await q(`SELECT 1 FROM notifications WHERE user_id = $1 AND type = 'patience' AND created_at > now() - interval '3 hours' LIMIT 1`, [userId])).length) continue;
    const one = list.length === 1; const title = one ? 'Your data is still on the way' : `${list.length} orders are still on the way`;
    const body = one ? `${net(list[0].network_code)} is slow right now, so ${list[0].product} to ${list[0].recipient_phone} is taking longer. ${calm}` : `The network is slow right now, so they are taking longer. ${calm.replace('Your order keeps its place', 'Your orders keep their place')}`;
    await notify({ userId, type: 'patience', title, body }); await queueUserPush([userId], { title, body, url: '/account/orders', tag: 'patience' }, `patience:${userId}:${list[0].id}`).catch(() => {}); sent++;
  }
  return sent;
}
