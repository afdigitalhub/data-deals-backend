import type { ServerResponse } from 'node:http';
import { config } from '../config.js';
import { log } from '../lib/log.js';
import { q } from '../db/pool.js';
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
      "img-src 'self' data: https://images.unsplash.com",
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
const SOFT_LIMITS = new Set(['api', 'eta', 'delivery', 'presence', 'checkout', 'recipient-check', 'pay-again', 'number-check', 'number-check-day', 'number-list', 'number-list-day', 'number-list-view']);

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

export function resetRateLimits() { buckets.clear(); strikes.clear(); banned.clear(); attackers.clear(); guesses.clear(); notFound.clear(); }

// ---------- Automatic blocking of abusive addresses ----------
// Every time an address runs into a rate limit, or sends a request our CSRF guard rejects, it earns a strike.
// Six strikes in ten minutes and the address is shut out of the API for 30 minutes. Owners are told once.
const strikes = new Map<string, { n: number; reset: number }>();
const banned = new Map<string, number>();
/** Addresses blocked for attacking (scanning, injection, password guessing), as opposed to just going too fast. They get the strong warning. */
const attackers = new Set<string>();
const STRIKE_LIMIT = 4;
const STRIKE_WINDOW_MS = 10 * 60_000;
const BAN_MS = 30 * 60_000;
const exempt = (ip: string) => !ip || ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1' || (config.isTest && process.env.RATE_LIMITS !== 'on');

setInterval(() => {
  const now = Date.now();
  for (const [k, v] of guesses) if (v.reset < now) guesses.delete(k);
  for (const [k, v] of strikes) if (v.reset < now) strikes.delete(k);
  for (const [k, until] of banned) if (until < now) { banned.delete(k); attackers.delete(k); }
  for (const [k, v] of notFound) if (v.reset < now) notFound.delete(k);
}, 60_000).unref();

/** Blocks an address straight away. Alerts the owners (at most one phone alert per ten minutes per kind). */
export function banNow(ip: string, reason: string, ms = BAN_MS, subject = 'Blocked a suspicious visitor', attack = false) {
  if (exempt(ip) || banned.has(ip)) return;
  banned.set(ip, Date.now() + ms);
  if (attack) attackers.add(ip);
  strikes.delete(ip);
  const hours = ms >= 3600_000 ? `${Math.round(ms / 3600_000)} hours` : `${Math.round(ms / 60_000)} minutes`;
  log.warn('visitor blocked', { ip, reason, hours });
  // Remembered in the database: the block survives a restart, and the owners can see what happened.
  q(`INSERT INTO banned_ips (ip, until, attack, reason) VALUES ($1, now() + make_interval(secs => $2), $3, $4) ON CONFLICT (ip) DO UPDATE SET until = EXCLUDED.until, attack = EXCLUDED.attack, reason = EXCLUDED.reason`, [ip, Math.round(ms / 1000), attack, reason.slice(0, 200)]).catch(() => {});
  q(`INSERT INTO security_events (ip, kind, reason, hours) VALUES ($1, $2, $3, $4)`, [ip, attack ? 'attack' : 'abuse', reason.slice(0, 200), Math.max(1, Math.round(ms / 3600_000))]).catch(() => {});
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
  if (g.emails.size >= 3 || g.n >= 12) { guesses.delete(ip); banNow(ip, 'password guessing', 60 * 60_000, 'Blocked a password-guessing attempt', true); }
}

// Phones and browsers ask for /.well-known/ files by themselves (iPhones: passkey-endpoints, Google and Android: assetlinks.json), so those must never block anyone.
// Requests no real customer ever makes: scanners hunting for WordPress, .env files, database dumps, and injection or traversal payloads.
const PROBE_PATH = /(\.env\b|\.git(\/|$)|\.svn|\.hg\/|wp-admin|wp-login|wp-content|wp-includes|xmlrpc|phpmyadmin|pma\/|phpunit|\.php\b|\.aspx?\b|\.jspx?\b|\.cgi\b|cgi-bin|\.bak\b|\.old\b|\.sql\b|\.swp|\.ini\b|etc\/passwd|etc\/shadow|proc\/self|actuator|boaform|hnap1|\.ds_store|id_rsa|\.aws\/|autodiscover|jenkins|manager\/html)/i;
const PROBE_PAYLOAD = /(\.\.[\/\\]|%00|<\s*script|javascript:|onerror\s*=|union(\s|\+|%20)+select|select(\s|\+|%20)+.+(\s|\+|%20)from(\s|\+|%20)|(\s|\+|%20)or(\s|\+|%20)+['"]?1['"]?\s*=\s*['"]?1|sleep\s*\(|benchmark\s*\(|\$\{jndi|;\s*--|\/\*!|base64_decode|\bexec\s*\(|\bwget\b|\bcurl\b\s)/i;
// Well-known attack and scanning tools announce themselves in the browser name.
const SCANNER_UA = /(sqlmap|nikto|nmap|masscan|nuclei|acunetix|netsparker|dirbuster|gobuster|wfuzz|ffuf|hydra|havij|burpcollaborator|zgrab|wpscan|openvas|nessus|w3af|arachni|jaeles|commix)/i;
export function probeGuard(ctx: Ctx) {
  if (exempt(ctx.ip)) return;
  let url = ctx.req.url || '';
  for (let i = 0; i < 2; i++) { try { const d = decodeURIComponent(url); if (d === url) break; url = d; } catch { break; } }
  const ua = String(ctx.req.headers['user-agent'] || '');
  if (SCANNER_UA.test(ua)) { banNow(ctx.ip, `hacking tool (${ua.slice(0, 40)})`, 24 * 3600_000, 'Blocked a hacking tool', true); throw new HttpError(403, 'Forbidden', 'blocked'); }
  if (PROBE_PATH.test(ctx.path) || PROBE_PAYLOAD.test(url)) {
    banNow(ctx.ip, `hacking probe on ${ctx.path.slice(0, 60)}`, 24 * 3600_000, 'Blocked a hacking attempt', true);
    throw new HttpError(403, 'Forbidden', 'blocked');
  }
}

/** Someone who keeps asking for things that do not exist is looking for a way in: sixty misses in five minutes (many customers can share one phone-network address, so the bar is high). */
const notFound = new Map<string, { n: number; reset: number }>();
export function missedPage(ip: string) {
  if (exempt(ip) || banned.has(ip)) return;
  const now = Date.now();
  let m = notFound.get(ip);
  if (!m || m.reset < now) { m = { n: 0, reset: now + 5 * 60_000 }; notFound.set(ip, m); }
  if (++m.n >= 60) { notFound.delete(ip); banNow(ip, 'searching for hidden pages', 60 * 60_000, 'Blocked someone searching for hidden pages', true); }
}

/** What a blocked address is told. Attackers get a plain, strong warning; someone who only went too fast gets a gentle note. */
export function blockedMessage(ip: string) {
  if (!attackers.has(ip)) return 'Too many requests from your connection. Please try again later.';
  return [
    'SECURITY WARNING', '',
    'Suspicious activity from your connection was detected by this website and has been recorded: your address, the time and what you tried.',
    'Your access is now blocked.', '',
    'This website is protected and monitored all day, every day. Attempts to scan it, break into it or abuse it are logged and can be reported to the authorities and to your internet provider.',
    'Stop now. No one gets in here.', '',
    'If you are a normal visitor and think this is a mistake, wait a few hours and try again, or contact the shop owner.',
  ].join('\n');
}

/** After a restart: blocks that were still running come back. */
export async function loadPersistedBans() {
  try {
    const rows = await q<{ ip: string; until: string; attack: boolean }>(`SELECT ip, until, attack FROM banned_ips WHERE until > now() AND COALESCE(reason, '') NOT LIKE '%/.well-known/%'`);
    for (const r of rows) { banned.set(r.ip, new Date(r.until).getTime()); if (r.attack) attackers.add(r.ip); }
    log.info('blocked addresses restored', { n: rows.length });
  } catch (e) { log.warn('could not restore blocked addresses', { err: e instanceof Error ? e.message : String(e) }); }
}

/** Called first on every API request: a blocked address gets nothing. */
export function blockedGuard(ctx: Ctx) {
  const until = banned.get(ctx.ip);
  if (!until) return;
  if (until < Date.now()) { banned.delete(ctx.ip); return; }
  throw new HttpError(429, 'Too many requests from your connection. Please try again later.', 'blocked');
}

export function resetBans() { strikes.clear(); banned.clear(); attackers.clear(); }


// ---------- Decoy and time-wasting for attackers ----------
// An address already caught attacking does not get a quick "no". Its request is held for a while, then answered with a
// believable but empty fake (a made-up .env, a fake login page), so scanners and hackers lose time and learn nothing.
// Nothing real is ever in these answers. A cap keeps the held connections from using up the server.
let held = 0;
const HOLD_CAP = 300;
export const isAttacker = (ip: string) => attackers.has(ip) && banned.has(ip);
const junk = (n: number) => { let s = ''; const c = 'abcdefghijklmnopqrstuvwxyz0123456789'; for (let i = 0; i < n; i++) s += c[Math.floor(Math.random() * c.length)]; return s; };
export function decoyFor(path: string): { type: string; body: string } {
  const p = path.toLowerCase();
  if (/\.env|\.ini|\.bak|\.old|\.sql|\.swp/.test(p)) {
    return { type: 'text/plain', body: ['APP_ENV=production', 'APP_DEBUG=false', `APP_KEY=base64:${junk(43)}=`, 'DB_HOST=10.0.3.14', 'DB_DATABASE=shop_live', 'DB_USERNAME=shop_admin', `DB_PASSWORD=${junk(18)}`, `ADMIN_TOKEN=${junk(32)}`, `PAYMENT_SECRET=sk_live_${junk(24)}`, ''].join('\n') };
  }
  if (/\.git/.test(p)) return { type: 'text/plain', body: `[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n[remote "origin"]\n\turl = git@github.com:internal/${junk(8)}.git\n` };
  if (/passwd|shadow|proc\//.test(p)) return { type: 'text/plain', body: `root:x:0:0:root:/root:/bin/bash\nwww-data:x:33:33:www-data:/var/www:/usr/sbin/nologin\n${junk(6)}:x:1000:1000::/home/${junk(6)}:/bin/bash\n` };
  if (/wp-|xmlrpc|\.php|phpmyadmin|pma|admin/.test(p)) {
    return { type: 'text/html', body: '<!doctype html><html><head><title>Log In</title></head><body style="font-family:sans-serif;max-width:320px;margin:80px auto"><h2>Administrator login</h2><form method="post" action="?"><p><input name="log" placeholder="Username" style="width:100%"></p><p><input name="pwd" type="password" placeholder="Password" style="width:100%"></p><p><button>Log in</button></p></form></body></html>' };
  }
  return { type: 'application/json', body: JSON.stringify({ status: 'ok', version: '2.4.1', node: junk(6), debug: false }) };
}
/** Holds the request, then sends the decoy. Returns false (nothing sent) when the hold cap is full, so the caller answers at once. */
export function wasteTime(res: ServerResponse, path: string): boolean {
  const ms = Number(process.env.TARPIT_MS ?? 12_000);
  if (ms <= 0 || held >= HOLD_CAP) return false;
  held++;
  const d = decoyFor(path);
  const done = () => { clearTimeout(timer); held = Math.max(0, held - 1); };
  const timer = setTimeout(() => {
    done();
    if (res.writableEnded) return;
    res.writeHead(200, { 'Content-Type': d.type, 'Cache-Control': 'no-store' });
    res.end(d.body);
  }, ms);
  res.once('close', () => { if (held > 0 && !res.writableEnded) done(); });
  return true;
}
