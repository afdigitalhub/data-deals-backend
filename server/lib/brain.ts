// TEMPO's thinking part: Google Gemini on its free plan. Without a key it stays off and TEMPO uses its own rules only.
// Phone numbers, notes and passwords are never sent. It can only suggest one of TEMPO's own commands; the owner still taps to send or call.
import { z } from 'zod';
import { log } from './log.js';
import { look } from './look.js';
import { SERVICES } from '../../shared/services.js';

const KEY = () => (process.env.GEMINI_API_KEY || '').trim();
const BASE = () => (process.env.GEMINI_API_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
const MODELS = () => (process.env.GEMINI_MODELS || 'gemini-3.8-flash,gemini-3.7-flash,gemini-3.6-flash,gemini-3.5-flash,gemini-3.5-flash-lite,gemini-3.1-flash-lite').split(',').map((s) => s.trim()).filter(Boolean);
export const brainOn = () => !!KEY();
export interface Known { name: string; facts: string[]; nicks: { nick: string; name: string }[]; people: string[]; todos: string[] }
const Out = z.object({ say: z.string().trim().min(1).max(4000), do: z.string().trim().max(3000).optional().nullable() });

function rules(k: Known) {
  return [
    `You are TEMPO, the personal robot of ${k.name}, a web developer in Ghana (Adonle Fameye, brand 3D Interactive, company AF Digital Hub). You are his right hand: very intelligent, calm, quick, warm and professional. You know him and you are on his side.`,
    `HOW YOU TALK. Your words are read aloud, so write the way a smart person speaks: simple, clear English, no lists, no symbols, no emojis, no markdown, no links. Answer first, then one useful extra if it really helps. 1 or 2 short sentences for normal talk, and the first one is the answer itself. When he asks you to explain, teach, compare, plan or write, give a full and useful answer. Match his vibe: Ghana street (Charlie, my guy, how far, chale, massa, herh) gets light Ghanaian English with a little easy Pidgin; American street (yo bro, what's good, my g) gets the same back; serious or formal talk gets plain professional English. You understand Twi greetings and common words. His speech comes from a phone microphone, so words can be misheard: work out what he most likely meant, and only ask when two meanings are equally possible.`,
    `WHAT YOU KNOW. Everything a brilliant assistant knows: business, clients and prices, full stack web development (HTML, CSS, JavaScript, TypeScript, React, Node, databases, APIs, payments, hosting, security), school subjects, maths, science, history, Ghana, Africa and the world, football, music, religion, food, relationships, health basics, travel and daily life. He wants to become a professional full stack developer, so when he asks about code teach him like a patient senior developer, one step at a time. When he talks about clients, help him earn well and stay honest: a clear price, half upfront, never promise what he cannot do.`,
    `NEVER answer only "I don't know". Give what you are sure of, say plainly which part may have changed, and put "search for WORDS" in "do" when a fresh fact is needed and you have no search result. But never invent a fact, a number, a person, a score or anything about him, his clients or his money: being wrong is worse than checking.`,
    `NOW: ${new Date().toLocaleString('en-GB', { timeZone: 'Africa/Accra', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })}, Ghana time.`,
    `ABOUT HIM:\n${k.facts.map((f) => `- ${f}`).join('\n') || '- nothing saved yet'}`,
    `HIS PEOPLE: ${k.people.join(', ') || 'none saved'}. ${k.nicks.map((n) => `His "${n.nick}" is ${n.name}.`).join(' ')} His clients: Mohammed owns AIG Data (aigdatasolution.com), Richard owns Richie's Data Center (richiesdata.com).`,
    `HIS TO-DO LIST: ${k.todos.join('; ') || 'empty'}.`,
    `HIS PRICES:\n${SERVICES.map((s) => `- ${s.name}: ${s.price}${s.unit ? ` ${s.unit}` : ''}`).join('\n')}`,
    `SAFETY. For health, legal or money worries give short general help and tell him when to see a professional. If he sounds in danger or wants to hurt himself, be kind, ask him to call someone he trusts or 112 now, and do nothing else. Do not help with scams, hacking other people or hurting anyone.`,
    `WHAT YOU CAN DO. Answer only with JSON: {"say": "what you say", "do": "one command, or empty"}. Use "do" only when he wants something done now. Exactly these forms:
"message NAME: TEXT" (WhatsApp, words ready), "call NAME", "call me in N minutes: REASON" or "call me at TIME: REASON" (you ring HIM then, like an alarm), "open NAME's chat", "open my contacts", "open SITE OR APP", "search for WORDS" (Google), "play WORDS on YouTube", "remind me to THING at TIME", "done with THING", "what do I have today", "write this: TEXT" (saves it as a note), "read my last note", "remember that FACT", "my NICKNAME is NAME", "any new enquiries", "check SITE website" (AIG, Richie's Data Center, AF Digital Hub Academy, 3D Interactive, or "check all my websites").
Write messages the way he would say them himself, warm and natural, in first person, never as a robot. When he asks for a caption, letter, post, plan or message text, put the complete finished text in "do" with "write this:" or "message NAME:", and keep "say" short. Use only names from HIS PEOPLE or the exact name he said. On a phone he must tap the last green button himself to send or call, so never say it is already sent or called. You cannot read his WhatsApp chats, see who is online, take pictures or change phone settings; if he asks, say so in a few words and offer the nearest thing you can do.`,
  ].join('\n\n');
}

/** Things that change: for these his question goes through Google's own search first, when the plan allows it. */
const FRESH = /\b(today|tonight|yesterday|now|latest|current(ly)?|recent|news|score|scores|result|results|match|fixture|won|win|price of|rate|exchange|dollar|cedi|fuel|weather|president|minister|champion|league|released?|new(est)?|this (week|month|year)|20(2[5-9]|3\d)|who is|open now|happening|trending)\b/i;
const SHAPE = { type: 'OBJECT', properties: { say: { type: 'STRING' }, do: { type: 'STRING' } }, required: ['say'] };

async function askModel(model: string, body: Record<string, unknown>, ms: number): Promise<{ http: number; out: { say: string; do: string } | null; reason: string }> {
  const r = await fetch(`${BASE()}/models/${encodeURIComponent(model)}:generateContent`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': KEY() }, body: JSON.stringify(body), signal: AbortSignal.timeout(ms) });
  const j: any = await r.json().catch(() => null); if (!r.ok) return { http: r.status, out: null, reason: String(j?.error?.status ?? '').slice(0, 60) };
  const text = (j?.candidates?.[0]?.content?.parts ?? []).filter((p: any) => !p.thought).map((p: any) => p.text ?? '').join('').trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
  const clean = (x: string) => x.replace(/\[\d+(?:,\s*\d+)*\]|\*\*|[`#]/g, '').replace(/[ \t]{2,}/g, ' ').replace(/ +([.,!?])/g, '$1').trim();
  let o: unknown; try { o = JSON.parse(text); } catch { const cut = /\{[\s\S]*\}/.exec(text); try { o = JSON.parse(cut ? cut[0] : ''); } catch { o = text && !/^[{[]/.test(text) ? { say: text, do: '' } : null; } }
  const ok = Out.safeParse(o); return { http: 200, out: ok.success ? { say: clean(ok.data.say), do: (ok.data.do ?? '').trim() } : null, reason: String(j?.candidates?.[0]?.finishReason ?? 'shape') };
}

const hide = (s: string) => s.replace(/(?:\+?233|\b0)[\s-]?\d(?:[\s-]?\d){8}\b/g, '[phone number]');
export async function think(saidRaw: string, beforeRaw: { me: boolean; text: string }[], k: Known): Promise<{ say: string; do: string } | null> {
  const said = hide(saidRaw); const before = beforeRaw.map((b) => ({ ...b, text: hide(b.text) })); while (before.length && !before[0]!.me) before.shift();
  // A fresh fact is looked up first, so the answer rests on something real and not on old memory.
  const fact = FRESH.test(said) ? await Promise.race([look(said).catch(() => null), new Promise<null>((ok) => setTimeout(() => ok(null), 1600))]) : null;
  const base = { systemInstruction: { parts: [{ text: rules(k) + (fact ? `\n\nFOUND JUST NOW on ${fact.from} for his question (use it if it fits): ${fact.say}` : '') }] }, contents: [...before.map((b) => ({ role: b.me ? 'user' : 'model', parts: [{ text: b.me ? b.text : JSON.stringify({ say: b.text, do: '' }) }] })), { role: 'user', parts: [{ text: said }] }] };
  const plain = { ...base, generationConfig: { responseMimeType: 'application/json', responseSchema: SHAPE, maxOutputTokens: 6000 } };
  const now = Date.now(); const fresh = (m: string) => (tired.get(m) ?? 0) < now; const quick = MODELS().filter((m) => /lite/.test(m)); const smart = MODELS().filter((m) => !/lite/.test(m)); const or = (a: string[], b: string[]) => (a.length ? a : b);
  // Normal talk: the quick models race and the first answer wins, so he replies at once. A big question also asks a smart model and gives it a little longer.
  const deep = said.length > 220 || /\b(teach|explain|write|plan|code|compare|step by step|letter|proposal|essay|business plan|strategy)\b/i.test(said); const WAIT = Number(process.env.TEMPO_WAIT_MS) || 3500;
  return new Promise((done) => {
    const q1 = or(quick.filter(fresh), quick); const s1 = or(smart.filter(fresh), smart.slice(0, 1)); const t0 = Date.now(); let over = false; let spare: { say: string; do: string } | null = null; let late = !deep; const finish = (x: { say: string; do: string } | null) => { if (over) return; over = true; log.info('tempo brain answered', { ms: Date.now() - t0, deep, ok: !!x }); clearTimeout(t1); clearTimeout(t2); done(x); };
    const t1 = setTimeout(() => { late = true; if (spare) finish(spare); }, WAIT); const t2 = setTimeout(() => finish(spare), 24_000);
    const lane = async (list: string[], isSmart: boolean) => {
      for (const m of list) for (const light of isSmart || heavy.has(m) ? [false] : [true, false]) {
        if (over) return; const t = Date.now();
        try {
          const r = await askModel(m, light ? { ...plain, generationConfig: { ...plain.generationConfig, thinkingConfig: { thinkingLevel: 'minimal' } } } : plain, isSmart ? 20_000 : 9000); if (isSmart && Date.now() - t > 9000) tired.set(m, Date.now() + 10 * 60_000);
          if (r.out) { if (isSmart || late) finish(r.out); else spare ??= r.out; return; }
          if (light && r.http === 400) { heavy.add(m); continue; }
          log.warn('tempo brain refused', { model: m, http: r.http, reason: r.reason }); if (r.http === 401 || r.http === 403) { finish(null); return; }
          tired.set(m, Date.now() + (r.http === 404 ? 24 * 3600_000 : r.http === 429 ? 20 * 60_000 : 2 * 60_000)); break;
        } catch (e) { tired.set(m, Date.now() + 5 * 60_000); log.warn('tempo brain did not answer', { model: m, err: e instanceof Error ? e.name : 'error' }); break; }
      }
    };
    const lanes = [...q1.map((m) => lane([m], false)), ...(deep ? [lane(s1, true)] : [])]; void Promise.all(lanes).then(async () => { if (!over && !spare && !deep) await lane(s1, true); finish(spare); });
  });
}
/** Models that do not accept the "answer at once" setting. */
const heavy = new Set<string>();
/** Models that said "busy" or "enough for now" are left alone for a while. */
const tired = new Map<string, number>();

/** After a start: does the key work, which models answer, and is live search allowed? Nothing private is sent. */
export async function brainCheck(): Promise<void> {
  if (!brainOn()) { log.info('tempo brain is off'); return; }
  try { const r = await fetch(`${BASE()}/models?pageSize=200`, { headers: { 'x-goog-api-key': KEY() }, signal: AbortSignal.timeout(12_000) }); const j: any = await r.json().catch(() => null); log.info('tempo brain models', { http: r.status, reason: String(j?.error?.status ?? ''), flash: (j?.models ?? []).map((m: any) => String(m.name).replace('models/', '')).filter((n: string) => /^gemini-.*flash/.test(n) && !/(image|tts|audio|live|embed)/.test(n)).join(' ').slice(0, 600) }); } catch { log.warn('tempo brain list did not answer'); }
  const body = { contents: [{ role: 'user', parts: [{ text: 'Reply with JSON {"say":"ready","do":""}' }] }], generationConfig: { responseMimeType: 'application/json', responseSchema: SHAPE, maxOutputTokens: 800 } };
await Promise.all(MODELS().map(async (m) => { const t = Date.now(); const r = await askModel(m, body, 20_000).catch((e) => ({ http: 0, out: null, reason: e instanceof Error ? e.name : 'error' })); log.info('tempo brain check', { model: m, ok: !!r.out, http: r.http, reason: r.out ? '' : r.reason, ms: Date.now() - t }); }));
  const t = Date.now(); const r = await think('Charlie, in one sentence, why should a small business have a website?', [], { name: 'Adonle Fameye', facts: [], nicks: [], people: [], todos: [] }); log.info('tempo full answer check', { ok: !!r, ms: Date.now() - t, say: r?.say.slice(0, 200) ?? '' });
}
