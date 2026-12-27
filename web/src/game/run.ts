// Data Run: the rules of the game, without any drawing, so they can be checked on their own.
export type Thing = { kind: 'coin' | 'hole' | 'cone' | 'goat' | 'bus'; lane: number; d: number; got?: boolean };
export interface Level { name: string; coins: number; speed: number; gap: number; busy: number }
export const LEVELS: Level[] = [
  { name: 'Wa', coins: 35, speed: 15, gap: 19, busy: 0.3 },
  { name: 'Kumasi', coins: 55, speed: 19, gap: 21, busy: 0.5 },
  { name: 'Accra', coins: 80, speed: 23, gap: 23, busy: 0.65 },
];
export const LIVES = 3, FAR = 85;
export interface Run { level: number; x: number; lane: number; coins: number; total: number; hits: number; safe: number; dist: number; next: number; free: number; rows: number; things: Thing[]; state: 'run' | 'won' | 'caught'; event: null | 'coin' | 'hit' }
export const newRun = (level: number, total = 0): Run => ({ level, x: 1, lane: 1, coins: 0, total, hits: 0, safe: 0, dist: 0, next: 34, free: 1, rows: 0, things: [], state: 'run', event: null });
export const move = (r: Run, by: -1 | 1) => { if (r.state === 'run') r.lane = Math.max(0, Math.min(2, r.lane + by)); };

const BLOCK: Thing['kind'][] = ['hole', 'cone', 'goat', 'bus'];
/** One row: one or two lanes are blocked, never all three, and a line of coins leads through the open lane. */
function row(r: Run, at: number, rnd: () => number) {
  // Every sixth row is a short rest: only coins.
  if (++r.rows % 6 === 0) { const lane = Math.floor(rnd() * 3); for (let i = -2; i <= 2; i++) r.things.push({ kind: 'coin', lane, d: at + i * 3 }); r.free = lane; return; }
  const lv = LEVELS[r.level]!; const open = Math.floor(rnd() * 3); const others = [0, 1, 2].filter((l) => l !== open); const two = rnd() < lv.busy;
  const block = two ? others : [others[Math.floor(rnd() * 2)]!];
  for (const lane of block) r.things.push({ kind: BLOCK[Math.floor(rnd() * BLOCK.length)]!, lane, d: at });
  for (let i = -1; i <= 1; i++) r.things.push({ kind: 'coin', lane: open, d: at + i * 3.2 });
  r.free = open;
}
export function step(r: Run, dt: number, rnd: () => number = Math.random) {
  r.event = null; if (r.state !== 'run') return r; const lv = LEVELS[r.level]!;
  r.x += Math.sign(r.lane - r.x) * Math.min(Math.abs(r.lane - r.x), dt * 8.5);
  const go = lv.speed * Math.min(1, 0.72 + r.dist / 420) * dt; // starts gently, full speed after a few seconds
  r.dist += go; r.safe = Math.max(0, r.safe - dt); r.next -= go;
  while (r.next < FAR) { row(r, Math.max(r.next, 24), rnd); r.next += lv.gap; }
  for (const t of r.things) {
    const was = t.d; t.d -= go; if (t.got || Math.abs(t.lane - r.x) > 0.5) continue;
    if (t.kind === 'coin') { if (was > -0.8 && t.d < 0.8) { t.got = true; r.coins++; r.total++; r.event = 'coin'; } }
    else if (was > -0.5 && t.d < 0.7 && r.safe <= 0) { t.got = true; r.hits++; r.safe = 1.3; r.event = 'hit'; if (r.hits >= LIVES) { r.state = 'caught'; return r; } }
  }
  r.things = r.things.filter((t) => t.d > -6 && !(t.got && t.kind === 'coin'));
  if (r.coins >= lv.coins) r.state = 'won';
  return r;
}
