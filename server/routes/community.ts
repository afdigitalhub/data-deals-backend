// Agent community: agents ask questions, suggest ideas and talk; the team answers, pins and moderates.
import { z } from 'zod';
import { one, q } from '../db/pool.js';
import { conflict, forbidden, notFound, type Ctx, type Router } from '../http/core.js';
import { rateLimit } from '../http/security.js';
import { can, requirePerm, requireUser } from '../auth/sessions.js';
import { agentByUser, agentLapsed } from '../services/agents.js';
import { audit } from '../services/audit.js';
import { notify } from '../services/notify.js';
import { queueUserPush } from '../services/push.js';
import { getSetting, putSetting } from '../services/settings.js';

const PAGE = 20;
const zKind = z.enum(['question', 'suggestion', 'discussion', 'announcement']);
const zIdea = z.enum(['new', 'reviewing', 'planned', 'done', 'declined']);
export const IDEA_LABEL: Record<string, string> = { new: 'New', reviewing: 'Being reviewed', planned: 'Planned', done: 'Done', declined: 'Not planned' };

/** Phone numbers never appear in the community: customers did not agree to that. 024 123 4567 and +233 24 123 4567 become 024****567. */
export function hideNumbers(t: string) {
  return t.replace(/(?<![\dA-Za-z])(?:\+?233|0)[\s.-]?(?:\d[\s.-]?){8}\d(?!\d)/g, (m) => {
    let d = m.replace(/\D/g, ''); if (d.startsWith('233')) d = '0' + d.slice(3);
    return d.length === 10 ? `${d.slice(0, 3)}****${d.slice(-3)}` : m;
  });
}
const text = (min: number, max: number, short: string) => z.string().trim().min(min, short).max(max, `Keep it under ${max} letters`).transform(hideNumbers);

interface Member { id: number; staff: boolean }
/** Agents and sub agents whose store is running, and the team. Nobody else can read or write here. */
async function member(ctx: Ctx, writing = false): Promise<Member> {
  requireUser(ctx);
  const id = Number(ctx.user!.id);
  if (can(ctx.user, 'agents.manage')) return { id, staff: true };
  if ((await getSetting('community'))?.enabled === false) throw forbidden('The community is closed for now. Please check again later.');
  const a = await agentByUser(id);
  if (!a || !['active', 'paused'].includes(a.status) || agentLapsed(a)) throw forbidden('The community is for our agents.');
  if (writing && await one('SELECT 1 FROM community_blocks WHERE user_id = $1', [id])) throw forbidden('You can read the community, but you cannot post right now. Please contact support.');
  return { id, staff: false };
}

const AUTHOR = `u.role AS author_role, a.store_name, to_jsonb(a)->>'level' AS level, (a.parent_agent_id IS NOT NULL) AS is_sub, split_part(u.full_name, ' ', 1) AS first_name`;
const JOIN = (t: string) => `JOIN users u ON u.id = ${t}.user_id LEFT JOIN agents a ON a.user_id = u.id`;
const author = (x: any) => x.author_role !== 'customer'
  ? { name: x.first_name as string, team: true, tag: 'Team' }
  : { name: (x.store_name || x.first_name) as string, team: false, tag: x.level === 'super' ? 'Super agent' : x.level === 'vip' ? 'VIP agent' : x.is_sub ? 'Sub agent' : 'Agent' };
const postOut = (p: any, m: Member) => ({
  id: Number(p.id), kind: p.kind, title: p.title, body: p.body, author: author(p), mine: Number(p.user_id) === m.id, at: p.created_at, lastAt: p.last_activity_at,
  ideaStatus: p.idea_status, ideaLabel: p.idea_status ? IDEA_LABEL[p.idea_status] : null, answered: !!p.answer_id, answerId: p.answer_id ? Number(p.answer_id) : null,
  pinned: p.pinned, locked: p.locked, hidden: !!p.hidden_at, votes: Number(p.votes), voted: p.voted, replies: Number(p.replies), teamReplied: p.team_replied,
});
const SELECT = `SELECT p.*, ${AUTHOR},
    (SELECT count(*) FROM community_votes v WHERE v.post_id = p.id) AS votes,
    EXISTS (SELECT 1 FROM community_votes v WHERE v.post_id = p.id AND v.user_id = $1) AS voted,
    (SELECT count(*) FROM community_replies r WHERE r.post_id = p.id AND r.hidden_at IS NULL) AS replies,
    EXISTS (SELECT 1 FROM community_replies r JOIN users ru ON ru.id = r.user_id WHERE r.post_id = p.id AND r.hidden_at IS NULL AND ru.role <> 'customer') AS team_replied
  FROM community_posts p ${JOIN('p')}`;

async function openPost(id: number, m: Member) {
  const p = await one('SELECT * FROM community_posts WHERE id = $1', [id]);
  if (!p || (p.hidden_at && !m.staff)) throw notFound('This post is not here any more');
  return p;
}
const pid = (ctx: Ctx) => { const n = Number(ctx.params.id); if (!Number.isInteger(n) || n < 1 || n > 1e12) throw notFound('This post is not here any more'); return n; };
async function tell(userId: number, title: string, body: string, postId: number, key: string) {
  const u = await one<{ role: string }>('SELECT role FROM users WHERE id = $1', [userId]);
  await notify({ userId, type: 'community', title, body });
  await queueUserPush([userId], { title, body, url: `/${u?.role === 'customer' ? 'agent' : 'admin'}/community/${postId}`, tag: `community-${postId}` }, key);
}
const short = (t: string) => (t.length > 120 ? t.slice(0, 117) + '...' : t);

export function registerCommunityRoutes(r: Router) {
  r.get('/api/community', async (ctx) => {
    const m = await member(ctx);
    // The first time the owner opens it, the community gets its welcome post, so agents never find it empty.
    if (m.staff && ctx.user!.role === 'owner') await q(`INSERT INTO community_posts (user_id, kind, title, body, pinned) SELECT $1, 'announcement', 'Welcome to our agent community', $2, true WHERE NOT EXISTS (SELECT 1 FROM community_posts)`,
      [m.id, 'This is our place to help each other sell more.\n\nAsk a question when you are stuck. Share what brings you customers. Suggest what we should add to the website, and vote for the ideas you like.\n\nPlease be kind, and never post a customer\'s phone number or payment details here.']);
    const kind = zKind.safeParse(ctx.query.get('kind')); const sort = ctx.query.get('sort') === 'top' ? 'top' : 'latest';
    const search = String(ctx.query.get('q') || '').trim().slice(0, 80).replace(/[\\%_]/g, '\\$&');
    const mine = ctx.query.get('mine') === '1'; const open = ctx.query.get('open') === '1';
    const page = Math.min(500, Math.max(1, Math.trunc(Number(ctx.query.get('page'))) || 1));
    const rows = await q(`${SELECT}
      WHERE p.hidden_at IS NULL AND ($2::text IS NULL OR p.kind = $2) AND ($3 = '' OR p.title ILIKE '%' || $3 || '%' OR p.body ILIKE '%' || $3 || '%')
        AND (NOT $4::boolean OR p.user_id = $1) AND (NOT $5::boolean OR (p.kind = 'question' AND p.answer_id IS NULL))
      ORDER BY p.pinned DESC, ${sort === 'top' ? 'votes DESC, ' : ''}p.last_activity_at DESC, p.id DESC LIMIT ${PAGE + 1} OFFSET $6`,
      [m.id, kind.success ? kind.data : null, search, mine, open, (page - 1) * PAGE]);
    if (page === 1) await q('INSERT INTO community_reads (user_id) VALUES ($1) ON CONFLICT (user_id) DO UPDATE SET seen_at = now()', [m.id]);
    const ideas = await q(`SELECT p.id, p.title, (SELECT count(*)::int FROM community_votes v WHERE v.post_id = p.id) AS votes FROM community_posts p
      WHERE p.kind = 'suggestion' AND p.hidden_at IS NULL AND COALESCE(p.idea_status, 'new') NOT IN ('done','declined') ORDER BY votes DESC, p.id DESC LIMIT 5`);
    const reports = m.staff ? (await one<{ n: number }>('SELECT count(*)::int AS n FROM community_reports WHERE resolved_at IS NULL'))!.n : 0;
    const blocked = !m.staff && !!(await one('SELECT 1 FROM community_blocks WHERE user_id = $1', [m.id]));
    return { posts: rows.slice(0, PAGE).map((p) => postOut(p, m)), more: rows.length > PAGE, staff: m.staff, enabled: (await getSetting('community'))?.enabled !== false, blocked, reports, topIdeas: ideas.map((x) => ({ id: Number(x.id), title: x.title, votes: x.votes })) };
  });

  /** The owner opens or closes the whole community. Posts are kept while it is closed, and the team can still read them. */
  r.put('/api/community/switch', requirePerm('agents.manage'), async (ctx) => {
    const b = z.object({ enabled: z.boolean() }).parse(ctx.body); const before = await putSetting('community', b, Number(ctx.user!.id));
    await audit(ctx, 'community.switch', 'setting', 'community', before, b); return { enabled: b.enabled };
  });
  r.get('/api/community/unread', async (ctx) => {
    const m = await member(ctx);
    const x = await one<{ n: number }>(`SELECT count(*)::int AS n FROM community_posts p WHERE p.hidden_at IS NULL AND p.user_id <> $1 AND p.created_at > COALESCE((SELECT seen_at FROM community_reads WHERE user_id = $1), 'epoch')`, [m.id]);
    const reports = m.staff ? (await one<{ n: number }>('SELECT count(*)::int AS n FROM community_reports WHERE resolved_at IS NULL'))!.n : 0;
    return { posts: x!.n, reports };
  });

  r.get('/api/community/reports', requirePerm('agents.manage'), async () => ({
    reports: (await q(`SELECT c.id, c.post_id, c.reply_id, c.reason, c.created_at, p.title, COALESCE(rp.body, p.body) AS body, (SELECT COALESCE(a.store_name, split_part(u.full_name, ' ', 1)) FROM users u LEFT JOIN agents a ON a.user_id = u.id WHERE u.id = c.user_id) AS by_name
      FROM community_reports c JOIN community_posts p ON p.id = c.post_id LEFT JOIN community_replies rp ON rp.id = c.reply_id WHERE c.resolved_at IS NULL ORDER BY c.id LIMIT 100`))
      .map((x) => ({ id: Number(x.id), postId: Number(x.post_id), replyId: x.reply_id ? Number(x.reply_id) : null, reason: x.reason, at: x.created_at, title: x.title, body: short(x.body), by: x.by_name })),
  }));
  r.post('/api/community/reports/:id/resolve', requirePerm('agents.manage'), async (ctx) => {
    await q('UPDATE community_reports SET resolved_at = now() WHERE id = $1 AND resolved_at IS NULL', [pid(ctx)]);
    return { ok: true };
  });

  r.post('/api/community', rateLimit('community-post', 10, 3600_000), async (ctx) => {
    const m = await member(ctx, true);
    const b = z.object({ kind: zKind, title: text(6, 120, 'Write a clear title'), body: text(10, 3000, 'Add a little more detail') }).parse(ctx.body);
    if (b.kind === 'announcement' && !m.staff) throw forbidden('Only the team can post an announcement');
    if (await one(`SELECT 1 FROM community_posts WHERE user_id = $1 AND lower(title) = lower($2) AND hidden_at IS NULL AND created_at > now() - interval '1 day'`, [m.id, b.title])) throw conflict('You already posted this today.');
    const p = await one(`INSERT INTO community_posts (user_id, kind, title, body, idea_status, pinned) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [m.id, b.kind, b.title, b.body, b.kind === 'suggestion' ? 'new' : null, b.kind === 'announcement']);
    const id = Number(p!.id);
    if (!m.staff) {
      const staff = (await q<{ id: number }>(`SELECT id FROM users WHERE role IN ('owner','admin') AND status = 'active'`)).map((u) => Number(u.id));
      const title = b.kind === 'suggestion' ? 'New idea from an agent' : b.kind === 'question' ? 'An agent asked a question' : 'New post in the community';
      for (const s of staff) await tell(s, title, short(b.title), id, `community:${id}:${s}`);
    }
    return { id };
  });

  r.get('/api/community/:id', async (ctx) => {
    const m = await member(ctx); const id = pid(ctx);
    const p = await one(`${SELECT} WHERE p.id = $2`, [m.id, id]);
    if (!p || (p.hidden_at && !m.staff)) throw notFound('This post is not here any more');
    const rows = await q(`SELECT r.*, ${AUTHOR} FROM community_replies r ${JOIN('r')} WHERE r.post_id = $1 AND (r.hidden_at IS NULL OR $2::boolean) ORDER BY r.id LIMIT 500`, [id, m.staff]);
    const blocked = !m.staff && !!(await one('SELECT 1 FROM community_blocks WHERE user_id = $1', [m.id]));
    const authorBlocked = m.staff && !!(await one('SELECT 1 FROM community_blocks WHERE user_id = $1', [p.user_id]));
    return { post: { ...postOut(p, m), authorBlocked }, staff: m.staff, blocked, replies: rows.map((x) => ({ id: Number(x.id), body: x.body, author: author(x), mine: Number(x.user_id) === m.id, at: x.created_at, hidden: !!x.hidden_at })) };
  });

  r.post('/api/community/:id/replies', rateLimit('community-reply', 40, 3600_000), async (ctx) => {
    const m = await member(ctx, true); const p = await openPost(pid(ctx), m);
    if (p.locked && !m.staff) throw conflict('This post is closed to new replies.');
    const b = z.object({ body: text(2, 2000, 'Write your reply') }).parse(ctx.body);
    const x = await one('INSERT INTO community_replies (post_id, user_id, body) VALUES ($1,$2,$3) RETURNING id', [p.id, m.id, b.body]);
    await q('UPDATE community_posts SET last_activity_at = now() WHERE id = $1', [p.id]);
    if (Number(p.user_id) !== m.id) await tell(Number(p.user_id), m.staff ? 'The team replied to your post' : 'New reply to your post', short(b.body), Number(p.id), `community-reply:${x!.id}`);
    return { id: Number(x!.id) };
  });

  r.post('/api/community/:id/vote', rateLimit('community-vote', 120, 3600_000), async (ctx) => {
    const m = await member(ctx); const p = await openPost(pid(ctx), m);
    const b = z.object({ on: z.boolean() }).parse(ctx.body);
    if (b.on) await q('INSERT INTO community_votes (post_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [p.id, m.id]);
    else await q('DELETE FROM community_votes WHERE post_id = $1 AND user_id = $2', [p.id, m.id]);
    return { votes: (await one<{ n: number }>('SELECT count(*)::int AS n FROM community_votes WHERE post_id = $1', [p.id]))!.n, voted: b.on };
  });

  /** The person who asked (or the team) marks the reply that solved it. */
  r.post('/api/community/:id/answer', async (ctx) => {
    const m = await member(ctx); const p = await openPost(pid(ctx), m);
    if (p.kind !== 'question') throw conflict('Only a question can have an answer');
    if (!m.staff && Number(p.user_id) !== m.id) throw forbidden('Only the person who asked can choose the answer');
    const b = z.object({ reply_id: z.number().int().positive().nullable() }).parse(ctx.body);
    const x = b.reply_id ? await one('SELECT id, user_id FROM community_replies WHERE id = $1 AND post_id = $2 AND hidden_at IS NULL', [b.reply_id, p.id]) : null;
    if (b.reply_id && !x) throw notFound('That reply is not here any more');
    await q('UPDATE community_posts SET answer_id = $2 WHERE id = $1', [p.id, b.reply_id]);
    if (x && Number(x.user_id) !== m.id && Number(p.answer_id) !== Number(x.id)) await tell(Number(x.user_id), 'Your reply was chosen as the answer', short(p.title), Number(p.id), `community-answer:${x.id}`);
    return { ok: true };
  });

  r.post('/api/community/:id/report', rateLimit('community-report', 20, 3600_000), async (ctx) => {
    const m = await member(ctx); const p = await openPost(pid(ctx), m);
    const b = z.object({ reply_id: z.number().int().positive().nullable().optional(), reason: z.enum(['spam', 'rude', 'private', 'scam', 'other']) }).parse(ctx.body);
    if (b.reply_id && !(await one('SELECT 1 FROM community_replies WHERE id = $1 AND post_id = $2', [b.reply_id, p.id]))) throw notFound('That reply is not here any more');
    await q('INSERT INTO community_reports (post_id, reply_id, user_id, reason) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [p.id, b.reply_id ?? null, m.id, b.reason]);
    return { ok: true };
  });

  /** Remove a post or a reply: your own, or any if you are on the team. Nothing is erased, it is hidden and recorded. */
  r.delete('/api/community/:id', async (ctx) => {
    const m = await member(ctx); const p = await openPost(pid(ctx), m);
    if (!m.staff && Number(p.user_id) !== m.id) throw forbidden('You can only remove your own post');
    await q('UPDATE community_posts SET hidden_at = now(), hidden_by = $2, pinned = false WHERE id = $1 AND hidden_at IS NULL', [p.id, m.id]);
    await q('UPDATE community_reports SET resolved_at = now() WHERE post_id = $1 AND resolved_at IS NULL', [p.id]);
    if (m.staff) await audit(ctx, 'community.remove_post', 'community_post', p.id, { title: p.title }, null);
    return { ok: true };
  });
  r.delete('/api/community/:id/replies/:replyId', async (ctx) => {
    const m = await member(ctx); const p = await openPost(pid(ctx), m); const rid = Number(ctx.params.replyId);
    const x = Number.isInteger(rid) && rid > 0 ? await one('SELECT * FROM community_replies WHERE id = $1 AND post_id = $2 AND hidden_at IS NULL', [rid, p.id]) : null;
    if (!x) throw notFound('That reply is not here any more');
    if (!m.staff && Number(x.user_id) !== m.id) throw forbidden('You can only remove your own reply');
    await q('UPDATE community_replies SET hidden_at = now(), hidden_by = $2 WHERE id = $1', [x.id, m.id]);
    await q('UPDATE community_posts SET answer_id = NULL WHERE id = $1 AND answer_id = $2', [p.id, x.id]);
    await q('UPDATE community_reports SET resolved_at = now() WHERE reply_id = $1 AND resolved_at IS NULL', [x.id]);
    if (m.staff) await audit(ctx, 'community.remove_reply', 'community_post', p.id, { reply: x.id }, null);
    return { ok: true };
  });

  /** Team only: pin, close, set how an idea is going, bring a removed post back, stop a person from posting. */
  r.post('/api/community/:id/moderate', requirePerm('agents.manage'), async (ctx) => {
    const p = await one('SELECT * FROM community_posts WHERE id = $1', [pid(ctx)]);
    if (!p) throw notFound('This post is not here any more');
    const b = z.object({ pinned: z.boolean().optional(), locked: z.boolean().optional(), restore: z.boolean().optional(), idea_status: zIdea.optional(), block_author: z.boolean().optional() }).parse(ctx.body);
    if (b.pinned !== undefined) await q('UPDATE community_posts SET pinned = $2 WHERE id = $1', [p.id, b.pinned]);
    if (b.locked !== undefined) await q('UPDATE community_posts SET locked = $2 WHERE id = $1', [p.id, b.locked]);
    if (b.restore) await q('UPDATE community_posts SET hidden_at = NULL, hidden_by = NULL WHERE id = $1', [p.id]);
    if (b.idea_status) {
      if (p.kind !== 'suggestion') throw conflict('Only a suggestion has a progress label');
      await q('UPDATE community_posts SET idea_status = $2, last_activity_at = now() WHERE id = $1', [p.id, b.idea_status]);
      if (b.idea_status !== p.idea_status && Number(p.user_id) !== Number(ctx.user!.id)) await tell(Number(p.user_id), `Your idea: ${IDEA_LABEL[b.idea_status]}`, short(p.title), Number(p.id), `community-idea:${p.id}:${b.idea_status}`);
    }
    if (b.block_author !== undefined) {
      const u = await one<{ role: string }>('SELECT role FROM users WHERE id = $1', [p.user_id]);
      if (u?.role !== 'customer') throw conflict('A team member cannot be blocked here');
      if (b.block_author) await q('INSERT INTO community_blocks (user_id, blocked_by) VALUES ($1,$2) ON CONFLICT DO NOTHING', [p.user_id, ctx.user!.id]);
      else await q('DELETE FROM community_blocks WHERE user_id = $1', [p.user_id]);
    }
    await audit(ctx, 'community.moderate', 'community_post', p.id, { pinned: p.pinned, locked: p.locked, idea_status: p.idea_status }, b);
    return { ok: true };
  });
}
