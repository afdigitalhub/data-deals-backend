// Numbers that were not verified when somebody tried to buy, and are verified now: whose they are (a customer of the main website, or an
// agent's or reseller's store), asking the network about them again, and telling each agent his own numbers. Nothing is ordered or charged.
import { one, q } from '../db/pool.js';
import { HttpError, type Ctx } from '../http/core.js';
import { audit } from './audit.js';
import { smsStatus } from './messaging.js';
import { notify } from './notify.js';
import { queueUserPush } from './push.js';
import { smsParts, smsProvider } from './sms.js';

const DAYS = 7; // an answer from the network older than this is asked again before we call a number ready
const BOUGHT = `EXISTS (SELECT 1 FROM orders o WHERE o.recipient_phone = b.phone AND o.status = 'successful' AND o.delivered_at > b.last_seen)`;
const READY = (c: string) => `((${c}.status = 'ready' AND ${c}.ready_at > now() - interval '${DAYS} days' AND NOT (b.state = 'unverified' AND b.last_seen > ${c}.ready_at)) OR EXISTS (SELECT 1 FROM verified_numbers v WHERE v.phone = b.phone))`;
/** For blocked_numbers b: the network accepts this number now, or data already reached it. Such a number is in the Verified folder and nowhere else. A new refusal brings it back. */
export const VERIFIED_SINCE = `(${BOUGHT} OR EXISTS (SELECT 1 FROM verified_numbers v WHERE v.phone = b.phone) OR EXISTS (SELECT 1 FROM number_checks k WHERE k.phone = b.phone AND ${READY('k')}))`;
/** One row for each number. `bought` = it already received data after it was refused, so nobody has to be told. */
const ROWS = `SELECT DISTINCT ON (b.phone) b.phone, b.network_code AS network, b.last_seen, c.status, c.checked_at, c.ready_at, ag.id AS agent_id, COALESCE(ag.store_name, ag.name) AS agent, ag.parent_agent_id IS NOT NULL AS reseller, ag.user_id, COALESCE(ag.whatsapp, ag.phone) AS agent_phone, COALESCE(ag.login_phone, ag.phone) AS sms_phone, u.full_name AS name,
    ${BOUGHT} AS bought, COALESCE(${READY('c')}, false) AS ready,
    EXISTS (SELECT 1 FROM notifications n WHERE n.user_id = ag.user_id AND n.type = 'numbers_verified' AND n.created_at > b.last_seen AND strpos(n.body, b.phone) > 0) AS told,
    EXISTS (SELECT 1 FROM audit_logs l WHERE l.action = 'numbers.sms_agent' AND l.entity_id = ag.id::text AND l.created_at > b.last_seen AND strpos(l.after_data::text, b.phone) > 0) AS texted
  FROM blocked_numbers b LEFT JOIN number_checks c ON c.phone = b.phone LEFT JOIN users u ON u.phone = b.phone
    LEFT JOIN LATERAL (SELECT a.*, au.phone AS login_phone FROM agents a LEFT JOIN users au ON au.id = a.user_id WHERE a.id = b.last_store_id OR (b.last_store_id IS NULL AND (a.phone = b.phone OR au.phone = b.phone)) ORDER BY (a.id = b.last_store_id) DESC NULLS LAST LIMIT 1) ag ON true
  ORDER BY b.phone, b.last_seen DESC`;

/** The words of the text message: only his own numbers, at most 20 in one message. */
const SMS_MAX = 20;
const smsText = (l: string[]) => (l.length === 1 ? `AIG Data: your number ${l[0]} is verified now and can receive data. You can buy for it.` : `AIG Data: these ${l.length} numbers of yours are verified now and can receive data: ${l.join(', ')}. You can buy for them.`);
const smsOf = (g: any) => { const all: string[] = g.numbers.filter((x: any) => !x.bought && !x.texted).map((x: any) => x.phone); const list = all.slice(0, SMS_MAX); const to = String(g.smsPhone ?? '').replace(/\s/g, ''); if (!list.length || !/^0\d{9}$/.test(to)) return null; const text = smsText(list); return { to, text, parts: smsParts(text), numbers: list, left: all.length - list.length }; };

export async function verifiedNow() {
  const rows = (await q<any>(ROWS)).sort((a, b) => +new Date(b.last_seen) - +new Date(a.last_seen));
  const view = (r: any) => ({ phone: r.phone as string, network: r.network as string, name: r.name ?? null, bought: !!r.bought, told: !!r.told, texted: !!r.texted, lastSeen: r.last_seen, checkedAt: r.ready_at ?? r.checked_at });
  const good = rows.filter((r) => r.ready || r.bought); const groups = new Map<number, any>();
  for (const r of good) if (r.agent_id) { const id = Number(r.agent_id); const g = groups.get(id) ?? { id, store: r.agent, reseller: !!r.reseller, canTell: !!r.user_id, phone: r.agent_phone, smsPhone: r.sms_phone, numbers: [] }; g.numbers.push(view(r)); groups.set(id, g); }
  for (const g of groups.values()) { g.sms = smsOf(g); delete g.smsPhone; }
  const mtn = rows.filter((r) => !r.ready && !r.bought && r.network === 'MTN'); const last = rows.map((r) => r.checked_at).filter(Boolean).sort((a, b) => +new Date(b) - +new Date(a))[0] ?? null;
  return { customers: good.filter((r) => !r.agent_id).map(view), agents: [...groups.values()].sort((a, b) => b.numbers.filter((x: any) => !x.bought).length - a.numbers.filter((x: any) => !x.bought).length || String(a.store).localeCompare(String(b.store))),
    smsOn: (await smsStatus()).connected, waiting: mtn.length, checking: mtn.filter((r) => r.status === 'checking').length, refused: mtn.filter((r) => r.status === 'refused').length, lastChecked: last };
}

/** Puts every number that is still not verified back in the line the website already works through, a few every minute. */
export async function recheckUnverified(ctx: Ctx) {
  const r = await q(`INSERT INTO number_checks (phone) SELECT DISTINCT b.phone FROM blocked_numbers b LEFT JOIN number_checks c ON c.phone = b.phone WHERE b.network_code = 'MTN'
      AND NOT ${VERIFIED_SINCE} AND (c.phone IS NULL OR c.checked_at IS NULL OR c.checked_at < now() - interval '2 minutes')
    ON CONFLICT (phone) DO UPDATE SET asked_at = now(), checked_at = NULL, status = 'checking' RETURNING phone`);
  await audit(ctx, 'numbers.recheck', 'number', null, null, { count: r.length }); return { count: r.length };
}

/** Each agent gets his own numbers, and only the ones that can really receive data and have not bought since. Told once for each number. */
export async function tellAgents(ctx: Ctx, ids: number[]) {
  const all = await verifiedNow(); let agents = 0, numbers = 0; const skipped: string[] = [];
  for (const g of all.agents.filter((x) => ids.includes(x.id))) {
    const list: string[] = g.numbers.filter((x: any) => !x.bought && !x.told).map((x: any) => x.phone); if (!g.canTell || !list.length) { skipped.push(g.store); continue; }
    const u = (await one<{ user_id: number }>('SELECT user_id FROM agents WHERE id = $1', [g.id]))!; const many = list.length > 1;
    const title = many ? `${list.length} of your numbers are verified now` : 'One of your numbers is verified now';
    const body = `${many ? 'These numbers' : 'This number'} could not receive data when ${many ? 'they were' : 'it was'} tried before. The network accepts ${many ? 'them' : 'it'} now, so you can sell to ${many ? 'them' : 'it'}:\n\n${list.join('\n')}`;
    await notify({ userId: Number(u.user_id), type: 'numbers_verified', title, body }); agents++; numbers += list.length;
    await queueUserPush([Number(u.user_id)], { title, body: `${list.slice(0, 3).join(', ')}${list.length > 3 ? ` and ${list.length - 3} more` : ''}. Tap to see.`, url: '/account/inbox', tag: 'numbers-verified' }, `numbers-verified:${g.id}:${list[0]}:${list.length}`).catch(() => {});
  }
  if (!agents) throw new HttpError(409, 'There is nothing new to tell them. They already know, or their numbers already got data.', 'nothing_new');
  await audit(ctx, 'numbers.tell_agents', 'number', null, null, { agents, numbers }); return { agents, numbers, skipped };
}

/** A text message to the phone the agent registered with. Each number is sent once; one that did not go can be tried again. */
const texting = new Set<number>();
export async function smsAgents(ctx: Ctx, ids: number[]) {
  const sms = await smsStatus(); if (!sms.connected) throw new HttpError(409, 'SMS is not connected, so nothing was sent. Use Tell them or WhatsApp.', 'sms_not_connected');
  const all = await verifiedNow(); let agents = 0, numbers = 0; const failed: string[] = []; let why = '';
  for (const g of all.agents.filter((x) => ids.includes(x.id))) {
    if (!g.sms || texting.has(g.id)) continue; texting.add(g.id);
    try {
      const r = await smsProvider(sms.provider).send([g.sms.to], g.sms.text, sms.senderId); if (!r.ok) { failed.push(g.store); why = r.message; continue; }
      await audit(ctx, 'numbers.sms_agent', 'agent', g.id, null, { to: g.sms.to, numbers: g.sms.numbers }); agents++; numbers += g.sms.numbers.length;
    } finally { texting.delete(g.id); }
  }
  if (!agents && failed.length) throw new HttpError(502, `The SMS did not go to ${failed.join(', ')}. ${why}`.slice(0, 300), 'sms_failed');
  if (!agents) throw new HttpError(409, 'There is nothing new to send. They were texted already, or there is no phone number for them.', 'nothing_new');
  return { agents, numbers, failed, why };
}
