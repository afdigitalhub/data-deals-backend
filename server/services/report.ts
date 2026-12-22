import { one, q } from '../db/pool.js';
import { log } from '../lib/log.js';
import { enqueue, registerJob } from './jobs.js';
import { queueUserPush, type PushMessage } from './push.js';
import { emailConfigured, sendEmail } from './notify.js';
import { buildChannelPost } from './channelpost.js';

/**
 * Daily business report for the owners: yesterday's orders and sales, sent to their phones each morning
 * and shown at the top of the admin dashboard. Ghana is on UTC all year, so a UTC day is a Ghana day.
 */
const PAID_STATUSES = ['paid', 'queued', 'processing', 'needs_review', 'successful', 'failed', 'refund_pending', 'refunded'];

export const isoDay = (d: Date) => d.toISOString().slice(0, 10);

export interface DailyReport {
  day: string;
  orders: number;
  delivered: number;
  salesMinor: number;
  waiting: number;
  review: number;
  failed: number;
  refunded: number;
  topNetwork: string | null;
  deposits: number;
  depositsMinor: number;
  newCustomers: number;
}

export async function dailyReport(day: string): Promise<DailyReport> {
  const r = await one(`SELECT
      count(*) FILTER (WHERE status = ANY($2::text[]))::int AS orders,
      count(*) FILTER (WHERE status = 'successful')::int AS delivered,
      COALESCE(sum(total_minor) FILTER (WHERE status = 'successful'), 0)::bigint AS sales_minor,
      count(*) FILTER (WHERE status IN ('paid', 'queued', 'processing'))::int AS waiting,
      count(*) FILTER (WHERE status = 'needs_review')::int AS review,
      count(*) FILTER (WHERE status = 'failed')::int AS failed,
      count(*) FILTER (WHERE status IN ('refund_pending', 'refunded'))::int AS refunded
    FROM orders WHERE is_test = false AND created_at >= $1::date AND created_at < $1::date + 1`, [day, PAID_STATUSES]);
  const top = await one(`SELECT network_code FROM orders WHERE is_test = false AND status = 'successful'
      AND created_at >= $1::date AND created_at < $1::date + 1 GROUP BY network_code ORDER BY count(*) DESC, network_code LIMIT 1`, [day]);
  const dep = await one(`SELECT count(*)::int AS n, COALESCE(sum(amount_minor), 0)::bigint AS total FROM wallet_deposits
      WHERE status = 'success' AND created_at >= $1::date AND created_at < $1::date + 1`, [day]);
  const nu = await one(`SELECT count(*)::int AS n FROM users WHERE role = 'customer' AND created_at >= $1::date AND created_at < $1::date + 1`, [day]);
  return {
    day,
    deposits: Number(dep?.n ?? 0),
    depositsMinor: Number(dep?.total ?? 0),
    newCustomers: Number(nu?.n ?? 0),
    orders: Number(r?.orders ?? 0),
    delivered: Number(r?.delivered ?? 0),
    salesMinor: Number(r?.sales_minor ?? 0),
    waiting: Number(r?.waiting ?? 0),
    review: Number(r?.review ?? 0),
    failed: Number(r?.failed ?? 0),
    refunded: Number(r?.refunded ?? 0),
    topNetwork: top?.network_code ?? null,
  };
}

const NETWORK_NAME: Record<string, string> = { MTN: 'MTN', TELECEL: 'Telecel', AT: 'AT' };
const ghs = (minor: number) => `GHS ${(minor / 100).toFixed(2).replace(/\.00$/, '')}`;
const dayLabel = (day: string) => new Date(day + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

export function reportMessage(r: DailyReport): PushMessage {
  const title = `AIG Data report, ${dayLabel(r.day)}`;
  const extra: string[] = [];
  if (r.deposits) extra.push(`${r.deposits} deposit${r.deposits === 1 ? '' : 's'} (${ghs(r.depositsMinor)})`);
  if (r.newCustomers) extra.push(`${r.newCustomers} new customer${r.newCustomers === 1 ? '' : 's'}`);
  if (!r.orders) return { title, body: (extra.length ? extra.join(' · ') + '. ' : '') + 'No paid orders that day. Share your flyer or price list today to bring in customers.', url: '/admin', tag: 'owner-report' };
  const parts: string[] = [`${r.orders} order${r.orders === 1 ? '' : 's'}`, `${ghs(r.salesMinor)} delivered sales`, `${r.delivered} delivered`];
  if (r.waiting) parts.push(`${r.waiting} still processing`);
  if (r.review) parts.push(`${r.review} to check`);
  if (r.failed) parts.push(`${r.failed} failed`);
  if (r.refunded) parts.push(`${r.refunded} refunded`);
  parts.push(...extra);
  let body = parts.join(' · ');
  if (r.topNetwork) body += `. Top network: ${NETWORK_NAME[r.topNetwork] ?? r.topNetwork}.`;
  if (r.failed || r.review) body += ' Open the dashboard to sort them out.';
  return { title, body, url: '/admin', tag: 'owner-report' };
}

async function ownerIds() {
  const rows = await q(`SELECT id FROM users WHERE role IN ('owner', 'admin') AND status = 'active'`);
  return rows.map((u) => Number(u.id));
}

/** Called every few minutes by the worker: from 7am, queue yesterday's report once. */
export async function scheduleOwnerReport(now = new Date()) {
  if (now.getUTCHours() < 7) return;
  const day = isoDay(new Date(now.getTime() - 86_400_000));
  await enqueue('owner_report', { day }, { uniqueKey: `owner-report:${day}`, maxAttempts: 2 });
}

registerJob('owner_report', async (p) => {
  const owners = await q(`SELECT id, email, full_name FROM users WHERE role IN ('owner', 'admin') AND status = 'active'`);
  const ids = owners.map((u) => Number(u.id));
  if (!ids.length) return;
  const msg = reportMessage(await dailyReport(String(p.day)));
  // 1) In-app inbox (always works), 2) phone push when set up, 3) email when an email service is connected.
  // Each owner gets it with a Twi good-morning and their own first name.
  const hello = (full: unknown) => { const f = String(full || '').trim().split(/\s+/)[0]; return f ? `Maakye, ${f}` : 'Maakye'; };
  for (const o of owners) {
    await q(`INSERT INTO notifications (user_id, order_id, type, title, body, channel, status) VALUES ($1, NULL, 'owner_report', $2, $3, 'in_app', 'sent')`, [Number(o.id), `${hello(o.full_name)} · ${msg.title}`, msg.body]);
  }
  // The WhatsApp channel post for today, ready to copy. WhatsApp only lets a person post to a channel.
  try {
    const post = await buildChannelPost();
    for (const id of ids) {
      await q(`INSERT INTO notifications (user_id, order_id, type, title, body, channel, status) VALUES ($1, NULL, 'channel_post', $2, $3, 'in_app', 'sent')`, [id, "Today's WhatsApp channel post is ready", post]);
    }
    await queueUserPush(ids, { title: "Today's channel post is ready", body: 'Open your dashboard, tap Copy, and post it to the WhatsApp channel.', url: '/admin', tag: 'channel-post' }, `channel-post-push:${p.day}`);
  } catch (e) { log.warn('channel post failed', { err: e }); }
  for (const o of owners) await queueUserPush([Number(o.id)], { ...msg, title: `${hello(o.full_name)} ☀️ Yesterday on AIG Data` }, `owner-report-push:${p.day}:${o.id}`).catch((e) => log.warn('owner report push failed', { err: e }));
  if (emailConfigured()) for (const o of owners) if (o.email) await sendEmail(String(o.email), msg.title, `${msg.body}\n\nOpen your dashboard: /admin`);
  log.info('owner report queued', { day: p.day, owners: ids.length });
});
