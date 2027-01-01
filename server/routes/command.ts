import { offers, saveOffers } from '../services/offers.js';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { config } from '../config.js';
import { type Ctx, type Router } from '../http/core.js';
import { rateLimit } from '../http/security.js';
import { can, requirePerm } from '../auth/sessions.js';
import { audit } from '../services/audit.js';
import { FEED_TYPES, exportRows, feed, health, people, presenceCounts, resolvePeriod, summary, visitorPing, type FeedType, type PeopleKind } from '../services/command.js';
import { adminOpenOrders, todayTotals } from '../services/today.js';
import { businessRecord, comingProfit, recordDays, supplierBalanceMinor } from '../services/records.js';
import { toCsv } from './control.js';
import { buildChannelPost } from '../services/channelpost.js';
import { channelOf, getSetting } from '../services/settings.js';
import { findProblems } from '../services/watch.js';
import { memo } from '../lib/memo.js';

/** Full phone numbers and emails only for the owner, and only when asked for. */
const reveal = (ctx: Ctx) => ctx.user?.role === 'owner' && ctx.query.get('reveal') === '1';

export function registerCommandRoutes(r: Router) {
  // Today's ready-to-post WhatsApp channel message, written from live prices.
  r.get('/api/admin/channel-post', requirePerm('orders.view'), async () => {
    const s = await getSetting('business');
    return { text: await buildChannelPost(), channelUrl: channelOf(s) };
  });

  // Money totals, comparison and charts: admin and owner only (support sees no money).
  r.get('/api/admin/command/summary', requirePerm('analytics.view'), async (ctx) => {
    const p = resolvePeriod(ctx.query.get('range') || 'today', ctx.query.get('from'), ctx.query.get('to'));
    return summary(p);
  });

  // The simple box at the top of the admin: today's orders, GB, money, and what waits for the admin.
  r.get('/api/admin/command/today', requirePerm('orders.view'), async (ctx) => {
    const seeMoney = can(ctx.user, 'analytics.view');
    const [t, open] = await Promise.all([todayTotals({}), adminOpenOrders()]);
    const base = { ...t, onTheWay: Math.max(0, t.onTheWay - open.failedToday), review: open.review, failed: open.failed };
    if (!seeMoney) return { today: { ...base, revenueMinor: null, balanceMinor: null, profitMinor: null } };
    const [s, balanceMinor, way] = await Promise.all([summary(resolvePeriod('today', null, null)), supplierBalanceMinor(), comingProfit()]);
    return { today: { ...base, profitMinor: Number((s as any).current.platformProfitMinor ?? 0) + way.comingMinor, sendingProfitMinor: way.comingMinor, balanceMinor } };
  });

  // The owner's record: everything so far, one day or one week, and the day-by-day list with a file to keep.
  r.get('/api/admin/records', requirePerm('analytics.view'), async (ctx) => {
    const [rec, bal, coming] = await Promise.all([businessRecord(ctx.query.get('range') === 'all' ? 'all' : ctx.query.get('range') === 'week' ? 'week' : 'day', ctx.query.get('day')), supplierBalanceMinor(), comingProfit()]);
    return { record: { ...rec, ...coming, supplierBalanceMinor: bal } };
  });
  r.get('/api/admin/records/list', requirePerm('analytics.view'), async (ctx) => {
    const now = new Date();
    const all = await recordDays(new Date(now.getTime() - 59 * 86_400_000).toISOString().slice(0, 10), now.toISOString().slice(0, 10));
    const first = all.findIndex((d) => d.orders || d.paystackInMinor || d.doneSalesMinor);
    const days = first < 0 ? [] : all.slice(first).reverse();
    if (ctx.query.get('format') !== 'csv') return { days };
    const m = (v: number) => (v / 100).toFixed(2);
    const csv = toCsv(['Day', 'Orders', 'GB', 'Sales', 'Delivered', 'Failed orders', 'Failed money', 'Reviewing orders', 'Reviewing money', 'Hold orders', 'Hold money', 'Refunded money', 'Delivered sales', 'Supplier cost', 'Agents profit', 'Sub agents profit', 'Joining fees', 'Rewards', 'Paid through Paystack', 'Paystack fee', 'Paystack pays you', 'Paystack fee on delivered orders', 'AFA sales', 'Result checker sales', 'MashUp sales', 'ECG and water sales', 'My profit'],
      days.map((d) => [d.day, d.orders, +(d.dataMb / 1024).toFixed(2), m(d.salesMinor), d.delivered, d.failed, m(d.failedMinor), d.review, m(d.reviewMinor), d.hold, m(d.holdMinor), m(d.refundedMinor), m(d.doneSalesMinor), m(d.costMinor), m(d.agentsMinor), m(d.subAgentsMinor), m(d.joinFeesMinor), m(d.rewardsMinor), m(d.paystackInMinor), m(d.paystackFeeMinor), m(d.payoutMinor), m(d.feesMinor), m(d.afaMinor), m(d.checkersMinor), m(d.mashupMinor), m(d.billsMinor), Number(m(d.profitMinor))]));
    ctx.sent = true;
    ctx.res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="aig-daily-records.csv"', 'Cache-Control': 'no-store' });
    ctx.res.end('\uFEFF' + csv);
  });

  r.get('/api/admin/offers', requirePerm('settings.manage'), async () => ({ offers: await offers() }));
  r.put('/api/admin/offers', requirePerm('settings.manage'), async (ctx) => ({ offers: await saveOffers(ctx, z.object({ spin: z.boolean(), promo: z.boolean(), free: z.boolean() }).strict().parse(ctx.body)) }));

  r.get('/api/admin/command/health', requirePerm('orders.view'), async (ctx) => {
    const h = await health();
    // Money amounts only for roles that may see money.
    const money = can(ctx.user, 'analytics.view'); return { health: money ? { ...h, problems: await memo('site-problems', 15_000, findProblems) } : { ...h, pendingWithdrawalsMinor: null } };
  });

  r.get('/api/admin/command/feed', requirePerm('orders.view'), rateLimit('command-feed', 240, 10 * 60_000), async (ctx) => {
    const types = (ctx.query.get('types') || '').split(',').filter((x): x is FeedType => (FEED_TYPES as readonly string[]).includes(x));
    const b = ctx.query.get('before');
    const before = b && !Number.isNaN(Date.parse(b)) ? new Date(b) : null;
    const limit = Number(ctx.query.get('limit')) || 50;
    // Support staff see what happened, not the money, and not admin actions.
    const money = can(ctx.user, 'analytics.view');
    const allowed = money ? types : types.filter((t) => t !== 'admin_action');
    const list = allowed.length ? allowed : money ? [] : FEED_TYPES.filter((t) => t !== 'admin_action');
    return feed({ types: list, before, limit, showMoney: money, reveal: reveal(ctx) });
  });

  r.get('/api/admin/command/people', requirePerm('customers.view'), async (ctx) => {
    const kind = (['all', 'customer', 'agent', 'subagent', 'staff'].includes(ctx.query.get('kind') || '') ? ctx.query.get('kind') : 'all') as PeopleKind;
    const list = await people({ kind, q: ctx.query.get('q') || '', sort: ctx.query.get('sort') === 'name' ? 'name' : 'active', online: ctx.query.get('online') === '1', reveal: reveal(ctx) });
    return { people: list, presence: await presenceCounts() };
  });

  // The owner turns on full numbers: recorded once each time.
  r.post('/api/admin/command/reveal', requirePerm('team.manage'), async (ctx) => {
    await audit(ctx, 'command.reveal_contacts', 'user', ctx.user!.id, null, { on: true });
    return { ok: true };
  });

  r.get('/api/admin/command/export', requirePerm('analytics.view'), async (ctx) => {
    const p = resolvePeriod(ctx.query.get('range') || 'today', ctx.query.get('from'), ctx.query.get('to'));
    const full = ctx.user?.role === 'owner';
    const { header, rows } = await exportRows(p.from, p.to, full);
    await audit(ctx, 'command.export', 'report', null, null, { from: p.from, to: p.to, rows: rows.length, full_numbers: full });
    const name = `aig-transactions-${p.from.toISOString().slice(0, 10)}-to-${new Date(p.to.getTime() - 1).toISOString().slice(0, 10)}.csv`;
    ctx.sent = true;
    ctx.res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' });
    ctx.res.end('\uFEFF' + toCsv(header, rows));
  });

  // Anonymous "I am here" from the website, about once a minute while a tab is visible.
  r.post('/api/public/presence', rateLimit('presence', 12, 60_000), async (ctx) => {
    const b = z.object({ vid: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/) }).parse(ctx.body);
    const hash = createHash('sha256').update(`${config.appSecret}:visitor:${b.vid}`).digest('hex').slice(0, 40);
    await visitorPing(hash, !!ctx.user);
    return { ok: true };
  });
}
