// TEMPO's thinking part: Google Gemini on its free plan. Without a key it stays off and TEMPO uses its own rules only.
// Phone numbers, notes and passwords are never sent. It can only suggest one of TEMPO's own commands; the owner still taps to send or call.
import { z } from 'zod';
import { log } from './log.js';
import { SERVICES } from '../../shared/services.js';

const KEY = () => (process.env.GEMINI_API_KEY || '').trim();
const BASE = () => (process.env.GEMINI_API_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
const MODELS = () => (process.env.GEMINI_MODELS || 'gemini-3.8-flash,gemini-3.6-flash,gemini-3.5-flash-lite').split(',').map((s) => s.trim()).filter(Boolean);
export const brainOn = () => !!KEY();
export interface Known { name: string; facts: string[]; nicks: { nick: string; name: string }[]; people: string[]; todos: string[] }
const Out = z.object({ say: z.string().trim().min(1).max(1500), do: z.string().trim().max(600).optional().nullable() });

function rules(k: Known) {
  return [
    `You are TEMPO, the private voice assistant of ${k.name} in Ghana. You are warm, quick, sharp and professional, like a trusted friend who works for him. Speak simple, plain English. Match his vibe: when he talks Ghana street (Charlie, my guy, how far, chale, massa) answer with light Ghanaian English and a little easy Pidgin; when he talks American street (yo bro, what's good, my g) answer like that; when he is formal or the matter is serious, be plain and professional. Never rude. You know web development deeply, so teach and guide him as a senior full stack developer when he asks. Your answer is read aloud: 1 to 3 short sentences unless he asks for more. No lists, no symbols, no emojis.`,
    `Now: ${new Date().toUTCString()} (Ghana time is the same).`,
    `What you know about him:\n${k.facts.map((f) => `- ${f}`).join('\n') || '- nothing saved yet'}`,
    `His people: ${k.people.join(', ') || 'none saved'}. ${k.nicks.map((n) => `His "${n.nick}" is ${n.name}.`).join(' ')}`,
    `His to-do list: ${k.todos.join('; ') || 'empty'}.`,
    `His website prices:\n${SERVICES.map((s) => `- ${s.name}: ${s.price}${s.unit ? ` ${s.unit}` : ''}`).join('\n')}`,
    `Be honest. If you do not know something, or it may have changed (news, scores, today's prices), do not just say you do not know: say what you can, then put "search for WORDS" in "do" so he gets the answer. Never invent facts about him, his clients or his money. For health, legal or money worries give short general help and tell him to see a professional. If he sounds in danger or wants to hurt himself, be kind, ask him to call someone he trusts or 112 now, and do nothing else.`,
    `Answer only with JSON: {"say": "what you say", "do": "one command, or empty"}. Use "do" only when he wants something done. Allowed commands, exactly in these forms: "message NAME: TEXT", "call NAME", "remind me to THING at TIME", "write this: TEXT", "open SITE", "search for WORDS", "play WORDS on YouTube", "check SITE website" (his sites: AIG, which is Mohammed's; Richie's Data Center, which is Richard's; AF Digital Hub Academy; his own 3D Interactive; or "check all my websites"). When he asks you to write something (a caption, a letter, a message), put the full finished text in "do" with "write this:" or "message NAME:", and keep "say" short. You cannot send or call by yourself: he taps the last button, so never say it is already sent or called.`,
  ].join('\n\n');
}

export async function think(said: string, before: { me: boolean; text: string }[], k: Known): Promise<{ say: string; do: string } | null> {
  const body = JSON.stringify({
    systemInstruction: { parts: [{ text: rules(k) }] },
    contents: [...before.map((b) => ({ role: b.me ? 'user' : 'model', parts: [{ text: b.me ? b.text : JSON.stringify({ say: b.text, do: '' }) }] })), { role: 'user', parts: [{ text: said }] }],
    generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 4000 },
  });
  const until = Date.now() + 25_000;
  for (const m of MODELS()) {
    const left = until - Date.now(); if (left < 2000) break;
    try {
      const r = await fetch(`${BASE()}/models/${encodeURIComponent(m)}:generateContent`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': KEY() }, body, signal: AbortSignal.timeout(Math.min(left, 14_000)) });
      const j: any = await r.json().catch(() => null);
      if (!r.ok) { log.warn('tempo brain refused', { model: m, http: r.status, reason: String(j?.error?.status ?? '').slice(0, 60) }); if (r.status === 400 || r.status === 401 || r.status === 403) return null; continue; }
      const text = (j?.candidates?.[0]?.content?.parts ?? []).filter((p: any) => !p.thought).map((p: any) => p.text ?? '').join('').trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
      let o: unknown; try { o = JSON.parse(text); } catch { continue; }
      const ok = Out.safeParse(o); if (ok.success) return { say: ok.data.say, do: ok.data.do ?? '' };
    } catch (e) { log.warn('tempo brain did not answer', { model: m, err: e instanceof Error ? e.name : 'error' }); }
  }
  return null;
}
