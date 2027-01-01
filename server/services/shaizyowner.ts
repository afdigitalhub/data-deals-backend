import { VERIFIED_SINCE } from './verifiednow.js';
import { one, q } from '../db/pool.js';
import { NETWORKS, ghs, type Link } from './assistant.js';
import { comingProfit, recordDays } from './records.js';

/**
 * What the owner can ask about the business. Every figure is counted from the live records at that moment, for exactly the period
 * that was asked and with that period named in the answer. It only reads: it never refunds, approves, pays or changes a price.
 */
export interface OwnerReply { reply: string; links: Link[] }
export interface Period { from: string; to: string; name: string; now: boolean }
const DAY = 86_400_000; const iso = (d: Date) => d.toISOString().slice(0, 10); const at = (s: string) => new Date(`${s}T00:00:00Z`);
const day = (s: string) => at(s).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const n = (x: number, w: string) => `${x} ${w}${x === 1 ? '' : 's'}`; const net = (c: string) => NETWORKS.find(([k]) => k === c)?.[1] ?? c;
const to = (label: string, path: string): Link => ({ label, to: path });
const PAID = `o.paid_at IS NOT NULL AND NOT o.is_test AND o.status NOT IN ('pending_payment','payment_failed','expired')`;
const IN = (col: string) => `${col} >= $1::date AND ${col} < $2::date + 1`;

/** The period in the question. Null when none was said. Weeks run Monday to Sunday, like the record page. */
export function periodIn(t: string, today = new Date()): Period | null {
  const d = at(iso(today)); const T = iso(d); const mon = new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * DAY); const m1 = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
  const p = (from: Date, end: Date, name: string): Period => ({ from: iso(from), to: iso(end), name: iso(from) === iso(end) ? `${name} (${day(iso(from))})` : `${name} (${day(iso(from))} to ${day(iso(end))})`, now: iso(end) === T });
  if (/\b(last|past|previous) month\b/.test(t)) return p(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1)), new Date(m1.getTime() - DAY), 'Last month');
  if (/\bmonth(ly)?\b/.test(t)) return p(m1, d, 'This month');
  if (/\b(last|past|previous) week\b/.test(t)) return p(new Date(mon.getTime() - 7 * DAY), new Date(mon.getTime() - DAY), 'Last week');
  const k = /\b(?:last|past) (\d{1,2}) days\b/.exec(t); if (k) return p(new Date(d.getTime() - (Math.max(1, Math.min(60, +k[1]!)) - 1) * DAY), d, `Last ${k[1]} days`);
  if (/\bweek(ly)?\b/.test(t)) return p(mon, d, 'This week');
  if (/\byesterday\b/.test(t)) return p(new Date(d.getTime() - DAY), new Date(d.getTime() - DAY), 'Yesterday');
  if (/\btoday|tonight|this (morning|evening|afternoon)\b/.test(t)) return p(d, d, 'Today');
  if (/\b(all time|so far|since (we|i) started|from the (start|beginning)|overall|total|in all|ever)\b/.test(t)) return { from: '2020-01-01', to: T, name: 'Since the start', now: true };
  return null;
}

async function money(p: Period) {
  const first = p.from === '2020-01-01' ? ((await one<{ d: string | null }>(`SELECT to_char(min(created_at), 'YYYY-MM-DD') AS d FROM orders`))?.d ?? p.to) : p.from;
  const days = await recordDays(first, p.to); const sum = (k: string) => days.reduce((a, x) => a + Number((x as any)[k] ?? 0), 0); const way = p.now ? await comingProfit() : { comingOrders: 0, comingMinor: 0 };
  return { orders: sum('orders'), gb: sum('dataMb') / 1024, sales: sum('salesMinor'), delivered: sum('delivered'), way: sum('onWay'), failed: sum('failed'), failedM: sum('failedMinor'), review: sum('review'), hold: sum('hold'), refunded: sum('refunded'), refundedM: sum('refundedMinor'),
    profit: sum('profitMinor'), coming: Math.max(0, way.comingMinor), comingN: way.comingOrders, agents: sum('agentsMinor'), subs: sum('subAgentsMinor'), payout: sum('payoutMinor') };
}
const gbs = (x: number) => `${x.toLocaleString('en-GB', { maximumFractionDigits: 1 })}GB`;

async function summary(p: Period): Promise<OwnerReply> {
  const r = await money(p);
  return { reply: [`${p.name}`, '', `Your profit: ${ghs(r.profit + r.coming)}${r.coming ? `\n(${ghs(r.profit)} delivered, about ${ghs(r.coming)} on ${n(r.comingN, 'order')} still being sent)` : ''}`, '', `Sales: ${ghs(r.sales)}`, `Orders: ${r.orders} (${gbs(r.gb)})`, `Delivered: ${r.delivered}`, `On the way: ${r.way}`, `Failed: ${r.failed}`, `Reviewing: ${r.review + r.hold}`, `Refunded: ${r.refunded}${r.refunded ? ` (${ghs(r.refundedM)})` : ''}`, '',
    `Agents’ profit: ${ghs(r.agents)}`, `Resellers’ profit: ${ghs(r.subs)}`, `Total to put aside: ${ghs(r.agents + r.subs)}`, '', `Paystack will pay you: ${ghs(r.payout)}`].join('\n'), links: [to('Full record', '/admin/books')] };
}
async function sellers(p: Period, sub: boolean): Promise<OwnerReply> {
  const rows = await q(`SELECT a.id, a.store_name, a.name, count(*)::int AS n, count(*) FILTER (WHERE o.status = 'successful')::int AS done, COALESCE(sum(o.total_minor),0)::bigint AS sales, COALESCE(sum(o.agent_profit_minor) FILTER (WHERE o.status = 'successful'),0)::bigint AS profit
      FROM orders o JOIN agents a ON a.id = o.agent_id WHERE o.via_store AND ${PAID} AND o.status NOT IN ('refunded','refund_pending') AND (a.parent_agent_id IS NOT NULL) = $3 AND ${IN('o.paid_at')} GROUP BY a.id ORDER BY sales DESC LIMIT 8`, [p.from, p.to, sub]);
  const c = (await one(`SELECT count(*)::int AS n FROM agents WHERE status = 'active' AND removed_at IS NULL AND (parent_agent_id IS NOT NULL) = $1`, [sub]))!; const w = sub ? 'sub-agent' : 'agent'; const links = [to('Agents', '/admin/agents')];
  if (!rows.length) return { reply: `${p.name}: no ${w} has sold yet. You have ${n(c.n, `active ${w}`)}.`, links };
  return { reply: `${p.name}, ${w}s by sales:\n${rows.map((x: any, i: number) => `${i + 1}. ${x.store_name || x.name}: ${ghs(Number(x.sales))}, ${n(x.n, 'order')} (${x.done} delivered), profit ${ghs(Number(x.profit))}`).join('\n')}\n\nYou have ${n(c.n, `active ${w}`)}.`, links };
}
async function customers(p: Period): Promise<OwnerReply> {
  const r = (await one(`SELECT (SELECT count(*)::int FROM users WHERE role = 'customer') AS accounts, (SELECT count(*)::int FROM users WHERE role = 'customer' AND ${IN('created_at')}) AS fresh,
      (SELECT count(DISTINCT o.recipient_phone)::int FROM orders o WHERE ${PAID} AND ${IN('o.paid_at')}) AS served, (SELECT count(DISTINCT o.recipient_phone)::int FROM orders o WHERE ${PAID}) AS everserved`, [p.from, p.to]))!;
  return { reply: `Accounts on the website: ${r.accounts}\nNumbers that ever got an order: ${r.everserved}\n\n${p.name}\nNew accounts: ${r.fresh}\nNumbers served: ${r.served}`, links: [to('All accounts', '/admin/customers')] };
}
async function bestSellers(p: Period): Promise<OwnerReply> {
  const b = await q(`SELECT o.network_code AS c, o.product_snapshot->>'name' AS name, count(*)::int AS n, sum(o.total_minor)::bigint AS m FROM orders o WHERE ${PAID} AND o.status NOT IN ('refunded','refund_pending') AND ${IN('o.paid_at')} GROUP BY 1,2 ORDER BY n DESC, m DESC LIMIT 5`, [p.from, p.to]);
  const k = await q(`SELECT o.network_code AS c, count(*)::int AS n, sum(o.total_minor)::bigint AS m FROM orders o WHERE ${PAID} AND o.status NOT IN ('refunded','refund_pending') AND ${IN('o.paid_at')} GROUP BY 1 ORDER BY n DESC`, [p.from, p.to]);
  if (!b.length) return { reply: `${p.name}: no paid order yet.`, links: [] };
  return { reply: `${p.name}, most sold:\n${b.map((x: any, i: number) => `${i + 1}. ${net(x.c)} ${x.name}: ${n(x.n, 'order')}, ${ghs(Number(x.m))}`).join('\n')}\n\nBy network:\n${k.map((x: any) => `• ${net(x.c)}: ${n(x.n, 'order')}, ${ghs(Number(x.m))}`).join('\n')}`, links: [to('Orders', '/admin/orders')] };
}
async function refunds(p: Period): Promise<OwnerReply> {
  const r = (await one(`SELECT count(*) FILTER (WHERE r.status = 'processed')::int AS done, COALESCE(sum(r.amount_minor) FILTER (WHERE r.status = 'processed'),0)::bigint AS donem, count(*) FILTER (WHERE r.status = 'rejected')::int AS no FROM refunds r JOIN orders o ON o.id = r.order_id WHERE NOT o.is_test AND ${IN('COALESCE(r.processed_at, r.reviewed_at, r.created_at)')}`, [p.from, p.to]))!;
  const w = await q(`SELECT o.reference, r.amount_minor AS m, r.payout_momo, o.payment_source AS s FROM refunds r JOIN orders o ON o.id = r.order_id WHERE r.status IN ('requested','approved','processing') AND NOT o.is_test ORDER BY r.id LIMIT 10`);
  return { reply: `${p.name}\nRefunds sent: ${r.done} (${ghs(Number(r.donem))})\nRejected: ${r.no}\n\nWaiting now: ${w.length}${w.length ? `\n${w.map((x: any) => `• ${x.reference}: ${ghs(Number(x.m))}${x.s === 'wallet' ? ', to the wallet' : x.payout_momo ? ', MoMo number received' : ', waiting for their MoMo number'}`).join('\n')}` : ''}`, links: [to('Cancelled and refunds', '/admin/cancelled')] };
}
async function byStatus(p: Period | null, kind: 'failed' | 'waiting' | 'done', all = false): Promise<OwnerReply> {
  const S = { failed: `('failed')`, waiting: `('paid','queued','processing','needs_review')`, done: `('successful')` }[kind]; const name = { failed: 'failed', waiting: 'not finished yet', done: 'delivered' }[kind]; const use = p ?? null;
  const w = use ? `AND ${IN(kind === 'done' ? 'o.delivered_at' : 'o.paid_at')}` : ''; const a = use ? [use.from, use.to] : [];
  const c = (await one(`SELECT count(*)::int AS n, COALESCE(sum(o.total_minor),0)::bigint AS m FROM orders o WHERE ${PAID} AND o.status IN ${S} ${w}`, a))!;
  const rows = kind === 'done' ? [] : await q(`SELECT o.reference, o.network_code AS c, o.product_snapshot->>'name' AS name, o.recipient_phone AS ph, o.status, o.paid_at FROM orders o WHERE ${PAID} AND o.status IN ${S} ${w} ORDER BY o.paid_at LIMIT ${all ? 40 : 8}`, a);
  const age = (d: string) => { const m = Math.round((Date.now() - new Date(d).getTime()) / 60_000); return m < 60 ? n(m, 'minute') : m < 2880 ? n(Math.round(m / 60), 'hour') : n(Math.round(m / 1440), 'day'); };
  return { reply: `${use ? use.name : 'Right now'}: ${n(c.n, 'order')} ${name}, ${ghs(Number(c.m))}.${rows.length ? `\n\nOldest first:\n${rows.map((x: any) => `• ${x.reference}: ${net(x.c)} ${x.name} to ${x.ph}${x.status === 'needs_review' ? ', reviewing' : ''}, paid ${age(x.paid_at)} ago`).join('\n')}${c.n > rows.length ? `\nand ${c.n - rows.length} more` : ''}` : ''}`,
    links: [kind === 'failed' ? to('Failed orders', '/admin/failed') : to('Orders', '/admin/orders'), ...(kind === 'waiting' ? [to('Reviewing', '/admin/review')] : [])] };
}
async function complaints(p: Period | null): Promise<OwnerReply> {
  const t = await q(`SELECT reference, name, subject, created_at FROM support_tickets WHERE status NOT IN ('resolved','closed') ORDER BY created_at DESC LIMIT 6`); const c = (await one(`SELECT count(*)::int AS n FROM chat_conversations WHERE status = 'open' AND needs_team AND last_message_at > now() - interval '3 days'`))!;
  const s = (await one(`SELECT count(*)::int AS n FROM supplier_complaints WHERE status NOT IN ('resolved','closed')`))!; const k = p ? (await one(`SELECT count(*)::int AS n FROM support_tickets WHERE ${IN('created_at')}`, [p.from, p.to]))!.n : null;
  return { reply: `Open support messages: ${t.length}${t.length ? `\n${t.map((x: any) => `• ${x.reference}, ${x.name}: ${String(x.subject).slice(0, 60)}`).join('\n')}` : ''}\n\nLive chats that need a person: ${c.n}\nReports to suppliers still open: ${s.n}${k !== null ? `\n\n${p!.name}: ${n(k, 'new support message')}` : ''}`, links: [to('Support', '/admin/support'), to('Live chat', '/admin/chat')] };
}

/** Things only the owner may do, and only with his own hands on the page. */
const ACTION = /^(please |pls |can you |could you |kindly |shaizy )*(refund|approve|reject|pay|send|change|set|increase|reduce|delete|remove|block|unblock|cancel|give|transfer|deliver|mark)\b/;
/** "Send me the failed numbers" asks to see a list. "Send me money" or "send me 5GB" does not. */
const SHOW_ME = /^\W*(please |pls |can you |could you |kindly |shaizy )*(send|give) (me|us)\b.*\b(failed|pending|undelivered|delivered|refund(ed|s)?|unverified|complain\w*|numbers?|list|orders?|transactions?|agents?|customers?|sales|sold|profit|records?|reports?|summary)\b/;
const WANTS_GOODS = /\b(money|cash|momo|cedis?|ghs|free|code|codes|\d+(\.\d+)? ?(gb|mb))\b/;
export async function ownerReport(t: string, raw: string): Promise<OwnerReply | null> {
  const s = ` ${raw.toLowerCase()} ${t} `; const p = periodIn(s); const today = periodIn('today')!;
  if (/\b(password|api key|secret|token|database|sql|server key|env)\b/.test(s) && !/\b(change|forgot|reset|my) (my )?password\b/.test(s)) return { reply: 'I do not have passwords, keys or database access, so I cannot show or run them, even for you. That keeps the business safe if someone gets into your account.', links: [to('Security', '/admin/security')] };
  const low = raw.trim().toLowerCase(); const showMe = SHOW_ME.test(low) && !WANTS_GOODS.test(low); const all = /\b(all|every|numbers?|list)\b/.test(low);
  if (!showMe && ACTION.test(low) && !/\breport|record|summary\b/.test(s)) {
    const ref = /\bAIG[A-Z0-9]{7}\b/i.exec(raw)?.[0]?.toUpperCase();
    return { reply: 'I do not move money, change prices or approve anything by myself. That stays in your hands, so no mistake or trick can do it. Open the page below and tap the button there.', links: [ref ? to(`Open ${ref}`, `/admin/orders/${ref}`) : /withdraw/.test(s) ? to('Withdrawals', '/admin/agents?tab=withdrawals') : /price/.test(s) ? to('Products and prices', '/admin/products') : /refund/.test(s) ? to('Cancelled and refunds', '/admin/cancelled') : to('Dashboard', '/admin')] };
  }
  if (/\b(sub ?agents?|resellers?)\b/.test(s) && /\b(best|top|perform\w*|sold|sales|selling|rank\w*|most|how many)\b/.test(s)) return sellers(p ?? periodIn('this month')!, true);
  if (/\bagents?\b/.test(s) && /\b(best|top|perform\w*|sold|sales|selling|rank\w*|most|how many|highest)\b/.test(s)) return sellers(p ?? periodIn('this month')!, false);
  if (/\bunverified\b/.test(s) && /\b(how many|list|numbers?)\b/.test(s)) { const r = (await one(`SELECT count(*) FILTER (WHERE last_seen > now() - interval '24 hours')::int AS d, count(*)::int AS n FROM blocked_numbers b WHERE b.state IS DISTINCT FROM 'checking' AND NOT ${VERIFIED_SINCE}`))!; return { reply: `Unverified numbers people tried in the last 24 hours: ${r.d}\nStill unverified in all: ${r.n}`, links: [to('Unverified numbers', '/admin/blocked')] }; }
  if (/\bcomplain\w*|\bsupport (messages?|tickets?)\b|\bunhappy customers?\b/.test(s)) return complaints(p);
  if (/\brefund(s|ed)?\b/.test(s) && !/\bhow (do|to|can)\b/.test(s)) return refunds(p ?? periodIn('this month')!);
  if (/\b(new|how many|number of|total)\b.*\b(customers?|users?|accounts?|people)\b/.test(s)) return customers(p ?? today);
  if (/\b(most|best|top)\b.*\b(sold|selling|bundle|size|product)\b|\bwhich (network|bundle|size)\b.*\b(sell|sold|buy|more|most|best)\w*\b/.test(s)) return bestSellers(p ?? periodIn('this month')!);
  if (/\b(successful|delivered|completed)\b/.test(s) && /\b(orders?|transactions?|how many|sales)\b/.test(s)) return byStatus(p ?? today, 'done');
  if (/\bfailed\b/.test(s)) return byStatus(p, 'failed', all);
  if (/\b(pending|not delivered|undelivered|unfinished|still sending|processing|on the way)\b/.test(s) && /\b(orders?|transactions?|how many|what|list|show|numbers?)\b/.test(s)) return byStatus(p, 'waiting', all);
  if (/\b(report|summary|record|statement)\b/.test(s)) { const r = await summary(p ?? today); return { reply: `${r.reply}\n\nI also put the daily record in your inbox every night, and the full week every Monday.`, links: [...r.links, to('My inbox', '/account/inbox')] }; }
  if (p && /\b(sales?|sold|profit|made?|make|earn\w*|revenue|income|orders?|business|money|how (is|was|much|many)|going)\b/.test(s)) return summary(p);
  if (/^(sales|my sales|profit|my profit|total profit|total sales|how is business|how is the business)\b/.test(raw.trim().toLowerCase())) return summary(p ?? today);
  return null;
}
