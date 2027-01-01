// The light in the middle of TEMPO. It rests, listens, thinks and speaks, each with its own movement.
import { useEffect, useRef } from 'react';
export type Mood = 'rest' | 'listen' | 'think' | 'speak';
export function Orb({ mood, pulse }: { mood: Mood; pulse: { current: number } }) {
  const ref = useRef<HTMLCanvasElement>(null); const m = useRef(mood); m.current = mood;
  useEffect(() => {
    const c = ref.current!; const g = c.getContext('2d')!; const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let raf = 0; let t = 0; let last = performance.now(); let e = 0; let spin = 0; const size = () => { const r = c.getBoundingClientRect(); const d = Math.min(2, devicePixelRatio || 1); c.width = Math.max(1, r.width * d); c.height = Math.max(1, r.height * d); };
    size(); const ro = new ResizeObserver(() => { size(); if (still) draw(); }); ro.observe(c);
    const dots = Array.from({ length: 90 }, (_, i) => ({ a: (i * 2.39996) % 6.283, r: 0.62 + ((i * 37) % 38) / 100, s: 0.06 + ((i * 13) % 10) / 90, z: ((i * 7) % 10) / 10 }));
    function arc(R: number, a: number, len: number, w: number, col: string) { g.beginPath(); g.arc(0, 0, R, a, a + len); g.lineWidth = w; g.strokeStyle = col; g.stroke(); }
    function draw() {
      const W = c.width; const S = W / 2; const mo = m.current; g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, W, c.height); g.translate(S, c.height / 2); g.lineCap = 'round';
      const R = S * 0.6; const k = 1 + e * 0.07; const warm = mo === 'listen' ? '92,225,255' : '90,140,255';
      const glow = g.createRadialGradient(0, 0, R * 0.2, 0, 0, S); glow.addColorStop(0, `rgba(37,99,255,${0.42 + e * 0.3})`); glow.addColorStop(0.55, `rgba(20,60,200,${0.16 + e * 0.14})`); glow.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = glow; g.beginPath(); g.arc(0, 0, S, 0, 7); g.fill();
      for (const d of dots) { const a = d.a + t * d.s * (d.z > 0.5 ? 1 : -1); const r = S * d.r * (1 + e * 0.05 * Math.sin(a * 3 + t * 3)); g.fillStyle = `rgba(160,200,255,${0.16 + d.z * 0.5})`; g.beginPath(); g.arc(Math.cos(a) * r, Math.sin(a) * r, W * (0.0016 + d.z * 0.0026), 0, 7); g.fill(); }
      const core = g.createRadialGradient(-R * 0.25, -R * 0.35, R * 0.05, 0, 0, R * 0.8); core.addColorStop(0, '#16309A'); core.addColorStop(0.6, '#081250'); core.addColorStop(1, '#030722'); g.fillStyle = core; g.beginPath(); g.arc(0, 0, R * 0.78 * k, 0, 7); g.fill();
      // The voice line: a soft ring that bends with sound.
      for (let n = 0; n < 3; n++) { g.beginPath(); for (let i = 0; i <= 120; i++) { const a = (i / 120) * Math.PI * 2; const r = R * 0.86 * k + Math.sin(a * (3 + n) + t * (1.6 + n * 0.5)) * R * (0.012 + e * 0.085) + Math.sin(a * (7 - n) - t * 2.2) * R * e * 0.035; const x = Math.cos(a) * r; const y = Math.sin(a) * r; i ? g.lineTo(x, y) : g.moveTo(x, y); } g.closePath(); g.lineWidth = W * (n ? 0.0022 : 0.0052); g.strokeStyle = `rgba(${warm},${n ? 0.35 : 0.95})`; g.shadowColor = `rgba(${warm},.9)`; g.shadowBlur = n ? 0 : W * 0.03; g.stroke(); } g.shadowBlur = 0;
      arc(R * 1.07, spin, 1.5, W * 0.004, 'rgba(120,160,255,.75)'); arc(R * 1.07, spin + 2.3, 0.7, W * 0.004, 'rgba(120,160,255,.45)'); arc(R * 1.07, spin + 3.6, 1.9, W * 0.0018, 'rgba(120,160,255,.35)');
      arc(R * 1.2, -spin * 0.7, 0.9, W * 0.0026, 'rgba(92,225,255,.6)'); arc(R * 1.2, -spin * 0.7 + 2, 2.4, W * 0.0014, 'rgba(120,160,255,.28)'); arc(R * 1.2, -spin * 0.7 + 5, 0.4, W * 0.006, 'rgba(92,225,255,.5)');
      for (let i = 0; i < 72; i++) { const a = (i / 72) * 6.2832 + spin * 0.15; const on = i % 6 === 0; g.strokeStyle = `rgba(140,175,255,${on ? 0.5 : 0.2})`; g.lineWidth = W * 0.0016; g.beginPath(); g.moveTo(Math.cos(a) * R * 1.32, Math.sin(a) * R * 1.32); g.lineTo(Math.cos(a) * R * (on ? 1.38 : 1.35), Math.sin(a) * R * (on ? 1.38 : 1.35)); g.stroke(); }
    }
    const loop = (n: number) => {
      const dt = Math.min(0.05, (n - last) / 1000); last = n; const mo = m.current; pulse.current *= Math.pow(0.05, dt);
      const want = mo === 'listen' ? 0.22 + pulse.current * 0.8 : mo === 'speak' ? 0.35 + 0.35 * Math.abs(Math.sin(t * 5.1) * Math.sin(t * 2.3)) : mo === 'think' ? 0.25 : 0.05 + 0.04 * Math.sin(t * 1.2);
      e += (want - e) * Math.min(1, dt * 9); t += dt; spin += dt * (mo === 'think' ? 3.2 : mo === 'rest' ? 0.3 : 0.9); draw(); raf = requestAnimationFrame(loop);
    };
    if (still) draw(); else raf = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); };
  }, [pulse]);
  return <canvas ref={ref} aria-hidden="true" />;
}
