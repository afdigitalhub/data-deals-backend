// TEMPO: Adonle's private voice helper. Tap the robot (or say "Hey Tempo" on a laptop), speak, and it does the thing.
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowLeft, BellRing, CalendarPlus, Check, Download, Copy, Ear, EarOff, ExternalLink, Keyboard, MessageCircle, Mic, Phone, Plus, Send, Square, Trash2, TriangleAlert, Volume2, VolumeX, X } from 'lucide-react';
import { SERVICES } from '../../../shared/services';
import { afterWake, appLink, calendarLink, callMe, findName, isQuestion, lookFor, street, tidy, understand, vibe, waLink, type Intent, type Vibe } from '../../../shared/tempo';
import { ApiError, del, get, patch, post, safeStorage } from '../lib/api';
import { Robot, type Mood } from './robot';
import { Ringing, canRing, clearBell, connectPhone, mayRing, type Call } from './bell';
import { canHear, hear, hush, speak, type Ear as EarT, type Spoke } from './voice';

interface Item { id: number; kind: 'note' | 'todo' | 'person' | 'fact' | 'nick'; value: string | null; text: string; phone: string | null; dueAt: string | null; done: boolean; createdAt: string }
interface Enq { name: string; service: string; createdAt: string }
type Card = { kind: 'say' } | { kind: 'write'; item: Item } | { kind: 'message'; who: string; phone: string | null; text: string } | { kind: 'number'; who: string; text: string; call?: boolean; chat?: boolean } | { kind: 'open'; name: string; url: string } | { kind: 'remind'; item: Item } | { kind: 'help' } | { kind: 'contacts' } | { kind: 'person'; item: Item } | { kind: 'prices' } | { kind: 'callSet'; call: Call; ask: boolean } | { kind: 'report'; reports: Rep[] };
interface Rep { key: string; name: string; url: string; good: string[]; bad: string[] }
type Wait = { for: 'text'; who: string; phone: string | null } | { for: 'who' } | { for: 'chat'; who: string; phone: string | null } | { for: 'yes'; name: string; url: string } | { for: 'google' } | { for: 'callTime'; text: string } | null;
/** TEMPO also lives at his own address. There he is the whole app, and the office opens on the main website. */
export const APP_HOME = typeof document !== 'undefined' ? document.documentElement.dataset.home || '' : '';
const store = safeStorage(); const LAPTOP = typeof matchMedia !== 'undefined' && matchMedia('(hover: hover) and (pointer: fine)').matches;
const when = (d: Date) => { const n = new Date(); const day = (x: Date) => x.toDateString(); const tm = new Date(n); tm.setDate(n.getDate() + 1); const time = d.toLocaleTimeString('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true }).replace(/ ?([ap]m)/i, (_m, x) => ' ' + x.toUpperCase()); return `${day(d) === day(n) ? 'today' : day(d) === day(tm) ? 'tomorrow' : d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })} at ${time}`; };
/** The last part of the talk, so he can go on where he stopped. It stays in this browser and is forgotten after half a day. */
function remembered(): { me: boolean; text: string }[] { try { const x = JSON.parse(store.get('tempo_talk') || 'null'); return x && Date.now() - x.at < 12 * 3600_000 && Array.isArray(x.talk) ? x.talk.slice(-20) : []; } catch { return []; } }
const keep = (talk: { me: boolean; text: string }[]) => { const t = talk.slice(-20); store.set('tempo_talk', JSON.stringify({ at: Date.now(), talk: t })); return t; };
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const list = (a: string[]) => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);
const HELP: [string, string][] = [['Write this: I will deliver on Monday', 'Types it and saves it'], ['Message Richard: your site is ready', 'Prepares it on WhatsApp'], ["Save Ama's number 024 123 4567", 'Keeps the person'], ['Remind me to call Mohammed at 3pm', 'Adds it to your list'], ['What do I have today?', 'Reads your list'], ['Done with call Mohammed', 'Ticks it off'], ['Call my woman', 'Opens your phone with the number'], ['I want to bath, call me in 3 minutes', 'Rings you like a phone call'], ['Open WhatsApp and look for my woman', 'Goes straight to the chat'], ['Open my contacts', 'Choose anybody to message or call'], ['Remember that my birthday is in June', 'Keeps it about you'], ['Open AIG', 'Opens a site or app page'], ['Play gospel music on YouTube', 'Searches YouTube'], ['Any new enquiries?', 'Who wrote to you'], ['Check Mohammed\'s website and report to me', 'Looks at the site and tells you what is wrong'], ['Check all my websites', 'Reports on every site'], ['How much is an online store?', 'Your own price'], ['What is 15 percent of 2000?', 'Does the sum'], ['Read my last note', 'Reads it aloud']];

/** The phone's own contact list (Chrome on Android). He chooses who TEMPO may know; nothing else is read. */
const canPick = typeof navigator !== 'undefined' && 'contacts' in navigator && typeof (navigator as any).contacts?.select === 'function';
async function pick(many: boolean): Promise<{ name: string; phone: string }[]> {
  const r: any[] = await (navigator as any).contacts.select(['name', 'tel'], { multiple: many }).catch(() => []);
  return r.map((c) => ({ name: String(c.name?.[0] ?? '').trim().slice(0, 60), phone: (c.tel ?? []).map((x: string) => x.replace(/[^\d+]/g, '')).find((x: string) => /^(\+?233|0)\d{9}$/.test(x)) ?? '' })).filter((c) => c.name && c.phone);
}

export function TempoPage() {
  const [items, setItems] = useState<Item[] | null>(null); const [enq, setEnq] = useState<Enq[]>([]); const [name, setName] = useState('Adonle');
  const [mood, setMood] = useState<Mood>('rest'); const [heard, setHeard] = useState(''); const [line, setLine] = useState(''); const [card, setCard] = useState<Card>({ kind: 'say' });
  const [dict, setDict] = useState<string | null>(null); const [typed, setTyped] = useState(''); const [tab, setTab] = useState<'todo' | 'note' | 'person' | 'fact'>('todo'); const [err, setErr] = useState('');
  const [voice, setVoice] = useState(store.get('tempo_voice') !== 'off'); const [wake, setWake] = useState(false); const [copied, setCopied] = useState(false); const [wave, setWave] = useState(0); const [unsure, setUnsure] = useState(''); const [calls, setCalls] = useState<Call[]>([]); const [ringing, setRinging] = useState<Call | null>(null); const [bell, setBell] = useState(mayRing()); const [quiet, setQuiet] = useState(''); const ringKey = useRef(''); const rung = useRef(new Set<number>());
  const pulse = useRef(0); const vibeAt = useRef(0); const ear = useRef<EarT | null>(null); const turn = useRef(0); const L = useRef({ items: [] as Item[], enq: [] as Enq[], voice: true, wake: false, card: { kind: 'say' } as Card, wait: null as Wait, dict: null as string | null, brain: false, last: '', vibe: '' as Vibe, past: remembered() });
  Object.assign(L.current, { items: items ?? [], enq, voice, wake, card, dict, name, mood });
  const nicks = (): Record<string, string> => ({ ...Object.fromEntries(L.current.items.filter((x) => x.kind === 'nick').map((x) => [x.text, x.value ?? ''])), ...(L.current.last ? { $last: L.current.last } : {}) });
  const people = () => L.current.items.filter((x) => x.kind === 'person');

  const load = useCallback(async () => { try { const r = await get<{ name: string; items: Item[]; enquiries: Enq[]; brain: boolean; ringKey: string; calls: Call[] }>('/api/tempo'); L.current.brain = r.brain; ringKey.current = r.ringKey; setCalls(r.calls); setItems(r.items); setEnq(r.enquiries); setName(r.name); setErr(''); } catch (e) { setErr(e instanceof ApiError ? e.message : 'TEMPO could not load. Refresh the page.'); setItems((x) => x ?? []); } }, []);
  useEffect(() => { document.title = 'TEMPO'; void load(); const t = setInterval(() => { if (!document.hidden) void load(); }, 120_000); return () => { clearInterval(t); turn.current++; ear.current?.stop(); hush(); }; }, [load]);

  const alone = typeof matchMedia !== 'undefined' && matchMedia('(display-mode: standalone)').matches; const [offer, setOffer] = useState(!alone && !!(window as any).tempoInstall); const [how, setHow] = useState(false);
  useEffect(() => { const on = () => setOffer(true); const gone = () => { setOffer(false); setHow(false); }; window.addEventListener('tempo:install', on); window.addEventListener('appinstalled', gone); return () => { window.removeEventListener('tempo:install', on); window.removeEventListener('appinstalled', gone); }; }, []);
  const install = async () => { const e = (window as any).tempoInstall; if (!e || !offer) { setHow(!how); return; } e.prompt(); const r = await e.userChoice.catch(() => null); (window as any).tempoInstall = null; setOffer(false); if (r?.outcome !== 'accepted') setHow(true); };
  // Opened from the home screen: it listens straight away, once he has allowed the microphone before.
  const ready = items !== null; useEffect(() => { if (!ready || !alone || !canHear) return; let off = false; (navigator.permissions as any)?.query({ name: 'microphone' }).then((p: any) => { if (!off && p.state === 'granted' && !ear.current && !document.hidden) listen(); }).catch(() => {}); return () => { off = true; }; /* eslint-disable-next-line */ }, [ready]);

  const rest = () => { setMood('rest'); if (L.current.wake) setTimeout(listenWake, 250); };
  /** Shows the answer, says it, and listens again when TEMPO asked him something. */
  const reply = (text: string, c: Card = { kind: 'say' }, askMore = false) => {
    setLine(text); setCard(c); setQuiet(''); L.current.past = keep([...L.current.past, { me: false, text: c.kind === 'write' && text === c.item.text ? 'I read the note to him.' : text.slice(0, 1200) }]); const mine = ++turn.current; ear.current?.stop(); ear.current = null;
    const next = () => { if (mine !== turn.current) return; if (askMore && canHear) listen(); else rest(); };
    if (L.current.voice) { setMood('speak'); speak(text, (how) => { spoke(how); if (how === 'blocked') setQuiet(text); next(); }); } else if (askMore) setTimeout(next, 300); else rest();
  };
  /** Said once per visit and kind, so the server's log shows whether he is really heard on the laptop and on the phone. */
  const told = useRef(new Set<string>()); const spoke = (how: Spoke) => { if (told.current.has(how)) return; told.current.add(how); post('/api/tempo/spoke', { how, on: LAPTOP ? 'laptop' : 'phone' }).catch(() => {}); };
  const hearMe = (t: string) => { setQuiet(''); const mine = ++turn.current; setMood('speak'); speak(t, (how) => { spoke(how); if (mine === turn.current) { if (how === 'blocked' || how === 'none') setLine('This device is not letting me speak. Check that its sound is on, and that this page is not muted.'); rest(); } }); };
  const fail = (e: unknown) => reply(e instanceof ApiError ? e.message : 'That did not work. Please try again.');
  const add = async (b: { kind: Item['kind']; text: string; value?: string; phone?: string; due_at?: string | null }) => { const r = await post<{ item: Item }>('/api/tempo/items', b); setItems((x) => [r.item, ...(x ?? []).filter((y) => y.id !== r.item.id)]); return r.item; };
  const change = async (id: number, b: { text?: string; done?: boolean }) => { const r = await patch<{ item: Item }>(`/api/tempo/items/${id}`, b); setItems((x) => (x ?? []).map((y) => (y.id === id ? r.item : y))); return r.item; };
  const drop = async (id: number) => { await del(`/api/tempo/items/${id}`); setItems((x) => (x ?? []).filter((y) => y.id !== id)); };
  const person = (who: string) => { const n = findName(who, people().map((p) => p.text)); const p = n ? people().find((x) => x.text === n) ?? null : null; if (p) L.current.last = p.text; return p; };
  const touched = () => !!(navigator as any).userActivation?.isActive;
  /** Starts the phone's app. Without a fresh touch the phone may refuse, and then nothing happens and the button is used. */
  const launch = (app: string) => { location.href = app.replace(/S\.browser_fallback_url=[^;]*;/, ''); };
  const chat = (p: Item) => { L.current.wait = { for: 'chat', who: p.text, phone: p.phone }; go(`${p.text}'s chat`, `https://wa.me/${p.phone!.replace(/\D/g, '').replace(/^0/, '233')}`, `Opening ${p.text}'s chat.`); };
  /** Opens a page. Browsers stop a page that opens by voice until pop-ups are allowed, so a big button is always there too. */
  const go = (nm: string, url: string, words?: string) => { if (url.startsWith('/') && APP_HOME) url = APP_HOME + url; if (url.startsWith('/')) { reply(words ?? `Opening ${nm}.`); setTimeout(() => { location.href = url; }, L.current.voice ? 900 : 100); return; }
    // On a phone the real app opens. The phone only allows that right after a touch, so the button is there for the rest of the time.
    const app = appLink(url, navigator.userAgent); if (app) { const touch = touched(); reply(touch ? words ?? (nm === 'WhatsApp' ? 'Opening WhatsApp. Press back once to see all your chats.' : `Opening ${nm}.`) : `Tap the button to open ${nm}.`, { kind: 'open', name: nm, url: app }); launch(app); return; }
    const w = window.open(url, '_blank'); if (w) { try { w.opener = null; } catch { /* another site */ } reply(words ?? `Opening ${nm}.`, { kind: 'open', name: nm, url }); } else reply(`${cap(nm)} is ready. Tap the button to open it.`, { kind: 'open', name: nm, url }); };
  /** On a phone this opens the phone app with the number ready. The phone itself asks for the last green tap. */
  const ring = (p: Item) => { const url = `tel:${p.phone}`; const phone = /android|iphone|ipad/i.test(navigator.userAgent); reply(phone ? `Calling ${p.text}. Press the green button.` : `Use your phone to call ${p.text}. The number is ${p.phone}.`, { kind: 'open', name: `Call ${p.text}`, url }); if (phone) location.href = url; };
  /** The finished message. Right after a touch the phone goes straight to that person's chat with the words typed, and he presses send there. */
  const prepared = (nm: string, phone: string | null, t: string) => { const c: Card = { kind: 'message', who: nm, phone, text: t }; const app = appLink(waLink(phone, t), navigator.userAgent); if (app && phone && touched()) { reply(`Opening ${nm}'s chat. Check the words and press send.`, c); launch(app); } else reply(`Your message to ${nm} is ready. Check it, then tap Send on WhatsApp.`, c); };
  const message = (who: string, text: string) => {
    if (!who) { L.current.wait = { for: 'who' }; reply('Who should I message?', { kind: 'say' }, true); return; }
    const p = person(who); const nm = p?.text ?? cap(who);
    if (!text) { L.current.wait = { for: 'text', who: nm, phone: p?.phone ?? null }; reply(`What should I tell ${nm}?`, { kind: 'say' }, true); return; }
    const t = tidy(text); if (!p) { reply(/^my\b/i.test(nm) ? `Who is ${nm.toLowerCase().replace(/^my/, 'your')}? Say, ${nm.toLowerCase()} is, then the name.` : `I do not have ${nm}'s number yet. Type it once and I will keep it.`, { kind: 'number', who: nm, text: t }); return; }
    prepared(nm, p.phone, t);
  };

  /** What the rules do not cover goes to the thinking part, when it is switched on. It may hand back one of TEMPO's own commands. */
  const ask = async (i: Intent): Promise<boolean> => {
    const said = L.current.past.filter((x) => x.me).at(-1)?.text ?? (i.type === 'unknown' ? i.text : ''); if (!said || (!L.current.brain && (i.type !== 'unknown' || !lookFor(said)))) return false;
    setLine(street('check', L.current.vibe, name)); setMood('think'); const mine = ++turn.current; const r = await post<{ say: string | null; do: string; from?: string; url?: string }>('/api/tempo/ask', { text: said, before: L.current.past.slice(0, -1).slice(-14) }).catch(() => null);
    if (mine !== turn.current) return true; if (!r?.say) return false;
    const next = r.do ? understand(r.do, people().map((p) => p.text), new Date(), nicks()) : null;
    if (next && ['message', 'call', 'chat', 'contacts', 'callMe', 'remind', 'done', 'todos', 'write', 'readNote', 'fact', 'nick', 'enquiries', 'open', 'search', 'report'].includes(next.type)) { if (next.type === 'write') { const item = await add({ kind: 'note', text: next.text }); setTab('note'); reply(r.say, { kind: 'write', item }); return true; } if (next.type === 'search') { const u = `https://www.google.com/search?q=${encodeURIComponent(next.what)}`; if (next.where === 'google') { reply(r.say, { kind: 'open', name: 'the answers on Google', url: u }); return true; } } await act(next); return true; }
    reply(r.say, r.url ? { kind: 'open', name: r.from ?? 'the page', url: r.url } : { kind: 'say' }, !r.url && /\?\s*$/.test(r.say)); return true;
  };
  /** The phone's own contact list. The phone opens it only after a touch, so a button waits when the touch is too old. */
  const contacts = async () => {
    setTab('person'); if (!canPick) { const n = people().length; reply(n ? `I know ${n} ${n === 1 ? 'person' : 'people'}. They are under People.` : 'I do not know anybody yet. Add people under People.'); return; }
    if (!touched()) { reply('Tap the button to open your contacts.', { kind: 'contacts' }); return; }
    setLine('Opening your contacts.'); setCard({ kind: 'contacts' }); setMood('rest'); const [x] = await pick(false); if (!x) { setLine('You did not choose anybody.'); return; }
    const p = await add({ kind: 'person', text: x.name, phone: x.phone }); L.current.last = p.text; reply(`${p.text}. Should I message or call?`, { kind: 'person', item: p });
  };
  const act = async (i: Intent) => {
    const all = L.current.items; const notes = all.filter((x) => x.kind === 'note'); const open = all.filter((x) => x.kind === 'todo' && !x.done).sort((a, b) => (a.dueAt ?? '9').localeCompare(b.dueAt ?? '9'));
    switch (i.type) {
      case 'write': { const item = await add({ kind: 'note', text: i.text }); setTab('note'); return reply('I have written it and saved it.', { kind: 'write', item }); }
      case 'dictate': if (!canHear) return reply('This browser cannot listen. Type below, or open TEMPO in Chrome.'); setDict(''); L.current.dict = ''; return reply('Go on, I am writing. Tap me when you finish.', { kind: 'say' }, true);
      case 'message': return message(i.who, i.text);
      case 'contacts': return contacts();
      case 'dialer': { const phone = /android|iphone|ipad/i.test(navigator.userAgent); if (!phone) return reply('That one works on your phone.'); reply(touched() ? 'Opening your phone.' : 'Tap the button to open your phone.', { kind: 'open', name: 'your phone', url: 'tel:' }); launch('tel:'); return; }
      case 'cannot': return reply(`Your phone does not let me touch the ${i.what.replace(/^(photos?|pictures?|selfie)$/, 'camera or gallery')}. Say, Hey Google, and then the same thing. Google can do that one.`);
      case 'online': return reply('WhatsApp does not show me who is online. Open a person\'s chat and look under the name at the top.');
      case 'chat': { const p = person(i.who); if (p) return chat(p); return /^my\b/i.test(i.who) ? reply(`Who is ${i.who.toLowerCase().replace(/^my/, 'your')}? Say, ${i.who.toLowerCase()} is, then the name.`, { kind: 'say' }, true) : reply(`I do not have ${cap(i.who)}'s number yet. Add it once, then I can open the chat.`, { kind: 'number', who: cap(i.who), text: '', chat: true }); }
      case 'call': { const p = person(i.who); if (!p) return /^my\b/i.test(i.who) ? reply(`Who is ${i.who.toLowerCase().replace(/^my/, 'your')}? Say, ${i.who.toLowerCase()} is, then the name.`, { kind: 'say' }, true) : reply(`I do not have ${cap(i.who)}'s number yet. Type it once and I will keep it.`, { kind: 'number', who: cap(i.who), text: '', call: true }); return ring(p); }
      case 'callMe': {
        if (!i.due) { L.current.wait = { for: 'callTime', text: i.text }; return reply('In how many minutes should I call you?', { kind: 'say' }, true); }
        const r = await post<{ call: Call }>('/api/tempo/calls', { text: i.text, due_at: i.due.toISOString() }); setCalls((x) => [...x, r.call]); const sec = Math.round((+i.due - Date.now()) / 1000); const time = sec < 90 ? `in ${Math.max(1, sec)} seconds` : sec < 3600 ? `in ${Math.round(sec / 60)} minutes` : when(i.due); const ask = !mayRing() || !canRing(!!APP_HOME);
        return reply(`${L.current.vibe === 'gh' ? 'Charlie, no wahala. ' : L.current.vibe === 'us' ? 'I got you. ' : 'Okay. '}I will call you ${time}${i.text ? `. ${i.text}` : ''}.${ask ? ' Tap the button once, so I can ring even when I am closed.' : ''}`, { kind: 'callSet', call: r.call, ask }); }
      case 'noCall': { const c = calls.filter((x) => +new Date(x.dueAt) > Date.now()); if (!c.length) return reply('I have no call to make.'); for (const x of c) await post(`/api/tempo/calls/${x.id}/end`, { how: 'cancelled' }); setCalls([]); return reply('Okay, I will not call.'); }
      case 'store': { const u = i.id ? `market://details?id=${i.id}` : `market://search?q=${encodeURIComponent(i.name)}&c=apps`; const app = appLink(u, navigator.userAgent); if (!app) return go(i.name, `https://www.google.com/search?q=${encodeURIComponent(i.name)}`, `Here is ${i.name}.`); const now = touched(); reply(now ? `Here is ${i.name}. Tap Open on that page.` : `Tap the button, then tap Open.`, { kind: 'open', name: i.name, url: app }); launch(app); return; }
      case 'nick': { await add({ kind: 'nick', text: i.nick, value: i.name }); const p = person(i.name); setTab(p ? 'fact' : 'person'); return p ? reply(`Okay, I will remember. ${i.name} is your ${i.nick}.`) : reply(`Okay. ${i.name} is your ${i.nick}. Type the number once, so I can call or message.`, { kind: 'number', who: i.name, text: '' }); }
      case 'whoIs': { const n = nicks()[i.nick]; return reply(n ? `Your ${i.nick} is ${n}.` : `You have not told me yet. Say, my ${i.nick} is, then the name.`); }
      case 'fact': await add({ kind: 'fact', text: i.text }); setTab('fact'); return reply('Okay, I will remember that.');
      case 'facts': { const f = all.filter((x) => x.kind === 'fact'); setTab('fact'); return reply(f.length ? `This is what I know. ${f.slice(0, 8).map((x) => x.text.replace(/[.]$/, '')).join('. ')}.` : 'I do not know much yet. Say, remember that, then tell me something.'); }
      case 'talk': if (i.only) { L.current.past = keep([]); return reply(i.say); } if (await ask(i)) return; if (i.offer) L.current.wait = { for: 'yes', name: /maps/.test(i.offer) ? 'food near you' : 'YouTube', url: i.offer }; return reply(i.say, i.offer ? { kind: 'open', name: /maps/.test(i.offer) ? 'food near me' : 'music on YouTube', url: appLink(i.offer, navigator.userAgent) ?? i.offer } : { kind: 'say' }, !!i.offer);
      case 'yes': return reply('Okay. What should I do?', { kind: 'say' }, true);
      case 'person': { const p = await add({ kind: 'person', text: i.name, phone: i.phone }); setTab('person'); return reply(`Saved. ${p.text}, ${p.phone}.`); }
      case 'open': return go(i.name, i.url);
      case 'search': return go(i.where === 'youtube' ? `${i.what} on YouTube` : i.what, i.where === 'youtube' ? `https://www.youtube.com/results?search_query=${encodeURIComponent(i.what)}` : `https://www.google.com/search?q=${encodeURIComponent(i.what)}`, i.where === 'youtube' ? `Here is ${i.what} on YouTube.` : `Searching for ${i.what}.`);
      case 'remind': { const item = await add({ kind: 'todo', text: i.text, due_at: i.due?.toISOString() ?? null }); setTab('todo'); return reply(i.due ? `Okay. ${i.text}, ${when(i.due)}.` : `Added to your list. ${i.text}.`, { kind: 'remind', item }); }
      case 'todos': setTab('todo'); return reply(open.length ? `You have ${open.length} thing${open.length === 1 ? '' : 's'} to do. ${open.slice(0, 6).map((x) => x.text + (x.dueAt ? `, ${when(new Date(x.dueAt))}` : '')).join('. ')}.` : 'Your list is clear. Nothing to do.');
      case 'done': { const w = i.text.toLowerCase().replace(/[^\p{L}\d ]/gu, '').split(' ').filter((x) => x.length > 2); const hit = open.map((x) => ({ x, n: w.filter((k) => x.text.toLowerCase().includes(k)).length })).sort((a, b) => b.n - a.n)[0]; if (!hit?.n) return reply(`I cannot find that on your list.`); await change(hit.x.id, { done: true }); setTab('todo'); return reply(`Well done. ${hit.x.text} is ticked off.`); }
      case 'enquiries': return reply(L.current.enq.length ? `You have ${L.current.enq.length} new enquir${L.current.enq.length === 1 ? 'y' : 'ies'}, from ${list(L.current.enq.slice(0, 4).map((e) => e.name + (e.service ? ` about ${e.service}` : '')))}.` : 'No new enquiries right now.', L.current.enq.length ? { kind: 'open', name: 'See enquiries', url: `${APP_HOME}/admin/enquiries` } : { kind: 'say' });
      case 'googleIt': { const q0 = L.current.past.filter((x) => x.me).slice(0, -1).map((x) => x.text).reverse().find((x) => understand(x, people().map((p) => p.text), new Date(), nicks()).type === 'unknown'); if (!q0) { L.current.wait = { for: 'google' }; return reply('What should I search for?', { kind: 'say' }, true); } return act({ type: 'search', what: (afterWake(q0) ?? q0).trim(), where: 'google' }); }
      case 'sites': { setLine('Checking your sites…'); setMood('think'); const mine = ++turn.current; const r = await get<{ sites: { name: string; ok: boolean }[] }>('/api/tempo/sites'); if (mine !== turn.current) return; const bad = r.sites.filter((s) => !s.ok).map((s) => s.name); return reply(bad.length ? `${list(bad)} did not answer. ${bad.length === r.sites.length ? 'Check your internet and try again.' : 'The others are working.'}` : `All ${r.sites.length} sites are working. ${list(r.sites.map((s) => s.name))}.`); }
      case 'report': {
        setLine(street('check', L.current.vibe, name)); setMood('think'); if (L.current.voice) speak(street('check', L.current.vibe, name), () => {}); const mine = ++turn.current; const r = await get<{ reports: Rep[] }>(`/api/tempo/report?which=${i.which}`); if (mine !== turn.current) return;
        const pre = L.current.vibe === 'gh' ? 'Charlie, ' : L.current.vibe === 'us' ? 'Okay bro, ' : ''; const bad = r.reports.filter((x) => x.bad.length);
        if (r.reports.length === 1) { const x = r.reports[0]!; return reply(`${pre}${pre ? 'I' : 'I'} have checked ${x.name}. ${x.bad.length ? `${x.bad.length === 1 ? 'One thing needs' : `${x.bad.length} things need`} attention: ${list(x.bad)}.${x.good.length ? ` The rest is okay: ${list(x.good)}.` : ''}` : `${cap(x.good.join('. '))}. I did not find any problem.`}`, { kind: 'report', reports: r.reports }); }
        return reply(`${pre}I have checked all ${r.reports.length} websites. ${bad.length ? bad.map((x) => `On ${x.name}, ${list(x.bad)}`).join('. ') + (bad.length < r.reports.length ? '. The others are fine.' : '.') : 'They are all open, and I did not find any problem.'}`, { kind: 'report', reports: r.reports }); }
      case 'price': { const s = SERVICES.find((x) => x.id === i.id)!; return reply(`${s.name.replace(/\s*\(.*\)/, '')} is ${s.price}${s.unit ? ` ${s.unit}` : ''}.`); }
      case 'prices': return reply('Here are your prices.', { kind: 'prices' });
      case 'sum': return reply(`${i.spoken} is ${i.value.toLocaleString('en-GB')}.`);
      case 'readNote': setTab('note'); return notes[0] ? reply(notes[0].text, { kind: 'write', item: notes[0] }) : reply('You have no notes yet.');
      case 'notes': setTab('note'); return reply(notes.length ? `You have ${notes.length} note${notes.length === 1 ? '' : 's'}. They are on the screen.` : 'You have no notes yet.');
      case 'deleteNote': setTab('note'); return notes[0] ? reply('To be safe, tap the bin beside the note to delete it.', { kind: 'write', item: notes[0] }) : reply('You have no notes yet.');
      case 'time': return reply(`It is ${new Date().toLocaleTimeString('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true })}.`);
      case 'date': return reply(`Today is ${new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}.`);
      case 'hello': setWave((x) => x + 1); return reply(street('hello', L.current.vibe, (L.current as any).name), { kind: 'say' }, true);
      case 'how': return reply(street('how', L.current.vibe, (L.current as any).name), { kind: 'say' }, true);
      case 'thanks': return reply(street('thanks', L.current.vibe, (L.current as any).name));
      case 'who': setWave((x) => x + 1); return reply(street('who', L.current.vibe, (L.current as any).name));
      case 'help': return reply('Here is what you can say to me.', { kind: 'help' });
      case 'stop': hush(); setLine('Okay.'); setCard({ kind: 'say' }); turn.current++; return rest();
      default: if (await ask(i)) return; if (i.type === 'unknown' && isQuestion(i.text)) return go(i.text, `https://www.google.com/search?q=${encodeURIComponent(i.text)}`, 'I have found it on Google for you. Here are the answers.'); if (i.type === 'unknown') setUnsure(i.text); return reply(street('lost', L.current.vibe, (L.current as any).name), { kind: 'say' }, true);
    }
  };
  const take = (said: string) => {
    setUnsure(''); L.current.vibe = vibe(said) || (L.current.vibe && Date.now() - vibeAt.current < 180_000 ? L.current.vibe : ''); if (vibe(said)) vibeAt.current = Date.now(); setHeard(said); L.current.past = keep([...L.current.past, { me: true, text: said.slice(0, 1200) }]); const w = L.current.wait; L.current.wait = null; const plain = (afterWake(said) ?? said).trim(); const c = L.current.card;
    if (c.kind === 'message' && /^(yes|send|send it|yes send( it)?|okay send( it)?|go ahead)[.!]?$/i.test(plain)) { go('WhatsApp', waLink(c.phone, c.text), 'Opening WhatsApp. Press send there.'); return; }
    if (/^(cancel|stop|never ?mind)[.!]?$/i.test(plain)) { void act({ type: 'stop' }); return; }
    if (w?.for === 'text') { const words = plain.replace(/^(?:type|write|say|send|tell (?:him|her|them))(?: that)?[\s,:]+(?=\S)/i, ''); if (w.phone) prepared(w.who, w.phone, tidy(words)); else reply(`I do not have ${w.who}'s number yet. Type it once and I will keep it.`, { kind: 'number', who: w.who, text: tidy(words) }); return; }
    const more = w?.for === 'chat' && /^(?:and |then )?(?:type|write|say|send|tell (?:him|her|them))(?: that)?[\s,:]+(.+)$/is.exec(plain); if (more && w?.for === 'chat') { prepared(w.who, w.phone, tidy(more[1]!)); return; }
    if (w?.for === 'callTime') { const c = callMe(`call me ${/^(?:in|at|after|by|tomorrow|tonight)\b/i.test(plain) ? plain : /\b(?:am|pm|o'?clock|a\.m|p\.m)\b/i.test(plain) ? `at ${plain}` : /^\D*\d+\D*$|minute|hour|second/i.test(plain) ? `in ${plain}${/minute|min|hour|hr|sec/i.test(plain) ? '' : ' minutes'}` : plain}`); if (c?.due) { void act({ ...c, text: w.text || c.text }).catch(fail); return; } if (/^\w+$/.test(plain)) { const d = callMe(`call me in ${plain} minutes`); if (d?.due) { void act({ ...d, text: w.text }).catch(fail); return; } } }
    if (w?.for === 'google') { void act({ type: 'search', what: plain.replace(/[.!?]$/, ''), where: 'google' }).catch(fail); return; }
    if (w?.for === 'who') { message(plain.replace(/[.!?]$/, ''), ''); return; }
    if (w?.for === 'yes' && /^(yes|yeah|yep|sure|okay|ok|please do|do it|go ahead|yes please|alright)[.!]?$/i.test(plain)) { go(w.name, w.url); return; }
    if (w?.for === 'yes' && /^(no|nope|no thanks?|no thank you)[.!]?$/i.test(plain)) { reply('Okay, no problem.'); return; }
    setMood('think'); act(understand(said, people().map((p) => p.text), new Date(), nicks())).catch(fail);
  };
  const ears = (why: string) => { const m = { denied: 'I am not allowed to use the microphone. Tap the lock beside the web address, choose Permissions, allow Microphone, then refresh.', nomic: 'I cannot find a microphone on this device.', network: 'Your internet is weak, so I could not hear you. Try again, or type below.', silent: 'I did not hear anything. Tap me and speak.', other: 'I did not catch that. Tap me and try again.' } as Record<string, string>; return m[why] ?? m.other!; };

  const finishDict = async () => { const t = tidy((L.current.dict ?? '').trim()); setDict(null); L.current.dict = null; turn.current++; ear.current?.stop(); ear.current = null; if (!t) { reply('I did not write anything.'); return; } try { const item = await add({ kind: 'note', text: t }); setTab('note'); reply('Done. I have saved it.', { kind: 'write', item }); } catch (e) { fail(e); } };
  const listen = () => {
    if (!canHear) { setLine('This browser cannot listen. Open TEMPO in Chrome, or type below.'); return; }
    hush(); ear.current?.stop(); const mine = ++turn.current; setMood('listen'); setErr(''); if (L.current.dict === null) setHeard('');
    ear.current = hear({ quick: L.current.dict === null,
      onPart: (t) => { if (mine !== turn.current) return; pulse.current = 1; setHeard(t); },
      onEnd: (r) => {
        if (mine !== turn.current) return; ear.current = null;
        if (L.current.dict !== null) {
          if ('text' in r) { const stop = /^(.*?)[\s,.]*\b(stop writing|i am done|i'm done|finish writing|that is all|that's all)[.!]?$/is.exec(r.text); const more = stop ? stop[1]! : r.text; const d = `${L.current.dict} ${more}`.trim(); L.current.dict = d; setDict(d); setHeard(''); if (stop) { void finishDict(); return; } }
          else if (r.error !== 'silent' && r.error !== 'other') { setLine(ears(r.error)); void finishDict(); return; }
          listen(); return;
        }
        if ('text' in r) take(r.text); else { setLine(ears(r.error)); rest(); }
      },
    });
  };
  // "Hey Tempo": on a laptop it waits for its name while this page is open and in front.
  const listenWake = () => {
    if (!L.current.wake || document.hidden || ear.current || !canHear) return; const mine = ++turn.current;
    ear.current = hear({
      onPart: (t) => { if (mine === turn.current && afterWake(t) !== null) { pulse.current = 1; setMood('listen'); setHeard(t); } },
      onEnd: (r) => {
        if (mine !== turn.current) return; ear.current = null;
        if ('text' in r) { const cmd = afterWake(r.text); if (cmd) { take(cmd); return; } if (cmd === '') { reply(street('hello', L.current.vibe, (L.current as any).name), { kind: 'say' }, true); return; } }
        else if (r.error === 'denied' || r.error === 'nomic') { setWake(false); setLine(ears(r.error)); setMood('rest'); return; }
        setMood('rest'); setTimeout(listenWake, 'error' in r && r.error === 'network' ? 4000 : 200);
      },
    });
  };
  useEffect(() => { L.current.wake = wake; if (!wake) { if (ear.current && mood === 'rest') { turn.current++; ear.current.stop(); ear.current = null; } return; } listenWake(); const v = () => { if (document.hidden) { turn.current++; ear.current?.stop(); ear.current = null; setMood('rest'); } else listenWake(); }; document.addEventListener('visibilitychange', v); return () => document.removeEventListener('visibilitychange', v); /* eslint-disable-next-line */ }, [wake]);
  // Hold to talk: press the light, speak, let go. Letting go is a fresh touch, so the phone allows an app to open straight away.
  const hold = useRef<{ t: ReturnType<typeof setTimeout> | null; on: boolean; skip: number }>({ t: null, on: false, skip: 0 });
  const press = () => { if (dict !== null || mood === 'listen' && !L.current.wake) return; hold.current.t = setTimeout(() => { hold.current.t = null; hold.current.on = true; try { navigator.vibrate?.(18); } catch { /* no vibration */ } listen(); }, 260); };
  const release = () => { const h = hold.current; if (h.t) { clearTimeout(h.t); h.t = null; } if (!h.on) return; h.on = false; h.skip = Date.now() + 500; setTimeout(() => ear.current?.stop(), 250); };
  const tap = () => { if (Date.now() < hold.current.skip) return; if (dict !== null) { void finishDict(); return; } if (mood === 'listen') { ear.current?.stop(); return; } hush(); if (mood === 'speak') { turn.current++; } listen(); };

  // Calls. While TEMPO is on the screen he rings here at the exact second; when he is closed, the server rings the phone.
  const ringFor = (c: Call) => { if (rung.current.has(c.id)) return; rung.current.add(c.id); turn.current++; hush(); ear.current?.stop(); ear.current = null; setMood('rest'); setRinging(c); };
  useEffect(() => { const t = setInterval(() => { if (document.hidden && !LAPTOP) return; const c = calls.find((x) => +new Date(x.dueAt) <= Date.now() && +new Date(x.dueAt) > Date.now() - 20 * 60_000 && !rung.current.has(x.id)); if (c) ringFor(c); }, 500); return () => clearInterval(t); /* eslint-disable-next-line */ }, [calls]);
  useEffect(() => { if (!navigator.serviceWorker) return; const on = (e: MessageEvent) => { if (e.data?.kind === 'call') ringFor({ id: Number(e.data.id), text: String(e.data.text || ''), dueAt: new Date().toISOString(), status: 'ringing' }); else if (e.data?.kind === 'remind') void load(); }; navigator.serviceWorker.addEventListener('message', on); return () => navigator.serviceWorker.removeEventListener('message', on); /* eslint-disable-next-line */ }, []);
  // Answered on the phone? Then the laptop stops ringing too, and the other way round.
  useEffect(() => { if (!ringing) return; const t = setInterval(() => { get<{ call: Call }>(`/api/tempo/calls/${ringing.id}`).then((r) => { if (['answered', 'cancelled'].includes(r.call.status)) { setRinging((x) => (x?.id === ringing.id ? null : x)); setCalls((x) => x.filter((y) => y.id !== ringing.id)); void clearBell(ringing.id); } }).catch(() => {}); }, 4000); return () => clearInterval(t); }, [ringing?.id]);
  // Opened by tapping the bell: the call is waiting on the screen.
  useEffect(() => { const id = Number(new URLSearchParams(location.search).get('call')); if (!id) return; history.replaceState(null, '', location.pathname); get<{ call: Call }>(`/api/tempo/calls/${id}`).then((r) => { if (['waiting', 'ringing', 'missed'].includes(r.call.status)) ringFor(r.call); }).catch(() => {}); /* eslint-disable-next-line */ }, []);
  // The phone stays connected after the first yes.
  useEffect(() => { if (ready && canRing(!!APP_HOME) && mayRing()) connectPhone(ringKey.current, false).catch(() => {}); /* eslint-disable-next-line */ }, [ready]);
  const endCall = (how: 'answered' | 'cancelled') => { const c = ringing; if (!c) return; setRinging(null); setCalls((x) => x.filter((y) => y.id !== c.id)); void clearBell(c.id); post(`/api/tempo/calls/${c.id}/end`, { how }).catch(() => {}); if (how === 'answered') reply(`Hello ${(L.current as any).name}, this is TEMPO. ${c.text ? `It is time. ${c.text}.` : 'You asked me to call you, so here I am.'}`, { kind: 'say' }, true); else setLine('Okay, I have stopped.'); };
  const allowBell = async () => { if (!canRing(!!APP_HOME)) { reply(APP_HOME ? 'This browser cannot ring. Open me in Chrome.' : 'Open me from my own link, then I can call you even when I am closed.'); return; } const r = await connectPhone(ringKey.current, true).catch(() => 'no' as const); setBell(mayRing()); if (r === 'ok') { setLine('Good. Now I can call you even when I am closed.'); setCard((c) => (c.kind === 'callSet' ? { ...c, ask: false } : c)); } else setLine(r === 'denied' ? 'Your phone is blocking me. Hold my icon, open App info, then Notifications, and turn them on.' : 'I could not connect the bell. Please try again.'); };

  // Reminders speak up at their time while TEMPO is open. The calendar button covers the rest of the day.
  useEffect(() => { const t = setInterval(() => { const now = Date.now(); const told = new Set((store.get('tempo_told') || '').split(',')); const x = L.current.items.find((i) => i.kind === 'todo' && !i.done && i.dueAt && +new Date(i.dueAt) <= now && +new Date(i.dueAt) > now - 12 * 3600_000 && !told.has(String(i.id))); if (!x || L.current.dict !== null || ['think', 'speak', 'listen'].includes((L.current as any).mood) && !L.current.wake || ear.current && !L.current.wake) return; store.set('tempo_told', [...told, x.id].slice(-200).join(',')); reply(`${(L.current as any).name}, it is time. ${x.text}.`, { kind: 'remind', item: x }); }, 10_000); return () => clearInterval(t); /* eslint-disable-next-line */ }, []);

  const sendTyped = (e: FormEvent) => { e.preventDefault(); const t = typed.trim(); if (!t) return; setTyped(''); take(t); };
  const copy = async (t: string) => { try { await navigator.clipboard.writeText(t); setCopied(true); setTimeout(() => setCopied(false), 1800); } catch { setLine('Hold the words to copy them.'); } };
  const todo = (items ?? []).filter((x) => x.kind === 'todo').sort((a, b) => Number(a.done) - Number(b.done) || (a.dueAt ?? '9').localeCompare(b.dueAt ?? '9')); const notes = (items ?? []).filter((x) => x.kind === 'note'); const ppl = (items ?? []).filter((x) => x.kind === 'person').sort((a, b) => a.text.localeCompare(b.text));
  const known = (items ?? []).filter((x) => x.kind === 'nick' || x.kind === 'fact').sort((a, b) => b.kind.localeCompare(a.kind));
  const status = dict !== null ? 'Writing. Tap me to finish' : mood === 'listen' ? 'Listening' : mood === 'think' ? 'Working on it' : mood === 'speak' ? 'Speaking' : wake ? 'Say “Hey Tempo”' : canHear ? (LAPTOP ? 'Click me and speak' : 'Hold me, speak, then let go') : 'Type what you want below';
  const shown = line || (items === null ? 'Waking up…' : `Hello ${name}. What should I do?`);

  return (
    <div className="tp">
      {ringing && <Ringing call={ringing} onAnswer={() => endCall('answered')} onStop={() => endCall('cancelled')} />}
      <header className="tp-top">
        {APP_HOME ? <span /> : <a href="/admin" className="tp-ib" aria-label="Back to admin"><ArrowLeft size={20} /></a>}<b>TEMPO</b>
        <div>
          {LAPTOP && canHear && <button type="button" className={`tp-sw ${wake ? 'on' : ''}`} role="switch" aria-checked={wake} onClick={() => setWake(!wake)}>{wake ? <Ear size={18} /> : <EarOff size={18} />}<span>Hey Tempo</span></button>}
          <button type="button" className="tp-ib" role="switch" aria-checked={voice} aria-label="TEMPO speaks" onClick={() => { const v = !voice; setVoice(v); store.set('tempo_voice', v ? 'on' : 'off'); if (!v) { hush(); setQuiet(''); } else hearMe('My voice is on.'); }}>{voice ? <Volume2 size={20} /> : <VolumeX size={20} />}</button>
        </div>
      </header>

      <main className="tp-main">
        <section className="tp-stage" aria-label="Speak to TEMPO">
          <button type="button" className={`tp-orb is-${mood}`} onClick={tap} onPointerDown={(e) => { if (e.button === 0) press(); }} onPointerUp={release} onPointerCancel={release} onPointerLeave={release} onContextMenu={(e) => e.preventDefault()} aria-label={dict !== null ? 'Finish writing' : mood === 'listen' ? 'Stop listening' : 'Speak to TEMPO'}><Robot mood={mood} pulse={pulse} wave={wave} /><span className="tp-tap">{dict !== null ? <><Square size={17} />Finish</> : mood === 'listen' ? <><Mic size={17} />Listening</> : <><Mic size={17} />Speak</>}</span></button>
          <p className={`tp-status is-${mood}`} role="status">{status}</p>
          {heard && dict === null && <p className="tp-heard">“{heard}”</p>}
          {dict !== null ? <p className="tp-dict">{tidy(`${dict} ${heard}`) || 'Your words will show here…'}</p> : <p className="tp-line" aria-live="polite">{shown}</p>}
          {quiet && <div className="tp-acts"><button type="button" className="tp-b go big" onClick={() => hearMe(quiet)}><Volume2 size={18} />Tap to hear me</button></div>}
          {!voice && line && <div className="tp-acts"><button type="button" className="tp-b go" onClick={() => { setVoice(true); store.set('tempo_voice', 'on'); hearMe(line); }}><Volume2 size={18} />My voice is off. Turn it on</button></div>}
          {err && <p className="tp-err">{err}</p>}
          {dict === null && <CardView onBell={() => void allowBell()} onNoCall={() => void act({ type: 'noCall' }).catch(fail)} onContacts={() => void contacts().catch(fail)} onChat={chat} onRing={ring} onWrite={(p) => message(p.text, '')} key={card.kind + ('item' in card ? card.item.id : '') + ('text' in card ? card.text : '')} card={card} copied={copied} onCopy={copy} onHelp={(t) => { setTyped(t); document.getElementById('tempo-type')?.focus(); }} onSave={(id, text) => change(id, { text }).catch(fail)} onDelete={(id) => drop(id).then(() => { setCard({ kind: 'say' }); setLine('Deleted.'); }).catch(fail)}
            onMessage={(who, text) => setCard({ kind: 'number', who, text })} onDone={(id) => change(id, { done: true }).then(() => { setCard({ kind: 'say' }); setLine('Ticked off. Well done.'); }).catch(fail)} onNumber={async (who, phone, text, call, toChat) => { const p = await add({ kind: 'person', text: who, phone }); if (call) ring(p); else if (toChat) chat(p); else if (!text) reply(`Saved. Now you can say, call ${p.text}.`); else reply(`Saved. Your message to ${p.text} is ready.`, { kind: 'message', who: p.text, phone: p.phone, text }); }} onEdit={(text) => setCard((c) => (c.kind === 'message' ? { ...c, text } : c))} />}
          {unsure && <div className="tp-acts"><button type="button" className="tp-b" onClick={() => { setUnsure(''); void act({ type: 'write', text: tidy(unsure) }).catch(fail); }}><Check size={17} />Keep as a note</button><button type="button" className="tp-b" onClick={() => { setUnsure(''); void act({ type: 'search', what: unsure, where: 'google' }).catch(fail); }}><ExternalLink size={17} />Search Google</button></div>}
          <form className="tp-type" onSubmit={sendTyped}><Keyboard size={18} aria-hidden="true" /><input id="tempo-type" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Or type here" aria-label="Type a command" maxLength={2000} autoComplete="off" enterKeyHint="send" /><button type="submit" aria-label="Send" disabled={!typed.trim()}><Send size={18} /></button></form>
          <button type="button" className="tp-help" onClick={() => void act({ type: 'help' })}>What can I say?</button>
          {!!APP_HOME && canRing(true) && !bell && card.kind !== 'callSet' && <button type="button" className="tp-b tp-get" onClick={() => void allowBell()}><BellRing size={18} />Let TEMPO ring my {LAPTOP ? 'laptop' : 'phone'}</button>}
          {!alone && <button type="button" className="tp-b tp-get" onClick={() => void install()}><Download size={18} />Add TEMPO to my home screen</button>}
          {how && !alone && <p className="tp-how">{/iphone|ipad/i.test(navigator.userAgent) ? 'In Safari, tap the Share button, then Add to Home Screen.' : 'Tap the three dots at the top right of Chrome, then Add to Home screen, then Install.'}</p>}
        </section>

        <section className={`tp-side show-${tab}`} aria-label="Your things">
          <div className="tp-tabs" role="tablist">{([['todo', `To do${todo.filter((x) => !x.done).length ? ` ${todo.filter((x) => !x.done).length}` : ''}`], ['note', 'Notes'], ['person', 'People'], ['fact', 'Me']] as const).map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}</div>
          <Panel id="todo" title="To do" empty="Say “Remind me to call Ama at 3pm”." n={todo.length} loading={items === null}>{todo.map((x) => <li key={x.id} className={x.done ? 'is-done' : ''}><button type="button" className="tp-tick" aria-label={x.done ? `Put back ${x.text}` : `Done with ${x.text}`} onClick={() => change(x.id, { done: !x.done }).catch(fail)}>{x.done && <Check size={16} />}</button><div><b>{x.text}</b>{x.dueAt && <small className={!x.done && +new Date(x.dueAt) < Date.now() ? 'late' : ''}>{cap(when(new Date(x.dueAt)))}</small>}</div><Bin what={x.text} onYes={() => drop(x.id).catch(fail)} /></li>)}</Panel>
          <Panel id="note" title="Notes" empty="Say “Write this”, then your words." n={notes.length} loading={items === null}>{notes.map((x) => <li key={x.id}><button type="button" className="tp-open" onClick={() => { setLine('Here is your note.'); setCard({ kind: 'write', item: x }); window.scrollTo({ top: 0, behavior: 'smooth' }); }}><b>{x.text}</b><small>{cap(when(new Date(x.createdAt)))}</small></button><Bin what="this note" onYes={() => drop(x.id).then(() => setCard((c) => (c.kind === 'write' && c.item.id === x.id ? { kind: 'say' } : c))).catch(fail)} /></li>)}</Panel>
          <Panel id="person" title="People" empty="Add the people you message, so you can say their names." n={ppl.length} loading={items === null} top={<AddPerson onAdd={(t, phone) => add({ kind: 'person', text: t, phone })} onPicked={(n) => setLine(n ? `I saved ${n} ${n === 1 ? 'person' : 'people'} from your contacts.` : 'Nobody was saved. Choose people with a Ghana number.')} />}>{ppl.map((x) => <li key={x.id}><div><b>{x.text}</b><small>{x.phone}</small></div><button type="button" className="tp-ib" aria-label={`Message ${x.text}`} onClick={() => { window.scrollTo({ top: 0, behavior: 'smooth' }); message(x.text, ''); }}><MessageCircle size={18} /></button><a className="tp-ib" href={`tel:${x.phone}`} aria-label={`Call ${x.text}`}><Phone size={18} /></a><Bin what={x.text} onYes={() => drop(x.id).catch(fail)} /></li>)}</Panel>
          <Panel id="fact" title="What TEMPO knows" empty="Say “Remember that…”, then tell me about you." n={known.length} loading={items === null}>{known.map((x) => <li key={x.id}><div><b>{x.kind === 'nick' ? `My ${x.text} is ${x.value}` : x.text}</b></div><Bin what={x.text} onYes={() => drop(x.id).catch(fail)} /></li>)}</Panel>
        </section>
      </main>
    </div>
  );
}

function Panel({ id, title, empty, n, loading, top, children }: { id: string; title: string; empty: string; n: number; loading: boolean; top?: ReactNode; children: ReactNode }) { return <div className={`tp-panel p-${id}`}><h2>{title}</h2>{top}{loading ? <p className="tp-empty">Loading…</p> : n ? <ul>{children}</ul> : <p className="tp-empty">{empty}</p>}</div>; }
/** Two taps to delete, so nothing disappears by mistake. */
function Bin({ what, onYes }: { what: string; onYes: () => void }) { const [sure, setSure] = useState(false); useEffect(() => { if (!sure) return; const t = setTimeout(() => setSure(false), 3500); return () => clearTimeout(t); }, [sure]); return <button type="button" className={`tp-ib tp-bin ${sure ? 'sure' : ''}`} aria-label={sure ? `Yes, delete ${what}` : `Delete ${what}`} onClick={() => (sure ? onYes() : setSure(true))}>{sure ? 'Delete?' : <Trash2 size={17} />}</button>; }
function AddPerson({ onAdd, onPicked }: { onAdd: (name: string, phone: string) => Promise<unknown>; onPicked: (n: number) => void }) {
  const [on, setOn] = useState(false); const [n, setN] = useState(''); const [p, setP] = useState(''); const [e, setE] = useState('');
  const many = async () => { const all = await pick(true); let n = 0; for (const c of all.slice(0, 60)) try { await onAdd(c.name, c.phone); n++; } catch { /* the rest still go in */ } onPicked(n); };
  if (!on) return <>{canPick && <button type="button" className="tp-b go tp-add" onClick={() => void many()}><Plus size={17} />Choose from my phone contacts</button>}<button type="button" className="tp-b tp-add" onClick={() => setOn(true)}><Plus size={17} />{canPick ? 'Type a number' : 'Add a person'}</button></>;
  return <form className="tp-person" onSubmit={async (ev) => { ev.preventDefault(); setE(''); try { await onAdd(n.trim(), p); setN(''); setP(''); setOn(false); } catch (x) { setE(x instanceof ApiError ? x.details?.phone || x.message : 'Could not save.'); } }}><input id="tp-name" value={n} onChange={(x) => setN(x.target.value)} placeholder="Name" aria-label="Name" required maxLength={60} /><input id="tp-phone" value={p} onChange={(x) => setP(x.target.value)} placeholder="0241234567" aria-label="Phone number" type="tel" inputMode="tel" required maxLength={20} />{e && <p className="tp-err">{e}</p>}<div><button className="tp-b go">Save</button><button type="button" className="tp-b" onClick={() => setOn(false)}>Cancel</button></div></form>;
}
function CardView({ onBell, onNoCall, onContacts, onChat, onRing, onWrite, card: c, copied, onCopy, onHelp, onSave, onDelete, onMessage, onDone, onNumber, onEdit }: { onBell: () => void; onNoCall: () => void; onContacts: () => void; onChat: (p: Item) => void; onRing: (p: Item) => void; onWrite: (p: Item) => void; card: Card; copied: boolean; onCopy: (t: string) => void; onHelp: (t: string) => void; onSave: (id: number, t: string) => void; onDelete: (id: number) => void; onMessage: (who: string, text: string) => void; onDone: (id: number) => void; onNumber: (who: string, phone: string, text: string, call?: boolean, toChat?: boolean) => Promise<void>; onEdit: (t: string) => void }) {
  const [t, setT] = useState(c.kind === 'write' ? c.item.text : ''); const [ph, setPh] = useState(''); const [e, setE] = useState('');
  if (c.kind === 'write') return <div className="tp-card"><textarea id="tp-note" value={t} onChange={(x) => setT(x.target.value)} onBlur={() => { if (t.trim() && t.trim() !== c.item.text) onSave(c.item.id, t); }} aria-label="Your note" rows={Math.min(10, Math.max(3, Math.ceil(t.length / 38) + (t.match(/\n/g)?.length ?? 0)))} maxLength={5000} /><div className="tp-acts"><button type="button" className="tp-b go" onClick={() => onCopy(t)}>{copied ? <Check size={17} /> : <Copy size={17} />}{copied ? 'Copied' : 'Copy'}</button><a className="tp-b" href={waLink(null, t)} target="_blank" rel="noopener noreferrer"><MessageCircle size={17} />WhatsApp</a><Bin what="this note" onYes={() => onDelete(c.item.id)} /></div></div>;
  if (c.kind === 'message') return <div className="tp-card"><p className="tp-to">To <b>{c.who}</b>{c.phone && <span>{c.phone}</span>}</p><textarea id="tp-msg" value={c.text} onChange={(x) => onEdit(x.target.value)} aria-label={`Message to ${c.who}`} rows={4} maxLength={3000} /><div className="tp-acts"><a className="tp-b go" href={waLink(c.phone, c.text)} target="_blank" rel="noopener noreferrer"><Send size={17} />Send on WhatsApp</a><button type="button" className="tp-b" onClick={() => onMessage(c.who, c.text)}>Change number</button></div></div>;
  if (c.kind === 'number') return <form className="tp-card" onSubmit={async (ev) => { ev.preventDefault(); setE(''); try { await onNumber(c.who, ph, c.text, c.call, c.chat); } catch (x) { setE(x instanceof ApiError ? x.details?.phone || x.message : 'Could not save.'); } }}><p className="tp-to">Number for <b>{c.who}</b></p><input id="tp-num" value={ph} onChange={(x) => setPh(x.target.value)} placeholder="0241234567" type="tel" inputMode="tel" aria-label={`Phone number for ${c.who}`} required maxLength={20} />{e && <p className="tp-err">{e}</p>}<div className="tp-acts"><button className="tp-b go">Save and continue</button>{canPick && <button type="button" className="tp-b" onClick={async () => { const [x] = await pick(false); if (x) { setE(''); try { await onNumber(c.who, x.phone, c.text, c.call, c.chat); } catch { setPh(x.phone); } } else setE('No Ghana number was chosen.'); }}><Phone size={17} />Find in my contacts</button>}{c.text && <a className="tp-b" href={waLink(null, c.text)} target="_blank" rel="noopener noreferrer"><MessageCircle size={17} />Choose in WhatsApp</a>}</div></form>;
  if (c.kind === 'open') return <div className="tp-acts"><a className="tp-b go big" href={c.url} {...(/^https/.test(c.url) ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>{c.url.startsWith('tel:') ? <Phone size={18} /> : <ExternalLink size={18} />}{c.url === 'tel:' ? 'Open my phone' : c.url.startsWith('tel:') || c.url.startsWith('/') ? c.name : `Open ${c.name}`}</a></div>;
  if (c.kind === 'remind') return <div className="tp-acts"><button type="button" className="tp-b" onClick={() => onDone(c.item.id)}><Check size={17} />Done</button>{c.item.dueAt && +new Date(c.item.dueAt) > Date.now() && <a className="tp-b go" href={calendarLink(c.item.text, new Date(c.item.dueAt))} target="_blank" rel="noopener noreferrer"><CalendarPlus size={17} />Add to my calendar</a>}</div>;
  if (c.kind === 'callSet') return <div className="tp-acts">{c.ask && <button type="button" className="tp-b go big" onClick={onBell}><BellRing size={18} />Let TEMPO ring my phone</button>}<button type="button" className="tp-b" onClick={onNoCall}><X size={17} />Cancel the call</button></div>;
  if (c.kind === 'contacts') return <div className="tp-acts"><button type="button" className="tp-b go big" onClick={onContacts}><Phone size={18} />Open my contacts</button></div>;
  if (c.kind === 'person') return <div className="tp-acts"><button type="button" className="tp-b go" onClick={() => onChat(c.item)}><MessageCircle size={17} />Open chat</button><button type="button" className="tp-b" onClick={() => onWrite(c.item)}><Mic size={17} />Say a message</button><button type="button" className="tp-b" onClick={() => onRing(c.item)}><Phone size={17} />Call</button></div>;
  if (c.kind === 'help') return <ul className="tp-say">{HELP.map(([s, d]) => <li key={s}><button type="button" onClick={() => onHelp(s)}><b>“{s}”</b><small>{d}</small></button></li>)}</ul>;
  if (c.kind === 'report') return <div className="tp-rep">{c.reports.map((r) => <div key={r.key}><a href={r.url} target="_blank" rel="noopener noreferrer"><b>{cap(r.name.replace(/^(?:Mohammed's|Richard's) site, |^your /, ''))}</b><ExternalLink size={16} /></a><ul>{r.bad.map((x) => <li key={x} className="bad"><TriangleAlert size={17} />{cap(x)}</li>)}{r.good.map((x) => <li key={x}><Check size={17} />{cap(x)}</li>)}</ul></div>)}</div>;
  if (c.kind === 'prices') return <ul className="tp-say is-price">{SERVICES.map((s) => <li key={s.id}><b>{s.name}</b><small>{s.price}{s.unit ? ` ${s.unit}` : ''}</small></li>)}</ul>;
  return null;
}
