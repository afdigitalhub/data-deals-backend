// The owner's morning report: right figures, once per person, retried when the email service fails, and honest about what was sent.
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
const { start, stop, sql, makeOwner, liveDataProduct, Client, mod } = await import('./helpers.mjs');
const M = await import('../dist/server/services/morning.js'); const { recordDays } = await import('../dist/server/services/records.js');
let owner, product, sup; const day = '2026-12-10';
test.before(async () => { await start(); owner = await makeOwner(); product = await liveDataProduct(owner, { network_code: 'MTN' }); sup = Number((await sql('SELECT id FROM suppliers WHERE is_enabled ORDER BY id LIMIT 1'))[0].id); });
test.after(async () => { await stop(); });
let i = 0; const add = async (status, total, o = {}) => sql(`INSERT INTO orders (reference, idempotency_key, access_token_hash, contact_email, recipient_phone, network_code, product_id, kind, product_snapshot, price_minor, total_minor, status, supplier_id, actual_cost_minor, paid_at, delivered_at, created_at, is_test, payment_source)
  VALUES ($1,$2,'x','a@b.co','0241234567','MTN',$3,'data','{"name":"2GB","data_mb":2048}',$4,$4,$5,$6,$7,$8::timestamptz,$9::timestamptz,$8::timestamptz,$10,'wallet')`, [`AIGM${String(++i).padStart(6, '0')}`, randomUUID(), product.id, total, status, sup, o.cost ?? 700, o.paid ?? `${day}T10:00:00Z`, status === 'successful' ? o.done ?? `${day}T10:12:00Z` : null, !!o.test]);
test('figures match the records, tests are left out, and the edges of the Ghana day are right', async () => {
  await add('successful', 1000); await add('successful', 2000, { cost: 1500, paid: `${day}T00:00:00Z` }); await add('successful', 3000, { paid: `${day}T23:59:59Z`, done: '2026-12-11T00:03:00Z', cost: 2500 }); await add('failed', 500); await add('processing', 400); await add('successful', 7700, { paid: '2026-12-11T00:00:00Z', done: '2026-12-11T00:05:00Z' }); await add('successful', 3000, { paid: '2026-12-09T12:00:00Z', done: '2026-12-09T12:10:00Z' });
  const r = await M.morningReport(day); const [d] = await recordDays(day, day);
  assert.equal(d.salesMinor, 6900); assert.match(r.body, /Sales: GHS 69\.00, up 130% from the day before/); assert.match(r.body, /Orders: 5 /); assert.match(r.body, /Failed: 1 \(GHS 5\.00\)/); assert.match(r.body, /Still being sent: 1/);
  assert.equal(d.profitMinor, 800); assert.match(r.body, /Profit from delivered orders: GHS 8\.00/); assert.match(r.title, /10 Dec/); assert.match(r.body, /DO THESE FIRST/); assert.match(r.body, /1 failed order: send again or refund/); assert.match(r.body, /SECURITY/);
  assert.doesNotMatch(r.body, /0241234567|undefined|NaN|null/);
});
test('it is due once from the chosen hour, and can be switched off or moved', async () => {
  const at = (h) => M.morningDue(new Date(`2026-12-11T${h}:05:00Z`)); assert.equal(await at('06'), null); assert.equal(await at('07'), day); assert.equal(await at('15'), day, 'a server that slept at 7 still sends it');
  assert.equal((await owner.put('/api/admin/morning-report', { enabled: true, hour: 9, email: true, phone: true })).status, 200); assert.equal(await at('08'), null); assert.equal(await at('09'), day);
  await owner.put('/api/admin/morning-report', { enabled: false, hour: 7, email: true, phone: true }); assert.equal(await at('09'), null); assert.equal((await owner.put('/api/admin/morning-report', { enabled: true, hour: 30, email: true, phone: true })).status, 400); await owner.put('/api/admin/morning-report', { enabled: true, hour: 7, email: true, phone: true });
  assert.ok([401, 403].includes((await new Client().get('/api/admin/morning-report')).status));
});
test('nobody gets it twice, and an email that did not leave is never called sent', async () => {
  await M.sendMorningReport(day); await M.sendMorningReport(day); await mod.jobs.enqueue('owner_report', { day }); await mod.jobs.drainJobs();
  assert.equal((await sql(`SELECT count(*)::int AS n FROM report_runs`))[0].n, 1); assert.equal((await sql(`SELECT count(*)::int AS n FROM notifications WHERE title LIKE 'Morning report%'`))[0].n, 1);
  const st = (await owner.get('/api/admin/morning-report')).data; assert.equal(st.emailConnected, false); assert.equal(st.whatsappConnected, false); const e = st.days[0].sent.find((x) => x.channel === 'email'); assert.equal(e.status, 'failed'); assert.match(e.why, /No email service/); assert.match(e.to, /\*\*\*/); assert.equal(st.days[0].sent.find((x) => x.channel === 'inbox').status, 'sent');
  assert.match((await owner.get('/api/admin/morning-report/preview')).data.title, /Morning report/);
});
