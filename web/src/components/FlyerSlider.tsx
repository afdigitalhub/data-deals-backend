import { useEffect, useRef, useState } from 'react';
import { useApp } from '../lib/app-state';
import { Link } from '../lib/router';

const INTERVAL = 5000;

/** Pictures / flyers the owner adds in Admin → Site & brand → Home page. Renders nothing when there are none. */
export function FlyerSlider({ className = '' }: { className?: string }) {
  const { config } = useApp();
  const items = config?.homepage?.flyers ?? [];
  const [idx, setIdx] = useState(0);
  const [paused, setPaused] = useState(false);
  const track = useRef<HTMLDivElement>(null);
  const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const goTo = (i: number) => { const el = track.current; if (el) el.scrollTo({ left: el.clientWidth * i, behavior: reduced ? 'auto' : 'smooth' }); };
  useEffect(() => {
    const el = track.current;
    if (!el) return;
    const on = () => setIdx(Math.round(el.scrollLeft / Math.max(1, el.clientWidth)));
    el.addEventListener('scroll', on, { passive: true });
    return () => el.removeEventListener('scroll', on);
  }, [items.length]);
  useEffect(() => {
    if (items.length < 2 || paused || reduced) return;
    const t = setTimeout(() => { if (document.visibilityState === 'visible') goTo((idx + 1) % items.length); }, INTERVAL);
    return () => clearTimeout(t);
  }, [idx, paused, items.length]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!items.length) return null;
  return (
    <div className={`flyer-slider ${className}`} onPointerEnter={(e) => e.pointerType === 'mouse' && setPaused(true)} onPointerLeave={() => setPaused(false)}
      onTouchStart={() => setPaused(true)} onTouchEnd={() => setTimeout(() => setPaused(false), 2500)}>
      <div className="flyer-track" ref={track}>
        {items.map((f, i) => {
          const img = <img src={f.imageUrl} alt="" loading={i === 0 ? 'eager' : 'lazy'} decoding="async" />;
          return f.link
            ? (f.link.startsWith('/') ? <Link key={i} to={f.link} className="flyer-slide">{img}</Link> : <a key={i} href={f.link} className="flyer-slide" rel="noopener noreferrer" target="_blank">{img}</a>)
            : <div key={i} className="flyer-slide">{img}</div>;
        })}
      </div>
      {items.length > 1 && <div className="flyer-dots">{items.map((_, i) => <button key={i} type="button" className={i === idx ? 'on' : ''} onClick={() => goTo(i)} aria-label={`Picture ${i + 1}`} />)}</div>}
    </div>
  );
}
