// Rings the owner's phone at the time he asked. The next moment is kept in memory, so the database sleeps when there is nothing to do.
import { one, q } from '../db/pool.js';
import { log } from './log.js';
import { sendWebPush } from './webpush.js';

const keys = () => ({ publicKey: (process.env.TEMPO_PUSH_PUBLIC || '').trim(), privateKey: (process.env.TEMPO_PUSH_PRIVATE || '').trim(), subject: 'https://tempo-robot.onrender.com' });
export const ringKey = () => (keys().privateKey ? keys().publicKey : ''); /** He rings for about five minutes, without a gap longer than the buzzing itself, like a person who keeps calling. */
export const RINGS = 32; const EVERY = Number(process.env.TEMPO_RING_MS) || 9_000;

async function push(userId: number, data: Record<string, unknown>, ttl: number) {
  if (!ringKey()) return 0; let ok = 0;
  for (const p of await q<any>('SELECT * FROM tempo_phones WHERE user_id = $1', [userId])) {
    const r = await sendWebPush({ endpoint: p.endpoint, p256dh: p.p256dh, auth: p.auth }, data, keys(), { urgency: 'high', ttl }).catch((e) => ({ ok: false as const, status: 0, gone: false, message: e instanceof Error ? e.name : 'error' }));
    if (r.ok) ok++; else { log.warn('tempo ring not sent', { status: r.status, gone: r.gone }); if (r.gone) await q('DELETE FROM tempo_phones WHERE id = $1', [p.id]); }
  }
  return ok;
}

let timer: ReturnType<typeof setTimeout> | undefined; let busy = false; let again = false;
/** Looks for the next thing to ring for and sets one timer. Called after every change. */
export async function arm(): Promise<void> {
  const n = await one<{ at: Date | null }>(`SELECT LEAST((SELECT min(next_ring_at) FROM tempo_calls WHERE status IN ('waiting','ringing')), (SELECT min(due_at) FROM tempo_items WHERE kind = 'todo' AND NOT done AND told_at IS NULL AND due_at > now() - interval '30 minutes')) AS at`);
  clearTimeout(timer); if (!n?.at) return; timer = setTimeout(() => { void ringDue(); }, Math.min(6 * 3600_000, Math.max(0, new Date(n.at).getTime() - Date.now()))); timer.unref();
}

export async function ringDue(): Promise<void> {
  if (busy) { again = true; return; } busy = true;
  try {
    // A call that was due long ago (the server was off) is not rung at a strange hour.
    await q(`UPDATE tempo_calls SET status = 'missed' WHERE status IN ('waiting','ringing') AND (rings >= $1 AND next_ring_at <= now() OR due_at < now() - interval '30 minutes')`, [RINGS]).then(() => null);
    for (const c of await q<any>(`UPDATE tempo_calls c SET status = 'ringing', rings = rings + 1, next_ring_at = now() + make_interval(secs => $1) FROM users u WHERE u.id = c.user_id AND c.status IN ('waiting','ringing') AND c.next_ring_at <= now() RETURNING c.*, u.full_name`, [EVERY / 1000]))
      await push(Number(c.user_id), { kind: 'call', id: Number(c.id), text: c.text, name: String(c.full_name).split(' ')[0], ring: c.rings }, 60);
    for (const t of await q<any>(`UPDATE tempo_items SET told_at = now() WHERE kind = 'todo' AND NOT done AND told_at IS NULL AND due_at <= now() AND due_at > now() - interval '30 minutes' RETURNING id, user_id, text`)) await push(Number(t.user_id), { kind: 'remind', id: Number(t.id), text: t.text }, 3600);
  } catch (e) { log.warn('tempo ring failed', { err: e instanceof Error ? e.message.slice(0, 100) : 'error' }); } finally { busy = false; }
  if (again) { again = false; return ringDue(); } await arm().catch(() => {});
}
