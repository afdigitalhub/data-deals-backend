// A wrongly filled form answers in plain words, and never lets a wrong value through.
import test from 'node:test';
import assert from 'node:assert/strict';
const { start, stop, sql, makeOwner, liveDataProduct, checkout, payOrder, mod, Client } = await import('./helpers.mjs');
let owner, product;
test.before(async () => { await start(); owner = await makeOwner(); product = await liveDataProduct(owner, { network_code: 'MTN' }); });
test.after(async () => { await stop(); });
test('form messages are plain words, for missing, short, wrong and tampered values', async () => {
  const g = new Client(); const words = [];
  for (const [p, b] of [['/api/orders/track', {}], ['/api/orders/track', { reference: 'A', phone: 'abc' }], ['/api/checkout/orders', {}], ['/api/checkout/orders', { product_id: 'x', idempotency_key: 1, network_code: 'XX', recipient_phone: '12' }], ['/api/auth/register', { email: 'no', full_name: '', password: 'x', phone: '1' }], ['/api/assistant', { messages: 'hi' }], ['/api/assistant', { messages: [] }]]) {
    const r = await g.post(p, b); assert.equal(r.status, 400, p); assert.equal(r.data.error.code, 'validation'); words.push(...Object.values(r.data.error.details)); }
  for (const w of words) assert.doesNotMatch(w, /expected|received|invalid input|undefined|too small|too big|>=|NaN|regex/i, w); assert.ok(words.includes('This is needed'));
  for (const amount of [-1, 0.5, 1e20, 'NaN', null]) assert.ok((await checkout(new Client(), product, { recipient_phone: '0241290001', product_id: amount })).status >= 400, String(amount));
});
test('a slow supplier is reported once, not every hour and not again after a restart', async () => {
  const c = await checkout(new Client(), product, { recipient_phone: '0241290002' }); await payOrder(c.data.reference); await mod.jobs.drainJobs(); const id = (await sql('SELECT id FROM orders WHERE reference = $1', [c.data.reference]))[0].id;
  const sup = (await sql(`SELECT id, name FROM suppliers ORDER BY id LIMIT 1`))[0]; await sql(`UPDATE orders SET status = 'processing', is_test = false WHERE id = $1`, [id]); await sql('DELETE FROM delivery_attempts WHERE order_id = $1', [id]);
  await sql(`INSERT INTO delivery_attempts (order_id, attempt_no, request_id, supplier_id, status, started_at) VALUES ($1, 1, 'slow-1', $2, 'pending', now() - interval '5 hours')`, [id, sup.id]);
  const count = async () => (await sql(`SELECT count(DISTINCT created_at)::int AS n FROM notifications WHERE type = 'admin_alert' AND title = $1`, [`${sup.name} is slow`]))[0].n;
  await sql(`INSERT INTO notifications (user_id, type, title, body, channel, status, created_at) SELECT id, 'admin_alert', $1, 'x', 'in_app', 'sent', now() - interval '2 hours' FROM users WHERE role = 'owner' LIMIT 1`, [`${sup.name} is slow`]);
  await mod.orders.checkSlowSuppliers(); assert.equal(await count(), 1, 'told two hours ago: quiet');
  await sql(`UPDATE notifications SET created_at = now() - interval '5 hours' WHERE type = 'admin_alert'`); await mod.orders.checkSlowSuppliers(); assert.equal(await count(), 2); await mod.orders.checkSlowSuppliers(); assert.equal(await count(), 2);
});
