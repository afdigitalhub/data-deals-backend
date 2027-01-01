import { useEffect, useRef } from 'react';
import { calm } from './motion';

/** The night sky behind the whole site: three depths of stars that drift, slide with the scroll, and a shooting star now and then. */
export function Sky() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current; const g = c?.getContext('2d');
    if (!c || !g) return;
    const still = calm(); let w = 0; let h = 0; let raf = 0; let stop = false; let last = 0;
    type Star = { x: number; y: number; z: number; p: number };
    let stars: Star[] = []; let shot: { x: number; y: number; t: number } | null = null; let nextShot = 2200;
    const size = () => {
      const d = Math.min(1.5, devicePixelRatio || 1);
      if (w === innerWidth && Math.abs(h - innerHeight) < 130 && stars.length) return;
      w = innerWidth; h = innerHeight + 60;
      c.width = w * d; c.height = h * d; c.style.height = `${h}px`; g.setTransform(d, 0, 0, d, 0, 0);
      const n = Math.min(190, Math.round((w * h) / 6500));
      stars = Array.from({ length: n }, () => ({ x: Math.random() * w, y: Math.random() * h, z: Math.random(), p: Math.random() * 6.28 }));
      if (still) draw(0);
    };
    const draw = (t: number) => {
      g.clearRect(0, 0, w, h);
      const sy = scrollY;
      for (const s of stars) {
        const depth = 0.25 + s.z * 0.75;
        const y = (((s.y - sy * 0.12 * depth + t * 0.004 * depth) % h) + h) % h;
        const x = (s.x + t * 0.0022 * depth) % w;
        g.globalAlpha = (0.35 + 0.65 * depth) * (0.72 + 0.28 * Math.sin(t * 0.0012 + s.p));
        g.fillStyle = s.z > 0.82 ? '#BBD2FF' : '#FFFFFF';
        const r = 0.5 + s.z * 1.05;
        g.beginPath(); g.arc(x, y, r, 0, 6.28); g.fill();
      }
      if (!still) {
        if (!shot && t > nextShot) { shot = { x: w * (0.15 + Math.random() * 0.75), y: h * Math.random() * 0.55, t }; }
        if (shot) {
          const k = (t - shot.t) / 1000;
          if (k > 1) { shot = null; nextShot = t + 3200 + Math.random() * 4200; } else {
            const x = shot.x + k * 190; const y = shot.y + k * 190; const a = Math.sin(k * 3.14);
            const l = g.createLinearGradient(x - 74, y - 74, x, y); l.addColorStop(0, 'rgba(160,195,255,0)'); l.addColorStop(1, `rgba(214,229,255,${0.9 * a})`);
            g.globalAlpha = 1; g.strokeStyle = l; g.lineWidth = 1.4; g.beginPath(); g.moveTo(x - 74, y - 74); g.lineTo(x, y); g.stroke();
            g.fillStyle = `rgba(230,240,255,${a})`; g.beginPath(); g.arc(x, y, 1.9, 0, 6.28); g.fill();
          }
        }
      }
      g.globalAlpha = 1;
    };
    const loop = (t: number) => { if (stop) return; if (t - last > 30) { last = t; draw(t); } raf = requestAnimationFrame(loop); };
    const vis = () => { cancelAnimationFrame(raf); if (!document.hidden && !still) raf = requestAnimationFrame(loop); };
    size(); addEventListener('resize', size); document.addEventListener('visibilitychange', vis);
    if (!still) raf = requestAnimationFrame(loop);
    return () => { stop = true; cancelAnimationFrame(raf); removeEventListener('resize', size); document.removeEventListener('visibilitychange', vis); };
  }, []);
  return <div className="sky" aria-hidden="true"><i className="sky-a" /><i className="sky-b" /><canvas ref={ref} /></div>;
}

const FRAG = `precision highp float;uniform vec2 r;uniform float t;
float h(vec2 p){p=fract(p*vec2(234.34,435.345));p+=dot(p,p+34.23);return fract(p.x*p.y);}
float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y);}
float f(vec2 p){float v=0.,a=.5;for(int i=0;i<7;i++){v+=a*n(p);p=mat2(.8,.6,-.6,.8)*p*2.03;a*=.5;}return v;}
void main(){vec2 u=(gl_FragCoord.xy*2.-r)/r.y;
float w=min(1.,r.x/r.y*.85);
float x=u.x+(f(vec2(u.y*.85+t*.55,t*.32))-.5)*1.9*w+(f(vec2(u.y*6.+t*1.4,t*.9))-.5)*.13;
float d=abs(x);
float fl=.82+.18*sin(t*23.)*sin(t*11.3);
vec3 c=vec3(.16,.42,1.)*pow(.055/(d+.006),1.25)*fl;
c+=vec3(.75,.9,1.)*pow(.011/(d+.002),1.5)*fl;
c+=vec3(.05,.16,.62)*f(u*2.2+t*.3)*exp(-d*2.4)*1.5;
c=c/(1.+c*.35);
gl_FragColor=vec4(c,clamp(max(c.b,c.r),0.,1.));}`;

/** The lightning on the welcome screen, drawn by the graphics chip. Returns false where that is not available. */
export function startLightning(c: HTMLCanvasElement): (() => void) | null {
  const gl = c.getContext('webgl', { premultipliedAlpha: false, antialias: false, powerPreference: 'low-power' });
  if (!gl) return null;
  const sh = (type: number, src: string) => { const s = gl.createShader(type)!; gl.shaderSource(s, src); gl.compileShader(s); return s; };
  const p = gl.createProgram()!;
  gl.attachShader(p, sh(gl.VERTEX_SHADER, 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}')); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FRAG)); gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) return null;
  gl.useProgram(p);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const a = gl.getAttribLocation(p, 'a'); gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
  const ur = gl.getUniformLocation(p, 'r'); const ut = gl.getUniformLocation(p, 't');
  const scale = innerWidth < 700 ? 0.8 : 0.6;
  c.width = Math.round(innerWidth * scale); c.height = Math.round(innerHeight * scale); gl.viewport(0, 0, c.width, c.height); gl.uniform2f(ur, c.width, c.height);
  let raf = 0; const t0 = performance.now(); const seed = Math.random() * 40;
  const loop = () => { gl.uniform1f(ut, seed + (performance.now() - t0) / 1000); gl.drawArrays(gl.TRIANGLES, 0, 3); raf = requestAnimationFrame(loop); };
  loop();
  return () => { cancelAnimationFrame(raf); gl.getExtension('WEBGL_lose_context')?.loseContext(); };
}
