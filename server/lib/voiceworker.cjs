// Runs apart from the website, so the website never waits for it and never falls with it. Words come in, a loud deep voice goes out.
const fs = require('node:fs'); const path = require('node:path'); const sherpa = require('sherpa-onnx-node');
const dir = process.argv[2]; const model = fs.readdirSync(dir).find((f) => f.endsWith('.onnx'));
const tts = new sherpa.OfflineTts({ model: { vits: { model: path.join(dir, model), tokens: path.join(dir, 'tokens.txt'), dataDir: path.join(dir, 'espeak-ng-data') }, numThreads: 1, provider: 'cpu', debug: false }, maxNumSentences: 1 });
const DEEP = 0.94; // the tone goes down a little more; the speed is put back by speaking faster first
function filter(x, type, f, rate, db, q) { const A = 10 ** (db / 40); const w = (2 * Math.PI * f) / rate; const c = Math.cos(w); const s = Math.sin(w); const al = s / (2 * q); let b0, b1, b2, a0, a1, a2;
  if (type === 'low') { const k = 2 * Math.sqrt(A) * al; b0 = A * (A + 1 - (A - 1) * c + k); b1 = 2 * A * (A - 1 - (A + 1) * c); b2 = A * (A + 1 - (A - 1) * c - k); a0 = A + 1 + (A - 1) * c + k; a1 = -2 * (A - 1 + (A + 1) * c); a2 = A + 1 + (A - 1) * c - k; } else if (type === 'peak') { b0 = 1 + al * A; b1 = -2 * c; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * c; a2 = 1 - al / A; } else { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = (1 + c) / 2; a0 = 1 + al; a1 = -2 * c; a2 = 1 - al; }
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0; for (let i = 0; i < x.length; i++) { const v = x[i]; const y = (b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0; x2 = x1; x1 = v; y2 = y1; y1 = y; x[i] = y; } }
function strong(x, rate) {
  filter(x, 'high', 62, rate, 0, 0.7); filter(x, 'low', 190, rate, 5, 0.8); filter(x, 'peak', 420, rate, 1.5, 0.9); filter(x, 'peak', 2700, rate, 4.5, 0.8);
  // Quiet parts are lifted and loud parts held, so every word is heard on a small phone speaker.
  let env = 0; const up = Math.exp(-1 / (rate * 0.004)); const down = Math.exp(-1 / (rate * 0.09)); let peak = 1e-6; for (const v of x) peak = Math.max(peak, Math.abs(v));
  for (let i = 0; i < x.length; i++) { const v = x[i] / peak; const a = Math.abs(v); env = a > env ? up * env + (1 - up) * a : down * env + (1 - down) * a; const g = env > 0.12 ? (0.12 + (env - 0.12) * 0.28) / env : 1; x[i] = Math.tanh(v * g * 4.4) * 0.97; }
}
const ulaw = (v) => { let s = Math.max(-32635, Math.min(32635, Math.round(v * 32767))); const sign = s < 0 ? 0x80 : 0; if (s < 0) s = -s; s += 132; let e = 7; for (let m = 0x4000; (s & m) === 0 && e > 0; e--, m >>= 1); return ~(sign | (e << 4) | ((s >> (e + 3)) & 15)) & 255; };
function wav(x, rate) { const n = x.length; const b = Buffer.alloc(58 + n + (n % 2)); b.write('RIFF', 0); b.writeUInt32LE(50 + n + (n % 2), 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(18, 16); b.writeUInt16LE(7, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.writeUInt16LE(0, 36); b.write('fact', 38); b.writeUInt32LE(4, 42); b.writeUInt32LE(n, 46); b.write('data', 50); b.writeUInt32LE(n, 54); for (let i = 0; i < n; i++) b[58 + i] = ulaw(x[i]); return b; }
process.on('message', ({ id, text }) => {
  try {
    const a = tts.generate({ text, sid: 0, speed: 1.0 / DEEP * 1.02, enableExternalBuffer: false }); const src = a.samples; const n = Math.floor(src.length / DEEP); const x = new Float64Array(n); for (let i = 0; i < n; i++) { const p = i * DEEP; const k = Math.floor(p); const f = p - k; x[i] = (src[k] || 0) * (1 - f) + (src[k + 1] || 0) * f; }
    strong(x, a.sampleRate); process.send({ id, wav: wav(x, a.sampleRate).toString('base64') });
  } catch (e) { process.send({ id, err: String(e && e.message).slice(0, 120) }); }
});
process.on('disconnect', () => process.exit(0)); process.send({ ready: true });
