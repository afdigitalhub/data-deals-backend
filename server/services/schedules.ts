// Scheduled orders. At the chosen time the bundle is bought from the customer's wallet with the same rules as any order.
// No money, or the number is busy: two more tries (after 1 hour and 3 hours), then that one is missed and the customer is told. Never a debt.
import { one, q, tx } from '../db/pool.js';
import { log } from '../lib/log.js';
import { formatGhs } from '../lib/util.js';
import { HttpError, conflict, notFound, type Ctx } from '../http/core.js';
import { audit } from './audit.js';
import { checkCart, startBulk } from './bulk.js';
import { enqueue, registerJob } from './jobs.js';
import { notify } from './notify.js';
import { queueUserPush } from './push.js';
import { walletBalance } from './wallet.js';

export type Repeat = 'once' | 'daily' | 'weekly' | 'monthly';
const HOUR = 3_600_000; const RETRY = [1 * HOUR, 3 * HOUR]; const MAX_ACTIVE = 20; const PAUSE_AFTER = 3;
/** The next time after this one. Ghana has no clock change, so the hour never moves. The 31st becomes the last day of a shorter month. */
export function nextTime(from: Date, repeat: Repeat, monthDay: number): Date | null {
  if (repeat === 'once') return null;
  if (repeat === 'daily') return new Date(from.getTime() + 24 * HOUR);
  if (repeat === 'weekly') return new Date(from.getTime() + 7 * 24 * HOUR);
  const y = from.getUTCFullYear(); const m = from.getUTCMonth() + 1; const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(monthDay, last), from.getUTCHours(), from.getUTCMinutes()));
}
const when = (d: Date | string) => new Date(d).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
const NET: Record<string, string> = { MTN: 'MTN', AT: 'AirtelTigo', TELECEL: 'Telecel' };

async function plan(s: { id: number; next_at: Date | string }) {
  const due = new Date(s.next_at); const now = Date.now();
  await enqueue('schedule_run', { id: Number(s.id), due: due.toISOString() }, { uniqueKey: `sched:${s.id}:${due.getTime()}`, delayMs: Math.max(0, due.getTime() - now) });
  const ahead = due.getTime() - now; const early = ahead > 25 * HOUR ? 24 * HOUR : ahead > 3 * HOUR ? 2 * HOUR : 0;
  if (early) await enqueue('schedule_remind', { id: Number(s.id), due: due.toISOString() }, { uniqueKey: `schedr:${s.id}:${due.getTime()}`, delayMs: ahead - early });
}
async function userCtx(id: number): Promise<Ctx | null> {
  const u = await one<any>(`SELECT id, email, full_name, phone, role, status FROM users WHERE id = $1`, [id]);
  return u && u.status === 'active' ? ({ user: { ...u, id: Number(u.id) }, ip: 'schedule' } as unknown as Ctx) : null;
}
const tell = async (userId: number, title: string, body: string) => { await notify({ userId, type: 'schedule', title, body }); await queueUserPush([userId], { title, body: body.slice(0, 160), url: '/account/schedules', tag: 'schedule' }, `sched-push:${userId}:${Date.now()}`).catch(() => {}); };
const read = (id: number) => one<any>(`SELECT s.*, p.network_code, p.name AS bundle FROM schedules s JOIN products p ON p.id = s.product_id WHERE s.id = $1`, [id]);

export interface ScheduleInput { productId: number; phone: string; repeat: Repeat; at: string; times: number | null; anyPrice: boolean }
function startAt(iso: string): Date {
  const d = new Date(iso); const now = Date.now();
  if (Number.isNaN(d.getTime())) throw new HttpError(400, 'Choose a date and a time', 'bad_time');
  if (d.getTime() < now + 5 * 60_000) throw new HttpError(400, 'Choose a time at least 5 minutes from now', 'too_soon');
  if (d.getTime() > now + 366 * 24 * HOUR) throw new HttpError(400, 'Choose a date within one year', 'too_far');
  return d;
}
/** Checks the bundle, the number and today's price. A number that is busy right now is fine: the order is for later. */
async function price(userId: number, b: ScheduleInput) {
  const c = await userCtx(userId); if (!c) throw conflict('This account is restricted.');
  const l = (await checkCart(c, [{ productId: b.productId, phone: b.phone }])).lines[0]!;
  if (l.priceMinor === null) throw new HttpError(400, l.error || 'This bundle is not on sale right now', 'not_on_sale');
  if (!l.phone) throw new HttpError(400, 'Enter a Ghana mobile number with 10 digits', 'bad_phone', { phone: 'Enter a Ghana mobile number with 10 digits' });
  return { phone: l.phone, priceMinor: l.priceMinor };
}
export async function createSchedule(ctx: Ctx, userId: number, b: ScheduleInput) {
  const at = startAt(b.at); const p = await price(userId, b);
  const row = await tx(async (db) => {
    await one('SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE', [userId], db);
    const n = await one<{ n: number }>(`SELECT count(*)::int AS n FROM schedules WHERE user_id = $1 AND status IN ('active','paused')`, [userId], db);
    if (n!.n >= MAX_ACTIVE) throw conflict(`Up to ${MAX_ACTIVE} scheduled orders at a time. Cancel one first.`, 'too_many');
    if (await one(`SELECT 1 FROM schedules WHERE user_id = $1 AND phone = $2 AND product_id = $3 AND next_at = $4 AND status = 'active'`, [userId, p.phone, b.productId, at], db)) throw conflict('You already have this one at the same time.', 'same_schedule');
    const s = await one<any>(`INSERT INTO schedules (user_id, product_id, phone, repeat, month_day, next_at, times_left, price_minor, any_price, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [userId, b.productId, p.phone, b.repeat, at.getUTCDate(), at, b.repeat === 'once' ? 1 : b.times, p.priceMinor, b.anyPrice, ctx.user!.id], db);
    if (ctx.user!.id !== userId) await audit(ctx, 'schedule.create', 'user', userId, null, s, db);
    return s;
  });
  await plan(row);
  if (ctx.user!.id !== userId) { const s = await read(row.id); await tell(userId, 'An order was scheduled for you', `${NET[s.network_code]} ${s.bundle} to ${s.phone}, ${when(s.next_at)}, for ${formatGhs(p.priceMinor)} from your wallet. You can cancel it in Scheduled orders.`); }
  return Number(row.id);
}
async function mine(id: number, userId: number | null) { const s = await read(id); if (!s || (userId !== null && Number(s.user_id) !== userId)) throw notFound('Scheduled order not found'); return s; }
export async function changeSchedule(ctx: Ctx, id: number, userId: number | null, b: ScheduleInput) {
  const s = await mine(id, userId); if (!['active', 'paused'].includes(s.status)) throw conflict('This one is finished. Make a new one.');
  const at = startAt(b.at); const p = await price(Number(s.user_id), b);
  const [r] = await q<any>(`UPDATE schedules SET product_id = $2, phone = $3, repeat = $4, month_day = $5, next_at = $6, times_left = $7, price_minor = $8, any_price = $9, status = 'active', why = NULL, tries = 0, retry_at = NULL, missed = 0, updated_at = now()
      WHERE id = $1 AND (busy_at IS NULL OR busy_at < now() - interval '2 minutes') RETURNING *`, [id, b.productId, p.phone, b.repeat, at.getUTCDate(), at, b.repeat === 'once' ? 1 : b.times, p.priceMinor, b.anyPrice]);
  if (!r) throw conflict('This one is being sent right now. Try again in a minute.', 'busy');
  await plan(r);
  if (userId === null) { await audit(ctx, 'schedule.change', 'user', Number(s.user_id), s, r); await tell(Number(s.user_id), 'Your scheduled order was changed', `It is now set for ${when(r.next_at)} to ${r.phone}. Open Scheduled orders to see it.`); }
}
export async function stopSchedule(ctx: Ctx, id: number, userId: number | null) {
  const s = await mine(id, userId);
  const [r] = await q<any>(`UPDATE schedules SET status = 'cancelled', updated_at = now() WHERE id = $1 AND status IN ('active','paused') AND (busy_at IS NULL OR busy_at < now() - interval '2 minutes') RETURNING *`, [id]);
  if (!r) throw conflict(['active', 'paused'].includes(s.status) ? 'This one is being sent right now.' : 'This one is already finished.', 'busy');
  if (userId === null) { await audit(ctx, 'schedule.cancel', 'user', Number(s.user_id), s, r); await tell(Number(s.user_id), 'Your scheduled order was cancelled', `${NET[s.network_code]} ${s.bundle} to ${s.phone} will not be sent. Nothing was taken from your wallet.`); }
}

/** Ends one turn: writes what happened and moves to the next time. Times that passed while the site was off are not sent late in a row. */
async function finish(s: any, due: Date, result: 'sent' | 'missed', orderRef: string | null, note: string | null) {
  const missed = result === 'missed' ? Number(s.missed) + 1 : 0; let next = nextTime(due, s.repeat, s.month_day);
  while (next && next.getTime() < Date.now()) next = nextTime(next, s.repeat, s.month_day);
  const left = s.times_left === null ? null : Math.max(0, Number(s.times_left) - 1); const over = !next || left === 0; const pause = !over && missed >= PAUSE_AFTER;
  const [r] = await tx(async (db) => {
    await db.query(`INSERT INTO schedule_runs (schedule_id, due_at, result, order_ref, note) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`, [s.id, due, result, orderRef, note]);
    return q<any>(`UPDATE schedules SET next_at = $2, times_left = $3, status = $4, why = $5, tries = 0, retry_at = NULL, busy_at = NULL, missed = $6, updated_at = now() WHERE id = $1 AND status = 'active' RETURNING *`,
      [s.id, next ?? due, left, over ? 'done' : pause ? 'paused' : 'active', result === 'missed' ? note : null, missed], db);
  });
  if (r && r.status === 'active') await plan(r);
  return { next: r?.status === 'active' ? (next as Date) : null, paused: pause };
}
export async function runSchedule(id: number, dueIso: string) {
  const due = new Date(dueIso);
  const [c] = await q<any>(`UPDATE schedules SET busy_at = now() WHERE id = $1 AND status = 'active' AND next_at = $2 AND (retry_at IS NULL OR retry_at <= now() + interval '5 seconds') AND (busy_at IS NULL OR busy_at < now() - interval '2 minutes') RETURNING id`, [id, due]);
  if (!c || due.getTime() > Date.now() + 5_000) { if (c) await q('UPDATE schedules SET busy_at = NULL WHERE id = $1', [id]); return; }
  const s = await read(id); const what = `${NET[s.network_code]} ${s.bundle} to ${s.phone}`; const user = Number(s.user_id); let why = ''; let again = true;
  try {
    // The site stopped between paying and writing it down: the order exists, so it is only written down now.
    const was = await one<any>(`SELECT order_refs FROM bulk_batches WHERE kind = 'schedule' AND status = 'placed' AND idempotency_key LIKE $1`, [`sched-${id}-${due.getTime()}-%`]);
    if (was) { await finish(s, due, 'sent', was.order_refs?.[0] ?? null, null); return; }
    const ctx = await userCtx(user); if (!ctx) { again = false; throw new HttpError(403, 'The account is restricted.'); }
    const l = (await checkCart(ctx, [{ productId: Number(s.product_id), phone: s.phone }])).lines[0]!;
    if (l.error) throw new HttpError(409, l.error);
    if (l.priceMinor! > Number(s.price_minor) && !s.any_price) { again = false; throw new HttpError(409, `The price went up from ${formatGhs(Number(s.price_minor))} to ${formatGhs(l.priceMinor!)}. Open Scheduled orders and save it again to accept the new price.`); }
    const have = await walletBalance(user); if (have < l.priceMinor!) throw new HttpError(409, `Your wallet has ${formatGhs(have)} and this needs ${formatGhs(l.priceMinor!)}.`);
    const b = await startBulk(ctx, { text: '', network: null, items: [{ productId: Number(s.product_id), phone: s.phone }], kind: 'schedule', pay: 'wallet', expectedTotalMinor: l.priceMinor!, idempotencyKey: `sched-${id}-${due.getTime()}-${s.tries}` });
    if (b.status !== 'placed') throw new HttpError(409, b.error || 'It could not be sent.');
    const f = await finish(s, due, 'sent', b.orders[0] ?? null, null);
    await tell(user, 'Your scheduled data is on its way', `${what} for ${formatGhs(l.priceMinor!)} from your wallet. Order ${b.orders[0]}.${f.next ? ` Next: ${when(f.next)}.` : ''}`);
    return;
  } catch (e) {
    if (!(e instanceof HttpError)) { log.error('scheduled order failed', { id, err: e }); why = 'We had a short problem.'; } else why = e.message;
  }
  const n = Number(s.tries);
  if (again && n < RETRY.length) {
    const at = new Date(Date.now() + RETRY[n]!);
    await q('UPDATE schedules SET tries = tries + 1, retry_at = $2, why = $3, busy_at = NULL WHERE id = $1', [id, at, why]);
    await enqueue('schedule_run', { id, due: due.toISOString() }, { uniqueKey: `sched:${id}:${due.getTime()}:${n + 1}`, delayMs: RETRY[n] });
    if (n === 0) await tell(user, 'Your scheduled data was not sent yet', `${what}: ${why} We try again at ${when(at).slice(-5)}.`);
    return;
  }
  const f = await finish(s, due, 'missed', null, why);
  await tell(user, 'A scheduled order was missed', `${what}: ${why} Nothing was taken from your wallet.${f.paused ? ' It is paused because it was missed 3 times. Open Scheduled orders to start it again.' : f.next ? ` Next: ${when(f.next)}.` : ''}`);
}
export async function remindSchedule(id: number, dueIso: string) {
  const s = await read(id); if (!s || s.status !== 'active' || new Date(s.next_at).getTime() !== new Date(dueIso).getTime()) return;
  const have = await walletBalance(Number(s.user_id)); const need = Number(s.price_minor);
  await tell(Number(s.user_id), have < need ? 'Add money for your scheduled data' : 'Your scheduled data goes out soon', `${NET[s.network_code]} ${s.bundle} to ${s.phone}, ${when(s.next_at)}, ${formatGhs(need)}. ${have < need ? `Your wallet has ${formatGhs(have)}. Please add ${formatGhs(need - have)} before then.` : 'Your wallet has enough.'}`);
}
registerJob('schedule_run', async (p) => runSchedule(Number(p.id), String(p.due)));
registerJob('schedule_remind', async (p) => remindSchedule(Number(p.id), String(p.due)));
/** Safety net: a time that passed without its job (a restart, for example) is picked up. */
export async function sweepSchedules() {
  for (const s of await q<any>(`SELECT id, next_at FROM schedules WHERE status = 'active' AND next_at < now() - interval '6 minutes' AND (retry_at IS NULL OR retry_at < now() - interval '6 minutes') LIMIT 50`)) await runSchedule(Number(s.id), new Date(s.next_at).toISOString());
}

export async function listSchedules(userId: number | null, status: 'open' | 'all' = 'all', limit = 100) {
  const rows = await q<any>(`SELECT s.*, p.network_code, p.name AS bundle, p.data_mb, u.full_name, u.phone AS user_phone, c.full_name AS by_name, (SELECT COALESCE(sum(amount_minor), 0) FROM wallet_ledger w WHERE w.user_id = s.user_id)::bigint AS wallet,
      (SELECT json_agg(x) FROM (SELECT due_at, result, order_ref, note FROM schedule_runs r WHERE r.schedule_id = s.id ORDER BY due_at DESC LIMIT 5) x) AS runs
    FROM schedules s JOIN products p ON p.id = s.product_id JOIN users u ON u.id = s.user_id LEFT JOIN users c ON c.id = s.created_by AND c.id <> s.user_id
    WHERE ($1::bigint IS NULL OR s.user_id = $1) AND ($2 OR s.status IN ('active','paused')) ORDER BY (s.status = 'active') DESC, (s.status = 'paused') DESC, CASE WHEN s.status = 'active' THEN s.next_at END, s.id DESC LIMIT $3`, [userId, status === 'all', limit]);
  return rows.map((s) => ({ id: Number(s.id), productId: Number(s.product_id), network: s.network_code, bundle: s.bundle, dataMb: s.data_mb, phone: s.phone, repeat: s.repeat, nextAt: s.next_at, retryAt: s.retry_at, timesLeft: s.times_left, priceMinor: Number(s.price_minor), anyPrice: s.any_price, status: s.status, why: s.why,
    runs: (s.runs ?? []).map((r: any) => ({ dueAt: r.due_at, result: r.result, orderRef: r.order_ref, note: r.note })), byAdmin: !!s.by_name, ...(userId === null ? { userId: Number(s.user_id), customer: s.full_name, customerPhone: s.user_phone, walletMinor: Number(s.wallet) } : {}) }));
}
