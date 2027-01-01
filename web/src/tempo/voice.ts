// Ears and mouth. Chrome turns speech into words and words into speech; nothing is recorded or kept by this website.
const SR: any = typeof window === 'undefined' ? null : (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
export const canHear = !!SR;
export type HearError = 'denied' | 'nomic' | 'network' | 'silent' | 'other';
export interface Ear { stop(): void }
let lang = 'en-GH';
/** Listens to one sentence. `onEnd` always comes once, with the words or the reason there are none. */
export function hear(o: { onPart: (t: string) => void; onEnd: (r: { text: string } | { error: HearError }) => void }): Ear {
  const r = new SR(); let text = ''; let part = ''; let err: HearError | null = null; let over = false; let again = false;
  r.lang = lang; r.interimResults = true; r.continuous = false; r.maxAlternatives = 1;
  r.onresult = (e: any) => { let f = ''; let p = ''; for (let i = 0; i < e.results.length; i++) { const s = e.results[i][0].transcript; if (e.results[i].isFinal) f += s; else p += s; } text = f.trim(); part = p.trim(); o.onPart(text || part); };
  r.onerror = (e: any) => { if (e.error === 'language-not-supported' && lang !== 'en-US') { lang = 'en-US'; again = true; return; } err = e.error === 'not-allowed' || e.error === 'service-not-allowed' ? 'denied' : e.error === 'audio-capture' ? 'nomic' : e.error === 'network' ? 'network' : e.error === 'no-speech' ? 'silent' : e.error === 'aborted' ? null : 'other'; };
  r.onend = () => { if (over) return; over = true; if (again) { inner = hear(o); return; } const got = text || part; o.onEnd(got ? { text: got } : { error: err ?? 'silent' }); };
  let inner: Ear | null = null;
  try { r.start(); } catch { setTimeout(() => { if (!over) { over = true; o.onEnd({ error: 'other' }); } }, 0); }
  return { stop() { if (inner) inner.stop(); else if (!over) try { r.stop(); } catch { /* already stopped */ } } };
}

let talk = 0;
function pickVoice(): SpeechSynthesisVoice | null {
  const v = speechSynthesis.getVoices().filter((x) => x.lang.toLowerCase().startsWith('en'));
  const want = [/google uk english male/i, /(daniel|ryan|guy|george|brian|andrew)/i, /google uk english/i]; for (const w of want) { const hit = v.find((x) => w.test(x.name)); if (hit) return hit; }
  return v.find((x) => /en[-_]gb/i.test(x.lang)) ?? v.find((x) => x.default) ?? v[0] ?? null;
}
export function hush() { talk++; try { speechSynthesis.cancel(); } catch { /* no voice on this device */ } }
/** Speaks, then calls `then` once, even on a device that has no voice. */
export function speak(text: string, then: () => void) {
  hush(); const mine = talk; let done = false; const end = () => { if (done) return; done = true; clearTimeout(guard); if (mine === talk) then(); }; const guard = setTimeout(end, 2500 + text.length * 95);
  if (!('speechSynthesis' in window)) { end(); return; }
  // Chrome goes quiet in the middle of a long speech, so it is spoken sentence by sentence.
  const v = pickVoice(); const words = text.replace(/GHS\s?/g, 'Ghana cedis ').replace(/–/g, ' to ').replace(/\bchale\b/gi, 'Charlie'); const bits: string[] = []; for (const p of words.match(/[^.!?\n]+[.!?]*\s*/g) ?? [words]) { const last = bits[bits.length - 1]; if (last !== undefined && last.length + p.length < 170) bits[bits.length - 1] = last + p; else bits.push(p); }
  bits.forEach((b, i) => { const u = new SpeechSynthesisUtterance(b.trim() || ' '); if (v) { u.voice = v; u.lang = v.lang; } else u.lang = 'en-GB'; u.rate = 1.02; u.pitch = 0.95; if (i === bits.length - 1) u.onend = end; u.onerror = (e) => { if (e.error !== 'interrupted' || mine !== talk) end(); }; speechSynthesis.speak(u); });
}
if (typeof window !== 'undefined' && 'speechSynthesis' in window) speechSynthesis.getVoices();
