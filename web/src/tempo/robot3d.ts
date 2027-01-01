// TEMPO's body: an original robot, sculpted by tools/sculpt-tempo.py. It looks at the finger or mouse, and moves with what TEMPO is doing.
import {
  ACESFilmicToneMapping, AdditiveBlending, BoxGeometry, BufferAttribute, BufferGeometry, CapsuleGeometry, Color, DirectionalLight, Group, Mesh, MeshBasicMaterial, MeshPhysicalMaterial, PerspectiveCamera,
  PlaneGeometry, PMREMGenerator, Scene, ShaderMaterial, SpotLight, WebGLRenderer, BackSide, type Material,
} from 'three';

export type Mood = 'rest' | 'listen' | 'think' | 'speak';
export interface RobotHandle { mood(m: Mood): void; wave(): void; stop(): void }

const LIGHT_VERT = 'varying vec2 v; void main(){ v = uv * 2.0 - 1.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }';
// Ribbons of coloured light that drift behind the shoulders and grow when TEMPO speaks or hears.
const LIGHT_FRAG = `precision mediump float; varying vec2 v; uniform float t; uniform float e;
vec3 tint(float k){ vec3 a = vec3(.10,.34,1.0); vec3 b = vec3(.05,.86,1.0); vec3 c = vec3(.52,.28,1.0); vec3 d = vec3(1.0,.28,.62); k = fract(k) * 4.0; return k < 1.0 ? mix(a,b,k) : k < 2.0 ? mix(b,c,k-1.0) : k < 3.0 ? mix(c,d,k-2.0) : mix(d,a,k-3.0); }
void main(){ vec3 c = vec3(0.0); float al = 0.0;
  for (int i = 0; i < 4; i++) { float n = float(i); float y = sin(v.x*1.9 + t*(.34+n*.07) + n*1.7)*(.26+e*.1) + sin(v.x*4.1 - t*.45 + n*2.3)*.09 + .04 - n*.03;
    float w = .055 + .13*(.5+.5*sin(v.x*2.4 + t*.5 + n*2.1)) + e*.05; float d = abs(v.y - y) / w; float g = exp(-d*d*1.1) * .62 + exp(-d*1.4) * .22; float edge = exp(-pow(abs(v.y - y) / (w*.16), 2.0)) * .25; vec3 k = tint(v.x*.34 + n*.21 + t*.045);
    c += k * (g + edge) * (1.05 + e*.5); al += g * (.5 + e*.4); }
  float fade = smoothstep(1.0, .42, abs(v.x)) * smoothstep(1.0, .35, abs(v.y)); float m = max(c.r, max(c.g, c.b)); float lo = min(c.r, min(c.g, c.b)); c = (c - lo * .65) / max(1.0, m); gl_FragColor = vec4(c * fade, clamp(al, 0.0, 1.0) * fade * .55); }`;



/** Reads the sculpted parts: small whole numbers for places, directions and contact shadows. */
async function parts(): Promise<Record<string, { geo: BufferGeometry; mat: number }>> {
  const r = await fetch('/img/tempo.bin'); if (!r.ok) throw new Error('robot file'); const b = await r.arrayBuffer(); const head = new DataView(b).getUint32(0, true); const list: { n: string; m: number; v: number; i: number; c: number[]; s: number }[] = JSON.parse(new TextDecoder().decode(new Uint8Array(b, 4, head))); let at = 4 + head; const out: Record<string, { geo: BufferGeometry; mat: number }> = {};
  for (const p of list) {
    const u = new Uint8Array(b); const V = p.v; const pos = new Float32Array(V * 3); const nor = new Float32Array(V * 3); const col = new Float32Array(V * 3); const idx = new Uint16Array(p.i);
    for (let k = 0; k < 3; k++) { let x = 0; for (let i = 0; i < V; i++) { const z = u[at + i]! | (u[at + V + i]! << 8); x = ((x + ((z >>> 1) ^ -(z & 1))) << 16) >> 16; pos[i * 3 + k] = (x / 32767) * p.s + p.c[k]!; } at += V * 2; }
    for (let k = 0; k < 3; k++) { let x = 0; for (let i = 0; i < V; i++) { x = ((x + u[at + i]!) << 24) >> 24; nor[i * 3 + k] = x / 127; } at += V; }
    { let x = 0; for (let i = 0; i < V; i++) { x = (x + u[at + i]!) & 255; col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = x / 255; } at += V; }
    { let top = 0; for (let i = 0; i < p.i; i++) { const d = u[at + i]! | (u[at + p.i + i]! << 8); idx[i] = top - d; if (d === 0) top++; } at += p.i * 2; }
    const g = new BufferGeometry(); g.setAttribute('position', new BufferAttribute(pos, 3)); g.setAttribute('normal', new BufferAttribute(nor, 3)); g.setAttribute('shade', new BufferAttribute(col, 3)); g.setIndex(new BufferAttribute(idx, 1)); out[p.n] = { geo: g, mat: p.m };
  }
  return out;
}

/** A dark photo studio with large soft lamps. The long clean reflections on the body come from here. */
function studio(renderer: WebGLRenderer) {
  const room = new Scene(); const made: { dispose(): void }[] = []; const box = new BoxGeometry(1, 1, 1); made.push(box);
  const put = (c: number, power: number, p: [number, number, number], z: [number, number, number], look = true) => { const m = new MeshBasicMaterial({ color: new Color(c).multiplyScalar(power) }); made.push(m); const o = new Mesh(box, m); o.position.set(...p); o.scale.set(...z); if (look) o.lookAt(0, 0, 0); room.add(o); };
  const wall = new MeshBasicMaterial({ color: new Color(0x04060d), side: BackSide }); made.push(wall); const w = new Mesh(box, wall); w.scale.setScalar(24); room.add(w);
  put(0xffffff, 9, [0, 8.5, 2.5], [7, 2.4, 0.1]); put(0xeaf1ff, 11, [-7.5, 2.2, 3.6], [1.3, 8, 0.1]); put(0xeaf1ff, 7, [7.8, 1.6, 2.4], [0.9, 8, 0.1]); put(0x3f74ff, 7, [-6, 0, -6.5], [2.4, 8, 0.1]); put(0x6a55ff, 6, [6.5, 0.5, -6], [2.4, 8, 0.1]); put(0x1b2a55, 1.2, [0, -7, 3], [12, 8, 0.1]); put(0xdfe8ff, 0.42, [0, 1, 11], [13, 9, 0.1]); put(0xffffff, 1.6, [2.2, 2.6, 9.5], [1.6, 0.8, 0.1]);
  const pm = new PMREMGenerator(renderer); const t = pm.fromScene(room, 0.012); pm.dispose(); made.forEach((m) => m.dispose()); return t;
}

export async function startRobot(host: HTMLElement, pulse: { current: number }, still: boolean): Promise<RobotHandle> {
  const P = await parts();
  const renderer = new WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'low-power' });
  renderer.toneMapping = ACESFilmicToneMapping; renderer.toneMappingExposure = 1.05; renderer.domElement.setAttribute('aria-hidden', 'true'); host.appendChild(renderer.domElement);
  const scene = new Scene(); const cam = new PerspectiveCamera(24, 1, 0.1, 60); const room = studio(renderer); scene.environment = room.texture; scene.environmentIntensity = 1;
  const key = new DirectionalLight(0xffffff, 0.9); key.position.set(-3, 5, 6); scene.add(key); const rimA = new SpotLight(0x3b6dff, 90, 14, 0.9, 0.8); rimA.position.set(-3.6, 2.2, -3.2); const rimB = new SpotLight(0x7a5cff, 80, 14, 0.9, 0.8); rimB.position.set(3.8, 1.8, -3.2); scene.add(rimA, rimA.target, rimB, rimB.target);

  // Contact shadows darken both the paint and what it reflects, the way real panels do.
  const shaded = <T extends MeshPhysicalMaterial>(m: T, more = '', uni: Record<string, { value: unknown }> = {}): T => {
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, uni); sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec3 shade; varying float vShade; varying vec3 vAt;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvShade = shade.x; vAt = position;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>\nvarying float vShade; varying vec3 vAt;\n${more}`).replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${more ? 'totalEmissiveRadiance += faceLight(vAt);' : ''}`)
        .replace('#include <aomap_fragment>', 'float dk = vShade; reflectedLight.indirectDiffuse *= dk; reflectedLight.directDiffuse *= dk; reflectedLight.indirectSpecular *= dk * dk; reflectedLight.directSpecular *= dk;\n#ifdef USE_CLEARCOAT\nclearcoatSpecularIndirect *= dk * dk; clearcoatSpecularDirect *= dk;\n#endif');
    }; m.customProgramCacheKey = () => `tempo${more.length}`; return m;
  };
  const shell = shaded(new MeshPhysicalMaterial({ color: 0x171a21, metalness: 0.35, roughness: 0.34, clearcoat: 1, clearcoatRoughness: 0.045 }));
  const joint = shaded(new MeshPhysicalMaterial({ color: 0x6d737e, metalness: 1, roughness: 0.36 }));
  // His voice is a thin line of light inside the glass of the face. There are no painted eyes.
  const face = { uT: { value: 0 }, uE: { value: 0 }, uM: { value: 0 }, uC: { value: new Color(0x9fd0ff) } };
  const glass = shaded(new MeshPhysicalMaterial({ color: 0x010102, metalness: 0, roughness: 0.04, clearcoat: 1, clearcoatRoughness: 0.0, ior: 1.6 }), `uniform float uT; uniform float uE; uniform float uM; uniform vec3 uC;
    vec3 faceLight(vec3 p){ float x = p.x / .2; float win = exp(-x*x*2.2); float a = uE * (sin(p.x*58. + uT*9.)*.55 + sin(p.x*97. - uT*12.5)*.3 + sin(p.x*31. + uT*5.3)*.35) * .05 * win; float d = abs(p.y - .035 - a);
      float sweep = exp(-pow((p.x - sin(uT*2.4)*.15)/.045, 2.)); float on = mix(.16 + uE * 1.15, sweep * 1.3, uM); float line = exp(-pow(d/.0045, 2.)) * 3.2 + exp(-d/.018) * .34; return uC * line * win * on; }`, face);
  const light = new ShaderMaterial({ vertexShader: LIGHT_VERT, fragmentShader: LIGHT_FRAG, uniforms: { t: { value: 0 }, e: { value: 0 } }, transparent: true, depthWrite: false, blending: AdditiveBlending });
  const mats: Material[] = [shell, joint, glass, light]; const extra: BufferGeometry[] = [];
  const part = (n: string) => new Mesh(P[n]!.geo, [shell, joint, glass][P[n]!.mat]!);
  const back = new PlaneGeometry(9, 5.4); extra.push(back); const ribbons = new Mesh(back, light); ribbons.position.set(0, 0.6, -2.6); scene.add(ribbons);

  const body = new Group(); scene.add(body); for (const n of ['pelvis', 'thighs']) { const o = part(n); o.position.y = 0.1; body.add(o); } const chest = new Group(); body.add(chest); chest.add(part('chest'), part('core'), part('abs'));
  const neck = new Group(); neck.position.y = 1.0; chest.add(neck); neck.add(part('neck')); const head = new Group(); head.position.set(0, 0.56, 0.02); neck.add(head); head.add(part('helmet'), part('visor'), part('ears'));
  const bone = (r: number, l: number) => { const g = new CapsuleGeometry(r, l, 8, 18); g.setAttribute('shade', new BufferAttribute(new Float32Array(g.attributes.position!.count * 3).fill(0.85), 3)); extra.push(g); return g; };
  const B = { a: bone(0.0205, 0.062), b: bone(0.0185, 0.048), c: bone(0.0165, 0.03), t: bone(0.024, 0.062), u: bone(0.0205, 0.045) };
  const rodG = bone(0.082, 0.62);
  const arm = (s: number) => {
    const sh = new Group(); sh.position.set(s * 0.845, 0.5, 0); chest.add(sh); const cap = part('shoulder'); cap.scale.x = s; const rod = new Mesh(rodG, joint); rod.position.y = -0.4; sh.add(cap, rod, part('upper')); const el = new Group(); el.position.y = -0.8; sh.add(el); el.add(part('elbow'), part('fore')); const wr = new Group(); wr.position.y = -0.7; el.add(wr); const pal = part('palm'); pal.scale.x = s; wr.add(part('wrist'), pal);
    const fingers = [0, 1, 2, 3].map((i) => { const k = [0.9, 1.04, 1, 0.82][i]!; const f = new Group(); f.position.set((i - 1.5) * 0.045 * s, -0.222 - [0.0, 0.01, 0.006, -0.008][i]!, 0); f.scale.setScalar(k); f.rotation.z = (i - 1.5) * 0.055 * s; const one = new Mesh(B.a, shell); one.position.y = -0.042; const m = new Group(); m.position.y = -0.088; const two = new Mesh(B.b, shell); two.position.y = -0.032; const e = new Group(); e.position.y = -0.07; const three = new Mesh(B.c, shell); three.position.y = -0.022; e.add(three); m.add(two, e); f.add(one, m); wr.add(f); return { f, m, e }; });
    const th = new Group(); th.position.set(-s * 0.075, -0.1, 0.025); th.rotation.set(-0.25, 0, -s * 0.7); const t1 = new Mesh(B.t, shell); t1.position.y = -0.045; const t2 = new Group(); t2.position.y = -0.09; t2.rotation.z = s * 0.3; const t3 = new Mesh(B.u, shell); t3.position.y = -0.03; t2.add(t3); th.add(t1, t2); wr.add(th); return { s, sh, el, wr, fingers };
  };
  const arms = [arm(-1), arm(1)];

  const size = () => { const r = host.getBoundingClientRect(); if (!r.width || !r.height) return; renderer.setPixelRatio(Math.min(2, devicePixelRatio || 1)); renderer.setSize(r.width, r.height, false); cam.aspect = r.width / r.height; const half = Math.max(1.6, 1.8 / cam.aspect); cam.position.set(0, 0.56, half / Math.tan((24 * Math.PI) / 360)); cam.lookAt(0, 0.5, 0); cam.updateProjectionMatrix(); };
  let mood: Mood = 'rest'; let waving = still ? 0 : 2; let tx = 0; let ty = 0; let hx = 0; let hy = 0; let touched = -9; let e = 0; let th = 0; let T = 0; let last = performance.now(); let raf = 0; let seen = true; let dead = false; const k = { lz: 0.2, lx: 0, le: -1.3, rz: 0.2, rx: 0, re: -1.3, ry: 0.5, rw: 0, tilt: 0, nod: 0, curl: 0.35 };
  const move = (ev: PointerEvent) => { const r = host.getBoundingClientRect(); tx = Math.max(-1, Math.min(1, (ev.clientX - (r.left + r.width / 2)) / Math.max(260, innerWidth * 0.42))); ty = Math.max(-1, Math.min(1, (ev.clientY - (r.top + r.height * 0.25)) / Math.max(260, innerHeight * 0.5))); touched = T; };
  const near = (a: number, b: number, dt: number, sp = 5) => a + (b - a) * (1 - Math.exp(-dt * sp));
  const frame = (dt: number) => {
    T += dt; pulse.current *= Math.pow(0.05, dt); waving = Math.max(0, waving - dt); const talk = 0.5 + 0.5 * Math.sin(T * 9.3) * Math.sin(T * 5.7 + 1);
    e = near(e, mood === 'listen' ? 0.2 + pulse.current * 0.8 : mood === 'speak' ? 0.4 + talk * 0.6 : 0.04, dt, 9); th = near(th, mood === 'think' ? 1 : 0, dt, 6);
    // With no finger or mouse for a while it looks around by itself, slowly, like somebody waiting.
    const alone = T - touched > 3.5; const gx = alone ? Math.sin(T * 0.37) * 0.3 : tx; const gy = alone ? Math.sin(T * 0.29 + 1) * 0.09 : ty; const think = mood === 'think';
    hx = near(hx, think ? 0.35 + Math.sin(T * 1.1) * 0.1 : mood === 'speak' ? gx * 0.55 + Math.sin(T * 0.9) * 0.08 : gx, dt, 4); hy = near(hy, think ? -0.4 : gy, dt, 4);
    k.tilt = near(k.tilt, mood === 'listen' ? 0.13 : mood === 'speak' ? Math.sin(T * 1.4) * 0.04 : Math.sin(T * 0.4) * 0.015, dt, 4); k.nod = near(k.nod, mood === 'speak' ? Math.sin(T * 3.1) * 0.035 : 0, dt, 8);
    head.rotation.set(hy * 0.3 + k.nod, hx * 0.62, k.tilt); neck.rotation.set(hy * 0.1, hx * 0.16, k.tilt * 0.4); chest.rotation.set(hy * 0.035 + Math.sin(T * 1.3) * 0.008, hx * 0.14, 0); body.position.y = Math.sin(T * 1.3) * 0.011; body.rotation.y = hx * 0.05;
    const g = mood === 'speak' ? 1 : 0; const hi = waving > 0; const l = mood === 'listen' ? 1 : 0;
    k.lz = near(k.lz, 0.2 + g * 0.1 * (1 + Math.sin(T * 1.7)) * 0.5, dt, 4); k.lx = near(k.lx, 0.12 - g * 0.22 * (0.5 + 0.5 * Math.sin(T * 1.5 + 2)), dt, 4); k.le = near(k.le, -1.34 - g * 0.3 * (0.5 + 0.5 * Math.sin(T * 1.9 + 1)) - l * 0.1, dt, 4);
    k.rz = near(k.rz, hi ? 0.42 : 0.2 + g * 0.12 * (1 + Math.sin(T * 1.6 + 2)) * 0.5, dt, 5); k.rx = near(k.rx, hi ? -0.15 : 0.12 - g * 0.26 * (0.5 + 0.5 * Math.sin(T * 1.8)), dt, 4); k.re = near(k.re, hi ? -2.25 : -1.34 - g * 0.34 * (0.5 + 0.5 * Math.sin(T * 2.2)) - l * 0.1, dt, 5); k.ry = near(k.ry, hi ? 0.95 : 0.5, dt, 5); k.rw = near(k.rw, hi ? 1 : 0, dt, 6); k.curl = near(k.curl, mood === 'speak' ? 0.2 + talk * 0.08 : 0.36, dt, 4);
    for (const a of arms) { const r = a.s > 0; a.sh.rotation.set(r ? k.rx : k.lx, 0, a.s * (r ? k.rz : k.lz) + Math.sin(T * 1.3 + a.s) * 0.006); a.el.rotation.set(0, 0, 0); a.el.rotateY(a.s * (r ? k.ry : 0.5)); a.el.rotateX(r ? k.re : k.le); const w = r ? k.rw : 0; a.wr.rotation.set(0.12 * (1 - w), a.s * 0.35 * (1 - w) - 0.95 * w, a.s * 0.08 * (1 - w) + Math.sin(T * 8) * 0.3 * w); const c = k.curl * (1 - w * 0.75); a.fingers.forEach((f, i) => { const y = c * (1 + i * 0.12) + Math.sin(T * 0.9 + i * 0.7) * 0.02; f.f.rotation.x = -y * 0.8; f.m.rotation.x = -y * 1.2; f.e.rotation.x = -y * 0.8; }); }
    face.uT.value = T; face.uE.value = e; face.uM.value = th; face.uC.value.lerp(HUE[mood], 1 - Math.exp(-dt * 5)); light.uniforms.t!.value = T; light.uniforms.e!.value = e; renderer.render(scene, cam);
  };
  const HUE: Record<Mood, Color> = { rest: new Color(0xa9cfff), listen: new Color(0x7ff0d2), think: new Color(0xc2b2ff), speak: new Color(0xb5dcff) };
  const loop = (n: number) => { if (dead || !seen || document.hidden) { raf = 0; return; } const dt = Math.min(0.05, (n - last) / 1000); last = n; frame(dt); raf = requestAnimationFrame(loop); };
  const wake = () => { if (!raf && !still && !dead) { last = performance.now(); raf = requestAnimationFrame(loop); } };
  const settle = () => { for (let i = 0; i < 40; i++) frame(0.05); };
  size(); if (still) settle(); else frame(0.016);
  const io = new IntersectionObserver((x) => { seen = x[0]!.isIntersecting; if (seen) wake(); }); io.observe(host); const ro = new ResizeObserver(() => { size(); frame(still ? 0 : 0.001); }); ro.observe(host);
  addEventListener('pointermove', move, { passive: true }); addEventListener('pointerdown', move, { passive: true }); document.addEventListener('visibilitychange', wake); wake();
  return {
    mood(m) { mood = m; if (still) settle(); }, wave() { if (!still) waving = 2.4; },
    stop() { dead = true; cancelAnimationFrame(raf); io.disconnect(); ro.disconnect(); removeEventListener('pointermove', move); removeEventListener('pointerdown', move); document.removeEventListener('visibilitychange', wake); Object.values(P).forEach((p) => p.geo.dispose()); extra.forEach((g) => g.dispose()); mats.forEach((m) => m.dispose()); room.dispose(); renderer.dispose(); renderer.domElement.remove(); },
  };
}
