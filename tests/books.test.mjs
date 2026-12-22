import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, Client, checkout, sql, makeOwner } from './helpers.mjs';

let owner; let dm; let ds;
before(async () => {
  await start();
  owner = await makeOwner();
  dm = (await sql(`SELECT id FROM suppliers WHERE code='datamart'`))[0].id;
  ds = (await sql(`SELECT id FROM suppliers WHERE code='datasika'`))[0]?.id;
});
after(stop);

async function seed(phone, status, supplierId, cost) {
  const product = (await sql(`SELECT * FROM products WHERE name = '2GB' AND status = 'live' LIMIT 1`))[0];
  const o = await checkout(new Client(), product, { recipient_phone: phone });
  const ref = o.data.reference;
  await sql(`UPDATE orders SET status=$2, is_test=false, paid_at=now(), delivered_at=CASE WHEN $2='successful' THEN now() END, supplier_id=$3, actual_cost_minor=$4 WHERE reference=$1`, [ref, status, supplierId, cost]);
  await sql(`UPDATE payments SET status='success', is_test=false, paid_at=now(), provider_fees_minor=10 WHERE order_id=(SELECT id FROM orders WHERE reference=$1)`, [ref]);
  return ref;
}

test('audit: received tallies by order state, profit = sales - supplier cost, top-ups recorded and removable', async () => {
  await seed('0241000001', 'successful', dm, 700);
  await seed('0241000002', 'successful', dm, 700);
  await seed('0241000003', 'needs_review', dm, null);
  await seed('0241000004', 'processing', dm, null);
  const r = await owner.get('/api/admin/books?range=day');
  assert.equal(r.status, 200);
  const d = r.data;
  assert.equal(d.received.count, 4);
  assert.equal(d.received.delivered.n, 2);
  assert.equal(d.received.waiting.n, 1);
  assert.equal(d.received.attention.n, 1);
  const parts = d.received.delivered.minor + d.received.waiting.minor + d.received.attention.minor + d.received.refunded.minor + d.received.other.minor + d.received.deposits.minor;
  assert.equal(parts, d.received.totalMinor, 'the pieces add up to the total received');
  assert.equal(d.sales.count, 2);
  assert.equal(d.sales.costMinor, 1400);
  assert.equal(d.sales.profitMinor, d.sales.minor - 1400);
  const s = d.suppliers.find((x) => x.id === Number(dm));
  assert.equal(s.usedMinor, 1400);
  assert.equal(s.deliveredCount, 2);
  const add = await owner.post('/api/admin/books/topups', { supplier_id: Number(dm), amount: 50, note: 'test top-up' });
  assert.equal(add.status, 200);
  const r2 = (await owner.get('/api/admin/books?range=week')).data;
  assert.equal(r2.days.length, 7);
  assert.equal(r2.suppliers.find((x) => x.id === Number(dm)).topupsMinor, 5000);
  assert.equal(r2.topups.length, 1);
  const rm = await owner.del(`/api/admin/books/topups/${r2.topups[0].id}`);
  assert.equal(rm.status, 200);
  assert.equal((await owner.get('/api/admin/books?range=day')).data.topups.length, 0);
  const bad = await owner.post('/api/admin/books/topups', { supplier_id: Number(dm), amount: -5 });
  assert.equal(bad.status, 400);
});

test('audit: customers cannot open it', async () => {
  const c = new Client();
  assert.ok([401, 403].includes((await c.get('/api/admin/books')).status));
});
