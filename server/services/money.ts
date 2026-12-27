import { one, q } from '../db/pool.js';
import { businessRecord } from './records.js';

/**
 * "My money": one plain picture for the owner. Reading only; nothing here moves money.
 *  - what is with the suppliers now (the balance each one reports) and what he wrote down as deposited,
 *  - what belongs to other people: agents' profit, customers' wallets, and paid orders that are not delivered,
 *  - what he can take: profit from delivered orders since the start, less wallet money he added by hand, less what he already took.
 * Agents' profit, supplier cost, Paystack fees and undelivered orders are never inside the profit, so they are not taken away twice.
 */
const HELD: [string, string][] = [['failed', "status = 'failed'"], ['reviewing', "status = 'needs_review'"], ['hold', "status = 'queued'"], ['refunding', "status = 'refund_pending'"], ['sending', "status IN ('paid','processing')"]];

export async function ownerMoney() {
  const [rec, sup, top, held, owed, wd, wallets, given, took, recent] = await Promise.all([
    businessRecord('all'),
    q(`SELECT s.id, s.name, s.balance_minor, s.balance_checked_at FROM suppliers s WHERE s.adapter <> 'manual' AND s.is_enabled ORDER BY s.id`),
    one(`SELECT COALESCE(sum(amount_minor), 0)::bigint AS total, COALESCE(sum(amount_minor) FILTER (WHERE topped_up_at >= date_trunc('day', now())), 0)::bigint AS today FROM supplier_topups`),
    one(`SELECT ${HELD.map(([k, c]) => `COALESCE(sum(total_minor) FILTER (WHERE ${c}), 0)::bigint AS ${k}_m, count(*) FILTER (WHERE ${c})::int AS ${k}_n`).join(', ')} FROM orders WHERE NOT is_test AND paid_at IS NOT NULL`),
    one(`SELECT COALESCE(sum(b), 0)::bigint AS m FROM (SELECT sum(amount_minor) AS b FROM agent_ledger GROUP BY agent_id) t WHERE b > 0`),
    one(`SELECT COALESCE(sum(amount_minor), 0)::bigint AS m FROM agent_withdrawals WHERE status IN ('requested','processing')`),
    one(`SELECT COALESCE(sum(w.amount_minor), 0)::bigint AS m FROM wallet_ledger w JOIN users u ON u.id = w.user_id WHERE u.role = 'customer'`),
    // Wallet money the team typed in by hand (tests, gifts). It buys data like real money, but nobody paid it to the business.
    one(`SELECT COALESCE(sum(w.amount_minor), 0)::bigint AS m FROM wallet_ledger w JOIN users c ON c.id = w.created_by WHERE w.type = 'adjustment' AND c.role <> 'customer' AND w.note IS DISTINCT FROM 'Moved from my sales profit' AND COALESCE(w.note, '') NOT LIKE 'Free data codes%'`),
    one(`SELECT COALESCE(sum(amount_minor), 0)::bigint AS m FROM owner_takeouts`),
    q(`SELECT * FROM (SELECT 'topup' AS kind, t.id, t.amount_minor, t.topped_up_at AS at, s.name AS name, t.note FROM supplier_topups t JOIN suppliers s ON s.id = t.supplier_id
        UNION ALL SELECT 'takeout', id, amount_minor, taken_at, NULL, note FROM owner_takeouts) x ORDER BY at DESC, id DESC LIMIT 8`),
  ]);
  const n = (v: unknown) => Number(v ?? 0);
  const today = rec.days[rec.days.length - 1];
  const known = sup.filter((s: any) => s.balance_minor !== null);
  const h = Object.fromEntries(HELD.map(([k]) => [k, { n: n((held as any)[`${k}_n`]), minor: n((held as any)[`${k}_m`]) }])) as Record<string, { n: number; minor: number }>;
  const agentsMinor = n(owed!.m) + n(wd!.m), walletsMinor = Math.max(0, n(wallets!.m)), handMinor = Math.max(0, n(given!.m)), tookMinor = n(took!.m);
  const heldMinor = h.failed.minor + h.reviewing.minor + h.hold.minor + h.refunding.minor;
  return {
    suppliers: sup.map((s: any) => ({ id: Number(s.id), name: s.name as string, balanceMinor: s.balance_minor === null ? null : Number(s.balance_minor), checkedAt: s.balance_checked_at })),
    supplierTotalMinor: known.reduce((a: number, s: any) => a + Number(s.balance_minor), 0),
    depositedMinor: n(top!.total), depositedTodayMinor: n(top!.today),
    usedMinor: rec.costMinor, usedTodayMinor: today.costMinor,
    profitMinor: rec.profitMinor, profitTodayMinor: today.profitMinor,
    notMine: { agentsMinor, walletsMinor, heldMinor, held: h, sendingMinor: h.sending.minor, totalMinor: agentsMinor + walletsMinor + heldMinor + h.sending.minor },
    handMinor, tookMinor, canTakeMinor: rec.profitMinor - handMinor - tookMinor,
    recent: recent.map((x: any) => ({ kind: x.kind as 'topup' | 'takeout', id: Number(x.id), amountMinor: Number(x.amount_minor), at: x.at, name: x.name ?? null, note: x.note ?? null })),
  };
}
