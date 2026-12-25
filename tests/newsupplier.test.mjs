// A key that was just added is checked once at start: balance and prices are read, nothing is bought or switched on.
import http from 'node:http'; import test from 'node:test'; import assert from 'node:assert/strict';
const seen = []; let good = false;
const fake = http.createServer((q, r) => { seen.push(q.method + ' ' + q.url); const s = (c, o) => { r.writeHead(c, { 'Content-Type': 'application/json' }); r.end(JSON.stringify(o)); };
  if (!good) return s(401, { status: 'error', message: 'Invalid API key' });
  if (q.url.startsWith('/balance')) return s(200, { status: 'success', data: { balance: 25.5 } });
  s(200, { status: 'success', data: [{ capacity: '1', price: '4.2' }] }); });
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
process.env.DATAMART_API_KEY = 'k'; process.env.DATAMART_API_BASE_URL = `http://127.0.0.1:${fake.address().port}`;
const { start, stop, sql } = await import('./helpers.mjs'); const { checkNewSuppliers } = await import('../dist/server/services/orders.js');
test.before(start); test.after(async () => { await stop(); fake.close(); });
const row = async () => (await sql(`SELECT is_enabled, last_check_ok, balance_minor::int AS b FROM suppliers WHERE adapter = 'datamart'`))[0];
test('wrong key is reported, right key connects, then it is left alone', async () => {
  await checkNewSuppliers(); assert.deepEqual(await row(), { is_enabled: false, last_check_ok: false, b: null });
  good = true; await checkNewSuppliers(); assert.deepEqual(await row(), { is_enabled: false, last_check_ok: true, b: 2550 });
  const n = seen.length; await checkNewSuppliers(); assert.equal(seen.length, n); assert.ok(seen.every((x) => x.startsWith('GET ')), 'only reads');
});
