// The owner's emergency control and the watchers for supplier prices and balances.
import { one, q, tx } from '../db/pool.js';
import { verifyPassword } from '../lib/crypto.js';
import { clearMemo } from '../lib/memo.js';
import { log } from '../lib/log.js';
import { formatGhs } from '../lib/util.js';
import { HttpError, type Ctx } from '../http/core.js';
import { adapterFor } from '../suppliers/adapters.js';
import { audit } from './audit.js';
import { alertAdmins } from './notify.js';
import { getSetting, putSetting } from './settings.js';

export type PayMethod = 'mobile_money' | 'card' | 'wallet';
const PAY_KEY = { mobile_money: 'pay_momo', card: 'pay_card', wallet: 'pay_wallet' } as const;
const PAY_WORD = { mobile_money: 'Mobile Money', card: 'Card', wallet: 'Wallet' } as const;
export const locked = async () => !!(await getSetting('guard'))?.lockdown;

/** Stops a payment method the owner switched off, and every payment while the site is locked. */
export async function assertPayOpen(method: PayMethod | undefined | null) {
  const g = await getSetting('guard'); const m = method ?? 'mobile_money';
  if (g?.lockdown) throw new HttpError(503, 'Payments are paused for a short time. Your orders and your money are safe. Please check back soon.', 'locked');
  if (g?.[PAY_KEY[m]] === false) throw new HttpError(503, `${PAY_WORD[m]} payments are paused right now. Please choose another way to pay, or check back soon.`, 'method_off');
}
/** While the site is locked no money leaves: no refund, no withdrawal, no transfer. */
export async function assertMoneyOut() {
  if (await locked()) throw new HttpError(423, 'The website is locked for safety, so no money can go out. Open Emergency control first.', 'locked');
}
/** While locked, only an owner can change anything in the office. Reading stays possible. */
export async function enforceLockdown(ctx: Ctx) {
  if (!ctx.user || ctx.method === 'GET' || !ctx.path.startsWith('/api/admin/') || ctx.user.role === 'owner' || ctx.path.startsWith('/api/admin/security')) return;
  if (await locked()) throw new HttpError(423, 'The website is locked for safety. Only the owner can make changes now.', 'locked');
}

const passwordOk = async (ctx: Ctx, password: string) => {
  const u = await one<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [ctx.user!.id]);
  if (!u || !(await verifyPassword(password, u.password_hash))) throw new HttpError(403, 'That password is not correct', 'bad_password');
};
/** One tap: stops selling, holds paid orders, stops money going out, and signs out everybody except the owner who did it. */
export async function lockSite(ctx: Ctx, reason: string) {
  const g = await getSetting('guard'); const wasPaused = !!(await getSetting('maintenance'))?.enabled;
  if (g?.lockdown) return;
  await putSetting('guard', { ...g, lockdown: true, lockdown_at: new Date().toISOString() } as any, ctx.user!.id);
  const out = await signOutAll(ctx, false); clearMemo('config');
  await audit(ctx, 'guard.lock', 'setting', 'guard', { lockdown: false, wasPaused }, { lockdown: true, reason, signedOut: out });
  alertAdmins('The website was locked', `${ctx.user!.full_name} locked the website: ${reason}. Nobody can buy, no money goes out, and ${out} people were signed out.`).catch(() => {});
}
/** Opening again needs the owner's password, so a stolen open phone is not enough. */
export async function unlockSite(ctx: Ctx, password: string) {
  await passwordOk(ctx, password);
  const g = await getSetting('guard'); await putSetting('guard', { ...g, lockdown: false, lockdown_at: null } as any, ctx.user!.id); clearMemo('config');
  await audit(ctx, 'guard.unlock', 'setting', 'guard', { lockdown: true }, { lockdown: false });
  alertAdmins('The website is open again', `${ctx.user!.full_name} opened the website. Waiting orders are being sent now.`).catch(() => {});
}
export async function signOutAll(ctx: Ctx, log_ = true): Promise<number> {
  const r = await q(`UPDATE sessions SET revoked_at = now() WHERE id <> $1 AND revoked_at IS NULL AND expires_at > now() RETURNING id`, [ctx.sessionId ?? 0]);
  if (log_) await audit(ctx, 'guard.sign_out_all', 'setting', 'guard', null, { signedOut: r.length });
  return r.length;
}

/** Tells the owner once when a connected supplier's money is low, again after 12 hours, and starts fresh after a top-up. */
export async function watchBalances() {
  const g = await getSetting('guard'); const limit = Number(g?.low_balance_minor ?? 0);
  await q('UPDATE suppliers SET low_told_at = NULL WHERE low_told_at IS NOT NULL AND balance_minor >= $1', [limit]);
  if (limit <= 0) return;
  const low = await q<any>(`UPDATE suppliers SET low_told_at = now() WHERE is_enabled AND balance_minor IS NOT NULL AND balance_minor < $1 AND balance_checked_at > now() - interval '2 hours' AND (low_told_at IS NULL OR low_told_at < now() - interval '12 hours') RETURNING name, balance_minor`, [limit]);
  for (const s of low) await alertAdmins(`${s.name} money is low`, `Your ${s.name} balance is ${formatGhs(Number(s.balance_minor))}. Top it up so orders do not wait.`);
}

/** Reads the price list of every connected supplier and tells the owner what changed and what he still earns. Never changes his own prices. */
export async function watchPrices(force = false) {
  const g = await getSetting('guard'); if (g?.price_alerts === false) return [];
  const lines: string[] = [];
  for (const s of await q<any>(`SELECT s.id, s.name, s.adapter FROM suppliers s WHERE s.is_enabled AND ($1 OR NOT EXISTS (SELECT 1 FROM supplier_prices p WHERE p.supplier_id = s.id AND p.seen_at > now() - interval '3 hours'))`, [force])) {
    const list = await adapterFor(s.adapter)?.priceList?.().catch((e) => { log.warn('price list failed', { supplier: s.name, err: e }); return null; });
    for (const i of list?.items ?? []) {
      if (i.gb === null || i.gb === undefined || !(i.priceMinor > 0) || !['MTN', 'TELECEL', 'AT'].includes(i.network)) continue;
      const change = await tx(async (db) => {
        const was = await one<any>('SELECT price_minor FROM supplier_prices WHERE supplier_id = $1 AND network_code = $2 AND gb = $3 FOR UPDATE', [s.id, i.network, i.gb], db);
        await db.query(`INSERT INTO supplier_prices (supplier_id, network_code, gb, price_minor) VALUES ($1,$2,$3,$4) ON CONFLICT (supplier_id, network_code, gb) DO UPDATE SET seen_at = now(),
            previous_minor = CASE WHEN supplier_prices.price_minor <> EXCLUDED.price_minor THEN supplier_prices.price_minor ELSE supplier_prices.previous_minor END,
            changed_at = CASE WHEN supplier_prices.price_minor <> EXCLUDED.price_minor THEN now() ELSE supplier_prices.changed_at END, price_minor = EXCLUDED.price_minor`, [s.id, i.network, i.gb, i.priceMinor]);
        return was && Number(was.price_minor) !== i.priceMinor ? Number(was.price_minor) : null;
      });
      if (change === null) continue;
      const mine = await one<any>(`SELECT price_minor FROM products WHERE network_code = $1 AND kind = 'data' AND status = 'live' AND data_mb = $2 ORDER BY price_minor LIMIT 1`, [i.network, Math.round(Number(i.gb) * 1024)]);
      const left = mine ? Number(mine.price_minor) - i.priceMinor : null;
      lines.push(`${s.name}: ${i.network} ${i.gb}GB went ${i.priceMinor > change ? 'UP' : 'down'} from ${formatGhs(change)} to ${formatGhs(i.priceMinor)}.${left === null ? '' : left <= 0 ? ` YOU LOSE ${formatGhs(-left)} on each sale at your price of ${formatGhs(Number(mine.price_minor))}.` : ` You sell at ${formatGhs(Number(mine.price_minor))}, so ${formatGhs(left)} is left before other costs.`}`);
    }
  }
  if (lines.length) await alertAdmins(lines.some((l) => l.includes('YOU LOSE')) ? 'Supplier prices changed: you are losing money' : 'Supplier prices changed', `${lines.slice(0, 25).join('\n')}${lines.length > 25 ? `\nand ${lines.length - 25} more.` : ''}\n\nYour own prices were not changed. Change them in Products.`);
  return lines;
}
