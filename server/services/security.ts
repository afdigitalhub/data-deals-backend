import { one, q } from '../db/pool.js';
import { sha256 } from '../lib/crypto.js';
import { log } from '../lib/log.js';
import { HttpError, type Ctx } from '../http/core.js';
import type { SessionUser } from '../auth/sessions.js';
import { sendEmail, emailConfigured, alertEmailList } from './notify.js';
import { queueUserPush } from './push.js';
import { getSetting } from './settings.js';

// ---------- Account lockout with back-off ----------
export const LOCK_AFTER = 5;
/** 5 wrong passwords in a row: locked 15 minutes, then 30, 60 … up to 16 hours. A right password resets it. */
export const lockMinutes = (failures: number) => 15 * 2 ** Math.min(Math.max(failures - LOCK_AFTER, 0), 6);

export function assertNotLocked(row: { locked_until: Date | null } | undefined) {
  if (row?.locked_until && new Date(row.locked_until).getTime() > Date.now()) {
    const mins = Math.ceil((new Date(row.locked_until).getTime() - Date.now()) / 60000);
    throw new HttpError(429, `Too many wrong passwords. This account is locked for ${mins > 90 ? `${Math.ceil(mins / 60)} hours` : `${mins} minutes`}. You can reset your password instead.`, 'account_locked');
  }
}
export async function recordFailedLogin(userId: number) {
  const r = await one<{ failed_logins: number }>(`UPDATE users SET failed_logins = failed_logins + 1 WHERE id = $1 RETURNING failed_logins`, [userId]);
  const n = r?.failed_logins ?? 0;
  if (n >= LOCK_AFTER) {
    await q(`UPDATE users SET locked_until = now() + make_interval(mins => $2) WHERE id = $1`, [userId, lockMinutes(n)]);
    log.warn('account locked after failed logins', { userId, failures: n });
  }
}
export async function clearFailedLogins(userId: number) {
  await q(`UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = $1 AND (failed_logins <> 0 OR locked_until IS NOT NULL)`, [userId]);
}

// ---------- New device alert for staff sign-ins ----------
export function deviceLabel(ua: string) {
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iPhone/iPad' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Unknown system';
  const br = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'a browser';
  return `${br} on ${os}`;
}
/**
 * Records the device a team member signed in from. A device not seen before for that person (after their first
 * one) alerts every owner: inbox, phone notification and the admin alert email.
 */
export async function recordStaffDevice(ctx: Ctx, user: Pick<SessionUser, 'id' | 'role' | 'full_name'>) {
  if (user.role === 'customer') return;
  const ua = String(ctx.req.headers['user-agent'] || '').slice(0, 300);
  const label = deviceLabel(ua);
  const hash = sha256(`${user.id}|${label}|${ua.replace(/\d+(\.\d+)+/g, '')}`);
  const had = await one<{ n: number }>('SELECT count(*)::int AS n FROM known_devices WHERE user_id = $1', [user.id]);
  const ins = await q(`INSERT INTO known_devices (user_id, device_hash, label, ip) VALUES ($1,$2,$3,$4)
    ON CONFLICT (user_id, device_hash) DO UPDATE SET last_seen = now(), ip = EXCLUDED.ip RETURNING (xmax = 0) AS inserted`, [user.id, hash, label, ctx.ip]);
  if (!ins[0]?.inserted || !had?.n) return;
  const title = `New dashboard sign-in: ${user.full_name}`;
  const body = `${user.full_name} (${user.role}) signed in from a new device: ${label}, IP ${ctx.ip}, at ${new Date().toLocaleString('en-GB', { timeZone: 'Africa/Accra' })}. If this was not them, change their password and remove their access in Team.`;
  const owners = await q<{ id: number; email: string }>(`SELECT id, email FROM users WHERE role = 'owner' AND status = 'active'`);
  for (const o of owners) await q(`INSERT INTO notifications (user_id, type, title, body, channel, status) VALUES ($1,'security',$2,$3,'in_app','sent')`, [o.id, title, body]);
  await queueUserPush(owners.map((o) => Number(o.id)), { title, body: body.slice(0, 160), url: '/admin/security', tag: 'security' }, `newdevice:${user.id}:${hash.slice(0, 12)}`).catch(() => {});
  const n = await getSetting('notifications').catch(() => null);
  if (emailConfigured()) for (const e of alertEmailList(n?.admin_alert_email)) sendEmail(e, `[Richie’s Data Center] ${title}`, body).catch(() => {});
  log.warn('staff sign-in from a new device', { userId: user.id, label });
}

// ---------- Optional admin IP allow-list (ADMIN_ALLOWED_IPS) ----------
function ipv4ToInt(ip: string) { const p = ip.split('.').map(Number); return p.length === 4 && p.every((x) => x >= 0 && x <= 255) ? ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3] : null; }
export function ipAllowed(ip: string, list: string[]): boolean {
  const clean = ip.replace(/^::ffff:/, '');
  return list.some((entry) => {
    const [base, bits] = entry.split('/');
    if (!bits) return base === clean;
    const a = ipv4ToInt(base); const b = ipv4ToInt(clean); const n = Number(bits);
    if (a === null || b === null || !(n >= 0 && n <= 32)) return false;
    const mask = n === 0 ? 0 : (~0 << (32 - n)) >>> 0;
    return ((a & mask) >>> 0) === ((b & mask) >>> 0);
  });
}
export const adminAllowList = () => (process.env.ADMIN_ALLOWED_IPS || '').split(',').map((s) => s.trim()).filter(Boolean);
/** With ADMIN_ALLOWED_IPS set, the admin API only answers from those addresses (exact IPs or IPv4 ranges like 41.66.0.0/16). */
export function enforceAdminIp(ctx: Ctx) {
  const list = adminAllowList();
  if (!list.length || !ctx.path.startsWith('/api/admin/')) return;
  if (!ipAllowed(ctx.ip, list)) throw new HttpError(403, 'The dashboard is not available from this network.', 'ip_not_allowed');
}
