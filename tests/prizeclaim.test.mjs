// A bundle won on the wheel is shown to the winner and claimed with one tap, once, by the winner only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, sql, Client, makeOwner, liveDataProduct, checkout, payOrder, mod } from './helpers.mjs';
let owner, product;
test.before(async () => { await start(); owner = await makeOwner(); product = await liveDataProduct(owner, { name: '1GB', network_code: 'MTN', data_mb: 1024, price_minor: 500 });
  await owner.put('/api/admin/free-codes/settings', { claim_enabled: false, min_orders_customer: 3, min_orders_agent: 0 });
  assert.ok([200, 201].includes((await owner.post('/api/admin/spin-promo', { budget_minor: 1000, try_again_weight: 0, prizes: [{ network: 'MTN', gb: 1, weight: 10 }] })).status)); });
test.after(async () => { await stop(); });
const buy = async (c, phone) => { const r = (await checkout(c, product, { recipient_phone: phone })).data; await payOrder(r.reference); await sql(`UPDATE orders SET status = 'successful', delivered_at = now() WHERE reference = $1`, [r.reference]); return r; };
const reg = async (email, phone) => { const c = new Client(); const r = await c.post('/api/auth/register', { full_name: 'Win Ner', email, phone, password: 'Str0ng!Passw0rd' }); assert.ok(r.status < 300, JSON.stringify(r.data)); return c; };

test('the winner sees the prize on the spin page and claims it with one tap, even when FREE DATA is off', async () => {
  const c = await reg('winner1@example.com', '0241110001'); const o = await buy(c, '0241110001');
  const w = await c.post(`/api/orders/${o.reference}/spin?t=${o.accessToken}`, {}); assert.equal(w.status, 200, JSON.stringify(w.data)); assert.equal(w.data.result.claim.state, 'ready');
  const [row] = (await c.get('/api/rewards/spin')).data.recent; assert.equal(row.claim.state, 'ready'); assert.match(row.claim.phone, /^024••••001$/);
  const other = await reg('nosy@example.com', '0241110009'); assert.equal((await other.post(`/api/rewards/spins/${row.id}/claim`, {})).status, 404); assert.equal((await new Client().post(`/api/rewards/spins/${row.id}/claim`, {})).status, 401);
  const both = await Promise.all([c.post(`/api/rewards/spins/${row.id}/claim`, {}), c.post(`/api/rewards/spins/${row.id}/claim`, {})]); assert.deepEqual(both.map((x) => x.status).sort(), [200, 409]);
  const got = both.find((x) => x.status === 200).data.claim; const [free] = await sql(`SELECT recipient_phone, free_code_id, status FROM orders WHERE reference = $1`, [got.reference]); assert.equal(free.recipient_phone, '0241110001'); assert.ok(free.free_code_id); assert.equal(free.status, 'paid');
  assert.equal((await sql(`SELECT count(*)::int AS n FROM jobs WHERE type = 'fulfil' AND payload->>'orderId' = (SELECT id::text FROM orders WHERE reference = $1)`, [got.reference]))[0].n, 1);
  const after = (await c.get('/api/rewards/spin')).data.recent[0].claim; assert.equal(after.state, 'claimed'); assert.equal(after.order.reference, got.reference);
});

test('a guest claims from the receipt link, to another number; a wrong link gets nothing; the budget stops the wheel', async () => {
  const g = new Client(); const o = await buy(g, '0241110002'); const w = await g.post(`/api/orders/${o.reference}/spin?t=${o.accessToken}`, {}); assert.equal(w.data.result.claim.state, 'ready');
  assert.ok((await new Client().post(`/api/orders/${o.reference}/spin/claim?t=wrong`, {})).status >= 400);
  assert.equal((await g.post(`/api/orders/${o.reference}/spin/claim?t=${o.accessToken}`, { phone: '12' })).status, 400);
  const r = await g.post(`/api/orders/${o.reference}/spin/claim?t=${o.accessToken}`, { phone: '0241110003' }); assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal((await sql('SELECT recipient_phone FROM orders WHERE reference = $1', [r.data.claim.reference]))[0].recipient_phone, '0241110003');
  assert.equal((await sql('SELECT spent_minor::int AS s FROM spin_promos WHERE active'))[0].s, 1000, 'two prizes of 5 cedis use the 10 cedis budget');
  assert.equal((await sql(`SELECT count(*)::int AS n FROM wallet_ledger`))[0].n, 0, 'the count never moves money');
});

test('an expired prize, and a prize from a refunded order, cannot be claimed', async () => {
  await sql(`UPDATE spin_promos SET budget_minor = 5000 WHERE active`); const g = new Client();
  const a = await buy(g, '0241110005'); await g.post(`/api/orders/${a.reference}/spin?t=${a.accessToken}`, {}); await sql(`UPDATE free_batches SET expires_at = now() - interval '1 minute' WHERE id = (SELECT max(id) FROM free_batches)`);
  assert.equal((await g.get(`/api/orders/${a.reference}/spin?t=${a.accessToken}`)).data.spin.result.claim.state, 'expired'); assert.equal((await g.post(`/api/orders/${a.reference}/spin/claim?t=${a.accessToken}`, {})).status, 410);
  const b = await buy(g, '0241110006'); await g.post(`/api/orders/${b.reference}/spin?t=${b.accessToken}`, {}); await sql(`UPDATE orders SET status = 'refunded' WHERE reference = $1`, [b.reference]);
  assert.ok((await g.post(`/api/orders/${b.reference}/spin/claim?t=${b.accessToken}`, {})).status >= 400);
});
