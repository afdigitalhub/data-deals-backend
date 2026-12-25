import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../lib/app-state';
import { useDelivery } from '../lib/delivery';
import { NetText } from './ui';

const NET: Record<string, string> = { MTN: 'MTN', AT: 'AirtelTigo', TELECEL: 'Telecel' };
const SPEED_PX_S = 40;

/** Small gold signal-bars mark between messages (decorative). */
const Mark = () => (
  <svg className="mq-mark" viewBox="0 0 14 14" aria-hidden="true" focusable="false">
    <rect x="1" y="8" width="2.6" height="5" rx="1" /><rect x="5.7" y="5" width="2.6" height="8" rx="1" /><rect x="10.4" y="1" width="2.6" height="12" rx="1" />
  </svg>
);

/**
 * Moving words strip. Messages come from Admin → Site & brand. Live facts (e.g. "MTN arriving in under 5 minutes")
 * are added only when the live delivery card has real recent deliveries behind it, never invented.
 * Seamless loop: the track holds the list twice and moves by exactly half its width at a constant speed.
 * Reduced motion: a still, wrapped row. Hover or touch pauses it.
 */
export function Marquee({ lead }: { lead?: string | null }) {
  const { config } = useApp();
  const delivery = useDelivery();
  const m = config?.marquee;
  const items = useMemo(() => {
    if (!m?.enabled) return [];
    const live: string[] = [];
    if (m.liveFacts && delivery?.enabled) {
      for (const n of ['MTN', 'AT', 'TELECEL']) {
        const d = delivery.networks[n];
        if (d && d.source === 'recent' && d.state === 'normal') live.push(`${NET[n]} arriving in under ${d.minutes} minutes`);
      }
    }
    return [...(lead ? [lead] : []), ...live, ...m.items].filter((t) => t && (config?.spinOn !== false || !/spin/i.test(t)));
  }, [m, delivery, lead, config?.spinOn]);
  const reduced = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const half = useRef<HTMLDivElement>(null);
  const [dur, setDur] = useState<number | null>(null);
  const [paused, setPaused] = useState(false);
  useLayoutEffect(() => {
    if (!half.current || reduced) return;
    const measure = () => { const w = half.current?.getBoundingClientRect().width || 0; if (w) setDur(Math.max(12, w / SPEED_PX_S)); };
    measure();
    if (document.fonts?.ready) document.fonts.ready.then(measure).catch(() => {});
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [items, reduced]);
  useEffect(() => { if (!paused) return; const t = setTimeout(() => setPaused(false), 4000); return () => clearTimeout(t); }, [paused]);
  if (!items.length) return null;
  const row = (hidden: boolean) => (
    <div className="mq-half" ref={hidden ? undefined : half} aria-hidden={hidden || undefined}>
      {items.map((t, i) => <span key={i} className="mq-item"><Mark /><span className="mq-t"><NetText tone="dark">{t}</NetText></span></span>)}
    </div>
  );
  return (
    <section className={`mq ${reduced ? 'is-still' : ''} ${paused ? 'is-paused' : ''}`} aria-label="What you get with RICHIE’S DATA CENTER"
      onTouchStart={() => setPaused(true)}>
      {reduced ? (
        <ul className="mq-still">{items.map((t, i) => <li key={i}><Mark /><span className="mq-t"><NetText tone="dark">{t}</NetText></span></li>)}</ul>
      ) : (
        <div className="mq-track" style={dur ? { animationDuration: `${dur}s` } : undefined}>
          {row(false)}{row(true)}
        </div>
      )}
    </section>
  );
}
