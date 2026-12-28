import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { ZodError, z } from 'zod';

/** What a person reads when a form is filled wrongly and the field has no message of its own. Plain words, never code words. */
z.config({ customError: (i: any) => {
  const n = (v: unknown) => Number(v).toLocaleString('en-GB'); const s = (v: unknown) => (Number(v) === 1 ? '' : 's');
  switch (i.code) {
    case 'invalid_type': return i.input === undefined || i.input === null ? 'This is needed' : i.expected === 'number' || i.expected === 'int' ? 'Enter a number' : i.expected === 'boolean' ? 'Choose yes or no' : 'This is not filled in correctly';
    case 'too_small': return i.origin === 'string' ? (Number(i.minimum) === 1 ? 'This is needed' : `Use at least ${n(i.minimum)} character${s(i.minimum)}`) : i.origin === 'array' ? (Number(i.minimum) === 1 ? 'Choose at least one' : `Choose at least ${n(i.minimum)}`) : `Must be ${i.inclusive === false ? 'more than' : 'at least'} ${n(i.minimum)}`;
    case 'too_big': return i.origin === 'string' ? `Use at most ${n(i.maximum)} character${s(i.maximum)}` : i.origin === 'array' ? `Choose at most ${n(i.maximum)}` : `Must be ${i.inclusive === false ? 'less than' : 'at most'} ${n(i.maximum)}`;
    case 'invalid_format': return i.format === 'email' ? 'Enter a valid email address' : i.format === 'url' ? 'Enter a valid link' : i.format === 'datetime' ? 'Enter a valid date and time' : 'This is not in the right format';
    case 'invalid_value': return i.values?.length === 1 && typeof i.values[0] === 'string' ? `Type ${i.values[0]}` : 'Choose one of the options';
    case 'invalid_union': return 'Choose one of the options';
    default: return 'This is not filled in correctly';
  }
} });
import { log } from '../lib/log.js';
import type { SessionUser } from '../auth/sessions.js';

export class HttpError extends Error {
  constructor(public status: number, message: string, public code?: string, public details?: unknown) {
    super(message);
  }
}
export const badRequest = (m: string, details?: unknown) => new HttpError(400, m, 'bad_request', details);
export const notFound = (m = 'Not found') => new HttpError(404, m, 'not_found');
export const forbidden = (m = 'You do not have permission to do that') => new HttpError(403, m, 'forbidden');
export const conflict = (m: string, code = 'conflict') => new HttpError(409, m, code);

export interface Ctx {
  req: IncomingMessage;
  res: ServerResponse;
  id: string;
  method: string;
  path: string;
  query: URLSearchParams;
  params: Record<string, string>;
  ip: string;
  cookies: Record<string, string>;
  body: any;
  rawBody: Buffer | null;
  user: SessionUser | null;
  sessionId: number | null;
  sent: boolean;
  /** When true, json() keeps the reply until flush(), so work that must finish first (the admin audit) runs before the client sees it. */
  hold: boolean;
  held: { status: number; data: unknown; headers: Record<string, string> } | null;
  json(status: number, data: unknown, headers?: Record<string, string>): void;
  flush(): void;
  setCookie(name: string, value: string, opts: CookieOpts): void;
}

export interface CookieOpts { maxAge?: number; httpOnly?: boolean; secure?: boolean; sameSite?: 'Lax' | 'Strict' | 'None'; path?: string }

export type Handler = (ctx: Ctx) => unknown | Promise<unknown>;

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (!k) continue;
    try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
  }
  return out;
}

export function clientIp(req: IncomingMessage): string {
  const h = req.headers;
  const pick = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.split(',')[0]?.trim();
  // Our host writes cf-connecting-ip itself on every visit. The others can be typed by a visitor, so they come second:
  // otherwise somebody could pretend to be a new address each time and guess passwords without a limit.
  return pick(h['cf-connecting-ip']) || pick(h['true-client-ip']) || pick(h['x-forwarded-for']) || req.socket.remoteAddress || 'unknown';
}

export function createCtx(req: IncomingMessage, res: ServerResponse): Ctx {
  const url = new URL(req.url || '/', 'http://local');
  const ctx: Ctx = {
    req, res,
    id: randomUUID(),
    method: (req.method || 'GET').toUpperCase(),
    path: decodeURIComponent(url.pathname).replace(/\/{2,}/g, '/'),
    query: url.searchParams,
    params: {},
    ip: clientIp(req),
    cookies: parseCookies(req.headers.cookie),
    body: undefined,
    rawBody: null,
    user: null,
    sessionId: null,
    sent: false,
    hold: false,
    held: null,
    json(status, data, headers = {}) {
      if (ctx.sent) return;
      ctx.sent = true;
      if (ctx.hold) { ctx.held = { status, data, headers }; return; }
      const body = JSON.stringify(data);
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
      res.end(body);
    },
    flush() {
      const h = ctx.held; if (!h) return;
      ctx.held = null; ctx.hold = false;
      res.writeHead(h.status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...h.headers });
      res.end(JSON.stringify(h.data));
    },
    setCookie(name, value, o) {
      const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${o.path || '/'}`];
      if (o.maxAge !== undefined) parts.push(`Max-Age=${Math.floor(o.maxAge)}`);
      if (o.httpOnly !== false) parts.push('HttpOnly');
      if (o.secure) parts.push('Secure');
      parts.push(`SameSite=${o.sameSite || 'Lax'}`);
      const prev = res.getHeader('Set-Cookie');
      const list = Array.isArray(prev) ? prev : prev ? [String(prev)] : [];
      res.setHeader('Set-Cookie', [...list, parts.join('; ')]);
    },
  };
  return ctx;
}

export async function readBody(ctx: Ctx, limit = 100 * 1024): Promise<void> {
  if (ctx.method === 'GET' || ctx.method === 'HEAD') return;
  const chunks: Buffer[] = [];
  let size = 0;
  await new Promise<void>((resolve, reject) => {
    ctx.req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) { reject(new HttpError(413, 'Request is too large')); ctx.req.destroy(); return; }
      chunks.push(c);
    });
    ctx.req.on('end', () => resolve());
    ctx.req.on('error', reject);
  });
  ctx.rawBody = Buffer.concat(chunks);
  if (!ctx.rawBody.length) { ctx.body = {}; return; }
  const type = String(ctx.req.headers['content-type'] || '');
  if (type.includes('application/json')) {
    try { ctx.body = JSON.parse(ctx.rawBody.toString('utf8')); } catch { throw badRequest('Invalid JSON'); }
  } else {
    ctx.body = {};
  }
}

// ---------- Router ----------
interface Route { method: string; regex: RegExp; keys: string[]; handlers: Handler[] }

export class Router {
  private routes: Route[] = [];
  add(method: string, pattern: string, ...handlers: Handler[]) {
    const keys: string[] = [];
    const regex = new RegExp('^' + pattern.replace(/\/:([a-zA-Z_]+)/g, (_m, k) => { keys.push(k); return '/([^/]+)'; }) + '/?$');
    this.routes.push({ method, regex, keys, handlers });
    return this;
  }
  get(p: string, ...h: Handler[]) { return this.add('GET', p, ...h); }
  post(p: string, ...h: Handler[]) { return this.add('POST', p, ...h); }
  put(p: string, ...h: Handler[]) { return this.add('PUT', p, ...h); }
  patch(p: string, ...h: Handler[]) { return this.add('PATCH', p, ...h); }
  delete(p: string, ...h: Handler[]) { return this.add('DELETE', p, ...h); }

  match(method: string, path: string): { route: Route; params: Record<string, string> } | 'method' | null {
    let pathMatched = false;
    for (const r of this.routes) {
      const m = r.regex.exec(path);
      if (!m) continue;
      pathMatched = true;
      if (r.method !== method && !(method === 'HEAD' && r.method === 'GET')) continue;
      const params: Record<string, string> = {};
      r.keys.forEach((k, i) => { params[k] = m[i + 1]; });
      return { route: r, params };
    }
    return pathMatched ? 'method' : null;
  }

  async run(ctx: Ctx, route: Route) {
    for (const h of route.handlers) {
      const out = await h(ctx);
      if (ctx.sent || ctx.res.headersSent) return;
      if (out !== undefined) { ctx.json(200, out); return; }
    }
    if (!ctx.sent && !ctx.res.headersSent) ctx.json(204, null);
  }
}

export function sendError(ctx: Ctx, e: unknown) {
  if (e instanceof HttpError) {
    ctx.json(e.status, { error: { message: e.message, code: e.code, details: e.details } });
    return;
  }
  if (e instanceof ZodError) {
    const fields: Record<string, string> = {};
    for (const issue of e.issues) {
      const key = issue.path.join('.') || '_';
      if (!fields[key]) fields[key] = issue.message;
    }
    const first = Object.entries(fields)[0];
    ctx.json(400, { error: { message: first ? `${first[0] === '_' ? '' : humanField(first[0]) + ': '}${first[1]}` : 'Invalid input', code: 'validation', details: fields } });
    return;
  }
  // A phone that lost signal mid-request is not a server fault: nothing to log, nobody left to answer.
  if ((e as any)?.code === 'ECONNRESET' || (e as any)?.message === 'aborted') return;
  if ((e as any)?.name === 'BusyError' || (e as any)?.message === 'timeout exceeded when trying to connect') {
    log.warn('site very busy', { reqId: ctx.id, path: ctx.path });
    ctx.res.setHeader('Retry-After', '10');
    ctx.json(503, { error: { message: 'Many people are using the site right now. Please wait a moment and try again.', code: 'busy', requestId: ctx.id } });
    return;
  }
  log.error('unhandled error', { reqId: ctx.id, path: ctx.path, err: e });
  ctx.json(500, { error: { message: 'Something went wrong on our side. Please try again.', code: 'server_error', requestId: ctx.id } });
}

function humanField(k: string) {
  return k.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
}
