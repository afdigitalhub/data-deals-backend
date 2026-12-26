import { hostname } from 'node:os';
import { pool, q, type Queryable } from '../db/pool.js';
import { log } from '../lib/log.js';

export type JobHandler = (payload: any) => Promise<void>;
const handlers = new Map<string, JobHandler>();
export function registerJob(type: string, fn: JobHandler) { handlers.set(type, fn); }

/** Durable job queue in Postgres. unique_key makes enqueueing idempotent (e.g. one fulfilment job per order). */
export async function enqueue(type: string, payload: Record<string, unknown>, opts: { uniqueKey?: string; delayMs?: number; maxAttempts?: number } = {}, db: Queryable = pool) {
  await q(`INSERT INTO jobs (type, payload, unique_key, run_at, max_attempts) VALUES ($1, $2, $3, now() + make_interval(secs => $4), $5)
           ON CONFLICT (unique_key) DO NOTHING`, [type, payload, opts.uniqueKey ?? null, (opts.delayMs ?? 0) / 1000, opts.maxAttempts ?? 5], db);
}

const workerId = `${hostname()}:${process.pid}`;
const bootedAt = new Date();
let stopping = false;
/** Jobs being worked on in this copy of the server right now. */
let inHand = 0;
/** Tells the other copy that this one is running. A newer copy that stops beating (a failed update) is ignored after 20 seconds. */
export async function beat(id = workerId, boot: Date = bootedAt) {
  await q(`INSERT INTO worker_beats (worker_id, booted_at, beat_at) VALUES ($1,$2,now()) ON CONFLICT (worker_id) DO UPDATE SET beat_at = now()`, [id, boot]);
}

/** Claims and runs one ready job. Returns false when the queue is empty. */
export async function runOneJob(): Promise<boolean> {
  if (stopping) return false;
  inHand++;
  try { return await claimAndRun(); } finally { inHand--; }
}
async function claimAndRun(): Promise<boolean> {
  const claimed = await q(`UPDATE jobs SET status = 'running', locked_at = now(), attempts = attempts + 1, updated_at = now()
     WHERE id = (SELECT id FROM jobs WHERE status = 'pending' AND run_at <= now() ORDER BY run_at, id LIMIT 1 FOR UPDATE SKIP LOCKED)
       AND NOT EXISTS (SELECT 1 FROM worker_beats w WHERE w.worker_id <> $1 AND w.booted_at > $2 AND w.beat_at > now() - interval '20 seconds')
     RETURNING *`, [workerId, bootedAt]);
  const job = claimed[0];
  if (!job) return false;
  const fn = handlers.get(job.type);
  try {
    if (!fn) throw new Error(`no handler for job type ${job.type}`);
    await fn(job.payload);
    await q(`UPDATE jobs SET status = 'done', updated_at = now(), last_error = NULL WHERE id = $1`, [job.id]);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const final = job.attempts >= job.max_attempts;
    const backoffS = Math.min(3600, 15 * 2 ** (job.attempts - 1));
    await q(`UPDATE jobs SET status = $2, last_error = $3, run_at = now() + make_interval(secs => $4), locked_at = NULL, updated_at = now() WHERE id = $1`,
      [job.id, final ? 'failed' : 'pending', msg.slice(0, 1000), backoffS]);
    log.error('job failed', { jobId: job.id, type: job.type, attempts: job.attempts, final, worker: workerId, err: e });
  }
  return true;
}

export async function drainJobs(max = 100) {
  for (let i = 0; i < max; i++) if (!(await runOneJob())) return;
}

let timer: NodeJS.Timeout | null = null;
let periodicTimer: NodeJS.Timeout | null = null;
let fastTimer: NodeJS.Timeout | null = null;
let beatTimer: NodeJS.Timeout | null = null;
/** Orders sent side by side, so one slow supplier reply does not hold up everybody else. Each job is still claimed once. */
const LANES = 3;
let running = 0;

export function startWorker(periodic: () => Promise<void>, fast?: () => Promise<void>) {
  const tick = async () => {
    if (running >= LANES) return;
    running++;
    try { await drainJobs(50); } catch (e) { log.error('worker tick failed', { err: e }); } finally { running--; }
  };
  timer = setInterval(tick, 2000);
  void beat().catch(() => {});
  beatTimer = setInterval(() => { beat().catch(() => {}); }, 5000);
  void q(`DELETE FROM worker_beats WHERE beat_at < now() - interval '1 day'`).catch(() => {});
  // Jobs left "running" by a crashed process are released after 10 minutes. Fulfilment is safe to re-run
  // because it detects an in-flight supplier request and routes it to review instead of sending again.
  const every = async () => {
    try {
      await q(`UPDATE jobs SET status = 'pending', locked_at = NULL WHERE status = 'running' AND locked_at < now() - interval '10 minutes'`);
      await periodic();
    } catch (e) { log.error('periodic tasks failed', { err: e }); }
  };
  periodicTimer = setInterval(every, 5 * 60_000);
  if (fast) {
    let fastBusy = false;
    fastTimer = setInterval(async () => {
      if (fastBusy) return;
      fastBusy = true;
      try { await fast(); } catch (e) { log.error('fast payment check failed', { err: e }); } finally { fastBusy = false; }
    }, 60_000);
  }
  setTimeout(every, 10_000).unref();
  log.info('worker started', { workerId });
}

/** Takes no new jobs and waits for the ones in hand, so an order already with the supplier gets its answer saved. */
export async function finishJobs(maxMs: number) {
  stopWorker();
  for (const end = Date.now() + maxMs; inHand > 0 && Date.now() < end;) await new Promise((r) => setTimeout(r, 100));
  return inHand;
}

export function stopWorker() {
  stopping = true;
  if (beatTimer) clearInterval(beatTimer);
  if (timer) clearInterval(timer);
  if (periodicTimer) clearInterval(periodicTimer);
  if (fastTimer) clearInterval(fastTimer);
}
