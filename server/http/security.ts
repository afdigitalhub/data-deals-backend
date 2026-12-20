import type { ServerResponse } from 'node:http';
import { config } from '../config.js';
import { log } from '../lib/log.js';
import { HttpError, type Ctx } from './core.js';

export function securityHeaders(res: ServerResponse, opts: { html?: boolean; worker?: boolean } = {}) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=(), interest-cohort=()');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  if (config.secureCookies) res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
  if (!opts.html && !opts.worker) {
    // API answers and files: nothing in them may run or be framed.
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  }
  if (opts.html) {
    res.setHeader('Content-Security-Policy', [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "font-src 'self'",
      "img-src 'self' data:",
      "connect-src 'self'",
      "manifest-src 'self'",
      "worker-src 'self'",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self' https://checkout.paystack.com",
      "upgrade-insecure-requests",
      "object-src 'none'",
    ].join('; '));
  }
}

function allowedOrigins(): Set<string> {
  const s = new Set<string>([new URL(config.publicBaseUrl).origin, ...config.extraAllowedOrigins]);
  return s;
}

/**
 * CSRF protection for state-changing API calls: the browser must send JSON (which cross-site forms cannot do
 * without a CORS preflight we never approve) and, when an Origin header is present, it must be our own site.
 * Session cookies are also SameSite=Lax.
 */
export function csrfGuard(ctx: Ctx) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(ctx.method)) return;
  const origin = ctx.req.headers.origin;
  if (origin) {
    const host = ctx.req.headers['x-forwarded-host'] || ctx.req.headers.host;
    const sameHost = host && (origin === `https://${host}` || origin === `http://${host}`);
    if (!sameHost && !allowedOrigins().has(origin)) { strike(ctx.ip, 'bad origin'); throw new HttpError(403, 'Request blocked', 'bad_origin'); }
  }
  const type = String(ctx.req.headers['content-type'] || '');
  if (ctx.rawBody && ctx.rawBody.length && !type.includes('application/json')) throw new HttpError(415, 'Unsupported content type');
  if (ctx.req.headers['x-requested-with'] !== 'datadeals') throw new HttpError(403, 'Request blocked', 'missing_client_header');
}

// ---------- Rate limiting (in-memory, per instance) ----------
const buckets = new Map<string, { count: number; reset: number }>();
setInterval(() => {
  const now = Date.now();
  for (const [k, b] of buckets) if (b.reset < now) buckets.delete(k);
}, 60_000).unref();

// Busy-page limits are just a speed brake: many real customers can share one phone-network address, so these never earn a strike.
const SOFT_LIMITS = new Set(['api', 'eta', 'delivery', 'presence']);

export function rateLimit(name: string, max: number, windowMs: number, keyFn?: (ctx: Ctx) => string) {
  return (ctx: Ctx) => {
    if (config.isTest && process.env.RATE_LIMITS !== 'on') return;
    try { hit(`${name}:${keyFn ? keyFn(ctx) : ctx.ip}`, max, windowMs); }
    catch (e) { if (!SOFT_LIMITS.has(name)) strike(ctx.ip, name); throw e; }
  };
}

export function hit(key: string, max: number, windowMs: number) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || b.reset < now) { b = { count: 0, reset: now + windowMs }; buckets.set(key, b); }
  b.count++;
  if (b.count > max) {
    const secs = Math.ceil((b.reset - now) / 1000);
    throw new HttpError(429, `Too many attempts. Please wait ${secs > 90 ? Math.ceil(secs / 60) + ' minutes' : secs + ' seconds'} and try again.`, 'rate_limited');
  }
}

export function resetRateLimits() { buckets.clear(); strikes.clear(); banned.clear(); guesses.clear(); }

// ---------- Automatic blocking of abusive addresses ----------
// Every time an address runs into a rate limit, or sends a request our CSRF guard rejects, it earns a strike.
// Six strikes in ten minutes and the address is shut out of the API for 30 minutes. Owners are told once.
const strikes = new Map<string, { n: number; reset: number }>();
const banned = new Map<string, number>();
const STRIKE_LIMIT = 4;
const STRIKE_WINDOW_MS = 10 * 60_000;
const BAN_MS = 30 * 60_000;
const exempt = (ip: string) => !ip || ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1' || (config.isTest && process.env.RATE_LIMITS !== 'on');

setInterval(() => {
  const now = Date.now();
  for (const [k, v] of guesses) if (v.reset < now) guesses.delete(k);
  for (const [k, v] of strikes) if (v.reset < now) strikes.delete(k);
  for (const [k, until] of banned) if (until < now) banned.delete(k);
}, 60_000).unref();

/** Blocks an address straight away. Alerts the owners (at most one phone alert per ten minutes per kind). */
export function banNow(ip: string, reason: string, ms = BAN_MS, subject = 'Blocked a suspicious visitor') {
  if (exempt(ip) || banned.has(ip)) return;
  banned.set(ip, Date.now() + ms);
  strikes.delete(ip);
  const hours = ms >= 3600_000 ? `${Math.round(ms / 3600_000)} hours` : `${Math.round(ms / 60_000)} minutes`;
  log.warn('visitor blocked', { ip, reason, hours });
  import('../services/notify.js').then((m) => m.alertAdmins(subject, `An address was blocked for ${hours} (${reason}). It lifts by itself.`)).catch(() => {});
}

export function strike(ip: string, reason: string) {
  if (exempt(ip) || banned.has(ip)) return;
  const now = Date.now();
  let s = strikes.get(ip);
  if (!s || s.reset < now) { s = { n: 0, reset: now + STRIKE_WINDOW_MS }; strikes.set(ip, s); }
  if (++s.n >= STRIKE_LIMIT) banNow(ip, `repeated abuse: ${reason}`);
}

// Password guessing across accounts: three different emails failing from one address, or twelve failures in all.
const guesses = new Map<string, { emails: Set<string>; n: number; reset: number }>();
export function loginFailure(ip: string, email: string) {
  if (exempt(ip)) return;
  const now = Date.now();
  let g = guesses.get(ip);
  if (!g || g.reset < now) { g = { emails: new Set(), n: 0, reset: now + STRIKE_WINDOW_MS }; guesses.set(ip, g); }
  g.emails.add(email); g.n++;
  if (g.emails.size >= 3 || g.n >= 12) { guesses.delete(ip); banNow(ip, 'password guessing', 60 * 60_000, 'Blocked a password-guessing attempt'); }
}

// Requests no real customer ever makes: scanners hunting for WordPress, .env files, database dumps, and injection or traversal payloads.
const PROBE_PATH = /(\.env\b|\.git(\/|$)|\.svn|\.hg\/|wp-admin|wp-login|wp-content|wp-includes|xmlrpc|phpmyadmin|pma\/|phpunit|\.php\b|\.aspx?\b|\.jspx?\b|\.cgi\b|cgi-bin|\.bak\b|\.old\b|\.sql\b|\.swp|\.ini\b|etc\/passwd|etc\/shadow|proc\/self|actuator|boaform|hnap1|\.ds_store|id_rsa|\.aws\/|autodiscover|jenkins|manager\/html|\.well-known\/(?!acme|security))/i;
const PROBE_PAYLOAD = /(\.\.[\/\\]|%00|<\s*script|javascript:|onerror\s*=|union(\s|\+|%20)+select|select(\s|\+|%20)+.+(\s|\+|%20)from(\s|\+|%20)|(\s|\+|%20)or(\s|\+|%20)+['"]?1['"]?\s*=\s*['"]?1|sleep\s*\(|benchmark\s*\(|\$\{jndi|;\s*--|\/\*!|base64_decode|\bexec\s*\(|\bwget\b|\bcurl\b\s)/i;
export function probeGuard(ctx: Ctx) {
  if (exempt(ctx.ip)) return;
  let url = ctx.req.url || '';
  for (let i = 0; i < 2; i++) { try { const d = decodeURIComponent(url); if (d === url) break; url = d; } catch { break; } }
  if (PROBE_PATH.test(ctx.path) || PROBE_PAYLOAD.test(url)) {
    banNow(ctx.ip, `hacking probe on ${ctx.path.slice(0, 60)}`, 24 * 3600_000, 'Blocked a hacking attempt');
    throw new HttpError(403, 'Forbidden', 'blocked');
  }
}

/** Called first on every API request: a blocked address gets nothing. */
export function blockedGuard(ctx: Ctx) {
  const until = banned.get(ctx.ip);
  if (!until) return;
  if (until < Date.now()) { banned.delete(ctx.ip); return; }
  throw new HttpError(429, 'Too many requests from your connection. Please try again later.', 'blocked');
}

export function resetBans() { strikes.clear(); banned.clear(); }
