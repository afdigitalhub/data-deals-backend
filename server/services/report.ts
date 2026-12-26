import { audit, auditLines } from './books.js';
import { one, q } from '../db/pool.js';
import { daySummary, summaryText } from './daysummary.js';
import { businessRecord, recordText, recordTitle } from './records.js';
import { log } from '../lib/log.js';
import { enqueue, registerJob } from './jobs.js';
import { queueUserPush } from './push.js';
import { alertEmailList, emailConfigured, sendEmail } from './notify.js';
import { getSetting } from './settings.js';
import { config } from '../config.js';
import { buildChannelPost } from './channelpost.js';
import { morningDue, sendMorningReport } from './morning.js';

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

const ghs = (minor: number) => `GHS ${(minor / 100).toFixed(2).replace(/\.00$/, '')}`;
const dayLabel = (day: string) => new Date(day + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

/** Everybody who gets the reports by email: the owners and the alert addresses in Settings. Empty when no email service is connected. */
async function reportEmails(owners: any[]): Promise<Set<string>> {
  if (!emailConfigured()) return new Set();
  const n = await getSetting('notifications');
  return new Set<string>([...owners.map((o: any) => String(o.email || '').trim().toLowerCase()).filter(Boolean), ...alertEmailList(n?.admin_alert_email)]);
}

async function ownerIds() {
  const rows = await q(`SELECT id FROM users WHERE role IN ('owner', 'admin') AND status = 'active'`);
  return rows.map((u) => Number(u.id));
}

/** Called every few minutes by the worker: from the chosen hour, queue yesterday's report once. */
export async function scheduleOwnerReport(now = new Date()) {
  const day = await morningDue(now); if (!day) return;
  await enqueue('owner_report', { day }, { uniqueKey: `owner-report:${day}`, maxAttempts: 5 });
}

registerJob('owner_report', async (p) => {
  const day = String(p.day); const ids = await ownerIds(); if (!ids.length) return;
  await sendMorningReport(day);
  // Once per day, also when this job has to run again: the WhatsApp channel post, and on Mondays the full week that just ended.
  const once = async (type: string, title: string, body: string) => { let sent = false; for (const id of ids) { if (await one(`SELECT 1 FROM notifications WHERE user_id = $1 AND type = $2 AND title = $3 AND created_at > now() - interval '20 hours' LIMIT 1`, [id, type, title])) continue; await q(`INSERT INTO notifications (user_id, order_id, type, title, body, channel, status) VALUES ($1, NULL, $2, $3, $4, 'in_app', 'sent')`, [id, type, title, body]); sent = true; } return sent; };
  try {
    await once('channel_post', "Today's WhatsApp channel post is ready", await buildChannelPost());
    await queueUserPush(ids, { title: "Today's channel post is ready", body: 'Open your dashboard, tap Copy, and post it to the WhatsApp channel.', url: '/admin', tag: 'channel-post' }, `channel-post-push:${day}`);
  } catch (e) { log.warn('channel post failed', { err: e }); }
  if (new Date(day + 'T12:00:00Z').getUTCDay() === 0) {
    const rec = await businessRecord('week', day).catch((e) => { log.warn('record failed', { err: e }); return null; });
    if (rec) { const title = `Final ${recordTitle(rec).replace(/^./, (c) => c.toLowerCase())}`;
      if (await once('owner_report', title, recordText(rec))) for (const e of await reportEmails(await q(`SELECT email FROM users WHERE id = ANY($1)`, [ids]))) await sendEmail(e, title, `${recordText(rec)}\n\nOpen your dashboard: ${config.publicBaseUrl}/admin`); }
  }
});

// ---------- End of day totals (about 11:45pm Ghana time), so the owner can match them with Paystack ----------
/** Called every minute by the worker: from 11:58pm, queue today's closing totals once. */
export async function scheduleEndOfDayReport(now = new Date()) {
  // Sent from 11:54pm (the worker checks every 5 minutes). Missed because of an update? It is sent in the first hour after midnight, once.
  const last = now.getUTCHours() === 23 && now.getUTCMinutes() >= 54; const justAfter = now.getUTCHours() === 0;
  if (!last && !justAfter) return;
  const day = isoDay(last ? now : new Date(now.getTime() - 86_400_000));
  await enqueue('owner_eod', { day }, { uniqueKey: `owner-eod:${day}`, maxAttempts: 2 });
}

export async function endOfDayTotals(day: string) {
  const pay = await one(`SELECT count(*)::int AS n, COALESCE(sum(amount_minor), 0)::bigint AS total FROM payments WHERE status = 'success' AND NOT is_test AND created_at >= $1::date AND created_at < $1::date + 1`, [day]);
  const o = await one(`SELECT
      count(*) FILTER (WHERE status = ANY($2::text[]))::int AS orders,
      count(*) FILTER (WHERE status = 'successful')::int AS delivered,
      COALESCE(sum(total_minor) FILTER (WHERE status = 'successful'), 0)::bigint AS delivered_minor,
      COALESCE(sum((product_snapshot->>'data_mb')::numeric) FILTER (WHERE status = 'successful' AND kind = 'data'), 0)::numeric AS delivered_mb,
      count(*) FILTER (WHERE status IN ('paid','queued','processing','needs_review'))::int AS open_n,
      count(*) FILTER (WHERE status = 'failed')::int AS failed,
      count(*) FILTER (WHERE payment_source = 'wallet' AND status = ANY($2::text[]))::int AS wallet_n
    FROM orders WHERE is_test = false AND created_at >= $1::date AND created_at < $1::date + 1`, [day, PAID_STATUSES]);
  const dep = await one(`SELECT count(*)::int AS n, COALESCE(sum(amount_minor), 0)::bigint AS total FROM wallet_deposits WHERE status = 'success' AND NOT is_test AND paid_at >= $1::date AND paid_at < $1::date + 1`, [day]);
  const sup = await q(`SELECT COALESCE(s.name, 'Not sent to a supplier') AS name, count(*) FILTER (WHERE o.status = 'successful')::int AS n,
      COALESCE(sum(o.total_minor) FILTER (WHERE o.status = 'successful'), 0)::bigint AS sales
    FROM orders o LEFT JOIN suppliers s ON s.id = o.supplier_id WHERE o.is_test = false AND o.created_at >= $1::date AND o.created_at < $1::date + 1 AND o.status = ANY($2::text[]) GROUP BY 1 ORDER BY 3 DESC`, [day, PAID_STATUSES]);
  return { day, paystackN: Number(pay?.n ?? 0), paystackMinor: Number(pay?.total ?? 0), orders: Number(o?.orders ?? 0), delivered: Number(o?.delivered ?? 0), deliveredMinor: Number(o?.delivered_minor ?? 0),
    deliveredGb: Math.round(Number(o?.delivered_mb ?? 0) / 102.4) / 10, open: Number(o?.open_n ?? 0), failed: Number(o?.failed ?? 0), walletN: Number(o?.wallet_n ?? 0),
    depositsN: Number(dep?.n ?? 0), depositsMinor: Number(dep?.total ?? 0), suppliers: sup.map((s: any) => ({ name: String(s.name), n: Number(s.n), salesMinor: Number(s.sales) })) };
}

registerJob('owner_eod', async (p) => {
  const owners = await q(`SELECT id, email FROM users WHERE role IN ('owner', 'admin') AND status = 'active'`);
  const ids = owners.map((u) => Number(u.id));
  if (!ids.length) return;
  const t = await endOfDayTotals(String(p.day));
  const lines = [
    `Paystack received: ${t.paystackN} payment${t.paystackN === 1 ? '' : 's'}, ${ghs(t.paystackMinor)} (before Paystack fees)`,
    t.walletN ? `Paid from the site wallet: ${t.walletN} order${t.walletN === 1 ? '' : 's'}` : '',
    t.depositsN ? `Wallet top-ups: ${t.depositsN} (${ghs(t.depositsMinor)})` : '',
    `Orders: ${t.orders}. Delivered: ${t.delivered} (${t.deliveredGb}GB, ${ghs(t.deliveredMinor)})`,
    t.open ? `Still waiting or to check: ${t.open}` : '', t.failed ? `Failed: ${t.failed}` : '',
    ...t.suppliers.map((s) => `${s.name}: ${s.n} delivered, ${ghs(s.salesMinor)}`),
  ].filter(Boolean);
  // Extra detail for the daily audit: what went wrong, money owed to agents, and chats left waiting.
  const failedRows = await q(`SELECT reference, recipient_phone, status FROM orders WHERE NOT is_test AND status IN ('failed','refund_pending','refunded') AND created_at >= $1::date AND created_at < $1::date + 1 ORDER BY created_at LIMIT 15`, [t.day]);
  const wd = await one(`SELECT count(*) FILTER (WHERE status IN ('requested','processing'))::int AS open_n, COALESCE(sum(amount_minor - COALESCE(fee_minor,0)) FILTER (WHERE status IN ('requested','processing')), 0)::bigint AS open_minor,
      count(*) FILTER (WHERE status = 'paid' AND processed_at >= $1::date AND processed_at < $1::date + 1)::int AS paid_n,
      COALESCE(sum(amount_minor - COALESCE(fee_minor,0)) FILTER (WHERE status = 'paid' AND processed_at >= $1::date AND processed_at < $1::date + 1), 0)::bigint AS paid_minor FROM agent_withdrawals`, [t.day]);
  const chats = await one(`SELECT count(*)::int AS n FROM chat_conversations c WHERE c.status = 'open' AND EXISTS (SELECT 1 FROM chat_messages m WHERE m.conversation_id = c.id AND m.sender = 'customer' AND m.id > c.staff_last_read_id)`);
  const refunds = await one(`SELECT count(*)::int AS n, COALESCE(sum(amount_minor),0)::bigint AS total FROM refunds WHERE status = 'processed' AND processed_at >= $1::date AND processed_at < $1::date + 1`, [t.day]);
  const more = [
    refunds?.n ? `Refunded to customers: ${refunds.n} (${ghs(Number(refunds.total))})` : '',
    wd?.paid_n ? `Agent withdrawals paid today: ${wd.paid_n} (${ghs(Number(wd.paid_minor))})` : '',
    wd?.open_n ? `Agent withdrawals waiting to be paid: ${wd.open_n} (${ghs(Number(wd.open_minor))})` : '',
    chats?.n ? `Support chats still unread: ${chats.n}` : '',
    failedRows.length ? `Failed or refunded orders: ${failedRows.map((f: any) => `${f.reference} (${f.recipient_phone})`).join(', ')}` : '',
    'Full figures are in Admin, Daily & weekly audit.',
  ].filter(Boolean);
  const rec = await businessRecord('day', t.day).catch(() => null);
  const title = rec ? recordTitle(rec) : `Closing audit, ${dayLabel(t.day)}`;
  const daily = await audit('day', t.day).catch(() => null);
  const sum = await daySummary(t.day).catch((e) => { log.warn('day summary failed', { err: e }); return null; });
  const body = [...(sum ? [summaryText(sum), ''] : []), ...(rec ? [recordText(rec), '', 'MORE DETAILS'] : []), ...lines, '', ...more, ...(daily ? ['', ...auditLines(daily)] : [])].join('\n');
  for (const id of ids) await q(`INSERT INTO notifications (user_id, order_id, type, title, body, channel, status) VALUES ($1, NULL, 'owner_report', $2, $3, 'in_app', 'sent')`, [id, title, body]);
  await queueUserPush(ids, { title, body: sum ? `Sales ${ghs(sum.salesMinor)} · ${sum.delivered} delivered, ${sum.failed} failed · Net profit ${ghs(sum.netMinor)}` : lines.slice(0, 4).join(' · '), url: '/admin/summary', tag: 'owner-eod' }, `owner-eod-push:${t.day}`).catch((e) => log.warn('eod push failed', { err: e }));
  if (emailConfigured()) {
    for (const e of await reportEmails(owners)) await sendEmail(e, title, `${body}\n\nOpen your dashboard: ${config.publicBaseUrl}/admin/books`);
  }
  // Every Sunday the week's figures (7 days ending today) go out as well.
  if (new Date(String(p.day) + 'T12:00:00Z').getUTCDay() === 0) {
    const wk = await audit('week', t.day).catch(() => null);
    if (wk) {
      const wr = await businessRecord('week', t.day).catch(() => null);
      const wTitle = wr ? recordTitle(wr) : `Weekly audit, ${dayLabel(wk.from)} to ${dayLabel(wk.to)}`;
      const wBody = [...(wr ? [recordText(wr), '', 'MORE DETAILS'] : []), `Delivered: ${wk.sales.count} orders, sales ${ghs(wk.sales.minor)}`, '', ...auditLines(wk)].join('\n');
      for (const id of ids) await q(`INSERT INTO notifications (user_id, order_id, type, title, body, channel, status) VALUES ($1, NULL, 'owner_report', $2, $3, 'in_app', 'sent')`, [id, wTitle, wBody]);
      await queueUserPush(ids, { title: wTitle, body: `Profit ${ghs(wr?.profitMinor ?? wk.sales.profitMinor)} · Received ${ghs(wk.received.totalMinor)} · Put into suppliers ${ghs(wk.supplierTotals.depositedMinor)}`, url: '/admin/books', tag: 'owner-weekly' }, `owner-weekly-push:${t.day}`).catch(() => {});
      if (emailConfigured()) {
        for (const e of await reportEmails(owners)) await sendEmail(e, wTitle, `${wBody}\n\nOpen your dashboard: ${config.publicBaseUrl}/admin/books`);
      }
    }
  }
});
