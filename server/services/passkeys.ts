import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse } from '@simplewebauthn/server';
import { config } from '../config.js';
import { randomToken } from '../lib/crypto.js';
import { one, q } from '../db/pool.js';
import { HttpError, type Ctx } from '../http/core.js';

const b64u = (b: Uint8Array) => Buffer.from(b).toString('base64url');

/** The site addresses a passkey may be made and used on (the real domain and the Render address). */
function allowed() {
  const base = new URL(config.publicBaseUrl);
  const hosts = new Map<string, string>([[base.hostname, base.origin]]);
  hosts.set('aig-data-solution.onrender.com', 'https://aig-data-solution.onrender.com');
  return hosts;
}
/** Which site address this request came from (a passkey belongs to one address). */
function site(ctx: Ctx) {
  const hosts = allowed();
  let origin = String(ctx.req.headers.origin || '');
  try { const u = new URL(origin); if (hosts.get(u.hostname) === u.origin) return { rpID: u.hostname, origin: u.origin }; } catch { /* fall through */ }
  const base = new URL(config.publicBaseUrl);
  return { rpID: base.hostname, origin: base.origin };
}
const RP_NAME = 'AIG Data';

async function keepChallenge(kind: 'reg' | 'login', challenge: string, rpID: string, userId: number | null) {
  const id = randomToken(24);
  await q(`DELETE FROM passkey_challenges WHERE expires_at < now()`);
  await q(`INSERT INTO passkey_challenges (id, challenge, user_id, kind, rp_id, expires_at) VALUES ($1,$2,$3,$4,$5, now() + interval '5 minutes')`, [id, challenge, userId, kind, rpID]);
  return id;
}
async function takeChallenge(id: string, kind: 'reg' | 'login') {
  const rows = await q<any>(`DELETE FROM passkey_challenges WHERE id = $1 AND kind = $2 AND expires_at > now() RETURNING *`, [id, kind]);
  if (!rows.length) throw new HttpError(400, 'This took too long. Please try again.', 'challenge_expired');
  return rows[0];
}

export async function passkeyList(userId: number) {
  return q<any>('SELECT id, name, created_at, last_used_at FROM passkeys WHERE user_id = $1 ORDER BY id', [userId]);
}

export async function registrationOptions(ctx: Ctx, user: { id: number; email: string; full_name: string }) {
  const { rpID } = site(ctx);
  const existing = await q<any>('SELECT credential_id, transports FROM passkeys WHERE user_id = $1', [user.id]);
  const options = await generateRegistrationOptions({
    rpName: RP_NAME, rpID, userName: user.email, userDisplayName: user.full_name, userID: new TextEncoder().encode(String(user.id)),
    attestationType: 'none', timeout: 120_000,
    excludeCredentials: existing.map((c) => ({ id: c.credential_id, transports: c.transports ?? undefined })),
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
  });
  const challengeId = await keepChallenge('reg', options.challenge, rpID, user.id);
  return { options, challengeId };
}

export async function registrationVerify(ctx: Ctx, userId: number, challengeId: string, response: any, name: string | null) {
  const ch = await takeChallenge(challengeId, 'reg');
  if (Number(ch.user_id) !== userId) throw new HttpError(400, 'This took too long. Please try again.', 'challenge_expired');
  const { origin } = site(ctx);
  let v;
  try { v = await verifyRegistrationResponse({ response, expectedChallenge: ch.challenge, expectedOrigin: origin, expectedRPID: ch.rp_id, requireUserVerification: true }); }
  catch { throw new HttpError(400, 'We could not set up fingerprint login on this phone.', 'passkey_failed'); }
  if (!v.verified || !v.registrationInfo) throw new HttpError(400, 'We could not set up fingerprint login on this phone.', 'passkey_failed');
  const c = v.registrationInfo.credential;
  await q(`INSERT INTO passkeys (user_id, credential_id, public_key, counter, transports, name) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (credential_id) DO NOTHING`,
    [userId, c.id, b64u(c.publicKey), c.counter, c.transports ?? null, name]);
}

export async function loginOptions(ctx: Ctx) {
  const { rpID } = site(ctx);
  const options = await generateAuthenticationOptions({ rpID, userVerification: 'required', timeout: 120_000 });
  const challengeId = await keepChallenge('login', options.challenge, rpID, null);
  return { options, challengeId };
}

/** Returns the user the passkey belongs to. Staff accounts are not allowed to sign in this way. */
export async function loginVerify(ctx: Ctx, challengeId: string, response: any) {
  const ch = await takeChallenge(challengeId, 'login');
  const { origin } = site(ctx);
  const pk = await one<any>('SELECT * FROM passkeys WHERE credential_id = $1', [String(response?.id || '')]);
  const bad = () => new HttpError(401, 'Fingerprint login did not work. Use your email and password.', 'passkey_failed');
  if (!pk) throw bad();
  let v;
  try {
    v = await verifyAuthenticationResponse({
      response, expectedChallenge: ch.challenge, expectedOrigin: origin, expectedRPID: ch.rp_id, requireUserVerification: true,
      credential: { id: pk.credential_id, publicKey: new Uint8Array(Buffer.from(pk.public_key, 'base64url')), counter: Number(pk.counter), transports: pk.transports ?? undefined },
    });
  } catch { throw bad(); }
  if (!v.verified) throw bad();
  await q('UPDATE passkeys SET counter = $2, last_used_at = now() WHERE id = $1', [pk.id, v.authenticationInfo.newCounter]);
  const user = await one<any>('SELECT id, email, full_name, phone, role, status, locked_until FROM users WHERE id = $1', [pk.user_id]);
  if (!user) throw bad();
  if (user.role !== 'customer') throw new HttpError(403, 'Staff accounts sign in with a password and code.', 'passkey_staff');
  if (user.status !== 'active') throw new HttpError(403, 'Your account is restricted. Please contact support.', 'restricted');
  if (user.locked_until && new Date(user.locked_until) > new Date()) throw new HttpError(429, 'This account is locked for a short time. Try again later.', 'locked');
  const { locked_until, ...u } = user;
  return u;
}
