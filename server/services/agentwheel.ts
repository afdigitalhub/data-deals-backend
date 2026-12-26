import { assertOffer, offerClosed } from './offers.js';
import { randomInt } from 'node:crypto';
import { one, q, tx, type Queryable } from '../db/pool.js';
import { conflict } from '../http/core.js';
import { getSetting } from './settings.js';
import { generateCodes } from './freecodes.js';
import { prizeClaim } from './orderspin.js';
import type { AgentRow } from './agents.js';

/**
 * The admin's reward wheel for the people who sell: every N delivered orders on their own store give 1 or 2 spins.
 * The admin sets who it is for, N, the chance to win, the prize and a budget for each week (Monday to Sunday, Ghana time).
 * A spin is only used while a prize can really be won: when the week's budget is finished, spins wait for the next week.
 */
const cfg = async () => ({ enabled: false, who: 'both', orders: 5, spins: 1, win_percent: 10, prize_gb: 1, weekly_budget_minor: 5000, counts_from: null as string | null, ...((await getSetting('agent_wheel').catch(() => null)) ?? {}) });
const label = (gb: number) => `${gb}GB MTN`;
const WEEK = `date_trunc('week', now() AT TIME ZONE 'Africa/Accra') AT TIME ZONE 'Africa/Accra'`;

async function prizeProduct(gb: number, db?: Queryable) {
  const p = await one<any>(`SELECT id, price_minor, fee_minor FROM products WHERE kind = 'data' AND status = 'live' AND NOT sold_out AND network_code = 'MTN' AND data_mb = $1 ORDER BY price_minor, id LIMIT 1`, [gb * 1024], db);
  return p ? { id: Number(p.id), costMinor: Number(p.price_minor) + Number(p.fee_minor) } : null;
}
/** What the prizes won this week cost, at the normal price of the bundle. */
async function weekSpent(db?: Queryable) {
  const r = await one<any>(`SELECT count(*)::int AS spins, count(b.id)::int AS wins, COALESCE(sum(b.cost_each_minor), 0)::bigint AS spent FROM spins s LEFT JOIN free_codes c ON c.id = s.free_code_id LEFT JOIN free_batches b ON b.id = c.batch_id WHERE s.source = 'agent' AND s.created_at >= ${WEEK}`, [], db);
  return { spins: Number(r!.spins), wins: Number(r!.wins), spentMinor: Number(r!.spent) };
}
const isFor = (who: string, a: any) => who === 'both' || (who === 'sub_agents') === !!a.parent_agent_id;

async function allowance(a: any, c: any, db?: Queryable) {
  const r = await one<any>(`SELECT (SELECT count(*)::int FROM orders WHERE agent_id = $1 AND via_store AND status = 'successful' AND free_code_id IS NULL AND NOT is_test AND delivered_at >= $2::timestamptz) AS n,
      (SELECT count(*)::int FROM spins WHERE agent_id = $1 AND source = 'agent' AND created_at >= $2::timestamptz) AS used`, [a.id, c.counts_from], db);
  const n = Number(r!.n); const available = Math.max(0, Math.floor(n / c.orders) * c.spins - Number(r!.used));
  return { delivered: n, have: n % c.orders, need: c.orders - (n % c.orders), available };
}

/** What an agent sees on the dashboard. Null when the wheel is off or not for them. */
export async function agentWheel(a: AgentRow) {
  const c = await cfg();
  const recent = await q<any>(`SELECT id, phone, order_id, free_code_id, prize_label, prize_kind, created_at FROM spins WHERE agent_id = $1 AND source = 'agent' ORDER BY id DESC LIMIT 6`, [a.id]);
  const list = await Promise.all(recent.map(async (x) => ({ id: Number(x.id), label: x.prize_label, won: x.prize_kind !== 'none', at: x.created_at, claim: await prizeClaim(x) })));
  if (await offerClosed('spin') || !c.enabled || !c.counts_from || !isFor(c.who, a) || a.status !== 'active') return list.some((x) => x.claim?.state === 'ready') ? { on: false, recent: list.filter((x) => x.won) } : null;
  const [al, p, w] = await Promise.all([allowance(a, c), prizeProduct(c.prize_gb), weekSpent()]);
  return { on: true, orders: c.orders, spins: c.spins, winPercent: c.win_percent, prize: label(c.prize_gb), ...al, open: !!p && w.spentMinor + p.costMinor <= c.weekly_budget_minor, recent: list };
}

export async function spinAgentWheel(ctx: any, a: AgentRow) {
  await assertOffer('spin');
  return tx(async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(730159)'); // one spin at a time, so the budget can never be passed
    const c = await cfg();
    if (!c.enabled || !c.counts_from || !isFor(c.who, a) || a.status !== 'active') throw conflict('The reward wheel is not open for you right now', 'wheel_off');
    if ((await allowance(a, c, db)).available < 1) throw conflict(`Every ${c.orders} delivered orders on your store give you ${c.spins === 1 ? 'a spin' : `${c.spins} spins`}. Keep selling.`, 'no_spins');
    const p = await prizeProduct(c.prize_gb, db);
    if (!p || (await weekSpent(db)).spentMinor + p.costMinor > c.weekly_budget_minor) throw conflict('This week’s prizes are finished. Your spins are kept for you.', 'budget_used');
    const won = randomInt(100) < c.win_percent;
    let codeId: number | null = null;
    if (won) {
      const owner = await one<any>(`SELECT id FROM users WHERE role = 'owner' AND status = 'active' ORDER BY id LIMIT 1`, [], db);
      const gen = await generateCodes({ ctx: { user: { id: Number(owner?.id ?? ctx.user.id) }, ip: ctx.ip }, owner: null, productId: p.id, qty: 1, expiresMinutes: 10080, payFrom: 'wallet', skipMin: true });
      codeId = Number((await one<any>('SELECT id FROM free_codes WHERE code = $1', [gen.codes[0]]))!.id);
    }
    const phone = (await one<any>('SELECT phone FROM users WHERE id = $1', [ctx.user.id], db))?.phone ?? null;
    const row = await one<any>(`INSERT INTO spins (user_id, source, prize_id, prize_label, prize_kind, cost_minor, capped, phone, agent_id, free_code_id) VALUES ($1,'agent',$2,$3,$4,0,false,$5,$6,$7) RETURNING *`,
      [ctx.user.id, won ? 'win' : 'none', won ? label(c.prize_gb) : 'Try again', won ? 'free_bundle' : 'none', phone, a.id, codeId], db);
    return { won, label: row.prize_label, id: Number(row.id), claim: codeId ? { state: 'ready', network: 'MTN', expiresAt: new Date(Date.now() + 10080 * 60_000).toISOString(), phone: phone ? `${phone.slice(0, 3)}••••${phone.slice(-3)}` : null, order: null } : null };
  });
}

/** Switching on, or changing the orders or the spins, starts the count again from now. */
export async function nextWheelSettings(b: any) {
  const c = await cfg();
  const again = b.enabled && (!c.enabled || !c.counts_from || c.orders !== b.orders || c.spins !== b.spins);
  return { ...b, counts_from: again ? new Date().toISOString() : c.counts_from };
}
export async function adminWheel() {
  const c = await cfg(); const [w, one1, two] = await Promise.all([weekSpent(), prizeProduct(1), prizeProduct(2)]);
  const cost: Record<number, number | null> = { 1: one1?.costMinor ?? null, 2: two?.costMinor ?? null };
  return { settings: c, week: w, prizeCostMinor: cost };
}
