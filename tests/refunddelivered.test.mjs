// A delivered order can never ask for its money back, and a request that was open when the data arrived closes by itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client, liveDataProduct, makeOwner, sql, start, stop } from './helpers.mjs';
let owner, product, i = 0;
const make = async (status) => { const ref = `AIGRD${String(++i).padStart(5, '2')}`; const [o] = await sql(`INSERT INTO orders (reference, idempotency_key, access_token_hash, contact_email, recipient_phone, network_code, product_id, kind, product_snapshot, price_minor, total_minor, status, paid_at, delivered_at, fulfilment_mode) VALUES ($1,$2,'x','rd@example.com','0241234567','MTN',$3,'data','{"name":"1GB","data_mb":1024}',500,500,$4::text,CASE WHEN $4::text NOT IN ('expired') THEN now() END,CASE WHEN $4::text = 'successful' THEN now() END,'manual') RETURNING id`, [ref, randomUUID(), product.id, status]);
  await sql(`INSERT INTO payments (order_id, provider, provider_reference, amount_minor, status, is_test, paid_at) VALUES ($1,'paystack',$2,500,'success',false,now())`, [o.id, randomUUID()]); return { ref, id: o.id }; };
const ask = async (ref) => { await sql('DELETE FROM rate_limits').catch(() => {}); return new Client().post('/api/support/tickets', { email: 'rd@example.com', category: 'refund', subject: 'Money back', message: 'I want my money back please', order_reference: ref }); };
const refunds = (id) => sql('SELECT status, notes FROM refunds WHERE order_id = $1 ORDER BY id', [id]);
test.before(async () => { await start(); owner = await makeOwner(); product = await liveDataProduct(owner); await sql('UPDATE products SET manual_fulfilment_allowed = true WHERE id = $1', [product.id]); });
test.after(stop);

test('only an order that did not arrive can ask for a refund; the others get a clear reason and nothing is opened', async () => {
  for (const [st, re] of [['successful', /already delivered to 0241234567/], ['processing', /not finished yet/], ['needs_review', /not finished yet/], ['queued', /not finished yet/], ['refunded', /already returned/], ['expired', /did not receive a payment/]]) {
    const o = await make(st); const r = await ask(o.ref); assert.equal(r.status, 409, `${st}: ${JSON.stringify(r.data)}`); assert.match(r.data.error.message, re); assert.equal((await refunds(o.id)).length, 0); assert.equal((await sql('SELECT count(*)::int AS n FROM support_tickets WHERE order_id = $1', [o.id]))[0].n, 0);
  }
  const f = await make('failed'); assert.equal((await ask(f.ref)).status, 201); assert.equal((await refunds(f.id))[0].status, 'requested');
});
test('the data arrives after the request: it closes by itself, a double payment stays open, and no money can go out', async () => {
  const a = await make('failed'); await ask(a.ref); const twice = await make('failed'); await sql(`INSERT INTO refunds (order_id, amount_minor, reason, status, requested_by_type) VALUES ($1,500,'Duplicate payment: paid two times','requested','admin')`, [twice.id]); await owner.post(`/api/admin/orders/${twice.ref}/record-delivery`, { note: 'Supplier confirmed it', confirm: true }); assert.equal((await refunds(twice.id))[0].status, 'requested'); const r = await owner.post(`/api/admin/orders/${a.ref}/record-delivery`, { note: 'Supplier confirmed it', confirm: true }); assert.equal(r.status, 200, JSON.stringify(r.data));
  const [x] = await refunds(a.id); assert.equal(x.status, 'rejected'); assert.match(x.notes, /was delivered/); assert.notEqual((await owner.post(`/api/admin/orders/${a.ref}/refund`, { reason: 'Customer wants it' })).status, 200);
  const old = await make('successful'); await sql(`INSERT INTO refunds (order_id, amount_minor, reason, status, requested_by_type) VALUES ($1,500,'Customer request (ticket T1): x','requested','customer')`, [old.id]);
  const list = (await owner.get('/api/admin/refunds/all?open=1')).data.refunds; const row = list.find((y) => y.reference === old.ref); assert.equal(row.delivered, true); assert.ok(row.deliveredAt); assert.equal(row.canSend, false); assert.ok(!list.some((y) => y.reference === a.ref));
  assert.notEqual((await owner.post(`/api/admin/orders/${old.ref}/refund`, { reason: 'Approve it now', refund_id: row.id })).status, 200); assert.equal((await owner.post(`/api/admin/refunds/${row.id}/reject`, { note: 'The order was already delivered' })).status, 200);
});
