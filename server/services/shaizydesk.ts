import { one, q } from '../db/pool.js';
import { getSetting } from './settings.js';
import { bpsOf } from '../lib/util.js';
import { NETWORKS, ghs, type Link } from './assistant.js';
import { periodIn, type OwnerReply, type Period } from './shaizyowner.js';
import { findProblems } from './watch.js';

/**
 * The questions of whoever is looking after the shop: which order, which agent, what price, what is out of stock, who logged in,
 * what to do next. Read from the live records at that moment. It only reads: nothing is sent, refunded or changed from here.
 */
const DAY = 86_400_000; const to = (label: string, path: string): Link => ({ label, to: path });
const net = (c: string) => NETWORKS.find(([k]) => k === c)?.[1] ?? c; const n = (x: number, w: string) => `${x} ${w}${x === 1 ? '' : 's'}`;
const when = (d: Date | string) => new Date(d).toLocaleString('en-GB', { timeZone: 'Africa/Accra', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });
const PAID = `o.paid_at IS NOT NULL AND NOT o.is_test AND o.status NOT IN ('pending_payment','payment_failed','expired')`; const IN = (c: string, a = 1) => `${c} >= $${a}::date AND ${c} < $${a + 1}::date + 1`;
const WORD: Record<string, string> = { paid: 'sending', queued: 'on hold', processing: 'sending', needs_review: 'reviewing', successful: 'delivered ✅', failed: 'failed', refund_pending: 'refund coming', refunded: 'refunded' };
const line = (o: any) => `• ${o.reference}: ${net(o.c)} ${o.name} to ${o.ph}, ${ghs(Number(o.m))}, ${when(o.paid_at)}, ${WORD[o.status] ?? o.status}`;
const COLS = `o.reference, o.network_code AS c, o.product_snapshot->>'name' AS name, o.recipient_phone AS ph, o.total_minor AS m, o.paid_at, o.status`;

async function latest(count: number, p: Period | null): Promise<OwnerReply> {
  const w = p ? `AND ${IN('o.paid_at', 2)}` : ''; const a = p ? [p.from, p.to] : [];
  const rows = await q<any>(`SELECT ${COLS}, count(*) OVER()::int AS total FROM orders o WHERE ${PAID} ${w} ORDER BY o.paid_at DESC LIMIT $1`, [count, ...a]);
  if (!rows.length) return { reply: p ? `${p.name}: nobody has bought yet.` : 'There is no paid order yet.', links: [to('Orders', '/admin/orders')] };
  return { reply: `${p ? `${p.name}: ${n(rows[0].total, 'paid order')}. ${rows[0].total > rows.length ? `The last ${rows.length}` : 'Newest first'}:` : `The last ${n(rows.length, 'paid order')}:`}\n${rows.map(line).join('\n')}`, links: [to('Orders', '/admin/orders')] };
}
const KIND: Record<string, { sql: string; word: string; what: string; link: Link }> = {
  sending: { sql: `('paid','processing')`, word: 'sending', what: 'The supplier has them. Do not send them again. If one takes over a day, ask the supplier with its code.', link: to('Orders', '/admin/orders?status=processing') },
  review: { sql: `('needs_review')`, word: 'under review', what: 'These wait for you. Send me the number of one, and I will tell you what to do with it.', link: to('Needs review', '/admin/review') },
  hold: { sql: `('queued')`, word: 'on hold', what: 'They are paid but not with a supplier yet. Open the hold list and send them.', link: to('Hold list', '/admin/holds') },
};
async function byKind(k: keyof typeof KIND): Promise<OwnerReply> {
  const x = KIND[k]!; const c = (await one<any>(`SELECT count(*)::int AS n, COALESCE(sum(o.total_minor),0)::bigint AS m FROM orders o WHERE ${PAID} AND o.status IN ${x.sql}`))!;
  if (!c.n) return { reply: `No order is ${x.word} now.`, links: [x.link] };
  const rows = await q<any>(`SELECT ${COLS} FROM orders o WHERE ${PAID} AND o.status IN ${x.sql} ORDER BY o.paid_at LIMIT 12`);
  return { reply: `${n(c.n, 'order')} ${x.word}, ${ghs(Number(c.m))}.\n\nOldest first:\n${rows.map(line).join('\n')}${c.n > rows.length ? `\nand ${c.n - rows.length} more` : ''}\n\n${x.what}`, links: [x.link] };
}
async function team(quiet: boolean, p: Period): Promise<OwnerReply> {
  const links = [to('Agents', '/admin/agents')];
  if (quiet) {
    const rows = await q<any>(`SELECT a.store_name, a.name, a.parent_agent_id, (SELECT max(o.paid_at) FROM orders o WHERE o.agent_id = a.id AND o.via_store AND ${PAID}) AS last FROM agents a WHERE a.status = 'active' AND a.removed_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.agent_id = a.id AND o.via_store AND ${PAID} AND ${IN('o.paid_at')}) ORDER BY last DESC NULLS LAST, a.id LIMIT 60`, [p.from, p.to]);
    return { reply: rows.length ? `${p.name}, ${n(rows.length, 'agent')} sold nothing:\n${rows.slice(0, 20).map((x) => `• ${x.store_name || x.name}${x.parent_agent_id ? ' (sub-agent)' : ''}: ${x.last ? `last sale ${when(x.last)}` : 'never sold'}`).join('\n')}${rows.length > 20 ? `\nand ${rows.length - 20} more` : ''}\n\nA short message from you can wake them up.` : `${p.name}: every agent has sold.`, links: [...links, to('Messages', '/admin/messages')] };
  }
  const c = (await one<any>(`SELECT count(*) FILTER (WHERE status = 'active' AND parent_agent_id IS NULL)::int AS agents, count(*) FILTER (WHERE status = 'active' AND parent_agent_id IS NOT NULL)::int AS subs, count(*) FILTER (WHERE status = 'pending')::int AS pending,
      count(*) FILTER (WHERE status = 'pending_payment')::int AS unpaid, count(*) FILTER (WHERE status IN ('paused','suspended'))::int AS paused FROM agents WHERE removed_at IS NULL`))!;
  return { reply: `Active agents: ${c.agents}\nActive sub-agents: ${c.subs}\nWaiting for approval: ${c.pending}\nApplied but not paid: ${c.unpaid}\nPaused: ${c.paused}`, links };
}
async function bestCustomers(p: Period): Promise<OwnerReply> {
  const rows = await q<any>(`SELECT o.recipient_phone AS ph, count(*)::int AS n, sum(o.total_minor)::bigint AS m FROM orders o WHERE ${PAID} AND o.status NOT IN ('refunded','refund_pending') AND ${IN('o.paid_at')} GROUP BY 1 ORDER BY m DESC LIMIT 8`, [p.from, p.to]);
  return { reply: rows.length ? `${p.name}, numbers that bought the most:\n${rows.map((x, i) => `${i + 1}. ${x.ph}: ${n(x.n, 'order')}, ${ghs(Number(x.m))}`).join('\n')}` : `${p.name}: nobody has bought yet.`, links: [to('All accounts', '/admin/customers')] };
}
async function price(gb: number | null, code: string | null): Promise<OwnerReply | null> {
  const bps = Number((await getSetting('agents'))?.default_discount_bps ?? 500); // an agent price that was never typed is the customer price less this
  const rows = await q<any>(`SELECT p.network_code AS c, p.name, p.category, p.price_minor + p.fee_minor AS total, ac.price_minor AS agent, p.sold_out, (SELECT COALESCE(o.actual_cost_minor, o.expected_cost_minor) FROM orders o WHERE o.product_id = p.id AND o.status = 'successful' AND NOT o.is_test AND COALESCE(o.actual_cost_minor, o.expected_cost_minor) > 0 ORDER BY o.delivered_at DESC LIMIT 1) AS cost
      FROM products p LEFT JOIN agent_cost_prices ac ON ac.product_id = p.id WHERE p.kind = 'data' AND p.status = 'live' AND ($1::int IS NULL OR p.data_mb = $1) AND ($2::text IS NULL OR p.network_code = $2) ORDER BY p.network_code, p.data_mb LIMIT 30`, [gb ? Math.round(gb * 1024) : null, code]);
  if (!rows.length) return gb ? { reply: `I do not see ${gb}GB${code ? ` on ${net(code)}` : ''} in your products.`, links: [to('Price list', '/admin/agents/pricing')] } : null;
  return { reply: `${rows.map((x) => `${net(x.c)} ${x.name}${x.sold_out ? ' (out of stock)' : ''}\n• Customers pay ${ghs(Number(x.total))}\n• Agents pay ${ghs(x.agent !== null ? Number(x.agent) : x.category === 'express' ? Number(x.total) : Number(x.total) - bpsOf(Number(x.total), bps))}${x.cost ? `\n• The supplier took ${ghs(Number(x.cost))} the last time` : ''}`).join('\n\n')}\n\nTo change a price, open the Price list.`, links: [to('Price list', '/admin/agents/pricing')] };
}
async function stock(): Promise<OwnerReply> {
  const rows = await q<any>(`SELECT network_code AS c, count(*)::int AS n, count(*) FILTER (WHERE sold_out)::int AS off, string_agg(name, ', ' ORDER BY data_mb) FILTER (WHERE NOT sold_out) AS here FROM products WHERE kind = 'data' AND status = 'live' GROUP BY 1 ORDER BY 1`);
  return { reply: `${rows.map((x) => x.off === x.n ? `${net(x.c)}: all ${x.n} bundles are out of stock.` : !x.off ? `${net(x.c)}: everything is in stock.` : `${net(x.c)}: ${x.off} out of ${x.n} are out of stock. In stock: ${x.here}.`).join('\n')}\n\nTo change it: open Products and tap Out of stock or Back in stock on the bundle.`, links: [to('Products', '/admin/products')] };
}
async function oneAgent(raw: string, p: Period): Promise<OwnerReply | null> {
  const low = ` ${raw.toLowerCase().replace(/[’']s\b/g, '').replace(/[^a-z0-9]+/g, ' ').trim()} `; const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const a = (await q<any>(`SELECT id, store_name, status FROM agents WHERE store_name IS NOT NULL AND removed_at IS NULL`)).map((x) => ({ ...x, key: key(x.store_name) })).filter((x) => x.key.length >= 4 && low.includes(` ${x.key} `)).sort((x, y) => y.key.length - x.key.length)[0]; if (!a) return null;
  const r = (await one<any>(`SELECT count(*)::int AS n, COALESCE(sum(o.total_minor),0)::bigint AS m, count(*) FILTER (WHERE o.status = 'successful')::int AS done, COALESCE(sum(o.agent_profit_minor) FILTER (WHERE o.status = 'successful'),0)::bigint AS p FROM orders o WHERE o.agent_id = $3 AND o.via_store AND ${PAID} AND o.status NOT IN ('refunded','refund_pending') AND ${IN('o.paid_at')}`, [p.from, p.to, a.id]))!;
  const b = (await one<any>(`SELECT (SELECT COALESCE(sum(amount_minor),0)::bigint FROM agent_ledger WHERE agent_id = $1) AS bal, (SELECT max(o.paid_at) FROM orders o WHERE o.agent_id = $1 AND o.via_store AND ${PAID}) AS last`, [a.id]))!;
  const rows = await q<any>(`SELECT ${COLS} FROM orders o WHERE o.agent_id = $1 AND o.via_store AND ${PAID} ORDER BY o.paid_at DESC LIMIT 5`, [a.id]);
  return { reply: `${a.store_name} (${String(a.status).replace('_', ' ')})\n\n${p.name}\nSales: ${ghs(Number(r.m))}, ${n(r.n, 'order')} (${r.done} delivered)\nAgent’s profit: ${ghs(Number(r.p))}\n\nProfit you hold for this agent now: ${ghs(Number(b.bal))}\n${b.last ? `\nLast orders:\n${rows.map(line).join('\n')}` : 'This agent has never sold.'}`, links: [to(`Open ${a.store_name}`, `/admin/agents/${a.id}`)] };
}
async function owed(): Promise<OwnerReply> {
  const rows = await q<any>(`SELECT a.store_name, a.name, sum(l.amount_minor)::bigint AS m, count(*) OVER()::int AS n, sum(sum(l.amount_minor)) OVER()::bigint AS total FROM agent_ledger l JOIN agents a ON a.id = l.agent_id GROUP BY a.id HAVING sum(l.amount_minor) > 0 ORDER BY m DESC LIMIT 12`);
  const w = (await one<any>(`SELECT count(*)::int AS n, COALESCE(sum(amount_minor - COALESCE(fee_minor,0)),0)::bigint AS m FROM agent_withdrawals WHERE status IN ('requested','processing')`))!;
  return { reply: `${rows.length ? `You hold ${ghs(Number(rows[0].total))} profit for ${n(rows[0].n, 'agent')}:\n${rows.map((x) => `• ${x.store_name || x.name}: ${ghs(Number(x.m))}`).join('\n')}${rows[0].n > rows.length ? `\nand ${rows[0].n - rows.length} more` : ''}\n\nIt is their money. Keep it aside until they withdraw.` : 'You hold no agent profit now.'}\n\nWithdrawals waiting for you: ${w.n}${w.n ? ` (send ${ghs(Number(w.m))})` : ''}`, links: [to('Withdrawals', '/admin/agents?tab=withdrawals')] };
}
async function logins(): Promise<OwnerReply> {
  const staff = await q<any>(`SELECT u.full_name, u.role, (SELECT max(l.created_at) FROM audit_logs l WHERE l.actor_user_id = u.id AND l.action = 'admin.login') AS last, (SELECT max(s.last_seen_at) FROM sessions s WHERE s.user_id = u.id) AS seen FROM users u WHERE u.role <> 'customer' AND u.status = 'active' ORDER BY seen DESC NULLS LAST LIMIT 12`);
  const rows = await q<any>(`SELECT u.full_name, l.created_at FROM audit_logs l JOIN users u ON u.id = l.actor_user_id WHERE l.action = 'admin.login' ORDER BY l.id DESC LIMIT 6`);
  return { reply: `${n(staff.length, 'person').replace('persons', 'people')} can open this admin:\n${staff.map((x) => `• ${x.full_name} (${x.role}): ${x.seen ? `last active ${when(x.seen)}` : 'never logged in'}`).join('\n')}\n\nLast logins:\n${rows.map((x) => `• ${x.full_name}, ${when(x.created_at)}`).join('\n') || 'none saved yet'}\n\nEvery button anyone taps here is saved in the Audit log, and nobody can delete it. If you see a login that is not yours or your team’s, change your password at once. When your developer updates the website itself, it is not a login, so it does not show here.`, links: [to('Audit log', '/admin/audit'), to('Security', '/admin/security'), to('Team', '/admin/team')] };
}
async function versus(s: string): Promise<OwnerReply> {
  const week = /\bweeks?\b/.test(s), month = /\bmonths?\b/.test(s); const [a, b] = (month ? ['this month', 'last month'] : week ? ['this week', 'last week'] : ['today', 'yesterday']).map((x) => periodIn(x)!);
  const get = async (p: Period) => (await one<any>(`SELECT count(*)::int AS n, COALESCE(sum(o.total_minor),0)::bigint AS m, COALESCE(sum(CASE WHEN o.product_snapshot->>'data_mb' ~ '^[0-9]+$' THEN (o.product_snapshot->>'data_mb')::bigint ELSE 0 END),0)::bigint AS mb FROM orders o WHERE ${PAID} AND o.status NOT IN ('refunded','refund_pending') AND ${IN('o.paid_at')}`, [p.from, p.to]))!;
  const [x, y] = [await get(a!), await get(b!)]; const row = (p: Period, r: any) => `${p.name}\nSales: ${ghs(Number(r.m))}\nOrders: ${r.n} (${(Number(r.mb) / 1024).toLocaleString('en-GB', { maximumFractionDigits: 1 })}GB)`; const d = Number(x.m) - Number(y.m);
  return { reply: `${row(a!, x)}\n\n${row(b!, y)}\n\n${d === 0 ? 'Both are the same.' : `${a!.name.replace(/ \(.*/, '')} is ${ghs(Math.abs(d))} ${d > 0 ? 'higher' : 'lower'}${a!.now ? ' so far' : ''}.`}`, links: [to('Full record', '/admin/books')] };
}
async function next(): Promise<OwnerReply> {
  const list = (await findProblems()).slice(0, 5);
  return { reply: list.length ? `Do these first:\n\n${list.map((p, i) => `${i + 1}. ${p.title}\n${p.body}`).join('\n\n')}` : 'Nothing is waiting for you. Prices, suppliers, orders and withdrawals are all okay ✅\n\nA good thing to do now: ask me "which agents have not sold this week" and send them a message.', links: [...new Map(list.map((p) => [p.link, to(p.label, p.link)])).values()].slice(0, 4) };
}

const SPELL: [RegExp, string][] = [[/\bdel[ie]*v[ie]*r+e?d\b|\bdeliverd\b/g, 'delivered'], [/\bre[ci]+e?i?ve?d?\b|\brecived\b/g, 'received'], [/\bnum?ber+s?\b|\bnuber\b|\bnumba\b/g, 'number'], [/\bo[dr]+e[rd]+s\b|\boders\b/g, 'orders'], [/\boder\b/g, 'order'], [/\bagnet|\bagen\b/g, 'agent']];
const MEANS = `Sending: paid, and the supplier has it. Leave it. If it takes over a day, ask the supplier.\n\nReviewing: paid, but the supplier refused it or gave no clear answer. It waits for you to send it again or refund it.\n\nOn hold: paid, but not with any supplier yet. Open the hold list and send it.\n\nFailed: the supplier says it did not deliver. Send it again or refund it. Do only one, never both.\n\nDelivered: the supplier says the data landed. Do not refund it.`;
const ASK_WHICH = 'Which number, boss? Type the phone number that was to get the data, or the order number that starts with AIG.\n\nI will tell you if it was paid, if it was delivered, which supplier has it, and what to do.';

export type DeskReply = OwnerReply | { same: true } | null;
/** `known` is true when an order or a number was named earlier in this chat: then "this number" is that one. */
export async function deskAnswer(raw: string, known: boolean): Promise<DeskReply> {
  let s = ` ${raw.toLowerCase().replace(/[’']/g, '').replace(/\s+/g, ' ').trim()} `; for (const [re, w] of SPELL) s = s.replace(re, w);
  const how = /\bhow (do|can|to|should) (i|we|you)?\b|\bwhere (do|can) i\b/.test(s); const p = periodIn(s); const month = periodIn('this month')!; const today = periodIn('today')!;
  const code = NETWORKS.find(([, , re]) => re.test(s))?.[0] ?? null;

  // "Was this number delivered?" with no number: never a general speech about delivery.
  if (!how && raw.length < 90 && /\b(was|is|has|have|did|check|where|why|status)\b/.test(s) && (/\b(this|that|the|his|her|my) (number|order|one|person|customer|client|data|bundle)\b/.test(s) || /\b(was|is|has|did) (it|this|that|he|she)\b/.test(s)) && /\b(delivered|received?|get|got|gotten|arrived?|land(ed)?|reach(ed)?|come|came|sent|paid|status|order)\b/.test(s) && !/\b(agents?|supplier|website|site|paystack|wallet)\b/.test(s)) return known ? { same: true } : { reply: ASK_WHICH, links: [to('Orders', '/admin/orders')] };
  if (/\b(mean\w*|difference|explain|understand)\b/.test(s) && /\b(sending|reviewing|review|failed|hold|delivered|status(es)?)\b/.test(s) && !/\bmoney\b/.test(s)) return { reply: MEANS, links: [to('Orders', '/admin/orders')] };
  if (/\b(compare|versus|vs|better than|higher than|more than)\b/.test(s) && /\b(today|yesterday|weeks?|months?)\b/.test(s)) return versus(s);
  if (/\bwho\b.*\b(log(ged)?|login|entered|inside|access|opened)\b|\b(someone|anybody|anyone)\b.*\b(admin|system|account|dashboard)\b|\blogins?\b.*\b(admin|system|last|recent|history)\b|\b(entry|entries) (in|on|into)\b.*\b(admin|system)\b/.test(s) && !/\bagents?\b/.test(s)) return logins();
  if (/^ ((so|ok|okay|please|pls|now|boss|shaizy) )*what (should|must|can|do) (i|we)( have to| need to)? do( now| next| today| first)?\s*\??\s*$/.test(s)) return next();
  if (!how && /\b(last|latest|recent|newest)\b.*\b(orders?|sales?|transactions?|customers?|buyers?|purchases?)\b/.test(s) && !/\b(week|month|days?)\b/.test(s)) { const k = Number(/\b(\d{1,2})\b/.exec(s)?.[1] ?? (/\b(order|sale|transaction|customer) $/.test(s) ? 1 : 5)); return latest(Math.max(1, Math.min(20, k)), null); }
  if (!how && /\bwho\b.*\b(bought|ordered|purchased|paid)\b|\b(list|show)\b.*\b(todays|yesterdays) orders\b/.test(s) && !/\b(agents?|most|best|top)\b/.test(s)) return latest(15, p ?? today);
  if (!how && /\b(orders?|numbers?|which|how many|show|list|any)\b/.test(s) && !/\b(agents?|paystack|money|why|withdraw\w*|refund\w*)\b/.test(s)) {
    if (/\bon hold\b|\bhold (list|orders?)\b|\b(held|holding)\b/.test(s)) return byKind('hold');
    if (/\b(reviewing|under review|in review|need\w* review)\b/.test(s)) return byKind('review');
    if (/\b(still )?sending\b|\bon the way\b|\bprocessing\b/.test(s)) return byKind('sending');
  }
  if (/\bagents?\b/.test(s) && /\b(not|never|didnt|havent|hasnt|dont|no|zero)\b.*\b(s[eo]ll?d?|selling|sales?|active)\b/.test(s)) return team(true, p ?? periodIn('this week')!);
  if (!how && /\b(how many|number of|total|count)\b.*\b(agents?|resellers?|sub ?agents?)\b/.test(s) && !/\b(sold|sell|sales|sale)\b/.test(s)) return team(false, month);
  if (/\b(best|top|biggest|loyal|highest)\b.*\b(customers?|buyers?|clients?)\b|\bwho buys? (the )?most\b/.test(s)) return bestCustomers(p ?? month);
  if (!how && /\bowe\b|\bagents? (money|balances?|profit)\b.*\b(hold|total|all|how much)\b|\bhow much\b.*\b(all )?(my )?agents\b.*\b(have|money|balance|withdraw)\b/.test(s)) return owed();
  const gb = Number(/\b(\d+(?:\.\d+)?) ?gb\b/.exec(s)?.[1] ?? 0) || null;
  if (!how && /\b(price|cost|how much)\b/.test(s) && (gb || /\b(price list|all prices|my prices|agents? price|prices)\b/.test(s)) && !/\b(sold|sell|sales|change|set|supplier)\b/.test(s)) { const r = await price(gb, code); if (r) return r; }
  if (!how && /\b(out of stock|in stock|sold out|stock|available)\b/.test(s) && !/\b(put|mark|back|make|change|turn|remove|return)\b/.test(s)) return stock();
  if (/\b(sold|sell|sales?|orders?|profit|balance|how much|money|doing|performance|record|owe)\b/.test(s)) { const r = await oneAgent(raw, p ?? month); if (r) return r; }
  return null;
}
