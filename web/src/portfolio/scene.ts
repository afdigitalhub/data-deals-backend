// The floating 3D pieces around the portrait. Loaded after the page is up, so it never delays the words or the photo.
import {
  AmbientLight, BoxGeometry, Color, DirectionalLight, ExtrudeGeometry, Group, IcosahedronGeometry, LineBasicMaterial, LineSegments, Mesh, MeshBasicMaterial, MeshPhysicalMaterial,
  PerspectiveCamera, PlaneGeometry, PMREMGenerator, PointLight, Scene, Shape, SphereGeometry, TorusGeometry, TorusKnotGeometry, WebGLRenderer, ACESFilmicToneMapping, EdgesGeometry,
} from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

const shape = (pts: number[][]) => { const s = new Shape(); pts.forEach(([x, y], i) => (i ? s.lineTo(x, y) : s.moveTo(x, y))); s.closePath(); return s; };
const solid = (pts: number[][], depth: number, bevel = 0.05) => { const g = new ExtrudeGeometry(shape(pts), { depth, bevelEnabled: true, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 4, curveSegments: 6 }); g.center(); return g; };

const BOLT = [[0.18, 1], [-0.62, -0.12], [-0.06, -0.12], [-0.22, -1], [0.62, 0.2], [0.06, 0.2], [0.42, 1]];
const LEFT = [[0.34, 0.7], [-0.34, 0], [0.34, -0.7], [0.34, -0.34], [0.02, 0], [0.34, 0.34]];
const SLASH = [[0.06, 0.78], [0.26, 0.78], [-0.06, -0.78], [-0.26, -0.78]];

export function startScene(host: HTMLElement, card: HTMLElement, still: boolean): () => void {
  const renderer = new WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'low-power' });
  renderer.toneMapping = ACESFilmicToneMapping; renderer.toneMappingExposure = 1.05;
  renderer.domElement.setAttribute('aria-hidden', 'true');
  host.appendChild(renderer.domElement);
  const scene = new Scene(); const cam = new PerspectiveCamera(32, 1, 0.1, 60); cam.position.z = 14;
  const pm = new PMREMGenerator(renderer); const env = pm.fromScene(new RoomEnvironment(), 0.04).texture; scene.environment = env; scene.environmentIntensity = 0.55;
  scene.add(new AmbientLight(0x5f7dff, 0.5));
  const key = new DirectionalLight(0xcfdcff, 1.3); key.position.set(3, 5, 6); scene.add(key);
  const blue = new PointLight(0x1f5bff, 120, 30); blue.position.set(-5, -2, 4); scene.add(blue);
  const violet = new PointLight(0x6d4bff, 90, 30); violet.position.set(5, 3, 2); scene.add(violet);

  const chrome = new MeshPhysicalMaterial({ color: 0x1a4dff, metalness: 0.9, roughness: 0.3, clearcoat: 0.8, clearcoatRoughness: 0.18, emissive: new Color(0x0a34e0), emissiveIntensity: 0.7 });
  const silver = new MeshPhysicalMaterial({ color: 0xdfe8ff, metalness: 1, roughness: 0.14, clearcoat: 1 });
  const night = new MeshPhysicalMaterial({ color: 0x0f1f66, metalness: 0.8, roughness: 0.22, clearcoat: 1, emissive: new Color(0x0b1d8a), emissiveIntensity: 0.4 });

  const world = new Group(); scene.add(world);
  // An invisible sheet the size of the portrait: pieces that pass behind it are properly hidden by it.
  const sheet = new Mesh(new PlaneGeometry(1, 1), new MeshBasicMaterial({ colorWrite: false })); sheet.renderOrder = -1; world.add(sheet);

  const bolt = new Mesh(solid(BOLT, 0.34, 0.07), chrome);
  const code = new Group(); { const l = new Mesh(solid(LEFT, 0.22), silver); l.position.x = -0.72; const r = new Mesh(solid(LEFT, 0.22), silver); r.position.x = 0.72; r.rotation.z = Math.PI; const s = new Mesh(solid(SLASH, 0.22), chrome); code.add(l, s, r); }
  const ring = new Mesh(new TorusGeometry(0.62, 0.17, 24, 72), night);
  const knot = new Mesh(new TorusKnotGeometry(0.42, 0.13, 130, 18), chrome);
  const cube = new Group(); { const b = new BoxGeometry(0.86, 0.86, 0.86); cube.add(new LineSegments(new EdgesGeometry(b), new LineBasicMaterial({ color: 0x8fb2ff })), new Mesh(new BoxGeometry(0.42, 0.42, 0.42), silver)); }
  const gem = new Mesh(new IcosahedronGeometry(0.44, 0), silver);
  const pearls = Array.from({ length: 5 }, (_, i) => new Mesh(new SphereGeometry(0.09 + (i % 3) * 0.05, 20, 16), i % 2 ? silver : chrome));
  const halo = new Mesh(new TorusGeometry(1, 0.008, 8, 160), new MeshBasicMaterial({ color: 0x3f74ff, transparent: true, opacity: 0.55 }));
  const halo2 = halo.clone(); world.add(halo, halo2, bolt, code, ring, knot, cube, gem, ...pearls);

  // Resting places, as a fraction of the portrait's half width and half height, with depth. Kept to the edges so nothing covers his face.
  const spots: Array<[{ position: { set: (x: number, y: number, z: number) => void }; rotation: { x: number; y: number; z: number }; scale: { setScalar: (n: number) => void } }, number, number, number, number, number]> = [
    [bolt, -1.06, 0.6, 1.1, 0.86, 0], [code, 1.02, -0.74, 1.4, 0.72, 1.4], [ring, 1.08, 0.7, -1.3, 1.05, 2.3], [knot, -1.1, -0.72, -0.9, 0.95, 3.1], [cube, -0.94, -0.14, -1.9, 0.9, 4.4], [gem, 1.16, 0.06, 0.8, 0.72, 5.2],
  ];
  let hw = 2; let hh = 2.6; let unit = 1; let w = 0; let h = 0;
  const size = () => {
    const r = renderer.domElement.getBoundingClientRect(); const k = card.getBoundingClientRect(); if (!r.width || !r.height) return;
    w = r.width; h = r.height; renderer.setPixelRatio(Math.min(innerWidth < 700 ? 1.6 : 1.75, devicePixelRatio || 1)); renderer.setSize(w, h, false);
    cam.aspect = w / h; cam.updateProjectionMatrix();
    const perPx = (2 * 14 * Math.tan((32 * Math.PI) / 360)) / h;
    hw = (card.offsetWidth * perPx) / 2; hh = (card.offsetHeight * perPx) / 2; unit = Math.min(1, hw / 2.1);
    world.position.set((k.left + k.width / 2 - (r.left + w / 2)) * perPx, -(k.top + k.height / 2 - (r.top + h / 2)) * perPx, 0);
    sheet.scale.set(hw * 2, hh * 2, 1);
  };
  let tx = 0; let ty = 0; let mx = 0; let my = 0; let raf = 0; let seen = true; let dead = false; const t0 = performance.now();
  const move = (e: PointerEvent) => { tx = e.clientX / innerWidth - 0.5; ty = e.clientY / innerHeight - 0.5; };
  const frame = () => {
    const t = still ? 2 : (performance.now() - t0) / 1000; mx += (tx - mx) * 0.06; my += (ty - my) * 0.06;
    const inn = still ? 1 : Math.min(1, t / 1.3); const pop = 1 - Math.pow(1 - inn, 4);
    const edge = ((w / h) * 14 * Math.tan((32 * Math.PI) / 360)) - Math.abs(world.position.x) - 0.5 * unit;
    for (const [o, x, y, z, s, p] of spots) {
      const bob = Math.sin(t * 0.9 + p) * 0.16; const px = Math.max(-edge, Math.min(edge, x * hw + Math.cos(t * 0.6 + p) * 0.1)) * (0.4 + 0.6 * pop);
      o.position.set(px + mx * z * 0.55, (y * hh + bob) * (0.4 + 0.6 * pop) - my * z * 0.5, z);
      o.scale.setScalar(s * unit * pop); o.rotation.y = Math.sin(t * 0.55 + p) * 0.75 + mx * 1.6; o.rotation.x = Math.cos(t * 0.45 + p) * 0.3 + my * 1.2;
    }
    knot.rotation.z = t * 0.35; ring.rotation.x = 1.05 + Math.sin(t * 0.5) * 0.5; cube.rotation.z = t * 0.3; gem.rotation.z = t * 0.5; bolt.rotation.z = 0.14 + Math.sin(t * 0.7) * 0.08;
    pearls.forEach((b, i) => { const a = t * (0.32 + i * 0.05) + i * 1.25; b.position.set(Math.cos(a) * hw * 1.12, Math.sin(a * 0.9 + i) * hh * 0.1 - hh * 0.1, Math.sin(a) * 2.1); b.scale.setScalar(unit * pop); });
    halo.scale.setScalar(hw * 1.32); halo.rotation.set(1.28 + my * 0.3, 0.16 + mx * 0.4, 0.1); halo.position.y = -hh * 0.16; halo2.scale.setScalar(hw * 1.2); halo2.rotation.set(1.38 - my * 0.3, -0.22 + mx * 0.3, 0); halo2.position.y = -hh * 0.24;
    renderer.render(scene, cam);
  };
  const loop = () => { if (dead || !seen || document.hidden) { raf = 0; return; } frame(); raf = requestAnimationFrame(loop); };
  const wake = () => { if (!raf && !still) raf = requestAnimationFrame(loop); };
  size(); frame();
  const io = new IntersectionObserver((e) => { seen = e[0].isIntersecting; if (seen) wake(); }); io.observe(host);
  const ro = new ResizeObserver(() => { size(); frame(); }); ro.observe(host);
  addEventListener('pointermove', move, { passive: true }); document.addEventListener('visibilitychange', wake); wake();
  return () => { dead = true; cancelAnimationFrame(raf); io.disconnect(); ro.disconnect(); removeEventListener('pointermove', move); document.removeEventListener('visibilitychange', wake); env.dispose(); pm.dispose(); scene.traverse((o) => { (o as Mesh).geometry?.dispose?.(); }); [chrome, silver, night].forEach((m) => m.dispose()); renderer.dispose(); renderer.domElement.remove(); };
}
