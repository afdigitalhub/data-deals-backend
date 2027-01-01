// What TEMPO understands. Plain rules, no paid service: words go in, one clear action comes out.
import { SERVICES } from './services.js';

export interface TempoSite { name: string; url: string; words: RegExp; check?: boolean; /** The phone app that should open instead of the web page. */ app?: string }
export const TEMPO_SITES: TempoSite[] = [
  { name: 'AIG Data', url: 'https://aigdatasolution.com/', words: /\b(aig|a i g|mohammed'?s? (web)?site|aig data)\b/, check: true },
  { name: "Richie's Data Center", url: 'https://richiesdata.com/', words: /\b(richard'?s?( web)? ?site|richie'?s?|richies data|ritchie'?s?|richard'?s? website)\b/, check: true },
  { name: 'AF Digital Hub Academy', url: 'https://afdigitalhubacademy.com/', words: /\b(academy|digital hub)\b/, check: true },
  { name: 'your enquiries', url: '/admin/enquiries', words: /\b(enquir(y|ies)|inquir(y|ies))\b/ },
  { name: 'your admin', url: '/admin', words: /\b(admin|dashboard|office)\b/ },
  { name: 'your website', url: '/', words: /\b(my (own )?(web)?site|my website|3d( interactive)?|three d|portfolio)\b/ },
  { name: 'YouTube', url: 'https://www.youtube.com/', app: 'com.google.android.youtube', words: /\b(youtube|you tube)\b/ },
  { name: 'WhatsApp', url: 'https://web.whatsapp.com/', words: /\b(whatsapp|what'?s ?app|whats app)\b/ },
  { name: 'Gmail', url: 'https://mail.google.com/', words: /\b(gmail|g mail|e?-?mails?|my mail)\b/ },
  { name: 'Google Maps', url: 'https://maps.google.com/', app: 'com.google.android.apps.maps', words: /\b(maps?)\b/ },
  { name: 'Google Calendar', url: 'https://calendar.google.com/', words: /\b(calendar)\b/ },
  { name: 'TikTok', url: 'https://www.tiktok.com/', app: 'com.zhiliaoapp.musically', words: /\b(tiktok|tik tok|tick tock)\b/ },
  { name: 'Instagram', url: 'https://www.instagram.com/', app: 'com.instagram.android', words: /\b(instagram|insta)\b/ },
  { name: 'Facebook', url: 'https://www.facebook.com/', app: 'com.facebook.katana', words: /\b(facebook|face book)\b/ },
  { name: 'Telegram', url: 'https://t.me/', app: 'org.telegram.messenger', words: /\b(telegram)\b/ },
  { name: 'Snapchat', url: 'https://www.snapchat.com/', app: 'com.snapchat.android', words: /\b(snapchat|snap chat|snap)\b/ },
  { name: 'X', url: 'https://x.com/', app: 'com.twitter.android', words: /\b(twitter|x app)\b|^x$/ },
  { name: 'Spotify', url: 'https://open.spotify.com/', app: 'com.spotify.music', words: /\b(spotify)\b/ },
  { name: 'Netflix', url: 'https://www.netflix.com/', app: 'com.netflix.mediaclient', words: /\b(netflix)\b/ },
  { name: 'LinkedIn', url: 'https://www.linkedin.com/', app: 'com.linkedin.android', words: /\b(linked ?in)\b/ },
  { name: 'Play Store', url: 'https://play.google.com/store/', app: 'com.android.vending', words: /\b(play ?store)\b/ },
  { name: 'Canva', url: 'https://www.canva.com/', words: /\b(canva|canvas)\b/ },
  { name: 'Paystack', url: 'https://dashboard.paystack.com/', words: /\b(pay ?stack)\b/ },
  { name: 'ChatGPT', url: 'https://chatgpt.com/', words: /\b(chat ?gpt)\b/ },
  { name: 'GitHub', url: 'https://github.com/', words: /\b(github|git hub)\b/ },
  { name: 'Render', url: 'https://dashboard.render.com/', words: /\b(render)\b/ },
  { name: 'Claude', url: 'https://claude.ai/', words: /\b(claude|cloud ai|clod)\b/ },
  { name: 'freeCodeCamp', url: 'https://www.freecodecamp.org/learn/', words: /\b(free ?code ?camp|my (course|lessons?|class))\b/ },
  { name: 'Google', url: 'https://www.google.com/', words: /\b(google|chrome)\b/ },
];

export type Intent =
  | { type: 'write'; text: string } | { type: 'dictate' }
  | { type: 'message'; who: string; text: string } | { type: 'call'; who: string }
  | { type: 'contacts' } | { type: 'dialer' } | { type: 'cannot'; what: string } | { type: 'chat'; who: string } | { type: 'online' } | { type: 'person'; name: string; phone: string }
  | { type: 'open'; name: string; url: string } | { type: 'search'; what: string; where: 'google' | 'youtube' }
  | { type: 'remind'; text: string; due: Date | null } | { type: 'todos' } | { type: 'done'; text: string }
  | { type: 'enquiries' } | { type: 'sites' } | { type: 'readNote' } | { type: 'notes' } | { type: 'deleteNote' }
  | { type: 'nick'; nick: string; name: string } | { type: 'whoIs'; nick: string } | { type: 'fact'; text: string } | { type: 'facts' } | { type: 'talk'; say: string; offer?: string; only?: boolean } | { type: 'yes' } | { type: 'time' } | { type: 'date' } | { type: 'sum'; spoken: string; value: number } | { type: 'price'; id: string } | { type: 'prices' }
  | { type: 'hello' } | { type: 'how' } | { type: 'thanks' } | { type: 'who' } | { type: 'help' } | { type: 'stop' } | { type: 'unknown'; text: string };

const WAKE = /^(?:(?:hey|hi|hello|ok|okay|yo|hay|please)[\s,]+)?(?:tempo|temple|tempos|tempoo|tampo|tembo|tim ?po|ten ?po)\b[\s,.!:?]*/i;
/** The words after "Hey Tempo", "" when only the name was said, or null when TEMPO was not called. */
export function afterWake(said: string): string | null {
  const t = said.trim(); const m = WAKE.exec(t); if (m) return t.slice(m[0].length).trim();
  const late = /(?:^|\s)(?:hey|hi|ok|okay)[\s,]+(?:tempo|temple|tampo|tembo)\b[\s,.!:?]*/i.exec(t);
  return late ? t.slice(late.index + late[0].length).trim() : null;
}

/** Spoken punctuation becomes real punctuation, and sentences start with a capital letter. */
export function tidy(s: string): string {
  let t = ` ${s.trim()} `.replace(/\s+(full stop|period)(?=\s)/gi, '.').replace(/\s+comma(?=\s)/gi, ',').replace(/\s+question mark(?=\s)/gi, '?').replace(/\s+exclamation (mark|point)(?=\s)/gi, '!')
    .replace(/\s+colon(?=\s)/gi, ':').replace(/\s*\b(new paragraph)\b[.,]?\s*/gi, '\n\n').replace(/\s*\b(new line|next line)\b[.,]?\s*/gi, '\n');
  t = t.replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').trim().replace(/\bi\b(?=['’ ])/g, 'I');
  return t.replace(/(^|[.!?]\s+|\n+)(\p{Ll})/gu, (_m, a, b) => a + b.toUpperCase());
}

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const NUM: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, half: 0.5 };
const N = '(\\d+|' + Object.keys(NUM).join('|') + ')';
const num = (s: string) => (/^\d/.test(s) ? Number(s) : NUM[s.toLowerCase()]!);

/** Takes the time out of a reminder: "call Ama tomorrow at 3pm" gives "call Ama" and tomorrow 15:00. */
export function takeTime(s: string, now = new Date()): { text: string; due: Date | null } {
  let t = ` ${s} `; let day: Date | null = null; let h: number | null = null; let min = 0; let m: RegExpExecArray | null;
  const cut = (x: RegExpExecArray) => { t = t.slice(0, x.index) + ' ' + t.slice(x.index + x[0].length); };
  const at = (d: number) => { const x = new Date(now); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() + d); return x; };
  const clean = () => t.replace(/\s+/g, ' ').replace(/\s+([.,!?])/g, '$1').trim().replace(/^(to|that|about)\s+/i, '').replace(/[\s,.]+$/, '');
  if ((m = new RegExp(`\\s(?:in|after)\\s+(?:the\\s+next\\s+)?${N}(?:\\s+an?)?\\s*(minutes?|mins?|hours?|hrs?|days?|weeks?)\\b`, 'i').exec(t))) {
    const k = m[2]!.toLowerCase(); const ms = num(m[1]!) * (k.startsWith('m') ? 60_000 : k.startsWith('h') ? 3600_000 : k.startsWith('d') ? 86400_000 : 7 * 86400_000); cut(m);
    return { text: clean(), due: new Date(now.getTime() + ms) };
  }
  if ((m = /\s(?:on\s+)?(day after tomorrow)\b/i.exec(t))) { day = at(2); cut(m); } else if ((m = /\s(tomorrow|tmrw)\b/i.exec(t))) { day = at(1); cut(m); } else if ((m = /\s(today|tonight)\b/i.exec(t))) { day = at(0); if (/night/i.test(m[1]!)) h = 20; cut(m); }
  else if ((m = new RegExp(`\\s(?:on|this|next)\\s+(${DAYS.join('|')})\\b`, 'i').exec(t))) { const w = DAYS.indexOf(m[1]!.toLowerCase()); day = at(((w - now.getDay() + 7) % 7) || 7); cut(m); }
  let sure = false;
  if ((m = /\s(?:at|by|around)?\s*(\d{1,2})(?:[:.\s](\d{2}))?\s*(a\.?\s?m\.?|p\.?\s?m\.?)(?=[\s,.!?])/i.exec(t)) && Number(m[1]) <= 12 && Number(m[1]) > 0) { h = Number(m[1]) % 12 + (/^p/i.test(m[3]!) ? 12 : 0); min = Number(m[2] ?? 0); sure = true; cut(m); }
  else if ((m = /\s(?:at|by|around)\s+(\d{1,2})(?:[:.](\d{2}))?(?:\s*o'?clock)?(?=[\s,.!?])/i.exec(t)) && Number(m[1]) < 24) { h = Number(m[1]); min = Number(m[2] ?? 0); sure = h > 12 || h === 0; cut(m); }
  else if ((m = /\s(?:at|by)\s+(noon|midday|midnight)\b/i.exec(t))) { h = /night/i.test(m[1]!) ? 0 : 12; sure = true; if (h === 0 && !day) day = at(1); cut(m); }
  if ((m = /\s(?:in the\s+|this\s+|every\s+)?(morning|afternoon|evening|night)\b/i.exec(t)) && (day || h !== null || /this|in the/i.test(m[0]))) {
    const p = m[1]!.toLowerCase(); if (h === null) h = p === 'morning' ? 8 : p === 'afternoon' ? 14 : p === 'evening' ? 18 : 20; else if (!sure && h < 12 && p !== 'morning') h += 12; sure = true; cut(m);
  }
  if (h === null && !day) return { text: clean(), due: null };
  const due = new Date(day ?? at(0)); due.setHours(h ?? 8, min, 0, 0);
  // "At 5" with no am or pm: the next 5 o'clock people normally mean (7 to 11 is morning, 12 to 6 is afternoon), but never one that has passed.
  if (h !== null && !sure && h < 7) due.setHours(h + 12);
  if (due <= now) { if (h !== null && !sure && h >= 7 && h < 12 && new Date(due.getTime() + 12 * 3600_000) > now) due.setHours(h + 12); else if (!day) due.setDate(due.getDate() + 1); else if (h === null) due.setTime(now.getTime() + 3600_000); }
  return { text: clean(), due };
}

const WORDNUM: Record<string, number> = { ...NUM, zero: 0, thirteen: 13, fourteen: 14, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100, thousand: 1000 };
delete WORDNUM.a; delete WORDNUM.an; delete WORDNUM.half;
/** Sums with + - x and divide, and percentages. Anything else gives null. */
export function doSum(s: string): { spoken: string; value: number } | null {
  let t = s.toLowerCase().replace(/^(what'?s|what is|calculate|how much is|work out|solve)\s+/, '').replace(/(\d),(?=\d{3}\b)/g, '$1').replace(/\b(ghana )?cedis?\b|\bghs\b|[?=]|\bequals?( to)?\b/g, ' ').replace(/per ?cent(age)?/g, '%');
  t = t.replace(/\b([a-z]+)\b/g, (w) => (WORDNUM[w] !== undefined ? String(WORDNUM[w]) : w)).replace(/\bplus\b|\band\b|\badd(ed to)?\b/g, '+').replace(/\bminus\b|\bless\b|\btake away\b/g, '-').replace(/\bmultiplied by\b|\btimes\b|(?<=\d)\s*x\s*(?=\d)|×/g, '*').replace(/\bdivided by\b|\bover\b|÷/g, '/');
  t = t.replace(/(\d) +(100|1000)\b/g, (_m, a, b) => `${a}${b.slice(1)}`).replace(/\s+/g, ' ').trim();
  const nice = (v: number) => ({ spoken: '', value: Math.round(v * 100) / 100 });
  let m = /^(\d+(?:\.\d+)?) ?% of (\d+(?:\.\d+)?)$/.exec(t); if (m) return { ...nice((Number(m[1]) * Number(m[2])) / 100), spoken: `${m[1]}% of ${m[2]}` };
  if (!/^\d+(\.\d+)?( ?[-+*/] ?\d+(\.\d+)?)+$/.test(t)) return null;
  const parts = t.match(/\d+(?:\.\d+)?|[-+*/]/g)!; const a: (number | string)[] = parts.map((p) => (/\d/.test(p) ? Number(p) : p));
  for (let i = 1; i < a.length;) { if (a[i] === '*' || a[i] === '/') { const v = a[i] === '*' ? (a[i - 1] as number) * (a[i + 1] as number) : (a[i - 1] as number) / (a[i + 1] as number); a.splice(i - 1, 3, v); } else i += 2; }
  let v = a[0] as number; for (let i = 1; i < a.length; i += 2) v = a[i] === '+' ? v + (a[i + 1] as number) : v - (a[i + 1] as number);
  return Number.isFinite(v) ? { ...nice(v), spoken: t.replace(/\*/g, '×').replace(/\//g, '÷') } : null;
}

const PRICE_WORDS: [RegExp, string][] = [
  [/landing|one.?page/, 'landing-page'], [/portfolio/, 'portfolio-website'], [/school|church/, 'school-church-website'], [/restaurant|food/, 'restaurant-website'], [/store|shop|e.?commerce/, 'online-store'], [/booking/, 'booking-website'],
  [/web ?app|application|custom/, 'custom-web-app'], [/redesign/, 'website-redesign'], [/bug|fix/, 'bug-fixes'], [/maintenance|maintain/, 'website-maintenance'], [/domain/, 'domain-registration'], [/hosting/, 'web-hosting'], [/ssl|padlock/, 'ssl-certificate'], [/google business|google profile/, 'google-business'], [/business|website|site/, 'business-website'],
];

const TITLE = /^(mr|mrs|miss|ms|madam|sir|dr|pastor|uncle|auntie|aunty|aunt|bro|sis|boss|chief)$/;
const LETTER: Record<string, string> = { mister: 'mr', missus: 'mrs', doctor: 'dr', brother: 'bro', sister: 'sis', aunty: 'auntie', jay: 'j', kay: 'k', tee: 't', dee: 'd', bee: 'b', gee: 'g', pee: 'p', vee: 'v', cee: 'c', see: 'c', ell: 'l', em: 'm', en: 'n', ess: 's', oh: 'o' };
/** One word the way it sounds: "Mr." and "mister" match, and so do "J" and "Jay". */
const sound = (w: string) => { const x = w.toLowerCase().replace(/['’]s$/, '').replace(/[^\p{L}\p{N}]/gu, ''); return LETTER[x] ?? x; };
/** The saved person a spoken name means. */
export function findName(said: string, names: string[]): string | null {
  const k = said.trim().split(/\s+/).map(sound).filter(Boolean); if (!k.length) return null; const all = names.map((n) => ({ n, k: n.split(/\s+/).map(sound).filter(Boolean) }));
  const same = all.find((x) => x.k.join('') === k.join('')); if (same) return same.n;
  const starts = all.filter((x) => k.every((w, i) => w === x.k[i])); if (starts.length === 1) return starts[0]!.n;
  if (TITLE.test(k[0]!)) { const bare = all.filter((x) => x.k[0] === k[1] && k.length === 2); return bare.length === 1 ? bare[0]!.n : null; }
  return starts[0]?.n ?? all.find((x) => x.k[0] === k[0])?.n ?? null;
}
/** People he saved, longest name first, so "message Richard Tetteh hello" finds Richard Tetteh and not just Richard. */
function splitWho(rest: string, people: string[]): { who: string; text: string } {
  const r = rest.trim();
  const join = /^[\s,:]*(?:(?:and\s+)?(?:tell(?:ing)?|say(?:ing)?|ask(?:ing)?)\s+(?:him|her|them|that)?\s*(?:that\s+)?|that\s+|to say\s+)?/i;
  const strip = (t: string) => t.replace(join, '').trim().replace(/^(?:(?:for me|now|right now|fast|quick(?:ly)?|please|abeg|on whats ?app|in whats ?app)[\s,.!]*)+/i, '').replace(join, '').replace(/^(?:a |the |one )?(?:message|text)[\s,.]*$/i, '').trim();
  const words = r.split(/\s+/); const key = words.map(sound);
  for (const p of [...people].sort((a, b) => b.length - a.length)) { const full = p.split(/\s+/).map(sound).filter(Boolean); for (const k of TITLE.test(full[0]!) ? [full, full.slice(0, 2)] : [full, full.slice(0, 1)]) if (k.length && k.every((x, n) => x === key[n])) return { who: p, text: strip(words.slice(k.length).join(' ')) }; }
  const m = /^(.+?)\s*(?:,|:|\b(?:saying|say|telling (?:him|her|them)|and (?:tell|say|ask)|that)\b)\s*(.*)$/i.exec(r);
  if (m && m[1]!.split(' ').length <= 3) return { who: m[1]!.trim(), text: strip(m[2]!.replace(/^(him|her|them)\s+/i, '')) };
  const n = TITLE.test(key[0] ?? '') && words[1] ? 2 : 1; return { who: words.slice(0, n).join(' ').replace(/[.,:]+$/, ''), text: strip(words.slice(n).join(' ')) };
}

/** "My woman", "my girlfriend" and "my babe" are the same person to TEMPO. */
const KIN: [RegExp, string][] = [[/^(baby ?girl|sweet ?heart|girl ?friend|everything|darling|honey|bae|boo|heart|angel|lady|world|dear|sugar|woman|girl|babe|baby|wife|love|lover|queen|madam)$/, 'woman'], [/^(mother|mum|mom|mama|mummy|mommy)$/, 'mother'], [/^(father|dad|papa|daddy)$/, 'father'], [/^(brother|bro)$/, 'brother'], [/^(sister|sis)$/, 'sister'], [/^(best friend|bestie)$/, 'best friend'], [/^(boss)$/, 'boss'], [/^(teacher|pastor|uncle|aunt|auntie|friend|manager|partner|landlord|barber|doctor|driver|cousin|son|daughter)$/, '']];
const KINW = '(best friend|baby ?girl|sweet ?heart|girl ?friend|everything|darling|honey|bae|boo|heart|angel|lady|world|dear|sugar|woman|girl|babe|baby|wife|love|lover|queen|madam|mother|mum|mom|mama|mummy|mommy|father|dad|papa|daddy|brother|bro|sister|sis|bestie|boss|teacher|pastor|uncle|aunt|auntie|friend|manager|partner|landlord|barber|doctor|driver|cousin|son|daughter)';
export const kin = (w: string) => { const x = w.toLowerCase().trim(); const k = KIN.find(([r]) => r.test(x)); return k ? k[1] || x : x; };

/** Never sent anywhere and never answered with a joke. */
const DANGER = /\b(kill(ing)? myself|suicid\w*|end (my life|it all)|want(ing)? to die|wanna die|hurt(ing)? myself|harm(ing)? myself|don'?t want to (live|be alive))\b/i;
const TALK: [RegExp, string, string?][] = [
  [/\b(hungry|starving|want to eat|need food)\b/, 'Then eat something, boss. You cannot build websites on an empty stomach. Should I find food near you?', 'https://www.google.com/maps/search/?api=1&query=restaurants+near+me'],
  [/\bthirsty\b/, 'Drink some water now. I will wait for you.'],
  [/\b(tired|sleepy|exhausted|stressed|worn out)\b/, 'You have worked hard. Rest small, your list is safe with me. Should I play something calm?', 'https://www.youtube.com/results?search_query=calm%20relaxing%20music'],
  [/\bbored\b/, 'Let us change that. Should I play some music?', 'https://www.youtube.com/results?search_query=ghana%20music%20mix'],
  [/\b(i('m| am) (sad|down|lonely|hurt|broken|not (okay|ok|fine|happy))|i feel (sad|down|lonely|bad))\b/, 'I am sorry you feel like that. Talk to someone close to you today, it helps. Should I play something soft for you?', 'https://www.youtube.com/results?search_query=soft%20gospel%20worship'],
  [/\b(i('m| am) (sick|ill|unwell)|headache|fever|malaria)\b/, 'Sorry, boss. Rest and drink water. If it is strong or it stays, please see a doctor or a pharmacist today.'],
  [/\b(i('m| am) (happy|excited)|i did it|i made it)\b/, 'I love to hear that. You earned it. Keep going.'],
  [/\b(joke|make me laugh)\b/, 'A client said, make the website simple. Then he sent me twenty changes. Simple, he said.'],
  [/\b(motivate|encourage) me\b|\bmotivation\b/, 'You started with a phone and an idea, and now real businesses run on your work. Finish one thing today, then the next one.'],
  [/\bi love you\b|\bi miss you\b/, 'You are kind, boss. I am always here when you open me.'],
  [/\bgood ?night\b/, 'Good night, boss. Sleep well. I will keep your list for tomorrow.'],
  [/\b(stupid|useless|foolish|dumb)\b/, 'Sorry, boss. I am still learning. Tell me again in another way.'],
];

const LEAD = /^(?:please|abeg|oya|okay|ok|so|now|just|can you|could you|will you|would you|i want you to|i need you to|i want to|i need to|i'?d like (?:you )?to|you should|help me to|help me|kindly|quickly|fast)[\s,]+(?=\S)/i;
const TAIL = /[\s,]+(?:for me|right now|now|fast|quick(?:ly)?|please|abeg|immediately|right away)[\s,.!?]*$/i;
/** The request without the polite words around it. The end is left alone when he is giving words to write, send or remember. */
function bare(said: string): string {
  let s = said.trim(); for (let i = 0; i < 8; i++) { const w = afterWake(s); const n = (w === null ? s : w).replace(LEAD, ''); if (n === s) break; s = n; }
  if (!/\b(message|text|tell|write|type|say|send|remind|remember|note|whatsapp (?:her|him|them))\b/i.test(s)) for (let i = 0; i < 5; i++) { const n = s.replace(TAIL, ''); if (n === s || !n) break; s = n; }
  return s;
}
const DOES = ['call', 'message', 'chat', 'remind', 'write', 'dictate', 'search', 'open', 'contacts', 'dialer', 'todos', 'enquiries', 'sites', 'readNote', 'notes', 'time', 'date', 'price', 'prices', 'sum', 'person', 'done', 'cannot', 'online'];
const HER = /^((?:call|ring|phone|dial|message|text|whatsapp|write to|tell|send (?:an? )?(?:message|text)(?: to)?)) (?:her|him|them|that person|the person)\b/i;
/**
 * Understands the sentence as one job first. When that gives nothing, it looks for the real job inside it:
 * "open my contact list and call Lillian" is a call, and "look for Ama and call her" calls Ama. `nicks.$last` is the person spoken about last.
 */
export function understand(said: string, people: string[] = [], now = new Date(), nicks: Record<string, string> = {}): Intent {
  const fix = (s: string, who?: string) => { const p = who || nicks.$last; return p ? s.replace(HER, (_m, a) => `${a} ${p}`) : s; };
  if (DANGER.test(said.replace(/’/g, "'"))) return single(said, people, now, nicks);
  const whole = bare(said); const one = single(fix(whole.trim()), people, now, nicks); const joined = /\b(and|then)\b|,/i.test(whole);
  const first = joined ? /^(?:please |can you |could you |help me )*(?:open|go to|show me|check|enter)\s+(?:my |the )?(?:own )?(?:phone |phone's )?(?:contacts?(?: lists?)?|phone ?book|phone|dialer|numbers|whats ?app(?: app)?)(?: for me)?[\s,.]*(?:and then|and|then|,)\s*(?:then )?(.+)$/is.exec(whole.trim()) : null;
  const parts = whole.split(/\b(?:and then|and|then)\b|,/i).map((s) => s.trim()).filter(Boolean); const about = parts.length > 1 && HER.test(parts[parts.length - 1]!) && ['chat', 'search', 'contacts', 'call'].includes(one.type);
  if (first && !about && !((one.type === 'message' || one.type === 'chat') && findName(one.who, people))) { const j = understand(first[1]!, people, now, nicks); if (DOES.includes(j.type)) return j; }
  if (one.type !== 'unknown' && !about && !(one.type === 'call' && joined && !findName(one.who, people))) return one;
  // Two jobs in one sentence: the last one he can really do wins, and "her" means the person named before it.
  let who: string | undefined; let best: Intent | null = null;
  if (parts.length > 1) for (const p of parts) { const j = single(fix(p, who), people, now, nicks); if ('who' in j && j.who) who = findName(j.who, people) ?? j.who; if (DOES.includes(j.type)) best = j; }
  if (best) return best;
  // "I want you to help me call my woman": the job sits in the middle of the sentence.
  const mid = /\b((?:call|message|text|tell|whatsapp|remind me|open|play|write)\s+.+)$/is.exec(whole); if (mid && mid.index > 0) { const j = single(fix(mid[1]!), people, now, nicks); if (['remind', 'open', 'search'].includes(j.type) || ((j.type === 'call' || j.type === 'message') && findName(j.who, people))) return j; }
  return one;
}

function single(said: string, people: string[] = [], now = new Date(), nicks: Record<string, string> = {}): Intent {
  if (DANGER.test(said.replace(/’/g, "'"))) return { type: 'talk', only: true, say: 'I am sorry it is this heavy. Please do not stay alone with it. Call someone you trust right now and tell them how you feel. If you are in danger, call 112.' };
  let raw = (afterWake(said) ?? said).trim().replace(/^(please|can you|could you|i want you to|i want to|help me( to)?|abeg|oya)\s+/i, '').replace(/^(please)\s+/i, '').replace(/\s+please[.!?]*$/i, '').trim();
  const t = raw.toLowerCase().replace(/[.!?]+$/, '').replace(/’/g, "'"); let m: RegExpExecArray | null;
  if (!t) return { type: 'hello' };
  if (/^(yes|yeah|yep|sure|okay|ok|please do|do it|go ahead|yes please|alright)$/.test(t)) return { type: 'yes' };

  // Who people are to him, and facts about him
  if ((m = new RegExp(`^(?:remember (?:that )?)?my ${KINW}(?:'s name)?(?: is|'s)(?: called| named)? ([a-z][\\p{L}' -]{1,40}?)[.!?]*$`, 'iu').exec(raw)) && (/^\p{Lu}/u.test(m[2]!) || /\b(name|called|named)\b/i.test(raw)) && !/^(at|in|on|not|very|so|coming|sick|here|my|a|the|going|calling)\b/i.test(m[2]!)) return { type: 'nick', nick: kin(m[1]!), name: tidy(m[2]!) };
  if ((m = new RegExp(`^(?:remember (?:that )?)?([a-z][\\p{L}' -]{1,40}?) is my ${KINW}[.!?]*$`, 'iu').exec(raw)) && /^\p{Lu}/u.test(m[1]!) && !/^(who|what|where|how|this|that|she|he|it)\b/i.test(m[1]!)) return { type: 'nick', nick: kin(m[2]!), name: tidy(m[1]!) };
  if ((m = new RegExp(`^(?:who is|who'?s|what is|what'?s) my ${KINW}(?:'s name)?$`, 'i').exec(t))) return { type: 'whoIs', nick: kin(m[1]!) };
  if ((m = /^(?:remember|know|keep in mind|don'?t forget)(?: that| this)?[\s,:]+(.+)$/is.exec(raw)) && !/^to\b/i.test(m[1]!)) return { type: 'fact', text: tidy(m[1]!) };
  if (/\bwhat do you know about me\b|\bwho am i\b|\btell me about (me|myself)\b|\bwhat do you remember\b/.test(t)) return { type: 'facts' };
  // "Call my woman", "message my girlfriend I am late": the short name becomes the real one.
  if ((m = new RegExp(`^((?:just )?(?:call|phone|ring|dial|message|text|whatsapp|tell|write to|send (?:an? )?(?:whatsapp )?(?:message|text)(?: to)?)) my ${KINW}\\b`, 'i').exec(raw)) && nicks[kin(m[2]!)]) raw = `${m[1]!.replace(/^just /i, '')} ${nicks[kin(m[2]!)]}${raw.slice(m[0].length)}`;
  if (/^(stop|cancel|quiet|be quiet|shut up|never ?mind|enough|stop (talking|listening))$/.test(t)) return { type: 'stop' };

  // The phone's own things
  if (/^(open|show|see|check|go to|view|bring|find)( me| up)?( all)?( my| the)?( own)?( phone| phone's| saved)? ?(contacts?( lists?)?|phone ?book|numbers|people)( for me| on my phone)?$/.test(t) || /^(my )?(contacts?( list)?|phone ?book)$/.test(t)) return { type: 'contacts' };
  if (/^(open|show|go to)( me)?( my| the)? (phone|dialer|dial pad|keypad|call app|phone app)( for me)?$/.test(t)) return { type: 'dialer' };
  if ((m = /^(?:open|turn on|switch on|turn off|switch off|show me|show|go to|take|put on|start)\s+(?:my |the |a )?(camera|gallery|photos?|pictures?|settings|calculator|clock|files?|file manager|flashlight|torch|light|wi-?fi|bluetooth|mobile data|hotspot|picture|photo|selfie|volume|music|recorder)(?: for me)?$/.exec(t))) return { type: 'cannot', what: m[1]! };
  if ((m = /^(?:set|put|create)\s+(?:an?\s+|my\s+)?alarm(?:\s+for me)?(?:\s+for|\s+at|\s+to)?\s*(.*)$/i.exec(raw)) || (m = /^wake me(?: up)?(?:\s+by)?\s*(.*)$/i.exec(raw))) { const x = takeTime(/^\d/.test(m[1]!) ? `at ${m[1]}` : m[1]!, now); return x.due ? { type: 'remind', text: tidy(x.text || (/wake/i.test(raw) ? 'Wake up' : 'Alarm')), due: x.due } : { type: 'cannot', what: 'clock' }; }

  // Writing
  if ((m = /^(?:write|type|note|jot)(?: (?:this|it|that))?(?: (?:down))?(?: for me)?(?: that)?[\s,:]+(.+)$/is.exec(raw)) || (m = /^(?:take|make|save|add|write)(?: me)? a note(?: that| saying| to self)?[\s,:]+(.+)$/is.exec(raw))) {
    const rest = m[1]!.trim(); const msg = /^(?:a |this )?(?:message|text|whatsapp) (?:to|for) (.+)$/is.exec(rest); if (msg) return { type: 'message', ...splitWho(msg[1]!, people) };
    if (!/^(this|down|for me|this for me|this down|it|something|a note|this down for me|something for me)[.!?]*$/i.test(rest)) return { type: 'write', text: tidy(rest) };
    return { type: 'dictate' };
  }
  if (/^(write|type|take a note|make a note|new note|start writing|start typing|dictate|take notes|note)$/.test(t)) return { type: 'dictate' };

  // Messages, calls and people
  if ((m = /^(?:save|add)\s+(.+?)(?:'s)?\s+(?:phone\s+|whatsapp\s+)?(?:number|contact)?\s*(?:as|is)?\s*[:,]?\s*(\+?[\d][\d\s-]{7,})$/i.exec(raw))) return { type: 'person', name: tidy(m[1]!.replace(/'s$/i, '')), phone: m[2]!.replace(/[\s-]/g, '') };
  if ((m = /^(?:send\s+(?:an?\s+)?(?:whatsapp\s+)?(?:message|text|whatsapp)\s+to|send\s+(?:an?\s+)?(?:message|text)|message|text|whatsapp|write to|reply)\s+(.+)$/is.exec(raw))) return { type: 'message', ...splitWho(m[1]!, people) };
  if ((m = /^tell\s+(.+)$/is.exec(raw)) && !/^me\b/i.test(m[1]!)) return { type: 'message', ...splitWho(m[1]!, people) };
  if ((m = /^(?:send|message|text)$/i.exec(raw))) return { type: 'message', who: '', text: '' };
  if ((m = /^(?:just )?(?:call|phone|ring|dial)\s+(.+)$/i.exec(raw))) return { type: 'call', who: m[1]!.replace(/[.!?]+$/, '').replace(/\s+(for me|now|right now|on phone|please)$/i, '').replace(/\s+for me$/i, '') };

  const nickName = (x: string) => { const y = x.replace(/\s+for me$/i, '').replace(/'s (chat|whats ?app|messages?)$/i, '').trim(); const k = /^my\s+(.+)$/i.exec(y); return (k && nicks[kin(k[1]!)]) || findName(y, people) || y; };
  if (/\b(who|anyone|anybody|people|is .+|those)\b.*\bonline( now| right now| on whats ?app)?$/.test(t) && !/\b(sites?|websites?|stores?|shops?)\b/.test(t)) return { type: 'online' };
  // "Open WhatsApp and look for Lillian", "open Lillian's chat"
  if ((m = /^(?:open|go to)\s+(?:my\s+)?whats ?app(?:\s+for me)?[\s,.]*(?:and|then|,)?\s*(?:then\s+)?(?:look for|find|search for|search|open|go to|show me)\s+(.+?)(?:\s+(?:on|in|from)\s+(?:my\s+|the\s+)?(?:list|contacts?|whats ?app|phone|chats?)(?:\s+list)?)?[.!?]*$/i.exec(raw)) && !/\b(?:and|then)\s+(?:then\s+)?(?:type|write|say|send|text|tell)\b/i.test(raw)) return { type: 'chat', who: nickName(m[1]!) };
  if ((m = /^(?:open|show me|go to)\s+(.+?)(?:'s)?\s+(?:chat|whats ?app)[.!?]*$/i.exec(raw)) && !/^(my|the)$/i.test(m[1]!)) return { type: 'chat', who: nickName(m[1]!) };
  // "Open WhatsApp, look for Mr J on my list and type thank you": nobody can press inside WhatsApp, so the message is made ready for that person.
  if ((m = /^(?:(?:open|go to)\s+(?:my\s+)?whats ?app[\s,.]*(?:and|then|,)?\s*(?:then\s+)?)?(?:look for|find|search for|search|open|go to|check)\s+(.+?)(?:\s+(?:on|in|from)\s+(?:my\s+|the\s+)?(?:list|contacts?|whats ?app|phone|chats?)(?:\s+list)?)?[\s,.]*(?:and|then|,)\s*(?:then\s+)?(?:type|write|say|send|text|tell)\s+(?:him\s+|her\s+|them\s+)?(?:that\s+)?(.+)$/is.exec(raw)) && !/you ?tube|google|^(?:my |the )?(?:whats ?app|contacts?|contact lists?|phone|phone ?book)(?: for me)?$/i.test(m[1]!)) return { type: 'message', who: nickName(m[1]!), text: m[2]! };
  if ((m = /^(?:(?:open|go to)\s+(?:my\s+)?whats ?app[\s,.]*(?:and|then|,)?\s*)?(?:look for|find|search for|search|open|check)\s+(.+?)\s+(?:on|in|from)\s+(?:my\s+|the\s+)?(?:(?:contacts?|whats ?app|chats?)(?:\s+list)?|list)[.!?]*$/i.exec(raw))) return { type: 'chat', who: nickName(m[1]!) };
  if ((m = /^(?:look for|find|open|search(?: for)?)\s+(.+?)[.!?]*$/i.exec(raw)) && !TEMPO_SITES.some((s) => s.words.test(t))) { const f = findName(m[1]!, people); const p = f && m[1]!.trim().split(/\s+/).length <= f.split(/\s+/).length ? f : null; if (p || /^my /i.test(m[1]!) && nickName(m[1]!) !== m[1]!) return { type: 'chat', who: p ?? nickName(m[1]!) }; }

  // To-do list
  if ((m = /^(?:remind me|set a reminder|reminder|don'?t let me forget|add(?: a)? (?:task|to ?do))(?:\s+(?:to|that|about|for))?[\s,:]+(.+)$/is.exec(raw)) || (m = /^add (.+?) to (?:my )?(?:to.?do )?(?:list|tasks)[.!?]*$/is.exec(raw))) { const x = takeTime(m[1]!, now); if (x.text) return { type: 'remind', text: tidy(x.text), due: x.due }; }
  if (/\b(what (do|have) i (have|got|need)|what('s| is) (on )?my (day|plan|list|schedule|to.?do)|read my (list|to.?do|tasks?|reminders?)|my (to.?do|tasks?|reminders?|list)\b|what am i doing|what should i do)/.test(t) && !/note/.test(t)) return { type: 'todos' };
  if ((m = /^(?:i(?:'ve| have)?\s+)?(?:done with|finished(?: with)?|completed?|mark|tick(?: off)?)\s+(.+?)(?:\s+(?:as\s+)?(?:done|finished|complete|off))?[.!?]*$/i.exec(raw))) return { type: 'done', text: m[1]! };

  // His business
  if (/\b(enquir|inquir|new (client|customer|message)s?|who (wrote|messaged|contacted))/.test(t) && !/^(open|go to)\b/.test(t)) return { type: 'enquiries' };
  if (/\b(sites?|websites?)\b.*\b(working|up|down|online|ok|okay|fine|alive)\b|\b(check|test) (my|the|all)?\s*(web)?sites?\b/.test(t)) return { type: 'sites' };
  if (/^(what are )?my prices$|^price list$|^(read|show)( me)?( my)? price/.test(t)) return { type: 'prices' };
  const sum = doSum(t); if (sum) return { type: 'sum', ...sum };
  if (/\b(how much|price|cost|charge)\b/.test(t)) { const hit = PRICE_WORDS.find(([r]) => r.test(t)); if (hit && SERVICES.some((s) => s.id === hit[1])) return { type: 'price', id: hit[1] }; }

  // Notes
  if (/\b(read|what('s| is| was))\b.*\b(last|latest|recent)\b.*\bnotes?\b|^(read|open)( me)?( my| the)? note$/.test(t)) return { type: 'readNote' };
  if (/\b(delete|remove|clear)\b.*\b(last|latest|that|the)?\s*note\b/.test(t)) return { type: 'deleteNote' };
  if (/\b(my|show|read|all|open)\b.*\bnotes\b/.test(t)) return { type: 'notes' };

  // Searching and opening
  if ((m = /^(?:play|watch)\s+(.+?)(?:\s+on\s+you ?tube)?[.!?]*$/i.exec(raw))) return { type: 'search', what: m[1]!, where: 'youtube' };
  if ((m = /^(?:open\s+you ?tube\s+and\s+)?(?:search|find|look up|look for|play)\s+(?:you ?tube\s+for\s+|for\s+)?(.+?)\s+(?:on|in)\s+you ?tube[.!?]*$/i.exec(raw)) || (m = /^(?:open\s+you ?tube\s+and\s+(?:search|play|find|look)(?:\s+for)?|search\s+you ?tube\s+for)\s+(.+?)[.!?]*$/i.exec(raw))) return { type: 'search', what: m[1]!, where: 'youtube' };
  if ((m = /^(?:open\s+google\s+and\s+)?(?:search(?:\s+google)?(?:\s+for)?|google|look up|look for|find out(?: about)?|find(?: me)?)\s+(.+?)(?:\s+on\s+google)?[.!?]*$/i.exec(raw))) return { type: 'search', what: m[1]!, where: 'google' };
  if ((m = /^(?:open|go to|show me|launch|start|take me to|visit)\s+(?:the\s+|my\s+)?(.+)$/i.exec(t))) {
    const full = t.replace(/^(open|go to|show me|launch|start|take me to|visit)\s+(the\s+)?/, ''); const s = TEMPO_SITES.find((x) => x.words.test(full)); if (s) return { type: 'open', name: s.name, url: s.url };
    const d = /^((?:[a-z0-9-]+\.)+[a-z]{2,})$/.exec(full.replace(/\s*(?:\bdot\b|\.)\s*/g, '.').replace(/\s+/g, '')); if (d) return { type: 'open', name: d[1]!, url: `https://${d[1]}/` };
    return { type: 'unknown', text: raw };
  }

  // Small talk
  if (/\bwhat(?:'s| is)? the time\b|\bwhat time\b|^(the )?time$/.test(t)) return { type: 'time' };
  if (/\bwhat(?:'s| is)?\b.*\b(date|day)\b|^(the )?date$|^today$/.test(t)) return { type: 'date' };
  if (/\b(what can you do|how do (i|you) (use|work)|commands?)\b|^help( me)?$/.test(t)) return { type: 'help' };
  if (/\b(who are you|your name|who (made|created|built) you)\b/.test(t)) return { type: 'who' };
  if (/\bhow are you\b|\bhow('s| is) it going\b|\bwhat'?s up\b/.test(t)) return { type: 'how' };
  const talk = TALK.find(([r]) => r.test(t)); if (talk) return { type: 'talk', say: talk[1], ...(talk[2] ? { offer: talk[2] } : {}) };
  if (/^(thank|thanks|nice|good job|well done|medaase|great)\b/.test(t)) return { type: 'thanks' };
  if (/^(hey|hi|hello|good (morning|afternoon|evening)|are you there|tempo|yo)\b/.test(t)) return { type: 'hello' };
  return { type: 'unknown', text: raw };
}

/** 0241234567 or +233 24 123 4567 as wa.me wants it. */
export const waLink = (phone: string | null, text: string) => `https://wa.me/${phone ? phone.replace(/\D/g, '').replace(/^0/, '233') : ''}?text=${encodeURIComponent(text)}`;
/** A ready Google Calendar entry, so the phone itself rings even when TEMPO is closed. */
export function calendarLink(text: string, due: Date): string {
  const f = (d: Date) => d.toISOString().replace(/[-:]|\.\d{3}/g, '');
  return `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(text)}&dates=${f(due)}/${f(new Date(due.getTime() + 30 * 60_000))}`;
}

/**
 * The address that opens the real app on a phone, or null when the normal web address is right.
 * On Android, a phone without the app gets the web page instead.
 */
export function appLink(url: string, agent: string): string | null {
  const android = /android/i.test(agent); if (!android && !/iphone|ipad|ipod/i.test(agent)) return null;
  if (url === 'https://web.whatsapp.com/') return 'whatsapp://send';
  const wa = /^https:\/\/wa\.me\/(\d+)(?:\?text=(.*))?$/.exec(url); if (wa) return `whatsapp://send?phone=${wa[1]}${wa[2] ? `&text=${wa[2]}` : ''}`;
  const s = TEMPO_SITES.find((x) => x.app && url.startsWith(x.url)); if (!android || !s) return null;
  return `intent://${url.replace(/^https:\/\//, '')}#Intent;scheme=https;package=${s.app};S.browser_fallback_url=${encodeURIComponent(url)};end`;
}

/** Something worth looking up, rather than a thing TEMPO should do. */
export const isQuestion = (s: string) => /^(who|what|where|when|why|which|how|is|are|was|were|do|does|did|can|will|should|tell me about|explain|meaning of|weather|news|score)\b/i.test(s.trim()) && s.trim().split(/\s+/).length > 1;
