import { useEffect, type RefObject } from 'react';

/** True when the visitor has asked their phone or computer for less movement. */
export const calm = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Shows each [data-rise] block as it comes into view. Anything already on screen shows straight away. */
export function useRise(root: RefObject<HTMLElement | null>, ready: boolean, key = '') {
  useEffect(() => {
    const el = root.current;
    if (!el || !ready) return;
    const items = [...el.querySelectorAll<HTMLElement>('[data-rise]:not(.up)')];
    if (calm() || !('IntersectionObserver' in window)) { items.forEach((x) => x.classList.add('up')); return; }
    const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting || e.boundingClientRect.top < 0) { e.target.classList.add('up'); io.unobserve(e.target); } }), { rootMargin: '0px 0px -7% 0px' });
    items.forEach((x) => io.observe(x));
    return () => io.disconnect();
  }, [root, ready, key]);
}

/** Cards lean towards the mouse and a light follows it. One listener for the whole page; touch screens skip it. */
export function useTilt(root: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = root.current;
    if (!el || calm() || !matchMedia('(hover: hover) and (pointer: fine)').matches) return;
    let last: HTMLElement | null = null; let raf = 0;
    const reset = (x: HTMLElement) => { x.style.setProperty('--rx', '0deg'); x.style.setProperty('--ry', '0deg'); };
    const on = (e: PointerEvent) => {
      const card = (e.target as Element).closest<HTMLElement>('[data-tilt]');
      if (last && last !== card) reset(last);
      last = card;
      if (!card || raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const r = card.getBoundingClientRect();
        const x = (e.clientX - r.left) / r.width; const y = (e.clientY - r.top) / r.height; const max = Number(card.dataset.tilt) || 6;
        card.style.setProperty('--mx', `${x * 100}%`); card.style.setProperty('--my', `${y * 100}%`);
        card.style.setProperty('--ry', `${(x - 0.5) * max * 2}deg`); card.style.setProperty('--rx', `${(0.5 - y) * max * 2}deg`);
      });
    };
    const out = () => { if (last) reset(last); last = null; };
    el.addEventListener('pointermove', on); el.addEventListener('pointerleave', out);
    return () => { el.removeEventListener('pointermove', on); el.removeEventListener('pointerleave', out); cancelAnimationFrame(raf); };
  }, [root]);
}
