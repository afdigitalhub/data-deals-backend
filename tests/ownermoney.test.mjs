// "My money": only delivered profit can be taken; money of agents, customers and undelivered orders is shown apart; the buttons write notes and move nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { start, stop, sql, makeOwner, liveDataProduct, Client } from './helpers.mjs';
let owner, product, i = 0;
test.before(async () => { await start(); owner = await makeOwner(); product = await liveDataProduct(owner, { network_code: 'MTN' }); });
test.after(stop);
const add = async (status, total, cost, ap = 0, agent = null) => sql(`INSERT INTO orders (reference, idempotency_key, access_token_hash, contact_email, recipient_phone, network_code, product_id, kind, product_snapshot, price_minor, total_minor, status, agent_id, via_store, agent_profit_minor, paid_at, delivered_at, is_test, actual_cost_minor)
  VALUES ($1,$2,'x','a@b.co','0241234567','MTN',$3,'data','{"name":"1GB","data_mb":1024}',$4,$4,$5,$6,$7,$8,now(),CASE WHEN $5 = 'successful' THEN now() END,false,$9)`, [`AIGM${String(++i).padStart(6, '0')}`, randomUUID(), product.id, total, status, agent, !!agent, ap, cost]);
const money = async () => (await owner.get('/api/admin/money')).data.money;
test('what the owner can take is delivered profit only, and everybody else\'s money stays apart', async () => {
  const m0 = await money(); assert.equal(m0.canTakeMinor, m0.profitMinor);
  const c = new Client(); await c.post('/api/auth/register', { full_name: 'Money Agent', email: 'money@example.com', phone: '0245550071', password: 'Kelewele24x' }); const uid = (await sql(`SELECT id FROM users WHERE email = 'money@example.com'`))[0].id;
  const ag = (await sql(`INSERT INTO agents (user_id, name, phone, referral_code, slug, store_name, status) VALUES ($1,'A','0245550071','MONEYX','moneyx','moneyx','active') RETURNING id`, [uid]))[0].id;
  await add('successful', 1000, 800, 50, ag); await sql(`INSERT INTO agent_ledger (agent_id, type, amount_minor, note) VALUES ($1,'sale_profit',50,'t')`, [ag]);
  await add('failed', 500, null); await add('needs_review', 600, null); await add('queued', 700, null); await add('processing', 900, null, 40, ag);
  let m = await money();
  assert.equal(m.profitMinor - m0.profitMinor, 150); assert.equal(m.canTakeMinor - m0.canTakeMinor, 150, 'orders not delivered add nothing');
  assert.equal(m.notMine.agentsMinor, 50); assert.deepEqual([m.notMine.held.failed.minor, m.notMine.held.reviewing.minor, m.notMine.held.hold.minor, m.notMine.sendingMinor], [500, 600, 700, 900]); assert.equal(m.notMine.totalMinor, 50 + 500 + 600 + 700 + 900 + m.notMine.walletsMinor);
  // Wallet money typed in by the team is not income.
  assert.equal((await owner.post(`/api/admin/customers/${uid}/wallet`, { amount_minor: 100, direction: 'add', reason: 'Test gift for this customer' })).status < 300, true);
  m = await money(); assert.equal(m.handMinor, 100); assert.equal(m.canTakeMinor - m0.canTakeMinor, 50); assert.equal(m.notMine.walletsMinor, 100);
});
test('taking money out lowers it, removing the note brings it back, and no balance anywhere changes', async () => {
  const before = await money(); const bal = async () => JSON.stringify([await sql('SELECT count(*), sum(amount_minor) FROM wallet_ledger'), await sql('SELECT count(*), sum(amount_minor) FROM agent_ledger'), await sql('SELECT id, balance_minor FROM suppliers ORDER BY id')]); const b0 = await bal();
  const r = await owner.post('/api/admin/money/takeouts', { amount: 0.3, note: 'Invest' }); assert.equal(r.status, 200, JSON.stringify(r.data));
  let m = await money(); assert.equal(m.tookMinor, 30); assert.equal(m.canTakeMinor, before.canTakeMinor - 30); assert.equal(m.recent[0].kind, 'takeout');
  const sup = (await sql(`SELECT id FROM suppliers WHERE code = 'datamart'`))[0].id; assert.equal((await owner.post('/api/admin/books/topups', { supplier_id: Number(sup), amount: 200 })).status, 200);
  m = await money(); assert.equal(m.depositedMinor - before.depositedMinor, 20000); assert.equal(m.depositedTodayMinor - before.depositedTodayMinor, 20000); assert.equal(m.canTakeMinor, before.canTakeMinor - 30, 'a deposit to a supplier is not profit or loss');
  assert.equal(await bal(), b0);
  assert.equal((await owner.del(`/api/admin/money/takeouts/${r.data.id}`)).status, 200); assert.equal((await money()).canTakeMinor, before.canTakeMinor); assert.equal((await owner.del(`/api/admin/money/takeouts/${r.data.id}`)).status, 404);
  for (const amount of [0, -5, 0.001]) assert.ok((await owner.post('/api/admin/money/takeouts', { amount })).status >= 400, String(amount));
});
test('only the team with money rights can see or write it', async () => {
  assert.equal((await new Client().get('/api/admin/money')).status, 401); const c = new Client(); await c.post('/api/auth/login', { email: 'money@example.com', password: 'Kelewele24x' });
  assert.equal((await c.get('/api/admin/money')).status, 403); assert.equal((await c.post('/api/admin/money/takeouts', { amount: 5 })).status, 403);
});
