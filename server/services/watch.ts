// Watches the shop for the owner: a supplier that stops answering, many payments failing at once, and activity that does not look normal.
import { q } from '../db/pool.js';
import { formatGhs } from '../lib/util.js';
import { alertAdmins } from './notify.js';

const down = new Map<number, { since: number; fails: number; told: boolean }>();
/** True once the owner was told this supplier does not answer, until it answers again. */
export const supplierDown = (id: number) => !!down.get(id)?.told;
const DOWN_FAILS = 3, DOWN_MS = 4 * 60_000;
/** Called after every supplier connection check. Three misses in a row over at least 4 minutes means it is down; the owner also hears when it is back. */
export async function supplierAnswered(id: number, name: string, ok: boolean, now = Date.now()) {
  const d = down.get(id);
  if (ok) {
    down.delete(id);
    if (d?.told) await alertAdmins(`${name} is back`, `${name} is answering again after about ${Math.max(1, Math.round((now - d.since) / 60_000))} minutes. Check Needs review for any order that was caught in between.`);
    return;
  }
  const cur = d ?? { since: now, fails: 0, told: false };
  cur.fails++; down.set(id, cur);
  if (!cur.told && cur.fails >= DOWN_FAILS && now - cur.since >= DOWN_MS) {
    cur.told = true;
    await alertAdmins(`${name} is not answering`, `We could not reach ${name} for about ${Math.round((now - cur.since) / 60_000)} minutes. New orders may be delayed. Check your ${name} account, or send orders to another supplier in Suppliers & routing.`);
  }
}

const told = new Map<string, number>();
const once = async (key: string, hours: number, subject: string, body: string) => {
  if (Date.now() - (told.get(key) ?? 0) < hours * 3600_000) return;
  told.set(key, Date.now()); if (told.size > 2000) told.delete(told.keys().next().value!);
  await alertAdmins(subject, body);
};
export const BIG_ORDER_MINOR = 30_000, BIG_DEPOSIT_MINOR = 100_000, MANY_ORDERS = 10, MANY_FAILED = 5;
/** Nothing is blocked here: the owner is told and decides. Test orders never count. */
export async function watchActivity() {
  const f = (await q<{ n: number; reason: string | null }>(`SELECT count(DISTINCT p.order_id)::int AS n, mode() WITHIN GROUP (ORDER BY p.gateway_response) AS reason FROM payments p JOIN orders o ON o.id = p.order_id
      WHERE p.status = 'failed' AND p.updated_at > now() - interval '30 minutes' AND p.created_at > now() - interval '2 hours' AND NOT o.is_test`))[0]!;
  if (f.n >= MANY_FAILED) await once('payfail', 1, 'Many payments are failing', `${f.n} orders had a failed payment in the last 30 minutes${f.reason ? ` (mostly: ${String(f.reason).slice(0, 80)})` : ''}. Mobile Money or Paystack may have a problem. Check status.paystack.com.`);
  for (const o of await q<any>(`SELECT id, reference, total_minor, recipient_phone FROM orders WHERE paid_at > now() - interval '30 minutes' AND total_minor >= $1 AND NOT is_test ORDER BY id LIMIT 20`, [BIG_ORDER_MINOR]))
    await once(`big:${o.id}`, 24, `Large order: ${o.reference}`, `${formatGhs(Number(o.total_minor))} was paid for ${o.recipient_phone}. Have a look if this is not a customer you know.`);
  for (const d of await q<any>(`SELECT d.id, d.amount_minor, u.full_name FROM wallet_deposits d JOIN users u ON u.id = d.user_id WHERE d.status = 'success' AND d.paid_at > now() - interval '30 minutes' AND d.amount_minor >= $1 LIMIT 20`, [BIG_DEPOSIT_MINOR]))
    await once(`dep:${d.id}`, 24, `Large wallet top-up: ${formatGhs(Number(d.amount_minor))}`, `${d.full_name} added ${formatGhs(Number(d.amount_minor))} to their wallet.`);
  for (const b of await q<any>(`SELECT COALESCE('u' || o.user_id, o.contact_phone, o.contact_email) AS who, max(COALESCE(u.full_name, o.contact_phone, 'A guest')) AS name, count(*)::int AS n, sum(o.total_minor)::bigint AS total
      FROM orders o LEFT JOIN users u ON u.id = o.user_id WHERE o.paid_at > now() - interval '30 minutes' AND NOT o.is_test AND o.bulk_batch_id IS NULL AND COALESCE('u' || o.user_id, o.contact_phone, o.contact_email) IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM agents a WHERE a.user_id = o.user_id) GROUP BY 1 HAVING count(*) >= $1 LIMIT 20`, [MANY_ORDERS]))
    await once(`many:${b.who}`, 6, `Unusual: ${b.n} orders in 30 minutes`, `${b.name} paid for ${b.n} orders (${formatGhs(Number(b.total))}) in the last 30 minutes. Check that this looks right.`);
}
