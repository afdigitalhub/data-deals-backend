import { config } from '../config.js';
import { one, q, type Queryable } from '../db/pool.js';
import { randomToken, sha256 } from '../lib/crypto.js';
import { HttpError, type Ctx } from '../http/core.js';

export type Role = 'customer' | 'support' | 'admin' | 'owner';
export interface SessionUser { id: number; email: string; full_name: string; phone: string | null; role: Role; status: 'active' | 'restricted'; /** two-step verification is on */ totp?: boolean }

export const COOKIE = config.secureCookies ? '__Host-dd_session' : 'dd_session';
const CUSTOMER_TTL_S = 30 * 24 * 3600;
const STAFF_TTL_S = 24 * 3600;
// Sessions slide: every visit pushes the end date forward, so people who use the app are not signed out. Hard caps below.
const CUSTOMER_MAX_S = 180 * 24 * 3600;
const STAFF_MAX_S = 14 * 24 * 3600;
// Agents hold a store and money, so the owner wants a fresh login (password or fingerprint) every 48 hours, however much they use it.
// Counted from the login, or from the moment the store was opened. Logins from before the rule get their 48 hours from its start.
export const AGENT_MAX_S = 48 * 3600;
const agentRuleStart = () => Date.parse(process.env.AGENT_RULE_START || '2026-12-27T12:45:00Z');
export const USER_SEEN_THROTTLE_MS = 60_000;

export async function createSession(ctx: Ctx, user: SessionUser, db?: Queryable) {
  // Session rotation: a sign-in always gets a brand-new token and the session it replaces is closed.
  if (ctx.sessionId) await q('UPDATE sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL', [ctx.sessionId], db);
  const token = randomToken(32);
  const ttl = user.role === 'customer' ? CUSTOMER_TTL_S : STAFF_TTL_S;
  await q(`INSERT INTO sessions (user_id, token_hash, ip, user_agent, expires_at) VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5))`,
    [user.id, sha256(token), ctx.ip, String(ctx.req.headers['user-agent'] || '').slice(0, 300), ttl], db);
  ctx.setCookie(COOKIE, token, { maxAge: ttl, httpOnly: true, secure: config.secureCookies, sameSite: 'Lax' });
}

export async function loadSession(ctx: Ctx) {
  const token = ctx.cookies[COOKIE];
  if (!token || token.length > 100) return;
  const row = await one<SessionUser & { session_id: number; last_seen_at: Date; session_created: Date; user_seen_at: Date | null; store_since: Date | null }>(
    `SELECT s.id AS session_id, s.last_seen_at, s.created_at AS session_created, u.last_seen_at AS user_seen_at, u.id, u.email, u.full_name, u.phone, u.role, u.status, u.totp_enabled_at IS NOT NULL AS totp,
            (SELECT max(COALESCE(a.approved_at, a.created_at)) FROM agents a WHERE a.user_id = u.id AND a.status IN ('active','paused','suspended') AND a.removed_at IS NULL) AS store_since
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()`, [sha256(token)]);
  if (!row) return;
  const { session_id, last_seen_at, session_created, user_seen_at, store_since, ...user } = row;
  const agentEnds = store_since && user.role === 'customer' ? Math.max(new Date(session_created).getTime(), new Date(store_since).getTime(), agentRuleStart()) + AGENT_MAX_S * 1000 : null;
  if (agentEnds !== null && Date.now() >= agentEnds) { await q('UPDATE sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL', [session_id]); return; }
  ctx.user = user;
  ctx.sessionId = session_id;
  // "Last seen" for the command center: at most one write per user per minute, and never in the way of the request.
  if (!user_seen_at || Date.now() - new Date(user_seen_at).getTime() > USER_SEEN_THROTTLE_MS) {
    q('UPDATE users SET last_seen_at = now() WHERE id = $1 AND (last_seen_at IS NULL OR last_seen_at < now() - make_interval(secs => $2))', [user.id, USER_SEEN_THROTTLE_MS / 1000]).catch(() => {});
  }
  if (Date.now() - new Date(last_seen_at).getTime() > 5 * 60_000) {
    const staff = user.role !== 'customer';
    const ttl = staff ? STAFF_TTL_S : CUSTOMER_TTL_S;
    const capEnds = agentEnds ?? new Date(session_created).getTime() + (staff ? STAFF_MAX_S : CUSTOMER_MAX_S) * 1000;
    const newEnd = Math.min(Date.now() + ttl * 1000, capEnds);
    q('UPDATE sessions SET last_seen_at = now(), expires_at = $2 WHERE id = $1', [session_id, new Date(newEnd)]).catch(() => {});
    const left = Math.floor((newEnd - Date.now()) / 1000);
    if (left > 0) { try { ctx.setCookie(COOKIE, token, { maxAge: left, httpOnly: true, secure: config.secureCookies, sameSite: 'Lax' }); } catch { /* response already sent */ } }
  }
}

export async function destroySession(ctx: Ctx) {
  if (ctx.sessionId) await q('UPDATE sessions SET revoked_at = now() WHERE id = $1', [ctx.sessionId]);
  ctx.setCookie(COOKIE, '', { maxAge: 0, httpOnly: true, secure: config.secureCookies, sameSite: 'Lax' });
}

export async function revokeAllSessions(userId: number, exceptSessionId?: number | null, db?: Queryable) {
  await q('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL AND ($2::bigint IS NULL OR id <> $2)', [userId, exceptSessionId ?? null], db);
}

// ---------- Authorisation ----------
const RANK: Record<Role, number> = { customer: 0, support: 1, admin: 2, owner: 3 };

export type Permission =
  | 'orders.view' | 'orders.fulfil' | 'refunds.manage' | 'products.manage' | 'payments.view'
  | 'suppliers.manage' | 'customers.view' | 'customers.restrict' | 'support.reply' | 'settings.manage'
  | 'team.manage' | 'audit.view' | 'analytics.view' | 'agents.manage';

const MIN_ROLE: Record<Permission, Role> = {
  'orders.view': 'support', 'support.reply': 'support', 'customers.view': 'support',
  'orders.fulfil': 'admin', 'refunds.manage': 'admin', 'products.manage': 'admin', 'payments.view': 'admin',
  'suppliers.manage': 'admin', 'customers.restrict': 'admin', 'settings.manage': 'admin', 'audit.view': 'admin',
  'analytics.view': 'admin', 'agents.manage': 'admin',
  'team.manage': 'owner',
};

export function can(user: SessionUser | null, p: Permission): boolean {
  return !!user && user.status === 'active' && RANK[user.role] >= RANK[MIN_ROLE[p]];
}

export function permissionsFor(user: SessionUser): Permission[] {
  return (Object.keys(MIN_ROLE) as Permission[]).filter((p) => can(user, p));
}

export const requireUser = (ctx: Ctx) => {
  if (!ctx.user) throw new HttpError(401, 'Please log in to continue', 'unauthenticated');
  if (ctx.user.status !== 'active') throw new HttpError(403, 'Your account is restricted. Please contact support.', 'restricted');
};

export const requireStaff = (ctx: Ctx) => {
  requireUser(ctx);
  if (ctx.user!.role === 'customer') throw new HttpError(403, 'Admins only', 'forbidden');
};

export const requirePerm = (p: Permission) => (ctx: Ctx) => {
  requireStaff(ctx);
  if (!can(ctx.user, p)) throw new HttpError(403, 'You do not have permission to do that', 'forbidden');
};
