// Shows TEMPO's robot. On a phone or browser that cannot draw in 3D, the light shows instead.
import { useEffect, useRef, useState } from 'react';
import { Orb } from './orb';
import type { Mood, RobotHandle } from './robot3d';
export type { Mood } from './robot3d';
export function Robot({ mood, pulse, wave = 0 }: { mood: Mood; pulse: { current: number }; wave?: number }) {
  const box = useRef<HTMLSpanElement>(null); const bot = useRef<RobotHandle | null>(null); const now = useRef(mood); now.current = mood; const [flat, setFlat] = useState(false);
  useEffect(() => {
    let off = false; const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    import('./robot3d').then(async (m) => { if (off || !box.current) return; const r = await m.startRobot(box.current, pulse, still); if (off || !box.current) { r.stop(); return; } bot.current = r; r.mood(now.current); box.current.classList.add('on'); }).catch(() => { if (!off) setFlat(true); });
    return () => { off = true; bot.current?.stop(); bot.current = null; };
  }, [pulse]);
  useEffect(() => { bot.current?.mood(mood); }, [mood]); useEffect(() => { if (wave) bot.current?.wave(); }, [wave]);
  return flat ? <Orb mood={mood} pulse={pulse} /> : <span ref={box} className="tp-bot" aria-hidden="true" />;
}
