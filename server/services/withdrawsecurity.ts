// Extra protection for withdrawals: the person must enter their withdrawal PIN or a one-time code sent to their email.
import { randomInt } from 'node:crypto';
import { one, q } from '../db/pool.js';
import { hashPassword, safeEqual, sha256, verifyPassword } from '../lib/crypto.js';
import { HttpError } from '../http/core.js';
import { alertAdmins, emailConfigured, notify, sendEmail } from './notify.js';
import { audit } from './audit.js';
import { getSetting } from './settings.js';

/** The owner can switch emailed withdrawal codes off; the PIN then protects withdrawals on its own. */
export async function emailCodeAllowed() { return emailConfigured() && (await getSetting('agents'))?.withdraw_email_code !== false; }

const PIN_RE = /^\d{4,6}$/;
const MAX_FAILS = 5;
const LOCK_MIN = 30;
const maskEmail = (e: string) => e.replace(/^(.).*(@.*)$/, '$1***$2');

export async function withdrawSecurityStatus(userId: number) {
  const u = await one<any>('SELECT withdraw_pin_hash, pin_locked_until, email FROM users WHERE id = $1', [userId]);
  return { hasPin: !!u?.withdraw_pin_hash, emailReady: await emailCodeAllowed(), email: u ? maskEmail(String(u.email)) : '', lockedUntil: u?.pin_locked_until && new Date(u.pin_locked_until).getTime() > Date.now() ? u.pin_locked_until : null };
}

export async function setWithdrawPin(ctx: any, userId: number, b: { password: string; pin: string; oldPin?: string }) {
  if (!PIN_RE.test(b.pin)) throw new HttpError(400, 'The PIN must be 4 to 6 digits', 'bad_pin', { pin: 'Use 4 to 6 digits' });
  const u = await one<any>('SELECT password_hash, withdraw_pin_hash, email, full_name FROM users WHERE id = $1', [userId]);
  if (!u || !(await verifyPassword(b.password, u.password_hash))) throw new HttpError(403, 'Your password is not right', 'bad_password', { password: 'Wrong password' });
  if (u.withdraw_pin_hash) {
    if (!b.oldPin || !(await verifyPassword(b.oldPin, u.withdraw_pin_hash))) throw new HttpError(403, 'Your current PIN is not right. If you forgot it, ask RICHIE’S DATA CENTER support to reset it.', 'bad_old_pin', { old_pin: 'Wrong PIN' });
  }
  await q('UPDATE users SET withdraw_pin_hash = $2, pin_failures = 0, pin_locked_until = NULL WHERE id = $1', [userId, await hashPassword(b.pin)]);
  await audit(ctx, u.withdraw_pin_hash ? 'withdraw_pin.change' : 'withdraw_pin.set', 'user', userId, null, null);
  await notify({ userId, email: u.email, type: 'security', title: 'Withdrawal PIN changed', body: 'Your withdrawal PIN was set or changed. If this was not you, contact RICHIE’S DATA CENTER support right away.' });
  alertAdmins('Withdrawal PIN changed', `${u.full_name} set or changed their withdrawal PIN.`);
  return { ok: true };
}

/** Owner/admin: remove a forgotten PIN so the person can set a new one. */
export async function adminClearWithdrawPin(ctx: any, userId: number) {
  await q('UPDATE users SET withdraw_pin_hash = NULL, pin_failures = 0, pin_locked_until = NULL WHERE id = $1', [userId]);
  await audit(ctx, 'withdraw_pin.cleared', 'user', userId, null, null);
}

export async function sendWithdrawCode(userId: number) {
  if (!(await emailCodeAllowed())) throw new HttpError(503, 'Email codes are not available right now. Use your withdrawal PIN.', 'email_off');
  const u = await one<any>('SELECT email, full_name FROM users WHERE id = $1', [userId]);
  if (!u) throw new HttpError(404, 'Account not found');
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  await q('UPDATE withdraw_codes SET used = true WHERE user_id = $1 AND NOT used', [userId]);
  await q(`INSERT INTO withdraw_codes (user_id, code_hash, expires_at) VALUES ($1,$2, now() + interval '10 minutes')`, [userId, sha256(`${userId}:${code}`)]);
  const ok = await sendEmail(u.email, 'Your RICHIE’S DATA CENTER withdrawal code', `Hello ${String(u.full_name).split(' ')[0]},\n\nYour withdrawal code is ${code}. It works once and expires in 10 minutes.\n\nIf you did not ask for this, do not share it and tell RICHIE’S DATA CENTER support.`);
  if (!ok) throw new HttpError(503, 'We could not send the email. Try again in a moment or use your PIN.', 'email_failed');
  return { sent: true, email: maskEmail(String(u.email)) };
}

/** Throws unless the person proved it is them with the PIN or an emailed code. */
export async function verifyWithdrawAuth(userId: number, b: { pin?: string; code?: string }) {
  const u = await one<any>('SELECT withdraw_pin_hash, pin_failures, pin_locked_until, full_name FROM users WHERE id = $1', [userId]);
  if (!u) throw new HttpError(404, 'Account not found');
  const locked = u.pin_locked_until && new Date(u.pin_locked_until).getTime() > Date.now();
  if (locked) throw new HttpError(429, 'Too many wrong attempts. Withdrawals are locked for a while. Try again later or ask RICHIE’S DATA CENTER support.', 'withdraw_locked');
  const fail = async (what: string) => {
    const r = await one<any>('UPDATE users SET pin_failures = pin_failures + 1 WHERE id = $1 RETURNING pin_failures', [userId]);
    if (r.pin_failures >= MAX_FAILS) {
      await q(`UPDATE users SET pin_locked_until = now() + make_interval(mins => $2), pin_failures = 0 WHERE id = $1`, [userId, LOCK_MIN]);
      alertAdmins('Withdrawal locked after wrong attempts', `${u.full_name} entered a wrong ${what} ${MAX_FAILS} times. Their withdrawals are locked for ${LOCK_MIN} minutes. If this was not them, check the account.`);
    }
    throw new HttpError(403, what === 'PIN' ? 'That PIN is not right' : 'That code is not right or has expired', 'withdraw_auth', { [what === 'PIN' ? 'pin' : 'code']: 'Not right' });
  };
  if (b.pin) {
    if (!u.withdraw_pin_hash) throw new HttpError(400, 'You have not set a withdrawal PIN yet. Set one, or use the code sent to your email.', 'no_pin');
    if (!(await verifyPassword(b.pin, u.withdraw_pin_hash))) return fail('PIN');
  } else if (b.code) {
    if (!(await emailCodeAllowed())) throw new HttpError(400, 'Email codes are switched off. Use your withdrawal PIN.', 'email_off');
    const row = await one<any>(`SELECT id, code_hash, attempts FROM withdraw_codes WHERE user_id = $1 AND NOT used AND expires_at > now() ORDER BY id DESC LIMIT 1`, [userId]);
    if (!row || row.attempts >= 5) return fail('code');
    if (!safeEqual(row.code_hash, sha256(`${userId}:${b.code.trim()}`))) { await q('UPDATE withdraw_codes SET attempts = attempts + 1 WHERE id = $1', [row.id]); return fail('code'); }
    await q('UPDATE withdraw_codes SET used = true WHERE id = $1', [row.id]);
  } else {
    throw new HttpError(400, 'Enter your withdrawal PIN, or ask for a code to be sent to your email', 'withdraw_auth_required', { pin: 'Required' });
  }
  await q('UPDATE users SET pin_failures = 0 WHERE id = $1 AND pin_failures <> 0', [userId]);
}
