// The referral bonus wallet. The owner sets money aside here and every referral reward is taken from it before it is given.
// Not enough money: the reward waits, the owner is told, and it is given by itself after he adds money. The balance can never go below zero.
import { one, q, tx, type Queryable } from '../db/pool.js';
import { clearMemo } from '../lib/memo.js';
import { formatGhs } from '../lib/util.js';
import { HttpError, conflict, type Ctx } from '../http/core.js';
import { audit } from './audit.js';
import { alertAdmins } from './notify.js';
import { getSetting } from './settings.js';

export const bonusOn = async () => !!(await getSetting('bonus'))?.enabled;
export const bonusBalance = async (db?: Queryable) => Number((await one<{ b: string }>('SELECT COALESCE(sum(amount_minor), 0)::bigint AS b FROM bonus_ledger', [], db))!.b);
/** One reward at a time, so two rewards can never spend the same money. Released when the transaction ends. */
const hold = (db: Queryable) => db.query('SELECT pg_advisory_xact_lock(7700211)');

/** Takes a reward out of the wallet. 'off' = the wallet is not used; 'short' = not enough money, nothing was taken. */
export async function spendBonus(db: Queryable, r: { amountMinor: number; ref: string; userId?: number | null; note: string }): Promise<'off' | 'ok' | 'short'> {
  if (!(await bonusOn())) return 'off';
  if (r.amountMinor <= 0) return 'ok';
  await hold(db);
  if (await one('SELECT 1 FROM bonus_ledger WHERE ref = $1', [r.ref], db)) return 'ok';
  const left = await bonusBalance(db); const low = Number((await getSetting('bonus'))?.low_minor ?? 0);
  if (left < r.amountMinor) { alertAdmins('Referral bonus wallet: not enough money', `A reward of ${formatGhs(r.amountMinor)} is waiting (${r.note}). The wallet has ${formatGhs(left)}. Add money in Referral bonus wallet, and it is given by itself.`).catch(() => {}); return 'short'; }
  await db.query(`INSERT INTO bonus_ledger (type, amount_minor, ref, user_id, note) VALUES ('reward',$1,$2,$3,$4)`, [-r.amountMinor, r.ref, r.userId ?? null, r.note]);
  if (left >= low && left - r.amountMinor < low) alertAdmins('Referral bonus wallet is low', `${formatGhs(left - r.amountMinor)} is left for referral bonuses. Add money so new bonuses do not wait.`).catch(() => {});
  return 'ok';
}
/** A reward that was cancelled goes back into the wallet, once, and never more than was taken. */
export async function returnBonus(db: Queryable, ref: string, note: string, atMost?: number) {
  await hold(db);
  const r = await one<any>(`SELECT * FROM bonus_ledger WHERE ref = $1 AND type = 'reward'`, [ref], db); if (!r) return;
  const m = Math.min(-Number(r.amount_minor), atMost ?? Infinity); if (m <= 0) return;
  await db.query(`INSERT INTO bonus_ledger (type, amount_minor, ref, user_id, note) VALUES ('give_back',$1,$2,$3,$4) ON CONFLICT (ref) DO NOTHING`, [m, `${ref}:back`, r.user_id, note]);
}
export const takenNow = async (db: Queryable, ref: string) => !!(await one(`SELECT 1 FROM bonus_ledger a WHERE a.ref = $1 AND NOT EXISTS (SELECT 1 FROM bonus_ledger b WHERE b.ref = $1 || ':back')`, [ref], db));

/** The owner adds money, or takes unused money out. The key makes a double tap count once. */
export async function moveBonus(ctx: Ctx, b: { kind: 'add' | 'take'; amountMinor: number; note: string | null; key: string }) {
  return tx(async (db) => {
    await hold(db); const ref = `own:${b.key}`;
    if (!(await one('SELECT 1 FROM bonus_ledger WHERE ref = $1', [ref], db))) {
      const left = await bonusBalance(db);
      if (b.kind === 'take' && b.amountMinor > left) throw conflict(`Only ${formatGhs(left)} is in the wallet.`);
      await db.query(`INSERT INTO bonus_ledger (type, amount_minor, ref, note, created_by) VALUES ($1,$2,$3,$4,$5)`, [b.kind, b.kind === 'add' ? b.amountMinor : -b.amountMinor, ref, b.note || (b.kind === 'add' ? 'Money added' : 'Money taken out'), ctx.user!.id]);
      await audit(ctx, `bonus.${b.kind}`, 'setting', 'bonus', { balance_minor: left }, { amount_minor: b.amountMinor, note: b.note }, db);
    }
    return bonusBalance(db);
  });
}
export async function bonusOverview() {
  const [w] = await q<any>(`SELECT (SELECT count(*) FROM referral_commissions WHERE status = 'held' AND wait_funds)::int + (SELECT count(*) FROM referrals WHERE bonus_wait_minor IS NOT NULL)::int + (SELECT count(*) FROM invite_rewards WHERE status = 'waiting')::int AS n,
      (SELECT COALESCE(sum(amount_minor), 0) FROM referral_commissions WHERE status = 'held' AND wait_funds)::bigint + (SELECT COALESCE(sum(bonus_wait_minor), 0) FROM referrals)::bigint + (SELECT COALESCE(sum(platform_covered_minor), 0) FROM invite_rewards WHERE status = 'waiting')::bigint AS m`);
  const [s] = await q<any>(`SELECT COALESCE(sum(amount_minor) FILTER (WHERE type = 'add'), 0)::bigint AS added, COALESCE(sum(amount_minor) FILTER (WHERE type = 'take'), 0)::bigint AS taken, COALESCE(sum(amount_minor) FILTER (WHERE type IN ('reward','give_back')), 0)::bigint AS given,
      COALESCE(sum(amount_minor) FILTER (WHERE type IN ('reward','give_back') AND created_at >= date_trunc('month', now())), 0)::bigint AS month FROM bonus_ledger`);
  return { balanceMinor: await bonusBalance(), waiting: Number(w.n), waitingMinor: Number(w.m), addedMinor: Number(s.added), takenMinor: -Number(s.taken), givenMinor: -Number(s.given), givenMonthMinor: -Number(s.month) };
}
/** A percent-off prize has no fixed cost, so it cannot be promised from a wallet. */
export async function assertBonusPrizeFits(joinBonus: any, on: boolean) {
  if (on && joinBonus?.enabled && joinBonus.kind === 'percent_off') throw new HttpError(409, 'A percent-off prize has no fixed cost, so the bonus wallet cannot pay for it. Choose money or a free bundle in Rewards first.', 'prize_no_cost');
}
export function clearBonusMemo() { clearMemo('config'); }

/** What the bonus wallet paid on one delivered order, given back to the profit figure: a referral discount, an invite credit, or the cost of a free bundle. */
export const COVERED = (o: string) => `(CASE WHEN ${o}.reward_discount_minor > 0 AND (EXISTS (SELECT 1 FROM bonus_ledger b WHERE b.ref = 'refd:' || ${o}.id AND NOT EXISTS (SELECT 1 FROM bonus_ledger k WHERE k.ref = b.ref || ':back')) OR EXISTS (SELECT 1 FROM bonus_ledger b WHERE b.ref = 'refdl:' || ${o}.id)) THEN ${o}.reward_discount_minor ELSE 0 END
  + CASE WHEN ${o}.invite_credit_minor > 0 THEN COALESCE((SELECT LEAST(i.platform_covered_minor, ${o}.invite_credit_minor) FROM invite_rewards i JOIN bonus_ledger b ON b.ref = 'refi:' || i.order_id WHERE i.used_order_id = ${o}.id LIMIT 1), 0) ELSE 0 END
  + CASE WHEN ${o}.free_code_id IS NOT NULL THEN COALESCE((SELECT COALESCE(${o}.actual_cost_minor, ${o}.expected_cost_minor, 0) FROM referrals r JOIN bonus_ledger b ON b.ref = 'refjoin:' || r.referred_user_id WHERE r.join_free_code_id = ${o}.free_code_id LIMIT 1), 0) ELSE 0 END)`;
/** Wallet rewards that came out of the profit: those the bonus wallet paid are left out. */
export const FROM_PROFIT = `type = 'reward' AND NOT EXISTS (SELECT 1 FROM bonus_ledger b WHERE b.ref = wallet_ledger.reward_ref)`;
