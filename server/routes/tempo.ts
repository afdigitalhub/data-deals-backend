// TEMPO: the owner's private voice helper. Only the owner's own login can read or change anything here.
import { z } from 'zod';
import { one, q } from '../db/pool.js';
import { zPhone } from '../lib/util.js';
import { HttpError, notFound, type Ctx, type Router } from '../http/core.js';
import { rateLimit } from '../http/security.js';
import { requireStaff } from '../auth/sessions.js';
import { brainOn, think } from '../lib/brain.js';
import { look } from '../lib/look.js';
import { arm, ringKey } from '../lib/ring.js';
import { isAllowedPushEndpoint } from '../lib/webpush.js';
import { config } from '../config.js';
import { log } from '../lib/log.js';
import { hasVoice, speech, warm } from '../lib/voice.js';
import { guide } from '../../shared/guide.js';
import { SITE_KEYS, TEMPO_SITES, pieces } from '../../shared/tempo.js';
import { siteReports } from '../lib/sitereport.js';

const ownerOnly = (ctx: Ctx) => { requireStaff(ctx); if (ctx.user!.role !== 'owner') throw new HttpError(403, 'Only the owner can use TEMPO', 'forbidden'); };
const view = (x: any) => ({ id: Number(x.id), kind: x.kind, text: x.text, value: x.value, phone: x.phone, dueAt: x.due_at, done: x.done, createdAt: x.created_at });
const callView = (c: any) => ({ id: Number(c.id), text: c.text, dueAt: c.due_at, status: c.status });
const zDue = z.string().datetime({ offset: true }).nullable();
const MAX_ITEMS = 2000;

export function registerTempoRoutes(r: Router) {
  const sound = (ctx: Ctx, b: Buffer | null, cache: string) => { if (!b) throw new HttpError(503, 'No voice now', 'no_voice'); ctx.sent = true; ctx.res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': String(b.length), 'Cache-Control': cache, 'X-Content-Type-Options': 'nosniff' }); ctx.res.end(b); };
  r.get('/api/tempo/voice', ownerOnly, rateLimit('tempo-voice', 600, 10 * 60_000), async (ctx) => sound(ctx, await speech(String(ctx.query.get('t') || '')), 'private, max-age=3600'));
  // The robot on the home page speaks with the same voice, but only his own prepared answers: visitors cannot make him say their words.
  r.get('/api/guide-voice', rateLimit('guide-voice', 60, 10 * 60_000), async (ctx) => sound(ctx, await speech(pieces(guide(String(ctx.query.get('q') || '').slice(0, 300)).say)[Math.max(0, Math.min(20, Number(ctx.query.get('i')) || 0))] ?? ''), 'public, max-age=3600'));

  r.get('/api/tempo', ownerOnly, async (ctx) => {
    void warm();
    const items = await q('SELECT * FROM tempo_items WHERE user_id = $1 ORDER BY created_at DESC, id DESC LIMIT 2000', [ctx.user!.id]);
    const enq = await q<any>(`SELECT name, service, created_at FROM enquiries WHERE status = 'new' ORDER BY created_at DESC LIMIT 20`);
    return { name: ctx.user!.full_name.split(' ')[0], brain: brainOn(), voice: hasVoice(), ringKey: ringKey(), calls: (await q<any>(`SELECT id, text, due_at, status FROM tempo_calls WHERE user_id = $1 AND status IN ('waiting','ringing') ORDER BY due_at LIMIT 50`, [ctx.user!.id])).map(callView), items: items.map(view), enquiries: enq.map((e) => ({ name: e.name, service: e.service, createdAt: e.created_at })) };
  });

  r.post('/api/tempo/items', ownerOnly, rateLimit('tempo-add', 120, 10 * 60_000), async (ctx) => {
    const b = z.object({ kind: z.enum(['note', 'todo', 'person', 'fact', 'nick']), value: z.string().trim().min(1).max(60).optional(), text: z.string().trim().min(1, 'There is nothing to save').max(5000), phone: zPhone.nullish(), due_at: zDue.optional() }).parse(ctx.body);
    if (b.kind === 'person' && !b.phone) throw new HttpError(400, 'A phone number is needed for a person', 'need_phone');
    if (b.kind === 'person') {
      // Saving the same name again changes the number instead of making two.
      const old = await one(`UPDATE tempo_items SET phone = $3, updated_at = now() WHERE user_id = $1 AND kind = 'person' AND lower(text) = lower($2) RETURNING *`, [ctx.user!.id, b.text, b.phone]);
      if (old) return { item: view(old) };
    }
    if (b.kind === 'nick') {
      if (!b.value) throw new HttpError(400, 'Who is it?', 'need_name');
      return { item: view(await one(`INSERT INTO tempo_items (user_id, kind, text, value) VALUES ($1,'nick',lower($2),$3) ON CONFLICT (user_id, text) WHERE kind = 'nick' DO UPDATE SET value = EXCLUDED.value, updated_at = now() RETURNING *`, [ctx.user!.id, b.text, b.value])) };
    }
    if (Number((await one<{ n: string }>('SELECT count(*) AS n FROM tempo_items WHERE user_id = $1', [ctx.user!.id]))!.n) >= MAX_ITEMS) throw new HttpError(409, 'TEMPO is full. Delete some old notes first.', 'full');
    const x = await one(`INSERT INTO tempo_items (user_id, kind, text, phone, due_at) VALUES ($1,$2,$3,$4,$5) RETURNING *`, [ctx.user!.id, b.kind, b.text, b.kind === 'person' ? b.phone : null, b.kind === 'todo' ? b.due_at ?? null : null]);
    if (b.kind === 'todo' && b.due_at) await arm();
    ctx.json(201, { item: view(x) });
  });

  // "Call me in 3 minutes"
  r.post('/api/tempo/calls', ownerOnly, rateLimit('tempo-call', 60, 10 * 60_000), async (ctx) => {
    const b = z.object({ text: z.string().trim().max(300).default(''), due_at: z.string().datetime({ offset: true }) }).parse(ctx.body); const at = new Date(b.due_at).getTime();
    if (at > Date.now() + 370 * 86400_000) throw new HttpError(400, 'That is too far away', 'too_far'); if (Number((await one<{ n: string }>(`SELECT count(*) AS n FROM tempo_calls WHERE user_id = $1 AND status = 'waiting'`, [ctx.user!.id]))!.n) >= 50) throw new HttpError(409, 'You already asked for 50 calls. Cancel some first.', 'full');
    const c = await one(`INSERT INTO tempo_calls (user_id, text, due_at, next_ring_at) VALUES ($1,$2,$3,$3) RETURNING *`, [ctx.user!.id, b.text, new Date(Math.max(at, Date.now() + 3000)).toISOString()]); await arm(); ctx.json(201, { call: callView(c) });
  });
  // Whether he was really heard: his own voice, the device's voice, or kept quiet by the browser. No words are sent.
  r.post('/api/tempo/spoke', ownerOnly, rateLimit('tempo-spoke', 60, 10 * 60_000), async (ctx) => { const b = z.object({ how: z.enum(['own', 'device', 'blocked', 'none']), on: z.enum(['laptop', 'phone']) }).parse(ctx.body); log.info('tempo was heard', b); return { ok: true }; });
  r.get('/api/tempo/calls/:id', ownerOnly, async (ctx) => { const c = await one('SELECT * FROM tempo_calls WHERE id = $2 AND user_id = $1', [ctx.user!.id, Number(ctx.params.id) || 0]); if (!c) throw notFound('That call is not there'); return { call: callView(c) }; });
  r.post('/api/tempo/calls/:id/end', ownerOnly, async (ctx) => {
    const b = z.object({ how: z.enum(['answered', 'cancelled']) }).parse(ctx.body); const c = await one(`UPDATE tempo_calls SET status = $3 WHERE id = $2 AND user_id = $1 RETURNING *`, [ctx.user!.id, Number(ctx.params.id) || 0, b.how]); if (!c) throw notFound('That call is not there'); await arm(); return { call: callView(c) };
  });
  // This phone may be rung. Only the real push services of the browsers are accepted.
  r.post('/api/tempo/phone', ownerOnly, rateLimit('tempo-phone', 30, 10 * 60_000), async (ctx) => {
    const b = z.object({ endpoint: z.string().url().max(1000), keys: z.object({ p256dh: z.string().min(80).max(120), auth: z.string().min(16).max(40) }) }).parse(ctx.body); if (!isAllowedPushEndpoint(b.endpoint, config.isTest)) throw new HttpError(400, 'This browser cannot be rung', 'bad_endpoint');
    await one(`INSERT INTO tempo_phones (user_id, endpoint, p256dh, auth) VALUES ($1,$2,$3,$4) ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth RETURNING id`, [ctx.user!.id, b.endpoint, b.keys.p256dh, b.keys.auth]);
    await q('DELETE FROM tempo_phones WHERE user_id = $1 AND id NOT IN (SELECT id FROM tempo_phones WHERE user_id = $1 ORDER BY id DESC LIMIT 6)', [ctx.user!.id]); return { ok: true };
  });

  r.patch('/api/tempo/items/:id', ownerOnly, async (ctx) => {
    const b = z.object({ text: z.string().trim().min(1, 'It cannot be empty').max(5000).optional(), done: z.boolean().optional() }).parse(ctx.body);
    const x = await one('UPDATE tempo_items SET text = COALESCE($3, text), done = COALESCE($4, done), updated_at = now() WHERE id = $2 AND user_id = $1 RETURNING *', [ctx.user!.id, Number(ctx.params.id) || 0, b.text ?? null, b.done ?? null]);
    if (!x) throw notFound('That is not there any more');
    return { item: view(x) };
  });

  r.delete('/api/tempo/items/:id', ownerOnly, async (ctx) => {
    if (!(await one('DELETE FROM tempo_items WHERE id = $2 AND user_id = $1 RETURNING id', [ctx.user!.id, Number(ctx.params.id) || 0]))) throw notFound('That is not there any more');
    return { ok: true };
  });

  r.post('/api/tempo/ask', ownerOnly, rateLimit('tempo-ask', 60, 10 * 60_000), async (ctx) => {
    const b = z.object({ text: z.string().trim().min(1).max(1500), before: z.array(z.object({ me: z.boolean(), text: z.string().max(1500) })).max(16).default([]) }).parse(ctx.body);
    // A question that names one of his people is private, so it is never looked up outside.
    const plain = async () => { const mine = await q<{ text: string; value: string | null }>(`SELECT text, value FROM tempo_items WHERE user_id = $1 AND kind IN ('person','nick')`, [ctx.user!.id]); const t = ` ${b.text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')} `; if (mine.some((x) => [x.value ?? x.text].some((n) => n && t.includes(` ${n.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `)))) return { say: null, do: '' }; const r = await look(b.text); return r ? { say: r.say, do: '', from: r.from, url: r.url } : { say: null, do: '' }; };
    if (!brainOn()) return plain();
    const all = await q<any>(`SELECT kind, text, value, done FROM tempo_items WHERE user_id = $1 AND kind <> 'note' ORDER BY created_at DESC LIMIT 400`, [ctx.user!.id]); const of = (k: string) => all.filter((x) => x.kind === k);
    const r = await think(b.text, b.before, { name: ctx.user!.full_name, facts: of('fact').map((x) => x.text).slice(0, 80), nicks: of('nick').map((x) => ({ nick: x.text, name: x.value })), people: of('person').map((x) => x.text), todos: of('todo').filter((x) => !x.done).map((x) => x.text).slice(0, 20) });
    return r ?? plain();
  });

  // A fuller look at one site, or all of them. The names are fixed here, so nobody can point this at another address.
  r.get('/api/tempo/report', ownerOnly, rateLimit('tempo-report', 20, 10 * 60_000), async (ctx) => ({ reports: await siteReports(z.enum([...SITE_KEYS, 'all']).catch('all').parse(ctx.query.get('which'))) }));

  // Opens the front page of his own three sites and says which ones answered. Fixed addresses only.
  r.get('/api/tempo/sites', ownerOnly, rateLimit('tempo-sites', 20, 10 * 60_000), async () => ({
    sites: await Promise.all(TEMPO_SITES.filter((s) => s.check).map(async (s) => {
      const t = Date.now();
      const ok = await fetch(s.url, { signal: AbortSignal.timeout(20_000), headers: { 'User-Agent': 'TEMPO site check' } }).then(async (x) => { await x.body?.cancel(); return x.ok; }).catch(() => false);
      return { name: s.name, ok, ms: Date.now() - t };
    })),
  }));
}
