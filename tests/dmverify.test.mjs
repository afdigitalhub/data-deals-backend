// DataMart's number check: asked before payment, many numbers in one question, and a good number is never refused by a guess.
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
const asked = []; let mode = 'ok';
const srv = http.createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => {
  res.setHeader('content-type', 'application/json'); if (!req.url.endsWith('/verify-number/bulk')) { res.statusCode = 404; return res.end('{}'); }
  const numbers = JSON.parse(b).numbers; asked.push(numbers); if (mode === 'down') { res.statusCode = 503; return res.end(JSON.stringify({ status: 'error', code: 'VERIFY_UNAVAILABLE' })); }
  res.end(JSON.stringify({ status: 'success', results: numbers.map((n) => (n.endsWith('99') ? { number: n, normalized: n, accepted: false, reason: `The beneficiary phone number ${n} is not allowed.` } : n.endsWith('88') ? { number: n, normalized: n, accepted: false, reason: 'out of stock' } : { number: n, normalized: n, accepted: true, reason: null })) })); }); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
process.env.DMVER_API_KEY = 'test-key-not-real'; process.env.DMVER_API_BASE_URL = `http://127.0.0.1:${srv.address().port}`;
const { start, stop, sql, makeOwner, Client, liveDataProduct, checkout } = await import('./helpers.mjs');
const { checkNumber, clearDatamartNumbers, numberState } = await import('../dist/server/services/numbers.js'); const { clearEtaCache } = await import('../dist/server/services/eta.js');
let owner, bundle;
test.before(async () => { await start(); owner = await makeOwner(); bundle = await liveDataProduct(owner);
  const [s] = await sql(`INSERT INTO suppliers (code, name, adapter, is_enabled) VALUES ('dmver','DataMart','datamart:DMVER',true) RETURNING id`);
  assert.equal((await owner.put('/api/admin/routing', { default_supplier_id: Number(s.id), networks: { MTN: null, AT: null, TELECEL: null } })).status, 200); clearEtaCache(); });
test.after(async () => { await stop(); srv.close(); });

test('yes is verified, a plain no is stopped before payment', async () => {
  const c = new Client(); const ok = (await c.post('/api/checkout/recipient-check', { phone: '0241700001', network: 'MTN' })).data; assert.equal(ok.state, 'verified'); assert.equal(ok.blocked, false);
  const no = (await c.post('/api/checkout/recipient-check', { phone: '0241700099', network: 'MTN' })).data; assert.equal(no.state, 'unverified'); assert.equal(no.blocked, true);
  const pay = await checkout(c, bundle, { recipient_phone: '0241700099' }); assert.equal(pay.status, 422); assert.equal(pay.data.error.code, 'number_unverified');
  assert.ok((await checkout(c, bundle, { recipient_phone: '0241700001' })).status < 300);
});
test('many numbers go in one question, and an answer is remembered', async () => {
  clearDatamartNumbers(); asked.length = 0; const list = Array.from({ length: 30 }, (_, i) => `02418${String(i).padStart(5, '0')}`);
  const r = await Promise.all(list.map((p) => checkNumber(p, 'MTN'))); assert.ok(r.every((x) => x.status === 'verified')); assert.equal(asked.length, 1); assert.equal(asked[0].length, 30);
  await checkNumber(list[0], 'MTN'); assert.equal(asked.length, 1); await checkNumber('0271700001', 'AT'); assert.equal(asked.length, 1, 'MTN only');
});
test('no clear answer never refuses a customer', async () => {
  clearDatamartNumbers(); assert.equal(numberState(await checkNumber('0241700088', 'MTN')), 'new'); mode = 'down'; assert.equal(numberState(await checkNumber('0241700077', 'MTN')), 'new');
  assert.ok((await checkout(new Client(), bundle, { recipient_phone: '0241700066' })).status < 300);
  clearDatamartNumbers(); asked.length = 0; for (let i = 0; i < 12; i++) await checkNumber(`024190000${i % 10}`.slice(0, 9) + (i % 10), 'MTN'); assert.ok(asked.length <= 9, 'never over their limit'); mode = 'ok';
});
