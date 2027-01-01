// Numbers that were not verified when somebody tried to buy, and are verified now: whose they are (a customer of the main website, or an
// agent's or reseller's store), asking the network about them again, and telling each agent his own numbers. Nothing is ordered or charged.
import { one, q } from '../db/pool.js';
import { HttpError, type Ctx } from '../http/core.js';
import { audit } from './audit.js';
import { notify } from './notify.js';
import { queueUserPush } from './push.js';

const DAYS = 7; // an answer from the network older than this is asked again before we call a number ready
/** One row for each number. `bought` = it already received data after it was refused, so nobody has to be told. */
const ROWS = `SELECT DISTINCT ON (b.phone) b.phone, b.network_code AS network, b.last_seen, c.status, c.checked_at, c.ready_at, ag.id AS agent_id, COALESCE(ag.store_name, ag.name) AS agent, ag.parent_agent_id IS NOT NULL AS reseller, ag.user_id, COALESCE(ag.whatsapp, ag.phone) AS agent_phone, u.full_name AS name,
    EXISTS (SELECT 1 FROM orders o WHERE o.recipient_phone = b.phone AND o.status = 'successful' AND o.delivered_at > b.first_seen) AS bought,
    (c.status = 'ready' AND c.ready_at > now() - interval '${DAYS} days') OR EXISTS (SELECT 1 FROM verified_numbers v WHERE v.phone = b.phone) AS ready,
    EXISTS (SELECT 1 FROM notifications n WHERE n.user_id = ag.user_id AND n.type = 'numbers_verified' AND n.created_at > b.last_seen AND strpos(n.body, b.phone) > 0) AS told
  FROM blocked_numbers b LEFT JOIN number_checks c ON c.phone = b.phone LEFT JOIN users u ON u.phone = b.phone
    LEFT JOIN LATERAL (SELECT a.* FROM agents a LEFT JOIN users au ON au.id = a.user_id WHERE a.id = b.last_store_id OR (b.last_store_id IS NULL AND (a.phone = b.phone OR au.phone = b.phone)) ORDER BY (a.id = b.last_store_id) DESC NULLS LAST LIMIT 1) ag ON true
  ORDER BY b.phone, b.last_seen DESC`;

export async function verifiedNow() {
  const rows = (await q<any>(ROWS)).sort((a, b) => +new Date(b.last_seen) - +new Date(a.last_seen));
  const view = (r: any) => ({ phone: r.phone as string, network: r.network as string, name: r.name ?? null, bought: !!r.bought, told: !!r.told, lastSeen: r.last_seen, checkedAt: r.ready_at ?? r.checked_at });
  const good = rows.filter((r) => r.ready || r.bought); const groups = new Map<number, any>();
  for (const r of good) if (r.agent_id) { const id = Number(r.agent_id); const g = groups.get(id) ?? { id, store: r.agent, reseller: !!r.reseller, canTell: !!r.user_id, phone: r.agent_phone, numbers: [] }; g.numbers.push(view(r)); groups.set(id, g); }
  const mtn = rows.filter((r) => !r.ready && !r.bought && r.network === 'MTN'); const last = rows.map((r) => r.checked_at).filter(Boolean).sort((a, b) => +new Date(b) - +new Date(a))[0] ?? null;
  return { customers: good.filter((r) => !r.agent_id).map(view), agents: [...groups.values()].sort((a, b) => b.numbers.filter((x: any) => !x.bought).length - a.numbers.filter((x: any) => !x.bought).length || String(a.store).localeCompare(String(b.store))),
    waiting: mtn.length, checking: mtn.filter((r) => r.status === 'checking').length, refused: mtn.filter((r) => r.status === 'refused').length, lastChecked: last };
}

/** Puts every number that is still not verified back in the line the website already works through, a few every minute. */
export async function recheckUnverified(ctx: Ctx) {
  const r = await q(`INSERT INTO number_checks (phone) SELECT DISTINCT b.phone FROM blocked_numbers b LEFT JOIN number_checks c ON c.phone = b.phone WHERE b.network_code = 'MTN'
      AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.recipient_phone = b.phone AND o.status = 'successful' AND o.delivered_at > b.first_seen) AND NOT EXISTS (SELECT 1 FROM verified_numbers v WHERE v.phone = b.phone)
      AND (c.phone IS NULL OR ((c.status <> 'ready' OR c.ready_at < now() - interval '${DAYS} days') AND (c.checked_at IS NULL OR c.checked_at < now() - interval '2 minutes')))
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
