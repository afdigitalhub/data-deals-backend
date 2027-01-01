// DataMart's number check: asked before payment, many numbers in one question, and a good number is never refused by a guess.
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
const asked = []; let mode = 'ok', delay = 0;
const srv = http.createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', async () => { if (delay) await new Promise((r) => setTimeout(r, delay));
  res.setHeader('content-type', 'application/json'); if (!req.url.endsWith('/verify-number/bulk')) { res.statusCode = 404; return res.end('{}'); }
  const numbers = JSON.parse(b).numbers; asked.push(numbers); if (mode === 'down') { res.statusCode = 503; return res.end(JSON.stringify({ status: 'error', code: 'VERIFY_UNAVAILABLE' })); }
  if (mode === 'flaky' && asked.length === 1) return res.end(JSON.stringify({ status: 'success', results: numbers.map((n) => ({ number: n, normalized: n, accepted: false, reason: 'check_unavailable' })) }));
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
test('the check page waits for a slow answer, says "checking" when there is none, and never shuts anyone out', async () => {
  const security = await import('../dist/server/http/security.js'); clearDatamartNumbers(); mode = 'ok'; const c = new Client(); const ask = (phone, h, who = c) => who.post('/api/public/number-check', { phone, network: 'MTN' }, h);
  delay = 4500; assert.equal((await ask('0241500001')).data.state, 'verified', 'four and a half seconds is waited for'); delay = 0;
  assert.equal((await ask('0241500088')).data.state, 'checking', 'no clear answer'); assert.equal((await ask('0241500088')).data.blocked, false);
  asked.length = 0; clearDatamartNumbers(); mode = 'flaky'; assert.equal((await ask('0241500002')).data.state, 'verified', 'asked once more'); assert.equal(asked.length, 2); mode = 'ok';
  process.env.RATE_LIMITS = 'on'; security.resetRateLimits();
  try {
    const h = { 'x-forwarded-for': '203.0.113.41' }; let over = 0; for (let i = 0; i < 60; i++) { const r = await ask('0241500001', h); if (r.status === 429) { over++; assert.match(r.data.error.message, /Please wait/); } }
    assert.equal(over, 20, 'forty in ten minutes'); assert.equal((await c.get('/api/public/delivery', h)).status, 200, 'going over does not shut him out of the website');
    for (let i = 0; i < 60; i++) assert.equal((await ask('0241500001', { 'x-forwarded-for': '203.0.113.42' }, owner)).status, 200, 'the team has no limit');
  } finally { delete process.env.RATE_LIMITS; security.resetRateLimits(); }
});
test('many numbers in one check: one question to the supplier, wrong and repeated numbers handled, other networks not asked', async () => {
  clearDatamartNumbers(); mode = 'ok'; delay = 0; asked.length = 0; const ask = (numbers) => new Client().post('/api/public/number-check/many', { numbers });
  const good = Array.from({ length: 10 }, (_, i) => `02413000${10 + i}`); const r = await ask([...good, '+233 24 130 0010', '0241300099', '0271300001', '12345']); assert.equal(r.status, 200);
  const by = Object.fromEntries(r.data.results.map((x) => [x.phone, x.state])); assert.equal(r.data.results.length, 13, 'a repeated number counts once'); for (const g of good) assert.equal(by[g], 'verified');
  assert.equal(by['0241300099'], 'unverified'); assert.equal(by['0271300001'], 'other'); assert.equal(by['12345'], 'invalid'); assert.equal(asked.length, 1); assert.equal(asked[0].length, 11);
  assert.equal((await ask(['0241300088'])).data.results[0].state, 'checking'); assert.equal((await ask([])).status, 400); assert.equal((await ask(Array.from({ length: 51 }, (_, i) => `02414000${10 + i}`))).status, 400);
});
test('with "stop Checking numbers too" on, a supplier that gives no answer holds the customer only for a moment, not for ever', async () => {
  const cur = (await owner.get('/api/admin/settings')).data.settings.limits; assert.equal((await owner.put('/api/admin/settings/limits', { ...cur, block_unverified: true, block_checking: true })).status, 200);
  clearDatamartNumbers(); asked.length = 0; mode = 'ok'; delay = 2200; const c = new Client(); const look = async () => (await c.post('/api/checkout/recipient-check', { phone: '0241600088', network: 'MTN' })).data;
  const first = await look(); assert.equal(first.slow, true); assert.equal(first.blocked, true); await new Promise((r) => setTimeout(r, 3500)); delay = 0; const n = asked.length;
  const next = await look(); assert.equal(next.slow, undefined); assert.equal(next.blocked, false, 'he can pay'); assert.equal(asked.length, n, 'not asked again straight away');
  assert.ok((await checkout(c, bundle, { recipient_phone: '0241600088' })).status < 300);
  await owner.put('/api/admin/settings/limits', cur);
});
