import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
const { interpretDatabosshubOrder, interpretDatabosshubStatus, adapterFor, databosshubLines } = await import('../dist/server/suppliers/adapters.js');

test('databosshub: order outcomes are strict and never guess', () => {
  assert.equal(interpretDatabosshubOrder(200, { reference: 'A1', status: 'pending' }).outcome, 'pending');
  assert.equal(interpretDatabosshubOrder(201, { data: { reference: 'A1', status: 'processing', price: 4.5 } }).costMinor, 450);
  assert.equal(interpretDatabosshubOrder(200, { reference: 'A1', status: 'completed' }).outcome, 'success');
  assert.equal(interpretDatabosshubOrder(200, { reference: 'A1', status: 'failed' }).outcome, 'failed');
  assert.equal(interpretDatabosshubOrder(200, { message: 'ok' }).outcome, 'unknown');
  assert.equal(interpretDatabosshubOrder(200, { success: false, message: 'Insufficient balance' }).lowBalance, true);
  assert.equal(interpretDatabosshubOrder(402, { message: 'Insufficient wallet balance' }).lowBalance, true);
  assert.equal(interpretDatabosshubOrder(422, { message: 'bad plan' }).outcome, 'failed');
  for (const h of [500, 502, 408, 409, 0]) assert.equal(interpretDatabosshubOrder(h, null).outcome, 'unknown');
});

test('databosshub: status mapping', () => {
  assert.equal(interpretDatabosshubStatus(200, { reference: 'A', status: 'delivered' }, 'A').outcome, 'success');
  assert.equal(interpretDatabosshubStatus(200, { data: { reference: 'A', status: 'refunded' } }, 'A').outcome, 'failed');
  assert.equal(interpretDatabosshubStatus(200, { data: [{ reference: 'A', status: 'pending_manual' }] }, 'A').outcome, 'pending');
  assert.equal(interpretDatabosshubStatus(404, null, 'A').outcome, 'pending');
  assert.equal(interpretDatabosshubStatus(503, null, 'A').outcome, 'unknown');
});

test('databosshub: adapter sends the documented request to a fake server', async () => {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
      seen.push({ m: req.method, u: req.url, key: req.headers['x-api-key'], b });
      res.setHeader('content-type', 'application/json');
      if (req.url.startsWith('/balance')) return res.end(JSON.stringify({ success: true, balance: 5.6 }));
      if (req.url.startsWith('/bundles')) return res.end(JSON.stringify({ success: true, result: { bundles: [{ network: 'MTN', plan: '1 GB', reseller_price: '4.10' }, { network: 'MTN', plan: '2GB', your_price: 8 }, { network: 'MTN Unverified', plan: '2GB', price: 1 }, { network: 'Telecel', plan: '2GB', price: 8 }, { network: 'AT', plan: '2GB', price: 8 }] } }));
      if (req.url === '/order') return res.end(JSON.stringify({ reference: 'R9', status: 'pending' }));
      res.statusCode = 404; res.end('{}');
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  process.env.DBTEST_API_KEY = 'test-key-not-real';
  process.env.DBTEST_MTN_NETWORK = 'MTN';
  process.env.DBTEST_API_BASE_URL = `http://127.0.0.1:${srv.address().port}`;
  try {
    const a = adapterFor('databosshub:DBTEST');
    assert.deepEqual(a.missingConfig(), []);
    const t = await a.testConnection();
    assert.equal(t.ok, true); assert.equal(t.balanceMinor, 560);
    const r = await a.deliver({ requestId: 'x1', kind: 'data', network: 'MTN', recipient: '0241234567', productCode: '2', faceValueMinor: null });
    assert.equal(r.outcome, 'pending'); assert.equal(r.supplierReference, 'R9');
    const order = seen.find((s) => s.u === '/order');
    assert.equal(order.key, 'test-key-not-real');
    assert.deepEqual(JSON.parse(order.b), { network: 'MTN', data_plan: '2GB', beneficiary: '0241234567' });
    const none = await a.deliver({ requestId: 'x2', kind: 'data', network: 'AT', recipient: '0241234567', productCode: '9', faceValueMinor: null });
    assert.equal(none.outcome, 'failed');
    assert.equal(a.unsupported({ requestId: 'x', kind: 'airtime', network: 'MTN', recipient: '0', productCode: null, faceValueMinor: 500 }) !== null, true);
    const p = await a.priceList(); assert.equal(p.ok, true); assert.equal(p.items.filter((x) => x.network === 'MTN').length, 2); assert.equal(p.items.find((x) => x.network === 'MTN' && x.gb === 1).priceMinor, 410);
    process.env.DATABOSSHUB_API_KEY = 'test-key-not-real'; process.env.DATABOSSHUB_API_BASE_URL = process.env.DBTEST_API_BASE_URL; const n = seen.length;
    const lines = await databosshubLines(); assert.equal(lines.length, 4); assert.ok(lines[0].items.some((x) => x === 'MTN 1GB 4.10')); assert.ok(seen.slice(n).every((s) => s.u.startsWith('/bundles')), 'only the price list is read');
    assert.ok(!JSON.stringify(lines).includes('test-key'), 'the key is never in the result');
  } finally { srv.close(); }
});
