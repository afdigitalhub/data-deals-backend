import { one, q } from '../db/pool.js';
import { can, type SessionUser } from '../auth/sessions.js';
import { queueUserPush } from './push.js';

/** Staff who looked at chat in the last 2 minutes count as "online" (kept in memory; resets on restart). */
const seen = new Map<number, number>();
export const markStaffSeen = (userId: number) => seen.set(userId, Date.now());
export const staffOnline = () => [...seen.values()].some((t) => Date.now() - t < 120_000);

export async function staffIds(exceptUserId?: number) {
  const rows = await q(`SELECT id, role, status FROM users WHERE role IN ('support','admin','owner') AND status = 'active'`);
  return rows.filter((u) => can(u as unknown as SessionUser, 'support.reply') && u.id !== exceptUserId).map((u) => Number(u.id));
}

export async function addMessage(conversationId: number, sender: 'customer' | 'staff' | 'system', body: string, staffUserId: number | null = null, bot = false) {
  const m = await one(`INSERT INTO chat_messages (conversation_id, sender, staff_user_id, body, bot) VALUES ($1,$2,$3,$4,$5) RETURNING id, created_at`, [conversationId, sender, staffUserId, body, bot]);
  await q(`UPDATE chat_conversations SET last_message_at = now(), status = CASE WHEN $2 = 'customer' THEN 'open' ELSE status END, closed_at = CASE WHEN $2 = 'customer' THEN NULL ELSE closed_at END WHERE id = $1`, [conversationId, sender]);
  return m;
}

export async function messagesAfter(conversationId: number, since: number) {
  const rows = await q(`SELECT m.id, m.sender, m.body, m.bot, m.created_at, u.full_name AS staff_name
      FROM chat_messages m LEFT JOIN users u ON u.id = m.staff_user_id
      WHERE m.conversation_id = $1 AND m.id > $2 ORDER BY m.id LIMIT 200`, [conversationId, since]);
  return rows.map((r) => ({ id: Number(r.id), sender: r.sender, body: r.body, at: r.created_at, bot: r.bot, staffName: r.bot ? 'Shaizy' : r.staff_name ? String(r.staff_name).split(' ')[0] : null }));
}

export async function notifyStaffOfCustomerMessage(conv: any, body: string) {
  const ids = await staffIds();
  await queueUserPush(ids, { title: `💬 ${conv.name}`, body: body.slice(0, 140), url: `/admin/chat/${conv.id}`, tag: `chat-${conv.id}` }, `chat-staff:${conv.id}:${Date.now()}`);
}

export async function notifyCustomerOfReply(conv: any, staffName: string, body: string) {
  if (!conv.user_id) return;
  await queueUserPush([Number(conv.user_id)], { title: `💬 ${staffName} from AIG Data Solution`, body: body.slice(0, 140), url: '/?chat=open', tag: 'chat-reply' }, `chat-cust:${conv.id}:${Date.now()}`);
}

/** Keeps nudging the team every 2 minutes while a customer message is still unread. It stops when someone opens the chat or replies. */
const lastNudge = new Map<number, number>();
export async function chatReminders() {
  const rows = await q(`SELECT c.id, c.name, c.phone,
      (SELECT count(*)::int FROM chat_messages m WHERE m.conversation_id = c.id AND m.sender = 'customer' AND m.id > c.staff_last_read_id) AS unread,
      (SELECT created_at FROM chat_messages m WHERE m.conversation_id = c.id AND m.sender = 'customer' ORDER BY id DESC LIMIT 1) AS last_at
    FROM chat_conversations c WHERE c.status = 'open' AND c.needs_team`);
  const ids = await staffIds();
  const open = new Set<number>();
  for (const c of rows) {
    if (Number(c.unread) < 1) continue;
    const id = Number(c.id); open.add(id);
    const waited = Math.floor((Date.now() - new Date(c.last_at).getTime()) / 60_000);
    if (waited < 2) continue; // the first alert already went out with the message itself
    if (Date.now() - (lastNudge.get(id) ?? 0) < 115_000) continue;
    lastNudge.set(id, Date.now());
    await queueUserPush(ids, { title: `⏰ Still waiting: ${c.name}`, body: `${c.phone ? c.phone + ' · ' : ''}${c.unread} unread, waiting ${waited} min. Open the chat to stop these reminders.`, url: `/admin/chat/${id}`, tag: `chat-remind-${id}` }, `chat-remind:${id}:${Math.floor(Date.now() / 60_000)}`);
  }
  for (const id of [...lastNudge.keys()]) if (!open.has(id)) lastNudge.delete(id);
}
