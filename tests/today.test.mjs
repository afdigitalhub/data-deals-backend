// The simple box at the top of every dashboard: the same orders behind every figure, each person sees only their own.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { start, stop, sql, makeOwner, liveDataProduct, Client } from './helpers.mjs';
let owner, product;
test.before(async () => { await start(); owner = await makeOwner(); product = await liveDataProduct(owner, { network_code: 'MTN' }); });
test.after(stop);
let i = 0;
const add = (o) => sql(`INSERT INTO orders (reference, idempotency_key, access_token_hash, contact_email, recipient_phone, network_code, product_id, kind, product_snapshot, price_minor, total_minor, status, user_id, agent_id, via_store, paid_at, is_test, created_at)
  VALUES ($1,$2,'x','a@b.co','0241234567','MTN',$3,'data',$4,$5,$5,$6,$7,$8,$9,now() - make_interval(days => $10),false,now() - make_interval(days => $10))`,
[`AIGT${String(++i).padStart(6, '0')}`, randomUUID(), product.id, { name: 'x', data_mb: (o.gb ?? 1) * 1024 }, o.total ?? 1000, o.status ?? 'successful', o.user ?? null, o.agent ?? null, !!o.agent, o.daysAgo ?? 0]);
const join = async (email) => { const c = new Client(); const r = await c.post('/api/auth/register', { full_name: 'Test Person', email, phone: `02455500${String(++i).padStart(2, '0')}`, password: 'Kelewele24x', accept_terms: true }); assert.ok(r.status < 300, JSON.stringify(r.data)); return { c, id: Number((await sql('SELECT id FROM users WHERE email = $1', [email]))[0].id) }; };

test('customer, agent, sub agent and admin each get the right figures', async () => {
  const cust = await join('box1@example.com'); const ag = await join('box2@example.com'); const sub = await join('box3@example.com');
  const mk = async (u, slug, parent) => Number((await sql(`INSERT INTO agents (user_id, name, phone, referral_code, slug, store_name, status, parent_agent_id) VALUES ($1,'A','0245550099',$2,$2,$2,'active',$3) RETURNING id`, [u.id, slug, parent]))[0].id);
  const a = await mk(ag, 'boxstore', null); const s = await mk(sub, 'boxsub', a);
  await add({ user: cust.id, gb: 5, total: 2500 }); await add({ user: cust.id, gb: 2, total: 1000, status: 'processing' });
  await add({ user: cust.id, status: 'refunded' }); await add({ user: cust.id, daysAgo: 2 }); await add({ user: cust.id, status: 'pending_payment' });
  await add({ user: ag.id, gb: 10, total: 4000 }); await add({ agent: a, gb: 1, total: 600 }); await add({ user: ag.id, agent: a, gb: 1, total: 600 });
  await add({ agent: s, gb: 3, total: 1500, status: 'failed' }); await add({ status: 'needs_review', daysAgo: 3 });
  let t = (await cust.c.get('/api/account/today')).data.today;
  assert.deepEqual([t.orders, t.dataMb, t.revenueMinor, t.delivered, t.onTheWay, t.balanceMinor], [2, 7168, 3500, 1, 1, 0]);
  t = (await ag.c.get('/api/agent/today')).data.today;
  assert.deepEqual([t.orders, t.dataMb, t.revenueMinor, t.delivered], [3, 12288, 5200, 3], 'own purchases plus store sales, each once');
  t = (await sub.c.get('/api/agent/today')).data.today; assert.deepEqual([t.orders, t.revenueMinor, t.onTheWay], [1, 1500, 1]);
  t = (await owner.get('/api/admin/command/today')).data.today;
  assert.deepEqual([t.orders, t.delivered, t.onTheWay, t.failed, t.review], [6, 4, 1, 1, 1]); assert.equal(t.revenueMinor, 10200);
  assert.equal((await cust.c.get('/api/admin/command/today')).status, 403); assert.equal((await new Client().get('/api/account/today')).status, 401);
  assert.equal((await cust.c.get('/api/agent/today')).status, 403);
});

test('total profit: an agent keeps the whole amount after withdrawing, and the admin total is every day added up', async () => {
  const p = await join('box9@example.com'); const a = Number((await sql(`INSERT INTO agents (user_id, name, phone, referral_code, slug, store_name, status) VALUES ($1,'A','0245550098','boxtot','boxtot','boxtot','active') RETURNING id`, [p.id]))[0].id);
  const led = (type, m, days) => sql(`INSERT INTO agent_ledger (agent_id, type, amount_minor, note, created_at) VALUES ($1,$2,$3,'t',now() - make_interval(days => $4))`, [a, type, m, days]);
  await led('sale_profit', 500, 5); await led('sale_profit', 200, 0); await led('sub_profit', 100, 3); await led('profit_reversal', -50, 1); await led('withdrawal', -600, 0);
  const t = (await p.c.get('/api/agent/today')).data.today; assert.equal(t.profitMinor, 200); assert.equal(t.totalProfitMinor, 750, 'a withdrawal does not lower it, a refund does');
  await sql(`INSERT INTO orders (reference, idempotency_key, access_token_hash, contact_email, recipient_phone, network_code, product_id, kind, product_snapshot, price_minor, total_minor, status, paid_at, delivered_at, is_test, actual_cost_minor, created_at) VALUES ('AIGTOTAL01','tot-0000000001','x','a@b.co','0241234567','MTN',$1,'data','{"data_mb":1024}',1000,1000,'successful',now() - interval '9 days',now() - interval '9 days',false,600,now() - interval '9 days')`, [product.id]);
  const all = (await owner.get('/api/admin/records?range=all')).data.record; const day = (await owner.get('/api/admin/records?range=day')).data.record;
  assert.equal(all.range, 'all'); assert.ok(all.days.length >= 10 && all.from < day.day); assert.equal(all.profitMinor, all.days.reduce((s, d) => s + d.profitMinor, 0)); assert.equal(all.orders, all.days.reduce((s, d) => s + d.orders, 0)); assert.ok(all.profitMinor >= 400);
  assert.equal((await p.c.get('/api/admin/records?range=all')).status, 403);
});
