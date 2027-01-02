// TEMPO calls: the ringing screen, its sound, and the permission that lets him ring the phone when he is closed.
import { useEffect, useRef } from 'react';
import { Phone, PhoneOff } from 'lucide-react';
import { post } from '../lib/api';
import { sound } from './voice';
export interface Call { id: number; text: string; dueAt: string; status: string }

/** A loud phone ring, two rings and a short rest, until it is stopped. It starts by itself and keeps trying when the browser wants a touch first. */
function tune(): () => void {
  let off = false; let t: ReturnType<typeof setTimeout>;
  const ringOnce = (c: AudioContext, out: AudioNode, at: number, len: number) => { for (let k = 0; k * 0.05 < len; k++) for (const [f, v] of [[k % 2 ? 960 : 800, 0.5], [k % 2 ? 1920 : 1600, 0.3], [k % 2 ? 2880 : 2400, 0.16]] as const) { const o = c.createOscillator(); const g = c.createGain(); const s = at + k * 0.05; o.type = 'square'; o.frequency.value = f; g.gain.setValueAtTime(0.0001, s); g.gain.linearRampToValueAtTime(v, s + 0.004); g.gain.setValueAtTime(v, s + 0.042); g.gain.linearRampToValueAtTime(0.0001, s + 0.05); o.connect(g).connect(out); o.start(s); o.stop(s + 0.052); } };
  const round = async () => { if (off) return; try { navigator.vibrate?.([800, 250, 800]); } catch { /* no vibration */ } const c = await sound(); if (off) return; if (c) { const hold = c.createDynamicsCompressor(); hold.threshold.value = -12; hold.ratio.value = 8; const up = c.createGain(); up.gain.value = 0.95; hold.connect(up).connect(c.destination); ringOnce(c, hold, c.currentTime + 0.02, 0.8); ringOnce(c, hold, c.currentTime + 1.07, 0.8); stopSound = () => { try { up.disconnect(); } catch { /* quiet already */ } }; } t = setTimeout(() => void round(), c ? 3000 : 900); };
  let stopSound = () => {}; void round(); return () => { off = true; clearTimeout(t); stopSound(); try { navigator.vibrate?.(0); } catch { /* no vibration */ } };
}

export function Ringing({ call, onAnswer, onStop }: { call: Call; onAnswer: () => void; onStop: () => void }) {
  const yes = useRef<HTMLButtonElement>(null);
  useEffect(() => { const stop = tune(); yes.current?.focus(); const t = setTimeout(stop, 5 * 60_000); return () => { clearTimeout(t); stop(); }; }, [call.id]);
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
