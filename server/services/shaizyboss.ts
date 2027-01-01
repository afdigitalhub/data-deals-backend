import { one, q } from '../db/pool.js';
import { NETWORKS, ghs, type Link } from './assistant.js';
import { ownerMoney } from './money.js';
import { recordDays } from './records.js';

/**
 * Shaizy for the owner: "was it paid?", "why is it not moving?", "send again or refund?", "is it our site or the supplier?" and how to
 * run the shop. Every answer is read from the live records at that moment. It only reads: it never sends, refunds or changes anything.
 */
export interface BossReply { reply: string; links: Link[] }
const to = (label: string, path: string): Link => ({ label, to: path });
const when = (d: Date | string) => new Date(d).toLocaleString('en-GB', { timeZone: 'Africa/Accra', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });
const day = (d: Date) => d.toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
const net = (c: string) => NETWORKS.find(([k]) => k === c)?.[1] ?? c;
const ago = (d: Date | string) => { const m = Math.max(0, Math.round((Date.now() - new Date(d).getTime()) / 60_000)); return m < 2 ? 'just now' : m < 60 ? `${m} minutes ago` : m < 120 ? '1 hour ago' : m < 2880 ? `${Math.floor(m / 60)} hours ago` : `${Math.floor(m / 1440)} days ago`; };
const s = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

// ---------- One order, or every order of a number ----------
async function find(ref: string | null, phone: string | null) {
  return q<any>(`SELECT o.id, o.reference, o.status, o.recipient_phone, o.network_code, o.product_snapshot->>'name' AS name, o.total_minor, o.payment_source, o.paid_at, o.created_at, o.delivered_at, o.fulfilment_mode,
      (SELECT p.channel FROM payments p WHERE p.order_id = o.id AND p.status = 'success' ORDER BY p.id LIMIT 1) AS channel,
      (SELECT r.status FROM refunds r WHERE r.order_id = o.id ORDER BY r.id DESC LIMIT 1) AS refund,
      a.status AS a_status, a.supplier_reference AS a_ref, a.error_message AS a_msg, a.supplier, (SELECT count(*)::int FROM delivery_attempts x WHERE x.order_id = o.id) AS tries
    FROM orders o LEFT JOIN LATERAL (SELECT x.status, x.supplier_reference, x.error_message, s.name AS supplier FROM delivery_attempts x JOIN suppliers s ON s.id = x.supplier_id WHERE x.order_id = o.id ORDER BY x.attempt_no DESC LIMIT 1) a ON true
    WHERE ${ref ? 'o.reference = $1' : `o.recipient_phone = $1 AND o.created_at > now() - interval '60 days'`} ORDER BY (o.paid_at IS NULL), o.id DESC LIMIT 5`, [ref ?? phone]);
}
const CHECKING = /still being checked|few minutes|number_check/i;
const why = (m: string | null) => { const x = String(m ?? '').replace(/^[^:]{3,80}:\s*/, '').replace(/\s*\[[a-z_]+\]\s*$/i, '').trim(); return x ? ` It said: "${x.length > 130 ? `${x.slice(0, 130)}…` : x}"` : ''; };
function lines(o: any): string[] {
  const out = [`${o.reference}: ${net(o.network_code)} ${o.name} to ${o.recipient_phone}, ${ghs(Number(o.total_minor))}`]; const sup = o.supplier ?? 'the supplier'; const code = o.a_ref ? ` (code ${o.a_ref})` : '';
  if (!o.paid_at) return [...out, 'Paid: NO. No money reached you for this one.', 'Do not send it and do not refund it. If the person was charged, ask for the MoMo message and tap Check Paystack / supplier on the order.'];
  out.push(`Paid: YES, ${when(o.paid_at)}${o.payment_source === 'wallet' ? ', from the wallet' : `, confirmed by Paystack${o.channel === 'mobile_money' ? ' (Mobile Money)' : ''}`}.`);
  if (o.status === 'successful') return [...out, `Delivered: YES${o.delivered_at ? `, ${when(o.delivered_at)}` : ''}${o.supplier ? `, by ${sup}${code}` : ''}.`, 'Do not send it again or refund it. If the person did not see the data, send the supplier the code and ask them to check.'];
  if (o.status === 'refunded') return [...out, 'The money was already returned. Do not send it.'];
  if (o.status === 'refund_pending' || (o.refund && ['requested', 'approved', 'processing'].includes(o.refund))) return [...out, 'Not delivered. A refund is already open for it, so do not send it again.'];
  const either = 'What to do: send it again, or refund it. Do only one, never both.';
  if (o.status === 'failed') return [...out, `Delivered: NO. ${sup} did not deliver it.${why(o.a_msg)}`, either];
  if (!o.tries) return [...out, 'Delivered: NO. It was not sent to any supplier, because none was switched on for it at that time.', 'What to do: open it, choose a supplier that is working, and tap Send.'];
  if (o.a_status === 'pending') return [...out, `Delivered: not yet. ${sup} has it${code} and has not delivered it.`, `What to do: do not send it again and do not refund it. Message ${sup} with the ${o.a_ref ? 'code' : 'number'} first.`];
  if (o.status === 'queued' && CHECKING.test(String(o.a_msg))) return [...out, `Delivered: not yet. ${sup} is still checking the number and charged nothing.`, `The website tries again every 5 minutes, up to 12 times (${s(o.tries, 'try').replace('trys', 'tries')} so far). You do not need to do anything now.`];
  if (o.a_status === 'failed') return [...out, `Delivered: NO. ${sup} refused it${o.tries > 1 ? ` ${o.tries} times` : ''}, and nothing was sent.${why(o.a_msg)}`, either];
  if (o.a_status === 'unknown' || o.status === 'needs_review') return [...out, `Delivered: not sure. ${sup} did not give a clear answer${code}.`, `What to do: look for it on the ${sup} website first. Delivered there: mark it Delivered. Not there: send it again or refund it.`];
  return [...out, 'Delivered: not yet. It is on the way.', 'Do not send it again and do not refund it now.'];
}
export async function orders(ref: string | null, phone: string | null): Promise<BossReply> {
  const rows = await find(ref, phone);
  if (!rows.length) return { reply: ref ? `I cannot find ${ref}. Check it again: it starts with AIG and has 10 letters and numbers.` : `I see no order for ${phone} in the last 60 days, so no money reached you for that number. Ask the person for the MoMo message, because it may have been paid somewhere else.`, links: [to('Orders', '/admin/orders')] };
  const paid = rows.filter((x) => x.paid_at); const show = (paid.length ? paid : rows).slice(0, 4);
  const head = paid.length > 1 ? `${phone} paid ${paid.length} times. Each one is a separate payment, so it is not a double.\n\n` : '';
  return { reply: head + show.map((o) => lines(o).join('\n')).join('\n\n'), links: show.map((o) => to(`Open ${o.reference}`, `/admin/orders/${o.reference}`)) };
}

// ---------- Suppliers: is it them or us? ----------
async function suppliers(t: string): Promise<BossReply> {
  const all = await q<any>(`SELECT s.id, s.name, s.is_enabled, s.balance_minor, s.last_check_ok,
      (SELECT max(o.delivered_at) FROM orders o WHERE o.supplier_id = s.id AND o.status = 'successful' AND NOT o.is_test) AS last,
      (SELECT count(*)::int FROM orders o WHERE o.supplier_id = s.id AND o.status = 'processing' AND NOT o.is_test) AS waiting,
      (SELECT min(o.paid_at) FROM orders o WHERE o.supplier_id = s.id AND o.status = 'processing' AND NOT o.is_test) AS oldest
    FROM suppliers s WHERE s.adapter <> 'manual' ORDER BY s.is_enabled DESC, s.id`);
  const flat = (x: string) => x.toLowerCase().replace(/[^a-z]/g, ''); const said = flat(t); const named = all.filter((x) => said.includes(flat(x.name).replace(/gh(ana)?$/, '')));
  const list = named.length ? named : all.filter((x) => x.is_enabled); if (!list.length) return { reply: 'No supplier is switched on right now, so no order can be sent. Switch one on.', links: [to('Suppliers & routing', '/admin/suppliers')] };
  let bad = false;
  const text = list.map((x) => {
    if (!x.is_enabled) return `${x.name}: switched off. No order goes there.`;
    const quiet = x.waiting > 0 && (!x.last || Date.now() - new Date(x.last).getTime() > 2 * 3600_000) && Date.now() - new Date(x.oldest).getTime() > 2 * 3600_000; const stopped = quiet && x.waiting >= 3; if (quiet) bad = true;
    return `${x.name}: ${x.last_check_ok === false ? 'does not answer our website' : stopped ? 'NOT delivering now' : quiet ? 'very slow now' : x.last ? 'working' : 'connected'}\n• Last delivery: ${x.last ? `${when(x.last)} (${ago(x.last)})` : 'none yet'}\n• Waiting there: ${s(x.waiting, 'order')}${x.oldest ? `, the oldest paid ${ago(x.oldest)}` : ''}${x.balance_minor === null ? '' : `\n• Balance: ${ghs(Number(x.balance_minor))}${Number(x.balance_minor) < 10_000 ? '. This is low, please top up' : ''}`}`;
  }).join('\n\n');
  return { reply: `${text}\n\n${bad ? 'The delay is from the supplier, not your website. Message them and ask when they will clear it. Do not send the waiting orders again and do not refund them before they answer.' : 'I see no long stop at a supplier now. If one order is late, send me its number and I will check it.'}`, links: [to('Suppliers & routing', '/admin/suppliers'), ...(bad ? [to('Report to supplier', '/admin/complaints')] : [])] };
}

// ---------- Paystack and his own money ----------
async function paystack(): Promise<BossReply> {
  const now = new Date(); const D = 86_400_000; const iso = (d: Date) => d.toISOString().slice(0, 10); const days = (await recordDays(iso(new Date(now.getTime() - 3 * D)), iso(now))).reverse();
  const row = (d: any) => { const x = new Date(`${d.day}T00:00:00Z`); return `• Sales of ${day(x)}: ${ghs(d.paystackInMinor - d.paystackFeeMinor)}. Paystack shows it under ${day(new Date(x.getTime() + D))}.${d.paystackRefundMinor ? ` Refunds sent that day: ${ghs(d.paystackRefundMinor)}.` : ''}`; };
  return { reply: `Paystack writes each day’s sales under the NEXT day’s date, so compare one day back:\n\n${days.map(row).join('\n')}\n\nTheir fee is already taken out. Refunds are taken from a later payout, so that payout is smaller. "Pending" means they will send it on a working day, not on weekends or holidays.`, links: [to('Full record', '/admin/books')] };
}
async function mine(): Promise<BossReply> {
  const m = await ownerMoney(); const can = Math.max(0, m.canTakeMinor);
  return { reply: `You can take: ${ghs(can)}\n\nThis is your own profit from delivered orders, after what you already took.\n\nNot yours, please leave it: ${ghs(m.notMine.totalMinor)}\n• Agents’ profit: ${ghs(m.notMine.agentsMinor)}\n• Customers’ wallets: ${ghs(m.notMine.walletsMinor)}\n• Orders not finished: ${ghs(m.notMine.heldMinor + m.notMine.sendingMinor)}\n\nWith your suppliers now: ${ghs(m.supplierTotalMinor)}\n\nWhen you take money, write it in the My money box so the figure stays right.`, links: [to('My money', '/admin')] };
}

// ---------- One agent by the store name ----------
async function agent(raw: string): Promise<BossReply | null> {
  const low = ` ${raw.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
  const a = (await q<any>(`SELECT a.id, a.store_name, a.status, a.plan, a.fee_minor, a.paid_until, a.removed_at, a.parent_agent_id, (SELECT f.status FROM agent_fee_payments f WHERE f.agent_id = a.id ORDER BY (f.status = 'success') DESC, f.id DESC LIMIT 1) AS fee FROM agents a WHERE a.store_name IS NOT NULL`))
    .map((x) => ({ ...x, key: String(x.store_name).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() })).filter((x) => x.key.length >= 4 && low.includes(` ${x.key} `)).sort((x, y) => y.key.length - x.key.length)[0];
  if (!a) return null; const links = [to(`Open ${a.store_name}`, `/admin/agents/${a.id}`)];
  const over = a.plan === 'monthly' && a.paid_until && new Date(a.paid_until) < new Date();
  if (a.removed_at) return { reply: `${a.store_name} was removed from the team, so the store is closed.`, links };
  if (a.status === 'pending_payment') return { reply: `${a.store_name} is NOT active yet. The fee of ${ghs(Number(a.fee_minor))} is not paid${a.fee ? ': the payment was started but not finished' : ''}.\n\nTo open it free: tap Open ${a.store_name} below, then tap Open store now. Or give the person a code from Month codes.`, links: [...links, to('Month codes', '/admin/agents?tab=vouchers')] };
  if (a.status === 'pending') return { reply: `${a.store_name} is waiting for you to approve it. Open it and tap Approve.`, links };
  return { reply: `${a.store_name} is ${a.status}${a.plan === 'monthly' ? over ? `, but the month ended on ${when(a.paid_until)}` : a.paid_until ? `, paid until ${when(a.paid_until)}` : '' : ''}.${over ? '\n\nTo renew it yourself: open the agent, tap Change plan or fee, and change the Paid until date. Or give the person a month code.' : ''}`, links };
}

// ---------- How to run the shop, and what the words mean ----------
const HOW: [RegExp, string, ...Link[]][] = [
  [/\b(make|turn|change|move|migrate|convert|upgrade|promote)\w*\b.*\b(sub ?agents?|resellers?)\b.*\bagents?\b|\b(sub ?agents?|resellers?)\b.*\b(to|into|become|be)\b.*\bagents?\b/, 'Open Agents, then the Sub-Agents tab. Tick the people, one or many, and tap Make agents. They leave the agent they were under and buy at your agent price from then on. Their login, store link, customers and profit stay.', to('Sub-Agents', '/admin/agents?tab=resellers')],
  [/\b(off|remove|hide|stop|disable|take down|cancel|turn on|switch on)\b.*\b(short )?break\b|\b(short )?break\b.*\b(off|remove|hide|stop|go)\b/, 'Open Settings. Short break notice is the first box. Turn off Show this notice and tap Save. It leaves the home page and the dashboards at once. The bundles still say Out of stock until you put them back in Products.', to('Settings', '/admin/settings')],
  [/\bsms\b/, 'Open Settings and tap SMS at the top. You see which SMS company is connected there. To see or add credit, log in on that company’s own website.', to('Settings', '/admin/settings')],
  [/\b(pop ?up|announce\w*)\b/, 'Open Agent announcements and tap Add announcement. Write your heading and message, choose Pop-up or a line at the top, choose who sees it, and tap Save. To stop it, turn off Show it and save again.', to('Announcements', '/admin/agents?tab=announce')],
  [/\b(put|mark|bring|make|return|change)\b.*\b(back|in) ?(in)? ?stock\b|\brestock\w*\b|\bstock\b.*\bback\b/, 'Open Products. Choose the network, then tap Back in stock on each bundle. The short break notice goes away by itself when one bundle of that network is back.\n\nFirst ask the supplier if it is really ready, or new orders will wait.', to('Products', '/admin/products')],
  [/\b(add|bring|invite|give|make)\b.*\b(worker|staff|helper|assistant|admin|brother|sister|partner|someone|person)\b.*\b(help|work|admin|access|take over|team|manage)?\b|\btake over\b/, 'Open Team and make an invite link. Choose what the person may do, and send the link to that person only. Never give anyone your own password.\n\nThey can then ask me the same questions you ask me.', to('Team', '/admin/team')],
  [/\bhow (does|do) (the |this |my |our )?(system|website|site|business|shop) works?\b/, 'In short:\n\n1. A customer or an agent’s customer pays. Paystack confirms the money.\n2. The website sends the order to the supplier you chose for that network.\n3. The supplier delivers, and the order turns Delivered by itself.\n4. The agent’s profit is added, and yours is what is left after the supplier, the agent and Paystack.\n\nYour daily work: clear Needs review and the Hold list, pay withdrawals, and keep money with your supplier. Ask me "what should I do now" at any time.', to('Command center', '/admin')],
  [/\b(make|turn|change|move|migrate|convert|upgrade)\w*\b.*\b(customer|user|person|someone|account|him|her|them)\b.*\bagent\b|\bcustomer\b.*\b(to|into|become|be)\b.*\bagent\b/, 'Open All accounts, tap the person, then tap Make an agent. Check the store name and link, and save. The store opens at once, they pay nothing, and they keep the same login, orders and wallet.', to('All accounts', '/admin/customers')],
  [/\b(keep|keeps|stop) (on )?(sending|trying|retrying)\b|\b(system|site|website|it)\b.*\b(retry|try|send)\w*\b.*\bfail/, 'Only when the supplier says it is still checking the number. Then the website tries again every 5 minutes, up to 12 times, and stops. The supplier charges nothing for those tries. Once a supplier has accepted an order, the website never sends it again by itself.'],
  [/\b(password|log ?in|sign ?in)\b.*\b(agent|customer|someone|person|he|she|her|his|their)|\b(agent|customer|someones?|person|he|she|her|his|their)\b.*\b(password|log ?in|sign ?in)\b/, 'Open the agent (or the person in All accounts) and tap Password reset link. Send that link privately to them only. It works once, for 24 hours, and they choose their own new password.\n\nAgents also log in again every 48 hours. That is normal.', to('Agents', '/admin/agents'), to('All accounts', '/admin/customers')],
  [/\btop ?up\b.*\bsupplier|\bsupplier\w*\b.*\b(top ?up|deposit)\b|\btop ?up\b.*\bdata ?(sika|mart|boss|hub)|\b(deposit|money)\b.*\b(into|to|in)\b.*\bdata ?(sika|mart|boss|hub)/, 'You top up on the supplier’s own website, not here. After that, write the amount in the My money box so your record is right. The new balance shows on our site by itself.', to('My money', '/admin'), to('Suppliers & routing', '/admin/suppliers')],
  [/\b(customer|someone|person|he|she|they)\b.*\b(want|need|ask|demand)\w*\b.*\b(refund|money back)\b/, 'Send me the order number or the phone number, and I will tell you if it should be refunded.\n\nThe rule: delivered, no refund. Still with the supplier, wait for their answer first. Failed or refused, you can refund it.', to('Cancelled & refunds', '/admin/cancelled')],
  [/\bagents?\b.*\bprofits?\b.*|\bprofits?\b.*\bof\b.*\bagents?\b/, 'Open Agents and tap one agent. You see the earnings balance, every sale, sub-agents and withdrawals. For all agents together, ask me "Best agents this week".', to('Agents', '/admin/agents')],
  [/\bgroup\b.*\blinks?\b|\blinks?\b.*\bgroup\b/, 'Open Agents, then Groups. Make a group and share its link. Every sale from that link is counted for the group.', to('Group links & sales', '/admin/agents?tab=groups')],
  [/\b(delete|remove)\b.*\b(product|bundle|package)\b/, 'Do not delete it, because old orders still use it. Open Products and tap Out of stock, or pause it. Customers cannot buy it any more.', to('Products', '/admin/products')],
  [/\bwhat is\b.*\bcommission\b|\bmean\w*\b.*\bcommission\b/, 'Commission is what an agent earns when they sell. It is the difference between the price you give the agent and the price they sell at. It counts when the order is delivered.', to('Agents', '/admin/agents')],
  [/\b(give|send|share|create|make|get)\b.*\bfree data\b|\bfree data\b.*\bcodes?\b|\bcodes?\b.*\bfree data\b/, 'Open Agents, then Free data. Choose the bundle and how many, and send the code to the person. Each code works once.', to('Free data codes', '/admin/agents?tab=free')],
  [/\b(give|make|create|generate|get|need|where)\b.*\b(codes?|voucher)\b|\bmonth codes?\b|\bregistration codes?\b|\b(renew|activate|open|register|extend)\w*\b.*\b(agent|store|someone|person|them)\b.*\b(free|myself|without pay\w*|my ?self)\b|\bactivate\b.*\bagents?\b|\brenew\b.*\bagents?\b/, 'Three ways:\n\n1. Someone who applied but did not pay: open the agent and tap Open store now. It is free.\n\n2. Give a code: open Agents, Month codes, and make one. The person opens the payment page, taps "I have a code" below the Pay button, and types it. It works once.\n\n3. Agent whose month ended: open the agent, tap Change plan or fee, and change the Paid until date.', to('Month codes', '/admin/agents?tab=vouchers'), to('Agents', '/admin/agents')],
  [/\b(turn|switch|put)\w*\b.*\bexpress\b|\bexpress\b.*\b(on|off|price|prices)\b/, 'Open Products and look for the MTN Express box. First tap refresh costs, then check that every price is above what the supplier takes, then switch it on. It cannot be switched on if a price makes a loss or its supplier is off. Test one 1GB first, so you know it is really fast.', to('Products', '/admin/products')],
  [/\b(switch|turn|put|shut)\w*\b.*\boff\b.*\b(supplier|data ?sika|data ?mart|data ?boss|data ?hub)|\b(supplier|data ?sika|data ?mart|data ?boss|data ?hub)\w*\b.*\boff\b/, 'Open Suppliers & routing, find it and tap Switch off.\n\nBe careful: if orders still go to that supplier, customers can pay but nothing is sent. First choose another supplier for that network, or mark the bundles out of stock.', to('Suppliers & routing', '/admin/suppliers')],
  [/\bmaintenance\b|\b(close|stop|shut|pause)\b.*\b(site|website|shop)\b/, 'Open Settings and find Maintenance mode. While it is on, nobody can buy. Switch it off as soon as you finish.', to('Settings', '/admin/settings')],
  [/\b(block|ban|suspend|stop)\b.*\b(customer|user|person|account|someone)\b/, 'Open All accounts, choose the person, and tap Suspend account. They are signed out and cannot use the account. You can bring them back there too.', to('All accounts', '/admin/customers')],
  [/\bagents?\b.*\bwithdraw\w*\b/, 'The agent opens Profit in their dashboard, taps Withdraw, and types the amount and their MoMo number and name. It then shows for you in Withdrawals. Send the money, then tap Mark paid.', to('Withdrawals', '/admin/agents?tab=withdrawals')],
  [/\b(verify|check)\b.*\b(many|bulk|plenty|list|numbers)\b/, 'Open Verify numbers and tap Many numbers. Paste up to 100 MTN numbers, one on each line, and tap Check numbers. It is free, and it keeps checking the ones that are not ready.', to('Verify numbers', '/number-check')],
  [/\b(send|resend|deliver)\b.*\b(again|order|another supplier|back)\b/, 'Open the order, choose a supplier that is working, and tap Send.\n\nFirst check that it was not delivered. If the supplier still has it, wait for their answer, or the person may get it twice and you pay twice.', to('Needs review', '/admin/review'), to('Failed orders', '/admin/failed'), to('Hold list', '/admin/holds')],
  [/\bmean(s|ing)?\b.*\breview\b|\breview\b.*\bmean/, 'Needs review means it was paid, but the supplier refused it or did not give a clear answer. It waits for you. Send me the order number and I will tell you what to do with it.', to('Needs review', '/admin/review')],
  [/\b(queued?|hold)\b.*\bmean|\bmean\w*\b.*\b(queued?|on hold)\b/, 'Queued or On hold means it was paid but is not with a supplier yet. Either the number is still being checked, or no supplier was switched on. Send me the order number and I will tell you which one.', to('Hold list', '/admin/holds')],
  [/\b(processing|sending)\b.*\bmean|\bmean\w*\b.*\b(processing|sending)\b/, 'Processing or Sending means the supplier took the order and has not delivered it yet. Do not send it again.', to('Orders', '/admin/orders')],
  [/\bput (a)?side\b|\bset aside\b/, 'It is the profit of your agents and sub-agents. It is not yours. Keep it, so you can pay them when they withdraw.', to('Full record', '/admin/books')],
  [/\b(says?|show(s|ing)?|marked)\b.*\bdelivered\b.*|\bdelivered\b.*\b(not|didnt|dont|no)\b.*\b(receive|get|see|got|come)/, 'Send me the phone number or the order number, and I will give you the supplier’s code for it. Then message the supplier with that code. Do not refund before they answer, because the supplier says it was delivered.\n\nAlso ask the person to check their data balance on that SIM.'],
  [/\b(says?|said|claims?|someone|customer|person|he|she)\b.*\bpaid\b.*\b(no|not|but|without|cant|dont)\b/, 'Send me the phone number that was to get the data, and I will tell you if the money reached you.\n\nIf I see no order, ask the person for the MoMo message. You can also open the order and tap Check Paystack / supplier.', to('Orders', '/admin/orders')],
  [/\bwrong number\b/, 'Send me the order number. If it is not delivered yet, you may still stop it. If it was delivered, the data is gone to that number and the network cannot take it back, so do not refund it.', to('Orders', '/admin/orders')],
  [/\b(hack\w*|safe|secure|security)\b/, 'The website blocks hackers by itself and tells you when it does. Payments are checked with Paystack, not with what the browser says. For you: turn on two-step login in Security, and never share your password or any API key.', to('Security', '/admin/security')],
  [/\bconfus\w*|\btired\b|\bstress\w*|\bdont understand\b|\bhelp me\b|\bwhat can (you|i ask)\b/, 'No problem, boss. You can ask me:\n\n• "Was 0241234567 paid?"\n• "Why is AIG… not moving?"\n• "Is Data Sika working?"\n• "How much can I take?"\n• "When will Paystack pay me?"\n• "Check my site"\n• "How do I give an agent a free code?"\n\nSend an order number or a phone number, and I will tell you what happened and what to do.'],
];

export async function bossAnswer(t: string, raw: string, ref: string | null, phone: string | null, before: { ref: string | null; phone: string | null } = { ref: null, phone: null }): Promise<BossReply | null> {
  const x = ` ${raw.toLowerCase().replace(/[’']/g, '')} ${t} `; const doIt = /^\W*(please |pls |can you |could you |kindly |shaizy )*(refund|approve|reject|pay|send|change|cancel|give|transfer|deliver|mark)\b/i.test(raw);
  if ((ref || phone) && !doIt && !/\b(verif\w*|unverified|eligible|registered|which (network|line|sim)|which supplier|switch)\b/.test(x)) return orders(ref, phone);
  if (doIt && (ref || phone)) return null;
  // "Should I refund it?" after an order was named: "it" is that order.
  if ((before.ref || before.phone) && !doIt && raw.length < 70 && /\b(it|this one|that one|this order|that order|the order|the money|am)\b/.test(x) && /\b(paid|pay|refund|send|sent|resend|deliver\w*|double|moving|status|reach\w*|come|reason|why|supplier)\b/.test(x) && !/\bhow (do|can|to)\b/.test(x)) return orders(before.ref, before.ref ? null : before.phone);
  if (/\bpaystack\b/.test(x) && /\b(when|pay(ing)? me|payouts?|settle\w*|pending|different|difference|match|same|dashboard|compare|receive|my money|never|not|yet|come|reach\w*)\b/.test(x) && !/\b(customer|someone|he|she|refund)\b/.test(x)) return paystack();
  if (/\b(how much|what)\b.*\b(can|should) (i|we) (take|use|withdraw|chop|spend)\b|\bwhich money is (mine|for me)\b|\bmy own money\b|\bcan i (take|use|withdraw|remove) (my|the|some) (profit|money|share)\b/.test(x)) return mine();
  for (const [re, reply, ...links] of HOW) if (re.test(x)) { const a = /\b(active|activate|paid|status|store)\b/.test(x) ? await agent(raw) : null; return a ?? { reply, links }; }
  const names = /\b(data ?sika|data ?mart|data ?boss(hub)?|data ?hub|my ?zta ?(data)?|suppliers?)\b/.test(x);
  if ((names && /\b(working|work|down|okay|ok|fine|slow|problem|stopp?(ed)?|balance|deliver\w*|delay\w*|not|status|how is)\b/.test(x) && !/\b(change|add|switch|choose|fast(est)?)\b/.test(x)) || /\b(site|website|system|our|us)\b.*\b(fault|or (the )?supplier)\b|\bwhose fault\b/.test(x) || (/\b(orders?|deliver(y|ies))\b.*\b(delay\w*|slow|late|not (coming|moving|going|delivering|reflecting|delivered)|no (dey )?(come|move|reflect|deliver)\w*|stuck|keeps? long|taking long)\b/.test(x) && !/\bhow many\b/.test(x))) return suppliers(x);
  return agent(raw);
}
/** "How do I…" with no known answer must never be answered with today's sales. */
export const asksHow = (raw: string) => /^\W*(how (do|can|to|should|did)|can i|where (do|can)|what (does|is the meaning)|why)\b/i.test(raw) && !/\b(profit|sales?|sold|record|summary|made|earn\w*)\b/i.test(raw);
