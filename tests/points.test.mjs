// Loyalty points, the reward every N delivered orders, and agent levels.
import test from 'node:test';
import assert from 'node:assert/strict';

const { start, stop, sql, makeOwner, liveDataProduct, checkout, payOrder, Client, mod } = await import('./helpers.mjs');
let owner, product, n = 0;
const settings = async () => (await owner.get('/api/admin/settings')).data.settings;
const setRewards = async (patch) => { const cur = (await settings()).rewards; const r = await owner.put('/api/admin/settings/rewards', { ...cur, ...patch }); assert.equal(r.status, 200, JSON.stringify(r.data)); };
async function person(name) {
  n++; const c = new Client();
  const r = await c.post('/api/auth/register', { full_name: name, email: `pts${n}@example.com`, phone: `02460001${String(n).padStart(2, '0')}`, password: 'Kelewele24x' });
  assert.equal(r.status, 201, JSON.stringify(r.data)); c.id = r.data.user.id; return c;
}
let num = 0;
async function buyDelivered(c) {
  const o = await checkout(c, product, { recipient_phone: `02412${String(40000 + num++)}` });
  assert.equal(o.status, 200, JSON.stringify(o.data));
  await payOrder(o.data.reference); await mod.jobs.drainJobs();
  const st = (await sql('SELECT status FROM orders WHERE reference = $1', [o.data.reference]))[0].status;
  if (st !== 'successful') { const d = await owner.post(`/api/admin/orders/${o.data.reference}/record-delivery`, { note: 'Delivered by hand', confirm: true }); assert.equal(d.status, 200, JSON.stringify(d.data)); }
  return (await sql('SELECT * FROM orders WHERE reference = $1', [o.data.reference]))[0];
}
const wallet = async (id) => Number((await sql('SELECT COALESCE(sum(amount_minor),0)::int AS b FROM wallet_ledger WHERE user_id = $1', [id]))[0].b);

test.before(async () => { await start(); owner = await makeOwner(); product = await liveDataProduct(owner); });
test.after(async () => { await stop(); });

test('points come once per delivered order, at the set rate; login needed', async () => {
  assert.equal((await new Client().get('/api/rewards/points')).status, 401);
  await setRewards({ points: { enabled: true, per_cedi: 10, block_points: 100, block_minor: 50 }, milestone: { enabled: false, every: 50, amount_minor: 500 } });
  const c = await person('Points One');
  const unpaid = await checkout(c, product, { recipient_phone: '0241249999' }); assert.equal(unpaid.status, 200);
  assert.equal((await c.get('/api/rewards/points')).data.points.balance, 0, 'an unpaid order earns nothing');
  const o = await buyDelivered(c);
  const want = Math.floor(Number(o.total_minor) * 10 / 100);
  assert.equal((await c.get('/api/rewards/points')).data.points.balance, want);
  const { pointsOnDelivered } = await import('../dist/server/services/points.js');
  await pointsOnDelivered(mod.pool.pool, o);
  assert.equal((await c.get('/api/rewards/points')).data.points.balance, want, 'running it twice changes nothing');
});

test('changing points: too few is refused, two taps at once pay once, refund takes points back', async () => {
  const c = await person('Points Two');
  assert.equal((await c.post('/api/rewards/points/convert')).status, 409);
  await sql(`INSERT INTO points_ledger (user_id, type, points) VALUES ($1,'earn',250)`, [c.id]);
  const both = await Promise.all([c.post('/api/rewards/points/convert'), c.post('/api/rewards/points/convert')]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  assert.equal(await wallet(c.id), 100, '200 points = GHS 1.00');
  assert.equal((await c.get('/api/rewards/points')).data.points.balance, 50);
  const o = await buyDelivered(c);
  const after = (await c.get('/api/rewards/points')).data.points.balance;
  const { pointsOnRefund } = await import('../dist/server/services/points.js');
  await pointsOnRefund(mod.pool.pool, o); await pointsOnRefund(mod.pool.pool, o);
  assert.equal((await c.get('/api/rewards/points')).data.points.balance, 50, `was ${after}, back to 50 once`);
});

test('the reward comes at every N delivered orders, once each time', async () => {
  await setRewards({ milestone: { enabled: true, every: 2, amount_minor: 300 }, points: { enabled: false, per_cedi: 1, block_points: 100, block_minor: 50 } });
  const c = await person('Regular Buyer');
  await buyDelivered(c); assert.equal(await wallet(c.id), 0);
  await buyDelivered(c); assert.equal(await wallet(c.id), 300);
  await buyDelivered(c); assert.equal(await wallet(c.id), 300);
  await buyDelivered(c); assert.equal(await wallet(c.id), 600);
  const m = (await c.get('/api/rewards/points')).data.milestone;
  assert.equal(m.have, 0); assert.equal(m.delivered, 4);
});

test('settings refuse points that give back more than 10%', async () => {
  const cur = (await settings()).rewards;
  assert.equal((await owner.put('/api/admin/settings/rewards', { ...cur, points: { enabled: true, per_cedi: 100, block_points: 100, block_minor: 500 } })).status, 400);
});

test('agent levels: VIP and Super pay less, never below supplier cost; only the team can change it', async () => {
  const c = await person('Level Agent');
  await sql(`INSERT INTO agents (user_id, name, phone, referral_code, status, store_name, slug, plan) VALUES ($1,'Level Agent','0246000199','LVLAGT','active','Level Data','level-data','free')`, [c.id]);
  const agentId = (await sql('SELECT id FROM agents WHERE user_id = $1', [c.id]))[0].id;
  await sql('UPDATE products SET cost_minor = NULL WHERE id = $1', [product.id]);
  await sql(`INSERT INTO agent_cost_prices (product_id, price_minor) VALUES ($1, 900) ON CONFLICT (product_id) DO UPDATE SET price_minor = 900`, [product.id]);
  const { storePrices } = await import('../dist/server/services/agents.js');
  const cost = async () => (await storePrices((await sql('SELECT * FROM agents WHERE id = $1', [agentId]))[0])).find((p) => p.productId === Number(product.id)).costMinor;
  assert.equal(await cost(), 900);
  assert.ok([401, 403].includes((await c.post(`/api/admin/agents/${agentId}/level`, { level: 'super' })).status), 'an agent cannot promote themself');
  assert.equal(await cost(), 900);
  assert.equal((await owner.post(`/api/admin/agents/${agentId}/level`, { level: 'vip' })).status, 200);
  assert.equal(await cost(), 891, '1% off');
  assert.equal((await owner.post(`/api/admin/agents/${agentId}/level`, { level: 'super' })).status, 200);
  assert.equal(await cost(), 882, '2% off');
  await sql('UPDATE products SET cost_minor = 895 WHERE id = $1', [product.id]);
  assert.equal(await cost(), 895, 'stops at the supplier cost');
  await sql('UPDATE products SET cost_minor = 950 WHERE id = $1', [product.id]);
  assert.equal(await cost(), 900, 'a level never raises the price');
  assert.equal((await owner.post(`/api/admin/agents/${agentId}/level`, { level: 'gold' })).status, 400);
  // agents do not earn customer points
  assert.equal((await c.get('/api/rewards/points')).data.forCustomers, false);
  assert.equal((await owner.get(`/api/admin/agents/${agentId}`)).data.agent.level, 'super');
});
