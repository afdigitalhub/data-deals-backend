// Brings TEMPO's own voice (Joe, a deep man's voice, free for everybody under CC0) next to the server. If it cannot, TEMPO uses the phone's voice.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
const URL_ = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-piper-en_US-joe-medium.tar.bz2'; const SUM = '261b903a1fb2ce621e2b5b14233cd41223c3b9f9590f896c11daee4df22d9bd3'; const OUT = 'voice';
export async function getVoice() {
  if (existsSync(OUT + '/joe/tokens.txt')) return 'already here';
  const r = await fetch(URL_, { signal: AbortSignal.timeout(120_000) }); if (!r.ok) throw new Error('http ' + r.status); const b = Buffer.from(await r.arrayBuffer());
  if (createHash('sha256').update(b).digest('hex') !== SUM) throw new Error('the file is not the one that was checked');
  mkdirSync(OUT, { recursive: true }); writeFileSync(OUT + '/v.tar.bz2', b);
  try { execFileSync('tar', ['xjf', 'v.tar.bz2'], { cwd: OUT }); } catch { const { default: un } = await import('unbzip2-stream'); const { createReadStream, createWriteStream } = await import('node:fs'); const { pipeline } = await import('node:stream/promises'); await pipeline(createReadStream(OUT + '/v.tar.bz2'), un(), createWriteStream(OUT + '/v.tar')); execFileSync('tar', ['xf', 'v.tar'], { cwd: OUT }); rmSync(OUT + '/v.tar'); }
  rmSync(OUT + '/v.tar.bz2'); execFileSync('mv', [OUT + '/vits-piper-en_US-joe-medium', OUT + '/joe']); return 'ready';
}
