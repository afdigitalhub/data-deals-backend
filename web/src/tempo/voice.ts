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
const wake = () => { try { ctx ??= new AudioContext(); if (ctx.state !== 'running') void ctx.resume().catch(() => {}); } catch { /* no sound here */ } };
// A browser may keep a page quiet until the first touch, so every touch makes the sound ready.
if (typeof window !== 'undefined') for (const e of ['pointerdown', 'pointerup', 'keydown']) addEventListener(e, wake, { passive: true });
/** The sound of this device, ready to play, or null when the browser still wants a touch. An opened app is often allowed without one, so it is always tried. */
export async function sound(): Promise<AudioContext | null> {
  wake(); for (let i = 0; i < 12 && ctx && ctx.state !== 'running'; i++) await new Promise((r) => setTimeout(r, 40)); if (!ctx || ctx.state !== 'running') return null;
  // After a laptop sleeps, or the speaker changes, the clock of the sound can stand still. Then it is made again.
  const t = ctx.currentTime; await new Promise((r) => setTimeout(r, 60)); if (ctx.currentTime > t) return ctx; await new Promise((r) => setTimeout(r, 140)); if (ctx.currentTime > t) return ctx;
  void ctx.close().catch(() => {}); ctx = null; wake(); for (let i = 0; i < 12 && ctx && (ctx as AudioContext).state !== 'running'; i++) await new Promise((r) => setTimeout(r, 40)); return ctx && (ctx as AudioContext).state === 'running' ? ctx : null;
}
function pickVoice(): SpeechSynthesisVoice | null {
  const v = speechSynthesis.getVoices().filter((x) => x.lang.toLowerCase().startsWith('en')); const want = [/google uk english male/i, /\bmale\b/i, /(daniel|ryan|guy|george|brian|andrew|david|mark|james|arthur|aaron|fred)/i]; for (const w of want) { const hit = v.find((x) => w.test(x.name) && !/female/i.test(x.name)); if (hit) return hit; }
  return v.find((x) => x.default) ?? v[0] ?? null;
}
export function hush() { talk++; stopNow?.(); stopNow = null; try { speechSynthesis.cancel(); } catch { /* no voice on this device */ } }

export type Spoke = 'own' | 'device' | 'blocked' | 'none';
/** The device's own voice, pulled down to a man's tone. Used only when his real voice cannot come. */
function phoneVoice(bits: string[], mine: number, end: (how: Spoke) => void) {
  if (!('speechSynthesis' in window)) { end('none'); return; } const v = pickVoice(); const man = !!v && /\bmale\b|daniel|ryan|guy|george|brian|andrew|david|mark|james|arthur|aaron|fred/i.test(v.name) && !/female/i.test(v.name); let began = false; const silent = setTimeout(() => { if (!began && mine === talk) { speechSynthesis.cancel(); end('blocked'); } }, 3500);
  bits.forEach((b, i) => { const u = new SpeechSynthesisUtterance(b.replace(/GHS\s?/g, 'Ghana cedis ').replace(/–/g, ' to ') || ' '); if (v) { u.voice = v; u.lang = v.lang; } else u.lang = 'en-GB'; u.volume = 1; u.rate = man ? 1 : 0.96; u.pitch = man ? 0.8 : 0.45; u.onstart = () => { began = true; clearTimeout(silent); }; if (i === bits.length - 1) u.onend = () => { clearTimeout(silent); end('device'); }; u.onerror = (e) => { clearTimeout(silent); if (e.error !== 'interrupted' || mine !== talk) end(e.error === 'not-allowed' ? 'blocked' : 'none'); }; speechSynthesis.speak(u); });
}
/** Speaks, then calls `then` once with how it went, even on a device that has no voice. `from` gives the address of the sound for each piece. */
export function speak(text: string, then: (how: Spoke) => void, from: ((piece: string, i: number) => string) | null = (p) => `/api/tempo/voice?t=${encodeURIComponent(p)}`) {
  hush(); const mine = talk; const bits = pieces(text); let done = false; const end = (how: Spoke) => { if (done) return; done = true; clearTimeout(guard); if (mine === talk) then(how); }; const guard = setTimeout(() => end('none'), 12_000 + text.length * 110);
  const off = new AbortController(); let node: AudioBufferSourceNode | null = null; stopNow = () => { off.abort(); try { node?.stop(); } catch { /* already quiet */ } };
  void (async () => {
    const bytes = (i: number) => fetch(from!(bits[i]!, i), { credentials: 'same-origin', signal: off.signal }).then((r) => { if (!r.ok) throw new Error('no voice'); return r.arrayBuffer(); });
    let next: Promise<ArrayBuffer> | null = from && bits.length ? bytes(0) : null; next?.catch(() => {}); const c = await sound(); if (mine !== talk) return; if (!next || !c) { off.abort(); phoneVoice(bits, mine, end); return; }
    for (let i = 0; i < bits.length; i++) {
      // The first words must come quickly. When the internet is too weak for that, the device speaks instead.
      const raw = await (i ? next! : Promise.race([next!, new Promise<never>((_, no) => setTimeout(() => no(new Error('late')), 6000))])).catch(() => null); const b = raw && (await c.decodeAudioData(raw).catch(() => null)); if (mine !== talk) return; if (!b) { off.abort(); phoneVoice(bits.slice(i), mine, end); return; }
      if (i + 1 < bits.length) { next = bytes(i + 1); next.catch(() => {}); }
      await new Promise<void>((ok) => { node = c.createBufferSource(); node.buffer = b; node.connect(c.destination); node.onended = () => ok(); node.start(); setTimeout(ok, b.duration * 1000 + 1500); }); if (mine !== talk) return;
    }
    end('own');
  })();
}
if (typeof window !== 'undefined' && 'speechSynthesis' in window) speechSynthesis.getVoices();
