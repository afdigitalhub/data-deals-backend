// Ears and mouth. Chrome turns his speech into words; TEMPO's voice comes from our own server. Nothing is recorded or kept.
import { pieces } from '../../../shared/tempo';
const SR: any = typeof window === 'undefined' ? null : (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
export const canHear = !!SR;
export type HearError = 'denied' | 'nomic' | 'network' | 'silent' | 'other';
export interface Ear { stop(): void }
let lang = 'en-GH';
/** Listens to one sentence. `onEnd` always comes once, with the words or the reason there are none. */
export function hear(o: { /** Stop soon after the last word, without waiting for a long silence. */ quick?: boolean; onPart: (t: string) => void; onEnd: (r: { text: string } | { error: HearError }) => void }): Ear {
  const r = new SR(); let text = ''; let part = ''; let err: HearError | null = null; let over = false; let again = false; let pause: ReturnType<typeof setTimeout> | undefined;
  r.lang = lang; r.interimResults = true; r.continuous = false; r.maxAlternatives = 1;
  r.onresult = (e: any) => { let f = ''; let p = ''; for (let i = 0; i < e.results.length; i++) { const s = e.results[i][0].transcript; if (e.results[i].isFinal) f += s; else p += s; } text = f.trim(); part = p.trim(); o.onPart(text || part); if (o.quick) { clearTimeout(pause); pause = setTimeout(() => { try { r.stop(); } catch { /* already stopped */ } }, text && !part ? 350 : 1100); } };
  r.onerror = (e: any) => { if (e.error === 'language-not-supported' && lang !== 'en-US') { lang = 'en-US'; again = true; return; } err = e.error === 'not-allowed' || e.error === 'service-not-allowed' ? 'denied' : e.error === 'audio-capture' ? 'nomic' : e.error === 'network' ? 'network' : e.error === 'no-speech' ? 'silent' : e.error === 'aborted' ? null : 'other'; };
  r.onend = () => { clearTimeout(pause); if (over) return; over = true; if (again) { inner = hear(o); return; } const got = text || part; o.onEnd(got ? { text: got } : { error: err ?? 'silent' }); };
  let inner: Ear | null = null;
  try { r.start(); } catch { setTimeout(() => { if (!over) { over = true; o.onEnd({ error: 'other' }); } }, 0); }
  return { stop() { if (inner) inner.stop(); else if (!over) try { r.stop(); } catch { /* already stopped */ } } };
}

let talk = 0; let stopNow: (() => void) | null = null; let ctx: AudioContext | null = null;
// The phone lets a page make sound only after a touch, so the first touch prepares it.
if (typeof window !== 'undefined') for (const e of ['pointerdown', 'pointerup', 'keydown']) addEventListener(e, () => { try { ctx ??= new AudioContext(); if (ctx.state !== 'running') void ctx.resume(); } catch { /* no sound here */ } }, { passive: true });
function pickVoice(): SpeechSynthesisVoice | null {
  const v = speechSynthesis.getVoices().filter((x) => x.lang.toLowerCase().startsWith('en')); const want = [/google uk english male/i, /\bmale\b/i, /(daniel|ryan|guy|george|brian|andrew|david|mark|james|arthur|aaron|fred)/i]; for (const w of want) { const hit = v.find((x) => w.test(x.name) && !/female/i.test(x.name)); if (hit) return hit; }
  return v.find((x) => x.default) ?? v[0] ?? null;
}
export function hush() { talk++; stopNow?.(); stopNow = null; try { speechSynthesis.cancel(); } catch { /* no voice on this device */ } }

/** The phone's own voice, pulled down to a man's tone. Used only when his real voice cannot come. */
function phoneVoice(bits: string[], mine: number, end: () => void) {
  if (!('speechSynthesis' in window)) { end(); return; } const v = pickVoice(); const man = !!v && /\bmale\b|daniel|ryan|guy|george|brian|andrew|david|mark|james|arthur|aaron|fred/i.test(v.name) && !/female/i.test(v.name);
  bits.forEach((b, i) => { const u = new SpeechSynthesisUtterance(b.replace(/GHS\s?/g, 'Ghana cedis ').replace(/–/g, ' to ') || ' '); if (v) { u.voice = v; u.lang = v.lang; } else u.lang = 'en-GB'; u.volume = 1; u.rate = man ? 1 : 0.96; u.pitch = man ? 0.8 : 0.45; if (i === bits.length - 1) u.onend = end; u.onerror = (e) => { if (e.error !== 'interrupted' || mine !== talk) end(); }; speechSynthesis.speak(u); });
}
/** Speaks, then calls `then` once, even on a device that has no voice. `from` gives the address of the sound for each piece. */
export function speak(text: string, then: () => void, from: ((piece: string, i: number) => string) | null = (p) => `/api/tempo/voice?t=${encodeURIComponent(p)}`) {
  hush(); const mine = talk; const bits = pieces(text); let done = false; const end = () => { if (done) return; done = true; clearTimeout(guard); if (mine === talk) then(); }; const guard = setTimeout(end, 9000 + text.length * 110);
  if (!from || !ctx || ctx.state !== 'running' || !bits.length) { phoneVoice(bits, mine, end); return; }
  const c = ctx; const off = new AbortController(); const sound = (i: number): Promise<AudioBuffer> => fetch(from(bits[i]!, i), { credentials: 'same-origin', signal: off.signal }).then((r) => { if (!r.ok) throw new Error('no voice'); return r.arrayBuffer(); }).then((b) => c.decodeAudioData(b)); let node: AudioBufferSourceNode | null = null; stopNow = () => { off.abort(); try { node?.stop(); } catch { /* already quiet */ } };
  const play = (b: AudioBuffer) => new Promise<void>((ok) => { node = c.createBufferSource(); node.buffer = b; node.connect(c.destination); node.onended = () => ok(); node.start(); });
  void (async () => {
    let next = sound(0);
    for (let i = 0; i < bits.length; i++) {
      // The first words must come quickly. When the internet is too weak for that, the phone speaks instead.
      const b = await (i ? next : Promise.race([next, new Promise<never>((_, no) => setTimeout(() => no(new Error('late')), 4500))])).catch(() => null); if (mine !== talk) return; if (!b) { off.abort(); phoneVoice(bits.slice(i), mine, end); return; }
      if (i + 1 < bits.length) { next = sound(i + 1); next.catch(() => {}); } await play(b); if (mine !== talk) return;
    }
    end();
  })();
}
if (typeof window !== 'undefined' && 'speechSynthesis' in window) speechSynthesis.getVoices();
