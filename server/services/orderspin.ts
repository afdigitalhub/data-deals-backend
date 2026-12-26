// Spin & win after payment: one spin per qualifying paid order, for guests and account holders, on the main site
// and on every agent and reseller store. The spin belongs to the ORDER (whoever holds its receipt link), not to a
// login. The prize is decided on the server, exactly once (spins.order_id is unique), inside one transaction.
import { assertOffer, offerClosed } from './offers.js';
import { one, q, tx, type Queryable } from '../db/pool.js';
import { HttpError, conflict } from '../http/core.js';
import { log } from '../lib/log.js';
import { creditReward, customersOnly, isAgentUser, newCode, pickPrize, reverseReward, rewardsSettings, type Prize } from './rewards.js';
import { walletBalance } from './wallet.js';
import { claimFree, generateCodes, undelivered } from './freecodes.js';
import { accessToken } from '../lib/crypto.js';
import { storePrices, type AgentRow } from './agents.js';

const PAID_OK = ['paid', 'queued', 'processing', 'needs_review', 'successful'];
const SPIN_DAYS = 14;

/**
 * Spins earned by counting delivered qualifying orders: one spin for every N of them (admin: N for customers, and
 * for agents and resellers who count their store's delivered orders). Guests are counted by phone number.
 * `pendingOrder` lets the order just paid count towards the next spin before it is delivered.
 */
export async function spinAllowance(who: { userId?: number | null; phone?: string | null }, db?: Queryable, pendingOrder?: any) {
  const s = (await rewardsSettings()).spin;
  let q2 = 0; let used = 0; let every = s.customer_every ?? 1; let role: 'customer' | 'agent' = 'customer';
  const min = s.min_order_minor;
  if (who.userId) {
    const ag = await one(`SELECT id FROM agents WHERE user_id = $1 AND status = 'active' AND slug IS NOT NULL`, [who.userId], db);
    if (ag) {
      role = 'agent'; every = s.agent_every ?? 1;
      q2 = (await one<{ n: number }>(`SELECT count(*)::int AS n FROM orders WHERE agent_id = $1 AND via_store AND status = 'successful' AND total_minor >= $2`, [ag.id, min], db))!.n;
    } else {
      q2 = (await one<{ n: number }>(`SELECT count(*)::int AS n FROM orders WHERE user_id = $1 AND status = 'successful' AND total_minor >= $2`, [who.userId, min], db))!.n;
    }
    used = (await one<{ n: number }>(`SELECT count(*)::int AS n FROM spins WHERE user_id = $1 AND source = 'order'`, [who.userId], db))!.n;
  } else if (who.phone) {
    q2 = (await one<{ n: number }>(`SELECT count(*)::int AS n FROM orders WHERE (recipient_phone = $1 OR contact_phone = $1) AND status = 'successful' AND total_minor >= $2`, [who.phone, min], db))!.n;
    used = (await one<{ n: number }>(`SELECT count(*)::int AS n FROM spins WHERE user_id IS NULL AND phone = $1`, [who.phone], db))!.n;
  }
  if (pendingOrder && pendingOrder.status !== 'successful' && Number(pendingOrder.total_minor) >= min) {
    // The order just paid counts now (for an agent, only if it is a sale in their own store).
    if (role === 'customer' || pendingOrder.via_store) q2 += 1;
  }
  const earned = Math.floor(q2 / every);
  const available = Math.max(0, earned - used);
  const towardNext = Math.max(0, q2 - every * used);
  return { role, every, counted: q2, used, available, need: available > 0 ? 0 : Math.max(1, every * (used + 1) - q2), progress: Math.min(towardNext, every) };
}

/** Why an order can or cannot be spun. */
export async function orderSpinStatus(order: any, db?: Queryable) {
  const s = (await rewardsSettings()).spin;
  const prizes = s.prizes.map((p: Prize) => ({ id: p.id, label: p.label, kind: p.kind }));
  const done = await one('SELECT * FROM spins WHERE order_id = $1', [order.id], db);
  if (done) return { state: 'spun' as const, prizes, result: await presentSpin(done, db) };
  if (s.customers_only && order.user_id && await isAgentUser(Number(order.user_id), db)) return { state: 'unavailable' as const, reason: 'agent_buyer', prizes, minOrderMinor: s.min_order_minor };
  if (await offerClosed('spin')) return { state: 'unavailable' as const, reason: 'off', prizes, minOrderMinor: s.min_order_minor };
  const promo = await promoForOrder(order, db);
  if (promo) {
    let why: string | null = null;
    if (!PAID_OK.includes(order.status)) why = ['failed', 'refund_pending', 'refunded'].includes(order.status) ? 'order_failed' : 'not_paid';
    else if (!order.paid_at || Date.now() - new Date(order.paid_at).getTime() > SPIN_DAYS * 86400_000) why = 'too_old';
    const pp = promoPrizes(promo).map((p: any) => ({ id: p.id, label: p.label, kind: p.kind }));
    if (why) return { state: 'unavailable' as const, reason: why, prizes: pp, minOrderMinor: 0 };
    return { state: 'ready' as const, reason: null, prizes: pp, minOrderMinor: 0, progress: { every: 1, have: 0, need: 0, role: 'customer' as const } };
  }
  let reason: string | null = null;
  if (!s.enabled) reason = 'off';
  else if (!PAID_OK.includes(order.status)) reason = ['failed', 'refund_pending', 'refunded'].includes(order.status) ? 'order_failed' : 'not_paid';
  else if (Number(order.total_minor) < s.min_order_minor) reason = 'below_minimum';
  else if (!order.paid_at || Date.now() - new Date(order.paid_at).getTime() > SPIN_DAYS * 86400_000) reason = 'too_old';
  else if (order.bulk_batch_id || (await one('SELECT 1 FROM payments WHERE order_id = $1 AND group_id IS NOT NULL LIMIT 1', [order.id], db))) reason = 'bulk';
  else if (order.via_store && order.agent_id) {
    const a = await one('SELECT spin_enabled FROM agents WHERE id = $1', [order.agent_id], db);
    if (a && !a.spin_enabled) reason = 'store_off';
  }
  if (!reason && order.user_id) {
    const used = (await one<{ n: number }>(`SELECT count(*)::int AS n FROM spins WHERE user_id = $1 AND day = (now() AT TIME ZONE 'Africa/Accra')::date`, [order.user_id], db))!.n;
    if (used >= s.max_per_day) reason = 'daily_limit';
  }
  if (reason) return { state: 'unavailable' as const, reason, prizes, minOrderMinor: s.min_order_minor };
  const al = await spinAllowance(order.user_id ? { userId: Number(order.user_id) } : { phone: order.contact_phone || order.recipient_phone }, db, order);
  if (al.available <= 0) return { state: 'progress' as const, reason: 'not_yet', prizes, minOrderMinor: s.min_order_minor, progress: { every: al.every, have: al.progress, need: al.need, role: al.role } };
  return { state: 'ready' as const, reason: null, prizes, minOrderMinor: s.min_order_minor, progress: { every: al.every, have: al.progress, need: 0, role: al.role } };
}

const maskPhone = (p: string | null) => (p ? `${p.slice(0, 3)}••••${p.slice(-3)}` : null);
/** A free bundle won on the wheel: can it still be claimed, until when, for which number, and where the data went once claimed. */
export async function prizeClaim(sp: any, db?: Queryable) {
  if (!sp.free_code_id) return null;
  const c = await one<any>(`SELECT c.claimed_at, c.claimed_phone, c.claimed_order_id, b.expires_at, b.network_code, o.reference FROM free_codes c JOIN free_batches b ON b.id = c.batch_id LEFT JOIN orders o ON o.id = c.claimed_order_id WHERE c.id = $1`, [sp.free_code_id], db);
  if (!c) return null;
  const lost = c.claimed_order_id && new Date(c.expires_at) > new Date() ? await undelivered(undefined, Number(c.claimed_order_id)) : null;
  const state = lost ? 'ready' : c.claimed_at ? 'claimed' : new Date(c.expires_at) <= new Date() ? 'expired' : 'ready';
  return { state, ...(lost ? { retry: true } : {}), network: c.network_code, expiresAt: c.expires_at, phone: maskPhone(c.claimed_phone ?? sp.phone), order: c.reference ? { reference: c.reference, accessToken: accessToken('order', c.reference) } : null };
}
/** The winner taps Claim: the data goes to the number of the order that won, or to another number they type. Once only. */
export async function claimPrize(ctx: any, sp: any, phone: string | null) {
  if (!sp?.free_code_id) throw new HttpError(404, 'There is no free data to claim here', 'no_prize');
  const c = await one<any>(`SELECT c.code, a.slug, b.owner_agent_id FROM free_codes c JOIN free_batches b ON b.id = c.batch_id LEFT JOIN agents a ON a.id = b.owner_agent_id WHERE c.id = $1`, [sp.free_code_id]);
  const won = sp.order_id ? await one('SELECT status FROM orders WHERE id = $1', [sp.order_id]) : null;
  if (won && ['failed', 'refund_pending', 'refunded'].includes(won.status)) throw conflict('The order that won this prize was not delivered, so the prize cannot be claimed.', 'order_failed');
  const to = phone || sp.phone;
  if (!c || !to) throw new HttpError(400, 'Type the number to receive the data', 'need_phone');
  return claimFree(ctx, { code: c.code, phone: to, storeSlug: c.owner_agent_id ? c.slug : undefined }, true);
}

async function presentSpin(sp: any, db?: Queryable) {
  const code = await one('SELECT code, expires_at, active FROM promo_codes WHERE id = $1 OR spin_id = $2 ORDER BY id LIMIT 1', [sp.promo_code_id ?? 0, sp.id], db);
  const credit = await one('SELECT amount_minor, status, expires_at FROM phone_credits WHERE spin_id = $1', [sp.id], db);
  const fc = sp.free_code_id ? await one('SELECT c.code, b.expires_at FROM free_codes c JOIN free_batches b ON b.id = c.batch_id WHERE c.id = $1', [sp.free_code_id], db) : null;
  const claim = await prizeClaim(sp, db);
  if (fc) return { prizeId: sp.prize_id, label: sp.prize_label, kind: sp.prize_kind, guest: !sp.user_id, code: fc.code, codeExpiresAt: fc.expires_at, codeActive: true, creditMinor: 0, creditStatus: null, creditExpiresAt: null, phone: null, claimWithFreeData: true, claim };
  return {
    prizeId: sp.prize_id, label: sp.prize_label, kind: sp.prize_kind, guest: !sp.user_id,
    code: code?.code ?? null, codeExpiresAt: code?.expires_at ?? null, codeActive: code?.active ?? null,
    creditMinor: credit ? Number(credit.amount_minor) : sp.user_id && sp.prize_kind === 'wallet' ? Number(sp.cost_minor) + Number(sp.agent_covered_minor) : 0,
    creditStatus: credit?.status ?? null, creditExpiresAt: credit?.expires_at ?? null,
    phone: sp.phone ? `${sp.phone.slice(0, 3)}••••${sp.phone.slice(-3)}` : null,
  };
}

/**
 * Spins for an order. Budget: only the part the platform pays counts towards the daily cap; once the cap is
 * reached only free prizes (Try again, % off) can come up. On store orders with "charge store owners" on, cash
 * prizes come out of that sale's agent profit (never below zero) and the platform pays the rest.
 */
export async function spinOrder(orderId: number) {
  const s = (await rewardsSettings()).spin;
  return tx(async (db) => {
    const order = await one('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId], db);
    if (!order) throw new HttpError(404, 'Order not found', 'not_found');
    if (order.user_id) await db.query('SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE', [order.user_id]);
    const st = await orderSpinStatus(order, db);
    if (st.state === 'ready') { const promo = await promoForOrder(order, db); if (promo) return promoSpin(db, order, promo); }
    if (st.state === 'spun') throw conflict('This order has already been spun', 'already_spun');
    if (st.state !== 'ready') throw conflict(st.state === 'progress' ? `${st.progress!.need} more order${st.progress!.need === 1 ? '' : 's'} to your next spin.` : REASON_TEXT[st.reason!] || 'This order cannot be spun', 'no_spin');

    const spent = Number((await one(`SELECT COALESCE(sum(cost_minor), 0)::bigint AS c FROM spins WHERE day = (now() AT TIME ZONE 'Africa/Accra')::date`, [], db))!.c);
    // A store only gives prizes its owner has paid for (their own spin budget). Without one, the customer gets "Try again".
    const storeNoBudget = !!(s.customers_only && order.via_store && order.agent_id);
    let prize = storeNoBudget ? (s.prizes.find((p: Prize) => p.kind === 'none') ?? pickPrize(s.prizes)) : pickPrize(s.prizes);
    let product: any = null;
    let value = prize.kind === 'wallet' ? prize.value : 0;
    if (prize.kind === 'free_bundle') {
      product = await one(`SELECT id, price_minor, fee_minor, name FROM products WHERE status = 'live' AND NOT sold_out AND kind = 'data' AND network_code = $1 AND data_mb = $2 ORDER BY price_minor LIMIT 1`, [prize.network ?? 'MTN', prize.data_mb ?? 1024], db);
      value = product ? Number(product.price_minor) + Number(product.fee_minor) : Infinity;
    }
    // Who pays: the store owner (switch on, cash prize, store sale) up to that sale's profit; the platform the rest.
    let agentShare = 0; let chargeMethod: 'profit' | 'ledger' | null = null;
    if (!s.customers_only && s.charge_store && order.via_store && order.agent_id && prize.kind === 'wallet' && Number.isFinite(value)) {
      const credited = await one<{ amt: number }>(`SELECT COALESCE(sum(amount_minor), 0)::bigint AS amt FROM agent_ledger WHERE order_id = $1 AND agent_id = $2 AND type = 'sale_profit'`, [order.id, order.agent_id], db);
      if (Number(credited!.amt) > 0) {
        const bal = Number((await one(`SELECT COALESCE(sum(amount_minor), 0)::bigint AS b FROM agent_ledger WHERE agent_id = $1`, [order.agent_id], db))!.b);
        agentShare = Math.max(0, Math.min(value, Number(credited!.amt), bal)); chargeMethod = 'ledger';
      } else {
        agentShare = Math.max(0, Math.min(value, Number(order.agent_profit_minor))); chargeMethod = 'profit';
      }
    }
    let platformCost = Number.isFinite(value) ? value - agentShare : Infinity;
    let capped = false;
    if (spent + platformCost > s.daily_budget_minor) {
      capped = true;
      const free = s.prizes.filter((p: Prize) => (p.kind === 'none' || p.kind === 'percent_off') && p.weight > 0);
      prize = free.length ? pickPrize(free) : s.prizes.find((p: Prize) => p.kind === 'none')!;
      value = 0; platformCost = 0; agentShare = 0; chargeMethod = null; product = null;
    }
    const guest = !order.user_id;
    const phone = order.contact_phone || order.recipient_phone;
    const days = s.guest_prize_days ?? 30;
    const row = await one(`INSERT INTO spins (user_id, source, order_id, prize_id, prize_label, prize_kind, cost_minor, capped, phone, agent_id, agent_covered_minor, charge_method)
        VALUES ($1,'order',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [order.user_id ?? null, order.id, prize.id, prize.label, prize.kind, platformCost, capped, phone, agentShare ? order.agent_id : null, agentShare, chargeMethod], db);
    const spinId = Number(row!.id);

    if (prize.kind === 'percent_off' || (prize.kind === 'free_bundle' && product)) {
      const code = `SPIN${newCode(6)}`;
      await db.query(`INSERT INTO promo_codes (code, kind, value, max_uses, max_per_customer, expires_at, personal_user_id, personal_phone, source, product_ids, note, spin_id)
          VALUES ($1,'percent',$2,1,1, now() + make_interval(days => $3), $4, $5, 'spin', $6, $7, $8)`,
        [code, prize.kind === 'percent_off' ? Math.min(prize.value, 10000) : 10000, days, order.user_id ?? null, guest ? phone : null,
          prize.kind === 'free_bundle' ? [product.id] : null, `Spin & win on ${order.reference}: ${prize.label}`, spinId]);
    } else if (prize.kind === 'wallet') {
      if (guest) {
        await db.query(`INSERT INTO phone_credits (phone, amount_minor, spin_id, source_order_id, expires_at) VALUES ($1,$2,$3,$4, now() + make_interval(days => $5))`, [phone, value, spinId, order.id, days]);
      } else {
        await creditReward(db, Number(order.user_id), value, `spin:${spinId}`, `Spin & win on ${order.reference}: ${prize.label}`);
      }
      if (agentShare > 0) await chargeStore(db, order, spinId, agentShare, chargeMethod!);
    }
    const sp = (await one('SELECT * FROM spins WHERE id = $1', [spinId], db))!;
    return { result: await presentSpin(sp, db), balanceMinor: order.user_id ? await walletBalance(Number(order.user_id), db) : null };
  });
}

async function chargeStore(db: Queryable, order: any, spinId: number, share: number, method: 'profit' | 'ledger') {
  if (method === 'profit') {
    // Not delivered yet: the sale's profit is lowered, so the owner is credited less on delivery.
    await db.query(`UPDATE orders SET agent_profit_minor = GREATEST(0, agent_profit_minor - $2) WHERE id = $1`, [order.id, share]);
  } else {
    await db.query(`INSERT INTO agent_ledger (agent_id, order_id, type, amount_minor, note, ref) VALUES ($1,$2,'spin_charge',$3,$4,$5) ON CONFLICT DO NOTHING`,
      [order.agent_id, order.id, -share, `Spin prize won on your store (${order.reference})`, `spin:${spinId}`]);
  }
  log.info('spin prize charged to store', { orderId: order.id, spinId, share, method });
}

export const REASON_TEXT: Record<string, string> = {
  off: 'Spin & win is switched off right now.', order_failed: 'This order failed, so it has no spin.', not_paid: 'Spin after your payment is confirmed.',
  below_minimum: 'This order is below the minimum for a spin.', too_old: 'Spins are only for orders paid in the last 14 days.', bulk: 'Bulk orders do not include spins.',
  store_off: 'This store does not run Spin & win.', agent_buyer: 'Spin & win is for customers. Your own customers win when they buy from your store.', daily_limit: 'You have used all your spins for today. Come back tomorrow.',
};

// ---------- Using and voiding guest prizes ----------
/** A live spin credit for any of these phones (oldest first). */
export async function availablePhoneCredits(phones: string[], db?: Queryable) {
  if (!phones.length) return [];
  return q(`SELECT c.*, p.code AS code_label FROM phone_credits c LEFT JOIN promo_codes p ON p.id = c.promo_id
    WHERE c.phone = ANY($1) AND c.status = 'available' AND c.expires_at > now() ORDER BY c.id`, [phones], db);
}
export async function reservePhoneCredit(db: Queryable, creditId: number, orderId: number) {
  const r = await db.query(`UPDATE phone_credits SET status = 'reserved', used_order_id = $2 WHERE id = $1 AND status = 'available' AND expires_at > now()`, [creditId, orderId]);
  if (!r.rowCount) throw new HttpError(409, 'Your spin credit was just used on another order. Please try again.', 'credit_used');
}
export async function phoneCreditDelivered(db: Queryable, orderId: number) {
  await db.query(`UPDATE phone_credits SET status = 'used', used_at = COALESCE(used_at, now()) WHERE used_order_id = $1 AND status = 'reserved'`, [orderId]);
}
/** An order that used a credit expired unpaid, failed or was refunded: the credit is usable again (if not expired). */
export async function releasePhoneCredit(db: Queryable, orderId: number) {
  await db.query(`UPDATE phone_credits SET status = CASE WHEN expires_at > now() THEN 'available' ELSE 'expired' END, used_order_id = NULL, used_at = NULL WHERE used_order_id = $1 AND status IN ('reserved','used')`, [orderId]);
}

/**
 * The order that WON the spin failed or was refunded: its unused prize is voided (credit, code, or the wallet credit
 * taken back as far as the balance allows), and any charge to the store owner is given back.
 */
export async function voidSpinFromOrder(db: Queryable, order: any) {
  const sp = await one('SELECT * FROM spins WHERE order_id = $1', [order.id], db);
  if (!sp) return;
  let voided = false;
  const c = await db.query(`UPDATE phone_credits SET status = 'void' WHERE spin_id = $1 AND status = 'available' RETURNING id`, [sp.id]);
  if (c.rowCount) voided = true;
  const p = await db.query(`UPDATE promo_codes SET active = false WHERE spin_id = $1 AND active AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.platform_promo_id = promo_codes.id AND o.status IN ('paid','queued','processing','needs_review','successful')) RETURNING id`, [sp.id]);
  if (p.rowCount) voided = true;
  if (sp.user_id && sp.prize_kind === 'wallet') {
    const amount = Number(sp.cost_minor) + Number(sp.agent_covered_minor);
    if (amount > 0) { await reverseReward(db, Number(sp.user_id), amount, `spin-void:${sp.id}`, `Spin prize from ${order.reference} taken back: the order was refunded`); voided = true; }
  }
  if (voided && Number(sp.agent_covered_minor) > 0 && sp.charge_method === 'ledger') {
    await db.query(`INSERT INTO agent_ledger (agent_id, order_id, type, amount_minor, note, ref) VALUES ($1,$2,'spin_charge',$3,$4,$5) ON CONFLICT DO NOTHING`,
      [sp.agent_id, order.id, Number(sp.agent_covered_minor), `Spin prize charge returned: ${order.reference} was refunded`, `spin-back:${sp.id}`]);
  }
}

export async function spinLogForAdmin(limit = 100) {
  return q(`SELECT s.id, s.created_at, s.prize_label, s.prize_kind, s.cost_minor, s.agent_covered_minor, s.capped, s.user_id, s.phone, o.reference, u.full_name, ag.store_name,
      pc.status AS credit_status, pr.code, pr.active AS code_active
    FROM spins s LEFT JOIN orders o ON o.id = s.order_id LEFT JOIN users u ON u.id = s.user_id LEFT JOIN agents ag ON ag.id = s.agent_id
      LEFT JOIN phone_credits pc ON pc.spin_id = s.id LEFT JOIN promo_codes pr ON pr.spin_id = s.id OR pr.id = s.promo_code_id
    ORDER BY s.id DESC LIMIT $1`, [limit]);
}


// ---------- Owner-funded spin (an agent's or the admin's own wheel, with a budget and their own prizes) ----------
export type PromoPrize = { id: string; label: string; kind: 'free_bundle' | 'none'; network?: string; data_mb?: number; weight: number };

export async function promoForOrder(order: any, db?: Queryable) {
  if (order.free_code_id || order.bulk_batch_id || (await one('SELECT 1 FROM payments WHERE order_id = $1 AND group_id IS NOT NULL LIMIT 1', [order.id], db))) return null;
  const owner = order.via_store && order.agent_id ? Number(order.agent_id) : order.via_store ? null : null;
  if (!order.via_store && order.agent_id) return null;
  return one<any>(`SELECT * FROM spin_promos WHERE active AND spent_minor < budget_minor AND owner_agent_id IS NOT DISTINCT FROM $1`, [owner], db);
}
export function promoPrizes(promo: any): PromoPrize[] {
  const list = (promo.prizes as PromoPrize[]).map((p) => ({ ...p, kind: 'free_bundle' as const }));
  return [...list, { id: 'none', label: 'Try again', kind: 'none', weight: Number(promo.try_again_weight ?? 50) }];
}

async function promoSpin(db: Queryable, order: any, promo: any) {
  await db.query('SELECT id FROM spin_promos WHERE id = $1 FOR UPDATE', [promo.id]);
  const fresh = (await one<any>('SELECT * FROM spin_promos WHERE id = $1', [promo.id], db))!;
  let prize = pickPrize(promoPrizes(fresh) as any) as PromoPrize;
  let code: string | null = null; let cost = 0;
  if (prize.kind === 'free_bundle') {
    const cands = await q<any>(`SELECT id, price_minor, fee_minor FROM products WHERE status = 'live' AND NOT sold_out AND kind = 'data' AND network_code = $1 AND data_mb = $2 ORDER BY price_minor, id`, [prize.network ?? 'MTN', prize.data_mb ?? 1024], db);
    const owner = (fresh.owner_agent_id ? await one<AgentRow>('SELECT * FROM agents WHERE id = $1', [fresh.owner_agent_id], db) : null) ?? null;
    let product: any = null; let unit = Infinity;
    if (owner) {
      const prices = await storePrices(owner);
      for (const c of cands) { const pr = prices.find((x) => x.productId === Number(c.id)); if (pr && pr.costMinor < unit) { product = c; unit = pr.costMinor; } }
    } else if (cands[0]) { product = cands[0]; unit = Number(cands[0].price_minor) + Number(cands[0].fee_minor); }
    if (!product || !Number.isFinite(unit) || Number(fresh.spent_minor) + unit > Number(fresh.budget_minor)) prize = { id: 'none', label: 'Try again', kind: 'none', weight: 0 };
    else {
      const ownerUser = owner ? Number(owner.user_id) : Number(fresh.created_by);
      try {
        const gen = await generateCodes({ ctx: { user: { id: ownerUser }, ip: order.client_ip }, owner, productId: Number(product.id), qty: 1, expiresMinutes: 10080, payFrom: fresh.pay_from === 'profit' ? 'profit' : 'wallet', skipMin: true });
        code = gen.codes[0]; cost = gen.unitMinor; // counts against the budget on the admin's wheel too, so it stops when the budget is used up
      } catch (e: any) {
        if (e?.status !== 409) throw e;
        prize = { id: 'none', label: 'Try again', kind: 'none', weight: 0 }; // the owner's balance is too low: no prize this time
      }
    }
  }
  const fc = code ? await one<any>('SELECT id FROM free_codes WHERE code = $1', [code], db) : null;
  const phone = order.contact_phone || order.recipient_phone;
  const row = await one(`INSERT INTO spins (user_id, source, order_id, prize_id, prize_label, prize_kind, cost_minor, capped, phone, agent_id, promo_id, free_code_id)
      VALUES ($1,'order',$2,$3,$4,$5,0,false,$6,$7,$8,$9) RETURNING *`, [order.user_id ?? null, order.id, prize.id, prize.label, prize.kind, phone, fresh.owner_agent_id, fresh.id, fc?.id ?? null], db);
  if (cost > 0) await db.query('UPDATE spin_promos SET spent_minor = spent_minor + $2 WHERE id = $1', [fresh.id, cost]);
  return { result: await presentSpin(row, db), balanceMinor: order.user_id ? await walletBalance(Number(order.user_id), db) : null };
}

export async function promoOverview(ownerAgentId: number | null) {
  const cur = await one<any>(`SELECT * FROM spin_promos WHERE active AND owner_agent_id IS NOT DISTINCT FROM $1`, [ownerAgentId]);
  const past = await q(`SELECT id, budget_minor, spent_minor, pay_from, created_at, stopped_at, active, (SELECT count(*)::int FROM spins s WHERE s.promo_id = spin_promos.id AND s.prize_kind = 'free_bundle') AS wins, (SELECT count(*)::int FROM spins s WHERE s.promo_id = spin_promos.id) AS spins FROM spin_promos WHERE owner_agent_id IS NOT DISTINCT FROM $1 ORDER BY id DESC LIMIT 20`, [ownerAgentId]);
  const view = (p: any) => ({ id: Number(p.id), budgetMinor: Number(p.budget_minor), spentMinor: Number(p.spent_minor), payFrom: p.pay_from, active: p.active, wins: p.wins, spins: p.spins, createdAt: p.created_at });
  return { current: cur ? { ...view({ ...cur, wins: 0, spins: 0 }), prizes: cur.prizes, tryAgainWeight: cur.try_again_weight } : null, history: past.map(view) };
}

export async function startPromo(userId: number, ownerAgentId: number | null, input: { budgetMinor: number; payFrom: 'wallet' | 'profit' | 'platform'; prizes: { network: string; gb: number; weight: number }[]; tryAgainWeight: number }) {
  await assertOffer('spin');
  if (!input.prizes.length) throw new HttpError(400, 'Add at least one prize', 'no_prizes');
  const prizes: PromoPrize[] = [];
  for (const [i, p] of input.prizes.entries()) {
    const prod = await one(`SELECT 1 FROM products WHERE status = 'live' AND NOT sold_out AND kind = 'data' AND network_code = $1 AND data_mb = $2`, [p.network, Math.round(p.gb * 1024)]);
    if (!prod) throw new HttpError(400, `${p.gb}GB ${p.network} is not a bundle we sell`, 'bad_prize');
    prizes.push({ id: `p${i}`, label: `${p.gb}GB ${p.network}`, kind: 'free_bundle', network: p.network, data_mb: Math.round(p.gb * 1024), weight: p.weight });
  }
  await tx(async (db) => {
    await db.query(`UPDATE spin_promos SET active = false, stopped_at = now() WHERE active AND owner_agent_id IS NOT DISTINCT FROM $1`, [ownerAgentId]);
    await db.query(`INSERT INTO spin_promos (owner_agent_id, created_by, budget_minor, pay_from, prizes, try_again_weight) VALUES ($1,$2,$3,$4,$5,$6)`, [ownerAgentId, userId, input.budgetMinor, ownerAgentId ? input.payFrom : 'platform', JSON.stringify(prizes), input.tryAgainWeight]);
  });
}
export async function stopPromo(ownerAgentId: number | null) {
  await q(`UPDATE spin_promos SET active = false, stopped_at = now() WHERE active AND owner_agent_id IS NOT DISTINCT FROM $1`, [ownerAgentId]);
}
