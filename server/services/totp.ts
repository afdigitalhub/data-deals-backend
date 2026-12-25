import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { config } from '../config.js';
import { one, q, tx, type Queryable } from '../db/pool.js';
import { sha256, safeEqual } from '../lib/crypto.js';

/**
 * Two-step verification for staff logins: time-based one-time codes (RFC 6238, the standard used by
 * Google Authenticator, Microsoft Authenticator, Authy, 1Password) plus single-use backup codes.
 * The shared secret is stored encrypted (AES-256-GCM, key derived from APP_SECRET), never in plain text.
 */
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32Encode(buf: Buffer): string {
  let bits = 0, value = 0, out = '';
  for (const b of buf) {
    value = (value << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
export function base32Decode(s: string): Buffer {
  const clean = s.toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0, value = 0; const out: number[] = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error('bad base32');
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

const STEP_S = 30;
export const currentStep = (now = Date.now()) => Math.floor(now / 1000 / STEP_S);

export function totpAt(secretB32: string, step: number): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', base32Decode(secretB32)).update(msg).digest();
  const off = h[h.length - 1] & 15;
  const n = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(n % 1_000_000).padStart(6, '0');
}

/** Returns the matching time step (allowing one step of clock drift either way), or null. */
export function matchTotp(secretB32: string, code: string, now = Date.now()): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const s = currentStep(now);
  for (const st of [s, s - 1, s + 1]) if (safeEqual(totpAt(secretB32, st), code)) return st;
  return null;
}

const key = () => createHash('sha256').update(`${config.appSecret}:totp-secret:v1`).digest();
export function sealSecret(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64url')).join('.');
}
export function openSecret(sealed: string): string {
  const [iv, tag, enc] = sealed.split('.').map((p) => Buffer.from(p, 'base64url'));
  const d = createDecipheriv('aes-256-gcm', key(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
}

export const newSecret = () => base32Encode(randomBytes(20));
export function otpauthUri(secret: string, account: string, issuer = 'RICHIE’S DATA CENTER') {
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=${STEP_S}`;
}

const normBackup = (c: string) => c.toLowerCase().replace(/[^a-z0-9]/g, '');
export function makeBackupCodes(n = 10): string[] {
  return Array.from({ length: n }, () => { const r = base32Encode(randomBytes(5)).toLowerCase().slice(0, 8); return `${r.slice(0, 4)}-${r.slice(4)}`; });
}

export async function replaceBackupCodes(userId: number, db?: Queryable): Promise<string[]> {
  const codes = makeBackupCodes();
  await q('DELETE FROM backup_codes WHERE user_id = $1', [userId], db);
  for (const c of codes) await q('INSERT INTO backup_codes (user_id, code_hash) VALUES ($1,$2)', [userId, sha256(normBackup(c))], db);
  return codes;
}

/**
 * Checks a 6-digit authenticator code or a backup code for a user with two-step turned on.
 * A code can only be used once: TOTP steps must move forward, backup codes are burnt.
 */
export async function verifySecondFactor(userId: number, code: string): Promise<'totp' | 'backup' | null> {
  return tx(async (db) => {
    const u = await one('SELECT totp_secret_enc, totp_last_step FROM users WHERE id = $1 FOR UPDATE', [userId], db);
    if (!u?.totp_secret_enc) return null;
    const c = code.trim();
    if (/^\d{6}$/.test(c.replace(/\s/g, ''))) {
      const st = matchTotp(openSecret(u.totp_secret_enc), c.replace(/\s/g, ''));
      if (st === null || (u.totp_last_step !== null && st <= Number(u.totp_last_step))) return null;
      await db.query('UPDATE users SET totp_last_step = $2 WHERE id = $1', [userId, st]);
      return 'totp';
    }
    const hit = await one('SELECT id FROM backup_codes WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL FOR UPDATE', [userId, sha256(normBackup(c))], db);
    if (!hit) return null;
    await db.query('UPDATE backup_codes SET used_at = now() WHERE id = $1', [hit.id]);
    return 'backup';
  });
}

export const isStaffRole = (role: string) => role === 'owner' || role === 'admin' || role === 'support';
/** Roles that must use two-step once the owner turns on "Require two-step" (support staff are encouraged too). */
export const isEnforcedRole = (role: string) => role === 'owner' || role === 'admin';
