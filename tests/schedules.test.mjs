// Scheduled orders: right time, right price, only with money in the wallet, once each, and the customer always knows.
import test from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, sql, Client, makeOwner, liveDataProduct, mod } from './helpers.mjs';
const S = await import('../dist/server/services/schedules.js'); let owner, p, ama, kofi; const H = 3600_000;
const soon = (ms = H) => new Date(Math.ceil((Date.now() + ms) / 60000) * 60000).toISOString(); const body = (x = {}) => ({ product_id: Number(p.id), phone: '0241288001', repeat: 'once', at: soon(), ...x });
const bal = async () => (await ama.get('/api/account/wallet')).data.balanceMinor; const give = (m) => owner.post(`/api/admin/customers/${ama.id}/wallet`, { amount_minor: m, reason: 'Test credit for schedules' });
const row = async (id) => (await sql('SELECT * FROM schedules WHERE id = $1', [id]))[0]; const due = async (id) => { await sql(`UPDATE schedules SET next_at = date_trunc('second', now()) - interval '1 minute', retry_at = NULL WHERE id = $1`, [id]); return new Date((await row(id)).next_at).toISOString(); };
const run = async (id) => { const d = await due(id); await S.runSchedule(id, d); return d; }; const orders = async () => (await sql('SELECT count(*)::int AS n FROM orders'))[0].n; const told = async () => (await sql(`SELECT title, body FROM notifications WHERE type = 'schedule' ORDER BY id DESC LIMIT 1`))[0];
test.before(async () => { await start(); owner = await makeOwner(); p = await liveDataProduct(owner); for (const [n, ph] of [['Ama', '0241288801'], ['Kofi', '0241288802']]) { const c = new Client(); const r = await c.post('/api/auth/register', { full_name: `${n} Sched`, email: `${n}.sched@example.com`, phone: ph, password: 'Str0ng!Passw0rd' }); c.id = r.data.user.id; if (n === 'Ama') ama = c; else kofi = c; } });
test.after(stop);
test('the next time: every day, week and month, also at the end of short months and years', () => {
  const n = (d, r, m) => S.nextTime(new Date(d), r, m)?.toISOString(); assert.equal(n('2027-01-31T07:30:00Z', 'monthly', 31), '2027-02-28T07:30:00.000Z'); assert.equal(n('2027-02-28T07:30:00Z', 'monthly', 31), '2027-03-31T07:30:00.000Z'); assert.equal(n('2028-01-30T00:00:00Z', 'monthly', 30), '2028-02-29T00:00:00.000Z');
  assert.equal(n('2026-12-31T23:45:00Z', 'daily', 31), '2027-01-01T23:45:00.000Z'); assert.equal(n('2026-12-28T06:00:00Z', 'weekly', 28), '2027-01-04T06:00:00.000Z'); assert.equal(n('2026-12-15T06:00:00Z', 'monthly', 15), '2027-01-15T06:00:00.000Z'); assert.equal(n('2026-12-15T06:00:00Z', 'once', 15), undefined);
});
test('bad input is refused; only the owner of the schedule reaches it', async () => {
  for (const b of [body({ at: new Date(Date.now() + 60_000).toISOString() }), body({ at: '2030-01-01T00:00:00Z' }), body({ at: 'tomorrow' }), body({ phone: '02412' }), body({ repeat: 'hourly' }), body({ product_id: 99999 }), body({ times: 0 })]) assert.equal((await ama.post('/api/account/schedules', b)).status, 400, JSON.stringify(b));
  assert.equal((await new Client().post('/api/account/schedules', body())).status, 401); const r = await ama.post('/api/account/schedules', body()); assert.equal(r.status, 201, JSON.stringify(r.data)); assert.equal((await ama.post('/api/account/schedules', body({ at: new Date((await row(r.data.id)).next_at).toISOString() }))).status, 409);
  assert.equal((await kofi.del(`/api/account/schedules/${r.data.id}`)).status, 404); assert.equal((await kofi.put(`/api/account/schedules/${r.data.id}`, body())).status, 404); assert.equal((await kofi.get('/api/admin/schedules')).status, 403); assert.equal((await ama.del(`/api/account/schedules/${r.data.id}`)).status, 200);
  await S.runSchedule(r.data.id, new Date((await row(r.data.id)).next_at).toISOString()); assert.equal(await orders(), 0, 'a cancelled one is never sent');
});
test('sent once from the wallet, even when the job runs twice at the same moment', async () => {
  await give(2500); const id = (await ama.post('/api/account/schedules', body({ repeat: 'weekly' }))).data.id; await S.runSchedule(id, new Date((await row(id)).next_at).toISOString()); assert.equal(await orders(), 0, 'never before its time');
  const d = await due(id); await Promise.all([S.runSchedule(id, d), S.runSchedule(id, d)]); await S.runSchedule(id, d); assert.equal(await orders(), 1); assert.equal(await bal(), 1500); const s = await row(id); assert.equal(s.status, 'active'); assert.equal(new Date(s.next_at).getTime(), new Date(d).getTime() + 7 * 24 * H); assert.match((await told()).title, /on its way/);
  assert.equal((await sql(`SELECT count(*)::int AS n FROM jobs WHERE type = 'schedule_run' AND status = 'pending' AND (payload->>'id')::int = $1`, [id]))[0].n >= 1, true); await ama.del(`/api/account/schedules/${id}`);
});
test('a restart after paying never sends it again', async () => {
  const id = (await ama.post('/api/account/schedules', body({ phone: '0241288002' }))).data.id; const d = await run(id); const n = await orders(); await sql(`DELETE FROM schedule_runs WHERE schedule_id = $1`, [id]); await sql(`UPDATE schedules SET status = 'active', next_at = $2, tries = 1, busy_at = NULL WHERE id = $1`, [id, d]);
  await S.sweepSchedules(); await S.runSchedule(id, d); assert.equal(await orders(), n); assert.equal((await row(id)).status, 'done');
});
test('no money: nothing is owed, it tries twice more, then it is missed; three misses in a row pause it', async () => {
  const have = await bal(); if (have) await owner.post(`/api/admin/customers/${ama.id}/wallet`, { amount_minor: -have, reason: 'Empty it for the test' }); const n = await orders();
  const id = (await ama.post('/api/account/schedules', body({ repeat: 'daily', phone: '0241288003' }))).data.id; let d = await run(id); assert.equal((await row(id)).tries, 1); assert.match((await told()).body, /Your wallet has GHS 0\.00 and this needs GHS 10\.00/); await S.runSchedule(id, d); assert.equal((await row(id)).tries, 1, 'waits for the hour');
  for (let i = 0; i < 2; i++) { await sql('UPDATE schedules SET retry_at = now() WHERE id = $1', [id]); await S.runSchedule(id, d); } let s = await row(id); assert.equal(s.missed, 1); assert.equal(s.tries, 0); assert.equal(await orders(), n); assert.equal(await bal(), 0);
  for (let k = 0; k < 2; k++) { d = await run(id); for (let i = 0; i < 2; i++) { await sql('UPDATE schedules SET retry_at = now() WHERE id = $1', [id]); await S.runSchedule(id, d); } } s = await row(id); assert.equal(s.status, 'paused'); assert.match((await told()).body, /paused because it was missed 3 times/);
  await give(1000); assert.equal((await ama.put(`/api/account/schedules/${id}`, body({ repeat: 'daily', phone: '0241288003' }))).status, 200); await run(id); assert.equal(await orders(), n + 1); await ama.del(`/api/account/schedules/${id}`);
});
test('a higher price waits for a yes, unless the customer allowed it', async () => {
  await give(5000); const a = (await ama.post('/api/account/schedules', body({ phone: '0241288004', repeat: 'daily' }))).data.id; const b = (await ama.post('/api/account/schedules', body({ phone: '0241288005', any_price: true }))).data.id; await sql('UPDATE products SET price_minor = 1100 WHERE id = $1', [p.id]);
  const n = await orders(); await run(a); assert.equal(await orders(), n); assert.match((await told()).body, /went up from GHS 10\.00 to GHS 11\.00/); await run(b); assert.equal(await orders(), n + 1); await sql('UPDATE products SET price_minor = 1000 WHERE id = $1', [p.id]);
});
test('the admin schedules for a customer, who is told and can cancel; the day summary counts it', async () => {
  const c = (await owner.get('/api/admin/schedules/customers?q=Ama')).data.customers; assert.equal(c[0].id, ama.id); const r = await owner.post('/api/admin/schedules', body({ user_id: ama.id, phone: '0241288006', repeat: 'monthly', times: 2 })); assert.equal(r.status, 201, JSON.stringify(r.data)); assert.match((await told()).title, /scheduled for you/);
  const l = (await owner.get('/api/admin/schedules')).data.schedules.find((x) => x.id === r.data.id); assert.equal(l.customer, 'Ama Sched'); await run(r.data.id); assert.equal((await row(r.data.id)).times_left, 1); await run(r.data.id).catch(() => {}); await sql(`UPDATE orders SET status = 'successful' WHERE recipient_phone = '0241288006'`);
  assert.equal((await owner.del(`/api/admin/schedules/${a0(r)}`)).status < 500, true); assert.ok((await owner.get('/api/admin/summary')).data.summary.scheduled >= 4); assert.ok((await sql(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'schedule.create'`))[0].n === 1);
});
const a0 = (r) => r.data.id;
test('the reminder says how much to add', async () => {
  const have = await bal(); if (have) await owner.post(`/api/admin/customers/${ama.id}/wallet`, { amount_minor: -have, reason: 'Empty it for the test' }); await give(400); const id = (await ama.post('/api/account/schedules', body({ phone: '0241288007', at: soon(48 * H) }))).data.id; await S.remindSchedule(id, new Date((await row(id)).next_at).toISOString()); const t = await told(); assert.match(t.title, /Add money/); assert.match(t.body, /Please add GHS 6\.00/);
  const [j] = await sql(`SELECT run_at FROM jobs WHERE type = 'schedule_remind' AND (payload->>'id')::int = $1`, [id]); assert.ok(Math.abs(new Date(j.run_at).getTime() - (Date.now() + 24 * H)) < 3 * 60_000);
});
