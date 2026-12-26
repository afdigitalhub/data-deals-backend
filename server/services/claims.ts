// Campaign codes: the admin shares a code outside the site (WhatsApp etc.); customers and agents TYPE it with their
// phone number in "Claim a code". The reward is attached to that phone and used automatically at its next checkout
// on any store. Every rule is checked on the server, and wrong codes lock the number or address out for an hour.
import { assertOffer, offerClosed } from './offers.js';
import { one, q, tx, isUniqueViolation, type Queryable } from '../db/pool.js';
import { formatGhs, maskPhone } from '../lib/util.js';
import { HttpError, conflict, type Ctx } from '../http/core.js';
import { audit } from './audit.js';
import { rewardsSettings } from './rewards.js';

export const CLAIM_LOCK_WRONG = 5;

const normCode = (c: string) => c.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');

/** Who a phone number is on our system: delivered orders, and whether it belongs to an active agent. */
export async function phoneStanding(phone: string, db?: Queryable) {
  // A paid order that is still on its way counts: the person has bought from us, and delivery can lag behind the supplier.
  const d = String(phone).replace(/\D/g, '').replace(/^233/, '').replace(/^0/, '');
  const forms = [`0${d}`, `233${d}`, `+233${d}`, String(phone)];
  const own = await one<{ n: number }>(`SELECT count(*)::int AS n FROM orders o WHERE o.status IN ('successful','processing','paid','queued','needs_review')
      AND (o.recipient_phone = ANY($1::text[]) OR o.contact_phone = ANY($1::text[]) OR o.user_id IN (SELECT id FROM users WHERE phone = ANY($1::text[])))`, [forms], db);
  const agent = await one(`SELECT a.id, a.store_name FROM agents a LEFT JOIN users u ON u.id = a.user_id
      WHERE (u.phone = $1 OR a.phone = $1 OR a.whatsapp = $1) AND a.status = 'active' AND a.slug IS NOT NULL ORDER BY a.id LIMIT 1`, [phone], db);
  const store = agent ? (await one<{ n: number }>(`SELECT count(*)::int AS n FROM orders WHERE agent_id = $1 AND via_store AND status = 'successful'`, [agent.id], db))!.n : 0;
  const user = await one('SELECT id FROM users WHERE phone = $1 ORDER BY id LIMIT 1', [phone], db);
  return { delivered: own!.n, isAgent: !!agent, agentId: agent ? Number(agent.id) : null, storeDelivered: store, userId: user ? Number(user.id) : null };
}

/** The delivered-order rule for this code and person: customers count their own orders, agents their store's orders. */
function requirement(p: any, st: Awaited<ReturnType<typeof phoneStanding>>) {
  const role: 'customer' | 'agent' = st.isAgent ? 'agent' : 'customer';
  const need = role === 'agent' ? Number(p.min_delivered_agent) : Number(p.min_delivered_orders);
  const have = role === 'agent' ? Math.max(st.storeDelivered, st.delivered) : st.delivered;
  return { role, need, have };
}

async function wrongCount(phone: string | null, ip: string, db?: Queryable) {
  const r = await one<{ p: number; i: number }>(`SELECT
      count(*) FILTER (WHERE phone = $1)::int AS p, count(*) FILTER (WHERE ip = $2)::int AS i
    FROM claim_attempts WHERE NOT ok AND created_at > now() - interval '1 hour' AND (phone = $1 OR ip = $2)`, [phone, ip], db);
  return Math.max(r?.p ?? 0, r?.i ?? 0);
}
const fail = async (phone: string | null, ip: string) => { await q('INSERT INTO claim_attempts (phone, ip, ok) VALUES ($1,$2,false)', [phone, ip]); };

export function rewardText(p: any): string {
  if (p.reward_kind === 'percent') return `${Number(p.value) / 100}% off your next bundle`;
  if (p.reward_kind === 'bundle') return 'a free bundle';
  return `${formatGhs(Number(p.value))} off your next bundle`;
}

export async function claimCode(ctx: Ctx, input: { code: string; phone: string }) {
  await assertOffer('promo');
  const code = normCode(input.code);
  const phone = input.phone;
  if ((await wrongCount(phone, ctx.ip)) >= CLAIM_LOCK_WRONG) throw new HttpError(429, 'Too many wrong codes. Please wait an hour and try again.', 'claim_locked');
  const p = code ? await one('SELECT * FROM promo_codes WHERE code = $1 AND campaign', [code]) : null;
  if (!p || !p.active) { await fail(phone, ctx.ip); throw new HttpError(400, 'That code is not right. Check it and try again.', 'claim_bad_code', { code: 'Code not found' }); }
  if (p.expires_at && new Date(p.expires_at).getTime() < Date.now()) throw new HttpError(410, 'This code has expired.', 'claim_expired', { code: 'Expired' });
  const st = await phoneStanding(phone);
  if (st.delivered === 0 && st.storeDelivered === 0) throw new HttpError(400, 'This number has not received a bundle from AIG Data yet. Buy your first bundle, then claim the code.', 'claim_unknown_number', { phone: 'Not on our system yet' });
  const req = requirement(p, st);
  if (p.audience === 'customers' && req.role === 'agent') throw new HttpError(403, 'This code is for customers only.', 'claim_audience');
  if (p.audience === 'agents' && req.role !== 'agent') throw new HttpError(403, 'This code is for agents only.', 'claim_audience');
  if (req.have < req.need) throw new HttpError(403, `This code needs ${req.need} delivered order${req.need === 1 ? '' : 's'}${req.role === 'agent' ? ' in your store' : ''}. You have ${req.have}. ${req.need - req.have} more to go.`, 'claim_needs_orders', { need: String(req.need), have: String(req.have) });

  const res = await tx(async (db) => {
    const pl = (await one('SELECT * FROM promo_codes WHERE id = $1 FOR UPDATE', [p.id], db))!;
    if (await one('SELECT 1 FROM promo_claims WHERE promo_id = $1 AND phone = $2', [pl.id, phone], db)) throw conflict('This number has already claimed this code.', 'claim_already');
    const n = (await one<{ n: number }>('SELECT count(*)::int AS n FROM promo_claims WHERE promo_id = $1', [pl.id], db))!.n;
    if (pl.max_claims !== null && n >= Number(pl.max_claims)) throw new HttpError(410, 'All the rewards for this code have been claimed.', 'claim_full');
    const kind = pl.reward_kind || (pl.kind === 'percent' ? 'percent' : 'amount');
    const credit = await one(`INSERT INTO phone_credits (phone, kind, amount_minor, value_bps, product_id, source, promo_id, expires_at)
        VALUES ($1,$2,$3,$4,$5,'claim',$6, LEAST(COALESCE($7::timestamptz, 'infinity'), now() + make_interval(days => $8))) RETURNING id, expires_at`,
      [phone, kind, kind === 'amount' ? Number(pl.value) : null, kind === 'percent' ? Number(pl.value) : null, kind === 'bundle' ? Number(pl.product_ids?.[0]) : null, pl.id, pl.expires_at, Number(pl.reward_days || 30)], db);
    try {
      await db.query('INSERT INTO promo_claims (promo_id, phone, user_id, role, credit_id, ip) VALUES ($1,$2,$3,$4,$5,$6)', [pl.id, phone, ctx.user?.id ?? st.userId, req.role, credit!.id, ctx.ip]);
    } catch (e) { if (isUniqueViolation(e)) throw conflict('This number has already claimed this code.', 'claim_already'); throw e; }
    await db.query('INSERT INTO claim_attempts (phone, ip, ok) VALUES ($1,$2,true)', [phone, ctx.ip]);
    await audit(ctx.user ? ctx : null, 'promo.claim', 'promo_code', pl.id, null, { phone: maskPhone(phone), role: req.role }, db);
    return { reward: rewardText(pl), expiresAt: credit!.expires_at, phone: maskPhone(phone), code: pl.code };
  });
  return res;
}

/** Whether to show the floating "Claim code" button and the dashboard card. */
export async function claimAvailability(ctx: Ctx) {
  const s = await rewardsSettings();
  const on = s.claim_button?.enabled !== false && !(await offerClosed('promo'));
  const codes = await q(`SELECT p.*, (SELECT count(*)::int FROM promo_claims c WHERE c.promo_id = p.id) AS claimed FROM promo_codes p
    WHERE p.campaign AND p.active AND (p.expires_at IS NULL OR p.expires_at > now())`);
  const open = codes.filter((p) => p.max_claims === null || p.claimed < Number(p.max_claims));
  if (!on || !open.length) return { show: false, active: open.length > 0, qualifies: false, close: false };
  if (!ctx.user) return { show: true, active: true, qualifies: false, close: false };
  const phone = ctx.user.phone;
  if (!phone) return { show: true, active: true, qualifies: false, close: false };
  const st = await phoneStanding(phone);
  let qualifies = false; let close = false;
  for (const p of open) {
    if (await one('SELECT 1 FROM promo_claims WHERE promo_id = $1 AND phone = $2', [p.id, phone])) continue;
    const r = requirement(p, st);
    if ((p.audience === 'customers' && r.role === 'agent') || (p.audience === 'agents' && r.role !== 'agent')) continue;
    if ((st.delivered || st.storeDelivered) && r.have >= r.need) qualifies = true;
    else if (r.need - r.have <= 2) close = true;
  }
  return { show: qualifies || close, active: true, qualifies, close };
}

export async function adminClaims(promoId: number) {
  return q(`SELECT c.id, c.phone, c.role, c.created_at, u.full_name, pc.status AS reward_status, pc.used_order_id IS NOT NULL AS used, o.reference AS used_on
    FROM promo_claims c LEFT JOIN users u ON u.id = c.user_id LEFT JOIN phone_credits pc ON pc.id = c.credit_id LEFT JOIN orders o ON o.id = pc.used_order_id
    WHERE c.promo_id = $1 ORDER BY c.id DESC LIMIT 500`, [promoId]);
}
