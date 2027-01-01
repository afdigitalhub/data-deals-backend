import { randomInt } from 'node:crypto';
import { paymentsMode } from '../config.js';
import { one, q, tx, isUniqueViolation, type Queryable } from '../db/pool.js';
import { humanCode } from '../lib/crypto.js';
import { bpsOf, formatGhs } from '../lib/util.js';
import { HttpError, conflict, notFound, type Ctx } from '../http/core.js';
import { audit } from './audit.js';
import { alertAdmins, notify } from './notify.js';
import { referralFreeCode } from './freecodes.js';
import { bonusOn, returnBonus, spendBonus } from './bonus.js';
import { getSetting } from './settings.js';
import { lockWallet, walletBalance } from './wallet.js';
import { phoneCreditDelivered, releasePhoneCredit, spinAllowance, voidSpinFromOrder } from './orderspin.js';

// Rewards: refer & earn, invite-a-friend credits, platform promo codes, claimable promos, spin & win, leaderboard.
// Money rules match the wallet: every credit has a unique reward_ref so it happens exactly once, reversals never
// take a wallet below zero, and outcomes (spins, discounts) are always decided on the server.

const today = `date_trunc('day', now() AT TIME ZONE 'Africa/Accra') AT TIME ZONE 'Africa/Accra'`;
const weekStart = `(date_trunc('week', (now() AT TIME ZONE 'Africa/Accra') + interval '1 day') - interval '1 day') AT TIME ZONE 'Africa/Accra'`;
const PAID = `('paid','queued','processing','needs_review','successful','failed','refund_pending','refunded')`;

// "Customers only" mode: Spin & win gives customers discounts and free data, never cash. Wallet-credit prizes are dropped here, wherever they came from.
export async function rewardsSettings() {
  const r = (await getSetting('rewards'))!;
  if (!r.spin.customers_only) return r;
  const kept: Prize[] = r.spin.prizes.filter((p: Prize) => p.kind !== 'wallet');
  if (!kept.some((p) => p.kind === 'none')) return r;
  if (kept.reduce((a, p) => a + p.weight, 0) <= 0) kept.forEach((p) => { if (p.kind === 'none') p.weight = 1; });
  return { ...r, spin: { ...r.spin, prizes: kept } };
}
export async function customersOnly() { return !!(await rewardsSettings()).spin.customers_only; }
/** Agents and resellers do not win from the wheel: it is for their customers. */
export async function isAgentUser(userId: number, db?: Queryable) {
  return !!(await one('SELECT 1 AS x FROM agents WHERE user_id = $1', [userId], db));
}

/** Credits a reward to a wallet exactly once (reward_ref is unique). Returns false if it was already credited. */
export async function creditReward(db: Queryable, userId: number, amountMinor: number, ref: string, note: string) {
  await db.query('SAVEPOINT reward_credit');
  try {
    await db.query(`INSERT INTO wallet_ledger (user_id, type, amount_minor, reward_ref, note) VALUES ($1,'reward',$2,$3,$4)`, [userId, amountMinor, ref, note]);
    await db.query('RELEASE SAVEPOINT reward_credit');
    return true;
  } catch (e) {
    await db.query('ROLLBACK TO SAVEPOINT reward_credit');
    if (isUniqueViolation(e)) return false;
    throw e;
  }
}

/** Takes a reward back, never below a zero balance. What cannot be recovered is reported to the team. */
export async function reverseReward(db: Queryable, userId: number, amountMinor: number, ref: string, note: string) {
  const bal = await lockWallet(db, userId);
  const take = Math.min(amountMinor, Math.max(0, bal));
  if (take > 0) {
    await db.query(`INSERT INTO wallet_ledger (user_id, type, amount_minor, reward_ref, note) VALUES ($1,'reward_reversal',$2,$3,$4) ON CONFLICT DO NOTHING`, [userId, -take, ref, note]);
  }
  if (take < amountMinor) alertAdmins('Reward could not be fully reversed', `${note}: ${formatGhs(amountMinor - take)} was already spent from the wallet of user #${userId}.`);
  return take;
}

// ---------- Refer & earn ----------
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function newCode(n = 6) { let s = ''; for (let i = 0; i < n; i++) s += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]; return s; }

export async function ensureReferralCode(userId: number): Promise<string> {
  const u = await one<{ referral_code: string | null }>('SELECT referral_code FROM users WHERE id = $1', [userId]);
  if (u?.referral_code) return u.referral_code;
  for (let i = 0; i < 8; i++) {
    const code = newCode();
    try {
      const r = await one<{ referral_code: string }>('UPDATE users SET referral_code = COALESCE(referral_code, $2) WHERE id = $1 RETURNING referral_code', [userId, code]);
      return r!.referral_code;
    } catch (e) { if (!isUniqueViolation(e)) throw e; }
  }
  throw new HttpError(500, 'Could not create a referral code, please try again');
}

/** Links a new account to the person who referred it. Self-referral (same account or same phone) is refused quietly. */
export async function attachReferral(db: Queryable, newUser: { id: number; phone: string | null }, code: string | undefined) {
  if (!code) return null;
  const s = await rewardsSettings();
  if (!s.referral.enabled) return null;
  const ref = await one<{ id: number; phone: string | null }>('SELECT id, phone FROM users WHERE referral_code = $1', [code.trim().toUpperCase()], db);
  if (!ref || ref.id === newUser.id) return null;
  if (ref.phone && newUser.phone && ref.phone === newUser.phone) return null;
  const ins = await one<{ id: number }>('INSERT INTO referrals (referrer_user_id, referred_user_id) VALUES ($1,$2) ON CONFLICT (referred_user_id) DO NOTHING RETURNING id', [ref.id, newUser.id], db);
  if (ins && s.referral.join_bonus?.when !== 'first_order') await joinBonus(db, ref.id, Number(ins.id), newUser.id, s.referral.join_bonus);
  return ref.id;
}

/** The prize the admin chose, given to the referrer once per friend: at sign-up, or when the friend's first order is delivered. Capped per day. */
async function joinBonus(db: Queryable, referrerId: number, referralId: number, newUserId: number, b: any) {
  if (!b?.enabled) return;
  const bought = b.when === 'first_order'; const did = bought ? 'Your friend bought data with your link.' : 'Someone joined with your code.';
  const doneToday = (await one<{ n: number }>(`SELECT count(*)::int AS n FROM referrals WHERE referrer_user_id = $1 AND join_bonus_label IS NOT NULL AND ${bought ? 'join_bonus_at' : 'created_at'} >= ${today}`, [referrerId], db))!.n;
  if (doneToday >= b.max_per_day) return;
  let label = ''; let body = ''; let freeId: number | null = null;
  // The bonus wallet pays first. Not enough: the prize waits and is given after the owner adds money.
  const fund = async (cost: number) => {
    const r = await spendBonus(db, { amountMinor: cost, ref: `refjoin:${newUserId}`, userId: referrerId, note: bought ? 'Prize: a friend bought data' : 'Prize: a friend joined' });
    if (r === 'short') await db.query('UPDATE referrals SET bonus_wait_minor = $2 WHERE id = $1', [referralId, cost]);
    return r;
  };
  if (b.kind === 'wallet') {
    if (b.amount_minor <= 0) return;
    if (await customersOnly() && await isAgentUser(referrerId, db)) return; // customers-only mode: agents earn another way, never cash from here
    if (await fund(b.amount_minor) === 'short') return;
    const ok = await creditReward(db, referrerId, b.amount_minor, `refjoin:${newUserId}`, bought ? 'Referral bonus: a friend bought data' : 'Referral bonus: a friend joined with your code');
    if (!ok) return;
    label = `${formatGhs(b.amount_minor)} in your wallet`; body = `${did} ${formatGhs(b.amount_minor)} has been added to your wallet.`;
  } else if (b.kind === 'free_bundle') {
    const p = await one(`SELECT id, network_code, data_mb, price_minor, fee_minor, cost_minor FROM products WHERE status = 'live' AND NOT sold_out AND kind = 'data' AND network_code = $1 AND data_mb = $2 ORDER BY price_minor LIMIT 1`, [b.network, b.data_mb], db);
    if (!p) return;
    if (await fund(await freeBundleCost(b.network, b.data_mb, p, db)) === 'short') return;
    label = `a free ${b.data_mb >= 1024 ? `${b.data_mb / 1024}GB` : `${b.data_mb}MB`} ${b.network} bundle`;
    freeId = (await referralFreeCode(db, referrerId, p, b.valid_days)).id;
    body = `${did} You won ${label}. Open Refer & earn and tap Get it now within ${b.valid_days} days.`;
  } else {
    const value = Math.min(b.discount_bps, 10000);
    if (value <= 0 || await bonusOn()) return; // no fixed cost, so the bonus wallet cannot pay for it
    label = `${value / 100}% off your next order`;
    const code = `REF${newCode(6)}`;
    await db.query(`INSERT INTO promo_codes (code, kind, value, max_uses, max_per_customer, expires_at, personal_user_id, source, product_ids, note)
        VALUES ($1,'percent',$2,1,1, now() + make_interval(days => $3), $4, 'referral', $5, $6)`, [code, value, b.valid_days, referrerId, null, `Referral bonus: ${label}`]);
    body = `${did} You won ${label}. Use code ${code} at checkout within ${b.valid_days} days.`;
  }
  await db.query('UPDATE referrals SET join_bonus_label = $2, join_bonus_at = now(), join_free_code_id = $3, bonus_wait_minor = NULL WHERE id = $1', [referralId, label, freeId]);
  await notify({ userId: referrerId, type: 'referral_bonus', title: 'You won a referral bonus 🎉', body }, db);
}

/** Numbers that belong to the referrer: their own phone and every number they have bought for. */
async function referrerNumbers(db: Queryable, referrerId: number): Promise<Set<string>> {
  const rows = await q(`SELECT phone AS p FROM users WHERE id = $1 UNION SELECT recipient_phone FROM orders WHERE user_id = $1 UNION SELECT contact_phone FROM orders WHERE user_id = $1 AND contact_phone IS NOT NULL`, [referrerId], db);
  return new Set(rows.map((r) => r.p).filter(Boolean));
}

async function referralOnDelivered(db: Queryable, order: any) {
  if (!order.user_id) return;
  const s = await rewardsSettings();
  if (!s.referral.enabled) return;
  const r = await one('SELECT * FROM referrals WHERE referred_user_id = $1 FOR UPDATE', [order.user_id], db);
  if (!r || r.status === 'blocked') return;
  if (r.status === 'joined') {
    // Anti-abuse: the first delivery must not go to one of the referrer's own numbers.
    const mine = await referrerNumbers(db, Number(r.referrer_user_id));
    if (mine.has(order.recipient_phone) || (order.contact_phone && mine.has(order.contact_phone))) {
      await db.query(`UPDATE referrals SET status = 'blocked', blocked_reason = $2 WHERE id = $1`, [r.id, `Delivery went to one of the referrer's own numbers (${order.reference})`]);
      return;
    }
    await db.query(`UPDATE referrals SET status = 'verified', verified_at = now() WHERE id = $1`, [r.id]);
  }
  // The prize for bringing a real buyer. If it could not be given (daily limit, bundle sold out), the friend's next delivered order tries again.
  const jb = s.referral.join_bonus;
  if (jb?.enabled && jb.when === 'first_order' && !r.join_bonus_label && !r.flagged && !(paymentsMode() === 'live' && order.is_test)
      && Number(order.total_minor) > 0 && Number(order.total_minor) >= (jb.min_order_minor ?? 0)) await joinBonus(db, Number(r.referrer_user_id), Number(r.id), Number(order.user_id), jb);
  const referrer = await one('SELECT id, reward_choice FROM users WHERE id = $1', [r.referrer_user_id], db);
  if (referrer?.reward_choice !== 'commission' || s.referral.commission_bps <= 0) return;
  if (paymentsMode() === 'live' && order.is_test) return;
  const first = await one<{ t: Date | null }>(`SELECT min(paid_at) AS t FROM orders WHERE user_id = $1 AND paid_at IS NOT NULL`, [order.user_id], db);
  if (!first?.t || new Date(order.paid_at).getTime() > new Date(first.t).getTime() + s.referral.commission_days * 86_400_000) return;
  const amount = bpsOf(Number(order.total_minor), s.referral.commission_bps);
  if (amount <= 0) return;
  // The commission row comes first (once per order), then the bonus wallet pays it. Without enough money it waits as held.
  if (await one('SELECT 1 FROM referral_commissions WHERE order_id = $1', [order.id], db)) return;
  const short = !r.flagged && await spendBonus(db, { amountMinor: amount, ref: `refc:${order.id}`, userId: Number(r.referrer_user_id), note: `Commission on ${order.reference}` }) === 'short';
  const status = r.flagged || short ? 'held' : 'paid';
  const c = await one(`INSERT INTO referral_commissions (referral_id, referrer_user_id, order_id, amount_minor, status, paid_at) VALUES ($1,$2,$3,$4,$5, CASE WHEN $5 = 'paid' THEN now() END)
      ON CONFLICT (order_id) DO NOTHING RETURNING id`, [r.id, r.referrer_user_id, order.id, amount, status], db);
  if (c && short) await db.query('UPDATE referral_commissions SET wait_funds = true WHERE id = $1', [c.id]);
  if (c && status === 'paid') await creditReward(db, Number(r.referrer_user_id), amount, `refc:${order.id}`, `Referral commission on ${order.reference}`);
}

async function referralOnRefund(db: Queryable, order: any) {
  const c = await one(`SELECT * FROM referral_commissions WHERE order_id = $1 FOR UPDATE`, [order.id], db);
  if (!c || c.status === 'reversed') return;
  await db.query(`UPDATE referral_commissions SET status = 'reversed', reversed_at = now() WHERE id = $1`, [c.id]);
  if (c.status === 'paid') { const back = await reverseReward(db, Number(c.referrer_user_id), Number(c.amount_minor), `refc-rev:${order.id}`, `Referral commission reversed: ${order.reference} was refunded`); await returnBonus(db, `refc:${order.id}`, `${order.reference} was refunded`, back); }
}

export async function referralSummary(userId: number) {
  const s = await rewardsSettings();
  const code = await ensureReferralCode(userId);
  const u = await one('SELECT reward_choice, free_store_used_at FROM users WHERE id = $1', [userId]);
  const counts = await one(`SELECT count(*)::int AS joined, count(*) FILTER (WHERE status = 'verified')::int AS verified FROM referrals WHERE referrer_user_id = $1`, [userId]);
  const money = await one(`SELECT COALESCE(sum(amount_minor) FILTER (WHERE status = 'paid'), 0)::bigint AS paid, COALESCE(sum(amount_minor) FILTER (WHERE status = 'held'), 0)::bigint AS held FROM referral_commissions WHERE referrer_user_id = $1`, [userId]);
  const won = await one<{ n: number }>('SELECT count(*)::int AS n FROM referrals WHERE referrer_user_id = $1 AND join_bonus_label IS NOT NULL', [userId]);
  const free = await q(`SELECT c.code, c.claimed_at, b.expires_at, b.data_mb, b.network_code, o.reference FROM referrals r JOIN free_codes c ON c.id = r.join_free_code_id JOIN free_batches b ON b.id = c.batch_id LEFT JOIN orders o ON o.id = c.claimed_order_id
      WHERE r.referrer_user_id = $1 ORDER BY (c.claimed_at IS NOT NULL), b.expires_at LIMIT 50`, [userId]);
  const pending = await one(`SELECT COALESCE(sum(o.total_minor), 0)::bigint AS t FROM orders o JOIN referrals r ON r.referred_user_id = o.user_id
      WHERE r.referrer_user_id = $1 AND r.status <> 'blocked' AND o.status IN ('paid','queued','processing','needs_review')`, [userId]);
  const store = await freeStoreProgress(userId);
  const list = await q(`SELECT r.status, r.created_at, r.verified_at, r.flagged, u.full_name,
      COALESCE((SELECT sum(amount_minor) FROM referral_commissions c WHERE c.referral_id = r.id AND c.status = 'paid'), 0)::bigint AS earned
    FROM referrals r JOIN users u ON u.id = r.referred_user_id WHERE r.referrer_user_id = $1 ORDER BY r.id DESC LIMIT 50`, [userId]);
  return {
    enabled: s.referral.enabled, code, choice: u.reward_choice as 'commission' | 'discount',
    freeData: free.map((f) => ({ code: f.code, gb: f.data_mb / 1024, network: f.network_code, expiresAt: f.expires_at, state: f.claimed_at ? 'used' : new Date(f.expires_at) <= new Date() ? 'expired' : 'ready', reference: f.reference ?? null })),
    joined: counts.joined, verified: counts.verified, earnedMinor: Number(money.paid), heldMinor: Number(money.held),
    pendingMinor: s.referral.commission_bps ? bpsOf(Number(pending.t), s.referral.commission_bps) : 0,
    joinBonus: s.referral.join_bonus?.enabled ? { kind: s.referral.join_bonus.kind, amountMinor: s.referral.join_bonus.amount_minor, discountPercent: s.referral.join_bonus.discount_bps / 100, network: s.referral.join_bonus.network, dataMb: s.referral.join_bonus.data_mb, when: s.referral.join_bonus.when ?? 'join', minOrderMinor: s.referral.join_bonus.min_order_minor ?? 0, won: won!.n, validDays: s.referral.join_bonus.valid_days } : null,
    rules: { commissionPercent: s.referral.commission_bps / 100, commissionDays: s.referral.commission_days, discountMinReferrals: s.referral.discount_min_referrals, discountPercent: s.referral.discount_bps / 100 },
    discountActive: u.reward_choice === 'discount' && counts.verified >= s.referral.discount_min_referrals,
    freeStore: store,
    referrals: list.map((x) => ({ name: maskName(x.full_name), status: x.flagged && x.status === 'verified' ? 'on_hold' : x.status, joinedAt: x.created_at, earnedMinor: Number(x.earned) })),
  };
}

export async function setRewardChoice(userId: number, choice: 'commission' | 'discount') {
  await q('UPDATE users SET reward_choice = $2, updated_at = now() WHERE id = $1', [userId, choice]);
}

/** "Cheaper prices": basis points off the user's own main-site purchases, or 0. */
export async function rewardDiscountBps(userId: number | null | undefined, db?: Queryable) {
  if (!userId) return 0;
  const s = await rewardsSettings();
  if (!s.referral.enabled || s.referral.discount_bps <= 0) return 0;
  const u = await one('SELECT reward_choice FROM users WHERE id = $1', [userId], db);
  if (u?.reward_choice !== 'discount') return 0;
  const n = await one<{ n: number }>(`SELECT count(*)::int AS n FROM referrals WHERE referrer_user_id = $1 AND status = 'verified'`, [userId], db);
  return n!.n >= s.referral.discount_min_referrals ? s.referral.discount_bps : 0;
}

/** Free store activation: referrals bought GHS T in total from at least P different people. */
export async function freeStoreProgress(userId: number, db?: Queryable) {
  const s = await rewardsSettings();
  const r = await one(`SELECT COALESCE(sum(o.total_minor), 0)::bigint AS total, count(DISTINCT o.user_id)::int AS buyers
      FROM orders o JOIN referrals r ON r.referred_user_id = o.user_id
      WHERE r.referrer_user_id = $1 AND r.status = 'verified' AND o.status = 'successful'`, [userId], db);
  const u = await one('SELECT free_store_used_at FROM users WHERE id = $1', [userId], db);
  const total = Number(r.total); const buyers = Number(r.buyers);
  const eligible = s.referral.enabled && total >= s.referral.free_store_total_minor && buyers >= s.referral.free_store_min_buyers;
  return { totalMinor: total, targetMinor: s.referral.free_store_total_minor, buyers, targetBuyers: s.referral.free_store_min_buyers, eligible, used: !!u?.free_store_used_at };
}

export async function adminFlagReferral(ctx: Ctx, id: number, flagged: boolean, note: string) {
  await tx(async (db) => {
    const r = await one('SELECT * FROM referrals WHERE id = $1 FOR UPDATE', [id], db);
    if (!r) throw notFound('Referral not found');
    await db.query('UPDATE referrals SET flagged = $2, flag_note = $3 WHERE id = $1', [id, flagged, note]);
    if (!flagged) {
      // Unflagged: pay the commissions that were waiting for review.
      const held = await q(`SELECT c.*, o.reference FROM referral_commissions c JOIN orders o ON o.id = c.order_id WHERE c.referral_id = $1 AND c.status = 'held' FOR UPDATE OF c`, [id], db);
      for (const c of held) {
        if (await spendBonus(db, { amountMinor: Number(c.amount_minor), ref: `refc:${c.order_id}`, userId: Number(c.referrer_user_id), note: `Commission on ${c.reference}` }) === 'short') { await db.query('UPDATE referral_commissions SET wait_funds = true WHERE id = $1', [c.id]); continue; }
        await db.query(`UPDATE referral_commissions SET status = 'paid', paid_at = now(), wait_funds = false WHERE id = $1`, [c.id]);
        await creditReward(db, Number(c.referrer_user_id), Number(c.amount_minor), `refc:${c.order_id}`, `Referral commission on ${c.reference} (after review)`);
      }
    }
    await audit(ctx, flagged ? 'referral.flag' : 'referral.unflag', 'referral', id, { flagged: r.flagged }, { flagged, note }, db);
  });
}

// ---------- Bonus wallet ----------
/** What one free bundle costs the owner: the supplier's price today, else his typed cost, else the selling price. */
export async function freeBundleCost(network: string, mb: number, p: any, db?: Queryable): Promise<number> {
  const s = await one<any>(`SELECT min(sp.price_minor)::bigint AS m FROM supplier_prices sp JOIN suppliers s ON s.id = sp.supplier_id AND s.is_enabled WHERE sp.network_code = $1 AND abs(sp.gb * 1024 - $2) < 1 AND sp.seen_at > now() - interval '3 days'`, [network, mb], db);
  return Number(s?.m ?? p?.cost_minor ?? Number(p?.price_minor ?? 0) + Number(p?.fee_minor ?? 0));
}
/** Gives the rewards that waited for money, oldest first, and stops at the first one the wallet cannot cover. */
export async function giveWaiting() {
  let given = 0;
  for (const c of await q<any>(`SELECT c.id FROM referral_commissions c JOIN referrals r ON r.id = c.referral_id WHERE c.status = 'held' AND c.wait_funds AND NOT r.flagged ORDER BY c.id`)) {
    const ok = await tx(async (db) => {
      const x = await one<any>(`SELECT c.*, o.reference FROM referral_commissions c JOIN orders o ON o.id = c.order_id WHERE c.id = $1 AND c.status = 'held' AND c.wait_funds FOR UPDATE OF c`, [c.id], db); if (!x) return true;
      if (await spendBonus(db, { amountMinor: Number(x.amount_minor), ref: `refc:${x.order_id}`, userId: Number(x.referrer_user_id), note: `Commission on ${x.reference}` }) === 'short') return false;
      await db.query(`UPDATE referral_commissions SET status = 'paid', paid_at = now(), wait_funds = false WHERE id = $1`, [x.id]);
      await creditReward(db, Number(x.referrer_user_id), Number(x.amount_minor), `refc:${x.order_id}`, `Referral commission on ${x.reference}`); given++; return true;
    });
    if (!ok) return given;
  }
  const jb = (await rewardsSettings()).referral.join_bonus;
  for (const w of await q<any>(`SELECT id FROM referrals WHERE bonus_wait_minor IS NOT NULL AND NOT flagged AND status <> 'blocked' ORDER BY id`)) {
    const ok = await tx(async (db) => {
      const r = await one<any>('SELECT * FROM referrals WHERE id = $1 AND bonus_wait_minor IS NOT NULL FOR UPDATE', [w.id], db); if (!r) return true;
      if (r.join_bonus_label) { await db.query('UPDATE referrals SET bonus_wait_minor = NULL WHERE id = $1', [r.id]); return true; }
      await joinBonus(db, Number(r.referrer_user_id), Number(r.id), Number(r.referred_user_id), jb);
      const a = await one<any>('SELECT join_bonus_label FROM referrals WHERE id = $1', [r.id], db); if (a.join_bonus_label) { given++; return true; }
      return false;
    });
    if (!ok) return given;
  }
  for (const w of await q<any>(`SELECT id FROM invite_rewards WHERE status = 'waiting' ORDER BY id`)) {
    const ok = await tx(async (db) => {
      const i = await one<any>(`SELECT i.*, t.user_id FROM invite_rewards i JOIN invite_tokens t ON t.id = i.token_id WHERE i.id = $1 AND i.status = 'waiting' FOR UPDATE OF i`, [w.id], db); if (!i) return true;
      if (await spendBonus(db, { amountMinor: Number(i.platform_covered_minor), ref: `refi:${i.order_id}`, userId: i.user_id ? Number(i.user_id) : null, note: 'Invite credit' }) === 'short') return false;
      await db.query(`UPDATE invite_rewards SET status = 'available' WHERE id = $1`, [i.id]); given++;
      if (i.user_id) await notify({ userId: Number(i.user_id), type: 'invite_reward', title: `You earned ${formatGhs(Number(i.amount_minor))} off`, body: 'Someone you invited bought their first bundle. Your discount is applied automatically at your next checkout.' }, db);
      return true;
    });
    if (!ok) return given;
  }
  return given;
}
/** A free bundle nobody claimed in time: its money goes back into the bonus wallet. */
export async function returnUnclaimed() {
  for (const r of await q<any>(`SELECT r.referred_user_id FROM referrals r JOIN free_codes c ON c.id = r.join_free_code_id AND c.claimed_at IS NULL JOIN free_batches b ON b.id = c.batch_id AND b.expires_at < now() - interval '1 day'
      WHERE EXISTS (SELECT 1 FROM bonus_ledger x WHERE x.ref = 'refjoin:' || r.referred_user_id AND x.type = 'reward') AND NOT EXISTS (SELECT 1 FROM bonus_ledger x WHERE x.ref = 'refjoin:' || r.referred_user_id || ':back') LIMIT 100`)) await tx((db) => returnBonus(db, `refjoin:${r.referred_user_id}`, 'The free bundle was not claimed in time'));
}

// ---------- Invite a friend ----------
export async function inviteTokenFor(phone: string, userId: number | null) {
  const found = await one('SELECT token FROM invite_tokens WHERE phone = $1', [phone]);
  if (found) return found.token as string;
  for (let i = 0; i < 6; i++) {
    try { return (await one('INSERT INTO invite_tokens (token, phone, user_id) VALUES ($1,$2,$3) ON CONFLICT (phone) DO UPDATE SET phone = EXCLUDED.phone RETURNING token', [newCode(8), phone, userId]))!.token as string; }
    catch (e) { if (!isUniqueViolation(e)) throw e; }
  }
  throw new HttpError(500, 'Could not create an invite link');
}

/** The phone numbers a buyer is known by on an order. */
export const orderPhones = (o: { recipient_phone: string; contact_phone?: string | null }) => [o.recipient_phone, o.contact_phone].filter(Boolean) as string[];

/** Invite credits waiting for any of these phone numbers (oldest first). */
export async function availableInviteCredits(phones: string[], db?: Queryable) {
  if (!phones.length) return [];
  return q(`SELECT * FROM invite_rewards WHERE sharer_phone = ANY($1) AND status = 'available' ORDER BY id`, [phones], db);
}

/**
 * When an order bought through someone's invite link is delivered and the buyer has never bought on this platform
 * before, the sharer earns a credit off their next order. On an agent store the agent's profit on that sale pays for it
 * (never below zero); the platform covers the rest. Must run before store profit is credited.
 */
async function inviteOnDelivered(db: Queryable, order: any) {
  if (!order.invite_token_id) return;
  const s = await rewardsSettings();
  if (!s.invite.enabled) return;
  const token = await one('SELECT * FROM invite_tokens WHERE id = $1', [order.invite_token_id], db);
  const phones = orderPhones(order);
  if (!token || phones.includes(token.phone)) return;
  const seen = await one(`SELECT 1 FROM orders WHERE id <> $1 AND status IN ${PAID} AND (recipient_phone = ANY($2) OR contact_phone = ANY($2)) LIMIT 1`, [order.id, phones], db);
  if (seen) return; // not a first-time buyer
  // On a store, the store owner pays from their profit on this sale (and only if they left invites on). On the main site the platform pays.
  let amount = s.invite.amount_minor;
  let agentShare = 0;
  if (order.via_store && order.agent_id) {
    const ag = await one('SELECT invite_enabled FROM agents WHERE id = $1', [order.agent_id], db);
    if (ag && ag.invite_enabled === false) return;
    agentShare = Math.min(amount, Math.max(0, Number(order.agent_profit_minor)));
    if (agentShare <= 0) return;
    amount = agentShare;
  }
  const ins = await one(`INSERT INTO invite_rewards (token_id, sharer_phone, new_buyer_phone, order_id, amount_minor, agent_id, agent_covered_minor, platform_covered_minor)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING id`,
    [token.id, token.phone, order.recipient_phone, order.id, amount, order.via_store ? order.agent_id : null, agentShare, amount - agentShare], db);
  if (!ins) return;
  const wait = amount > agentShare && await spendBonus(db, { amountMinor: amount - agentShare, ref: `refi:${order.id}`, userId: token.user_id ? Number(token.user_id) : null, note: `Invite credit from ${order.reference}` }) === 'short';
  if (wait) await db.query(`UPDATE invite_rewards SET status = 'waiting' WHERE id = $1`, [ins.id]);
  if (agentShare > 0) {
    await db.query('UPDATE orders SET agent_profit_minor = agent_profit_minor - $2 WHERE id = $1', [order.id, agentShare]);
    order.agent_profit_minor = Number(order.agent_profit_minor) - agentShare;
  }
  if (token.user_id && !wait) await notify({ userId: Number(token.user_id), type: 'invite_reward', title: `You earned ${formatGhs(amount)} off`, body: 'Someone you invited just bought their first bundle. Your discount is applied automatically at your next checkout.' }, db);
}

async function inviteOnRefund(db: Queryable, order: any) {
  const v = await db.query(`UPDATE invite_rewards SET status = 'void' WHERE order_id = $1 AND status IN ('available','waiting')`, [order.id]);
  if (v.rowCount) await returnBonus(db, `refi:${order.id}`, `${order.reference} was refunded`);
  await releaseInviteCredit(db, order.id);
}

/** An unpaid order that expired gives its reserved invite credit back. */
export async function releaseInviteCredit(db: Queryable, orderId: number) {
  await returnBonus(db, `refd:${orderId}`, 'The order with the discount did not go through');
  await db.query(`UPDATE invite_rewards SET status = 'available', used_order_id = NULL WHERE used_order_id = $1 AND status = 'reserved'`, [orderId]);
  await db.query(`UPDATE phone_credits SET status = CASE WHEN expires_at > now() THEN 'available' ELSE 'expired' END, used_order_id = NULL WHERE used_order_id = $1 AND status = 'reserved'`, [orderId]);
}

// ---------- Platform promo codes ----------
export interface PromoContext { userId: number | null; email: string | null; productId: number; network: string; totalMinor: number; phones?: string[] }

async function deliveredCount(c: PromoContext, db?: Queryable) {
  const r = await one<{ n: number }>(`SELECT count(*)::int AS n FROM orders WHERE status = 'successful' AND (($1::bigint IS NOT NULL AND user_id = $1) OR ($1::bigint IS NULL AND lower(contact_email) = lower($2)))`, [c.userId, c.email ?? ''], db);
  return r!.n;
}

/** Validates a platform promo code for one purchase and returns the discount. Locks the code when db is a transaction. */
export async function platformPromo(code: string, c: PromoContext, db?: Queryable, lock = false) {
  const bad = (m: string, codeName = 'promo_invalid') => new HttpError(400, m, codeName, { promo_code: m });
  const p = await one(`SELECT * FROM promo_codes WHERE code = $1 ${lock ? 'FOR UPDATE' : ''}`, [code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '')], db);
  if (!p || !p.active) return null;
  if (p.campaign) throw bad('Claim this code first in "Claim a code" with your phone number. The reward then comes off automatically.', 'promo_claim_first');
  if (p.expires_at && new Date(p.expires_at).getTime() < Date.now()) throw bad('This promo code has expired');
  if (p.personal_user_id && Number(p.personal_user_id) !== c.userId) throw bad('This promo code belongs to another account. Log in to use your own codes.');
  if (p.personal_phone && !(c.phones || []).includes(p.personal_phone)) throw bad('This code belongs to another phone number. Use it with the number that won it.');
  if (c.totalMinor < Number(p.min_order_minor)) throw bad(`This code needs an order of at least ${formatGhs(Number(p.min_order_minor))}`);
  if (p.networks?.length && !p.networks.includes(c.network)) throw bad('This code does not work for this network');
  if (p.product_ids?.length && !p.product_ids.map(Number).includes(c.productId)) throw bad('This code does not work for this bundle');
  if (p.min_delivered_orders > 0) {
    const n = await deliveredCount(c, db);
    if (n < p.min_delivered_orders) throw bad(`This code is for customers with ${p.min_delivered_orders} delivered orders. You have ${n}.`);
  }
  if (p.max_uses !== null) {
    const used = await one<{ n: number }>(`SELECT count(*)::int AS n FROM orders WHERE platform_promo_id = $1 AND status NOT IN ('expired','payment_failed')`, [p.id], db);
    if (used!.n >= p.max_uses) throw bad('This promo code has been used up');
  }
  if (p.max_per_customer !== null) {
    const mine = await one<{ n: number }>(`SELECT count(*)::int AS n FROM orders WHERE platform_promo_id = $1 AND status NOT IN ('expired','payment_failed')
        AND (($2::bigint IS NOT NULL AND user_id = $2) OR ($2::bigint IS NULL AND lower(contact_email) = lower($3)))`, [p.id, c.userId, c.email ?? ''], db);
    if (mine!.n >= p.max_per_customer) throw bad('You have already used this promo code');
  }
  const raw = p.kind === 'percent' ? bpsOf(c.totalMinor, Number(p.value)) : Number(p.value);
  const discount = Math.min(raw, c.totalMinor - 1); // an order always costs at least 1 pesewa
  if (discount <= 0) throw bad('This promo code cannot be used on this order');
  return { promo: p, discountMinor: discount };
}

export async function adminCreatePromo(ctx: Ctx, b: { code: string; kind: 'percent' | 'fixed'; value: number; min_order_minor: number; max_uses: number | null; max_per_customer: number | null; expires_at: string | null; networks: string[] | null; product_ids: number[] | null; min_delivered_orders: number; note: string | null;
  campaign?: boolean; reward_kind?: 'amount' | 'percent' | 'bundle' | null; audience?: 'all' | 'customers' | 'agents'; min_delivered_agent?: number; max_claims?: number | null; reward_days?: number }) {
  try {
    const row = await one(`INSERT INTO promo_codes (code, kind, value, min_order_minor, max_uses, max_per_customer, expires_at, networks, product_ids, min_delivered_orders, note, created_by,
          campaign, reward_kind, audience, min_delivered_agent, max_claims, reward_days)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING *`,
      [b.code, b.kind, b.value, b.min_order_minor, b.max_uses, b.max_per_customer, b.expires_at, b.networks?.length ? b.networks : null, b.product_ids?.length ? b.product_ids : null, b.min_delivered_orders, b.note, ctx.user!.id,
        !!b.campaign, b.campaign ? b.reward_kind ?? (b.kind === 'percent' ? 'percent' : 'amount') : null, b.audience ?? 'all', b.min_delivered_agent ?? 0, b.max_claims ?? null, b.reward_days ?? 30]);
    await audit(ctx, 'promo.create', 'promo_code', row.id, null, b);
    return row;
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, 'A promo code with that name already exists', 'code_taken', { code: 'Already exists' });
    throw e;
  }
}

// ---------- Claim a free promo ----------
export async function claimStatus(userId: number) {
  const s = (await rewardsSettings()).claim;
  const done = (await one<{ n: number }>(`SELECT count(*)::int AS n FROM orders WHERE user_id = $1 AND status = 'successful'`, [userId]))!.n;
  const claimed = await one(`SELECT code, kind, value, expires_at, (SELECT count(*)::int FROM orders o WHERE o.platform_promo_id = p.id AND o.status NOT IN ('expired','payment_failed')) AS used FROM promo_codes p WHERE personal_user_id = $1 AND source = 'claim'`, [userId]);
  return {
    enabled: s.enabled, required: s.min_delivered_orders, done: Math.min(done, s.min_delivered_orders), unlocked: done >= s.min_delivered_orders,
    reward: { kind: s.kind, value: s.kind === 'percent' ? s.value / 100 : s.value / 100 },
    claimed: claimed ? { code: claimed.code, expiresAt: claimed.expires_at, used: claimed.used > 0 } : null,
  };
}

export async function claimPromo(userId: number) {
  const s = (await rewardsSettings()).claim;
  if (!s.enabled) throw conflict('Free promos are switched off right now');
  const st = await claimStatus(userId);
  if (st.claimed) return st;
  if (!st.unlocked) throw conflict(`Complete ${s.min_delivered_orders} delivered orders to unlock your free promo`);
  for (let i = 0; i < 6; i++) {
    try {
      await q(`INSERT INTO promo_codes (code, kind, value, max_uses, max_per_customer, expires_at, personal_user_id, source, note)
          VALUES ($1,$2,$3,1,1, now() + make_interval(days => $4), $5, 'claim', 'Free promo claimed from the dashboard')`, [`FREE${newCode(6)}`, s.kind, s.value, s.valid_days, userId]);
      break;
    } catch (e) {
      if (isUniqueViolation(e, 'promo_codes_one_claim')) break;
      if (!isUniqueViolation(e)) throw e;
    }
  }
  return claimStatus(userId);
}

export async function myPromoCodes(userId: number) {
  return q(`SELECT p.code, p.kind, p.value, p.expires_at, p.source, p.min_order_minor, p.networks,
      (SELECT count(*)::int FROM orders o WHERE o.platform_promo_id = p.id AND o.status NOT IN ('expired','payment_failed')) AS used, p.max_uses
    FROM promo_codes p WHERE p.personal_user_id = $1 AND p.active ORDER BY p.id DESC LIMIT 20`, [userId]);
}

// ---------- Spin & win ----------
export type Prize = { id: string; label: string; kind: 'wallet' | 'percent_off' | 'free_bundle' | 'none'; value: number; weight: number; network?: string; data_mb?: number };

/** Spins this user can take right now. per_order: one per delivered order of at least the minimum in the last 14 days. */
export async function spinStatus(userId: number, db?: Queryable) {
  const s = (await rewardsSettings()).spin;
  const usedToday = (await one<{ n: number }>(`SELECT count(*)::int AS n FROM spins WHERE user_id = $1 AND day = (now() AT TIME ZONE 'Africa/Accra')::date`, [userId], db))!.n;
  let earned = 0; const nextOrderId: number | null = null; let progress: { every: number; have: number; need: number; role: string } | null = null;
  if (s.mode === 'per_order') {
    // One spin for every N delivered qualifying orders (N set by the admin for customers and for agents).
    const al = await spinAllowance({ userId }, db);
    earned = al.available; progress = { every: al.every, have: al.progress, need: al.need, role: al.role };
  } else {
    earned = (await one<{ n: number }>(`SELECT count(*)::int AS n FROM spins WHERE user_id = $1 AND source = 'daily' AND day = (now() AT TIME ZONE 'Africa/Accra')::date`, [userId], db))!.n ? 0 : 1;
  }
  const available = s.enabled ? Math.max(0, Math.min(earned, s.max_per_day - usedToday)) : 0;
  return { enabled: s.enabled, mode: s.mode, minOrderMinor: s.min_order_minor, maxPerDay: s.max_per_day, usedToday, available, nextOrderId, progress, winPercent: winPercent(s.prizes),
    prizes: s.prizes.map((p: Prize) => ({ id: p.id, label: p.label, kind: p.kind })) };
}

/** The real chance to win anything, in percent, so the wheel never looks better than it is. */
export function winPercent(prizes: { kind: string; weight: number }[]): number { const all = prizes.reduce((a, p) => a + p.weight, 0); const win = prizes.filter((p) => p.kind !== 'none').reduce((a, p) => a + p.weight, 0); return all ? Math.round((win / all) * 1000) / 10 : 0; }

export function pickPrize(prizes: Prize[]): Prize {
  const total = prizes.reduce((a, p) => a + p.weight, 0);
  let r = randomInt(total);
  for (const p of prizes) { if (r < p.weight) return p; r -= p.weight; }
  return prizes[prizes.length - 1];
}

/** Spins the wheel on the server. The result, the budget check and the credit happen in one transaction. */
export async function spin(userId: number) {
  const s = (await rewardsSettings()).spin;
  if (!s.enabled) throw conflict('Spin & win is switched off right now');
  return tx(async (db) => {
    await lockWallet(db, userId); // one spin at a time per customer
    if ((await customersOnly()) && await isAgentUser(userId, db)) throw new HttpError(409, 'Spin & win is for customers. Your own customers win when they buy from your store.', 'no_spins');
    const st = await spinStatus(userId, db);
    if (st.available <= 0) throw new HttpError(409, st.usedToday >= s.max_per_day ? 'You have used all your spins for today. Come back tomorrow.' : s.mode === 'per_order' ? 'Buy a bundle to earn your next spin.' : 'You have had your spin for today.', 'no_spins');
    // Daily budget: once today's paid-out value reaches the cap, only prizes that cost nothing can be won.
    const spent = Number((await one(`SELECT COALESCE(sum(cost_minor), 0)::bigint AS c FROM spins WHERE day = (now() AT TIME ZONE 'Africa/Accra')::date`, [], db))!.c);
    let prize = pickPrize(s.prizes);
    let product: any = null;
    let cost = prize.kind === 'wallet' ? prize.value : 0;
    if (prize.kind === 'free_bundle') {
      product = await one(`SELECT id, price_minor, fee_minor, name FROM products WHERE status = 'live' AND NOT sold_out AND kind = 'data' AND network_code = $1 AND data_mb = $2 ORDER BY price_minor LIMIT 1`, [prize.network ?? 'MTN', prize.data_mb ?? 1024], db);
      cost = product ? Number(product.price_minor) + Number(product.fee_minor) : Infinity;
    }
    let capped = false;
    if (spent + cost > s.daily_budget_minor) {
      capped = true;
      const free = s.prizes.filter((p: Prize) => (p.kind === 'none' || p.kind === 'percent_off') && p.weight > 0);
      prize = free.length ? pickPrize(free) : s.prizes.find((p: Prize) => p.kind === 'none')!;
      cost = 0; product = null;
    }
    let promoId: number | null = null; let code: string | null = null;
    if (prize.kind === 'percent_off' || (prize.kind === 'free_bundle' && product)) {
      code = `SPIN${newCode(6)}`;
      const p = await one(`INSERT INTO promo_codes (code, kind, value, max_uses, max_per_customer, expires_at, personal_user_id, source, product_ids, note)
          VALUES ($1,'percent',$2,1,1, now() + interval '30 days', $3, 'spin', $4, $5) RETURNING id`,
        [code, prize.kind === 'percent_off' ? Math.min(prize.value, 10000) : 10000, userId, prize.kind === 'free_bundle' ? [product.id] : null, `Spin & win: ${prize.label}`], db);
      promoId = Number(p.id);
    }
    const row = await one(`INSERT INTO spins (user_id, source, order_id, prize_id, prize_label, prize_kind, cost_minor, promo_code_id, capped) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [userId, s.mode === 'per_order' ? 'order' : 'daily', s.mode === 'per_order' ? st.nextOrderId : null, prize.id, prize.label, prize.kind, cost, promoId, capped], db);
    if (prize.kind === 'wallet') await creditReward(db, userId, prize.value, `spin:${row.id}`, `Spin & win: ${prize.label}`);
    return { spin: { id: Number(row.id), prizeId: prize.id, label: prize.label, kind: prize.kind, code, walletMinor: prize.kind === 'wallet' ? prize.value : 0 }, status: await spinStatus(userId, db), balanceMinor: await walletBalance(userId, db) };
  });
}

// ---------- Customer leaderboard (Sunday to Saturday) ----------
export function maskName(name: string | null) {
  const parts = String(name || 'Customer').trim().split(/\s+/);
  return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1].charAt(0).toUpperCase()}.` : parts[0];
}
export const maskPhone = (p: string | null) => (p && p.length >= 10 ? `${p.slice(0, 3)}•••${p.slice(-3)}` : '');

export type LeaderboardMode = 'top' | 'improved' | 'both';
const lbCache = new Map<string, { at: number; rows: any[]; ws: Date }>();
export const clearLeaderboardCache = () => lbCache.clear();

/**
 * Weekly customer leaderboard (Sunday to Saturday).
 * top: this week's delivered spend (or GB). improved: biggest increase on last week. both: this week plus the increase.
 * Only buyers who spent at least the admin's minimum this week qualify.
 */
export async function customerLeaderboard(viewerUserId: number | null, mode: LeaderboardMode = 'top') {
  const s = (await rewardsSettings()).leaderboard as any;
  if (!s.enabled) return { enabled: false, top: [], you: null, metric: s.metric, mode, rewardNote: null, weekStart: null };
  const includeTest = paymentsMode() !== 'live';
  const min = Number(s.min_qualify_minor || 0);
  const key = `${includeTest}`;
  let hit = lbCache.get(key);
  if (!hit || Date.now() - hit.at > 60_000) {
    const rows = await q(`WITH w AS (SELECT ${weekStart} AS ws),
      b AS (
        SELECT COALESCE('u' || o.user_id, 'p' || o.recipient_phone) AS k, max(o.user_id) AS user_id, max(u.full_name) AS name, max(COALESCE(u.phone, o.recipient_phone)) AS phone,
          COALESCE(sum((o.product_snapshot->>'data_mb')::bigint) FILTER (WHERE o.kind = 'data' AND o.delivered_at >= w.ws), 0)::bigint AS mb,
          COALESCE(sum(o.total_minor) FILTER (WHERE o.delivered_at >= w.ws), 0)::bigint AS amount,
          count(*) FILTER (WHERE o.delivered_at >= w.ws)::int AS orders,
          COALESCE(sum((o.product_snapshot->>'data_mb')::bigint) FILTER (WHERE o.kind = 'data' AND o.delivered_at < w.ws), 0)::bigint AS prev_mb,
          COALESCE(sum(o.total_minor) FILTER (WHERE o.delivered_at < w.ws), 0)::bigint AS prev_amount
        FROM orders o CROSS JOIN w LEFT JOIN users u ON u.id = o.user_id
        WHERE o.status = 'successful' AND o.delivered_at >= w.ws - interval '7 days' AND ($1 OR NOT o.is_test) AND (u.id IS NULL OR u.role = 'customer')
        GROUP BY 1)
      SELECT * FROM b`, [includeTest]);
    const ws = (await one<{ d: Date }>(`SELECT ${weekStart} AS d`))!.d;
    hit = { at: Date.now(), rows, ws };
    lbCache.set(key, hit);
  }
  const gb = s.metric === 'gb';
  const val = (r: any) => Number(gb ? r.mb : r.amount);
  const prev = (r: any) => Number(gb ? r.prev_mb : r.prev_amount);
  const score = (r: any) => (mode === 'top' ? val(r) : mode === 'improved' ? val(r) - prev(r) : val(r) + Math.max(0, val(r) - prev(r)));
  const eligible = (r: any) => Number(r.amount) > 0 && Number(r.amount) >= min && (mode === 'top' || val(r) - prev(r) > 0);
  const ranked = hit.rows.filter(eligible).sort((a, b) => score(b) - score(a) || b.orders - a.orders || String(a.k).localeCompare(String(b.k)));
  let lastScore: number | null = null; let lastRank = 0;
  const withRank = ranked.map((r, i) => { const sc = score(r); if (sc !== lastScore) { lastRank = i + 1; lastScore = sc; } return { r, rank: lastRank }; });
  const view = ({ r, rank }: { r: any; rank: number }) => ({
    rank, name: maskName(r.name), phone: maskPhone(r.phone), dataMb: Number(r.mb), amountMinor: Number(r.amount), orders: r.orders,
    gainMinor: Number(r.amount) - Number(r.prev_amount), gainMb: Number(r.mb) - Number(r.prev_mb),
    isYou: viewerUserId !== null && Number(r.user_id) === viewerUserId,
  });
  const meRow = viewerUserId ? hit.rows.find((r) => Number(r.user_id) === viewerUserId) : null;
  const meRanked = viewerUserId ? withRank.find((x) => Number(x.r.user_id) === viewerUserId) : null;
  const you = !viewerUserId ? null : meRanked ? { ...view(meRanked), qualifies: true }
    : { rank: null, qualifies: false, amountMinor: Number(meRow?.amount ?? 0), dataMb: Number(meRow?.mb ?? 0), needMinor: Math.max(0, min - Number(meRow?.amount ?? 0)), gainMinor: meRow ? Number(meRow.amount) - Number(meRow.prev_amount) : 0 };
  const weekEnd = new Date(new Date(hit.ws).getTime() + 6 * 86_400_000);
  return { enabled: true, metric: s.metric, mode, rewardNote: s.reward_note, minQualifyMinor: min, weekStart: hit.ws, weekEnd, generatedAt: new Date(hit.at), top: withRank.slice(0, 20).map(view), you };
}

// ---------- Hooks called by the order lifecycle ----------
/** Runs when an order is delivered, before agent profit is credited. */
export async function rewardsOnDelivered(db: Queryable, order: any) {
  await inviteOnDelivered(db, order);
  // Paid late, after its discount went back into the bonus wallet: take it again when there is money.
  if (Number(order.reward_discount_minor) > 0 && await one('SELECT 1 FROM bonus_ledger WHERE ref = $1', [`refd:${order.id}:back`], db)) await spendBonus(db, { amountMinor: Number(order.reward_discount_minor), ref: `refdl:${order.id}`, userId: order.user_id ? Number(order.user_id) : null, note: `Referral discount on ${order.reference}` });
  await referralOnDelivered(db, order);
  if (Number(order.invite_credit_minor) > 0) {
    await db.query(`UPDATE invite_rewards SET status = 'used', used_at = COALESCE(used_at, now()) WHERE used_order_id = $1`, [order.id]);
  }
  await phoneCreditDelivered(db, order.id);
}
/** Runs when a paid order is refunded. */
export async function rewardsOnRefund(db: Queryable, order: any) {
  await referralOnRefund(db, order);
  await inviteOnRefund(db, order);
  // A refunded order gives back the spin credit it used, and loses any unused prize it won.
  await releasePhoneCredit(db, order.id);
  await voidSpinFromOrder(db, order);
}

export { today };
