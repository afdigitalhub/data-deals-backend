import { one, q } from '../db/pool.js';
import { config } from '../config.js';
import { log } from '../lib/log.js';
import { enqueue, registerJob } from './jobs.js';
import { ownerMoney } from './money.js';
import { otherSales, recordDays, type RecordDay } from './records.js';
import { alertEmailList, emailConfigured, notify, sendEmail } from './notify.js';
import { pushConfigured, queueUserPush } from './push.js';
import { getSetting } from './settings.js';

/**
 * The owner's morning report about the day that just ended. Ghana is on UTC all year, so a UTC day is a Ghana day.
 * Every figure is counted from the live records; test orders are left out; sales, profit and wallet money are kept apart.
 * Each person gets it once per channel. An email that fails is tried again, and the owner is told if it never leaves.
 */
const ghs = (m: number) => `${m < 0 ? '-' : ''}GHS ${(Math.abs(m) / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const n = (x: number, w: string) => `${x} ${w}${x === 1 ? '' : 's'}`;
const NET: Record<string, string> = { MTN: 'MTN', TELECEL: 'Telecel', AT: 'AirtelTigo' };
const label = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const dur = (m: number) => (m < 60 ? n(Math.max(1, Math.round(m)), 'minute') : m < 2880 ? n(Math.round(m / 60), 'hour') : n(Math.round(m / 1440), 'day'));
const mask = (e: string) => e.replace(/^(.{2}).*(@.*)$/, '$1***$2');
const IN = (c: string) => `${c} >= $1::date AND ${c} < $1::date + 1`;
const REAL = `NOT o.is_test AND o.paid_at IS NOT NULL AND o.status NOT IN ('pending_payment','payment_failed','expired','refunded','refund_pending')`;
const ACTIONS: Record<string, string> = { 'order.send_again': 'Orders sent again', 'order.record_delivery': 'Orders marked delivered by hand', 'order.refund': 'Refunds sent', 'order.mark_refunded': 'Orders marked refunded by hand', 'wallet.adjust': 'Wallet balances changed by hand', 'settings.update': 'Settings changed', 'product.update': 'Prices or bundles changed', 'supplier.update': 'Supplier details changed', 'routing.update': 'Supplier routing changed', 'withdrawal.paid': 'Withdrawals marked paid', 'admin.login': 'Admin logins' };

/** Two lines from the "My money" box, so the owner sees them every morning too. */
async function moneyLines(): Promise<string[]> {
  try { const m = await ownerMoney(); return [`With your suppliers now: ${ghs(m.supplierTotalMinor)}`, `You can take or invest up to: ${ghs(Math.max(0, m.canTakeMinor))} (your delivered profit so far, less what you wrote down as taken)`]; } catch (e) { log.warn('money lines failed', { err: e }); return []; }
}

export async function morningReport(day: string): Promise<{ title: string; body: string; short: string }> {
  const before = new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const rec = await recordDays(before, day); const d = rec.find((x) => x.day === day) as RecordDay; const y = rec.find((x) => x.day === before) as RecordDay;
  const [dep, wallets, top, nets, agents, subs, sup, now, stale, tick, sec, acts, jobs, fresh] = await Promise.all([
    one(`SELECT count(*)::int AS n, COALESCE(sum(amount_minor),0)::bigint AS m FROM wallet_deposits WHERE status = 'success' AND NOT is_test AND ${IN('paid_at')}`, [day]),
    one(`SELECT COALESCE(sum(amount_minor),0)::bigint AS m FROM wallet_ledger`),
    q(`SELECT o.network_code AS c, o.product_snapshot->>'name' AS name, count(*)::int AS n FROM orders o WHERE ${REAL} AND ${IN('o.paid_at')} GROUP BY 1,2 ORDER BY n DESC LIMIT 3`, [day]),
    q(`SELECT o.network_code AS c, count(*)::int AS n, sum(o.total_minor)::bigint AS m FROM orders o WHERE ${REAL} AND ${IN('o.paid_at')} GROUP BY 1 ORDER BY n DESC`, [day]),
    ...[false, true].map((s) => q(`SELECT a.store_name AS name, count(*)::int AS n, sum(o.total_minor)::bigint AS m, count(*) FILTER (WHERE o.status = 'successful')::int AS d FROM orders o JOIN agents a ON a.id = o.agent_id WHERE o.via_store AND ${REAL} AND (a.parent_agent_id IS NOT NULL) = $2 AND ${IN('o.paid_at')} GROUP BY a.id ORDER BY m DESC LIMIT 3`, [day, s])),
    q(`SELECT s.name, s.balance_minor AS bal, count(o.id) FILTER (WHERE o.status = 'successful' AND ${IN('o.delivered_at')})::int AS done, percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM o.delivered_at - o.paid_at) / 60) FILTER (WHERE o.status = 'successful' AND ${IN('o.delivered_at')}) AS med,
        count(o.id) FILTER (WHERE o.status = 'processing')::int AS waiting, max(extract(epoch FROM now() - o.paid_at) / 60) FILTER (WHERE o.status = 'processing') AS oldest FROM suppliers s LEFT JOIN orders o ON o.supplier_id = s.id AND NOT o.is_test AND o.paid_at > now() - interval '30 days' WHERE s.is_enabled GROUP BY s.id ORDER BY done DESC, s.name`, [day]),
    one(`SELECT (SELECT count(*)::int FROM orders WHERE status = 'failed' AND NOT is_test) AS failed, (SELECT count(*)::int FROM orders WHERE status = 'needs_review' AND NOT is_test) AS review,
        (SELECT count(*)::int FROM refunds r JOIN orders o ON o.id = r.order_id WHERE r.status IN ('requested','approved') AND NOT o.is_test) AS refunds, (SELECT count(*)::int FROM agent_withdrawals WHERE status IN ('requested','processing')) AS wd,
        (SELECT COALESCE(sum(amount_minor - COALESCE(fee_minor,0)),0)::bigint FROM agent_withdrawals WHERE status IN ('requested','processing')) AS wdm, (SELECT count(*)::int FROM chat_conversations WHERE status = 'open' AND needs_team AND last_message_at > now() - interval '3 days') AS chats, (SELECT count(*)::int FROM service_orders WHERE status = 'unverified') AS svc`),
    q(`SELECT o.reference, extract(epoch FROM now() - o.paid_at) / 60 AS age FROM orders o WHERE o.status = 'processing' AND NOT o.is_test AND o.paid_at < now() - interval '3 hours' ORDER BY o.paid_at LIMIT 100`),
    q(`SELECT reference, subject FROM support_tickets WHERE status NOT IN ('resolved','closed') ORDER BY created_at LIMIT 20`),
    one(`SELECT count(*) FILTER (WHERE kind = 'attack')::int AS attack, count(*) FILTER (WHERE kind <> 'attack')::int AS abuse, (SELECT count(*)::int FROM users WHERE failed_logins >= 3 OR locked_until > now()) AS locked FROM security_events WHERE ${IN('created_at')}`, [day]),
    q(`SELECT action, count(*)::int AS n FROM audit_logs WHERE ${IN('created_at')} AND action = ANY($2::text[]) GROUP BY 1 ORDER BY n DESC`, [day, Object.keys(ACTIONS)]),
    one(`SELECT count(*)::int AS n FROM jobs WHERE status = 'failed' AND updated_at >= $1::date`, [day]),
    one(`SELECT count(*)::int AS n FROM users WHERE role = 'customer' AND ${IN('created_at')}`, [day]),
  ]) as any[];
  const trend = (a: number, b: number) => (!b ? '' : a === b ? ', same as the day before' : `, ${a > b ? 'up' : 'down'} ${Math.round(Math.abs(a - b) * 100 / b)}% from the day before`);
  const out: string[] = []; const sec1 = (t: string, lines: (string | false | '')[]) => { const l = lines.filter(Boolean) as string[]; if (l.length) out.push(t, ...l, ''); };
  const todo: string[] = [];
  if (now.wd) todo.push(`Pay ${n(now.wd, 'withdrawal')} (${ghs(Number(now.wdm))} to send).`);
  if (now.refunds) todo.push(`Look at ${n(now.refunds, 'refund')} waiting for you.`);
  if (now.failed) todo.push(`${n(now.failed, 'failed order')}: send again or refund.`);
  if (now.review) todo.push(`${n(now.review, 'order')} in Reviewing: check the number, then send or refund.`);
  if (now.svc) todo.push(`${n(now.svc, 'AFA, checker or MashUp order')} to check, in Checkers & AFA.`);
  if (stale.length) todo.push(`Ask your supplier about ${n(stale.length, 'order')} waiting over 3 hours. The oldest is ${stale[0].reference}, ${dur(Number(stale[0].age))}.`);
  if (tick.length || now.chats) todo.push(`Answer ${[tick.length && n(tick.length, 'support message'), now.chats && n(now.chats, 'live chat')].filter(Boolean).join(' and ')}.`);
  for (const s of sup) if (s.bal !== null && Number(s.bal) < 5000 && s.done) todo.push(`Top up ${s.name}: only ${ghs(Number(s.bal))} left.`);
  sec1('DO THESE FIRST', todo.length ? todo.map((x, i) => `${i + 1}. ${x}`) : ['Nothing is waiting for you. Well done.']);
  sec1('SALES', [`Sales: ${ghs(d.salesMinor)}${trend(d.salesMinor, y.salesMinor)}`, `Orders: ${d.orders} (${(d.dataMb / 1024).toLocaleString('en-GB', { maximumFractionDigits: 1 })}GB)${trend(d.orders, y.orders)}`, ...otherSales(d).map(([w, c, m]) => `${w}: ${c} sold, ${ghs(m)} (inside the sales)`), `Delivered: ${d.delivered}`, !!d.onWay && `Still being sent: ${d.onWay} (${ghs(d.onWayMinor)})`, !!d.failed && `Failed: ${d.failed} (${ghs(d.failedMinor)})`, !!(d.review + d.hold) && `Reviewing: ${d.review + d.hold} (${ghs(d.reviewMinor + d.holdMinor)})`, !!d.refunded && `Refunded: ${d.refunded} (${ghs(d.refundedMinor)})`, !!fresh.n && `New customer accounts: ${fresh.n}`]);
  sec1('YOUR MONEY', [`Profit from delivered orders: ${ghs(d.profitMinor)}${y.profitMinor > 0 ? trend(d.profitMinor, y.profitMinor) : ''}`, `Agents’ profit to put aside: ${ghs(d.agentsMinor)}`, `Sub-Agents’ profit to put aside: ${ghs(d.subAgentsMinor)}`, `Paystack will pay you: ${ghs(d.payoutMinor)}`, !!dep.n && `Wallet deposits: ${dep.n} (${ghs(Number(dep.m))})`, `Customers’ money in wallets now: ${ghs(Number(wallets.m))} (not yours yet)`, ...(await moneyLines())]);
  sec1('BEST SELLERS', [...top.map((x: any, i: number) => `${i + 1}. ${NET[x.c] ?? x.c} ${x.name}: ${n(x.n, 'order')}`), nets.length > 1 && `By network: ${nets.map((x: any) => `${NET[x.c] ?? x.c} ${x.n}`).join(', ')}`]);
  sec1('BEST AGENTS', agents.map((x: any, i: number) => `${i + 1}. ${x.name}: ${ghs(Number(x.m))}, ${n(x.n, 'order')}, ${x.d} delivered`)); sec1('BEST SUB AGENTS', subs.map((x: any, i: number) => `${i + 1}. ${x.name}: ${ghs(Number(x.m))}, ${n(x.n, 'order')}, ${x.d} delivered`));
  sec1('SUPPLIERS', sup.filter((s: any) => s.done || s.waiting || s.bal !== null).map((s: any) => `${s.name}: ${s.done} delivered${s.med !== null ? `, usually ${dur(Number(s.med))}` : ''}${s.waiting ? `, ${s.waiting} waiting (oldest ${dur(Number(s.oldest))})` : ''}${s.bal !== null ? `, balance ${ghs(Number(s.bal))}` : ''}`));
  sec1('CUSTOMER MESSAGES STILL OPEN', tick.slice(0, 5).map((x: any) => `${x.reference}: ${String(x.subject).slice(0, 60)}`));
  sec1('SECURITY', [sec.attack ? `Hacking tries stopped: ${sec.attack}. Nothing for you to do.` : 'No hacking tries.', !!sec.abuse && `Visitors slowed down for too many tries: ${sec.abuse}`, !!sec.locked && `Accounts with repeated wrong passwords: ${sec.locked}`, !!jobs.n && `Background tasks that failed: ${jobs.n}. Tell your developer.`]);
  sec1('WHAT WAS DONE IN YOUR ADMIN', [...acts.map((x: any) => `${ACTIONS[x.action]}: ${x.n}`), acts.length ? 'If something here was not you, change your password at once.' : '']);
  out.push('Test orders are not counted. Orders are counted on the day they were paid, and profit on the day they were delivered.');
  const short = [`${ghs(d.salesMinor)} sales`, n(d.orders, 'order'), `${d.delivered} delivered`, `profit ${ghs(d.profitMinor)}`, ...(d.failed ? [`${d.failed} failed`] : [])].join(' · ') + (todo.length ? `. ${n(todo.length, 'thing')} need${todo.length === 1 ? 's' : ''} you.` : '');
  return { title: `Morning report, ${label(day)}`, body: out.join('\n'), short };
}

const cfg = async () => ({ enabled: true, hour: 7, email: true, phone: true, ...((await getSetting('morning_report').catch(() => null)) ?? {}) });
/** Called every few minutes by the worker. From the chosen hour the report of yesterday is made once, even when the server was asleep at that hour. */
export async function morningDue(now = new Date()): Promise<string | null> {
  const c = await cfg(); if (!c.enabled || now.getUTCHours() < c.hour) return null;
  return new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);
}

/** Makes the report (once per day) and hands it to every channel. Safe to run again: people who already have it are skipped. */
export async function sendMorningReport(day: string) {
  const c = await cfg(); const owners = await q(`SELECT id, email, full_name FROM users WHERE role IN ('owner','admin') AND status = 'active' ORDER BY id`); if (!owners.length) return;
  let run = await one<any>('SELECT * FROM report_runs WHERE day = $1::date', [day]); let short = '';
  if (!run) { const r = await morningReport(day); short = r.short; run = await one<any>(`INSERT INTO report_runs (day, title, body) VALUES ($1::date, $2, $3) ON CONFLICT (day) DO NOTHING RETURNING *`, [day, r.title, r.body]) ?? await one<any>('SELECT * FROM report_runs WHERE day = $1::date', [day]); }
  const claim = async (channel: string, to: string, status = 'waiting') => one<{ id: number }>(`INSERT INTO report_deliveries (run_id, channel, recipient, status, sent_at) VALUES ($1,$2,$3,$4, CASE WHEN $4 = 'sent' THEN now() END) ON CONFLICT DO NOTHING RETURNING id`, [run.id, channel, to, status]);
  for (const o of owners) {
    const first = String(o.full_name || '').trim().split(/\s+/)[0]; const hello = first ? `Maakye, ${first}` : 'Maakye';
    if (await claim('inbox', String(o.id), 'sent')) await q(`INSERT INTO notifications (user_id, order_id, type, title, body, channel, status) VALUES ($1, NULL, 'owner_report', $2, $3, 'in_app', 'sent')`, [Number(o.id), run.title, `${hello} ☀️\n\n${run.body}`]);
    if (c.phone && pushConfigured() && (await one(`SELECT 1 FROM push_subscriptions WHERE user_id = $1 AND disabled_at IS NULL LIMIT 1`, [o.id])) && await claim('phone', String(o.id))) {
      await queueUserPush([Number(o.id)], { title: `${hello} ☀️ Your morning report`, body: (short || String(run.body).split('\n').slice(0, 3).join(' ')).slice(0, 170), url: '/account/inbox', tag: 'owner-report' }, `morning-push:${day}:${o.id}`);
    }
  }
  if (c.email) {
    const to = new Set<string>([...owners.map((o: any) => String(o.email || '').trim().toLowerCase()), ...alertEmailList((await getSetting('notifications'))?.admin_alert_email).map((e) => e.toLowerCase())].filter((e) => e && !/@noemail\./.test(e)));
    for (const e of to) { const x = await claim('email', e); if (x) await enqueue('report_email', { id: Number(x.id) }, { uniqueKey: `report-email:${x.id}`, maxAttempts: 6 }); }
  }
  log.info('morning report made', { day, owners: owners.length, email: emailConfigured() });
}

/** One email to one person. A failure is written down and tried again; after the last try the owner is told in the app. */
registerJob('report_email', async ({ id }: { id: number }) => {
  const x = await one<any>(`SELECT d.*, r.title, r.body, to_char(r.day, 'YYYY-MM-DD') AS iso FROM report_deliveries d JOIN report_runs r ON r.id = d.run_id WHERE d.id = $1`, [id]); if (!x || x.status === 'sent') return;
  const fail = async (why: string, last: boolean) => { await q(`UPDATE report_deliveries SET attempts = attempts + 1, last_error = $2, status = $3 WHERE id = $1`, [id, why, last ? 'failed' : 'waiting']); };
  if (!emailConfigured()) { await fail('No email service is connected', true); return; }
  const ok = await sendEmail(x.recipient, x.title, `${x.body}\n\nOpen your dashboard: ${config.publicBaseUrl}/admin`);
  if (ok) { await q(`UPDATE report_deliveries SET attempts = attempts + 1, status = 'sent', sent_at = now(), last_error = NULL WHERE id = $1`, [id]); return; }
  const last = Number(x.attempts) + 1 >= 6; await fail('The email service did not accept it', last);
  if (!last) throw new Error('report email not accepted yet');
  for (const o of await q(`SELECT id FROM users WHERE role IN ('owner','admin') AND status = 'active'`)) await notify({ userId: Number(o.id), type: 'admin_alert', title: 'Morning report email did not go out', body: `The report for ${x.iso} could not be emailed to ${mask(x.recipient)} after 6 tries. The full report is in your inbox here. Check the email service.` }).catch(() => {});
});

/** Phone alerts: marked sent only when one of the person's phones really accepted it. */
export async function settlePhoneReports() {
  await q(`UPDATE report_deliveries d SET status = 'sent', sent_at = x.at FROM (SELECT user_id, max(last_success_at) AS at FROM push_subscriptions GROUP BY 1) x WHERE d.channel = 'phone' AND d.status = 'waiting' AND x.user_id::text = d.recipient AND x.at >= d.created_at`);
  await q(`UPDATE report_deliveries SET status = 'failed', last_error = 'No phone accepted it' WHERE channel = 'phone' AND status = 'waiting' AND created_at < now() - interval '2 hours'`);
}
export async function morningStatus() {
  await settlePhoneReports(); const rows = await q(`SELECT to_char(r.day,'YYYY-MM-DD') AS day, r.title, r.created_at, d.channel, d.recipient, d.status, d.attempts, d.last_error, d.sent_at, u.full_name FROM (SELECT * FROM report_runs ORDER BY day DESC LIMIT 7) r LEFT JOIN report_deliveries d ON d.run_id = r.id LEFT JOIN users u ON d.channel <> 'email' AND u.id::text = d.recipient ORDER BY r.day DESC, d.id`);
  const days: any[] = []; for (const r of rows) { let x = days.find((k) => k.day === r.day); if (!x) days.push(x = { day: r.day, title: r.title, madeAt: r.created_at, sent: [] }); if (r.channel) x.sent.push({ channel: r.channel, to: r.channel === 'email' ? mask(r.recipient) : r.full_name || 'Owner', status: r.status, tries: r.attempts, why: r.last_error, at: r.sent_at }); }
  return { settings: await cfg(), emailConnected: emailConfigured(), whatsappConnected: false, days };
}
