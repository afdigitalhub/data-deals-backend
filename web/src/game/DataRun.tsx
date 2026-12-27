import { useCallback, useEffect, useRef, useState } from 'react';
import { safeStorage } from '../lib/api';
import { IcArrow } from '../components/icons';
import { LEVELS, LIVES, move, newRun, step, type Run } from './run';
import { SIZE, draw, laneX } from './draw';

const BEST = 'aig-run-best';
/** The game itself. `onFinish` is called each time a level is finished (0 is the first). */
export function DataRun({ onFinish, prize = false }: { onFinish?: (level: number) => void; prize?: boolean }) {
  const cv = useRef<HTMLCanvasElement>(null); const run = useRef<Run>(newRun(0)); const pops = useRef<{ x: number; at: number }[]>([]); const time = useRef(0); const live = useRef(false);
  const [ui, setUi] = useState({ coins: 0, hits: 0 }); const [stage, setStage] = useState<'start' | 'run' | 'paused' | 'won' | 'caught'>('start'); const [best, setBest] = useState(() => Number(safeStorage().get(BEST) || 0));
  const done = useRef(onFinish); done.current = onFinish; const calm = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const paint = useCallback(() => {
    const c = cv.current, g = c?.getContext('2d'); if (!c || !g) return; const r = Math.min(3, Math.max(1, (c.clientWidth / SIZE.w) * (window.devicePixelRatio || 1))); const w = Math.round(SIZE.w * r), h = Math.round(SIZE.h * r); if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    g.setTransform(r, 0, 0, r, 0, 0); draw(g, run.current, time.current, calm, pops.current);
  }, [calm]);
  useEffect(() => { paint(); window.addEventListener('resize', paint); return () => window.removeEventListener('resize', paint); }, [paint]);
  useEffect(() => {
    live.current = stage === 'run'; if (stage !== 'run') { paint(); return; } let raf = 0, last = performance.now(), left = 0;
    const loop = (now: number) => {
      left += Math.min(0.1, (now - last) / 1000); last = now; const r = run.current;
      while (left >= 1 / 60 && r.state === 'run') {
        left -= 1 / 60; time.current += 1 / 60; step(r, 1 / 60);
        if (r.event === 'coin') { pops.current = [...pops.current.slice(-3), { x: laneX(r.x), at: time.current }]; setUi({ coins: r.coins, hits: r.hits }); } else if (r.event === 'hit') { setUi({ coins: r.coins, hits: r.hits }); try { navigator.vibrate?.(60); } catch { /* not on this phone */ } }
      }
      paint();
      if (r.state !== 'run') { if (r.total > Number(safeStorage().get(BEST) || 0)) { safeStorage().set(BEST, String(r.total)); setBest(r.total); } setStage(r.state); if (r.state === 'won') done.current?.(r.level); return; }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop); const hide = () => { if (document.hidden) setStage('paused'); }; document.addEventListener('visibilitychange', hide);
    return () => { cancelAnimationFrame(raf); document.removeEventListener('visibilitychange', hide); };
  }, [stage, paint]);
  const go = (by: -1 | 1) => { if (live.current) move(run.current, by); };
  useEffect(() => { const k = (e: KeyboardEvent) => { if (!live.current) return; if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); go(e.key === 'ArrowLeft' ? -1 : 1); } else if (e.key === 'Escape' || e.key === 'p') setStage('paused'); }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, []);
  // Swipe for one lane, or tap the side to move to. A long swipe moves again.
  const from = useRef<{ x: number; moved: boolean } | null>(null);
  const start = (level: number, total: number) => { run.current = newRun(level, total); pops.current = []; setUi({ coins: 0, hits: 0 }); setStage('run'); };
  const r = run.current, lv = LEVELS[r.level]!, last = r.level === LEVELS.length - 1;
  return (
    <div className="drun">
      <div className="drun-hud"><span><b>Level {r.level + 1}</b> {lv.name}</span><span className="drun-coins" aria-label={`${ui.coins} of ${lv.coins} coins`}><i aria-hidden="true" /><b>{ui.coins}</b>/{lv.coins}</span>
        <span className="drun-lives" aria-label={`${LIVES - ui.hits} chances left`}>{Array.from({ length: LIVES }, (_, i) => <i key={i} className={i < LIVES - ui.hits ? 'on' : ''} />)}</span></div>
      <div className="drun-bar" aria-hidden="true"><i style={{ width: `${Math.min(100, (ui.coins / lv.coins) * 100)}%` }} /></div>
      <div className="drun-view">
        <canvas ref={cv} role="img" aria-label="Data Run: a runner on a road with coins and things to dodge" style={{ touchAction: stage === 'run' ? 'none' : 'auto' }}
          onPointerDown={(e) => { if (!live.current) return; from.current = { x: e.clientX, moved: false }; e.currentTarget.setPointerCapture(e.pointerId); }}
          onPointerMove={(e) => { const f = from.current; if (!f) return; const by = e.clientX - f.x; if (Math.abs(by) > 34) { go(by < 0 ? -1 : 1); f.x = e.clientX; f.moved = true; } }}
          onPointerUp={(e) => { const f = from.current; from.current = null; if (!f || f.moved) return; const b = e.currentTarget.getBoundingClientRect(); go(e.clientX - b.left < b.width / 2 ? -1 : 1); }} onPointerCancel={() => { from.current = null; }} />
        {stage !== 'run' && <div className="drun-over" role="status">
          {stage === 'start' && <><b>Data Run</b><p>The bull is after you. Swipe left or right, dodge everything on the road and collect the coins.</p><button type="button" className="btn btn-yellow btn-lg" onClick={() => start(0, 0)}>Start running</button></>}
          {stage === 'paused' && <><b>Paused</b><button type="button" className="btn btn-yellow btn-lg" onClick={() => setStage('run')}>Continue</button></>}
          {stage === 'caught' && <><b>The bull caught you</b><p>You had {ui.coins} of {lv.coins} coins. Run it again, there is no limit.</p><button type="button" className="btn btn-yellow btn-lg" onClick={() => start(r.level, r.total - r.coins)}>Try again</button></>}
          {stage === 'won' && <><b>{last ? 'You reached Accra!' : `Level ${r.level + 1} finished`}</b><p>{r.total} coins so far.{prize && r.level === 0 ? ' Your prize is opening below.' : ''}</p>{last ? <button type="button" className="btn btn-yellow btn-lg" onClick={() => start(0, 0)}>Play from the start</button> : <button type="button" className="btn btn-yellow btn-lg" onClick={() => start(r.level + 1, r.total)}>Run to {LEVELS[r.level + 1]!.name}</button>}</>}
        </div>}
      </div>
      <div className="drun-keys"><button type="button" aria-label="Move left" disabled={stage !== 'run'} onPointerDown={() => go(-1)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(-1); } }}><IcArrow width={24} height={24} style={{ transform: 'rotate(180deg)' }} /></button>
        {stage === 'run' ? <button type="button" className="drun-pause" onClick={() => setStage('paused')}>Pause</button> : <span>Best: {best} coins</span>}
        <button type="button" aria-label="Move right" disabled={stage !== 'run'} onPointerDown={() => go(1)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(1); } }}><IcArrow width={24} height={24} /></button></div>
    </div>
  );
}
export default DataRun;
