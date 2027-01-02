import { VERIFIED_SINCE } from './verifiednow.js';
import { z } from 'zod';
import { one, q, tx } from '../db/pool.js';
import { conflict, type Ctx } from '../http/core.js';
import { audit } from './audit.js';
import { queueUserPush } from './push.js';
import { getSetting } from './settings.js';
import { SMS_PROVIDERS, smsParts, smsProvider, waLink } from './sms.js';

/** Who a message goes to. Every audience is resolved on the server; the admin never uploads a list. */
export const zAudience = z.discriminatedUnion('type', [
  z.object({ type: z.literal('all_customers') }),
  z.object({ type: z.literal('everyone') }),
  z.object({ type: z.literal('all_agents') }),
  z.object({ type: z.literal('all_subagents') }),
  // Agents and resellers whose store is open but is not selling. 0 days means they never sold anything.
  z.object({ type: z.literal('idle_agents'), days: z.number().int().min(0).max(365) }),
  z.object({ type: z.literal('agent_customers'), agent_id: z.number().int().positive() }),
  z.object({ type: z.literal('single'), phone: z.string().trim().regex(/^0[2-5]\d{8}$/, 'Enter a number like 0244123456') }),
  z.object({ type: z.literal('recent_buyers'), days: z.number().int().min(1).max(365) }),
  // Every number saved on the Unverified numbers page (blocked or let through).
  z.object({ type: z.literal('unverified_numbers') }),
  // Everybody who paid and is still waiting because the order is under review, failed or on hold.
  z.object({ type: z.literal('problem_orders') }),
  // A hand-picked list of numbers (for example the ones ticked on the Unverified numbers page).
  z.object({ type: z.literal('phones'), phones: z.array(z.string().regex(/^0[2-5]\d{8}$/)).min(1).max(300) }),
]);
export type Audience = z.infer<typeof zAudience>;
export const zChannels = z.array(z.enum(['in_app', 'sms', 'whatsapp'])).min(1, 'Choose at least one channel');
export const zMessage = z.object({
  audience: zAudience,
  kind: z.enum(['promo', 'service']),
  channels: zChannels,
  skip_told: z.boolean().optional(),
  title: z.string().trim().min(3, 'Add a short title').max(70),
  body: z.string().trim().min(3, 'Write the message').max(640),
});

export interface Recipient { userId: number | null; phone: string | null; name: string | null; optedOut: boolean }
export const WHATSAPP_LINK_LIMIT = 100;

const P = `COALESCE(u.promo_opt_out, false) AS opted_out`;
export async function resolveAudience(a: Audience): Promise<{ label: string; recipients: Recipient[] }> {
  let rows: any[] = []; let label = '';
  switch (a.type) {
    case 'all_customers':
      label = 'All customers';
      rows = await q(`SELECT u.id AS user_id, u.phone, u.full_name AS name, ${P} FROM users u WHERE u.role = 'customer' AND u.status = 'active' AND NOT EXISTS (SELECT 1 FROM agents a WHERE a.user_id = u.id)`);
      break;
    case 'everyone':
      label = 'Everyone (customers, agents and resellers)';
      rows = await q(`SELECT u.id AS user_id, u.phone, u.full_name AS name, ${P} FROM users u
        WHERE u.status = 'active' AND (u.role = 'customer' OR EXISTS (SELECT 1 FROM agents a WHERE a.user_id = u.id AND a.status IN ('active','paused')))`);
      break;
    case 'all_agents':
    case 'all_subagents':
      label = a.type === 'all_agents' ? 'All agents' : 'All resellers';
      rows = await q(`SELECT u.id AS user_id, COALESCE(NULLIF(a.phone,''), u.phone) AS phone, COALESCE(a.store_name, u.full_name) AS name, ${P}
        FROM agents a JOIN users u ON u.id = a.user_id
        WHERE a.status IN ('active','paused') AND u.status = 'active' AND (a.parent_agent_id IS ${a.type === 'all_agents' ? '' : 'NOT '}NULL)`);
      break;
    case 'idle_agents':
      label = a.days ? `Agents with no sale in the last ${a.days} day${a.days === 1 ? '' : 's'}` : 'Agents who never sold';
      rows = await q(`SELECT u.id AS user_id, COALESCE(NULLIF(a.phone,''), u.phone) AS phone, COALESCE(a.store_name, u.full_name) AS name, ${P}
        FROM agents a JOIN users u ON u.id = a.user_id WHERE a.status = 'active' AND u.status = 'active'
          AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.agent_id = a.id AND o.via_store AND NOT o.is_test AND ${a.days ? `o.paid_at > now() - make_interval(days => $1)` : `o.status = 'successful' AND $1::int = 0`}) ORDER BY a.id`, [a.days]);
      break;
    case 'agent_customers':
    case 'recent_buyers': {
      if (a.type === 'agent_customers') {
        const ag = await one('SELECT store_name, name FROM agents WHERE id = $1', [a.agent_id]);
        label = `Customers of ${ag?.store_name || ag?.name || `agent #${a.agent_id}`}`;
      } else label = `Buyers in the last ${a.days} day${a.days === 1 ? '' : 's'}`;
      rows = await q(`SELECT DISTINCT ON (k) k, user_id, phone, name, opted_out FROM (
          SELECT COALESCE(o.user_id::text, COALESCE(o.contact_phone, o.recipient_phone)) AS k, o.user_id,
                 COALESCE(u.phone, o.contact_phone, o.recipient_phone) AS phone, u.full_name AS name, ${P}, o.paid_at
            FROM orders o LEFT JOIN users u ON u.id = o.user_id
           WHERE o.paid_at IS NOT NULL AND NOT o.is_test
             AND ${a.type === 'agent_customers' ? 'o.agent_id = $1' : `o.paid_at > now() - make_interval(days => $1)`}) x
        ORDER BY k, paid_at DESC`, [a.type === 'agent_customers' ? a.agent_id : a.days]);
      break;
    }
    case 'problem_orders':
      label = 'Paid orders under review, failed or on hold';
      rows = await q(`SELECT u.id AS user_id, p.phone, u.full_name AS name, COALESCE(u.promo_opt_out, false) AS opted_out
        FROM (SELECT DISTINCT o.recipient_phone AS phone FROM orders o WHERE o.kind = 'data' AND NOT o.is_test AND o.paid_at IS NOT NULL AND o.status IN ('needs_review','queued','failed')
          AND NOT EXISTS (SELECT 1 FROM refunds r WHERE r.order_id = o.id AND r.status = 'processed')) p
        LEFT JOIN LATERAL (SELECT * FROM users x WHERE x.phone = p.phone AND x.status = 'active' ORDER BY x.id LIMIT 1) u ON true`);
      break;
    case 'unverified_numbers':
    case 'phones': {
      label = a.type === 'unverified_numbers' ? 'Unverified numbers' : `${a.phones.length} chosen number${a.phones.length === 1 ? '' : 's'}`;
      rows = await q(`SELECT u.id AS user_id, p.phone, u.full_name AS name, COALESCE(u.promo_opt_out, false) AS opted_out
        FROM (${a.type === 'unverified_numbers' ? `SELECT DISTINCT b.phone FROM blocked_numbers b WHERE NOT ${VERIFIED_SINCE}` : `SELECT unnest($1::text[]) AS phone`}) p
        LEFT JOIN LATERAL (SELECT * FROM users x WHERE x.phone = p.phone AND x.status = 'active' ORDER BY x.id LIMIT 1) u ON true`,
        a.type === 'phones' ? [a.phones] : []);
      break;
    }
    case 'single': {
      const u = await one(`SELECT u.id AS user_id, u.phone, u.full_name AS name, ${P} FROM users u WHERE u.phone = $1 AND u.status = 'active' ORDER BY u.id LIMIT 1`, [a.phone]);
      label = `One number (${a.phone})`;
      rows = [u ?? { user_id: null, phone: a.phone, name: null, opted_out: false }];
      break;
    }
  }
  const seen = new Set<string>();
  const recipients: Recipient[] = [];
  for (const r of rows) {
    const k = r.user_id ? `u${r.user_id}` : `p${r.phone}`;
    if (seen.has(k) || (!r.user_id && !r.phone)) continue;
    seen.add(k);
    recipients.push({ userId: r.user_id ? Number(r.user_id) : null, phone: r.phone && /^0[2-5]\d{8}$/.test(r.phone) ? r.phone : null, name: r.name ?? null, optedOut: !!r.opted_out });
  }
  return { label, recipients };
}

/** Promotional messages skip people who turned promotions off. Order and delivery (service) messages always go. */
/** The full list behind an audience, split into customers, agents, resellers and other numbers, for the admin to look at. */
export async function listAudience(a: Audience) {
  const { label, recipients } = await resolveAudience(a);
  const ids = recipients.map((r) => r.userId).filter((x): x is number => !!x);
  const kinds = ids.length ? await q(`SELECT u.id, CASE WHEN ag.id IS NULL THEN 'customer' WHEN ag.parent_agent_id IS NULL THEN 'agent' ELSE 'reseller' END AS kind
    FROM users u LEFT JOIN agents ag ON ag.user_id = u.id WHERE u.id = ANY($1::bigint[])`, [ids]) : [];
  const told = await alreadyTold(recipients);
  const km = new Map(kinds.map((k: any) => [Number(k.id), k.kind as string]));
  const groups: Record<string, { name: string | null; phone: string | null; told: { at: string; title: string } | null }[]> = { customer: [], agent: [], reseller: [], other: [] };
  for (const r of recipients) groups[(r.userId && km.get(r.userId)) || 'other'].push({ name: r.name, phone: r.phone, told: (r.phone && told.get(r.phone)) || null });
  return { label, total: recipients.length, groups };
}

export function applyOptOut(kind: 'promo' | 'service', list: Recipient[]) {
  const send = kind === 'promo' ? list.filter((r) => !r.optedOut) : list;
  return { send, optedOut: list.length - send.length };
}

const TOLD_DAYS = 7;
/** Who already got a text from this page in the last 7 days, and what it said. Only texts the SMS company accepted count. */
export async function alreadyTold(list: Recipient[]) {
  const phones = [...new Set(list.map((r) => r.phone).filter((p): p is string => !!p))]; if (!phones.length) return new Map<string, { at: string; title: string }>();
  const rows = await q<any>(`SELECT DISTINCT ON (d.phone) d.phone, d.created_at, c.title, c.body FROM message_deliveries d JOIN message_campaigns c ON c.id = d.campaign_id WHERE d.channel = 'sms' AND d.status = 'sent' AND d.phone = ANY($1::text[]) AND d.created_at > now() - interval '${TOLD_DAYS} days' ORDER BY d.phone, d.id DESC`, [phones]);
  return new Map(rows.map((r) => [r.phone as string, { at: new Date(r.created_at).toISOString(), title: String(r.body || r.title).slice(0, 70) }]));
}

export async function smsStatus() {
  const m = await getSetting('messaging');
  const pref = smsProvider(m?.sms_provider || 'arkesel');
  // Use the chosen company when its key is set, otherwise whichever company has a key.
  const p = pref.connected() ? pref : (Object.values(SMS_PROVIDERS).find((x) => x.connected()) ?? pref);
  return { provider: p.code, name: p.name, envKey: p.envKey, connected: p.connected(), senderId: m?.sender_id || 'AIGDATA', supportPhone: m?.support_phone || String((await getSetting('business'))?.support_phone || '').replace(/\D/g, ''), unitCostMinor: m?.sms_unit_cost_minor ?? 0 };
}

export async function previewMessage(input: { audience: Audience; kind: 'promo' | 'service'; body: string; title?: string; skip_told?: boolean }) {
  const { label, recipients } = await resolveAudience(input.audience);
  const { send: open, optedOut } = applyOptOut(input.kind, recipients); const told = await alreadyTold(open); const send = input.skip_told ? open.filter((r) => !r.phone || !told.has(r.phone)) : open;
  const sms = await smsStatus();
  const withPhone = send.filter((r) => r.phone).length;
  const parts = smsParts(input.body);
  return {
    label, total: recipients.length, optedOut, recipients: send.length, told: told.size, toldDays: TOLD_DAYS,
    inApp: send.filter((r) => r.userId).length,
    sms: { ...sms, reachable: withPhone, parts, estCostMinor: withPhone * parts * sms.unitCostMinor },
    whatsapp: { reachable: withPhone, limit: WHATSAPP_LINK_LIMIT, tooMany: withPhone > WHATSAPP_LINK_LIMIT, businessApi: false },
    sample: send.slice(0, 5).map((r) => ({ name: r.name, phone: r.phone ? `${r.phone.slice(0, 3)}•••${r.phone.slice(-3)}` : null })),
  };
}

export async function sendMessage(ctx: Ctx, input: z.infer<typeof zMessage>) {
  const { label, recipients } = await resolveAudience(input.audience);
  const { send: open, optedOut } = applyOptOut(input.kind, recipients); const told = input.skip_told ? await alreadyTold(open) : null; const send = told ? open.filter((r) => !r.phone || !told.has(r.phone)) : open;
  if (!send.length) throw conflict('Nobody to send to in this audience', 'empty_audience');
  const sms = await smsStatus();
  const wantSms = input.channels.includes('sms');
  const wantWa = input.channels.includes('whatsapp');
  if (wantSms && !sms.connected) throw conflict(`SMS is not connected. Add ${sms.envKey} in Render to send text messages.`, 'sms_not_connected');
  const phones = [...new Set(send.map((r) => r.phone).filter((p): p is string => !!p))];
  if (wantWa && phones.length > WHATSAPP_LINK_LIMIT) throw conflict(`WhatsApp links are for small lists (up to ${WHATSAPP_LINK_LIMIT} people). Choose a smaller audience or use SMS.`, 'whatsapp_too_many');
  const parts = smsParts(input.body);
  const text = `${input.title}\n${input.body}`;

  const campaign = await tx(async (db) => {
    const c = await one(`INSERT INTO message_campaigns (kind, audience, audience_label, channels, title, body, recipients, opted_out, sms_provider, est_cost_minor, created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [input.kind, input.audience, label, input.channels, input.title, input.body, send.length, optedOut, wantSms ? sms.provider : null, wantSms ? phones.length * smsParts(text) * sms.unitCostMinor : 0, ctx.user!.id], db);
    const id = Number(c!.id);
    if (input.channels.includes('in_app')) {
      const users = send.filter((r) => r.userId);
      for (let i = 0; i < users.length; i += 500) {
        const chunk = users.slice(i, i + 500);
        await db.query(`INSERT INTO notifications (user_id, type, title, body, channel, status) SELECT unnest($1::bigint[]), $2, $3, $4, 'in_app', 'sent'`,
          [chunk.map((r) => r.userId), input.kind === 'promo' ? 'promo' : 'message', input.title, input.body]);
        await db.query(`INSERT INTO message_deliveries (campaign_id, user_id, channel, status) SELECT $1, unnest($2::bigint[]), 'in_app', 'sent'`, [id, chunk.map((r) => r.userId)]);
      }
      await db.query('UPDATE message_campaigns SET in_app_sent = $2 WHERE id = $1', [id, users.length]);
    }
    await audit(ctx, 'message.send', 'message_campaign', id, null, { audience: label, kind: input.kind, channels: input.channels, recipients: send.length }, db);
    return id;
  });

  const userIds = send.filter((r) => r.userId).map((r) => r.userId!) as number[];
  if (input.channels.includes('in_app') && userIds.length) {
    for (let i = 0; i < userIds.length; i += 1000) {
      await queueUserPush(userIds.slice(i, i + 1000), { title: input.title, body: input.body.slice(0, 160), url: '/account/inbox', tag: `msg-${campaign}` }, `msg:${campaign}:${i}`).catch(() => {});
    }
  }

  let smsSent = 0, smsFailed = 0;
  if (wantSms) {
    const p = smsProvider(sms.provider);
    for (let i = 0; i < phones.length; i += 100) {
      const batch = phones.slice(i, i + 100);
      const r = await p.send(batch, text, sms.senderId);
      if (r.ok) smsSent += batch.length; else smsFailed += batch.length;
      await q(`INSERT INTO message_deliveries (campaign_id, phone, channel, status, error) SELECT $1, unnest($2::text[]), 'sms', $3, $4`, [campaign, batch, r.ok ? 'sent' : 'failed', r.ok ? null : r.message]);
    }
    await q('UPDATE message_campaigns SET sms_sent = $2, sms_failed = $3 WHERE id = $1', [campaign, smsSent, smsFailed]);
  }

  let whatsapp: { name: string | null; phone: string; link: string }[] = [];
  if (wantWa) {
    whatsapp = send.filter((r) => r.phone).map((r) => ({ name: r.name, phone: r.phone!, link: waLink(r.phone!, text) }));
    await q(`INSERT INTO message_deliveries (campaign_id, phone, channel, status) SELECT $1, unnest($2::text[]), 'whatsapp', 'prepared'`, [campaign, whatsapp.map((w) => w.phone)]);
    await q('UPDATE message_campaigns SET whatsapp_links = $2 WHERE id = $1', [campaign, whatsapp.length]);
  }
  return { id: campaign, label, recipients: send.length, optedOut, inApp: input.channels.includes('in_app') ? userIds.length : 0, sms: { sent: smsSent, failed: smsFailed, parts }, whatsapp };
}
