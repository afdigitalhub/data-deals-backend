// TEMPO's own voice: a deep man's voice made on this server, free and without a limit. Words are never sent to another company for this.
import { fork, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { log } from './log.js';

const DIR = resolve(process.env.TEMPO_VOICE_DIR || 'voice/joe'); const WORKER = resolve('server/lib/voiceworker.cjs');
export const hasVoice = () => existsSync(`${DIR}/tokens.txt`);
let kid: ChildProcess | null = null; let ready: Promise<boolean> | null = null; let fails = 0; let n = 0; let sleep: ReturnType<typeof setTimeout> | undefined; const wait = new Map<number, (b: Buffer | null) => void>();
const old = new Map<string, Buffer>(); let size = 0;
/** Gets him ready to speak. Called when TEMPO opens, so the first word is quick. He rests after ten minutes of silence. */
export function warm(): Promise<boolean> {
  clearTimeout(sleep); sleep = setTimeout(() => { kid?.kill(); }, 10 * 60_000); sleep.unref(); if (ready) return ready; if (!hasVoice() || fails > 4) return Promise.resolve(false);
  return (ready = new Promise<boolean>((ok) => {
    const k = fork(WORKER, [DIR], { execArgv: ['--max-old-space-size=64'], env: { PATH: process.env.PATH ?? '', LD_LIBRARY_PATH: resolve('node_modules/sherpa-onnx-linux-x64'), MALLOC_ARENA_MAX: '2' }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] }); kid = k; const t = setTimeout(() => { k.kill(); ok(false); }, 25_000);
    k.on('message', (m: any) => { if (m.ready) { clearTimeout(t); ok(true); return; } const f = wait.get(m.id); wait.delete(m.id); if (m.err) log.warn('tempo voice could not speak', { err: m.err }); f?.(m.wav ? Buffer.from(m.wav, 'base64') : null); });
    k.on('error', () => {}); k.on('exit', (code, signal) => { clearTimeout(t); if (kid === k) { kid = null; ready = null; } if (code || signal === 'SIGKILL') { fails++; log.warn('tempo voice stopped', { code, signal }); } ok(false); for (const f of wait.values()) f(null); wait.clear(); });
  }));
}
/** How words are said, not how they are written. */
const say = (s: string) => s.replace(/GHS\s?/g, 'Ghana cedis ').replace(/–/g, ' to ').replace(/\bTEMPO\b/g, 'Tempo').replace(/\bAIG\b/g, 'A I G').replace(/\bchale\b/gi, 'Charlie').replace(/\bAdonle\b/g, 'Adonleh').replace(/[\u{1F000}-\u{1FFFF}\u2600-\u27BF*_#`]/gu, '').replace(/\s+/g, ' ').trim();
export async function speech(raw: string): Promise<Buffer | null> {
  const text = say(raw).slice(0, 420); if (!/[\p{L}\d]/u.test(text)) return null; const hit = old.get(text); if (hit) { old.delete(text); old.set(text, hit); return hit; }
  if (!(await warm()) || !kid || wait.size > 12) return null; const id = ++n; const b = await new Promise<Buffer | null>((ok) => { const t = setTimeout(() => { wait.delete(id); ok(null); }, 20_000); wait.set(id, (x) => { clearTimeout(t); ok(x); }); kid!.send({ id, text }); });
  if (b) { old.set(text, b); size += b.length; for (const [k, v] of old) { if (size < 6_000_000) break; old.delete(k); size -= v.length; } } return b;
}
/** One short word at start, so the log says if he can speak on this server and how fast. */
export async function voiceCheck() { const t = Date.now(); const up = await warm(); const t2 = Date.now(); const b = up ? await speech('Yes boss, I am ready.') : null; log.info('tempo voice check', { has: hasVoice(), ok: !!b, startMs: t2 - t, speakMs: Date.now() - t2 }); }
