// Floating "Join our channel" WhatsApp button on every page, with a small speech bubble that greets people when they arrive.
import { useEffect, useRef, useState } from 'react';
import { useLocation } from '../lib/router';
import { useApp } from '../lib/app-state';
import { safeStorage } from '../lib/api';
import { IcWhatsApp } from './icons';
import { useStoreBrand } from '../lib/storebrand';

const KEY = 'aig-channel-joined';
const POS_KEY = 'aig-channel-pos';
const suppress = { current: false };

// A store page (or the receipt of a store order) shows the store owner's own WhatsApp group, never the AIG Data one.
let override: string | null | undefined;
const listeners = new Set<() => void>();
/** Call from a page: pass the store's group link (or '' for none) while it is shown. Cleared when the page goes. */
export function useChannelOverride(url: string | null | undefined) {
  useEffect(() => {
    if (url === undefined) return;
    override = url || '';
    listeners.forEach((f) => f());
    return () => { override = undefined; listeners.forEach((f) => f()); };
  }, [url]);
}

/** On store pages the owner's own group is passed in as `url`; the shop's own channel is never shown there. */
export function ChannelFab({ url: own }: { url?: string | null } = {}) {
  const { config, agent } = useApp();
  const { path, search } = useLocation();
  const [ov, setOv] = useState(override);
  useEffect(() => { const f = () => setOv(override); listeners.add(f); return () => { listeners.delete(f); }; }, []);
  // Service pages opened from a store link (AFA, result checkers, MashUp, track) carry ?store=slug and count as store pages.
  const brand = useStoreBrand();
  const onStore = path.startsWith('/store/') || !!search.get('store') || !!brand;
  // Resellers never see the AIG Data group, on their dashboard or anywhere else.
  const url = own !== undefined ? own : ov !== undefined ? (ov || null) : brand ? (brand.group || null) : onStore || agent?.isSubAgent ? null : config?.business?.whatsappChannel;
  const [seen, setSeen] = useState(() => !!safeStorage().get(KEY));
  // On the home page it comes for 12 seconds, goes away for 25, and comes back, so it is seen but never sits in the way.
  const home = path === '/'; const [show, setShow] = useState(false);
  useEffect(() => { if (!home) return; let t = 0; const turn = (on: boolean, wait: number) => { t = window.setTimeout(() => { setShow(on); turn(!on, on ? 12_000 : 25_000); }, wait); }; turn(true, 3_000); return () => { window.clearTimeout(t); setShow(false); }; }, [home]);
  // Hold the button and move it anywhere on the screen; it remembers where it was left.
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(() => { try { const v = JSON.parse(safeStorage().get(POS_KEY) || 'null'); return v && Number.isFinite(v.x) && Number.isFinite(v.y) ? v : null; } catch { return null; } });
  const drag = useRef<{ sx: number; sy: number; ox: number; oy: number; moved: boolean } | null>(null);
  const clamp = (x: number, y: number) => { const w = box.current?.offsetWidth ?? 60, h = box.current?.offsetHeight ?? 60; // Never under the bottom menu bar or the top header: a spot saved there would hide the button.
    const low = (document.querySelector('.bottom-nav') as HTMLElement | null)?.offsetHeight ?? 0; return { x: Math.max(4, Math.min(window.innerWidth - w - 4, x)), y: Math.max(64, Math.min(window.innerHeight - h - (low ? low + 10 : 4), y)) }; };
  useEffect(() => { const f = () => setPos((p) => (p ? clamp(p.x, p.y) : p)); f(); const t = window.setTimeout(f, 1500); window.addEventListener('resize', f); return () => { window.clearTimeout(t); window.removeEventListener('resize', f); }; }, []);
  // Only on store and order pages, so it does not cover the buy box. The home page has a card for it and every page has the link at the bottom.
  if (!url || (home ? !show : !(path.startsWith('/store/') || path.startsWith('/order/')))) return null;
  const down = (e: React.PointerEvent) => {
    const r = box.current?.getBoundingClientRect(); if (!r) return;
    const d = { sx: e.clientX, sy: e.clientY, ox: r.left, oy: r.top, moved: false };
    drag.current = d;
    // Window listeners, so a fast finger or mouse never loses the button.
    const mv = (ev: PointerEvent) => {
      if (!d.moved && Math.hypot(ev.clientX - d.sx, ev.clientY - d.sy) < 8) return;
      d.moved = true;
      setPos(clamp(d.ox + ev.clientX - d.sx, d.oy + ev.clientY - d.sy));
    };
    const end = () => {
      window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end);
      drag.current = null;
      if (d.moved) { suppress.current = true; window.setTimeout(() => { suppress.current = false; }, 400); setPos((p) => { if (p) safeStorage().set(POS_KEY, JSON.stringify(p)); return p; }); }
    };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end);
  };
  const onRight = (!pos && !home) || (!!pos && pos.x + (box.current?.offsetWidth ?? 60) / 2 > window.innerWidth / 2);
  const label = ov || (brand && brand.group) ? 'Join our WhatsApp group' : home ? 'Join our channel' : 'Join our WhatsApp channel';
  return (
    <div ref={box} className={`chan-fab chan-drag${home ? ' is-home' : ''}${onRight ? ' on-right' : ''}${pos ? ' placed' : ''}`} style={pos ? { left: pos.x, top: pos.y, right: 'auto', bottom: 'auto' } : undefined}
      onPointerDown={down}>
      <a href={url} target="_blank" rel="noopener noreferrer" className="chan-btn" aria-label={label} draggable={false}
        onClick={(e) => { if (suppress.current) { e.preventDefault(); return; } safeStorage().set(KEY, '1'); setSeen(true); }}>
        <IcWhatsApp width={30} height={30} />
        {!seen && <i className="chan-dot" aria-hidden="true">!</i>}
      </a>
      <span className="chan-pill" aria-hidden="true">{label}</span>
    </div>
  );
}
