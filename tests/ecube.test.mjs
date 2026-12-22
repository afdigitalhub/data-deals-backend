import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
const { interpretEcubeOrder, interpretEcubeStatus, adapterFor } = await import('../dist/server/suppliers/adapters.js');

test('ecube: order outcomes are strict and never guess', () => {
  const ok = { success: true, data: { reference: 'DS-A1', orderStatus: 'processing', isCompleted: false, price: 22.5 } };
  assert.equal(interpretEcubeOrder(201, ok).outcome, 'pending');
  assert.equal(interpretEcubeOrder(201, ok).costMinor, 2250);
  assert.equal(interpretEcubeOrder(201, { success: true, data: { reference: 'DS-A1', orderStatus: 'completed', isCompleted: true } }).outcome, 'success');
  assert.equal(interpretEcubeOrder(200, { success: true, data: { reference: 'DS-A1', orderStatus: 'failed' } }).outcome, 'failed');
  assert.equal(interpretEcubeOrder(200, { success: true }).outcome, 'unknown');
  assert.equal(interpretEcubeOrder(400, { success: false, message: 'Insufficient wallet balance' }).lowBalance, true);
  assert.equal(interpretEcubeOrder(422, { success: false, message: 'bad capacity' }).outcome, 'failed');
  for (const h of [500, 503, 408, 409, 0]) assert.equal(interpretEcubeOrder(h, null).outcome, 'unknown');
});

test('ecube: status mapping', () => {
  assert.equal(interpretEcubeStatus(200, { success: true, data: { reference: 'A', orderStatus: 'completed', isCompleted: true } }, 'A').outcome, 'success');
  assert.equal(interpretEcubeStatus(200, { success: true, data: { reference: 'A', orderStatus: 'failed' } }, 'A').outcome, 'failed');
  assert.equal(interpretEcubeStatus(200, { success: true, data: { reference: 'A', orderStatus: 'pending' } }, 'A').outcome, 'pending');
  assert.equal(interpretEcubeStatus(404, null, 'A').outcome, 'pending');
  assert.equal(interpretEcubeStatus(502, null, 'A').outcome, 'unknown');
});

test('ecube: adapter sends the documented request to a fake server', async () => {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
      seen.push({ m: req.method, u: req.url, key: req.headers['x-api-key'], b });
      res.setHeader('content-type', 'application/json');
      if (req.url.startsWith('/developer/data-packages')) return res.end(JSON.stringify({ success: true, data: [{ capacity: '1', mb: '1024', price: '4.50', network: 'MTN', pricePerGB: '4.50' }, { capacity: '5', mb: '5120', price: '22.50', network: 'MTN', pricePerGB: '4.50' }], meta: { totalPackages: 2 } }));
      if (req.url === '/create_order') { res.statusCode = 201; return res.end(JSON.stringify({ success: true, data: { reference: 'DS-X1', orderStatus: 'processing', isCompleted: false, price: 22.5 } })); }
      if (req.url.startsWith('/order-status/')) return res.end(JSON.stringify({ success: true, data: { reference: 'DS-X1', orderStatus: 'completed', isCompleted: true } }));
      res.statusCode = 404; res.end('{}');
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  process.env.ECTEST_API_KEY = 'test-key-not-real';
  process.env.ECTEST_API_BASE_URL = `http://127.0.0.1:${srv.address().port}`;
  try {
    const a = adapterFor('ecube:ECTEST');
    assert.deepEqual(a.missingConfig(), []);
    assert.equal((await a.testConnection()).ok, true);
    const r = await a.deliver({ requestId: 'x1', kind: 'data', network: 'MTN', recipient: '0551234567', productCode: '5', faceValueMinor: null });
    assert.equal(r.outcome, 'pending'); assert.equal(r.supplierReference, 'DS-X1');
    const order = seen.find((s) => s.u === '/create_order');
    assert.equal(order.key, 'test-key-not-real');
    assert.deepEqual(JSON.parse(order.b), { phoneNumber: '0551234567', network: 'mtn', capacity: 5, idempotencyKey: 'aig-x1' });
    const none = await a.deliver({ requestId: 'x2', kind: 'data', network: 'MTN', recipient: '0551234567', productCode: '7', faceValueMinor: null });
    assert.equal(none.outcome, 'failed');
    assert.equal(seen.filter((s) => s.u === '/create_order').length, 1, 'no order sent for an unknown size');
    assert.equal((await a.checkStatus({}, 'DS-X1')).outcome, 'success');
    assert.notEqual(a.unsupported({ requestId: 'x', kind: 'data', network: 'MTN', recipient: '0', productCode: '1.5', faceValueMinor: null }), null);
    assert.equal((await a.priceList()).items.length >= 2, true);
  } finally { srv.close(); }
});
