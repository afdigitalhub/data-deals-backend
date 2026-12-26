// During an update two copies of the server run side by side: only the newest takes jobs, and a copy that is closing finishes what it holds.
import test from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, sql, mod } from './helpers.mjs';
test.before(async () => { await start(); });
test.after(async () => { await sql('DELETE FROM worker_beats'); await stop(); });
let ran = 0; let hold = null;
const add = (k) => mod.jobs.enqueue('handover_test', {}, { uniqueKey: k });
test('the older copy leaves jobs to the newer one; a dead newer copy is ignored', async () => {
  mod.jobs.registerJob('handover_test', async () => { ran++; if (hold) await hold; });
  await sql('DELETE FROM worker_beats'); await mod.jobs.drainJobs(); await add('h1');
  await mod.jobs.beat('newer:1', new Date(Date.now() + 60_000)); assert.equal(await mod.jobs.runOneJob(), false); assert.equal(ran, 0);
  await sql(`UPDATE worker_beats SET beat_at = now() - interval '25 seconds'`); await mod.jobs.drainJobs(); assert.equal(ran, 1, 'the newer copy died, so this one goes on');
  await sql('DELETE FROM worker_beats'); await mod.jobs.beat('older:1', new Date(Date.now() - 3600_000)); await add('h2'); await mod.jobs.drainJobs(); assert.equal(ran, 2, 'an older copy never stops the newer one');
});
test('closing waits for the job in hand and takes no new one', async () => {
  let release; hold = new Promise((r) => { release = r; }); await add('h3'); await add('h4'); const p = mod.jobs.runOneJob(); while (ran < 3) await new Promise((r) => setTimeout(r, 10));
  const t = Date.now(); setTimeout(() => release(), 400); assert.equal(await mod.jobs.finishJobs(5000), 0); assert.ok(Date.now() - t >= 350); await p; assert.equal(ran, 3);
  assert.equal(await mod.jobs.runOneJob(), false); assert.equal((await sql(`SELECT status FROM jobs WHERE unique_key = 'h3'`))[0].status, 'done'); assert.equal((await sql(`SELECT status FROM jobs WHERE unique_key = 'h4'`))[0].status, 'pending');
});
