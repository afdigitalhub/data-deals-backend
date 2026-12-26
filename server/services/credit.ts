// Pay later, only for customers the owner approved one by one. A credit purchase puts the amount in the wallet and pays the order from it in the same moment,
// so orders, refunds and records work as always. What is owed is a ledger nobody can edit. Late means no more credit until it is paid.
import { config } from '../config.js';
import { one, q, tx, type Queryable } from '../db/pool.js';
import { formatGhs } from '../lib/util.js';
import { HttpError, conflict, notFound, type Ctx } from '../http/core.js';
import { audit } from './audit.js';
import { alertAdmins, notify } from './notify.js';
import { queueUserPush } from './push.js';
import { getSetting, putSetting } from './settings.js';
import { insufficient, lockWallet, startDeposit } from './wallet.js';

const DAY = 86_400_000; const date = (d: Date | string) => new Date(d).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
export const payLaterOn = async () => !!(await getSetting('pay_later'))?.enabled;
export interface Debt { owedMinor: number; lateMinor: number; dueAt: string | null; lateSince: string | null }
/** Payments cover the oldest purchase first. What is not covered yet gives the next due date, and what is past its date is late. */
export async function debtOf(userId: number, db?: Queryable): Promise<Debt> {
  const rows = await q<any>('SELECT type, amount_minor, due_at FROM credit_ledger WHERE user_id = $1 ORDER BY due_at NULLS LAST, id', [userId], db); let paid = -rows.filter((r) => r.type !== 'use').reduce((a, r) => a + Number(r.amount_minor), 0); let owed = 0; let late = 0; let due: Date | null = null;
  for (const r of rows.filter((x) => x.type === 'use')) { const m = Number(r.amount_minor); const open = Math.max(0, m - paid); paid = Math.max(0, paid - m); if (!open) continue; owed += open; due ??= new Date(r.due_at); if (new Date(r.due_at).getTime() < Date.now()) late += open; }
  return { owedMinor: owed, lateMinor: late, dueAt: due ? due.toISOString() : null, lateSince: late && due ? due.toISOString() : null };
}
export async function creditView(userId: number) {
  const a = await one<any>('SELECT * FROM credit_accounts WHERE user_id = $1', [userId]); if (!a) return null; const d = await debtOf(userId); const on = await payLaterOn(); if (!on && !d.owedMinor) return null;
  const free = Math.max(0, Number(a.limit_minor) - d.owedMinor); const canUse = on && a.status === 'active' && !d.lateMinor;
  const rows = await q<any>(`SELECT l.type, l.amount_minor, l.due_at, l.note, l.created_at, o.reference FROM credit_ledger l LEFT JOIN orders o ON o.id = l.order_id WHERE l.user_id = $1 ORDER BY l.id DESC LIMIT 30`, [userId]);
  return { limitMinor: Number(a.limit_minor), days: a.days, canUse, availableMinor: canUse ? free : 0, stopped: a.status !== 'active' || !on, ...d, rows: rows.map((r) => ({ type: r.type, amountMinor: Number(r.amount_minor), dueAt: r.due_at, note: r.note, at: r.created_at, orderRef: r.reference })) };
}
/** Inside the order's own transaction: checks the limit with the account locked, then lends exactly the order's amount. */
export async function drawCredit(db: Queryable, userId: number, orderId: number, amountMinor: number, reference: string) {
  if (!(await payLaterOn())) throw new HttpError(403, 'Pay later is not available.', 'credit_off');
  const a = await one<any>('SELECT * FROM credit_accounts WHERE user_id = $1 FOR UPDATE', [userId], db); if (!a || a.status !== 'active') throw new HttpError(403, 'Pay later is not open on your account.', 'credit_off');
  const d = await debtOf(userId, db); if (d.lateMinor) throw new HttpError(409, `${formatGhs(d.lateMinor)} was due on ${date(d.lateSince!)}. Pay it first, then you can use pay later again.`, 'credit_late');
  const free = Number(a.limit_minor) - d.owedMinor; if (amountMinor > free) throw new HttpError(409, `You can still use ${formatGhs(Math.max(0, free))} on pay later. This order needs ${formatGhs(amountMinor)}.`, 'credit_limit');
  const due = new Date(Date.now() + a.days * DAY); await lockWallet(db, userId);
  await db.query(`INSERT INTO credit_ledger (user_id, type, amount_minor, order_id, due_at, ref, note) VALUES ($1,'use',$2,$3,$4,$5,$6)`, [userId, amountMinor, orderId, due, `use:${orderId}`, `Order ${reference}`]);
  await db.query(`INSERT INTO wallet_ledger (user_id, type, amount_minor, order_id, reward_ref, note) VALUES ($1,'credit',$2,$3,$4,$5)`, [userId, amountMinor, orderId, `cr:${orderId}`, `Pay later for order ${reference}`]); return due;
}
/** Always locked before the wallet, so a refund and a payment at the same moment wait for each other. */
export const lockCredit = (db: Queryable, userId: number) => one('SELECT 1 FROM credit_accounts WHERE user_id = $1 FOR UPDATE', [userId], db);
/** A credit order was refunded: the money first pays back what is still owed, and only the rest stays in the wallet. */
export async function refundToCredit(db: Queryable, userId: number, orderId: number, amountMinor: number, reference: string) {
  if (!(await one('SELECT 1 FROM credit_ledger WHERE ref = $1', [`use:${orderId}`], db))) return;
  const m = Math.min(amountMinor, (await debtOf(userId, db)).owedMinor); if (m <= 0) return;
  const [r] = await q(`INSERT INTO credit_ledger (user_id, type, amount_minor, order_id, ref, note) VALUES ($1,'back',$2,$3,$4,$5) ON CONFLICT (ref) DO NOTHING RETURNING id`, [userId, -m, orderId, `back:${orderId}`, `Order ${reference} was refunded`], db);
  if (r) await db.query(`INSERT INTO wallet_ledger (user_id, type, amount_minor, order_id, reward_ref, note) VALUES ($1,'credit_repay',$2,$3,$4,$5)`, [userId, -m, orderId, `crb:${orderId}`, `Refund of ${reference} paid back pay later`]);
}
export async function repay(userId: number, amountMinor: number, key: string, note: string) {
  return tx(async (db) => {
    if (!(await one('SELECT 1 FROM credit_accounts WHERE user_id = $1 FOR UPDATE', [userId], db))) throw notFound('Pay later is not open on this account'); const bal = await lockWallet(db, userId);
    if (await one('SELECT 1 FROM credit_ledger WHERE ref = $1', [`pay:${key}`], db)) return debtOf(userId, db);
    const d = await debtOf(userId, db); const m = Math.min(amountMinor, d.owedMinor); if (m <= 0) throw conflict('You owe nothing.'); if (bal < m) throw insufficient(bal, m);
    await db.query(`INSERT INTO credit_ledger (user_id, type, amount_minor, ref, note) VALUES ($1,'repay',$2,$3,$4)`, [userId, -m, `pay:${key}`, note]);
    await db.query(`INSERT INTO wallet_ledger (user_id, type, amount_minor, reward_ref, note) VALUES ($1,'credit_repay',$2,$3,'Pay later: money paid back')`, [userId, -m, `crp:${key}`]);
    await db.query(`UPDATE credit_accounts SET late_told = false, reminded_on = NULL WHERE user_id = $1`, [userId]); const left = await debtOf(userId, db);
    await notify({ userId, type: 'pay_later', title: `Thank you. ${formatGhs(m)} received`, body: left.owedMinor ? `You still owe ${formatGhs(left.owedMinor)}, due on ${date(left.dueAt!)}.` : 'You owe nothing now.' }, db); return left;
  });
}
export async function startRepay(ctx: Ctx, amountMinor: number, pay: 'wallet' | 'mobile_money' | 'card', key: string) {
  const uid = ctx.user!.id; const d = await debtOf(uid); if (!d.owedMinor) throw conflict('You owe nothing.'); const m = Math.min(amountMinor, d.owedMinor);
  if (pay === 'wallet') { await repay(uid, m, `w:${uid}:${key}`, 'Paid from the wallet'); return { authorizationUrl: null }; }
  const dep = await startDeposit(ctx, m, pay, `${config.publicBaseUrl}/account/pay-later?paid=1`); await (await import('./plans.js')).addGoal(dep.reference, uid, 'credit', { amountMinor: m }); return { authorizationUrl: dep.authorizationUrl };
}

// ---------- Owner ----------
export async function saveSetting(ctx: Ctx, b: { enabled: boolean; days: number; checked_rules: boolean }) {
  if (b.enabled && !b.checked_rules) throw new HttpError(409, 'Tick the box about the Bank of Ghana rules first.', 'rules_first');
  const before = await putSetting('pay_later', b as any, ctx.user!.id); await audit(ctx, 'settings.update', 'setting', 'pay_later', before, b);
}
export async function saveAccount(ctx: Ctx, userId: number, b: { limitMinor: number; days: number; status: 'active' | 'stopped'; note: string | null }) {
  const u = await one<any>(`SELECT id, full_name FROM users WHERE id = $1 AND role = 'customer' AND status = 'active'`, [userId]); if (!u) throw notFound('Customer not found'); const before = await one<any>('SELECT * FROM credit_accounts WHERE user_id = $1', [userId]);
  const r = await one<any>(`INSERT INTO credit_accounts (user_id, limit_minor, days, status, note, created_by) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (user_id) DO UPDATE SET limit_minor = EXCLUDED.limit_minor, days = EXCLUDED.days, status = EXCLUDED.status, note = EXCLUDED.note, updated_at = now() RETURNING *`, [userId, b.limitMinor, b.days, b.status, b.note, ctx.user!.id]);
  await audit(ctx, before ? 'pay_later.change' : 'pay_later.approve', 'user', userId, before, r); if (!(await payLaterOn())) return;
  const s = b.status === 'stopped' ? ['Pay later was stopped', 'You cannot use pay later now. What you owe stays the same.'] : [before ? 'Your pay later limit changed' : 'You can now buy and pay later', `Your limit is ${formatGhs(b.limitMinor)}. Pay each order back within ${b.days} day${b.days === 1 ? '' : 's'}. If one is late, pay later stops until it is paid.`];
  await notify({ userId, type: 'pay_later', title: s[0]!, body: s[1]! });
}
export async function adminEntry(ctx: Ctx, userId: number, b: { kind: 'repay' | 'lost'; amountMinor: number; note: string; key: string }) {
  await tx(async (db) => {
    if (!(await one('SELECT 1 FROM credit_accounts WHERE user_id = $1 FOR UPDATE', [userId], db))) throw notFound('Not found'); if (await one('SELECT 1 FROM credit_ledger WHERE ref = $1', [`adm:${b.key}`], db)) return; const d = await debtOf(userId, db);
    if (b.amountMinor > d.owedMinor) throw conflict(`This customer owes ${formatGhs(d.owedMinor)}.`);
    await db.query('INSERT INTO credit_ledger (user_id, type, amount_minor, ref, note, created_by) VALUES ($1,$2,$3,$4,$5,$6)', [userId, b.kind, -b.amountMinor, `adm:${b.key}`, b.note, ctx.user!.id]); await db.query('UPDATE credit_accounts SET late_told = false, reminded_on = NULL WHERE user_id = $1', [userId]);
    await audit(ctx, `pay_later.${b.kind}`, 'user', userId, { owed_minor: d.owedMinor }, { amount_minor: b.amountMinor, note: b.note }, db); if (b.kind === 'repay') await notify({ userId, type: 'pay_later', title: `Thank you. ${formatGhs(b.amountMinor)} received`, body: d.owedMinor - b.amountMinor ? `You still owe ${formatGhs(d.owedMinor - b.amountMinor)}.` : 'You owe nothing now.' }, db);
  });
}
export async function adminCredit() {
  const rows = await q<any>(`SELECT a.*, u.full_name, u.phone FROM credit_accounts a JOIN users u ON u.id = a.user_id ORDER BY u.full_name`); const list = [];
  for (const a of rows) list.push({ userId: Number(a.user_id), name: a.full_name, phone: a.phone, limitMinor: Number(a.limit_minor), days: a.days, status: a.status, note: a.note, ...(await debtOf(Number(a.user_id))), rows: (await q<any>(`SELECT l.type, l.amount_minor, l.due_at, l.note, l.created_at, o.reference FROM credit_ledger l LEFT JOIN orders o ON o.id = l.order_id WHERE l.user_id = $1 ORDER BY l.id DESC LIMIT 15`, [a.user_id])).map((r) => ({ type: r.type, amountMinor: Number(r.amount_minor), dueAt: r.due_at, note: r.note, at: r.created_at, orderRef: r.reference })) });
  list.sort((a, b) => b.lateMinor - a.lateMinor || b.owedMinor - a.owedMinor);
  return { setting: await getSetting('pay_later'), owedMinor: list.reduce((n, a) => n + a.owedMinor, 0), lateMinor: list.reduce((n, a) => n + a.lateMinor, 0), accounts: list };
}
/** Once a day from 8 in the morning: 2 days before, on the day, then 1, 3 and 7 days late and every week after. */
export async function creditReminders(now = new Date()) {
  if (now.getUTCHours() < 8) return; const today = now.toISOString().slice(0, 10); const dayNo = (d: Date) => Math.floor(d.getTime() / DAY);
  for (const a of await q<any>(`SELECT a.user_id, a.late_told, u.full_name FROM credit_accounts a JOIN users u ON u.id = a.user_id WHERE (a.reminded_on IS NULL OR a.reminded_on < $1::date) AND EXISTS (SELECT 1 FROM credit_ledger l WHERE l.user_id = a.user_id)`, [today])) {
    const uid = Number(a.user_id); const d = await debtOf(uid); if (!d.owedMinor) continue; const n = dayNo(new Date(d.dueAt!)) - dayNo(now); if (!([2, 0, -1, -3].includes(n) || (n < 0 && n % 7 === 0))) continue;
    const [ok] = await q('UPDATE credit_accounts SET reminded_on = $2 WHERE user_id = $1 AND (reminded_on IS NULL OR reminded_on < $2::date) RETURNING user_id', [uid, today]); if (!ok) continue;
    const title = n > 0 ? `${formatGhs(d.owedMinor)} is due on ${date(d.dueAt!)}` : n === 0 ? `${formatGhs(d.owedMinor)} is due today` : `${formatGhs(d.lateMinor || d.owedMinor)} is late`; const body = n < 0 ? 'Pay later is stopped until you pay. Open Pay later to pay now.' : 'Open Pay later to pay from your wallet or with Mobile Money.';
    await notify({ userId: uid, type: 'pay_later', title, body }); await queueUserPush([uid], { title, body, url: '/account/pay-later', tag: 'pay-later' }, `pl-push:${uid}:${today}`).catch(() => {});
    if (n < 0 && !a.late_told) { await q('UPDATE credit_accounts SET late_told = true WHERE user_id = $1', [uid]); await alertAdmins(`Pay later is late: ${a.full_name}`, `${a.full_name} owes ${formatGhs(d.owedMinor)}, due on ${date(d.dueAt!)}. New credit is stopped until it is paid.`); }
  }
}
export const owedInAll = async () => Number((await one<any>('SELECT COALESCE(sum(amount_minor), 0)::bigint AS m FROM credit_ledger'))!.m);
