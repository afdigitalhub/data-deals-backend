import { useEffect, useRef, useState } from 'react';
import { startLightning } from './sky';

const KEY = 'welcome_seen';
/** Shown once per visit, never when the visitor prefers less movement, and a tap skips it. */
export function shouldWelcome() {
  try { return !matchMedia('(prefers-reduced-motion: reduce)').matches && !sessionStorage.getItem(KEY) && !location.hash; } catch { return false; }
}

export function Welcome({ onDone }: { onDone: () => void }) {
  const bolt = useRef<HTMLCanvasElement>(null); const dust = useRef<HTMLCanvasElement>(null); const words = useRef<HTMLDivElement>(null);
  const [pct, setPct] = useState(0); const [formed, setFormed] = useState(false); const [out, setOut] = useState(false);
  const done = useRef(onDone); done.current = onDone;
  useEffect(() => {
    try { sessionStorage.setItem(KEY, '1'); } catch { /* private mode */ }
    document.documentElement.classList.add('is-welcome');
    const stopBolt = bolt.current ? startLightning(bolt.current) : null;
    let raf = 0; let dead = false; const t0 = performance.now();
    // What we are really waiting for: the font and his photo. The bar reaches 100 only when both are in.
    let loaded = 0; const need = 2; const tick = () => { loaded++; };
    (document.fonts?.ready || Promise.resolve()).then(tick, tick);
    const img = new Image(); img.onload = tick; img.onerror = tick; img.src = '/img/adonle.webp';
    const giveUp = setTimeout(() => { loaded = need; }, 5000);

    const c = dust.current!; const g = c.getContext('2d')!; const d = Math.min(2, devicePixelRatio || 1);
    c.width = innerWidth * d; c.height = innerHeight * d;
    type Dot = { x: number; y: number; sx: number; sy: number; b: boolean; k: number };
    let dots: Dot[] = [];
    const form = () => {
      const box = words.current; if (!box) return;
      const o = document.createElement('canvas'); o.width = c.width; o.height = c.height; const og = o.getContext('2d', { willReadFrequently: true })!;
      og.textAlign = 'center'; og.textBaseline = 'middle';
      box.querySelectorAll<HTMLElement>('b').forEach((el, i) => { const r = el.getBoundingClientRect(); og.font = `800 ${parseFloat(getComputedStyle(el).fontSize) * d}px Inter, sans-serif`; og.fillStyle = i ? '#00f' : '#f00'; og.letterSpacing = `${-0.03 * parseFloat(getComputedStyle(el).fontSize) * d}px`; og.fillText(el.textContent || '', (r.left + r.width / 2) * d, (r.top + r.height / 2) * d); });
      const px = og.getImageData(0, 0, o.width, o.height).data; const step = Math.max(3, Math.round(2.4 * d));
      for (let y = 0; y < o.height; y += step) for (let x = 0; x < o.width; x += step) { const i = (y * o.width + x) * 4; if (px[i + 3] > 130) { const a = Math.random() * 6.28; const q = (0.25 + Math.random()) * Math.min(o.width, 900 * d) * 0.42; dots.push({ x, y, sx: x + Math.cos(a) * q, sy: y + Math.sin(a) * q * 0.55, b: px[i + 2] > 130, k: Math.random() * 0.3 }); } }
    };
    (document.fonts?.ready || Promise.resolve()).then(() => { if (!dead) form(); });
    const MIN = 2300; let shown = 0; let leaving = false;
    const leave = () => { if (leaving) return; leaving = true; setOut(true); setTimeout(() => done.current(), 620); };
    const loop = () => {
      const t = performance.now() - t0;
      const target = Math.min((t / MIN) * 100, loaded >= need ? 100 : 86);
      shown += (target - shown) * 0.16; if (target === 100 && shown > 99.2) shown = 100;
      setPct(Math.round(shown));
      const k0 = Math.min(1, Math.max(0, (t - 250) / 950));
      if (k0 < 1 || dots.length) {
        g.clearRect(0, 0, c.width, c.height);
        if (k0 < 1) for (const p of dots) { const k = Math.min(1, Math.max(0, (k0 - p.k) / (1 - p.k))); const e = 1 - Math.pow(1 - k, 3); g.globalAlpha = Math.min(1, k0 * 3) * (0.35 + 0.65 * e); g.fillStyle = p.b ? '#2D6BFF' : '#FFFFFF'; g.fillRect(p.sx + (p.x - p.sx) * e, p.sy + (p.y - p.sy) * e, 1.5 * d, 1.5 * d); } else { dots = []; setFormed(true); }
      }
      if (shown >= 100) { setTimeout(leave, 260); return; }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    const safety = setTimeout(leave, 7000);
    return () => { dead = true; cancelAnimationFrame(raf); clearTimeout(giveUp); clearTimeout(safety); stopBolt?.(); document.documentElement.classList.remove('is-welcome'); };
  }, []);
  return (
    <div className={`welcome ${out ? 'out' : ''}`} role="status" aria-label="Loading the website" onClick={() => { setOut(true); setTimeout(() => done.current(), 420); }}>
      <canvas ref={bolt} className="welcome-bolt" aria-hidden="true" />
      <canvas ref={dust} className="welcome-dust" aria-hidden="true" />
      <div className={`welcome-in ${formed ? 'on' : ''}`} ref={words}>
        <b>Welcome To My</b><b className="blue">Portfolio Website</b>
        <span className="welcome-bar"><span><em>Loading</em><em>{pct}%</em></span><i><i style={{ transform: `scaleX(${pct / 100})` }} /></i></span>
      </div>
    </div>
  );
}
