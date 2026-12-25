// Three SIM cards in real 3D (three.js, loaded only when the section comes near the screen).
// Nothing is downloaded but code: the cards, the gold chips and the light are all made here.
import { NeutralToneMapping, CanvasTexture, Color, ExtrudeGeometry, Group, Mesh, MeshPhysicalMaterial, MeshStandardMaterial, PerspectiveCamera, PMREMGenerator, Scene, Shape, SRGBColorSpace, DirectionalLight, WebGLRenderer, Raycaster, Vector2 } from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

export interface SimCard { code: string; name: string; body: string; ink: string }
const W = 2.1, H = 3.1, R = 0.17, CUT = 0.62, DEPTH = 0.075;

function cardShape() {
  const s = new Shape(); const x = W / 2, y = H / 2;
  s.moveTo(-x + R, -y); s.lineTo(x - R, -y); s.quadraticCurveTo(x, -y, x, -y + R);
  s.lineTo(x, y - CUT); s.lineTo(x - CUT, y);
  s.lineTo(-x + R, y); s.quadraticCurveTo(-x, y, -x, y - R); s.lineTo(-x, -y + R); s.quadraticCurveTo(-x, -y, -x + R, -y);
  return s;
}
function roundRect(w: number, h: number, r: number) {
  const s = new Shape(); const x = w / 2, y = h / 2;
  s.moveTo(-x + r, -y); s.lineTo(x - r, -y); s.quadraticCurveTo(x, -y, x, -y + r); s.lineTo(x, y - r); s.quadraticCurveTo(x, y, x - r, y);
  s.lineTo(-x + r, y); s.quadraticCurveTo(-x, y, -x, y - r); s.lineTo(-x, -y + r); s.quadraticCurveTo(-x, -y, -x + r, -y);
  return s;
}
/** Extruded faces carry their own x and y as texture position: stretch that to 0..1 so one picture covers the face. */
function fitUv(g: ExtrudeGeometry, w: number, h: number) {
  const uv = g.attributes.uv!, p = g.attributes.position!;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, p.getX(i) / w + 0.5, p.getY(i) / h + 0.5);
  uv.needsUpdate = true; return g;
}
function face(c: SimCard) {
  const cv = document.createElement('canvas'); cv.width = 672; cv.height = 992; const g = cv.getContext('2d')!;
  g.fillStyle = c.body; g.fillRect(0, 0, 672, 992);
  // quiet signal rings, cut off by the corner of the card
  g.strokeStyle = c.ink; g.globalAlpha = 0.13; g.lineWidth = 3;
  for (let r = 90; r < 900; r += 58) { g.beginPath(); g.arc(700, 1010, r, 0, Math.PI * 2); g.stroke(); }
  g.globalAlpha = 1; g.fillStyle = c.ink; g.textBaseline = 'alphabetic';
  let size = 118; g.font = `700 ${size}px "Bricolage Grotesque", system-ui, sans-serif`;
  while (g.measureText(c.name).width > 560 && size > 50) { size -= 4; g.font = `700 ${size}px "Bricolage Grotesque", system-ui, sans-serif`; }
  g.fillText(c.name, 56, 840);
  g.font = '500 42px "Instrument Sans", system-ui, sans-serif'; g.globalAlpha = 0.86; g.fillText('Data bundles', 58, 902);
  const t = new CanvasTexture(cv); t.colorSpace = SRGBColorSpace; t.anisotropy = 8; return t;
}
function chipLines() {
  const cv = document.createElement('canvas'); cv.width = 320; cv.height = 256; const g = cv.getContext('2d')!;
  g.fillStyle = '#e9bd55'; g.fillRect(0, 0, 320, 256); g.strokeStyle = '#8c6417'; g.lineWidth = 6; g.lineJoin = 'round';
  g.beginPath(); g.roundRect(108, 62, 104, 132, 22); g.stroke();
  for (const y of [62, 128, 194]) { g.beginPath(); g.moveTo(0, y); g.lineTo(108, y); g.moveTo(212, y); g.lineTo(320, y); g.stroke(); }
  g.beginPath(); g.moveTo(160, 0); g.lineTo(160, 62); g.moveTo(160, 194); g.lineTo(160, 256); g.stroke();
  const t = new CanvasTexture(cv); t.colorSpace = SRGBColorSpace; t.anisotropy = 8; return t;
}

export function startSims(host: HTMLElement, cards: SimCard[], opts: { still: boolean; onFront: (code: string) => void; onReady: () => void }) {
  const renderer = new WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
  renderer.toneMapping = NeutralToneMapping; renderer.toneMappingExposure = 0.92; renderer.outputColorSpace = SRGBColorSpace;
  const el = renderer.domElement; el.setAttribute('aria-hidden', 'true'); host.appendChild(el);
  const scene = new Scene(); const camera = new PerspectiveCamera(30, 1, 0.1, 60);
  const pm = new PMREMGenerator(renderer); const env = pm.fromScene(new RoomEnvironment(), 0.04); scene.environment = env.texture; scene.environmentIntensity = 0.5;
  const key = new DirectionalLight(0xffffff, 1.55); key.position.set(3, 5, 7); scene.add(key);
  const rim = new DirectionalLight(new Color('#6f8cff'), 1.5); rim.position.set(-6, 1, -3); scene.add(rim);

  const bodyGeo = fitUv(new ExtrudeGeometry(cardShape(), { depth: DEPTH, bevelEnabled: true, bevelThickness: 0.022, bevelSize: 0.022, bevelSegments: 4, curveSegments: 14 }), W, H);
  const chipGeo = fitUv(new ExtrudeGeometry(roundRect(0.92, 0.74, 0.12), { depth: 0.012, bevelEnabled: true, bevelThickness: 0.01, bevelSize: 0.01, bevelSegments: 3, curveSegments: 10 }), 0.92, 0.74);
  const gold = chipLines(); const chipMat = new MeshStandardMaterial({ map: gold, metalness: 0.55, roughness: 0.3 });
  const root = new Group(); scene.add(root);
  const items = cards.map((c, i) => {
    const map = face(c);
    const front = new MeshPhysicalMaterial({ map, roughness: 0.42, clearcoat: 0.45, clearcoatRoughness: 0.25 });
    const side = new MeshPhysicalMaterial({ color: new Color(c.body).multiplyScalar(0.8), roughness: 0.5 });
    const g = new Group(); const body = new Mesh(bodyGeo, [front, side]); body.userData.i = i; g.add(body);
    const chip = new Mesh(chipGeo, chipMat); chip.position.set(-0.36, 0.52, DEPTH + 0.022); g.add(chip);
    root.add(g); return { g, map, front, side, body };
  });

  // Where a card rests: in front, or leaning behind on either side.
  const place = (slot: number) => (slot === 0 ? { x: 0, y: 0, z: 0.9, ry: -0.2, rz: 0.03 } : slot === 1 ? { x: 1.72, y: 0.16, z: -0.55, ry: -0.5, rz: -0.13 } : { x: -1.72, y: 0.1, z: -0.65, ry: 0.42, rz: 0.15 });
  let front = 0; const slotOf = (i: number) => (i - front + items.length) % items.length;
  items.forEach((it, i) => { const p = place(slotOf(i)); it.g.position.set(p.x, p.y, p.z); it.g.rotation.set(0, p.ry, p.rz); });

  let tx = 0, ty = 0, px = 0, py = 0, spin = 0, spinTo = 0, down: { x: number; y: number; moved: boolean } | null = null;
  let raf = 0, on = false, last = 0, settle = 0, slow = 0, frames = 0, still = opts.still, ready = false;
  const size = () => { const w = host.clientWidth, h = host.clientHeight; if (!w || !h) return; renderer.setPixelRatio(Math.min(devicePixelRatio || 1, w < 600 ? 1.6 : 1.85)); renderer.setSize(w, h, false); camera.aspect = w / h; camera.position.set(0, 0.1, Math.max(8.4, 10.6 / Math.min(1.25, camera.aspect))); camera.lookAt(0, 0, 0); camera.updateProjectionMatrix(); wake(); };
  const frame = (now: number) => {
    raf = 0; const dt = Math.min(0.05, (now - last) / 1000 || 0.016); last = now; const k = 1 - Math.exp(-dt * 5.5); const t = now / 1000;
    px += (tx - px) * k; py += (ty - py) * k; spin += (spinTo - spin) * k;
    root.rotation.set(py * 0.22, px * 0.34 + spin, 0);
    items.forEach((it, i) => {
      const p = place(slotOf(i)); const f = still ? 0 : 1; const g = it.g;
      g.position.x += (p.x - g.position.x) * k; g.position.z += (p.z - g.position.z) * k; g.position.y += (p.y + Math.sin(t * 0.9 + i * 2.1) * 0.07 * f - g.position.y) * k;
      g.rotation.y += (p.ry + Math.sin(t * 0.55 + i) * 0.09 * f - g.rotation.y) * k; g.rotation.z += (p.rz - g.rotation.z) * k; g.rotation.x = Math.sin(t * 0.7 + i * 1.3) * 0.035 * f;
    });
    renderer.render(scene, camera);
    if (!ready) { ready = true; opts.onReady(); }
    // A phone that cannot keep up gets a still picture that only moves when it is touched.
    if (!still && frames < 60) { frames++; if (frames > 10 && now - prev > 70) slow++; if (slow > 25) still = true; } prev = now;
    if (still) settle -= dt;
    if (on && (!still || settle > 0)) raf = requestAnimationFrame(frame);
  };
  let prev = 0;
  function wake() { settle = 1.6; if (!raf && on) { last = performance.now(); raf = requestAnimationFrame(frame); } }
  const ray = new Raycaster(); const v = new Vector2();
  const show = (i: number) => { if (i === front) return; front = i; opts.onFront(cards[i]!.code); wake(); };
  const move = (e: PointerEvent) => {
    const r = host.getBoundingClientRect(); tx = ((e.clientX - r.left) / r.width - 0.5) * 2; ty = ((e.clientY - r.top) / r.height - 0.5) * 2;
    if (down) { const dx = e.clientX - down.x; if (Math.abs(dx) > 6) down.moved = true; spinTo = Math.max(-1.1, Math.min(1.1, dx / 170)); }
    wake();
  };
  const press = (e: PointerEvent) => { down = { x: e.clientX, y: e.clientY, moved: false }; };
  const up = (e: PointerEvent) => {
    if (down && !down.moved) { const r = host.getBoundingClientRect(); v.set(((e.clientX - r.left) / r.width) * 2 - 1, -(((e.clientY - r.top) / r.height) * 2 - 1)); ray.setFromCamera(v, camera); const hit = ray.intersectObjects(items.map((x) => x.body))[0]; if (hit) show(hit.object.userData.i); }
    else if (down && Math.abs(spinTo) > 0.45) show((front + (spinTo < 0 ? 1 : items.length - 1)) % items.length);
    down = null; spinTo = 0; wake();
  };
  const leave = () => { tx = 0; ty = 0; down = null; spinTo = 0; wake(); };
  host.addEventListener('pointermove', move); host.addEventListener('pointerdown', press); host.addEventListener('pointerup', up); host.addEventListener('pointerleave', leave); host.addEventListener('pointercancel', leave);
  const ro = new ResizeObserver(size); ro.observe(host);
  const io = new IntersectionObserver(([e]) => { on = !!e?.isIntersecting && document.visibilityState === 'visible'; if (on) wake(); }); io.observe(host);
  const vis = () => { on = document.visibilityState === 'visible'; if (on) wake(); }; document.addEventListener('visibilitychange', vis);
  size();
  return {
    show: (code: string) => { const i = cards.findIndex((c) => c.code === code); if (i >= 0) show(i); },
    stop: () => {
      cancelAnimationFrame(raf); on = false; ro.disconnect(); io.disconnect(); document.removeEventListener('visibilitychange', vis);
      host.removeEventListener('pointermove', move); host.removeEventListener('pointerdown', press); host.removeEventListener('pointerup', up); host.removeEventListener('pointerleave', leave); host.removeEventListener('pointercancel', leave);
      items.forEach((x) => { x.map.dispose(); x.front.dispose(); x.side.dispose(); }); bodyGeo.dispose(); chipGeo.dispose(); gold.dispose(); chipMat.dispose(); env.dispose(); pm.dispose(); renderer.dispose(); el.remove();
    },
  };
}
