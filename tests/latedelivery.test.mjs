// Orders the supplier delivers late turn Delivered by themselves: still sending, under review, or first called failed. Nothing is ever sent again.
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
const status = {}; let buys = 0, checks = 0, n = 0;
const fake = http.createServer((req, res) => {
  let body = ''; req.on('data', (c) => (body += c)); req.on('end', () => {
    const send = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url.startsWith('/api-buy-data')) { buys++; const id = `DS-L${++n}`; status[id] = 'processing'; return send(200, { order_id: id, status: 'Pending', amount_charged: 8 }); }
    if (req.url.startsWith('/api-order-status')) { checks++; const id = new URL(req.url, 'http://x').searchParams.get('order_id'); return send(200, { order_id: id, status: status[id] }); }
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
test('while the supplier says it is working on it, it stays Sending for 3 days, then goes under review, and still turns Delivered by itself', async () => {
  const o = await buy('0241280002'); await age(o.ref, 26); await recheckOpenDeliveries();
  assert.equal(await orderStatus(o.ref), 'processing', 'a day old, but the supplier has it: nothing for the admin to do');
  await age(o.ref, 73); await recheckOpenDeliveries();
  assert.equal(await orderStatus(o.ref), 'needs_review');
  status[o.ds] = 'delivered'; await age(o.ref, 75); await recheckOpenDeliveries();
  assert.equal(await orderStatus(o.ref), 'successful');
});
test('an old order the admin moves to Sending stays there for a week, keeps its reference, and still finishes by itself', async () => {
  const o = await buy('0241280092'); await age(o.ref, 74); await recheckOpenDeliveries(); assert.equal(await orderStatus(o.ref), 'needs_review');
  const ref = async () => (await sql(`SELECT supplier_reference AS r FROM delivery_attempts WHERE order_id = (SELECT id FROM orders WHERE reference = $1)`, [o.ref]))[0].r; const was = await ref(); assert.ok(was);
  const r = await owner.post(`/api/admin/orders/${o.ref}/sending`, {}); assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.tracked, true); await mod.jobs.drainJobs(); await age(o.ref, 76); await recheckOpenDeliveries();
  assert.equal(await orderStatus(o.ref), 'processing', 'not put back under review'); assert.equal(await ref(), was);
  await sql('ALTER TABLE order_events DISABLE TRIGGER USER'); await sql(`UPDATE order_events SET created_at = now() - interval '8 days' WHERE event_type = 'admin_sending'`); await sql('ALTER TABLE order_events ENABLE TRIGGER USER'); await age(o.ref, 80); await recheckOpenDeliveries(); assert.equal(await orderStatus(o.ref), 'needs_review', 'a week later he is asked again');
  status[o.ds] = 'delivered'; await age(o.ref, 81); await recheckOpenDeliveries(); assert.equal(await orderStatus(o.ref), 'successful');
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
  assert.equal(buys, 5, 'nothing was sent a second time');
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
