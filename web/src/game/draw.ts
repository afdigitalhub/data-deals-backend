// Data Run: the picture. A road in perspective seen from behind the runner, drawn fresh on every frame.
import type { Run, Thing } from './run';

const W = 360, H = 480, HY = 168, PY = 404, F = 11, LANE = 84;
const TOWN = [
  { sky: ['#8FD3F4', '#FDF3D7'], hill: '#7BA36B', land: '#C9A35F', road: '#6B5B4B', line: '#F1E2BE' },
  { sky: ['#5AA9E6', '#D9F0E3'], hill: '#3F8A57', land: '#5FA463', road: '#4B4F55', line: '#F6F2E2' },
  { sky: ['#F39C6B', '#FFE3B0'], hill: '#4C6F8A', land: '#8B9A6A', road: '#3B3F49', line: '#FFE9A8' },
];
type G = CanvasRenderingContext2D;
const at = (d: number) => F / (Math.max(d, -5.5) + F);
const px = (lane: number, s: number) => W / 2 + (lane - 1) * LANE * s;
const py = (s: number) => HY + (PY - HY) * s;
const oval = (g: G, x: number, y: number, a: number, b: number, c: string) => { g.fillStyle = c; g.beginPath(); g.ellipse(x, y, a, b, 0, 0, 7); g.fill(); };
const box = (g: G, x: number, y: number, w: number, h: number, r: number, c: string) => { g.fillStyle = c; g.beginPath(); g.roundRect(x, y, w, h, r); g.fill(); };
const limb = (g: G, a: number[], w: number, c: string) => { g.strokeStyle = c; g.lineWidth = w; g.lineCap = 'round'; g.lineJoin = 'round'; g.beginPath(); g.moveTo(a[0]!, a[1]!); for (let i = 2; i < a.length; i += 2) g.lineTo(a[i]!, a[i + 1]!); g.stroke(); };

function tree(g: G, x: number, y: number, s: number, k: number) {
  if (k % 3 === 0) { // a shop by the road
    box(g, x - 34 * s, y - 52 * s, 68 * s, 52 * s, 3 * s, k % 2 ? '#E9C46A' : '#EAE4D3'); box(g, x - 40 * s, y - 62 * s, 80 * s, 14 * s, 3 * s, k % 2 ? '#B5482F' : '#1A5A3C'); box(g, x - 10 * s, y - 32 * s, 20 * s, 32 * s, 2 * s, '#5B4636'); return;
  }
  limb(g, [x, y, x + 3 * s, y - 58 * s], 8 * s, '#7A5A3A'); const c = k % 3 === 1 ? '#2F7D4A' : '#3F9157';
  if (k % 3 === 1) for (let i = 0; i < 6; i++) { const a = -2.9 + i * 0.52; limb(g, [x + 3 * s, y - 58 * s, x + (3 + Math.cos(a) * 20) * s, y - (62 - Math.sin(a) * 14) * s, x + (3 + Math.cos(a) * 34) * s, y - (56 - Math.sin(a) * 8) * s], 6 * s, c); }
  else { oval(g, x, y - 66 * s, 30 * s, 24 * s, c); oval(g, x - 14 * s, y - 56 * s, 18 * s, 14 * s, '#367E4C'); }
}
function thing(g: G, t: Thing, time: number) {
  const s = at(t.d), x = px(t.lane, s), y = py(s);
  if (t.kind === 'coin') { const w = Math.abs(Math.cos(time * 4 + t.d * 0.3)); const cy = y - 24 * s; oval(g, x, y, 10 * s, 3 * s, 'rgba(0,0,0,.2)'); oval(g, x, cy, (4 + 11 * w) * s, 15 * s, '#C98A12'); oval(g, x, cy, (2.5 + 9 * w) * s, 12.5 * s, '#FFD34D'); if (w > 0.35) oval(g, x - 2 * s * w, cy - 3 * s, 3 * s * w, 5 * s, '#FFF3C4'); return; }
  if (t.kind === 'hole') { oval(g, x, y, 34 * s, 11 * s, '#8A7458'); oval(g, x, y + 1 * s, 29 * s, 8.5 * s, '#1E1A17'); oval(g, x + 4 * s, y + 3 * s, 17 * s, 4 * s, '#4B87A8'); return; }
  oval(g, x, y, 32 * s, 8 * s, 'rgba(0,0,0,.24)');
  if (t.kind === 'cone') { for (const k of [-19, 19]) { g.fillStyle = '#F26B21'; g.beginPath(); g.moveTo(x + (k - 11) * s, y); g.lineTo(x + k * s, y - 42 * s); g.lineTo(x + (k + 11) * s, y); g.fill(); box(g, x + (k - 6.5) * s, y - 23 * s, 13 * s, 7 * s, 1, '#fff'); } box(g, x - 34 * s, y - 38 * s, 68 * s, 11 * s, 3 * s, '#fff'); for (let i = 0; i < 4; i++) box(g, x + (-31 + i * 17) * s, y - 38 * s, 9 * s, 11 * s, 1, '#D62F2F'); return; }
  if (t.kind === 'goat') { const b = Math.sin(time * 9) * 2 * s; for (const k of [-15, -8, 9, 16]) limb(g, [x + k * s, y - 20 * s, x + k * s, y], 5 * s, '#4A3A2C'); oval(g, x, y - 28 * s, 24 * s, 14 * s, '#F4EFE6'); oval(g, x - 9 * s, y - 31 * s, 9 * s, 8 * s, '#7A5334'); limb(g, [x + 18 * s, y - 32 * s, x + 25 * s, y - 46 * s + b], 9 * s, '#F4EFE6'); oval(g, x + 28 * s, y - 49 * s + b, 10 * s, 7 * s, '#7A5334'); limb(g, [x + 23 * s, y - 55 * s + b, x + 19 * s, y - 64 * s + b], 3 * s, '#D8C9A8'); oval(g, x + 31 * s, y - 51 * s + b, 1.6 * s, 1.6 * s, '#111'); limb(g, [x - 23 * s, y - 33 * s, x - 29 * s, y - 40 * s], 4 * s, '#F4EFE6'); return; }
  box(g, x - 35 * s, y - 84 * s, 70 * s, 78 * s, 9 * s, '#E8B008'); box(g, x - 35 * s, y - 40 * s, 70 * s, 16 * s, 0, '#1A5A3C'); box(g, x - 27 * s, y - 76 * s, 54 * s, 28 * s, 5 * s, '#24323B'); box(g, x - 24 * s, y - 74 * s, 16 * s, 24 * s, 3 * s, 'rgba(255,255,255,.16)'); box(g, x - 32 * s, y - 21 * s, 12 * s, 8 * s, 2 * s, '#E0372B'); box(g, x + 20 * s, y - 21 * s, 12 * s, 8 * s, 2 * s, '#E0372B'); box(g, x - 12 * s, y - 20 * s, 24 * s, 9 * s, 2 * s, '#fff'); box(g, x - 31 * s, y - 8 * s, 14 * s, 10 * s, 3 * s, '#17191C'); box(g, x + 17 * s, y - 8 * s, 14 * s, 10 * s, 3 * s, '#17191C');
}
function runner(g: G, r: Run, time: number) {
  const x = px(r.x, 1), w = time * 13, a = Math.sin(w), up = Math.abs(Math.cos(w)) * 5, y = PY - 2 - up, lean = (r.lane - r.x) * 7;
  if (r.safe > 0 && r.state === 'run' && Math.floor(time * 12) % 2) return;
  oval(g, x, PY + 1, 22, 6, 'rgba(0,0,0,.28)'); const hip = y - 38, sh = y - 70, skin = '#6B4329';
  limb(g, [x - 6, hip, x - 8, hip + 18 - a * 5, x - 7, hip + 38 - Math.max(0, a) * 20], 9, '#20324A'); limb(g, [x + 6, hip, x + 8, hip + 18 + a * 5, x + 7, hip + 38 - Math.max(0, -a) * 20], 9, '#20324A');
  oval(g, x - 7, hip + 39 - Math.max(0, a) * 20, 7, 4.5, '#fff'); oval(g, x + 7, hip + 39 - Math.max(0, -a) * 20, 7, 4.5, '#fff');
  limb(g, [x - 13 + lean, sh + 4, x - 22 + lean, sh + 16 + a * 7, x - 15 + lean, sh + 24 + a * 13], 7, skin); limb(g, [x + 13 + lean, sh + 4, x + 22 + lean, sh + 16 - a * 7, x + 15 + lean, sh + 24 - a * 13], 7, skin);
  g.fillStyle = '#1A5A3C'; g.beginPath(); g.moveTo(x - 17 + lean, sh); g.quadraticCurveTo(x + lean, sh - 6, x + 17 + lean, sh); g.lineTo(x + 12, hip + 4); g.lineTo(x - 12, hip + 4); g.closePath(); g.fill();
  box(g, x - 11 + lean * 0.7, sh + 4, 22, 25, 6, '#E2A83E'); box(g, x - 7 + lean * 0.7, sh + 15, 14, 9, 3, '#B97F1F');
  box(g, x - 4 + lean, sh - 9, 8, 9, 2, skin); oval(g, x + lean, sh - 17, 11, 12, skin); oval(g, x + lean, sh - 22, 13.5, 11, '#17110D'); box(g, x - 13 + lean, sh - 20, 26, 4, 2, '#E2A83E');
}
function bull(g: G, x: number, near: number, time: number) { // it comes closer after every bump
  if (near <= 0) return; const y = H + 78 - near * 56 + Math.sin(time * 12) * 3; const c = '#4A2C1C';
  oval(g, x, y + 6, 52, 40, '#38200F'); limb(g, [x - 24, y - 30, x - 44, y - 40, x - 46, y - 58], 9, '#F0E6CF'); limb(g, [x + 24, y - 30, x + 44, y - 40, x + 46, y - 58], 9, '#F0E6CF'); oval(g, x - 34, y - 18, 13, 7, c); oval(g, x + 34, y - 18, 13, 7, c); oval(g, x, y - 12, 28, 31, c); oval(g, x, y + 10, 21, 14, '#C99A7B'); oval(g, x - 8, y + 9, 3, 4, '#38200F'); oval(g, x + 8, y + 9, 3, 4, '#38200F'); oval(g, x - 12, y - 14, 5, 5, '#fff'); oval(g, x + 12, y - 14, 5, 5, '#fff'); oval(g, x - 11, y - 14, 2.6, 2.6, '#111'); oval(g, x + 11, y - 14, 2.6, 2.6, '#111'); limb(g, [x - 19, y - 23, x - 7, y - 19], 3.5, '#20110A'); limb(g, [x + 19, y - 23, x + 7, y - 19], 3.5, '#20110A');
}
export function draw(g: G, r: Run, time: number, calm: boolean, pops: { x: number; at: number }[]) {
  const c = TOWN[r.level]!; g.save(); if (!calm && r.safe > 1.05) g.translate(Math.sin(time * 70) * 4, 0);
  const sky = g.createLinearGradient(0, 0, 0, HY); sky.addColorStop(0, c.sky[0]!); sky.addColorStop(1, c.sky[1]!); g.fillStyle = sky; g.fillRect(-8, 0, W + 16, HY + 2);
  oval(g, 288, 92, 24, 24, '#FFE08A'); for (const [x, y, s] of [[60, 70, 1], [190, 52, 0.8], [250, 128, 0.6]]) { const X = ((x! - time * 3) % 440 + 440) % 440 - 40; oval(g, X, y!, 26 * s!, 9 * s!, 'rgba(255,255,255,.75)'); oval(g, X + 14 * s!, y! - 7 * s!, 16 * s!, 10 * s!, 'rgba(255,255,255,.75)'); }
  for (const [x, a, b] of [[40, 110, 34], [170, 130, 26], [320, 120, 38]]) oval(g, x!, HY + 6, a!, b!, c.hill); g.fillStyle = c.land; g.fillRect(-8, HY, W + 16, H);
  const e = LANE * 1.62, s0 = at(200), s1 = at(-4.6); g.fillStyle = c.road; g.beginPath(); g.moveTo(W / 2 - e * s0, py(s0)); g.lineTo(W / 2 + e * s0, py(s0)); g.lineTo(W / 2 + e * s1, py(s1)); g.lineTo(W / 2 - e * s1, py(s1)); g.fill();
  g.fillStyle = c.line; for (const side of [-1, 1]) { const q = (d: number, o: number) => [W / 2 + side * (e * 0.955 + o) * at(d), py(at(d))]; const a = q(200, 0), b = q(200, 5), m = q(-4.6, 5), n = q(-4.6, 0); g.beginPath(); g.moveTo(a[0]!, a[1]!); g.lineTo(b[0]!, b[1]!); g.lineTo(m[0]!, m[1]!); g.lineTo(n[0]!, n[1]!); g.fill(); }
  for (let d = 84 - (r.dist % 7); d > -4.4; d -= 7) { const a = at(d + 2.6), b = at(d); for (const k of [-0.5, 0.5]) { g.beginPath(); g.moveTo(W / 2 + (k * LANE - 2) * a, py(a)); g.lineTo(W / 2 + (k * LANE + 2) * a, py(a)); g.lineTo(W / 2 + (k * LANE + 2) * b, py(b)); g.lineTo(W / 2 + (k * LANE - 2) * b, py(b)); g.fill(); } }
  const n0 = Math.floor(r.dist / 13); for (let i = 7; i >= 0; i--) { const d = (i + 1) * 13 - (r.dist % 13) - 4, s = at(d), k = n0 + i; tree(g, W / 2 - (e + 46) * s, py(s), s, k); tree(g, W / 2 + (e + 46) * s, py(s), s, k + 2); }
  const list = [...r.things].filter((t) => !t.got).sort((a, b) => b.d - a.d); for (const t of list) if (t.d > -0.4) thing(g, t, time); runner(g, r, time); for (const t of list) if (t.d <= -0.4) thing(g, t, time);
  for (const p of pops) { const a = time - p.at; if (a < 0.5) { g.globalAlpha = 1 - a * 2; g.fillStyle = '#fff'; g.font = "800 17px Inter, system-ui, sans-serif"; g.textAlign = 'center'; g.strokeStyle = 'rgba(80,50,0,.75)'; g.lineWidth = 4; g.strokeText('+1', p.x, PY - 104 - a * 46); g.fillText('+1', p.x, PY - 104 - a * 46); g.globalAlpha = 1; } }
  bull(g, px(r.x, 1) * 0.5 + 90, r.state === 'caught' ? 2.6 : r.hits, time); g.restore();
}
export const SIZE = { w: W, h: H }; export const laneX = (lane: number) => px(lane, 1);
