// Orders the supplier delivers late turn Delivered by themselves: still sending, under review, or first called failed. Nothing is ever sent again.
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
const status = {}; let buys = 0, checks = 0, n = 0;
const fake = http.createServer((req, res) => {
  let body = ''; req.on('data', (c) => (body += c)); req.on('end', () => {
    const send = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url.startsWith('/api-buy-data')) { buys++; const id = `DS-L${++n}`; status[id] = 'processing'; return send(200, { order_id: id, status: 'Pending', amount_charged: 8 }); }
    if (req.url.startsWith('/api-order-status')) { checks++; const id = new URL(req.url, 'http://x').searchParams.get('order_id'); if (status[id] === 'down') return send(500, { error: 'x' }); return send(200, { order_id: id, status: status[id] }); }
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
const { recheckOpenDeliveries } = mod.orders ?? await import('../dist/server/services/orders.js');
let owner, product;
test.before(async () => {
  await start(); owner = await makeOwner(); product = await liveDataProduct(owner, { network_code: 'MTN' });
  const s = (await sql(`UPDATE suppliers SET is_enabled = true WHERE adapter = 'datasika' RETURNING id`))[0];
  assert.equal((await owner.put('/api/admin/routing', { default_supplier_id: null, networks: { MTN: Number(s.id), AT: null, TELECEL: null } })).status, 200);
  await sql(`UPDATE products SET supplier_product_code = COALESCE(supplier_product_code, (data_mb / 1024)::text) WHERE id = $1`, [product.id]);
});
test.after(async () => { await stop(); fake.close(); });
const buy = async (phone) => { const r = await checkout(new Client(), product, { recipient_phone: phone }); assert.equal(r.status, 200, JSON.stringify(r.data)); await payOrder(r.data.reference); await mod.jobs.drainJobs(); return { ref: r.data.reference, ds: `DS-L${n}` }; };
/** Pretend the request went out some hours ago and the last answer is old. */
const age = (ref, h) => sql(`UPDATE delivery_attempts SET started_at = now() - make_interval(hours => $2), completed_at = CASE WHEN completed_at IS NULL THEN NULL ELSE now() - interval '1 hour' END, response_summary = response_summary - 'checkedAt' WHERE order_id = (SELECT id FROM orders WHERE reference = $1)`, [ref, h]);

test('an order the supplier finishes after 10 hours turns Delivered by itself', async () => {
  const o = await buy('0241280001'); assert.equal(await orderStatus(o.ref), 'processing');
  await age(o.ref, 10); await recheckOpenDeliveries();
  assert.equal(await orderStatus(o.ref), 'processing', 'supplier still working: no false review');
  const c = checks; await recheckOpenDeliveries(); assert.equal(checks, c, 'not asked again straight away');
  status[o.ds] = 'delivered'; await age(o.ref, 10); await recheckOpenDeliveries();
  assert.equal(await orderStatus(o.ref), 'successful');
});
const event = async (ref) => (await sql(`SELECT event_type FROM order_events WHERE order_id = (SELECT id FROM orders WHERE reference = $1) AND to_status IS NOT NULL ORDER BY id DESC LIMIT 1`, [ref]))[0].event_type;
const review = (ref, type = 'review_required') => sql(`WITH o AS (UPDATE orders SET status = 'needs_review' WHERE reference = $1 RETURNING id) INSERT INTO order_events (order_id, from_status, to_status, event_type, message, actor_type) SELECT id, 'processing', 'needs_review', $2, 'x', 'system' FROM o`, [ref, type]);
test('while the supplier says it is working on it, it stays Sending however long it takes, and still turns Delivered by itself', async () => {
  const o = await buy('0241280002'); await age(o.ref, 26); await recheckOpenDeliveries();
  assert.equal(await orderStatus(o.ref), 'processing', 'a day old, but the supplier has it');
  await age(o.ref, 120); await recheckOpenDeliveries(); assert.equal(await orderStatus(o.ref), 'processing', 'five days old and the supplier still has it');
  status[o.ds] = 'delivered'; await age(o.ref, 121); await recheckOpenDeliveries();
  assert.equal(await orderStatus(o.ref), 'successful');
});
test('an order under review that the supplier is sending goes back to Sending by itself; one the admin put there stays', async () => {
  const a = await buy('0241280092'); await review(a.ref); await age(a.ref, 80); await recheckOpenDeliveries();
  assert.equal(await orderStatus(a.ref), 'processing'); assert.equal(await event(a.ref), 'supplier_sending');
  await review(a.ref, 'marked_registering'); await age(a.ref, 81); await recheckOpenDeliveries(); assert.equal(await orderStatus(a.ref), 'needs_review', 'the admin decides');
  const r = await owner.post(`/api/admin/orders/${a.ref}/sending`, {}); assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(await orderStatus(a.ref), 'processing');
  status[a.ds] = 'delivered'; await age(a.ref, 82); await recheckOpenDeliveries(); assert.equal(await orderStatus(a.ref), 'successful');
});
test('no clear answer for a day goes under review, but one bad minute at the supplier does not', async () => {
  const o = await buy('0241280093'); await age(o.ref, 30); await recheckOpenDeliveries(); assert.equal(await orderStatus(o.ref), 'processing');
  status[o.ds] = 'down'; await age(o.ref, 31); await recheckOpenDeliveries(); assert.equal(await orderStatus(o.ref), 'processing', 'it said it was working a moment ago');
  await sql(`UPDATE delivery_attempts SET response_summary = response_summary || '{"workingAt":"2020-01-01T00:00:00Z"}' WHERE order_id = (SELECT id FROM orders WHERE reference = $1)`, [o.ref]); await age(o.ref, 32); await recheckOpenDeliveries();
  assert.equal(await orderStatus(o.ref), 'needs_review'); status[o.ds] = 'delivered'; await age(o.ref, 33); await recheckOpenDeliveries(); assert.equal(await orderStatus(o.ref), 'successful');
});
test('an order sending for over a day can be settled by the admin after asking the supplier, a fresh one cannot', async () => {
  const o = await buy('0241280094'); const act = async () => (await owner.get(`/api/admin/orders/${o.ref}`)).data.actions; const fail = (b) => owner.post(`/api/admin/orders/${o.ref}/refund-needed`, b);
  assert.equal((await act()).refundNeeded, false); assert.equal((await act()).markFailed, false); assert.notEqual((await fail({ note: 'Not delivered', supplierChecked: true })).status, 200);
  await sql(`UPDATE orders SET paid_at = now() - interval '26 hours', created_at = now() - interval '26 hours' WHERE reference = $1`, [o.ref]);
  const a = await act(); assert.equal(a.refundNeeded, true); assert.equal(a.markFailed, true); assert.equal(a.recordDelivery, true); assert.equal(a.supplierCheckRequired, true);
  assert.equal((await fail({ note: 'Not delivered' })).status, 409, 'must say the supplier was asked'); assert.equal(await orderStatus(o.ref), 'processing');
  assert.equal((await fail({ note: 'Not delivered', supplierChecked: true })).status, 200); assert.equal(await orderStatus(o.ref), 'failed'); assert.equal((await sql(`SELECT count(*)::int AS n FROM refunds WHERE order_id = (SELECT id FROM orders WHERE reference = $1)`, [o.ref]))[0].n, 1);
  status[o.ds] = 'failed';
});
test('called failed first, delivered later: corrected once, and a refunded order is left alone', async () => {
  const a = await buy('0241280003'); const b = await buy('0241280004');
  status[a.ds] = status[b.ds] = 'failed'; await age(a.ref, 2); await age(b.ref, 2); await recheckOpenDeliveries();
  assert.equal(await orderStatus(a.ref), 'failed'); assert.equal(await orderStatus(b.ref), 'failed');
  await age(a.ref, 3); await recheckOpenDeliveries(); assert.equal(await orderStatus(a.ref), 'failed', 'still failed at the supplier');
  await sql(`UPDATE orders SET status = 'refunded' WHERE reference = $1`, [b.ref]);
  status[a.ds] = status[b.ds] = 'delivered'; await age(a.ref, 4); await age(b.ref, 4); await recheckOpenDeliveries();
  assert.equal(await orderStatus(a.ref), 'successful'); assert.equal(await orderStatus(b.ref), 'refunded');
  const ev = await sql(`SELECT count(*)::int AS n FROM order_events e JOIN orders o ON o.id = e.order_id WHERE o.reference = $1 AND e.event_type = 'delivered'`, [a.ref]).catch(() => null);
  if (ev) assert.equal(ev[0].n, 1);
  assert.equal(buys, 7, 'nothing was sent a second time');
});
test('orders waiting too long: one ready message for the supplier, only the stuck ones, for the team only', async () => {
  const a = await buy('0241280201'); const b = await buy('0241280202'); await age(a.ref, 30); await age(b.ref, 2);
  await sql('UPDATE orders SET is_test = false WHERE reference = ANY($1)', [[a.ref, b.ref]]);
  const w = async (h) => { const r = await owner.get(`/api/admin/supplier-waiting?hours=${h}`); assert.equal(r.status, 200); return r.data.suppliers.find((s) => s.name === 'Data Sika') ?? { count: 0, text: '', codes: '' }; };
  const s = await w(24); assert.match(s.text, new RegExp(a.ds)); assert.ok(!s.text.includes(b.ds), 'a fresh order is not reported'); assert.ok(s.codes.split('\n').includes(a.ds)); assert.equal(s.count, s.codes.split('\n').length);
  assert.ok(!s.text.includes('0241280201'), 'no customer number in the message');
  status[a.ds] = 'delivered'; await recheckOpenDeliveries(); assert.equal(await orderStatus(a.ref), 'successful'); assert.ok(!(await w(24)).codes.includes(a.ds), 'gone once delivered'); assert.equal(await orderStatus(b.ref), 'processing', 'nothing is changed by looking');
  assert.ok([401, 403, 404].includes((await new Client().get('/api/admin/supplier-waiting')).status));
});
