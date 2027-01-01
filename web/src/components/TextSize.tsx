import { useEffect, useState } from 'react';

const KEY = 'aig-text-size';
const SIZES = [90, 100, 110, 120];
const css = (n: string) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(n)) || 0;
/** The size used right now: this visitor's own choice, or the one the owner set for the whole website. */
export const textZoom = () => css('--ts') || css('--site-ts') || 1;
const normal = () => Math.round((css('--site-ts') || 1) * 100);
const current = () => { const n = Math.round(textZoom() * 100); return SIZES.includes(n) ? n : 100; };

/** Smaller or bigger words on every page. The choice is remembered on this phone. */
export function TextSize({ className = '' }: { className?: string }) {
  const [size, setSize] = useState(100);
  useEffect(() => { const f = () => setSize(current()); f(); window.addEventListener('text-size', f); return () => window.removeEventListener('text-size', f); }, []);
  const go = (n: number) => {
    const root = document.documentElement; const own = n !== normal(); if (!own) root.style.removeProperty('--ts'); else root.style.setProperty('--ts', String(n / 100));
    try { if (own) localStorage.setItem(KEY, String(n)); else localStorage.removeItem(KEY); } catch { /* private mode: the choice just lasts for this visit */ }
    window.dispatchEvent(new Event('text-size')); window.dispatchEvent(new Event('resize'));
  };
  const at = SIZES.indexOf(size);
  return (
    <div className={`tsize ${className}`} role="group" aria-label="Text size">
      <span className="tsize-l">Text size</span>
      <button type="button" aria-label="Smaller text" disabled={at <= 0} onClick={() => go(SIZES[at - 1]!)}><i style={{ fontSize: '.86rem' }}>A</i>−</button>
      <button type="button" className="tsize-now" aria-label={`Text size ${size}%. Tap to go back to normal`} onClick={() => go(normal())}>{size}%</button>
      <button type="button" aria-label="Bigger text" disabled={at >= SIZES.length - 1} onClick={() => go(SIZES[at + 1]!)}><i style={{ fontSize: '1.15rem' }}>A</i>+</button>
    </div>
  );
}
