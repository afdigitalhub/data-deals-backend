// Refer friends, get free data: 5 new friends buy, the person who invited them wins 4GB (both numbers are the admin's).
// For customers only. A friend counts once, after a delivered order on the main site, and only if they are really new.
import { paymentsMode } from '../config.js';
import { one, q, tx, type Queryable } from '../db/pool.js';
import { humanCode } from '../lib/crypto.js';
import { formatGhs } from '../lib/util.js';
import { HttpError, conflict, notFound, type Ctx } from '../http/core.js';
import { audit } from './audit.js';
import { claimFree } from './freecodes.js';
import { alertAdmins, notify } from './notify.js';
import { prizeClaim } from './orderspin.js';
import { getSetting } from './settings.js';

export interface GiftRule { enabled: boolean; friends: number; data_mb: number; network: string; min_order_minor: number; valid_days: number }
const NET: Record<string, string> = { MTN: 'MTN', AT: 'AirtelTigo', TELECEL: 'Telecel' };
export const gb = (mb: number) => (mb >= 1024 ? `${mb / 1024}GB` : `${mb}MB`);

/** The rule in force, or null when it is off. */
export async function giftRule(): Promise<GiftRule | null> {
  const r = (await getSetting('rewards'))?.referral as any;
  return r?.enabled && r.gift?.enabled ? r.gift : null;
}
/** The rule for this person. Agents and sub agents keep their own programme, so it is null for them. The owner and the team can always see and test it. */
export async function giftRuleFor(userId: number, db?: Queryable): Promise<GiftRule | null> {
  const g = await giftRule(); if (!g) return null;
  return (await one(`SELECT 1 AS x FROM agents a JOIN users u ON u.id = a.user_id WHERE a.user_id = $1 AND u.role = 'customer'`, [userId], db)) ? null : g;
}
/** What everybody may see: the offer itself. */
export async function publicGift() { const g = await giftRule(); return g ? { friends: g.friends, dataMb: g.data_mb, network: g.network, minOrderMinor: g.min_order_minor } : null; }

/** A friend's order arrived. `r` is the referral row, already locked. */
export async function giftOnDelivered(db: Queryable, order: any, r: any, g: GiftRule) {
  if (r.status !== 'joined' || order.via_store || order.free_code_id || Number(order.total_minor) < g.min_order_minor) return;
  if (paymentsMode() === 'live' && order.is_test) return;
  const referrer = Number(r.referrer_user_id);
  const block = (why: string) => db.query(`UPDATE referrals SET status = 'blocked', blocked_reason = $2 WHERE id = $1`, [r.id, `${why} (${order.reference})`]);
  const friend = await one<{ phone: string | null }>('SELECT phone FROM users WHERE id = $1', [order.user_id], db);
  const boughtBefore = async (phones: (string | null | undefined)[]) => !!(await one(`SELECT 1 AS x FROM orders WHERE paid_at IS NOT NULL AND paid_at < $2 AND (recipient_phone = ANY($1::text[]) OR contact_phone = ANY($1::text[])) LIMIT 1`, [phones.filter(Boolean), r.created_at], db));
  if (friend?.phone && await boughtBefore([friend.phone])) return void await block('Not a new customer: this number had bought here before');
  const mine = new Set((await q(`SELECT phone AS p FROM users WHERE id = $1 UNION SELECT recipient_phone FROM orders WHERE user_id = $1 UNION SELECT contact_phone FROM orders WHERE user_id = $1`, [referrer], db)).map((x) => x.p).filter(Boolean));
  if (mine.has(order.recipient_phone) || (order.contact_phone && mine.has(order.contact_phone))) return void await block("Delivery went to one of the referrer's own numbers");
  // A bundle sent to a number that already buys here, or that already counted for another friend, does not count. The friend can still count with their next order.
  if (await boughtBefore([order.recipient_phone])) return;
  const others = `FROM referrals x JOIN orders o ON o.user_id = x.referred_user_id AND o.status = 'successful' WHERE x.referrer_user_id = $1 AND x.id <> $2 AND x.status = 'verified'`;
  if (await one(`SELECT 1 AS x ${others} AND o.recipient_phone = $3 LIMIT 1`, [referrer, r.id, order.recipient_phone], db)) return;
  // Paid from the same MoMo as the referrer or another friend: it may be honest, so it waits for the admin instead of being refused.
  const samePayer = await one(`SELECT 1 AS x FROM payments p WHERE p.order_id = $3 AND p.status = 'success' AND COALESCE(p.payer, '') ~ '[0-9]{9}' AND EXISTS (
      SELECT 1 FROM payments p2 JOIN orders o ON o.id = p2.order_id WHERE p2.payer = p.payer AND p2.status = 'success' AND o.id <> $3
        AND (o.user_id = $1 OR o.user_id IN (SELECT referred_user_id FROM referrals WHERE referrer_user_id = $1 AND id <> $2)))`, [referrer, r.id, order.id], db);
  await db.query(`UPDATE referrals SET status = 'verified', verified_at = now(), first_purchase_at = COALESCE(first_purchase_at, $2), flagged = flagged OR $3, flag_note = CASE WHEN $3 THEN 'Paid from a MoMo that also paid for another account of this group. Check it.' ELSE flag_note END WHERE id = $1`, [r.id, order.paid_at, !!samePayer]);
  if (samePayer) { alertAdmins('Check a referral', 'A friend paid from the same MoMo as the person who invited them, or as another friend. It does not count until you allow it. Open Rewards, then Referrals.'); return; }
  if (!(await awardGifts(db, referrer, g))) {
    const have = await waiting(referrer, db);
    await notify({ userId: referrer, type: 'referral_bonus', title: 'A friend bought with your link', body: `${have} of ${g.friends} friends. ${g.friends - have} more to win ${gb(g.data_mb)} free.` }, db);
  }
}
/** Friends who count and were not used for a gift yet. */
const waiting = async (userId: number, db?: Queryable) => (await one<{ n: number }>(`SELECT count(*)::int AS n FROM referrals WHERE referrer_user_id = $1 AND status = 'verified' AND NOT flagged AND gift_id IS NULL`, [userId], db))!.n;

/** Turns every full group of friends into one gift. The person's row is locked, so two friends at the same moment can never win twice. */
export async function awardGifts(db: Queryable, userId: number, g: GiftRule): Promise<number> {
  await db.query('SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE', [userId]);
  let won = 0;
  for (;;) {
    const ids = (await q(`SELECT id FROM referrals WHERE referrer_user_id = $1 AND status = 'verified' AND NOT flagged AND gift_id IS NULL ORDER BY verified_at, id LIMIT $2`, [userId, g.friends], db)).map((x) => x.id);
    if (ids.length < g.friends) return won;
    const gift = (await one(`INSERT INTO referral_gifts (user_id, network_code, data_mb, friends, expires_at) VALUES ($1,$2,$3,$4, now() + make_interval(days => $5)) RETURNING id`, [userId, g.network, g.data_mb, g.friends, g.valid_days], db))!;
    await db.query('UPDATE referrals SET gift_id = $2 WHERE id = ANY($1::bigint[])', [ids, gift.id]);
    const u = await one<{ full_name: string }>('SELECT full_name FROM users WHERE id = $1', [userId], db);
    await notify({ userId, type: 'referral_bonus', title: `You won ${gb(g.data_mb)} free`, body: `${g.friends} friends bought with your link. Open Refer & earn to claim your free ${NET[g.network] ?? g.network} data.` }, db);
    alertAdmins(`${gb(g.data_mb)} won by referring friends`, `${u?.full_name} brought ${g.friends} new buyers and won ${gb(g.data_mb)} ${NET[g.network] ?? g.network}. See them in Rewards, Referrals.`);
    won++;
  }
}

/** The friend's order was refunded before it was used for a gift: they count again only after another delivered order. */
export async function giftOnRefund(db: Queryable, order: any) {
  if (!order.user_id) return;
  const r = await one('SELECT * FROM referrals WHERE referred_user_id = $1 FOR UPDATE', [order.user_id], db);
  if (!r || r.status !== 'verified' || r.gift_id) return;
  const g = await giftRuleFor(Number(r.referrer_user_id), db); if (!g) return;
  if (await one(`SELECT 1 AS x FROM orders WHERE user_id = $1 AND id <> $2 AND status = 'successful' AND NOT via_store AND total_minor >= $3 LIMIT 1`, [order.user_id, order.id, g.min_order_minor], db)) return;
  await db.query(`UPDATE referrals SET status = 'joined', verified_at = NULL WHERE id = $1`, [r.id]);
}

const usable = (network: string, mb: number, db?: Queryable) => one<any>(`SELECT id, price_minor, fee_minor FROM products WHERE status = 'live' AND NOT sold_out AND kind = 'data' AND COALESCE(category, '') <> 'express' AND network_code = $1 AND data_mb = $2 ORDER BY price_minor LIMIT 1`, [network, mb], db);

/** The person's own page: friends so far, and every gift won. */
export async function giftSummary(userId: number) {
  const g = await giftRuleFor(userId); if (!g) return null;
  const u = await one<{ phone: string | null }>('SELECT phone FROM users WHERE id = $1', [userId]);
  const rows = await q('SELECT * FROM referral_gifts WHERE user_id = $1 ORDER BY id DESC LIMIT 20', [userId]);
  const gifts = await Promise.all(rows.map(async (x: any) => ({
    id: Number(x.id), label: `${gb(x.data_mb)} ${NET[x.network_code] ?? x.network_code}`, wonAt: x.created_at, resting: !(await usable(x.network_code, x.data_mb)),
    claim: (x.free_code_id ? await prizeClaim({ free_code_id: x.free_code_id, phone: u?.phone ?? null }) : null)
      ?? { state: new Date(x.expires_at) <= new Date() ? 'expired' : 'ready', network: x.network_code, expiresAt: x.expires_at, phone: u?.phone ? `${u.phone.slice(0, 3)}••••${u.phone.slice(-3)}` : null, order: null },
  })));
  return { friends: g.friends, dataMb: g.data_mb, network: g.network, minOrderMinor: g.min_order_minor, have: Math.min(g.friends, await waiting(userId)), gifts };
}

/** The winner taps Claim. Once only, and never while the network is out of stock: the gift waits. */
export async function claimGift(ctx: Ctx, giftId: number, phone: string | null) {
  const uid = Number(ctx.user!.id);
  const { code, to } = await tx(async (db) => {
    const x = await one<any>('SELECT * FROM referral_gifts WHERE id = $1 AND user_id = $2 FOR UPDATE', [giftId, uid], db);
    if (!x) throw notFound('There is no gift to claim here');
    const u = await one<{ phone: string | null }>('SELECT phone FROM users WHERE id = $1', [uid], db);
    const to = phone || u?.phone; if (!to) throw new HttpError(400, 'Type the number to receive the data', 'need_phone');
    if (new Date(x.expires_at) <= new Date()) throw new HttpError(410, 'This gift was not claimed in time, so it has expired.', 'expired');
    const p = await usable(x.network_code, x.data_mb, db);
    if (!p) throw conflict(`${NET[x.network_code] ?? x.network_code} data is taking a short break. Your gift is safe. Claim it when it is back.`, 'network_break');
    if (x.free_code_id) return { code: (await one<{ code: string }>('SELECT code FROM free_codes WHERE id = $1', [x.free_code_id], db))!.code, to };
    const b = await one<any>(`INSERT INTO free_batches (owner_agent_id, created_by, product_id, network_code, data_mb, qty, cost_each_minor, pay_from, expires_at) VALUES (NULL,$1,$2,$3,$4,1,$5,'platform',$6) RETURNING id`,
      [uid, p.id, x.network_code, x.data_mb, Number(p.price_minor) + Number(p.fee_minor), x.expires_at], db);
    const c = await one<any>('INSERT INTO free_codes (batch_id, code) VALUES ($1,$2) RETURNING id, code', [b.id, humanCode(8)], db);
    await db.query('UPDATE referral_gifts SET free_code_id = $2 WHERE id = $1', [x.id, c.id]);
    await audit(ctx, 'referral.gift_claim', 'referral_gift', x.id, null, { data_mb: x.data_mb, network: x.network_code }, db);
    return { code: c.code as string, to };
  });
  return claimFree(ctx, { code, phone: to }, true);
}

/** Every gift, for the admin. */
export async function adminGifts() {
  return (await q(`SELECT g.id, g.data_mb, g.network_code, g.friends, g.created_at, g.expires_at, u.full_name, u.phone, c.claimed_at, c.claimed_phone, o.reference, o.status, b.cost_each_minor
      FROM referral_gifts g JOIN users u ON u.id = g.user_id LEFT JOIN free_codes c ON c.id = g.free_code_id LEFT JOIN free_batches b ON b.id = c.batch_id LEFT JOIN orders o ON o.id = c.claimed_order_id ORDER BY g.id DESC LIMIT 100`))
    .map((x: any) => ({ id: Number(x.id), name: x.full_name, phone: x.phone, prize: `${gb(x.data_mb)} ${NET[x.network_code] ?? x.network_code}`, friends: x.friends, wonAt: x.created_at, claimedAt: x.claimed_at, sentTo: x.claimed_phone, reference: x.reference, expired: !x.claimed_at && new Date(x.expires_at) <= new Date() }));
}
export const giftWords = (g: GiftRule) => `Invite ${g.friends} new friends. When each one signs up with your link and gets a bundle of ${formatGhs(g.min_order_minor)} or more, you win ${gb(g.data_mb)} ${NET[g.network] ?? g.network} data free.`;
