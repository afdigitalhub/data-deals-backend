// Admin Insights: supplier performance, profit breakdowns and customer numbers.
import test from 'node:test';
import assert from 'node:assert/strict';

const { start, stop, sql, makeOwner, liveDataProduct, checkout, payOrder, Client } = await import('./helpers.mjs');
let owner, product, buyer;
test.before(async () => {
  await start(); owner = await makeOwner(); product = await liveDataProduct(owner);
  const o = await owner.get('/api/admin/settings'); const cur = o.data.settings.limits;
  await owner.put('/api/admin/settings/limits', { ...cur, same_number_gap_minutes: 0 });
  buyer = new Client();
  assert.equal((await buyer.post('/api/auth/register', { full_name: 'Insight Buyer', email: 'insight@example.com', phone: '0277000111', password: 'Kelewele24x' })).status, 201);
});
test.after(async () => { await stop(); });

test('insights need an admin and have the expected sections', async () => {
  assert.ok([401, 403].includes((await new Client().get('/api/admin/insights')).status));
  assert.ok([401, 403].includes((await buyer.get('/api/admin/insights')).status));
  const r = await owner.get('/api/admin/insights');
  assert.equal(r.status, 200);
  for (const k of ['suppliers', 'profit', 'customers', 'top']) assert.ok(k in r.data, k);
  for (const k of ['byNetwork', 'byProduct', 'bySupplier', 'byChannel']) assert.ok(Array.isArray(r.data.profit[k]), k);
});

test('profit and customer numbers follow delivered orders', async () => {
  const c1 = await checkout(buyer, product, { recipient_phone: '0241230201' });
  const c2 = await checkout(buyer, product, { recipient_phone: '0241230202' });
  for (const c of [c1, c2]) {
    assert.equal(c.status, 200);
    await payOrder(c.data.reference);
    await sql(`UPDATE orders SET is_test = false, status = 'successful', delivered_at = now(), expected_cost_minor = total_minor - 100 WHERE reference = $1`, [c.data.reference]);
  }
  // the harness marks its orders as test orders, so they were made real above
  const d = (await owner.get('/api/admin/insights')).data;
  const net = d.profit.byNetwork.find((x) => x.label === product.network_code);
  assert.ok(net && net.orders >= 2);
  assert.equal(Number(net.profit_minor), Number(net.sales_minor) - Number(net.cost_minor));
  assert.ok(Number(net.profit_minor) >= 200);
  assert.ok(d.profit.byChannel.some((x) => x.label === 'Website'));
  assert.ok(d.customers.active >= 1 && d.customers.new_customers >= 1 && d.customers.repeat_customers >= 1);
  const me = d.top.find((t) => t.name === 'Insight Buyer');
  assert.ok(me && me.orders >= 2);
  assert.match(me.phone, /\*\*\*\*/);
});

test('the order list gives the product so a delivered order can be bought again', async () => {
  const r = await buyer.get('/api/account/orders');
  assert.equal(r.status, 200);
  assert.ok(r.data.orders.length >= 2);
  assert.ok(r.data.orders.every((o) => Number(o.productId) === Number(product.id)));
});

test('every tab of the live activity feed opens on its own', async () => {
  for (const t of ['order_paid', 'delivered', 'failed', 'refund', 'topup', 'withdrawal', 'agent_signup', 'sub_fee', 'promo_claim', 'spin_win', 'admin_action']) {
    const r = await owner.get(`/api/admin/command/feed?types=${t}&limit=40`);
    assert.equal(r.status, 200, `${t}: ${JSON.stringify(r.data)}`);
  }
});
