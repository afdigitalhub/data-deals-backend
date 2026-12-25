// Orders look after themselves: failed ones go again, unverified numbers are refunded, late payments are found, ready numbers are announced.
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
let mode = 'weeks'; const buys = [];
const fake = http.createServer((req, res) => {
  req.resume(); req.on('end', () => {
    const send = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url.startsWith('/api-buy-data')) {
      buys.push(req.headers['idempotency-key']);
      if (mode === 'weeks') return send(403, { error: 'number_not_verified', detail: 'Submitted for verification. Verification can take a few weeks.' });
      if (mode === 'fail') return send(400, { error: 'bundle_unavailable', detail: 'Bundle not available' });
      return send(200, { order_id: 'DS-' + buys.length, status: 'delivered', amount_charged: 8 });
    }
    if (req.url.startsWith('/api-catalog')) return send(200, { services: { data_bundles: { items: [1, 2, 5, 10].map((g, i) => ({ network: 'MTN', bundle_gb: g, price: 8, product_id: `00000000-0000-0000-0000-00000000000${i}` })) } } });
    if (req.url.startsWith('/api-eligibility')) return send(200, { eligible: true });
    if (req.url.startsWith('/api-wallet')) return send(200, { balance: 500 });
    send(404, {});
  });
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
process.env.DATASIKA_API_KEY = 'ds-test-key';
process.env.DATASIKA_API_BASE_URL = `http://127.0.0.1:${fake.address().port}`;
const { start, stop, sql, makeOwner, liveDataProduct, checkout, payOrder, orderStatus, Client, mod } = await import('./helpers.mjs');
const care = await import('../dist/server/services/autocare.js');
let owner, product;
test.before(async () => {
  await start({ keepAuto: true }); owner = await makeOwner(); product = await liveDataProduct(owner, { network_code: 'MTN' });
  const s = (await sql(`UPDATE suppliers SET is_enabled = true WHERE adapter = 'datasika' RETURNING id`))[0];
  await owner.put('/api/admin/routing', { default_supplier_id: null, networks: { MTN: Number(s.id), AT: null, TELECEL: null } });
  await sql(`UPDATE products SET supplier_product_code = COALESCE(supplier_product_code, (data_mb / 1024)::text) WHERE id = $1`, [product.id]);
});
test.after(async () => { await stop(); fake.close(); });
const due = async () => { await sql(`UPDATE jobs SET run_at = now() WHERE status = 'pending' AND type = 'fulfil'`); await mod.jobs.drainJobs(); };
const buy = async (phone) => { const r = await checkout(new Client(), product, { recipient_phone: phone }); assert.equal(r.status, 200, JSON.stringify(r.data)); await payOrder(r.data.reference); await mod.jobs.drainJobs(); return r.data.reference; };
const refunds = (ref) => sql(`SELECT r.* FROM refunds r JOIN orders o ON o.id = r.order_id WHERE o.reference = $1`, [ref]);

test('a number that still needs verification is refunded once, by itself, and followed until it is ready', async () => {
  mode = 'weeks'; const ref = await buy('0241270101');
  assert.equal(await orderStatus(ref), 'refund_pending');
  let rf = await refunds(ref); assert.equal(rf.length, 1); assert.equal(rf[0].status, 'processing'); assert.equal(rf[0].reviewed_by_user_id, null);
  const id = (await sql('SELECT id FROM orders WHERE reference = $1', [ref]))[0].id;
  await care.autoRefund(id); await care.autoRefund(id);
  assert.equal((await refunds(ref)).length, 1, 'never twice');
  assert.equal((await owner.post(`/api/admin/orders/${ref}/refund`, { reason: 'again please' })).status, 409, 'the admin cannot refund it a second time');
  const w = async () => (await sql('SELECT status FROM number_watch WHERE order_id = $1', [id]))[0].status;
  assert.equal(await w(), 'waiting');
  await sql(`UPDATE number_watch SET created_at = now() - interval '2 hours'`);
  await care.checkWatchedNumbers(async () => ({ status: 'not_verified', pending: true })); assert.equal(await w(), 'waiting');
  await care.checkWatchedNumbers(async () => ({ status: 'verified' })); assert.equal(await w(), 'waiting', 'looked at only every 6 hours');
  await sql(`UPDATE number_watch SET checked_at = now() - interval '7 hours'`);
  await care.checkWatchedNumbers(async () => ({ status: 'verified' })); assert.equal(await w(), 'ready');
});
test('a failed delivery goes again by itself and arrives; the customer is never told it failed', async () => {
  mode = 'fail'; const n = buys.length; const ref = await buy('0241270102');
  assert.equal(await orderStatus(ref), 'queued'); assert.equal(buys.length, n + 1);
  mode = 'ok'; await due(); assert.equal(await orderStatus(ref), 'successful'); assert.equal(buys.length, n + 2);
  await due(); assert.equal(buys.length, n + 2, 'nothing more is sent'); assert.equal(new Set(buys).size, buys.length, 'each try has its own number');
});
test('it stops after two more tries and goes to the admin, without a refund', async () => {
  mode = 'fail'; const n = buys.length; const ref = await buy('0241270103');
  for (let i = 0; i < 5; i++) await due();
  assert.equal(await orderStatus(ref), 'failed'); assert.equal(buys.length, n + 3); assert.equal((await refunds(ref)).length, 0);
});
test('the owner can switch both off', async () => {
  const cur = (await owner.get('/api/admin/settings')).data.settings.limits;
  assert.equal(cur.auto_retry_failed, 2); assert.equal(cur.auto_refund_number, true);
  const r = await owner.put('/api/admin/settings/limits', { ...cur, auto_retry_failed: 0, auto_refund_number: false }); assert.equal(r.status, 200, JSON.stringify(r.data));
  mode = 'fail'; assert.equal(await orderStatus(await buy('0241270104')), 'failed');
  mode = 'weeks'; const ref = await buy('0241270105'); assert.equal(await orderStatus(ref), 'needs_review'); assert.equal((await refunds(ref)).length, 0);
  assert.equal((await owner.put('/api/admin/settings/limits', cur)).status, 200);
});
test('if Paystack refuses the refund, it waits in the admin refund list', async () => {
  const p = mod.provider.paymentProvider(); const real = p.refund; p.refund = async () => ({ ok: false, refundId: null, status: null, message: 'Insufficient balance' });
  try { mode = 'weeks'; const ref = await buy('0241270106'); assert.equal(await orderStatus(ref), 'failed');
    const rf = await refunds(ref); assert.deepEqual(rf.map((x) => x.status).sort(), ['failed', 'requested']); } finally { p.refund = real; }
});
test('a payment first called failed is found when it is approved late', async () => {
  mode = 'ok'; const r = await checkout(new Client(), product, { recipient_phone: '0241270107' }); const ref = r.data.reference;
  await sql(`UPDATE payments SET status = 'failed', verified_at = now() - interval '40 minutes' WHERE order_id = (SELECT id FROM orders WHERE reference = $1)`, [ref]);
  await sql(`UPDATE orders SET status = 'payment_failed' WHERE reference = $1`, [ref]);
  const pr = (await sql(`SELECT provider_reference FROM payments WHERE order_id = (SELECT id FROM orders WHERE reference = $1)`, [ref]))[0].provider_reference;
  const p = mod.provider.paymentProvider(); const real = p.verify; const amt = (await sql('SELECT total_minor FROM orders WHERE reference = $1', [ref]))[0].total_minor;
  p.verify = async (x) => (x === pr ? { found: true, status: 'success', amountMinor: Number(amt), currency: 'GHS', channel: 'mobile_money', gatewayResponse: 'Approved', feesMinor: 0, paidAt: new Date().toISOString() } : real.call(p, x));
  try { await mod.orders.reconcileOpenPayments(); await mod.jobs.drainJobs(); } finally { p.verify = real; }
  assert.equal(await orderStatus(ref), 'successful');
});
