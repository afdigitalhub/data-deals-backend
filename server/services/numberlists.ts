// "Check many numbers": somebody pastes up to 100 MTN numbers and leaves. The site keeps asking the network about each one in the
// background, and the list shows which are ready to order. It only asks: nothing is ordered or charged.
import { one, q } from '../db/pool.js';
import { accessToken, humanCode, safeEqual } from '../lib/crypto.js';
import { log } from '../lib/log.js';
import { HttpError, notFound, type Ctx } from '../http/core.js';
import { agentBySlug } from './agents.js';
import { detectNetwork, normPhone } from './bulk.js';
import { askSika } from './numbers.js';
import { notify } from './notify.js';
import { queueUserPush } from './push.js';

export const LIST_MAX = 100;
/** Data Sika is asked about a few numbers side by side, so a long list never floods it. */
const LANES = 4; const PER_ROUND = 12;

export async function makeNumberList(ctx: Ctx, text: string, storeSlug: string | null) {
  const phones: string[] = []; const skipped: { raw: string; why: string }[] = [];
  // One number on each line, or separated by commas. A size written after the number is ignored here.
  for (const raw of text.split(/[\r\n,;]+/).map((x) => x.trim()).filter(Boolean)) {
    const m = /(?:\+?233|0)?[\s-]*[2-5](?:[\s-]*\d){8}/.exec(raw.replace(/^\d{1,3}[.)]\s+/, '')); const phone = m ? normPhone(m[0]) : null;
    if (!phone) { skipped.push({ raw: raw.slice(0, 30), why: 'Not a Ghana number' }); continue; }
    if ((await detectNetwork(phone)) !== 'MTN') { skipped.push({ raw: phone, why: 'Not MTN. It needs no check, you can order it now' }); continue; }
    if (!phones.includes(phone)) phones.push(phone);
  }
  if (!phones.length) throw new HttpError(400, skipped.length ? 'No MTN numbers in this list. Only MTN numbers need a check.' : 'Type at least one number', 'no_numbers');
  if (phones.length > LIST_MAX) throw new HttpError(400, `Up to ${LIST_MAX} numbers at a time`, 'too_many');
  const store = storeSlug ? await agentBySlug(storeSlug) : undefined;
  // Asked again: the clock starts again. A number found ready more than a day ago is checked again too.
  await q(`INSERT INTO number_checks (phone) SELECT unnest($1::text[]) ON CONFLICT (phone) DO UPDATE SET asked_at = now(),
      status = CASE WHEN number_checks.status = 'ready' AND number_checks.ready_at > now() - interval '24 hours' THEN 'ready' ELSE 'checking' END,
      checked_at = CASE WHEN number_checks.checked_at > now() - interval '1 minute' THEN number_checks.checked_at END`, [phones]);
  // Numbers we have delivered to are known already.
  await q(`UPDATE number_checks SET status = 'ready', ready_at = now(), checked_at = now() WHERE phone = ANY($1::text[]) AND status <> 'ready'
      AND (EXISTS (SELECT 1 FROM orders o WHERE o.recipient_phone = phone AND o.network_code = 'MTN' AND o.status = 'successful') OR EXISTS (SELECT 1 FROM verified_numbers v WHERE v.phone = number_checks.phone))`, [phones]);
  const ready = await q<{ phone: string }>(`SELECT phone FROM number_checks WHERE phone = ANY($1::text[]) AND status = 'ready'`, [phones]);
  const ref = 'NL' + humanCode(8);
  await q(`INSERT INTO number_lists (reference, user_id, store_slug, phones, told) VALUES ($1,$2,$3,$4,$5)`, [ref, ctx.user?.id ?? null, store?.slug ?? null, phones, ready.map((r) => r.phone)]);
  void checkDueNumbers(phones).catch((e) => log.warn('number list first check failed', { err: e }));
  return { ...(await present((await one('SELECT * FROM number_lists WHERE reference = $1', [ref]))!)), skipped };
}

async function present(l: any) {
  const rows = await q(`SELECT phone, status, checked_at, asked_at < now() - interval '7 days' AS stopped FROM number_checks WHERE phone = ANY($1::text[])`, [l.phones]);
  const by = new Map(rows.map((r) => [r.phone, r]));
  const numbers = (l.phones as string[]).map((p) => { const r = by.get(p); return { phone: p, status: r?.status ?? 'checking', checkedAt: r?.checked_at ?? null, stopped: !!r?.stopped && r?.status !== 'ready' }; });
  const n = (s: string) => numbers.filter((x) => x.status === s).length;
  return { reference: l.reference, token: accessToken('numbers', l.reference), createdAt: l.created_at, numbers, ready: n('ready'), checking: n('checking'), refused: n('refused') };
}
export async function readNumberList(ref: string, token: string) {
  if (!/^NL[A-Z0-9]{8}$/.test(ref) || !safeEqual(token, accessToken('numbers', ref))) throw notFound('List not found');
  const l = await one('SELECT * FROM number_lists WHERE reference = $1', [ref]); if (!l) throw notFound('List not found');
  return present(l);
}
export async function myNumberList(ctx: Ctx) {
  const l = await one(`SELECT * FROM number_lists WHERE user_id = $1 AND created_at > now() - interval '14 days' ORDER BY id DESC LIMIT 1`, [ctx.user!.id]);
  return { list: l ? await present(l) : null };
}

/**
 * Asks about the numbers that are due: every 2 minutes in the first half hour, then every 10 minutes, for a week.
 * A number the network refused is asked about again every 3 hours, because MTN can accept it later.
 */
export async function checkDueNumbers(only?: string[]): Promise<number> {
  const due = await q<{ phone: string }>(`UPDATE number_checks SET checked_at = now(), checks = checks + 1 WHERE phone IN (
      SELECT phone FROM number_checks WHERE status <> 'ready' AND asked_at > now() - interval '7 days' AND ($1::text[] IS NULL OR phone = ANY($1::text[]))
        AND (checked_at IS NULL OR checked_at < now() - CASE WHEN status = 'refused' THEN interval '3 hours' WHEN asked_at > now() - interval '30 minutes' THEN interval '2 minutes' WHEN checks > 30 THEN interval '1 hour' ELSE interval '10 minutes' END)
      ORDER BY checked_at NULLS FIRST LIMIT $2 FOR UPDATE SKIP LOCKED) RETURNING phone`, [only ?? null, PER_ROUND]);
  const ready: string[] = []; const queue = due.map((d) => d.phone);
  await Promise.all(Array.from({ length: LANES }, async () => {
    for (let p = queue.shift(); p; p = queue.shift()) {
      const a = await askSika(p).catch(() => null); if (!a) continue; // no answer: it stays on the list and is asked again
      if (a.status === 'verified') { if ((await q(`UPDATE number_checks SET status = 'ready', ready_at = now() WHERE phone = $1 AND status <> 'ready' RETURNING phone`, [p])).length) ready.push(p); }
      else await q(`UPDATE number_checks SET status = $2 WHERE phone = $1 AND status <> 'ready'`, [p, a.pending ? 'checking' : 'refused']);
    }
  }));
  if (ready.length) { await tellReady(ready); await (await import('./supplierready.js')).tellOwnerReady(ready).catch(() => {}); }
  return due.length;
}

/** One message to each person for the numbers that just became ready. Never the same number twice for one list. */
async function tellReady(phones: string[]) {
  const lists = await q(`UPDATE number_lists l SET told = l.told || ARRAY(SELECT p FROM unnest(l.phones) p WHERE p = ANY($1::text[]) AND NOT p = ANY(l.told))
      WHERE l.phones && $1::text[] AND l.created_at > now() - interval '7 days' RETURNING l.reference, l.user_id, l.store_slug, l.phones, (SELECT array_agg(p) FROM unnest(l.phones) p WHERE p = ANY($1::text[])) AS now_ready`, [phones]);
  const by = new Map<number, Set<string>>();
  for (const l of lists) if (l.user_id) { const s = by.get(Number(l.user_id)) ?? new Set<string>(); for (const p of l.now_ready ?? []) s.add(p); by.set(Number(l.user_id), s); }
  for (const [userId, s] of by) {
    const list = [...s]; const title = list.length === 1 ? `${list[0]} is ready` : `${list.length} numbers are ready`;
    const body = `${list.slice(0, 3).join(', ')}${list.length > 3 ? ` and ${list.length - 3} more` : ''} can receive MTN data now. Open Verify numbers to order.`;
    await notify({ userId, type: 'numbers_ready', title, body }).catch(() => {});
    await queueUserPush([userId], { title, body, url: '/number-check?many=1', tag: 'numbers-ready' }, `numbers:${userId}:${list[0]}:${Date.now()}`).catch(() => {});
  }
}
