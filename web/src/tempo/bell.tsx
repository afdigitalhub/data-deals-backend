// TEMPO calls: the ringing screen, its sound, and the permission that lets him ring the phone when he is closed.
import { useEffect, useRef } from 'react';
import { Phone, PhoneOff } from 'lucide-react';
import { post } from '../lib/api';
export interface Call { id: number; text: string; dueAt: string; status: string }

let ctx: AudioContext | null = null;
/** Sound is only allowed after a touch, so the first touch on the page makes it ready. */
if (typeof window !== 'undefined') for (const e of ['pointerdown', 'keydown']) addEventListener(e, () => { try { ctx ??= new AudioContext(); void ctx.resume(); } catch { /* no sound on this device */ } }, { passive: true });
function tune(): () => void {
  let off = false; let t: ReturnType<typeof setTimeout>; const notes = [[0, 659], [0.18, 784], [0.36, 988], [0.54, 784], [1.0, 659], [1.18, 784], [1.36, 988], [1.54, 1319]];
  const round = () => { if (off) return; try { navigator.vibrate?.([700, 300, 700]); } catch { /* no vibration */ } if (ctx && ctx.state === 'running') for (const [at, f] of notes) { const o = ctx.createOscillator(); const g = ctx.createGain(); const s = ctx.currentTime + at!; o.type = 'triangle'; o.frequency.value = f!; g.gain.setValueAtTime(0.0001, s); g.gain.exponentialRampToValueAtTime(0.5, s + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, s + 0.42); o.connect(g).connect(ctx.destination); o.start(s); o.stop(s + 0.45); } t = setTimeout(round, 2900); };
  round(); return () => { off = true; clearTimeout(t); try { navigator.vibrate?.(0); } catch { /* no vibration */ } };
}

export function Ringing({ call, onAnswer, onStop }: { call: Call; onAnswer: () => void; onStop: () => void }) {
  const yes = useRef<HTMLButtonElement>(null);
  useEffect(() => { const stop = tune(); yes.current?.focus(); const t = setTimeout(stop, 75_000); return () => { clearTimeout(t); stop(); }; }, [call.id]);
  return (
    <div className="tp-ring" role="alertdialog" aria-modal="true" aria-labelledby="ring-t">
      <div className="tp-ring-face" aria-hidden="true"><i /><i /><i /><img src="/icons/tempo-512.png" alt="" /></div>
      <h2 id="ring-t">TEMPO is calling you</h2>{call.text && <p>{call.text}</p>}
      <div className="tp-ring-acts"><button type="button" className="no" onClick={onStop}><span><PhoneOff size={30} /></span>Not now</button><button type="button" className="yes" ref={yes} onClick={onAnswer}><span><Phone size={30} /></span>Answer</button></div>
    </div>
  );
}

const bytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
export const canRing = (own: boolean) => own && typeof Notification !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window;
export const mayRing = () => typeof Notification !== 'undefined' && Notification.permission === 'granted';
/** Connects this phone. `ask` shows the phone's own question, which needs a touch. */
export async function connectPhone(key: string, ask: boolean): Promise<'ok' | 'denied' | 'no'> {
  if (!key) return 'no'; const p = ask && Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission; if (p !== 'granted') return 'denied';
  const r = await navigator.serviceWorker.register('/sw.js'); await navigator.serviceWorker.ready; let s = await r.pushManager.getSubscription(); const k = bytes(key);
  if (s && s.options.applicationServerKey && new Uint8Array(s.options.applicationServerKey).join() !== k.join()) { await s.unsubscribe(); s = null; }
  s ??= await r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: k }); const j = s.toJSON(); await post('/api/tempo/phone', { endpoint: j.endpoint, keys: { p256dh: j.keys!.p256dh, auth: j.keys!.auth } }); return 'ok';
}
/** Takes the bell off the screen once he has answered. */
export async function clearBell(id: number) { try { const r = await navigator.serviceWorker?.getRegistration(); for (const n of (await r?.getNotifications({ tag: `call-${id}` })) ?? []) n.close(); } catch { /* nothing showing */ } }
