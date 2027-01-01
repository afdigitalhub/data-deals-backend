// Birthdays of agents and sub-agents for the owner: who is next, one SMS and one free bundle for each person each year.
import { one, q, tx } from '../db/pool.js';
import { HttpError, conflict, notFound, type Ctx } from '../http/core.js';
import { humanCode } from '../lib/crypto.js';
import { audit } from './audit.js';
import { detectNetwork } from './bulk.js';
import { claimFree } from './freecodes.js';
import { smsStatus } from './messaging.js';
import { getSetting, putSetting } from './settings.js';
import { smsParts, smsProvider } from './sms.js';

export const BIRTHDAY_TEXT = 'Happy birthday {name}! AIG Data wishes you a blessed year ahead. Thank you for selling with us.';
const first = (n: unknown) => String(n || '').trim().split(/\s+/)[0]?.slice(0, 20) || 'friend';
const words = (text: string, name: unknown) => text.replace(/\{name\}/gi, first(name));
const PHONE = `COALESCE(u.phone, a.phone)`;
const day = (d = new Date()) => d.toISOString().slice(0, 10);

export async function birthdayList(now = new Date()) {
  const s: any = await getSetting('agents'); const year = now.getUTCFullYear(); const t0 = Date.parse(day(now));
  const rows = await q<any>(`SELECT a.id, a.name, a.store_name, a.parent_agent_id IS NOT NULL AS sub, a.birth_date, ${PHONE} AS phone, b.sms_at, c.claimed_at, c.claimed_phone, o.reference, o.status AS order_status, o.product_snapshot->>'name' AS gift
    FROM agents a LEFT JOIN users u ON u.id = a.user_id LEFT JOIN agent_birthdays b ON b.agent_id = a.id AND b.year = $1 LEFT JOIN free_codes c ON c.id = b.free_code_id LEFT JOIN orders o ON o.id = c.claimed_order_id
    WHERE a.birth_date IS NOT NULL AND a.status IN ('active','paused') AND a.removed_at IS NULL`, [year]);
  const people = rows.map((x) => { const md = String(x.birth_date).slice(5, 10); const at = (y: number) => Date.parse(`${y}-${md === '02-29' && new Date(Date.UTC(y, 1, 29)).getUTCMonth() !== 1 ? '02-28' : md}`); let d = Math.round((at(year) - t0) / 86_400_000); const passed = d < 0 && d >= -7 ? -d : 0; if (d < -7) d = Math.round((at(year + 1) - t0) / 86_400_000);
    const lost = ['failed', 'refund_pending', 'refunded'].includes(x.order_status);
    return { id: Number(x.id), name: x.name, store: x.store_name, sub: !!x.sub, phone: x.phone, birthDate: x.birth_date, days: d, passed, open: d <= 0, smsAt: x.sms_at, gift: x.claimed_at && !lost ? { name: x.gift, phone: x.claimed_phone, reference: x.reference, delivered: x.order_status === 'successful' } : null }; }).sort((a, b) => a.days - b.days);
  const none = (await one<{ n: number }>(`SELECT count(*)::int AS n FROM agents WHERE birth_date IS NULL AND status = 'active' AND removed_at IS NULL`))!.n; const sms = await smsStatus(); const text = s?.birthday_text || BIRTHDAY_TEXT;
  const bundles = (await q<any>(`SELECT id, network_code, name, data_mb, price_minor FROM products WHERE kind = 'data' AND status = 'live' AND NOT sold_out AND COALESCE(category,'') <> 'express' AND data_mb <= 10240 ORDER BY network_code, data_mb`)).map((p) => ({ id: Number(p.id), network: p.network_code, name: p.name, priceMinor: Number(p.price_minor) }));
  return { people, withoutDate: none, smsOn: sms.connected, auto: !!s?.birthday_sms, text, sample: words(text, 'Ama'), parts: smsParts(words(text, 'Ama')), bundles };
}
/** One SMS a year. The year is marked first and given back if the message did not go, so two taps never send two. */
export async function birthdaySms(ctx: Ctx | null, agentId: number, now = new Date()) {
  const sms = await smsStatus(); if (!sms.connected) throw new HttpError(409, 'SMS is not connected, so nothing was sent.', 'sms_not_connected');
  const a = await one<any>(`SELECT a.id, a.name, ${PHONE} AS phone FROM agents a LEFT JOIN users u ON u.id = a.user_id WHERE a.id = $1`, [agentId]); if (!a) throw notFound('Agent not found'); if (!a.phone) throw conflict('There is no phone number for this person.');
  const year = now.getUTCFullYear(); const mark = await one(`INSERT INTO agent_birthdays (agent_id, year, sms_at) VALUES ($1,$2,now()) ON CONFLICT (agent_id, year) DO UPDATE SET sms_at = now() WHERE agent_birthdays.sms_at IS NULL RETURNING agent_id`, [a.id, year]); if (!mark) throw conflict('The birthday SMS was sent to this person already.', 'sent_already');
  const r = await smsProvider(sms.provider).send([a.phone], words((await getSetting('agents') as any)?.birthday_text || BIRTHDAY_TEXT, a.name), sms.senderId);
  if (!r.ok) { await q('UPDATE agent_birthdays SET sms_at = NULL WHERE agent_id = $1 AND year = $2', [a.id, year]); throw new HttpError(502, `The SMS did not go. ${r.message}`.slice(0, 300), 'sms_failed'); }
  await audit(ctx, 'birthday.sms', 'agent', a.id, null, { to: a.phone }); return { to: a.phone as string };
}
/** One free bundle a year. The same one-time code is used when it has to be sent again, so it is never given twice. */
export async function birthdayGift(ctx: Ctx, agentId: number, productId: number, now = new Date()) {
  const a = await one<any>(`SELECT a.id, ${PHONE} AS phone FROM agents a LEFT JOIN users u ON u.id = a.user_id WHERE a.id = $1`, [agentId]); if (!a) throw notFound('Agent not found'); if (!a.phone) throw conflict('There is no phone number for this person.');
  const p = await one<any>(`SELECT * FROM products WHERE id = $1 AND kind = 'data' AND status = 'live' AND NOT sold_out AND COALESCE(category,'') <> 'express' AND data_mb <= 10240`, [productId]); if (!p) throw conflict('That bundle is not on sale now. Choose another one.');
  if ((await detectNetwork(a.phone)) !== p.network_code) throw new HttpError(400, `${a.phone} is not on that network. Choose a bundle of the right network.`, 'wrong_network'); const year = now.getUTCFullYear();
  const code = await tx(async (db) => {
    await db.query('INSERT INTO agent_birthdays (agent_id, year) VALUES ($1,$2) ON CONFLICT DO NOTHING', [a.id, year]); const b = (await one<any>('SELECT * FROM agent_birthdays WHERE agent_id = $1 AND year = $2 FOR UPDATE', [a.id, year], db))!;
    if (b.free_code_id) return (await one<{ code: string }>('SELECT code FROM free_codes WHERE id = $1', [b.free_code_id], db))!.code;
    const batch = (await one<any>(`INSERT INTO free_batches (owner_agent_id, created_by, product_id, network_code, data_mb, qty, cost_each_minor, pay_from, expires_at) VALUES (NULL,$1,$2,$3,$4,1,$5,'platform', now() + interval '60 days') RETURNING id`, [Number(ctx.user!.id), p.id, p.network_code, p.data_mb, Number(p.price_minor) + Number(p.fee_minor)], db))!;
    const c = (await one<any>('INSERT INTO free_codes (batch_id, code) VALUES ($1,$2) RETURNING id, code', [batch.id, humanCode(8)], db))!; await db.query('UPDATE agent_birthdays SET free_code_id = $3 WHERE agent_id = $1 AND year = $2', [a.id, year, c.id]); return c.code as string;
  });
  const r = await claimFree(ctx, { code, phone: a.phone }, true); await audit(ctx, 'birthday.gift', 'agent', a.id, null, { to: a.phone, product: p.name, order: r.reference }); return { to: a.phone as string, name: p.name as string, reference: r.reference };
}
export async function birthdaySettings(ctx: Ctx, auto: boolean, text: string) {
  const s: any = await getSetting('agents'); await putSetting('agents', { ...s, birthday_sms: auto, birthday_text: text }, Number(ctx.user!.id)); await audit(ctx, 'settings.update', 'setting', 'agents', { birthday_sms: !!s?.birthday_sms, birthday_text: s?.birthday_text }, { birthday_sms: auto, birthday_text: text });
}
