// A new number Data Sika is still checking: the paid order waits, is sent by itself when the check ends, and is never sent twice.
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
let mode = 'checking'; const buys = [];
const fake = http.createServer((req, res) => {
  let body = ''; req.on('data', (c) => (body += c)); req.on('end', () => {
    const send = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url.startsWith('/api-buy-data')) {
      buys.push(req.headers['idempotency-key']);
      if (mode === 'checking') return send(503, { error: 'number_check_unavailable', detail: "We couldn't verify this number right now. Please try again shortly." });
      if (mode === 'weeks') return send(403, { error: 'number_not_verified', detail: 'Submitted for verification. Verification can take a few weeks.' });
      return send(200, { order_id: 'DS-1', status: 'delivered', amount_charged: 8 });
    }
    if (req.url.startsWith('/api-catalog')) return send(200, { services: { data_bundles: { items: [1, 2, 5, 10].map((g) => ({ network: 'MTN', bundle_gb: g, price: 8, product_id: `00000000-0000-0000-0000-0000000000${String(g).padStart(2, '0')}` })) } } });
    if (req.url.startsWith('/api-eligibility')) return send(200, { eligible: true });
    if (req.url.startsWith('/api-wallet')) return send(200, { balance: 500 });
    send(404, {});
  });
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
process.env.DATASIKA_API_KEY = 'ds-test-key';
process.env.DATASIKA_API_BASE_URL = `http://127.0.0.1:${fake.address().port}`;
const { start, stop, sql, makeOwner, liveDataProduct, checkout, payOrder, orderStatus, Client, mod } = await import('./helpers.mjs');
let owner, product;
test.before(async () => {
  await start(); owner = await makeOwner(); product = await liveDataProduct(owner, { network_code: 'MTN' });
  const s = (await sql(`UPDATE suppliers SET is_enabled = true WHERE adapter = 'datasika' RETURNING id`))[0];
  const r = await owner.put('/api/admin/routing', { default_supplier_id: null, networks: { MTN: Number(s.id), AT: null, TELECEL: null } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  await sql(`UPDATE products SET supplier_product_code = COALESCE(supplier_product_code, (data_mb / 1024)::text) WHERE id = $1`, [product.id]);
});
test.after(async () => { await stop(); fake.close(); });
const due = () => sql(`UPDATE jobs SET run_at = now() WHERE status = 'pending' AND type = 'fulfil'`);
const buy = async (phone) => { const r = await checkout(new Client(), product, { recipient_phone: phone }); assert.equal(r.status, 200, JSON.stringify(r.data)); await payOrder(r.data.reference); await mod.jobs.drainJobs(); return r.data.reference; };

test('waits while checking, then goes out once and stays delivered', async () => {
  const ref = await buy('0241270001');
  assert.equal(await orderStatus(ref), 'queued', 'waiting, not failed');
  assert.equal(buys.length, 1);
  const j = (await sql(`SELECT extract(epoch FROM run_at - now()) AS s FROM jobs WHERE unique_key LIKE 'retrylater:%' AND status = 'pending'`));
  assert.equal(j.length, 1); assert.ok(j[0].s > 200 && j[0].s < 320, 'about 5 minutes');
  await due(); await mod.jobs.drainJobs(); assert.equal(await orderStatus(ref), 'queued'); assert.equal(buys.length, 2);
  mode = 'ok'; await due(); await mod.jobs.drainJobs();
  assert.equal(await orderStatus(ref), 'successful'); assert.equal(buys.length, 3);
  await due(); await mod.jobs.drainJobs(); assert.equal(buys.length, 3, 'nothing is sent again after delivery');
});
test('gives up after about an hour; a "weeks" answer goes to review at once; then the admin asks for the refund, and the customer can only when it shows Pending', async () => {
  mode = 'checking'; const before = buys.length; const ref = await buy('0241270002');
  for (let i = 0; i < 14; i++) { await due(); await mod.jobs.drainJobs(); }
  assert.equal(await orderStatus(ref), 'needs_review'); assert.equal(buys.length - before, 12);
  mode = 'weeks';
  const g = new Client(); const c = await checkout(g, product, { recipient_phone: '0241270003' }); const w = c.data.reference; const t = c.data.accessToken ?? c.data.access_token ?? c.data.token;
  await payOrder(w); await mod.jobs.drainJobs();
  assert.equal(await orderStatus(w), 'needs_review');
  const url = `/api/orders/${w}?t=${encodeURIComponent(t)}`;
  let v = (await g.get(url)).data.order;
  assert.equal(v.statusLabel, 'Reviewing'); assert.equal(v.refundOffer, null, 'no refund button while it shows Reviewing');
  // the admin taps Refund needed: no extra supplier question, because nothing is open there
  const rn = await owner.post(`/api/admin/orders/${ref}/refund-needed`, { note: 'Number not accepted' });
  assert.equal(rn.status, 200, JSON.stringify(rn.data)); assert.equal(await orderStatus(ref), 'failed');
  assert.equal((await sql(`SELECT count(*)::int AS n FROM refunds r JOIN orders o ON o.id = r.order_id WHERE o.reference = $1 AND r.status = 'requested'`, [ref]))[0].n, 1);
  // under Reviewing the customer cannot ask, however long it takes; once it shows Pending for 24 hours he can
  const body = { momo: '0551234567', name: 'Kofi Mensah', paid_time: 'about 11 am', txn_id: 'MP2612251100' };
  assert.equal((await g.post(`/api/orders/${w}/refund-request?t=${encodeURIComponent(t)}`, body)).status, 409);
  await sql('ALTER TABLE order_events DISABLE TRIGGER USER'); await sql(`UPDATE order_events SET created_at = now() - interval '30 hours' WHERE order_id = (SELECT id FROM orders WHERE reference = $1)`, [w]); await sql('ALTER TABLE order_events ENABLE TRIGGER USER');
  assert.equal((await g.post(`/api/orders/${w}/refund-request?t=${encodeURIComponent(t)}`, body)).status, 409);
  assert.equal((await owner.post('/api/admin/orders/bulk', { references: [w], action: 'failed', note: 'Number not accepted', supplier_checked: true })).data.ok, 1); await sql('ALTER TABLE order_events DISABLE TRIGGER USER'); await sql(`UPDATE order_events SET created_at = now() - interval '30 hours' WHERE order_id = (SELECT id FROM orders WHERE reference = $1)`, [w]); await sql('ALTER TABLE order_events ENABLE TRIGGER USER');
  v = (await g.get(url)).data.order; assert.equal(v.statusLabel, 'Pending'); assert.equal(v.refundOffer.canRequest, true);
  const ask = await g.post(`/api/orders/${w}/refund-request?t=${encodeURIComponent(t)}`, body);
  assert.equal(ask.status, 200, JSON.stringify(ask.data)); assert.equal(await orderStatus(w), 'failed');
});
