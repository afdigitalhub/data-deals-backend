// Refer friends, get free data: a few new friends buy, the person who invited them wins a bundle (both numbers are the admin's).
// No account is needed on either side. A friend counts once, after a delivered order on the main site, and only if they are really new.
// The winner taps Claim, the admin sees who bought and sends the data. Agents and resellers keep their own programme.
import { paymentsMode } from '../config.js';
import { one, q, tx, type Queryable } from '../db/pool.js';
import { accessToken, humanCode, safeEqual } from '../lib/crypto.js';
import { formatGhs, maskPhone } from '../lib/util.js';
import { HttpError, conflict, notFound, type Ctx } from '../http/core.js';
import { audit } from './audit.js';
import { detectNetwork } from './bulk.js';
import { claimFree } from './freecodes.js';
import { alertAdmins, notify } from './notify.js';
import { PAY_WAIT_MS, checkNumber, numberBlocked } from './numbers.js';
import { getSetting } from './settings.js';

export interface GiftRule { enabled: boolean; friends: number; data_mb: number; network: string; min_order_minor: number; valid_days: number }
const NET: Record<string, string> = { MTN: 'MTN', AT: 'AirtelTigo', TELECEL: 'Telecel' };
export const gb = (mb: number) => (mb >= 1024 ? `${mb / 1024}GB` : `${mb}MB`);

/** The rule in force, or null when it is off. */
export async function giftRule(): Promise<GiftRule | null> {
  const r = (await getSetting('rewards'))?.referral as any;
  return r?.enabled && r.gift?.enabled ? r.gift : null;
}
/** The rule for this person. Agents and resellers keep their own programme, so it is null for them. The owner and the team can always see and test it. */
export async function giftRuleFor(userId: number, db?: Queryable): Promise<GiftRule | null> {
  const g = await giftRule(); if (!g) return null;
  return (await one(`SELECT 1 AS x FROM agents a JOIN users u ON u.id = a.user_id WHERE a.user_id = $1 AND u.role = 'customer'`, [userId], db)) ? null : g;
}
/** What everybody may see: the offer itself. */
export async function publicGift() { const g = await giftRule(); return g ? { friends: g.friends, dataMb: g.data_mb, network: g.network, minOrderMinor: g.min_order_minor } : null; }

type Link = { id: string | number; code: string; user_id: string | number | null; phone: string | null };
/** Only the phone that made the link (or the account it belongs to) can change the number that receives the data. */
export const linkKey = (code: string) => accessToken('gift', code);
async function newLink(db: Queryable | undefined, userId: number | null, phone: string | null): Promise<Link> {
  for (let i = 0; i < 6; i++) {
    const l = await one<Link>(`INSERT INTO gift_links (code, user_id, phone) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING *`, [humanCode(7), userId, phone], db); if (l) return l;
    const have = userId ? await one<Link>('SELECT * FROM gift_links WHERE user_id = $1', [userId], db) : await one<Link>('SELECT * FROM gift_links WHERE user_id IS NULL AND phone = $1', [phone], db); if (have) return have;
  }
  throw new HttpError(500, 'Could not make your link. Please try again.');
}
/** The link of an account, made the first time it is needed, with the account's own number when it is on the right network. */
async function linkOfUser(userId: number, g: GiftRule, db?: Queryable): Promise<Link> {
  const have = await one<Link>('SELECT * FROM gift_links WHERE user_id = $1', [userId], db); if (have) return have;
  const u = await one<{ phone: string | null }>('SELECT phone FROM users WHERE id = $1', [userId], db);
  return newLink(db, userId, u?.phone && (await detectNetwork(u.phone).catch(() => null)) === g.network ? u.phone : null);
}
const rightNetwork = async (phone: string, g: GiftRule) => { if ((await detectNetwork(phone).catch(() => null)) !== g.network) throw new HttpError(400, `Type a number on ${NET[g.network] ?? g.network}. The free data is ${NET[g.network] ?? g.network}.`, 'wrong_network'); };
/** A prize that was claimed but has not arrived follows the new number. */
const setPhone = (l: Link, phone: string) => tx(async (db) => { await db.query('UPDATE gift_links SET phone = $2 WHERE id = $1', [l.id, phone]); await db.query('UPDATE referral_gifts SET phone = $2 WHERE link_id = $1 AND asked_at IS NOT NULL AND refused_at IS NULL', [l.id, phone]); });
const offRule = () => new HttpError(404, 'This offer is closed right now.', 'offer_closed');

/** A person types the number that should receive the data and gets their link. The same number always gives the same link. */
export async function startLink(ctx: Ctx, phone: string) {
  const uid = ctx.user ? Number(ctx.user.id) : null; const g = uid ? await giftRuleFor(uid) : await giftRule(); if (!g) throw offRule();
  await rightNetwork(phone, g);
  if (uid) { const l = await linkOfUser(uid, g); await setPhone(l, phone); return { ...(await linkView({ ...l, phone }, g)), mine: true }; }
  const had = await one<Link>('SELECT * FROM gift_links WHERE user_id IS NULL AND phone = $1', [phone]); const l = had ?? await newLink(undefined, null, phone);
  return { ...(await linkView(l, g)), ...(had ? {} : { key: linkKey(l.code), mine: true }) };
}
/** A guest's own page again: the key their phone keeps, or the number they gave. */
async function guestLink(code: string, by: { key?: string; phone?: string }) {
  const l = await one<Link>('SELECT * FROM gift_links WHERE code = $1 AND user_id IS NULL', [code.toUpperCase()]); const owner = !!l && !!by.key && safeEqual(by.key, linkKey(l.code));
  if (!l || (!owner && by.phone !== l.phone)) throw notFound('We could not find that link. Type your number again.'); return { l, owner };
}
export async function seeLink(ctx: Ctx, code: string | null, by: { key?: string; phone?: string }) {
  if (ctx.user) { const g = await giftRuleFor(Number(ctx.user.id)); return g ? { ...(await linkView(await linkOfUser(Number(ctx.user.id), g), g)), mine: true } : null; }
  const g = await giftRule(); if (!g || !code) return null; const { l, owner } = await guestLink(code, by); return { ...(await linkView(l, g)), mine: owner };
}
export async function changeNumber(ctx: Ctx, code: string, key: string, phone: string) {
  const g = await giftRule(); if (!g) throw offRule(); await rightNetwork(phone, g); const { l, owner } = await guestLink(code, { key }); if (!owner) throw notFound('We could not find that link.');
  if (l.phone !== phone && await one('SELECT 1 AS x FROM gift_links WHERE user_id IS NULL AND phone = $1', [phone])) throw conflict('That number already has its own link.', 'number_taken');
  await setPhone(l, phone); return { ...(await linkView({ ...l, phone }, g)), mine: true };
}

/** The link a friend came with, for a new order on the main site. Wrong or old codes are ignored: they never stop a sale. */
export async function linkForOrder(code: string | undefined): Promise<number | null> {
  if (!code || !(await giftRule())) return null; const l = await one<{ id: number }>('SELECT id FROM gift_links WHERE code = $1', [code.trim().toUpperCase()]).catch(() => null); return l ? Number(l.id) : null;
}

/** An order arrived. Counts the friend, or writes down why not. Returns true when the friend counts (or waits for the admin). */
export async function giftOnDelivered(db: Queryable, order: any): Promise<boolean> {
  if (order.via_store || order.free_code_id || order.kind !== 'data') return false; if (paymentsMode() === 'live' && order.is_test) return false;
  let link: Link | undefined; let g: GiftRule | null = null; let since = order.paid_at;
  if (order.gift_link_id) { link = await one<Link>('SELECT * FROM gift_links WHERE id = $1', [order.gift_link_id], db); g = link?.user_id ? await giftRuleFor(Number(link.user_id), db) : await giftRule(); }
  else if (order.user_id) { // signed up with a friend's code, the older way
    const r = await one<any>(`SELECT * FROM referrals WHERE referred_user_id = $1 AND status = 'joined'`, [order.user_id], db); if (!r) return false;
    since = r.created_at; g = await giftRuleFor(Number(r.referrer_user_id), db); if (g) link = await linkOfUser(Number(r.referrer_user_id), g, db);
  }
  if (!link || !g) return false;
  await db.query('SELECT id FROM gift_links WHERE id = $1 FOR UPDATE', [link.id]); // one friend at a time: two orders at the same moment never win twice
  const write = async (status: string, note: string | null) => !!(await one(`INSERT INTO gift_buyers (link_id, order_id, phone, status, note) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id`, [link!.id, order.id, order.recipient_phone, status, note], db));
  const phones = [order.recipient_phone, order.contact_phone].filter(Boolean);
  const own = new Set((await q(`SELECT $1::text AS p UNION SELECT phone FROM users WHERE id = $2 UNION SELECT recipient_phone FROM orders WHERE user_id = $2 UNION SELECT contact_phone FROM orders WHERE user_id = $2`, [link.phone, link.user_id], db)).map((x) => x.p).filter(Boolean));
  if ((link.user_id && Number(order.user_id) === Number(link.user_id)) || phones.some((p) => own.has(p))) { await write('blocked', 'Own number or own account'); return false; }
  if (await one(`SELECT 1 AS x FROM gift_buyers WHERE status IN ('counted','check') AND phone = ANY($1::text[])`, [phones], db)) return false; // this friend counted already
  if (order.user_id && await one('SELECT 1 AS x FROM agents WHERE user_id = $1', [order.user_id], db)) { await write('blocked', 'An agent or reseller bought'); return false; }
  // New means: nobody bought for this number, or with this account, before they came through this link.
  const before = await one(`SELECT 1 AS x FROM orders o WHERE o.paid_at IS NOT NULL AND o.paid_at < $2 AND o.id <> $3 AND o.gift_link_id IS DISTINCT FROM $4 AND (o.recipient_phone = ANY($1::text[]) OR o.contact_phone = ANY($1::text[]) OR o.user_id = $5) LIMIT 1`, [phones, since, order.id, order.gift_link_id ?? -1, order.user_id ?? null], db);
  if (before) { await write('blocked', 'Not new: bought here before'); return false; }
  if (Number(order.total_minor) < g.min_order_minor) { await write('small', `Bought for less than ${formatGhs(g.min_order_minor)}`); return false; }
  // Paid from the same MoMo as the person who invited, or as another friend: it may be honest, so it waits for the admin.
  const same = await one(`SELECT 1 AS x FROM payments p WHERE p.order_id = $1 AND p.status = 'success' AND COALESCE(p.payer, '') ~ '[0-9]{9}' AND (right(regexp_replace(p.payer, '\D', '', 'g'), 9) = ANY($2::text[]) OR EXISTS (
      SELECT 1 FROM payments p2 JOIN orders o ON o.id = p2.order_id WHERE p2.payer = p.payer AND p2.status = 'success' AND o.id <> $1 AND (o.user_id = $3 OR o.id IN (SELECT order_id FROM gift_buyers WHERE link_id = $4 AND status IN ('counted','check')))))`, [order.id, [...own].map((x) => String(x).slice(-9)), link.user_id, link.id], db);
  if (!(await write(same ? 'check' : 'counted', same ? 'Paid from the same MoMo as the person who invited, or as another friend' : null))) return false;
  if (same) { alertAdmins(`Check a friend from referring: ${order.recipient_phone}`, `${order.recipient_phone} bought with the link of ${link.phone ?? 'a customer'}, but the payment came from the same MoMo as the person who invited them, or as another friend. It counts only if you allow it.`); return true; }
  if (!(await awardGifts(db, link, g)) && link.user_id) {
    const have = await waiting(Number(link.id), db);
    await notify({ userId: Number(link.user_id), type: 'referral_bonus', title: 'A friend bought with your link', body: `${have} of ${g.friends} friends. ${g.friends - have} more to win ${gb(g.data_mb)} free.` }, db);
  }
  return true;
}
/** Friends who count and were not used for a prize yet. */
const waiting = async (linkId: number, db?: Queryable) => (await one<{ n: number }>(`SELECT count(*)::int AS n FROM gift_buyers WHERE link_id = $1 AND status = 'counted' AND gift_id IS NULL`, [linkId], db))!.n;

/** Turns every full group of friends into one prize. The link's row is locked by the caller. */
async function awardGifts(db: Queryable, link: Link, g: GiftRule): Promise<number> {
  let won = 0;
  for (;;) {
    const rows = await q(`SELECT id, phone FROM gift_buyers WHERE link_id = $1 AND status = 'counted' AND gift_id IS NULL ORDER BY id LIMIT $2`, [link.id, g.friends], db); if (rows.length < g.friends) return won;
    const gift = (await one(`INSERT INTO referral_gifts (user_id, link_id, network_code, data_mb, friends, expires_at) VALUES ($1,$2,$3,$4,$5, now() + make_interval(days => $6)) RETURNING id`, [link.user_id, link.id, g.network, g.data_mb, g.friends, g.valid_days], db))!;
    await db.query('UPDATE gift_buyers SET gift_id = $2 WHERE id = ANY($1::bigint[])', [rows.map((x) => x.id), gift.id]);
    if (link.user_id) await notify({ userId: Number(link.user_id), type: 'referral_bonus', title: `You won ${gb(g.data_mb)} free`, body: `${g.friends} friends bought with your link. Open Refer & earn and tap Claim to get your free ${NET[g.network] ?? g.network} data.` }, db);
    alertAdmins(`${gb(g.data_mb)} won by referring friends: ${link.phone ?? 'a customer'}`, `${link.phone ?? 'A customer'} brought ${g.friends} new buyers and won ${gb(g.data_mb)} ${NET[g.network] ?? g.network}.\nNew people who bought: ${rows.map((x) => x.phone).join(', ')}.\nWhen they tap Claim, you send the data from Rewards, Free data.`);
    won++;
  }
}

/** The friend's order was refunded before the prize was sent: that friend stops counting. */
export async function giftOnRefund(db: Queryable, order: any) {
  await db.query(`UPDATE gift_buyers b SET status = 'refunded', note = 'The order was refunded' WHERE b.order_id = $1 AND b.status IN ('counted','check') AND NOT EXISTS (SELECT 1 FROM referral_gifts g WHERE g.id = b.gift_id AND g.free_code_id IS NOT NULL)`, [order.id]);
}

const usable = (network: string, mb: number, db?: Queryable) => one<any>(`SELECT id, price_minor, fee_minor FROM products WHERE status = 'live' AND NOT sold_out AND kind = 'data' AND COALESCE(category, '') <> 'express' AND network_code = $1 AND data_mb = $2 ORDER BY price_minor LIMIT 1`, [network, mb], db);
const GIFTS = `SELECT g.*, c.claimed_at, c.claimed_phone, o.reference, o.status AS order_status FROM referral_gifts g LEFT JOIN free_codes c ON c.id = g.free_code_id LEFT JOIN orders o ON o.id = c.claimed_order_id`;
/** ready: won, not claimed. asked: claimed, the admin has to send it. sending and delivered: on its way, arrived. */
function giftState(x: any): 'ready' | 'asked' | 'sending' | 'delivered' | 'refused' | 'expired' {
  if (x.refused_at) return 'refused'; if (x.claimed_at && x.order_status === 'successful') return 'delivered';
  if (x.claimed_at && !['failed', 'refund_pending', 'refunded'].includes(x.order_status)) return 'sending'; if (x.asked_at) return 'asked';
  return new Date(x.expires_at) <= new Date() ? 'expired' : 'ready';
}
const label = (x: any) => `${gb(x.data_mb)} ${NET[x.network_code] ?? x.network_code}`;

/** The person's own page: friends so far, and every prize won. Friends' numbers are hidden. */
async function linkView(l: Link, g: GiftRule) {
  const buyers = await q(`SELECT phone, status, created_at FROM gift_buyers WHERE link_id = $1 AND status <> 'blocked' ORDER BY id DESC LIMIT 30`, [l.id]);
  const coming = await q(`SELECT o.recipient_phone AS phone FROM orders o WHERE o.gift_link_id = $1 AND o.paid_at IS NOT NULL AND o.status IN ('paid','queued','processing','needs_review') ORDER BY o.id DESC LIMIT 10`, [l.id]);
  const gifts = (await q(`${GIFTS} WHERE g.link_id = $1 OR (g.user_id IS NOT NULL AND g.user_id = $2) ORDER BY g.id DESC LIMIT 20`, [l.id, l.user_id])).map((x: any) => ({ id: Number(x.id), label: label(x), state: giftState(x), wonAt: x.created_at, expiresAt: x.expires_at, phone: x.claimed_phone ?? x.phone ?? null, order: x.reference && giftState(x) !== 'asked' ? { reference: x.reference, accessToken: accessToken('order', x.reference) } : null }));
  return { code: l.code, phone: l.phone, friends: g.friends, dataMb: g.data_mb, network: g.network, minOrderMinor: g.min_order_minor, have: Math.min(g.friends, await waiting(Number(l.id))), gifts,
    buyers: [...coming.map((x: any) => ({ phone: maskPhone(x.phone), status: 'coming', at: null })), ...buyers.map((x: any) => ({ phone: maskPhone(x.phone), status: x.status, at: x.created_at }))] };
}
export const giftSummary = async (userId: number) => { const g = await giftRuleFor(userId); return g ? { ...(await linkView(await linkOfUser(userId, g), g)), mine: true } : null; };

/** The winner taps Claim: the admin is told and sends the data to the number kept with the link. */
export async function claimGift(ctx: Ctx, giftId: number, by: { code?: string; key?: string; phone?: string }) {
  const l = ctx.user ? await one<Link>('SELECT * FROM gift_links WHERE user_id = $1', [Number(ctx.user.id)]) : (await guestLink(by.code ?? '', by)).l; if (!l) throw notFound('There is no prize to claim here');
  if (!l.phone) throw new HttpError(400, 'First type the number that should receive the data.', 'need_phone');
  const g0 = await one<any>(`${GIFTS} WHERE g.id = $1 AND g.link_id = $2`, [giftId, l.id]); if (!g0) throw notFound('There is no prize to claim here');
  if (giftState(g0) === 'ready' && await numberBlocked(await checkNumber(l.phone, g0.network_code, PAY_WAIT_MS))) throw new HttpError(422, `${l.phone} is not verified, so the network does not accept data for it now. Your prize is safe. Change the number, then claim.`, 'number_unverified');
  await tx(async (db) => {
    const x = (await one<any>('SELECT * FROM referral_gifts WHERE id = $1 FOR UPDATE', [giftId], db))!;
    if (x.asked_at || x.free_code_id) return; if (x.refused_at) throw conflict('This prize was not approved. Please contact us.', 'refused');
    if (new Date(x.expires_at) <= new Date()) throw new HttpError(410, 'This prize was not claimed in time, so it has expired.', 'expired');
    await db.query('UPDATE referral_gifts SET asked_at = now(), phone = $2 WHERE id = $1', [x.id, l.phone]);
    alertAdmins(`Send ${gb(x.data_mb)} for referring friends: ${l.phone}`, `${l.phone} tapped Claim for ${label(x)}. ${x.friends} new people bought with the link. Open Rewards, Free data, check them and tap Send.`);
  });
  return ctx.user ? giftSummary(Number(ctx.user.id)) : seeLink(ctx, l.code, by);
}

/** The admin sends a claimed prize. Once only: the same prize always uses the same one-time code. */
export async function adminSendGift(ctx: Ctx, giftId: number) {
  const { code, to } = await tx(async (db) => {
    const x = await one<any>('SELECT * FROM referral_gifts WHERE id = $1 FOR UPDATE', [giftId], db); if (!x) throw notFound('Prize not found');
    if (x.refused_at) throw conflict('You refused this prize already.'); if (!x.asked_at || !x.phone) throw conflict('The winner has not tapped Claim yet.', 'not_claimed');
    const bad = await one<{ n: number }>(`SELECT count(*)::int AS n FROM gift_buyers WHERE gift_id = $1 AND status <> 'counted'`, [x.id], db); if (bad!.n) throw conflict(`${bad!.n} of the friends got a refund, so this prize is no longer complete. Refuse it, or the winner has to bring another friend.`, 'not_complete');
    if (x.free_code_id) return { code: (await one<{ code: string }>('SELECT code FROM free_codes WHERE id = $1', [x.free_code_id], db))!.code, to: x.phone as string };
    const p = await usable(x.network_code, x.data_mb, db); if (!p) throw conflict(`${label(x)} is not on sale now, so it cannot be sent. Put the bundle back in stock, then tap Send.`, 'network_break');
    const b = await one<any>(`INSERT INTO free_batches (owner_agent_id, created_by, product_id, network_code, data_mb, qty, cost_each_minor, pay_from, expires_at) VALUES (NULL,$1,$2,$3,$4,1,$5,'platform', now() + interval '365 days') RETURNING id`, [Number(ctx.user!.id), p.id, x.network_code, x.data_mb, Number(p.price_minor) + Number(p.fee_minor)], db);
    const c = await one<any>('INSERT INTO free_codes (batch_id, code) VALUES ($1,$2) RETURNING id, code', [b.id, humanCode(8)], db);
    await db.query('UPDATE referral_gifts SET free_code_id = $2 WHERE id = $1', [x.id, c.id]); return { code: c.code as string, to: x.phone as string };
  });
  const r = await claimFree(ctx, { code, phone: to }, true); await audit(ctx, 'referral.gift_send', 'referral_gift', giftId, null, { to, order: r.reference }); return { reference: r.reference, phone: to };
}
export async function adminRefuseGift(ctx: Ctx, giftId: number, note: string) {
  await tx(async (db) => {
    const x = await one<any>('SELECT * FROM referral_gifts WHERE id = $1 FOR UPDATE', [giftId], db); if (!x) throw notFound('Prize not found'); if (x.free_code_id) throw conflict('This data was sent already.'); if (x.refused_at) return;
    await db.query('UPDATE referral_gifts SET refused_at = now(), refuse_note = $2 WHERE id = $1', [x.id, note]); await audit(ctx, 'referral.gift_refuse', 'referral_gift', x.id, null, { note }, db);
    if (x.user_id) await notify({ userId: Number(x.user_id), type: 'referral_bonus', title: 'Your free data was not approved', body: `Reason: ${note}. Message us if you think this is wrong.` }, db);
  });
}
/** A friend who waits for a check: allowed, they count. Not allowed, they do not. */
export async function adminCheckBuyer(ctx: Ctx, id: number, allow: boolean) {
  await tx(async (db) => {
    const b = await one<any>('SELECT * FROM gift_buyers WHERE id = $1', [id], db); if (!b) throw notFound('Not found'); const l = (await one<Link>('SELECT * FROM gift_links WHERE id = $1 FOR UPDATE', [b.link_id], db))!;
    const done = await one(`UPDATE gift_buyers SET status = $2, note = $3 WHERE id = $1 AND status = 'check' RETURNING id`, [id, allow ? 'counted' : 'blocked', allow ? 'Allowed by the admin' : 'Not allowed by the admin'], db); if (!done) throw conflict('This one was checked already.');
    await audit(ctx, allow ? 'referral.friend_allow' : 'referral.friend_refuse', 'gift_buyer', id, null, { phone: b.phone }, db); const g = l.user_id ? await giftRuleFor(Number(l.user_id), db) : await giftRule(); if (allow && g) await awardGifts(db, l, g);
  });
}

/** Everything, for the admin: every number that asked for a link, who bought through it, and every prize. */
export async function adminGifts() {
  const links = await q(`SELECT l.*, u.full_name FROM gift_links l LEFT JOIN users u ON u.id = l.user_id ORDER BY GREATEST(l.created_at, (SELECT max(b.created_at) FROM gift_buyers b WHERE b.link_id = l.id)) DESC LIMIT 300`); const ids = links.map((x) => x.id);
  const buyers = await q(`SELECT b.*, o.reference, o.product_snapshot->>'name' AS product, o.total_minor FROM gift_buyers b JOIN orders o ON o.id = b.order_id WHERE b.link_id = ANY($1::bigint[]) ORDER BY b.id DESC`, [ids]);
  const coming = await q(`SELECT o.gift_link_id, o.recipient_phone, o.reference, o.product_snapshot->>'name' AS product, o.total_minor, o.paid_at FROM orders o WHERE o.gift_link_id = ANY($1::bigint[]) AND o.paid_at IS NOT NULL AND o.status IN ('paid','queued','processing','needs_review')`, [ids]);
  const gifts = (await q(`${GIFTS} ORDER BY g.id DESC LIMIT 300`)).map((x: any) => ({ id: Number(x.id), linkId: x.link_id === null ? null : Number(x.link_id), prize: label(x), friends: x.friends, wonAt: x.created_at, askedAt: x.asked_at, phone: x.claimed_phone ?? x.phone, state: giftState(x), again: giftState(x) === 'asked' && !!x.claimed_at, reference: x.reference, note: x.refuse_note, buyerIds: buyers.filter((b) => String(b.gift_id) === String(x.id)).map((b) => Number(b.id)) }));
  const g = await giftRule(); const view = (b: any) => ({ id: Number(b.id), phone: b.phone, status: b.status, note: b.note, reference: b.reference, product: b.product, totalMinor: Number(b.total_minor), at: b.created_at, used: !!b.gift_id });
  const list = links.map((l: any) => ({ id: Number(l.id), code: l.code, phone: l.phone, name: l.full_name ?? null, at: l.created_at, have: buyers.filter((b) => b.link_id === l.id && b.status === 'counted' && !b.gift_id).length,
    buyers: [...coming.filter((c) => c.gift_link_id === l.id).map((c) => ({ id: 0, phone: c.recipient_phone, status: 'coming', note: null, reference: c.reference, product: c.product, totalMinor: Number(c.total_minor), at: c.paid_at, used: false })), ...buyers.filter((b) => b.link_id === l.id).map(view)], gifts: gifts.filter((x) => x.linkId === Number(l.id)) }));
  return { on: !!g, friends: g?.friends ?? null, dataMb: g?.data_mb ?? null, links: list, toSend: gifts.filter((x) => x.state === 'asked').map((x) => ({ ...x, name: list.find((l) => l.id === x.linkId)?.name ?? null, people: buyers.filter((b) => x.buyerIds.includes(Number(b.id))).map(view) })), toCheck: buyers.filter((b) => b.status === 'check').map(view) };
}
export const giftWords = (g: GiftRule) => `Type the number that should receive the free data and share your link. When ${g.friends} new friends each buy a bundle of ${formatGhs(g.min_order_minor)} or more with it, you win ${gb(g.data_mb)} ${NET[g.network] ?? g.network} data free. Your friends do not need an account.`;
