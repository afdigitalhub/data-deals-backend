// Membership card: tier from recent delivered spend, all-time rank, a personal payment code and saved MoMo numbers.
import { paymentsMode } from '../config.js';
import { one, q, isUniqueViolation } from '../db/pool.js';
import { humanCode } from '../lib/crypto.js';
import { HttpError, conflict } from '../http/core.js';
import { rewardsSettings } from './rewards.js';
import { walletBalance } from './wallet.js';

export type Tier = 'bronze' | 'silver' | 'gold' | 'platinum';
export const TIER_ORDER: Tier[] = ['bronze', 'silver', 'gold', 'platinum'];
export const TIER_LABEL: Record<Tier, string> = { bronze: 'Bronze', silver: 'Silver', gold: 'Gold', platinum: 'Platinum' };
export interface TierRules { window_days: number; silver_minor: number; gold_minor: number; platinum_minor: number }

/** Tier for a delivered spend, and how much more reaches the next one. */
export function tierFor(spendMinor: number, t: TierRules) {
  const floors: Record<Tier, number> = { bronze: 0, silver: t.silver_minor, gold: t.gold_minor, platinum: t.platinum_minor };
  let tier: Tier = 'bronze';
  for (const x of TIER_ORDER) if (spendMinor >= floors[x]) tier = x;
  const i = TIER_ORDER.indexOf(tier);
  const next = i < TIER_ORDER.length - 1 ? TIER_ORDER[i + 1] : null;
  const from = floors[tier]; const to = next ? floors[next] : null;
  return {
    tier, label: TIER_LABEL[tier], next, nextLabel: next ? TIER_LABEL[next] : null,
    toNextMinor: to === null ? 0 : Math.max(0, to - spendMinor),
    progress: to === null ? 1 : to > from ? Math.min(1, (spendMinor - from) / (to - from)) : 1,
  };
}

const includeTest = () => paymentsMode() !== 'live';

/** Position among everyone with delivered spend, by all-time delivered spend. null when nothing delivered yet. */
export async function rankPosition(userId: number) {
  const r = (await one(`WITH s AS (SELECT user_id, sum(total_minor) AS spend FROM orders WHERE status = 'successful' AND user_id IS NOT NULL AND ($2 OR NOT is_test) GROUP BY user_id)
    SELECT (SELECT spend FROM s WHERE user_id = $1) AS mine, (SELECT count(*)::int FROM s) AS total,
      (SELECT count(*)::int FROM s WHERE spend > (SELECT spend FROM s WHERE user_id = $1)) AS ahead`, [userId, includeTest()]))!;
  return { rank: r.mine === null ? null : r.ahead + 1, of: r.total, spendMinor: Number(r.mine ?? 0) };
}

export async function membership(userId: number) {
  const s = await rewardsSettings();
  const t = (s as any).tiers as TierRules;
  const it = includeTest();
  const u = (await one('SELECT full_name, email, phone, created_at, payment_code FROM users WHERE id = $1', [userId]))!;
  const o = (await one(`SELECT
      COALESCE(sum(total_minor) FILTER (WHERE status = 'successful' AND delivered_at > now() - make_interval(days => $3)), 0)::bigint AS recent,
      COALESCE(sum(total_minor) FILTER (WHERE status = 'successful'), 0)::bigint AS spent,
      count(*) FILTER (WHERE status = 'successful')::int AS delivered,
      count(*) FILTER (WHERE status IN ('failed','refund_pending','refunded'))::int AS failed,
      count(*) FILTER (WHERE status NOT IN ('pending_payment','payment_failed','expired'))::int AS orders,
      COALESCE(avg(total_minor) FILTER (WHERE status = 'successful'), 0)::int AS avg_order
    FROM orders WHERE user_id = $1 AND ($2 OR NOT is_test)`, [userId, it, t.window_days]))!;
  const dep = (await one(`SELECT COALESCE(sum(amount_minor), 0)::bigint AS d FROM wallet_ledger WHERE user_id = $1 AND type = 'deposit'`, [userId]))!;
  const tier = tierFor(Number(o.recent), t);
  const rank = await rankPosition(userId);
  const settled = o.delivered + o.failed;
  const avg = Number(o.avg_order) || 1000;
  return {
    name: u.full_name, email: u.email, phone: u.phone, memberSince: u.created_at,
    memberDays: Math.max(1, Math.floor((Date.now() - new Date(u.created_at).getTime()) / 86_400_000)),
    paymentCode: u.payment_code, balanceMinor: await walletBalance(userId),
    tier: { ...tier, windowDays: t.window_days, recentSpendMinor: Number(o.recent), ordersToNext: tier.next ? Math.max(1, Math.ceil(tier.toNextMinor / avg)) : 0, thresholds: t },
    rank: rank.rank, rankOf: rank.of,
    orders: o.orders, delivered: o.delivered, successPct: settled ? Math.round((o.delivered / settled) * 100) : null,
    depositsMinor: Number(dep.d), spentMinor: Number(o.spent),
  };
}

/** A short code people quote to support or use as their MoMo reference. Made once, on request. */
export async function ensurePaymentCode(userId: number) {
  const cur = await one('SELECT payment_code FROM users WHERE id = $1', [userId]);
  if (cur?.payment_code) return cur.payment_code as string;
  for (let i = 0; i < 8; i++) {
    const code = `RDC${humanCode(6)}`;
    try {
      const r = await one('UPDATE users SET payment_code = $2 WHERE id = $1 AND payment_code IS NULL RETURNING payment_code', [userId, code]);
      if (r) return r.payment_code as string;
      return (await one('SELECT payment_code FROM users WHERE id = $1', [userId]))!.payment_code as string;
    } catch (e) { if (!isUniqueViolation(e)) throw e; }
  }
  throw new HttpError(503, 'Could not make a code right now. Please try again.');
}

// ---------- Saved Mobile Money numbers ----------
export const MAX_MOMO = 5;
export async function listMomo(userId: number) {
  return q('SELECT id, network, number, label, created_at FROM user_momo_numbers WHERE user_id = $1 ORDER BY id', [userId]);
}
export async function addMomo(userId: number, input: { network: string; number: string; label: string | null }) {
  const n = (await one<{ n: number }>('SELECT count(*)::int AS n FROM user_momo_numbers WHERE user_id = $1', [userId]))!.n;
  if (n >= MAX_MOMO) throw conflict(`You can save up to ${MAX_MOMO} numbers. Remove one first.`);
  try {
    return await one('INSERT INTO user_momo_numbers (user_id, network, number, label) VALUES ($1,$2,$3,$4) RETURNING id, network, number, label, created_at', [userId, input.network, input.number, input.label]);
  } catch (e) {
    if (isUniqueViolation(e)) throw conflict('This number is already saved', 'momo_exists');
    throw e;
  }
}
export async function removeMomo(userId: number, id: number) {
  await q('DELETE FROM user_momo_numbers WHERE id = $1 AND user_id = $2', [id, userId]);
}

export { clearLeaderboardCache } from './rewards.js';
