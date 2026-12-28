import { config } from '../config.js';
import { q } from '../db/pool.js';
import { log } from '../lib/log.js';
import { channelOf, foundersOf, getSetting } from './settings.js';

/**
 * The site assistant. It answers from facts about RICHIE’S DATA CENTER (who runs it, how buying works, live prices,
 * agents, rewards, refunds, support). With ANTHROPIC_API_KEY set it writes the answer in its own words from those
 * same facts; without one it picks the best matching fact. It cannot see anyone's orders or account, and it hands
 * those questions to the team.
 */
export interface Link { label: string; to: string }
export interface AssistantReply { reply: string; links: Link[]; handoff: boolean }
export interface Turn { role: 'user' | 'assistant'; content: string }

interface Fact { id: string; title: string; text: string; words: string[]; links?: Link[] }

const NETWORKS: Array<[string, string, RegExp]> = [['MTN', 'MTN', /\bmtn\b/], ['TELECEL', 'Telecel', /\btelecel\b|\bvodafone\b/], ['AT', 'AirtelTigo', /\bairtel\s?tigo\b|\bairtel\b|\btigo\b|\bat\b/]];
const ghs = (minor: number) => `GHS ${(minor / 100).toFixed(2).replace(/\.00$/, '')}`;
const gb = (mb: number) => (mb % 1024 === 0 ? `${mb / 1024}GB` : `${mb}MB`);

async function liveProducts() {
  return q<{ network_code: string; data_mb: number; total: number }>(`SELECT network_code, data_mb, (price_minor + fee_minor)::int AS total FROM products
      WHERE kind = 'data' AND status = 'live' AND NOT sold_out AND data_mb IS NOT NULL ORDER BY network_code, data_mb`);
}

async function facts(): Promise<Fact[]> {
  const b: any = await getSetting('business');
  const founders = foundersOf(b);
  const founder = founders[0];
  const site = config.publicBaseUrl.replace(/\/$/, '');
  const phone = b?.support_phone as string | null;
  const wa = (b?.whatsapp_number as string | null)?.replace(/\D/g, '');
  const channel = channelOf(b);
  const contact = [phone && `call ${phone}`, wa && `WhatsApp us at wa.me/${wa}`, b?.support_email && `email ${b.support_email}`].filter(Boolean).join(', ');
  return [
    { id: 'founder', title: 'Founder and leadership', words: ['founder', 'ceo', 'owner', 'who', 'started', 'runs', 'boss', 'richard', 'tetteh', 'leadership', 'behind', 'created', 'built', 'management'],
      text: `RICHIE’S DATA CENTER was founded by ${founder.name}, ${founder.title}. ${founders.slice(1).map((f) => `${f.name} is ${f.title}. `).join('')}The business is a Ghanaian online platform selling data bundles for MTN, AirtelTigo and Telecel, with clear prices, secure payments and honest order tracking.`, links: [{ label: 'About us', to: '/about' }] },
    { id: 'about', title: 'About the business', words: ['about', 'company', 'business', 'richie', 'richies', 'what', 'trust', 'legit', 'real', 'genuine', 'registered', 'independent', 'reseller', 'official', 'partner'],
      text: 'RICHIE’S DATA CENTER sells data bundles for MTN, AirtelTigo and Telecel across Ghana. It is an independent reseller, not owned by or an official partner of the networks. Payments go through Paystack and every order shows its real status, from Sending to Delivered.', links: [{ label: 'About us', to: '/about' }] },
    { id: 'buy', title: 'How to buy data', words: ['buy', 'purchase', 'order', 'how', 'steps', 'start', 'get', 'data', 'bundle', 'works'],
      text: 'To buy data: choose a network (MTN, AirtelTigo or Telecel), type the phone number that should receive it, pick a bundle, then pay with Mobile Money or card and approve the prompt on your phone. You can follow the order live until it says Delivered. An account is optional; you can buy as a guest. You can buy for yourself or for anyone, just enter their number.', links: [{ label: 'Buy data', to: '/data-bundles' }, { label: 'How it works', to: '/how-it-works' }] },
    { id: 'delivery', title: 'Delivery time', words: ['delivery', 'deliver', 'long', 'time', 'minutes', 'fast', 'quick', 'arrive', 'slow', 'when', 'wait', 'delay', 'late', 'eta'],
      text: 'Delivery time depends on the network. Many bundles arrive within minutes of payment, but some take longer. The home page and bundle pages show the usual delivery time for each network. Occasionally a network is slow, and the order page keeps updating live. If an order has not arrived after a long while, chat with our team with your order number.', links: [{ label: 'Track an order', to: '/track' }] },
    { id: 'payment', title: 'Payment methods', words: ['pay', 'payment', 'momo', 'mobile', 'money', 'card', 'visa', 'mastercard', 'paystack', 'cash', 'method', 'methods', 'secure', 'safe'],
      text: 'You can pay with Mobile Money (MTN MoMo, Telecel Cash, AT Money) or a Visa or Mastercard card. Payments are handled by Paystack. We never ask for your MoMo PIN or card details in chat or by call, so never share them with anyone.' },
    { id: 'track', title: 'Tracking an order', words: ['track', 'status', 'where', 'order', 'progress', 'sending', 'registering', 'delivered', 'failed', 'check'],
      text: 'Open Track an order and enter your order number (it starts with RDC and is on your receipt) and the phone number. Orders show four simple statuses: Sending, Reviewing, Delivered or Refunded. If you are signed in, all your orders are under Orders in your account.', links: [{ label: 'Track an order', to: '/track' }] },
    { id: 'refund', title: 'Refunds and failed orders', words: ['refund', 'money', 'back', 'failed', 'fail', 'wrong', 'number', 'reverse', 'cancel', 'charged', 'twice', 'duplicate', 'paid'],
      text: 'If an order cannot be delivered, we retry or refund you. Refunds go back through Paystack and can take a few working days. A bundle already delivered to the number you entered, even a wrong but valid one, cannot be reversed, so double-check the number before paying. If you paid but see no order, report it with your payment details and the team will verify it.', links: [{ label: 'Refund policy', to: '/refund-policy' }, { label: 'Report a problem', to: '/support#contact' }] },
    { id: 'numbercheck', title: 'Number check', words: ['verify', 'verified', 'number', 'check', 'new', 'hold', 'unverified', 'valid'],
      text: 'Our free number check tells you before you pay whether a phone number is verified. A verified number is delivered normally. A new number may take a little longer, and we tell you so you are not surprised. The Hold list shows numbers currently held.', links: [{ label: 'Check a number', to: '/number-check' }, { label: 'Hold list', to: '/hold-list' }] },
    { id: 'account', title: 'Accounts and wallet', words: ['account', 'register', 'sign', 'signup', 'login', 'log', 'password', 'wallet', 'deposit', 'balance', 'top', 'forgot', 'profile'],
      text: 'An account is optional but useful: you get a wallet you can top up and spend from, saved numbers, all your orders in one place, a membership card with a tier and a personal payment code, and rewards. To deposit, open Wallet and choose Deposit. If you forgot your password, use Forgot password on the login page.', links: [{ label: 'Create account', to: '/register' }, { label: 'Log in', to: '/login' }] },
    { id: 'agent', title: 'Becoming a reseller', words: ['agent', 'sell', 'store', 'reseller', 'earn', 'business', 'profit', 'sub', 'subagent', 'own', 'withdraw', 'commission', 'join'],
      text: 'You can open your own RICHIE’S DATA CENTER store with your own link and set your own prices. You buy at the agent price, keep the difference as profit, and withdraw it to your Mobile Money. Joining is free and the team usually approves new stores the same day. Agents can also recruit resellers and earn from their sales.', links: [{ label: 'Become an agent', to: '/agent' }] },
    { id: 'rewards', title: 'Rewards and referrals', words: ['reward', 'rewards', 'refer', 'referral', 'invite', 'friend', 'spin', 'win', 'promo', 'code', 'claim', 'bonus', 'free', 'discount', 'leaderboard', 'prize'],
      text: 'You earn points on every delivered bundle and can change them into wallet money. There is also a reward after a number of delivered orders, Refer and earn (share your code, earn when friends buy) and promo codes. Log in and open Rewards in the menu.', links: [{ label: 'Rewards', to: '/rewards' }] },
    { id: 'bulk', title: 'Bulk orders', words: ['bulk', 'many', 'multiple', 'several', 'numbers', 'list', 'excel', 'csv', 'batch'],
      text: 'Buying for many numbers? Use Bulk orders: paste the numbers and bundle sizes, we check them, and you pay once.', links: [{ label: 'Bulk orders', to: '/bulk' }] },
    { id: 'contact', title: 'Contact and support', words: ['contact', 'support', 'help', 'call', 'phone', 'whatsapp', 'email', 'reach', 'talk', 'human', 'person', 'agent', 'complain', 'complaint', 'speak', 'office', 'address', 'location'],
      text: `${b?.address ? `We are at ${b.address}. ` : ''}You can chat with our team on this site${contact ? `, or ${contact}` : ''}.${channel ? ` Our WhatsApp channel has network notices and offers: ${channel}` : ''}`, links: [{ label: 'Support', to: '/support' }] },
    { id: 'security', title: 'Security and privacy', words: ['security', 'safe', 'hack', 'hacked', 'scam', 'fraud', 'privacy', 'data', 'protect', 'pin', '2fa', 'two', 'step'],
      text: 'The site uses encrypted connections, payments are handled by Paystack, and accounts can use two-step verification (turn it on under Security in your account). We will never ask for your MoMo PIN, card details or password. If anything looks suspicious, tell our team straight away.', links: [{ label: 'Privacy', to: '/privacy' }] },
    { id: 'airtime', title: 'Airtime', words: ['airtime', 'credit', 'topup', 'recharge', 'units'],
      text: 'We sell data bundles only for now, not airtime. Pick your network and see the bundles.', links: [{ label: 'Data bundles', to: '/data-bundles' }] },
    { id: 'services', title: 'Other services', words: ['afa', 'checker', 'result', 'express', 'bill', 'bills', 'tv', 'electricity', 'ecg', 'dstv'],
      text: 'We sell data bundles only for now. For anything else, message us and we will tell you if we can help.', links: [{ label: 'Data bundles', to: '/data-bundles' }, { label: 'Contact us', to: '/support#contact' }] },
    { id: 'site', title: 'Website', words: ['website', 'site', 'link', 'url', 'domain', 'app', 'install'],
      text: `Our website is ${site}. You can add it to your phone's home screen from your browser menu to use it like an app.` },
  ];
}

const STOP = new Set(['the', 'a', 'an', 'is', 'are', 'do', 'does', 'i', 'you', 'me', 'my', 'we', 'to', 'of', 'for', 'and', 'or', 'in', 'on', 'it', 'can', 'how', 'what', 'who', 'please', 'pls', 'hi', 'hello', 'hey', 'your', 'this', 'that', 'be', 'with', 'at', 'there', 'about']);
const tokens = (s: string) => s.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w && !STOP.has(w));
const GENERIC = new Set(['who', 'what', 'how', 'get', 'data', 'order', 'number', 'time', 'help', 'own', 'start', 'work', 'works', 'when', 'where', 'new', 'free', 'sign', 'log', 'top', 'many', 'list', 'real', 'long', 'wait', 'great', 'sub', 'site', 'link', 'app', 'business']);
const stem = (w: string) => w.replace(/(ing|ers|er|ed|es|s)$/, '');

function best(question: string, all: Fact[]): { fact: Fact; score: number } | null {
  const qs = new Set(tokens(question).flatMap((w) => [w, stem(w)]));
  let top: { fact: Fact; score: number } | null = null;
  for (const f of all) {
    let score = 0;
    for (const w of f.words) if (qs.has(w) || qs.has(stem(w))) score += GENERIC.has(w) ? 1 : 2;
    if (qs.has(f.id) && !GENERIC.has(f.id)) score += 2;
    if (!top || score > top.score) top = { fact: f, score };
  }
  return top && top.score > 0 ? top : null;
}

async function priceAnswer(question: string): Promise<AssistantReply | null> {
  const t = question.toLowerCase();
  if (!/(price|prices|cost|how much|rate|rates|cheap|amount|\bgh[sc]?\b|\d+\s?(gb|mb))/.test(t)) return null;
  const nets = NETWORKS.filter(([, , re]) => re.test(t));
  const sizes = [...t.matchAll(/(\d+(?:\.\d+)?)\s?(gb|mb)/g)].map((m) => Math.round(Number(m[1]) * (m[2] === 'gb' ? 1024 : 1)));
  const rows = await liveProducts();
  if (!rows.length) return null;
  const links = [{ label: 'See all prices', to: '/rates' }, { label: 'Buy data', to: '/data-bundles' }];
  let pick = rows.filter((r) => (!nets.length || nets.some(([c]) => c === r.network_code)) && (!sizes.length || sizes.includes(r.data_mb)));
  if (!pick.length) return { reply: `I could not find that exact bundle on sale right now. You can see every current price on the prices page.`, links, handoff: false };
  const nameOf = (c: string) => NETWORKS.find(([k]) => k === c)![1];
  if (!sizes.length && pick.length > 8) pick = pick.filter((r) => [1, 2, 5, 10].includes(r.data_mb / 1024));
  const lines = pick.slice(0, 12).map((r) => `${nameOf(r.network_code)} ${gb(r.data_mb)}: ${ghs(r.total)}`);
  return { reply: `Here are the current prices, including any service fee:\n${lines.join('\n')}\nPrices can change, so the checkout always shows the final amount.`, links, handoff: false };
}

const GREETING = /^(h+i+|h+e+l+o+|h+a+l+o+|h+e+y+(a|o)?|hiya|hy|good ?(morning|afternoon|evening|day|night)|gud ?(morning|afternoon|evening|day)|gm|morning|afternoon|evening|akwaaba|agoo|yo+|hola|sup|greetings|salam|asalamu? ?alaikum|charley|chale)\b/i;
const THANKS = /\b(thanks|thank you|thx|ok thanks|great)\b/i;
const ORDER_SPECIFIC = /(my order|my data|my payment|i paid|not received|didn'?t (get|receive)|haven'?t (got|received)|hasn'?t arrived|not arrived|stuck|pending)/i;

function fallback(): AssistantReply {
  return { reply: "I'm not sure about that one. Our team can help you directly, and they reply quickly.", links: [{ label: 'Support', to: '/support' }], handoff: true };
}

async function viaModel(history: Turn[], all: Fact[], priceLines: string): Promise<string | null> {
  if (!config.assistant.anthropicKey) return null;
  const kb = all.map((f) => `## ${f.title}\n${f.text}`).join('\n\n');
  const system = `You are the assistant on the website of RICHIE’S DATA CENTER, a Ghanaian reseller of MTN, AirtelTigo and Telecel data bundles. Answer using ONLY the facts below. Be warm, brief (under 90 words), plain English, no markdown, no emoji. If the facts do not answer the question, say you are not sure and suggest chatting with the team. You cannot see anyone's orders or accounts: for a specific order or payment, tell them to use Track an order or chat with the team. Never ask for or accept PINs, passwords or card details. Never invent prices, dates, people or policies.\n\nFACTS\n${kb}\n\nCURRENT PRICES (GHS, data)\n${priceLines}`;
  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': config.assistant.anthropicKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: config.assistant.model, max_tokens: 300, temperature: 0.3, system, messages: history.slice(-6).map((t) => ({ role: t.role, content: t.content.slice(0, 600) })) }),
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) { log.warn('assistant model error', { status: res.status }); return null; }
    const j: any = await res.json();
    const text = String(j?.content?.[0]?.text || '').trim();
    return text || null;
  } catch (e) { log.warn('assistant model failed', { err: e }); return null; }
}

export async function answer(history: Turn[]): Promise<AssistantReply> {
  const question = history[history.length - 1]?.content?.trim() || '';
  if (!question) return fallback();
  if (GREETING.test(question) && question.length < 40) return { reply: 'Akwaaba! I can help with prices, buying data, delivery, refunds, becoming a reseller, or anything about RICHIE’S DATA CENTER. What would you like to know?', links: [], handoff: false };
  if (THANKS.test(question) && question.length < 40) return { reply: 'You are welcome. Anything else I can help with?', links: [], handoff: false };

  const all = await facts();
  const priced = await priceAnswer(question);
  const match = best(question, all);
  const orderIssue = ORDER_SPECIFIC.test(question);

  // With a model key, let the model phrase the answer from the same facts.
  const rows = await liveProducts().catch(() => []);
  const priceLines = rows.slice(0, 60).map((r) => `${NETWORKS.find(([k]) => k === r.network_code)?.[1]} ${gb(r.data_mb)} ${ghs(r.total)}`).join('; ');
  const modelText = await viaModel(history, all, priceLines);
  if (modelText) {
    return { reply: modelText, links: priced?.links || match?.fact.links || [], handoff: orderIssue || /\bnot sure\b/i.test(modelText) };
  }

  if (orderIssue) {
    const f = all.find((x) => x.id === (/refund|paid/i.test(question) ? 'refund' : 'delivery'))!;
    return { reply: `${f.text} I cannot see individual orders from here, so the team can check yours directly.`, links: f.links || [], handoff: true };
  }
  if (priced) return priced;
  if (!match || match.score < 2) return fallback();
  return { reply: match.fact.text, links: match.fact.links || [], handoff: false };
}
