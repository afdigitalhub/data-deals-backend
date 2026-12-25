import { one, q, tx, type Queryable } from '../db/pool.js';
import { paymentsMode } from '../config.js';
import { conflict } from '../http/core.js';
import { formatGhs } from '../lib/util.js';
import { notify } from './notify.js';
import { getSetting } from './settings.js';
import { lockWallet } from './wallet.js';
import { creditReward, isAgentUser } from './rewards.js';

// Loyalty points and the "every N delivered orders" reward. Both are for signed-in customers buying on the main site:
// agents already buy at agent prices, and the profit on a store sale belongs to that store.

const OFF_POINTS = { enabled: false, per_cedi: 1, block_points: 100, block_minor: 50 };
const OFF_MILESTONE = { enabled: false, every: 50, amount_minor: 500 };
async function rules() {
  const r: any = await getSetting('rewards');
  return { points: { ...OFF_POINTS, ...(r?.points ?? {}) }, milestone: { ...OFF_MILESTONE, ...(r?.milestone ?? {}) } };
}
const counts = (order: any) => !!order.user_id && !order.via_store && !(paymentsMode() === 'live' && order.is_test);

export async function pointsBalance(userId: number, db?: Queryable): Promise<number> {
  return (await one<{ n: number }>('SELECT COALESCE(sum(points), 0)::int AS n FROM points_ledger WHERE user_id = $1', [userId], db))!.n;
}
async function deliveredCount(userId: number, db?: Queryable): Promise<number> {
  return (await one<{ n: number }>(`SELECT count(*)::int AS n FROM orders WHERE user_id = $1 AND status = 'successful' AND NOT via_store AND ($2 OR NOT is_test)`, [userId, paymentsMode() !== 'live'], db))!.n;
}

/** Runs when an order is delivered. The points row and the wallet credit are both unique, so a repeat does nothing. */
export async function pointsOnDelivered(db: Queryable, order: any) {
  if (!counts(order)) return;
  const { points, milestone } = await rules();
  if (!points.enabled && !milestone.enabled) return;
  const userId = Number(order.user_id);
  if (await isAgentUser(userId, db)) return;
  const earned = points.enabled ? Math.floor((Number(order.total_minor) * points.per_cedi) / 100) : 0;
  if (earned > 0) await db.query(`INSERT INTO points_ledger (user_id, type, points, order_id) VALUES ($1,'earn',$2,$3) ON CONFLICT DO NOTHING`, [userId, earned, order.id]);
  if (!milestone.enabled || milestone.amount_minor <= 0) return;
  const round = Math.floor((await deliveredCount(userId, db)) / milestone.every);
  if (round < 1) return;
  const ok = await creditReward(db, userId, milestone.amount_minor, `milestone:${userId}:${round}`, `Reward for ${round * milestone.every} delivered orders`);
  if (ok) await notify({ userId, type: 'milestone', title: 'Thank you for buying with us', body: `You have reached ${round * milestone.every} delivered orders. ${formatGhs(milestone.amount_minor)} has been added to your wallet.` }, db);
}

/** Runs when a paid order is refunded: the points it earned are taken back. */
export async function pointsOnRefund(db: Queryable, order: any) {
  await db.query(`INSERT INTO points_ledger (user_id, type, points, order_id)
    SELECT user_id, 'reversal', -points, order_id FROM points_ledger WHERE order_id = $1 AND type = 'earn' ON CONFLICT DO NOTHING`, [order.id]);
}

export async function pointsSummary(userId: number) {
  const { points, milestone } = await rules();
  const agent = await isAgentUser(userId);
  const [balance, delivered, history] = await Promise.all([
    pointsBalance(userId), deliveredCount(userId),
    q(`SELECT l.type, l.points, l.created_at, o.reference FROM points_ledger l LEFT JOIN orders o ON o.id = l.order_id WHERE l.user_id = $1 ORDER BY l.id DESC LIMIT 20`, [userId]),
  ]);
  const blocks = Math.max(0, Math.floor(balance / points.block_points));
  return {
    forCustomers: !agent,
    points: { enabled: points.enabled, balance, perCedi: points.per_cedi, blockPoints: points.block_points, blockMinor: points.block_minor, convertPoints: blocks * points.block_points, convertMinor: blocks * points.block_minor },
    milestone: { enabled: milestone.enabled && milestone.amount_minor > 0, every: milestone.every, amountMinor: milestone.amount_minor, have: delivered % milestone.every, delivered },
    history,
  };
}

/** Turns every full block of points into wallet money. The account row is locked, so two taps cannot spend the same points. */
export async function convertPoints(userId: number) {
  const { points } = await rules();
  if (!points.enabled) throw conflict('Points are switched off at the moment');
  if (!(await getSetting('wallet'))?.enabled) throw conflict('The wallet is switched off at the moment. Your points are safe.');
  return tx(async (db) => {
    await lockWallet(db, userId);
    if (await isAgentUser(userId, db)) throw conflict('Points are for customers. Agents already buy at agent prices.');
    const blocks = Math.floor((await pointsBalance(userId, db)) / points.block_points);
    if (blocks < 1) throw conflict(`You need at least ${points.block_points} points to change them into money`);
    const used = blocks * points.block_points; const minor = blocks * points.block_minor;
    const row = await one<{ id: number }>(`INSERT INTO points_ledger (user_id, type, points) VALUES ($1,'convert',$2) RETURNING id`, [userId, -used], db);
    await creditReward(db, userId, minor, `points:${row!.id}`, `${used} points changed into wallet money`);
    return { usedPoints: used, amountMinor: minor };
  });
}
