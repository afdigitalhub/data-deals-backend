import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
const { interpretDatahubOrder, interpretDatahubStatus, adapterFor, ADAPTER_TYPES } = await import('../dist/server/suppliers/adapters.js');

test('datahub: order outcomes are strict and never guess', () => {
  const ok = { success: true, message: 'Order accepted and queued for delivery', data: { reference: 'DH-1', status: 'PROCESSING' }, balance: { previous: 50, current: 43 } };
  assert.equal(interpretDatahubOrder(200, ok).outcome, 'pending');
  assert.equal(interpretDatahubOrder(200, ok).supplierReference, 'DH-1');
  assert.equal(interpretDatahubOrder(200, { success: true, data: { reference: 'DH-1', status: 'SUCCESSFUL' } }).outcome, 'success');
  assert.equal(interpretDatahubOrder(200, { success: true, data: { reference: 'DH-1', status: 'FAILED' } }).outcome, 'failed');
  assert.equal(interpretDatahubOrder(200, { success: true, data: {} }).outcome, 'unknown', 'no reference: do not guess');
  assert.equal(interpretDatahubOrder(400, { success: false, message: 'Insufficient balance. Required: ₵7.00, Available: ₵5.00' }).lowBalance, true);
  assert.equal(interpretDatahubOrder(400, { success: false, message: 'Invalid recipient' }).outcome, 'failed');
  assert.equal(interpretDatahubOrder(404, { message: 'No bundle found for 10GB on MTN' }).outcome, 'failed');
  assert.equal(interpretDatahubOrder(422, { message: 'Phone number not verified' }).outcome, 'failed');
  for (const h of [500, 503, 408, 409, 0]) assert.equal(interpretDatahubOrder(h, null).outcome, 'unknown');
});

test('datahub: status mapping', () => {
  assert.equal(interpretDatahubStatus(200, { success: true, data: { reference: 'A', status: 'SUCCESSFUL' } }, 'A').outcome, 'success');
  for (const st of ['FAILED', 'REFUNDED', 'CANCELLED']) assert.equal(interpretDatahubStatus(200, { data: { status: st } }, 'A').outcome, 'failed');
  for (const st of ['INITIATED', 'PENDING', 'PROCESSING']) assert.equal(interpretDatahubStatus(200, { data: { status: st } }, 'A').outcome, 'pending');
  assert.equal(interpretDatahubStatus(404, null, 'A').outcome, 'pending');
  assert.equal(interpretDatahubStatus(502, null, 'A').outcome, 'unknown');
});

test('datahub: adapter is offered as a connection type and sends the documented request to a fake server', async () => {
  assert.ok(ADAPTER_TYPES.some((t) => t.type === 'datahub'));
  const seen = [];
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
      seen.push({ m: req.method, u: req.url, key: req.headers['x-api-key'], b });
      res.setHeader('content-type', 'application/json');
      if (req.url === '/verify') return res.end(JSON.stringify({ success: true, data: { exists: true, message: 'Number is verified in our system' } }));
      if (req.url === '/data-purchase') return res.end(JSON.stringify({ success: true, data: { reference: 'DH-X1', status: 'PROCESSING' }, balance: { previous: 20, current: 13 } }));
      if (req.url.startsWith('/order-status?reference=DH-X1')) return res.end(JSON.stringify({ success: true, data: { reference: 'DH-X1', status: 'SUCCESSFUL' } }));
      res.statusCode = 404; res.end('{}');
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  process.env.DHTEST_API_KEY = 'test-key-not-real';
  process.env.DHTEST_API_BASE_URL = `http://127.0.0.1:${srv.address().port}`;
  try {
    const a = adapterFor('datahub:DHTEST');
    assert.deepEqual(a.missingConfig(), []);
    assert.equal((await a.testConnection()).ok, true);
    const r = await a.deliver({ requestId: 'x1', kind: 'data', network: 'MTN', recipient: '0551234567', productCode: '5', faceValueMinor: null });
    assert.equal(r.outcome, 'pending'); assert.equal(r.supplierReference, 'DH-X1');
    const order = seen.find((s) => s.u === '/data-purchase');
    assert.equal(order.key, 'test-key-not-real');
    assert.deepEqual(JSON.parse(order.b), { networkKey: 'YELLO', recipient: '0551234567', capacity: '5', clientReference: 'aig-x1' });
    assert.equal((await a.checkStatus({}, 'DH-X1')).outcome, 'success');
    assert.notEqual(a.unsupported({ requestId: 'x', kind: 'data', network: 'MTN', recipient: '0', productCode: 'abc', faceValueMinor: null }), null);
    // MTN Express and BigTime are chosen with settings, not code
    process.env.DHTEST_MTN_NETWORK = 'mtn_xpress'; process.env.DHTEST_AT_NETWORK = 'AT_BIGTIME';
    await a.deliver({ requestId: 'x2', kind: 'data', network: 'MTN', recipient: '0551234567', productCode: '2', faceValueMinor: null });
    await a.deliver({ requestId: 'x3', kind: 'data', network: 'AT', recipient: '0271234567', productCode: '2', faceValueMinor: null });
    const sent = seen.filter((s) => s.u === '/data-purchase').map((s) => JSON.parse(s.b).networkKey);
    assert.deepEqual(sent, ['YELLO', 'MTN_XPRESS', 'AT_BIGTIME']);
  } finally { srv.close(); }
});

test('datahub: the wallet balance is read from /balance, a bad key is named, and an account without it still connects', async () => {
  let mode = 'ok';
  const srv = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/balance') {
      if (mode === 'ok') return res.end(JSON.stringify({ success: true, data: { balance: 152.5, currency: 'GHS' } }));
      if (mode === 'bad') { res.statusCode = 401; return res.end(JSON.stringify({ success: false, error: 'Invalid API key' })); }
      res.statusCode = 404; return res.end('{}');
    }
    res.end(JSON.stringify({ success: true, data: {} }));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  process.env.DHBAL_API_KEY = 'test-key-not-real'; process.env.DHBAL_API_BASE_URL = `http://127.0.0.1:${srv.address().port}`;
  try {
    const a = adapterFor('datahub:DHBAL');
    const r1 = await a.testConnection(); assert.equal(r1.ok, true); assert.equal(r1.balanceMinor, 15250);
    mode = 'bad'; const r2 = await a.testConnection(); assert.equal(r2.ok, false); assert.match(r2.message, /rejected the API key/);
    mode = 'none'; const r3 = await a.testConnection(); assert.equal(r3.ok, true); assert.equal(r3.balanceMinor, null);
  } finally { srv.close(); }
});
