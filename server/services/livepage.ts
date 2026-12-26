// The public delivery page: real orders only, newest first, good and slow alike. Never a name, never a full number.
import { q } from '../db/pool.js';
import { config } from '../config.js';
import { maskPhone } from '../lib/util.js';
import { getSetting } from './settings.js';

export async function liveDeliveries() {
  if ((await getSetting('live_page'))?.enabled === false) return { enabled: false, today: 0, items: [] };
  const test = config.isTest; // practice orders never show on the real site
  const where = `status = 'successful' AND kind = 'data' AND paid_at IS NOT NULL AND delivered_at >= paid_at AND free_code_id IS NULL AND ($1 OR NOT is_test)`;
  const rows = await q<any>(`SELECT recipient_phone, network_code, (product_snapshot->>'data_mb')::int AS mb, extract(epoch FROM delivered_at - paid_at)::int AS secs, delivered_at FROM orders WHERE ${where} AND delivered_at > now() - interval '7 days' ORDER BY delivered_at DESC LIMIT 25`, [test]);
  const [t] = await q<any>(`SELECT count(*)::int AS n FROM orders WHERE ${where} AND delivered_at >= date_trunc('day', now())`, [test]);
  return { enabled: true, today: Number(t?.n ?? 0), items: rows.map((r) => ({ phone: maskPhone(r.recipient_phone), network: r.network_code, dataMb: r.mb, seconds: Math.max(0, r.secs), at: r.delivered_at })) };
}
