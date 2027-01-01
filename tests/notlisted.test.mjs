// A paid order whose request never reached DataMart must not read as Sending: it goes under review, so the owner can send it again or refund it.
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
const at = {}; let buys = 0; let mode = 525;
const fake = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
  const send = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(typeof o === 'string' ? o : JSON.stringify(o)); };
  if (req.url.endsWith('/purchase')) { buys++; const ref = JSON.parse(b).ref; if (mode === 525) return send(525, '<html>SSL handshake failed</html>'); at[ref] = 'pending'; if (mode === 500) return send(500, {}); return send(200, { status: 'success', data: { orderStatus: 'pending', reference: ref, price: 8 } }); }
  const m = /\/order-status\/(.+)$/.exec(req.url); if (m) { const st = at[decodeURIComponent(m[1])]; return st ? send(200, { status: 'success', data: { orderStatus: st, reference: m[1] } }) : send(404, { status: 'error', message: 'Order not found' }); }
  if (req.url.endsWith('/balance')) return send(200, { status: 'success', data: { balance: 500 } }); send(404, {});
}); });
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
process.env.DMNL_API_KEY = 'test-key-not-real'; process.env.DMNL_API_BASE_URL = `http://127.0.0.1:${fake.address().port}`;
const { start, stop, sql, makeOwner, liveDataProduct, checkout, payOrder, orderStatus, Client, mod } = await import('./helpers.mjs');
const { recheckOpenDeliveries } = await import('../dist/server/services/orders.js'); let owner, product;
test.before(async () => { await start(); owner = await makeOwner(); product = await liveDataProduct(owner, { network_code: 'MTN' });
  const [s] = await sql(`INSERT INTO suppliers (code, name, adapter, is_enabled) VALUES ('dmnl','DataMart','datamart:DMNL',true) RETURNING id`); assert.equal((await owner.put('/api/admin/routing', { default_supplier_id: Number(s.id), networks: { MTN: null, AT: null, TELECEL: null } })).status, 200); });
test.after(async () => { await stop(); fake.close(); });
const buy = async (phone) => { const r = await checkout(new Client(), product, { recipient_phone: phone }); assert.equal(r.status, 200, JSON.stringify(r.data)); await payOrder(r.data.reference); await mod.jobs.drainJobs(); return r.data.reference; };
const age = (ref, h) => sql(`UPDATE delivery_attempts SET started_at = now() - make_interval(hours => $2), response_summary = response_summary - 'checkedAt' WHERE order_id = (SELECT id FROM orders WHERE reference = $1)`, [ref, h]);
const last = async (ref) => (await sql(`SELECT message, event_type FROM order_events WHERE order_id = (SELECT id FROM orders WHERE reference = $1) AND to_status IS NOT NULL ORDER BY id DESC LIMIT 1`, [ref]))[0];

test('no answer and not in their list: it stays under review, and one wrongly shown as Sending comes back', async () => {
  const ref = await buy('0241290001'); assert.equal(await orderStatus(ref), 'needs_review'); await age(ref, 2); await recheckOpenDeliveries(); assert.equal(await orderStatus(ref), 'needs_review', 'never called Sending');
  await sql(`WITH o AS (UPDATE orders SET status = 'processing' WHERE reference = $1 RETURNING id) INSERT INTO order_events (order_id, from_status, to_status, event_type, message, actor_type) SELECT id, 'needs_review', 'processing', 'supplier_sending', 'x', 'system' FROM o`, [ref]);
  const n = buys; await age(ref, 3); await recheckOpenDeliveries(); assert.equal(await orderStatus(ref), 'needs_review'); assert.match((await last(ref)).message, /DataMart does not have this order.*Ask DataMart.*never pay twice/); assert.equal(buys, n, 'nothing is bought by itself');
  await age(ref, 4); await recheckOpenDeliveries(); assert.equal(await orderStatus(ref), 'needs_review');
});
test('when the admin says it is sending, his word stays', async () => {
  const ref = await buy('0241290002'); const r = await owner.post(`/api/admin/orders/${ref}/sending`, {}); assert.equal(r.status, 200, JSON.stringify(r.data)); await age(ref, 3); await recheckOpenDeliveries(); assert.equal(await orderStatus(ref), 'processing');
});
test('no answer but they do have it: Sending, then Delivered by itself', async () => {
  mode = 500; const ref = await buy('0241290003'); assert.equal(await orderStatus(ref), 'needs_review'); await age(ref, 2); await recheckOpenDeliveries(); assert.equal(await orderStatus(ref), 'processing');
  for (const k of Object.keys(at)) at[k] = 'completed'; await age(ref, 3); await recheckOpenDeliveries(); assert.equal(await orderStatus(ref), 'successful');
});
test('an order they accepted is not pulled back by one missing answer', async () => {
  mode = 200; const ref = await buy('0241290004'); assert.equal(await orderStatus(ref), 'processing'); for (const k of Object.keys(at)) delete at[k]; await age(ref, 3); await recheckOpenDeliveries(); assert.equal(await orderStatus(ref), 'processing');
});
