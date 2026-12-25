import { config } from '../config.js';
import { one, q } from '../db/pool.js';
import { normalizeGhPhone } from '../lib/util.js';
import { log } from '../lib/log.js';
import { GREETING, NETWORKS, THANKS, best, facts, gb, ghs, liveProducts, priceAnswer, tokens, type Link } from './assistant.js';
import { agentBalance, withdrawFeeBps, withdrawLimits, type AgentRow } from './agents.js';
import { staffIds } from './chat.js';
import { liveDelivery } from './eta.js';
import { refundOffer, withRefundState } from './orders.js';
import { queueUserPush, sendBroadcast } from './push.js';
import { businessRecord, comingProfit } from './records.js';
import { getSetting } from './settings.js';
import { topics, type Topic } from './shaizyknow.js';
import { todayTotals } from './today.js';
import { walletBalance } from './wallet.js';

/**
 * Shaizy, the assistant of the site. Everything it says comes from this shop's own data: orders, live prices, delivery
 * speed, the owner's records, and the answers the owner taught it. It never sends data, never refunds and never moves
 * money. What it cannot settle, it passes to the team with a short report.
 */
export interface Turn { role: 'user' | 'assistant'; content: string }
export interface Viewer { userId: number | null; name: string | null; phone: string | null; agent: AgentRow | null; owner: boolean; orderRef?: string | null; inChat?: boolean }
export interface ShaizyReply { reply: string; links: Link[]; handoff: boolean; chips?: string[]; topic: string }

const L = {
  track: { label: 'Track an order', to: '/track' }, buy: { label: 'Buy data', to: '/data-bundles' }, rates: { label: 'See all prices', to: '/rates' }, support: { label: 'Support', to: '/support' },
  refer: { label: 'Refer & earn', to: '/rewards/refer' }, wallet: { label: 'My wallet', to: '/account/transactions' }, deposit: { label: 'Deposit', to: '/account/deposit' }, forgot: { label: 'Reset my password', to: '/forgot-password' },
  profit: { label: 'Profit and withdrawal', to: '/agent/profit' }, agentOrders: { label: 'My store orders', to: '/agent/orders' }, check: { label: 'Check a number', to: '/number-check' }, orders: { label: 'My orders', to: '/account/orders' },
};
const netName = (c: string) => NETWORKS.find(([k]) => k === c)?.[1] ?? c;
const hide = (p: string) => (p?.length >= 10 ? `${p.slice(0, 3)}****${p.slice(-3)}` : p);
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const mins = (from: Date | string, to: Date | string = new Date()) => Math.max(0, Math.round((new Date(to).getTime() - new Date(from).getTime()) / 60_000));
function ago(m: number) {
  if (m < 2) return 'just now'; if (m < 60) return `${m} minutes ago`;
  if (m < 48 * 60) { const h = Math.floor(m / 60); return `about ${plural(h, 'hour')} ago`; }
  return `${Math.floor(m / 1440)} days ago`;
}
const span = (m: number) => (m < 1 ? 'under a minute' : m < 60 ? plural(m, 'minute') : m < 48 * 60 ? `about ${plural(Math.round(m / 60), 'hour')}` : plural(Math.round(m / 1440), 'day'));
const near = (m: number) => { const x = span(m); return x.startsWith('about') || x.startsWith('under') ? x : `about ${x}`; };
const clock = (d: Date | string) => new Date(d).toLocaleString('en-GB', { timeZone: 'Africa/Accra', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });

// ---------- Reading what a person means: spelling mistakes, short forms and everyday Ghanaian English ----------
const SHORT: [RegExp, string][] = [
  [/[’`]/g, "'"], [/\bpls+\b|\bplz\b|\babeg\b|\bplease\b|\bmepa wo ?kyew\b/g, ' '], [/\bdat[ae]s?\b|\bbundles?\b|\bgig(s|abytes?)?\b/g, 'data'], [/\bodas?\b|\boders?\b|\bordas?\b/g, 'order'],
  [/\bhvnt\b|\bhavnt\b|\bhaven't\b|\bhave not\b/g, 'havent'], [/\bdidn'?t\b|\bdid not\b/g, 'didnt'], [/\bhasn'?t\b|\bhas not\b/g, 'hasnt'], [/\bdon'?t\b|\bdo not\b/g, 'dont'], [/\bcan'?t\b|\bcannot\b/g, 'cant'], [/\bisn'?t\b|\bis not\b/g, 'isnt'],
  [/\brecieved?\b|\breceived?\b|\bgotten\b|\bseen\b|\bsee\b/g, 'receive'], [/\bdilivery\b|\bdeliverd?\b|\bdelivary\b|\bdelivered\b/g, 'delivery'], [/\bwit?h?draw(al|n|ing)?s?\b|\bcash ?out\b/g, 'withdraw'],
  [/\brefunds?\b|\brefund(ed|ing)\b|\bmoney back\b|\bbring(ing)? my money\b|\breturn my money\b|\bgive me my money\b/g, 'refund'], [/\bpasswords?\b|\bpasword\b|\bpass ?word\b|\bpasscode\b/g, 'password'],
  [/\bmoni\b|\bcash\b|\bsika\b/g, 'money'], [/\bwey\b|\bdey\b|\bno dey\b/g, ' '], [/\bnumba\b|\bnumer\b|\bnum\b|\bno\.\b/g, 'number'], [/\bwhats ?app\b/g, 'whatsapp'], [/\bme ?daase?\b|\bmedaase\b/g, 'thank you'], [/\b(mepɛ|mepe) (sɛ|se)?\b|\bmepɛ\b/g, 'i want'], [/\b(ɛ|e)?y[ɛe] s[ɛe]n\b|\bs[ɛe]n na\b/g, 'how much'], [/\b(mma(e)?|mmaa|aba|nba|mmae[ɛe])\b/g, 'didnt arrive'], [/\bwo ?h[ɛe] ?fa\b|\b(ɛ|e)wo he\b/g, 'where is'],
  [/\bcome through\b|\barriv(ed|e|ing)?\b|\bentere?d?\b|\bland(ed)?\b|\breach(ed)?\b|\breflect(ed)?\b/g, 'arrive'],
];
/** Words that matter here. A longer word with one wrong letter is read as the right one ("acount", "regster", "withdrow"). */
const WORDS = ['delivery', 'withdraw', 'deposit', 'password', 'refund', 'account', 'register', 'airtime', 'receipt', 'cancel', 'agents', 'reseller', 'verified', 'network', 'balance', 'wallet', 'install', 'profit', 'prices', 'expire', 'checker', 'community', 'leaderboard', 'referral', 'membership', 'mashup', 'electricity', 'notification', 'transaction', 'payment', 'supplier', 'customer', 'complain', 'location', 'discount', 'whatsapp', 'channel', 'download', 'iphone', 'android', 'telecel', 'airteltigo', 'receive', 'pending', 'reviewing', 'sending', 'mobile', 'number', 'bundle'];
const fix = (t: string) => t.split(' ').map((w) => (w.length < 6 || /\d/.test(w) || WORDS.includes(w) || WORDS.includes(w.replace(/s$/, '')) ? w : WORDS.find((x) => x.length > 5 && close(w, x)) ?? w)).join(' ');
export function clean(s: string) { let t = ` ${s.toLowerCase()} `; for (const [re, w] of SHORT) t = t.replace(re, w); t = fix(t.replace(/\s+/g, ' ').trim()); return t; }
/** These are answered before looking for an order, because their words sound like an order problem but ask something else. */
const EARLY = ['noprompt', 'later', 'wrongnet', 'less', 'use', 'statuses', 'twice', 'pinask', 'samenumber', 'expired', 'cancel'];
const REF = /\bAIG[A-Z0-9]{7}\b/i;
export const refIn = (s: string) => REF.exec(s.replace(/(AIG)[\s-]+/i, '$1'))?.[0].toUpperCase() ?? null;
/** The first Ghana number in the text, and a number that was typed wrongly (so the person can be helped to fix it). */
export function phoneIn(s: string): { phone: string | null; wrong: string | null } {
  const found = s.replace(REF, ' ').match(/\+?\d[\d\s-]{6,16}\d/g) ?? []; let wrong: string | null = null;
  for (const f of found) {
    const p = normalizeGhPhone(f); if (p) return { phone: p, wrong: null };
    const d = f.replace(/\D/g, ''); if (/^(0|233)/.test(d) && d.length >= 8 && d.length <= 13) wrong = d;
  }
  return { phone: null, wrong };
}
const ANGRY = /\b(useless|scam+(ers?|ming)?|thie(f|ves)|fraud(ulent|ster)?|fool(s|ish)?|stupid|nonsense|angry|annoy(ed|ing)|disappoint(ed|ing)?|rubbish|worst|steal(ing)?|stole|419|hopeless|cheat(ers?|ing|ed)?|liars?|lying|crooks?|wicked|criminals?|police|court|kwasia|tired of|fed up|no response|not responding|nobody|ignor(ed?|ing)|bad service)\b|\?{3,}|!{3,}/i;
const PROBLEM = /\b(havent|didnt|hasnt|dont|isnt|not|no|never|yet|still|where|when|waiting|delay(ed|ing)?|pending|stuck|slow|long|missing|failed|check(ing)?|status|track(ing)?|review(ing)?|processing|update)\b/;
const ABOUT_ORDER = /\b(order|data|purchase|airtime|transaction|delivery|arrive|receive|mb|gb)\b/;
const has = (t: string, ...res: RegExp[]) => res.every((r) => r.test(t));

/** Does this message talk about an order that has a problem or needs checking? */
export function asksAboutOrder(t: string) {
  if (/\b(where is|wheres|status of|track|check) (my |the |this )?(order|data|money|purchase)\b/.test(t)) return true;
  if (/\bmy (order|data|purchase|airtime)s?\b/.test(t) && PROBLEM.test(t)) return true;
  if (/\b(havent|didnt|hasnt|not|never|no|yet to|dont) (yet )?(been )?(get|got|receive|arrive|come|delivery|enter)\b/.test(t)) return true;
  if (/\b(order|data) (no|not|havent|hasnt|didnt|never|still|is still|isnt)\b/.test(t)) return true;
  if (/\bwill i (get|receive)\b|\bwhen will (i|it|my)\b|\bstill waiting\b|\bi have been waiting\b|\border (is )?(pending|stuck|failed|delay(ed)?|processing|reviewing)\b/.test(t)) return true;
  return false;
}
const paidNoData = (t: string) => /\b(i|have|already|was|been|money|momo)\b.*\b(paid|pay|sent money|debited|deducted|charged|removed|taken|gone)\b/.test(t) && /\b(no|not|never|didnt|havent|hasnt|without|but|yet|dont|cant)\b/.test(t);

// ---------- Orders ----------
const ORDER_COLS = `id, reference, status, network_code, recipient_phone, contact_phone, user_id, total_minor, payment_source, product_snapshot->>'name' AS product, created_at, paid_at, delivered_at`;
async function speedLine(net: string) {
  const d = await liveDelivery(net).catch(() => null); if (!d) return '';
  return d.state === 'slow' ? `${netName(net)} is slow right now, ${near(d.minutes)} for an order.` : `${netName(net)} orders are arriving in under ${span(d.minutes)} right now.`;
}
interface OrderView { text: string; links: Link[]; open: boolean; urgent: boolean; done: boolean; report: string }
async function orderView(o: any): Promise<OrderView> {
  const what = `${o.product ?? 'Your order'} ${netName(o.network_code)} for ${hide(o.recipient_phone)}`; const link = { label: `See ${o.reference}`, to: `/track?ref=${o.reference}` };
  const waited = o.paid_at ? mins(o.paid_at) : 0; const rep = (s: string) => `${o.reference}: ${o.product} ${netName(o.network_code)} to ${o.recipient_phone}, ${ghs(Number(o.total_minor))}. ${s}`;
  switch (o.status) {
    case 'successful': return { done: true, open: false, urgent: false, links: [link], report: '', text: `Order ${o.reference} is delivered ✅\n${what} arrived on ${clock(o.delivered_at ?? o.created_at)}.\n\nIf you do not see it yet, restart the phone and check the data balance again. Some phones show it late.` };
    case 'paid': case 'queued': case 'processing': {
      const long = waited >= 120;
      return { done: false, open: true, urgent: long, links: [link], report: rep(`Paid ${ago(waited)} and still not delivered.`), text: `Order ${o.reference} is on the way.\n${what}. We got your payment ${ago(waited)}, so your money is safe.\n\n${await speedLine(o.network_code)} You do not need to pay again. The page changes to Delivered by itself.${long ? '\n\nThis one has waited longer than it should, so I have told the team to check it with the network now.' : ''}` };
    }
    case 'needs_review': return { done: false, open: true, urgent: waited >= 30, links: [link], report: rep(`Reviewing. Paid ${ago(waited)}.`), text: `Order ${o.reference} is being checked by our team.\n${what}. We got your payment ${ago(waited)} and your money is safe.\n\nThe network needs a little more time to confirm this number or this order. We either deliver it or give your money back. Please do not pay again.` };
    case 'failed': {
      const [x] = await withRefundState([o]); const offer = await refundOffer(o).catch(() => null); const st = (x as any).refund_state;
      const base = `Order ${o.reference} was not delivered. I am sorry about that.\n${what}, ${ghs(Number(o.total_minor))}.\n\n`;
      if (st === 'number') return { done: false, open: true, urgent: false, links: [{ label: 'Send my MoMo number', to: link.to }], report: rep('Failed. Waiting for the customer to send a Mobile Money number.'), text: `${base}Your refund is approved. We only need to know where to send it. Open the order and add your Mobile Money number, the name on it and your transaction ID.` };
      if (st === 'wallet') return { done: false, open: true, urgent: false, links: [link], report: rep('Failed. Wallet refund waiting for approval.'), text: `${base}Your money is going back to your wallet on this website. You do not need to send any number.` };
      if (st === 'waiting') return { done: false, open: true, urgent: false, links: [link], report: rep('Failed. Refund waiting to be sent.'), text: `${base}Your refund is being processed. You do not need to do anything.` };
      if (offer?.canRequest) return { done: false, open: true, urgent: true, links: [{ label: 'Ask for my refund', to: link.to }], report: rep('Failed. The customer can ask for a refund now.'), text: `${base}You can ask for your money back now. Open the order and tap the refund button.` };
      return { done: false, open: true, urgent: true, links: [link], report: rep(`Failed. Resend or refund. Paid ${ago(waited)}.`), text: `${base}We are trying to send it again. If it still does not work, you can ask for a full refund${offer?.hoursLeft ? ` in about ${plural(offer.hoursLeft, 'hour')}` : ''}. Your money is safe.` };
    }
    case 'refund_pending': return { done: false, open: true, urgent: false, links: [link], report: rep('Refund on the way.'), text: `Your refund of ${ghs(Number(o.total_minor))} for ${o.reference} is on the way. Refunds to Mobile Money or card can take a few working days.` };
    case 'refunded': return { done: true, open: false, urgent: false, links: [link], report: '', text: `Order ${o.reference} was refunded. ${ghs(Number(o.total_minor))} went back to ${o.payment_source === 'wallet' ? 'your wallet on this website' : 'the way you paid'}.` };
    default: return { done: false, open: false, urgent: false, links: [L.track, L.buy], report: rep('Payment has not reached us.'), text: `I found ${o.reference}, but no payment has reached us for it, so it was not sent.\n\nIf you did not approve the prompt, nothing was taken and you can order again. If money left your phone, wait 5 minutes: we check with Paystack by ourselves and send the data once the payment shows.` };
  }
}
const WAITING = ['paid', 'queued', 'processing', 'needs_review', 'failed', 'refund_pending'];

/** Tells the owner once in a while about one order a customer keeps asking about. Never twice within 3 hours for the same order. */
async function reportToOwner(ref: string, body: string) {
  await queueUserPush(await staffIds(), { title: `Shaizy: a customer needs help with ${ref}`, body: body.slice(0, 170), url: `/admin/orders/${ref}`, tag: `shaizy-${ref}` }, `shaizy:${ref}:${Math.floor(Date.now() / (3 * 3600_000))}`).catch((e) => log.warn('shaizy report failed', { err: e }));
}

async function ordersFor(v: Viewer, ref: string | null, phone: string | null): Promise<any[]> {
  if (ref) return q(`SELECT ${ORDER_COLS} FROM orders WHERE reference = $1`, [ref]);
  // Same rule as the Track page: a number shows its orders of the last 60 days, never who bought them.
  if (phone) return q(`SELECT ${ORDER_COLS} FROM orders WHERE (recipient_phone = $1 OR contact_phone = $1) AND paid_at IS NOT NULL AND created_at > now() - interval '60 days' ORDER BY created_at DESC LIMIT 6`, [phone]);
  if (v.userId) return q(`SELECT ${ORDER_COLS} FROM orders WHERE user_id = $1 AND paid_at IS NOT NULL AND created_at > now() - interval '30 days' ORDER BY created_at DESC LIMIT 6`, [v.userId]);
  return [];
}
async function orderAnswer(v: Viewer, rows: any[], angry: boolean): Promise<ShaizyReply> {
  const waiting = rows.filter((o) => WAITING.includes(o.status)); const main = waiting[0] ?? rows[0];
  const view = await orderView(main); let text = view.text;
  const others = waiting.filter((o) => o !== main);
  if (others.length) text += `\n\nYou also have ${plural(others.length, 'other order')} we are working on:\n${others.slice(0, 4).map((o) => `${o.reference}: ${o.product} for ${hide(o.recipient_phone)}, ${STATUS_WORD[o.status] ?? o.status}`).join('\n')}`;
  if (view.urgent) await reportToOwner(main.reference, view.report);
  if (view.done && main.status === 'successful' && !angry) text += '\n\nHappy with us? Share your link with friends and family, and you earn when they buy.';
  return { reply: text, links: view.done && main.status === 'successful' && !angry ? [...view.links, L.refer] : view.links, handoff: view.urgent || (angry && view.open), topic: 'order', chips: view.open ? ['Is it slow today?', 'I want a refund', 'Talk to a person'] : ['Buy data', 'Talk to a person'] };
}
const STATUS_WORD: Record<string, string> = { paid: 'sending', queued: 'sending', processing: 'sending', needs_review: 'being checked', failed: 'not delivered', refund_pending: 'refund coming' };

// ---------- What the owner taught it ----------
const norm = (s: string) => [...new Set(tokens(clean(s)))].sort().join(' ').slice(0, 200);
async function taught(question: string): Promise<{ id: number; answer: string } | null> {
  const rows = await q<{ id: number; question: string; answer: string }>('SELECT id, question, answer FROM shaizy_answers ORDER BY id DESC LIMIT 300');
  if (!rows.length) return null;
  const word = (w: string) => w.replace(/s$/, ''); const mine = new Set(tokens(clean(question)).map(word)); if (!mine.size) return null;
  let top: { id: number; answer: string; score: number } | null = null;
  for (const r of rows) {
    const t = new Set(tokens(clean(r.question)).map(word)); if (!t.size) continue;
    const both = [...t].filter((w) => mine.has(w) || [...mine].some((m) => close(m, w))).length; const score = (2 * both) / (t.size + mine.size);
    if (both >= Math.min(2, t.size) && score >= 0.6 && (!top || score > top.score)) top = { id: Number(r.id), answer: r.answer, score };
  }
  if (top) await q('UPDATE shaizy_answers SET uses = uses + 1 WHERE id = $1', [top.id]).catch(() => {});
  return top;
}
/** One letter wrong in a longer word still counts as the same word. */
export function close(a: string, b: string) {
  if (a === b) return true; if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, miss = 0;
  while (i < a.length && j < b.length) { if (a[i] === b[j]) { i++; j++; continue; } if (++miss > 1) return false; if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; } }
  return miss + (a.length - i) + (b.length - j) <= 1;
}
async function remember(question: string) {
  const n = norm(question); if (n.length < 4 || /\d{6,}/.test(question)) return; // never keep numbers people type
  await q(`INSERT INTO shaizy_questions (norm, question) VALUES ($1,$2) ON CONFLICT (norm) DO UPDATE SET times = shaizy_questions.times + 1, last_at = now()`, [n, question.trim().slice(0, 300)]).catch(() => {});
}

// ---------- Owner: the business in one question ----------
async function supplierSpeeds(net?: string | null) {
  return q<{ id: number; name: string; is_enabled: boolean; balance_minor: number | null; n: number; median: number | null; waiting: number }>(`SELECT s.id, s.name, s.is_enabled, s.balance_minor,
      (SELECT count(*)::int FROM orders o WHERE o.supplier_id = s.id AND NOT o.is_test AND o.status = 'successful' AND o.delivered_at > now() - interval '24 hours' AND o.delivered_at > o.paid_at AND ($1::text IS NULL OR o.network_code = $1)) AS n,
      (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM o.delivered_at - o.paid_at) / 60)::float FROM orders o WHERE o.supplier_id = s.id AND NOT o.is_test AND o.status = 'successful' AND o.delivered_at > now() - interval '24 hours' AND o.delivered_at > o.paid_at AND ($1::text IS NULL OR o.network_code = $1)) AS median,
      (SELECT count(*)::int FROM orders o WHERE o.supplier_id = s.id AND NOT o.is_test AND o.status = 'processing' AND ($1::text IS NULL OR o.network_code = $1)) AS waiting
    FROM suppliers s WHERE s.is_enabled ORDER BY s.name`, [net ?? null]);
}
async function ownerAnswer(t: string, raw: string): Promise<ShaizyReply | null> {
  const out = (reply: string, links: Link[] = [], chips = ['How is today?', 'My profit this week', 'What needs me now?', 'Which supplier is fast?']): ShaizyReply => ({ reply, links, handoff: false, topic: 'owner', chips });
  const ref = refIn(raw); const net = NETWORKS.find(([, , re]) => re.test(t))?.[0] ?? null;
  if (/\bsuppliers?\b|\bswitch\b|\bdatamart\b|\bdata ?sika\b|\bdatahub\b/.test(t) || (ref && /\b(where|which|send|resend|place)\b/.test(t))) {
    const o = ref ? (await ordersFor({ userId: null, name: null, phone: null, agent: null, owner: true }, ref, null))[0] : null;
    const rows = await supplierSpeeds(o?.network_code ?? net); if (!rows.length) return out('No supplier is switched on right now.', [{ label: 'Suppliers', to: '/admin/suppliers' }]);
    const line = (r: (typeof rows)[number]) => `${r.name}: ${r.n ? `${near(Math.round(Number(r.median)))} per order (${plural(r.n, 'delivery').replace('deliverys', 'deliveries')} in 24 hours)` : 'no deliveries in the last 24 hours, so I cannot judge the speed'}${r.waiting ? `, ${r.waiting} still waiting` : ''}${r.balance_minor !== null ? `, balance ${ghs(Number(r.balance_minor))}` : ''}`;
    const good = rows.filter((r) => r.n >= 3).sort((a, b) => Number(a.median) - Number(b.median))[0];
    return out(`${o ? `${o.reference} is ${STATUS_WORD[o.status] ?? o.status}. ` : ''}Your connected suppliers${net || o ? ` for ${netName(o?.network_code ?? net!)}` : ''}:\n${rows.map(line).join('\n')}\n\n${good ? `${good.name} is the fastest right now.` : 'There are too few deliveries to name the fastest one.'}${o ? ' Before you send it again, check on the first supplier that it was not delivered, so nobody gets data twice.' : ''}`, [...(o ? [{ label: `Open ${o.reference}`, to: `/admin/orders/${o.reference}` }] : []), { label: 'Suppliers & routing', to: '/admin/suppliers' }]);
  }
  if (/\b(needs? me|attention|to do|waiting|pending|withdraw|refund|problems?|stuck|failed|review(ing)?|urgent)\b/.test(t)) {
    const c = (await one(`SELECT (SELECT count(*)::int FROM orders WHERE status = 'failed' AND NOT is_test) AS failed, (SELECT count(*)::int FROM orders WHERE status = 'needs_review' AND NOT is_test) AS review,
        (SELECT count(*)::int FROM orders WHERE status = 'processing' AND NOT is_test AND paid_at < now() - interval '2 hours') AS slow, (SELECT count(*)::int FROM chat_conversations WHERE status = 'open' AND needs_team AND last_message_at > now() - interval '3 days') AS chats`))!;
    const w = await q(`SELECT a.store_name, w.amount_minor, w.fee_minor FROM agent_withdrawals w JOIN agents a ON a.id = w.agent_id WHERE w.status IN ('requested','processing') ORDER BY w.id LIMIT 6`);
    const r = await q(`SELECT o.reference, r.amount_minor, r.payout_momo, o.payment_source FROM refunds r JOIN orders o ON o.id = r.order_id WHERE r.status = 'requested' AND NOT o.is_test ORDER BY r.id LIMIT 6`);
    const lines = [w.length ? `Withdrawals to pay: ${w.length}\n${w.map((x) => `• ${x.store_name}: send ${ghs(Number(x.amount_minor) - Number(x.fee_minor ?? 0))}`).join('\n')}` : 'No withdrawal is waiting.', r.length ? `Refunds to approve: ${r.length}\n${r.map((x) => `• ${x.reference}: ${ghs(Number(x.amount_minor))}${x.payment_source === 'wallet' ? ' to the wallet' : x.payout_momo ? '' : ' (waiting for their number)'}`).join('\n')}` : 'No refund is waiting.',
      `Failed orders: ${c.failed}`, `Reviewing: ${c.review}`, `On the way for over 2 hours: ${c.slow}`, `Chats that need you: ${c.chats}`];
    return out(lines.join('\n'), [...(w.length ? [{ label: 'Withdrawals', to: '/admin/agents?tab=withdrawals' }] : []), ...(r.length ? [{ label: 'Refunds', to: '/admin/payments' }] : []), ...(c.failed ? [{ label: 'Failed orders', to: '/admin/failed' }] : []), ...(c.review ? [{ label: 'Reviewing', to: '/admin/review' }] : []), ...(c.chats ? [{ label: 'Live chat', to: '/admin/chat' }] : [])]);
  }
  if (/\b(profit|sales|sold|made|make|earn(ed)?|today|yesterday|week|agents?|sub|give|pay|business|how is|summary|record)\b/.test(t)) {
    const week = /\bweek/.test(t); const y = /\byesterday\b/.test(t); const day = new Date(Date.now() - (y ? 86_400_000 : 0)).toISOString().slice(0, 10);
    const [r, c] = await Promise.all([businessRecord(week ? 'week' : 'day', day), comingProfit()]); const when = week ? 'This week' : y ? 'Yesterday' : 'Today';
    return out(`${when} your profit is ${ghs(r.profitMinor)}.\n\nOrders: ${r.orders} (${(r.dataMb / 1024).toLocaleString('en-GB', { maximumFractionDigits: 1 })}GB)\nSales: ${ghs(r.salesMinor)}\nDelivered: ${r.delivered}\n\nFor your agents: ${ghs(r.agentsMinor)}\nFor sub agents: ${ghs(r.subAgentsMinor)}\nTotal to put aside: ${ghs(r.agentsMinor + r.subAgentsMinor)}\n\nPaystack will pay you: ${ghs(r.payoutMinor)}${!y && c.comingOrders && c.comingMinor > 0 ? `\n\n${plural(c.comingOrders, 'order')} on the way will add about ${ghs(c.comingMinor)}.` : ''}`, [{ label: 'Full record', to: '/admin/books' }]);
  }
  return null;
}

// ---------- Agents and sub agents ----------
async function agentAnswer(t: string, v: Viewer): Promise<ShaizyReply | null> {
  const a = v.agent!; const out = (reply: string, links: Link[]): ShaizyReply => ({ reply, links, handoff: false, topic: 'agent', chips: ['My profit', 'My sales today', 'How do I withdraw?', 'Is MTN fast now?'] });
  if (/\bwithdraw\b|\bpay ?out\b|\bget my (money|profit)\b/.test(t)) {
    const s = await getSetting('agents'); const lim = withdrawLimits(s, !!a.parent_agent_id) ; const fee = withdrawFeeBps(s); const bal = await agentBalance(Number(a.id));
    const w = await one(`SELECT amount_minor, status, created_at FROM agent_withdrawals WHERE agent_id = $1 AND status IN ('requested','processing') ORDER BY id DESC LIMIT 1`, [a.id]); const min = lim.min;
    return out(`You have ${ghs(bal)} profit you can withdraw.\n${w ? `\nYour withdrawal of ${ghs(Number(w.amount_minor))} from ${ago(mins(w.created_at))} is waiting to be paid. The owner has been told.\n` : ''}\nTo withdraw: open Profit, tap Withdraw, type the amount${min ? ` (from ${ghs(min)})` : ''}, your Mobile Money number and the name on it.${fee ? ` The withdrawal fee is ${fee / 100}%.` : ''}`, [L.profit]);
  }
  if (/\b(profit|balance|earn(ed|ings)?|commission|made|make|sales|sold|orders? today|today|how is my store|my store)\b/.test(t) && !/\bprice\b/.test(t)) {
    const [bal, d] = await Promise.all([agentBalance(Number(a.id)), todayTotals({ userId: v.userId ?? undefined, agentId: Number(a.id) })]);
    const p = (await one(`SELECT COALESCE(sum(CASE WHEN agent_id = $1 THEN agent_profit_minor ELSE parent_profit_minor END), 0)::bigint AS today FROM orders WHERE via_store AND (agent_id = $1 OR parent_agent_id = $1) AND status = 'successful' AND delivered_at >= date_trunc('day', now())`, [a.id]))!;
    return out(`Your store today:\nOrders: ${d.orders} (${(d.dataMb / 1024).toLocaleString('en-GB', { maximumFractionDigits: 1 })}GB)\nDelivered: ${d.delivered}\nOn the way: ${d.onTheWay}\nProfit from delivered orders: ${ghs(Number(p.today))}\n\nProfit you can withdraw: ${ghs(bal)}`, [L.profit, L.agentOrders]);
  }
  if (/\bsub ?agents?\b/.test(t) && !a.parent_agent_id) {
    const s = (await one(`SELECT count(*) FILTER (WHERE status = 'active')::int AS n FROM agents WHERE parent_agent_id = $1`, [a.id]))!;
    return out(`You have ${plural(s.n, 'active sub agent')}. When they sell, you earn the difference between your price and the price you set for them. Send your invite link from the Sub agents page to add more.`, [{ label: 'Sub agents', to: '/agent/subagents' }]);
  }
  return null;
}

/** A signed-in customer asking about their own buying. Only their own account is read. */
async function myAnswer(t: string, v: Viewer): Promise<ShaizyReply | null> {
  if (/\b(my )?(last|latest|recent|previous) (order|purchase|data)\b/.test(t)) { const rows = await ordersFor(v, null, null); if (rows.length) return orderAnswer(v, [rows[0]], false); }
  if (/\bhow (much|many)\b.*\b(i|have i|did i)\b.*\b(spen[dt]|bought|buy|ordered)\b|\bmy (history|orders|purchases)\b|\bmy account\b/.test(t)) {
    const x = (await one(`SELECT count(*)::int AS n, COALESCE(sum(total_minor), 0)::bigint AS m, COALESCE(sum((product_snapshot->>'data_mb')::bigint) FILTER (WHERE kind = 'data'), 0)::bigint AS mb, count(*) FILTER (WHERE delivered_at >= date_trunc('month', now()))::int AS month FROM orders WHERE user_id = $1 AND status = 'successful'`, [v.userId]))!;
    return { topic: 'mine', handoff: false, links: [L.orders, L.wallet], reply: `You have ${plural(x.n, 'delivered order')}: ${(Number(x.mb) / 1024).toLocaleString('en-GB', { maximumFractionDigits: 1 })}GB for ${ghs(Number(x.m))}. ${x.month} of them this month.\n\nWallet: ${ghs(await walletBalance(v.userId!))}.` };
  }
  return null;
}

/** How fast each network is right now, honestly, with a reason to still buy. */
async function speedAnswer(t: string): Promise<ShaizyReply> {
  const only = NETWORKS.filter(([, , re]) => re.test(t)); const nets = only.length ? only : NETWORKS; const lines: string[] = []; let slow = false;
  for (const [code, name] of nets) { const d = await liveDelivery(code).catch(() => null); if (!d) continue; if (d.state === 'slow') slow = true; lines.push(d.state === 'slow' ? `${name}: slow now, ${near(d.minutes)}` : `${name}: normal, under ${span(d.minutes)}`); }
  if (!lines.length) return { reply: 'Most bundles arrive within minutes of payment. The order page shows the progress live.', links: [L.buy], handoff: false, topic: 'speed' };
  return { reply: `${lines.join('\n')}\n\n${slow ? 'Slow does not mean lost. Every paid order is delivered or refunded, so you can order now and keep your place in the line. If you need data this minute, start with a network that is normal.' : 'It is a good time to buy.'}`, links: [L.buy], handoff: false, topic: 'speed', chips: ['MTN prices', 'Track my order'] };
}
async function buyAnswer(t: string): Promise<ShaizyReply | null> {
  const size = /(\d+(?:\.\d+)?)\s?(gb|mb|data)/.exec(t); const nets = NETWORKS.filter(([, , re]) => re.test(t)); if (!size) return null;
  const mb = Math.round(Number(size[1]) * (size[2] === 'mb' ? 1 : 1024)); const rows = (await liveProducts()).filter((r) => r.data_mb === mb && (!nets.length || nets.some(([c]) => c === r.network_code)));
  if (!rows.length) return { reply: `We do not have ${gb(mb)}${nets[0] ? ` for ${nets[0][1]}` : ''} right now. These are the sizes we have.`, links: [L.rates], handoff: false, topic: 'buy' };
  return { reply: `${rows.map((r) => `${netName(r.network_code)} ${gb(r.data_mb)}: ${ghs(r.total)}`).join('\n')}\n\nTap to buy: choose the bundle, type the number that gets the data, and approve the prompt on your phone. Check the number well before you pay, because data that is already delivered cannot be taken back.`, links: rows.map((r) => ({ label: `Buy ${netName(r.network_code)} ${gb(r.data_mb)}`, to: `/data-bundles?network=${r.network_code}` })), handoff: false, topic: 'buy' };
}

const CALM = ['I am sorry about this. I understand how it feels when you have paid and you are waiting. Let me help you now.', 'You are right to be upset, and I am sorry. Let me look at it with you.', 'I hear you, and I am sorry for the stress. Let us sort it out.'];

export async function shaizy(history: Turn[], v: Viewer): Promise<ShaizyReply> {
  const raw = history[history.length - 1]?.content?.trim() ?? ''; const angry = ANGRY.test(raw);
  const r = await think(history, v, raw, angry);
  if (!v.owner) await q(`INSERT INTO shaizy_days (day, answered, passed) VALUES (now()::date, $1, $2) ON CONFLICT (day) DO UPDATE SET answered = shaizy_days.answered + EXCLUDED.answered, passed = shaizy_days.passed + EXCLUDED.passed`, [r.handoff ? 0 : 1, r.handoff ? 1 : 0]).catch(() => {});
  // The same answer twice does not help anyone: the second time a person takes over.
  const before = history.slice(0, -1).filter((h) => h.role === 'assistant').map((h) => h.content); const same = r.reply.length > 60 && before.some((x) => x.startsWith(r.reply.slice(0, 120)) || x.includes(r.reply.slice(0, 120)));
  if (same && !v.owner && !['hello', 'thanks', 'speed', 'price'].includes(r.topic)) { const ref = refIn(r.reply); r.reply = `${r.reply}\n\nI know this is the same answer, so I want a person to look at it. ${v.inChat ? 'I have called the team, and they will reply here.' : 'Tap Chat with our team below.'}`; r.handoff = true; if (ref) await reportToOwner(ref, `The customer says it is still not right: "${raw.slice(0, 90)}"`); }
  if (angry && r.topic === 'know:safe') { /* a question, not an insult */ }
  else if (angry && r.topic !== 'owner' && r.topic !== 'person') r.reply = `${r.topic === 'order' || r.topic === 'refund' || r.topic === 'angry' ? CALM[raw.length % CALM.length] : 'I am sorry for the trouble. Let me help you.'}\n\n${r.reply}`;
  return r;
}

async function think(history: Turn[], v: Viewer, raw: string, angry: boolean): Promise<ShaizyReply> {
  const t = clean(raw); const first = v.name?.split(' ')[0]; const prev = [...history.slice(0, -1)].reverse().find((h) => h.role === 'assistant')?.content ?? '';
  const say = (topic: string, reply: string, links: Link[] = [], handoff = false, chips?: string[]): ShaizyReply => ({ topic, reply, links, handoff, chips });
  if (!t) return say('hello', 'Tell me what you need. I can check an order, give you prices, or help you buy.');
  if (/\b(momo |mobile money )?pin\b.{0,12}\b\d{4,6}\b|\bpassword is\b/i.test(raw)) return say('secret', 'Please never send your PIN or password to anyone, not even us. If you already shared it with someone, change it now. What can I help you with?');
  const ref = refIn(raw); const num = phoneIn(raw);

  const all = await topics(); const pick = (f: (x: Topic) => boolean) => all.find((x) => f(x) && x.on.test(t));
  const tell = (x: Topic) => say(`know:${x.id}`, x.text, x.links ?? [], !!x.team);
  if (v.owner) { const how = pick((x) => x.who === 'owner'); if (how) return tell(how); const o = await ownerAnswer(t, raw); if (o) return o; }
  if (!/\bare you\b/.test(t) && /\b(talk|speak|chat|connect|call)\b.*\b(person|human|someone|team|agent|owner|admin|boss|manager|mohammed|support)\b|\b(real|live) (person|human|agent)\b|\bcall me\b|\bhuman\b|\bcustomer (care|service)\b/.test(t))
    return say('person', v.inChat ? 'Okay, I have called the team. Someone will reply here. While you wait, you can type the order number or the phone number and what happened, so they can help you faster.' : 'Okay. Tap the button below to chat with our team. Tell them the order number or the phone number, so they can help you faster.', [], true);

  // An order number or a phone number is the best help a person can give, so it always comes first.
  if (ref) {
    const rows = await ordersFor(v, ref, null); if (rows.length) return orderAnswer(v, rows, angry);
    return say('order', `I cannot find ${ref}. Please check it again: the order number starts with AIG and has 10 letters and numbers. You can also send me the phone number that was to get the data.`, [L.track]);
  }
  const askedForNumber = /phone number|order number/i.test(prev);
  if (num.wrong && !num.phone) return say('number', `${num.wrong} has ${plural(num.wrong.length, 'digit')}, so something is missing or extra. A Ghana number has 10 digits, like 0241234567. Please check it and send it again.`, [], false);
  const wantsOrder = asksAboutOrder(t) || paidNoData(t);
  // What the person already gave earlier in this chat is remembered, so nobody has to type it twice.
  const said = [...history.slice(0, -1)].reverse().filter((h) => h.role === 'user').map((h) => h.content); const knownRef = said.map(refIn).find(Boolean) ?? null; const knownPhone = said.map((s) => phoneIn(s).phone).find(Boolean) ?? null;
  if (num.phone && (askedForNumber || wantsOrder || /^\D*[\d\s+-]+\D{0,12}$/.test(raw))) {
    const rows = await ordersFor(v, null, num.phone); if (rows.length) return orderAnswer(v, rows, angry);
    return say('order', `I do not see any paid order for ${num.phone} in the last 60 days. Is it the right number? Send the number that was to get the data, or the order number that starts with AIG.\n\nIf money left your phone but there is no order, tell the team and add your transaction ID from the MoMo message.`, [L.track], angry);
  }
  const t2 = await taught(raw); if (t2) return say('taught', t2.answer);

  if (/\b(forgot|forget|forgotten|reset|lost|change|remember)\b.*\bpassword\b|\bpassword\b.*\b(forgot|forget|forgotten|reset|wrong|not working|dont)\b|\bcant (log ?in|sign ?in|enter)\b|\bunable to log ?in\b/.test(t))
    return say('password', 'No problem. Tap Reset my password, type the email you registered with, and we send you a link to choose a new one. Check your spam folder if you do not see it.\n\nIf you cannot remember the email, tell our team your name and phone number.', [L.forgot], /\b(email|no link|didnt|havent)\b/.test(t));
  if (/\bwrong (phone )?(number|person)\b|\b(can|could) (you|i) (reverse|take (it )?back)\b|\breverse (it|the|my)\b|\bmistake\b.*\bnumber\b|\bnumber\b.*\b(mistake|wrong)\b|\bdifferent number\b|\bchange the number\b/.test(t)) {
    const open = v.userId ? (await ordersFor(v, null, null)).filter((o) => ['paid', 'queued', 'needs_review'].includes(o.status)) : [];
    if (open.length) await reportToOwner(open[0].reference, `The customer says the number is wrong: ${open[0].recipient_phone}. Stop it before it is sent, if you can.`);
    return say('wrong', `${open.length ? `Your order ${open[0].reference} may not have gone out yet, so tell the team at once. ` : 'If the order is not delivered yet, tell the team at once with the order number. '}If the data already reached the number you typed, it cannot be taken back, because the network has already given it to that person.\n\nNext time, check all 10 digits before you pay. You can also save your numbers in your account so you do not type them.`, open.length ? [{ label: `See ${open[0].reference}`, to: `/track?ref=${open[0].reference}` }] : [L.track], true);
  }
  const early = pick((x) => !x.who && EARLY.includes(x.id)); if (early && !(early.id === 'cancel' && !/\b(can|how|want|please|cancel my|cancel the|cancel it)\b/.test(t))) return tell(early);
  if (wantsOrder) {
    if (!num.phone && (knownRef || knownPhone)) { const rows = await ordersFor(v, knownRef, knownRef ? null : knownPhone); if (rows.length) return orderAnswer(v, rows, angry); }
    if (v.orderRef) { const rows = await ordersFor(v, v.orderRef, null); if (rows.length) return orderAnswer(v, rows, angry); }
    const own = await ordersFor(v, null, null); if (own.length) return orderAnswer(v, own, angry);
    if (v.inChat && v.phone) { const rows = await ordersFor(v, null, normalizeGhPhone(v.phone)); if (rows.length) return orderAnswer(v, rows, angry); }
    return say('order', `${angry ? '' : `Let me check it for you${first ? `, ${first}` : ''}. `}Send me the phone number that was to get the data, or the order number that starts with AIG.`, [L.track], false);
  }
  if (v.agent) { const x = pick((y) => y.who === 'agent'); if (x) return tell(x); const a = await agentAnswer(t, v); if (a) return a; }
  if (v.userId) { const m = await myAnswer(t, v); if (m) return m; }
  if (/\brefund\b/.test(t)) {
    const own = (await ordersFor(v, knownRef ?? v.orderRef ?? null, knownRef || v.orderRef ? null : knownPhone)).filter((o) => ['failed', 'needs_review', 'refund_pending', 'refunded'].includes(o.status)); if (own.length) return orderAnswer(v, own, angry);
    return say('refund', 'If we cannot deliver an order, you get your full money back. Send me the order number that starts with AIG, or the phone number, and I will tell you where your refund is. A wallet refund shows at once after it is approved. A Mobile Money or card refund can take a few working days.\n\nData that has already reached the number cannot be refunded.', [L.track, { label: 'Refund policy', to: '/refund-policy' }], angry);
  }
  if (/\bwithdraw\b|\b(transfer|send|move)\b.*\bwallet\b.*\b(momo|bank|phone)\b/.test(t)) return say('withdraw', `Money you deposit is for buying data here. ${v.userId ? `You have ${ghs(await walletBalance(v.userId))} in your wallet. ` : ''}It stays there until you use it and does not expire.\n\nIf you deposited by mistake and want it back, tell our team and they will look at it. Agents withdraw their profit from the Profit page.`, v.userId ? [L.wallet, L.buy] : [L.buy], true);
  const wal = pick((x) => x.id === 'walletuse'); if (wal) return tell(wal);
  if (/\b(deposit|top ?up|add money|fund|load)\b/.test(t) || (/\bwallet\b/.test(t) && !/\bprice\b/.test(t))) return say('deposit', `${v.userId ? `You have ${ghs(await walletBalance(v.userId))} in your wallet.\n\n` : ''}To deposit: open Deposit, type the amount, choose Mobile Money or card, and approve the prompt on your phone. It shows in your wallet at once, and then you can buy data with one tap.\n\nIf you paid and it does not show after 10 minutes, tell our team.`, v.userId ? [L.deposit, L.wallet] : [{ label: 'Log in', to: '/login' }]);
  if (/\b(prompt|approve|payment failed|cant pay|unable to pay|not paying|payment (is )?not|declined|insufficient)\b/.test(t)) return say('pay', 'If the payment prompt does not show:\n1. Make sure the number paying has enough money and network.\n2. MTN: dial *170#, choose My Wallet, then My Approvals.\n3. Try again, or pay with another number or a card.\n\nYou are only charged when the payment goes through. If money left your phone but the order says not paid, wait 5 minutes: we check with Paystack by ourselves.', [L.buy]);
  if (NETWORKS.some(([, , re]) => re.test(t)) && /\b(working|okay|ok|good|fine|back)\b/.test(t)) return speedAnswer(t);
  const known = pick((x) => !x.who); if (known && (!/\b\d+ ?(gb|mb)\b/.test(t) || known.id === 'freedata')) return tell(known);
  if (/\b(slow|fast|quick|how long|speed|delays?|delivery time|network (is )?(bad|good|down|slow)|today)\b/.test(t) && !/\bprice\b/.test(t)) return speedAnswer(t);
  if (/\b(buy|want|need|get|purchase|send me)\b/.test(t)) { const b = await buyAnswer(t); if (b) return b; }
  if (/\b(high|expensive|costly|reduce|too much|cheaper|lower)\b/.test(t) && /\bprice|expensive|costly|cheaper\b/.test(t)) return say('dear', 'I understand. Our prices already include everything, so nothing is added when you pay. To pay less:\n• Bigger bundles cost less per GB.\n• Share your link in Refer & earn and get money off.\n• If you buy often or for others, open your own store and buy at the agent price.', [L.rates, L.refer, { label: 'Become a reseller', to: '/agent' }]);
  const priced = await priceAnswer(raw); if (priced) return { ...priced, topic: 'price', chips: ['How do I buy?', 'Is it fast now?'] };
  if ((GREETING.test(raw) || /\bare you (there|online|available)\b|\banybody\b|\banyone (there|here)\b|^maa(kye|ha|dwo)/i.test(raw)) && raw.length < 40) return say('hello', `Akwaaba${first ? `, ${first}` : ''}! I am Shaizy. ${v.owner ? 'Ask me about your profit, your suppliers or what needs you now.' : v.agent ? 'Ask me about your sales, your profit, a customer’s order or prices.' : 'I can check your order, give you prices and help you buy. What do you need?'}`, [], false, v.owner ? ['How is today?', 'What needs me now?', 'Which supplier is fast?'] : v.agent ? ['My sales today', 'How do I withdraw?', 'Check an order'] : ['Where is my order?', 'MTN prices', 'How do I buy?']);
  if ((THANKS.test(raw) || THANKS.test(t)) && raw.length < 60) return say('thanks', `You are welcome${first ? `, ${first}` : ''} 🙏 If we did well, tell your friends and family about us. Share your link and you earn when they buy.`, [L.refer]);
  if (/^(ok(ay)?|alright|noted|cool|yes|no|sure|fine|k|great|nice)\W*$/i.test(raw)) return say('ok', 'Okay 👍 I am here if you need anything else.');
  if (/\border\b/.test(t) || ABOUT_ORDER.test(t) && PROBLEM.test(t)) return say('order', 'I can check that. Send me the phone number that was to get the data, or the order number that starts with AIG.', [L.track], angry);
  if (angry && (knownRef || knownPhone || v.orderRef || v.userId)) { const rows = (await ordersFor(v, knownRef ?? v.orderRef ?? null, knownRef || v.orderRef ? null : knownPhone)).filter((o) => WAITING.includes(o.status)); if (rows.length) return orderAnswer(v, rows, true); }
  if (angry) return say('angry', 'Please tell me what happened. Send the order number or the phone number, and I will check it. I have also marked this for the team.', [L.track], true);
  const match = best(t, await facts()) ?? null; if (match && match.score >= 2) return say(`fact:${match.fact.id}`, match.fact.text, match.fact.links ?? []);
  await remember(raw);
  const asked = /did not understand/i.test(prev);
  return say('unknown', asked || v.inChat ? `I am not sure about that one, so I do not want to guess. ${v.inChat ? 'I have passed it to the team and they will reply here.' : 'Our team can answer it.'}` : 'I did not understand that well. Can you say it another way? You can also choose one of these.', [], asked || !!v.inChat, ['Where is my order?', 'Prices', 'I want a refund', 'Talk to a person']);
}

export const shaizyOn = async () => (await getSetting('shaizy'))?.enabled !== false;
/** The same words for the owner to share on WhatsApp Status, groups and the channel. Real numbers only. */
export async function speedPosts(): Promise<{ key: string; title: string; text: string }[]> {
  const site = config.publicBaseUrl.replace(/\/$/, ''); const out: { key: string; title: string; text: string }[] = []; const rows = await liveProducts();
  for (const [code, name] of NETWORKS) {
    const mine = rows.filter((r) => r.network_code === code); if (!mine.length) continue; const d = await liveDelivery(code).catch(() => null); if (!d) continue;
    const few = mine.filter((r) => [1, 2, 5, 10].includes(r.data_mb / 1024)).map((r) => `${gb(r.data_mb)}  ${ghs(r.total)}`).join('\n');
    out.push(d.state === 'slow'
      ? { key: code, title: `${name} is slow`, text: `*${name} update*\n\n${name} is a bit slow right now, ${near(d.minutes)} per order. Every order will still be delivered. Order now so yours goes first.\n\n${few}\n\nTrack your order live:\n${site}` }
      : { key: code, title: `${name} is normal`, text: `*${name} is delivering now* ⚡\n\nOrders are arriving in under ${span(d.minutes)}. Good time to buy.\n\n${few}\n\nPay with MoMo or card:\n${site}` });
  }
  return out;
}

/**
 * Tells customers, agents and sub agents when a network becomes slow or fast again. It waits until it is sure (3 or more paid
 * orders waiting over 30 minutes, or quick deliveries with nothing stuck), only between 7am and 9pm, and never repeats itself.
 */
export async function speedNews(now = new Date()): Promise<string[]> {
  const s = await getSetting('shaizy'); if (!s?.enabled || !s.speed_alerts) return []; const h = now.getUTCHours(); if (h < 7 || h >= 21) return []; const sent: string[] = [];
  for (const [code, name] of NETWORKS) {
    const x = (await one(`SELECT count(*) FILTER (WHERE status IN ('processing','needs_review') AND paid_at < now() - interval '30 minutes' AND paid_at > now() - interval '6 hours')::int AS stuck,
        count(*) FILTER (WHERE status = 'successful' AND delivered_at > now() - interval '60 minutes' AND delivered_at - paid_at < interval '15 minutes')::int AS quick
      FROM orders WHERE network_code = $1 AND NOT is_test AND paid_at > now() - interval '12 hours'`, [code]))!;
    const state = x.stuck >= 3 && x.quick < 3 ? 'slow' : x.quick >= 3 && x.stuck < 2 ? 'fast' : null; if (!state) continue;
    const last = await one<{ told: string; told_at: Date }>('SELECT told, told_at FROM speed_news WHERE network_code = $1', [code]); const hours = last ? (now.getTime() - new Date(last.told_at).getTime()) / 3_600_000 : 999;
    // The same news at most once a day, a change at most every 3 hours.
    if (last && (last.told === state ? hours < 20 : hours < 3)) continue;
    await q(`INSERT INTO speed_news (network_code, told, told_at) VALUES ($1,$2,$3) ON CONFLICT (network_code) DO UPDATE SET told = EXCLUDED.told, told_at = EXCLUDED.told_at`, [code, state, now]);
    const d = await liveDelivery(code).catch(() => null);
    const msg = state === 'fast' ? { title: `⚡ ${name} is fast now`, body: `${name} orders are arriving in minutes. Good time to buy your data.`, url: `/data-bundles?network=${code}` }
      : { title: `${name} is a bit slow today`, body: `Orders take ${near(d?.minutes ?? 60)}, but every order will be delivered. Order early so yours goes first.`, url: `/data-bundles?network=${code}` };
    await sendBroadcast(msg.title, msg.body, msg.url);
    await queueUserPush(await staffIds(), { title: `Shaizy told your customers: ${name} is ${state}`, body: 'Tap to share it on your WhatsApp too.', url: '/admin/shaizy', tag: `speed-${code}` }, `speed-staff:${code}:${now.getTime()}`);
    sent.push(`${code}:${state}`);
  }
  return sent;
}
