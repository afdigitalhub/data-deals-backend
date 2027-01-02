// The website checks itself every minute: double prices, sudden price changes, selling at a loss, a supplier that stopped, paid orders that do not move.
// It only reads and tells. It never changes a price, an order or money.
import { log } from '../lib/log.js';
import { one, q } from '../db/pool.js';
import { config } from '../config.js';
import { formatGhs } from '../lib/util.js';
import { alertAdmins } from './notify.js';
import { queueUserPush } from './push.js';
import { getSetting } from './settings.js';

export interface Problem { key: string; title: string; body: string; link: string; label: string; once?: boolean; /** Repeat after this many hours instead of 6. */ hours?: number }
/** Below this a supplier's wallet is called almost finished. */
export const LOW_WALLET_MINOR = 15_000;
/** A wallet alert rings the owner's phone every minute for this long (or until he opens his alerts or tops up), then again at the next hourly reminder. */
const RING_MINUTES = 15;
const NET: Record<string, string> = { MTN: 'MTN', TELECEL: 'Telecel', AT: 'AT' }; const at = (d: Date | string) => new Date(d).toLocaleString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });
const orders = (n: number) => `${n} order${n === 1 ? '' : 's'}`;
const LAST = `JOIN LATERAL (SELECT supplier_id FROM delivery_attempts x WHERE x.order_id = o.id ORDER BY x.attempt_no DESC LIMIT 1) a ON true`;

export async function findProblems(): Promise<Problem[]> {
  const out: Problem[] = [];
  const ps = await q<any>(`SELECT p.id, p.network_code, p.name, p.price_minor, p.fee_minor, ac.price_minor AS agent,
      (SELECT (l.before_data->>'price_minor')::bigint + COALESCE((l.before_data->>'fee_minor')::bigint, 0) FROM audit_logs l WHERE l.entity_type = 'product' AND l.entity_id = p.id::text AND l.action = 'product.update' AND l.created_at > now() - interval '24 hours' ORDER BY l.created_at LIMIT 1) AS was,
      -- Back near a price it already had this week is a correction, not a strange change.
      EXISTS (SELECT 1 FROM audit_logs l WHERE l.entity_type = 'product' AND l.entity_id = p.id::text AND l.action = 'product.update' AND l.created_at > now() - interval '7 days'
        AND abs((l.before_data->>'price_minor')::bigint + COALESCE((l.before_data->>'fee_minor')::bigint, 0) - p.price_minor - p.fee_minor) * 10 <= p.price_minor + p.fee_minor) AS usual,
      (SELECT COALESCE(o.actual_cost_minor, o.expected_cost_minor) FROM orders o WHERE o.product_id = p.id AND o.status = 'successful' AND NOT o.is_test AND o.delivered_at > now() - interval '7 days' AND COALESCE(o.actual_cost_minor, o.expected_cost_minor) > 0 ORDER BY o.delivered_at DESC LIMIT 1) AS cost
    FROM products p LEFT JOIN agent_cost_prices ac ON ac.product_id = p.id WHERE p.kind = 'data' AND p.status = 'live' ORDER BY p.network_code, p.data_mb`);
  for (const p of ps) {
    const name = `${NET[p.network_code] ?? p.network_code} ${p.name}`; const price = Number(p.price_minor), fee = Number(p.fee_minor), total = price + fee, was = p.was === null ? null : Number(p.was), agent = p.agent === null ? null : Number(p.agent), cost = p.cost === null ? null : Number(p.cost); const link = '/admin/products', label = 'Open products';
    if (fee * 5 > price) out.push({ key: `fee:${p.id}`, title: `${name}: customers see a wrong price`, body: `The price is ${formatGhs(price)} but an extra fee of ${formatGhs(fee)} is added, so customers see ${formatGhs(total)}. Open the bundle and make the extra fee 0.`, link, label });
    else if (was && !p.usual && Math.abs(total - was) >= was * 0.4) out.push({ key: `jump:${p.id}:${total}`, title: `${name}: big price change`, body: `It went from ${formatGhs(was)} to ${formatGhs(total)} in the last 24 hours. If you did not mean that, correct it now.`, link, label, once: true });
    if (agent !== null && agent > total) out.push({ key: `agent:${p.id}`, title: `${name}: agents pay more than customers`, body: `Customers pay ${formatGhs(total)} and agents pay ${formatGhs(agent)}. Agents cannot sell it with profit.`, link, label });
    const low = Math.min(total, agent ?? total); if (cost !== null && low < cost) out.push({ key: `loss:${p.id}`, title: `${name}: you are losing money`, body: `The supplier took ${formatGhs(cost)} the last time, and ${low === total ? 'customers' : 'agents'} pay ${formatGhs(low)}. You lose ${formatGhs(cost - low)} on each one.`, link, label });
  }
  // Every order is counted once, at the supplier that has it now, however many times it was tried.
  for (const s of await q<any>(`SELECT s.id, s.name, count(*)::int AS n, sum(o.total_minor)::bigint AS m, min(o.paid_at) AS oldest, (SELECT max(d.delivered_at) FROM orders d WHERE d.supplier_id = s.id AND d.status = 'successful' AND NOT d.is_test) AS last
      FROM orders o ${LAST} JOIN suppliers s ON s.id = a.supplier_id WHERE o.status IN ('processing','needs_review') AND NOT o.is_test AND o.paid_at < now() - interval '2 hours' GROUP BY s.id, s.name HAVING count(*) >= 3 ORDER BY 3 DESC`)) {
    if (s.last && Date.now() - new Date(s.last).getTime() < 2 * 3600_000) continue;
    out.push({ key: `stop:${s.id}`, title: `${s.name} has stopped delivering`, body: `${orders(s.n)} (${formatGhs(Number(s.m))}) have waited over 2 hours. The oldest was paid ${at(s.oldest)}. ${s.last ? `The last delivery was ${at(s.last)}` : 'No delivery yet'}. Call ${s.name} now, and choose another supplier for new orders. Do not refund or resend before they answer.`, link: '/admin/suppliers', label: 'Open suppliers' });
  }
  // A network whose supplier is switched off: customers can pay, but nothing is sent.
  const routing: any = await getSetting('routing');
  for (const n of await q<any>(`SELECT p.network_code AS net, count(*)::int AS n FROM products p JOIN networks w ON w.code = p.network_code AND w.is_active WHERE p.kind = 'data' AND p.status = 'live' AND NOT p.sold_out AND p.supplier_id IS NULL GROUP BY 1 ORDER BY 1`)) {
    const id = Number(routing?.networks?.[n.net] ?? routing?.default_supplier_id ?? 0); if (!id) continue;
    const s = await one<any>('SELECT name, is_enabled, adapter FROM suppliers WHERE id = $1', [id]);
    if (s && !s.is_enabled && s.adapter !== 'manual') out.push({ key: `off:${n.net}`, title: `${NET[n.net] ?? n.net} orders are not being sent`, body: `${s.name} is switched off, but ${NET[n.net] ?? n.net} orders go to it. Customers can still pay and their orders will wait. Switch ${s.name} on, choose another supplier, or mark ${NET[n.net] ?? n.net} out of stock.`, link: '/admin/suppliers', label: 'Open suppliers' });
  }
  const held = (await one<any>(`SELECT count(*)::int AS n, sum(total_minor)::bigint AS m FROM orders WHERE status = 'queued' AND fulfilment_mode = 'manual' AND NOT is_test AND paid_at < now() - interval '10 minutes'`))!;
  if (held.n) out.push({ key: 'held', title: 'Paid orders are waiting for you', body: `${orders(held.n)} (${formatGhs(Number(held.m))}) paid but not sent to any supplier. Open the hold list and send ${held.n === 1 ? 'it' : 'them'}.`, link: '/admin/holds', label: 'Open hold list' });
  const r = (await one<any>(`SELECT (SELECT count(*)::int FROM orders WHERE status = 'paid' AND NOT is_test AND paid_at < now() - interval '10 minutes') AS paid,
      (SELECT count(*)::int FROM orders WHERE status = 'needs_review' AND NOT is_test AND paid_at < now() - interval '24 hours') AS review,
      (SELECT count(*)::int FROM orders WHERE status = 'processing' AND NOT is_test AND paid_at < now() - interval '24 hours') AS long, (SELECT COALESCE(sum(total_minor),0)::bigint FROM orders WHERE status = 'processing' AND NOT is_test AND paid_at < now() - interval '24 hours') AS longm, (SELECT count(*)::int FROM agent_withdrawals WHERE status = 'requested' AND created_at < now() - interval '24 hours') AS payouts`))!;
  if (r.paid) out.push({ key: 'paid', title: 'Paid orders are not moving', body: `${orders(r.paid)} paid more than 10 minutes ago and not sent to a supplier yet.`, link: '/admin/orders', label: 'Open orders' });
  if (r.long) out.push({ key: 'long', title: 'Orders sending for over a day', body: `${orders(r.long)} (${formatGhs(Number(r.longm))}) went to the supplier more than 24 hours ago and have not arrived. Your dashboard has a ready message with the codes: copy it, send it to the supplier and ask for an answer. If they say no, open the order and refund it or send it again.`, link: '/admin', label: 'Open dashboard' });
  if (r.review) out.push({ key: 'review', title: 'Orders under review for over a day', body: `${orders(r.review)} need you. Check them with the supplier.`, link: '/admin/review', label: 'Open review' });
  const dbl = (await one<any>(`SELECT count(*)::int AS n, string_agg(reference, ', ') AS l FROM (SELECT o.reference FROM orders o WHERE o.status = 'successful' AND NOT o.is_test AND o.delivered_at > now() - interval '7 days' AND EXISTS (SELECT 1 FROM refunds f WHERE f.order_id = o.id AND f.status = 'processed' AND f.reason NOT LIKE 'Duplicate payment%')
      UNION SELECT o.reference FROM orders o JOIN delivery_attempts a ON a.order_id = o.id AND a.status = 'success' WHERE NOT o.is_test AND o.paid_at > now() - interval '7 days' GROUP BY o.id, o.reference HAVING count(*) > 1) z`))!;
  if (dbl.n) out.push({ key: `double:${dbl.l}`.slice(0, 120), title: 'An order got data and a refund, or data twice', body: `Check: ${String(dbl.l).slice(0, 300)}. Open it and see what happened before you send or refund anything else.`, link: '/admin/orders', label: 'Open orders', once: true });
  if (r.payouts) out.push({ key: 'payouts', title: 'Agents are waiting for their money', body: `${r.payouts} withdrawal${r.payouts === 1 ? ' has' : 's have'} waited over 24 hours.`, link: '/admin/agents?tab=withdrawals', label: 'Open withdrawals' });
  // A supplier's wallet is almost finished: told at once and again every hour in the day until it is topped up. Only suppliers that orders really go to.
  const used = [routing?.default_supplier_id, ...Object.values(routing?.networks ?? {})].map(Number).filter(Boolean);
  for (const s of await q<any>(`SELECT s.id, s.name, s.balance_minor::bigint AS b FROM suppliers s WHERE s.is_enabled AND s.adapter <> 'manual' AND s.balance_minor < $1 AND s.balance_checked_at > now() - interval '2 hours'
      AND (s.id = ANY($2::int[]) OR EXISTS (SELECT 1 FROM products p WHERE p.supplier_id = s.id AND p.status IN ('live', 'express')) OR EXISTS (SELECT 1 FROM orders o WHERE o.supplier_id = s.id AND NOT o.is_test AND o.paid_at > now() - interval '24 hours')) ORDER BY s.balance_minor`, [LOW_WALLET_MINOR, used])) {
    const empty = Number(s.b) < 1000; out.push({ key: `low:${s.id}${empty ? ':empty' : ''}`, title: empty ? `${s.name} money is finished` : `${s.name} money is almost finished`, body: `${formatGhs(Number(s.b))} is left in your ${s.name} wallet. Top it up now${empty ? ', paid orders will wait until you do' : ' so orders do not stop'}. This reminder comes every hour until you top up.`, link: '/admin/suppliers', label: 'Open suppliers', hours: 1 });
  }
  for (const s of await q<any>(`SELECT id, name, last_check_message FROM suppliers WHERE is_enabled AND last_check_ok = false`)) out.push({ key: `key:${s.id}`, title: `${s.name} does not answer the website`, body: `${String(s.last_check_message ?? 'The last check failed').slice(0, 160)}. New orders to it may fail.`, link: '/admin/suppliers', label: 'Open suppliers' });
  return out;
}

/** Keeps ringing the phones of owners and admins who have not opened the alert yet. Only the phone rings again: the alert list keeps one line. */
async function ring(p: Problem, now: Date) {
  const c = await one<any>(`SELECT told_at FROM site_problems WHERE key = $1 AND fixed_at IS NULL`, [p.key]); if (!c?.told_at) return;
  const mins = (now.getTime() - new Date(c.told_at).getTime()) / 60_000; if (mins < 0.5 || mins > RING_MINUTES) return;
  const who = await q<{ id: number }>(`SELECT u.id FROM users u WHERE u.role IN ('owner', 'admin') AND u.status = 'active'
      AND (SELECT n.read_at IS NULL FROM notifications n WHERE n.user_id = u.id AND n.type = 'admin_alert' AND n.title = $1 ORDER BY n.id DESC LIMIT 1)`, [p.title]);
  await queueUserPush(who.map((u) => Number(u.id)), { title: p.title, body: p.body.replace(/ This reminder comes.*$/, '') + ' Tap to stop the ringing.', url: '/admin/alerts', tag: `wallet-${p.key.split(':')[1]}`, ring: true }, `ring:${p.key}:${Math.floor(now.getTime() / 60_000)}`);
}

/** Every minute. A new problem is told at once. An open one is repeated every 6 hours in the day (a wallet that is finishing, every hour). A fixed one is confirmed once. */
export async function watchSite(now = new Date()) {
  const list = await findProblems(); const keys = list.map((p) => p.key); const day = config.isTest || (now.getUTCHours() >= 6 && now.getUTCHours() < 22);
  for (const p of list) {
    const cur = await one<any>(`INSERT INTO site_problems (key, title, body, link) VALUES ($1,$2,$3,$4) ON CONFLICT (key) DO UPDATE SET title = EXCLUDED.title, body = EXCLUDED.body, link = EXCLUDED.link, first_at = CASE WHEN site_problems.fixed_at IS NULL THEN site_problems.first_at ELSE now() END, told_at = CASE WHEN site_problems.fixed_at IS NULL THEN site_problems.told_at END, fixed_at = NULL RETURNING told_at`, [p.key, p.title, p.body, p.link]);
    const due = !cur.told_at || (!p.once && day && now.getTime() - new Date(cur.told_at).getTime() > (p.hours ?? 6) * 3600_000); if (!due) continue;
    const [mine] = await q(`UPDATE site_problems SET told_at = $3 WHERE key = $1 AND told_at IS NOT DISTINCT FROM $2 RETURNING key`, [p.key, cur.told_at, now]); if (mine) await alertAdmins(p.title, p.body);
  }
  if (day) for (const p of list) if (p.key.startsWith('low:')) await ring(p, now).catch((e) => log.warn('wallet ring failed', { err: e }));
  for (const f of await q<any>(`UPDATE site_problems SET fixed_at = now() WHERE fixed_at IS NULL AND NOT (key = ANY($1::text[])) RETURNING key, title`, [keys])) if (/^(fee|stop|key|loss|off):/.test(f.key) || (f.key.startsWith('low:') && !keys.some((k) => k.split(':').slice(0, 2).join(':') === f.key.split(':').slice(0, 2).join(':')))) await alertAdmins(`Fixed: ${f.title}`, 'The website checked again and this is okay now.');
}
