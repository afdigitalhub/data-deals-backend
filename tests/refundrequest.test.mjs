// Customer refund request after 24 hours, admin "refund needed", "mark refunded" and "under investigation".
import test from 'node:test';
import assert from 'node:assert/strict';
const { start, stop, sql, makeOwner, liveDataProduct, checkout, payOrder, Client, mod } = await import('./helpers.mjs');
let owner, product;
test.before(async () => { await start(); owner = await makeOwner(); product = await liveDataProduct(owner);
  assert.equal((await owner.post('/api/admin/pay-mode', { what: 'refunds', by: 'hand' })).status, 200); });
test.after(async () => { await stop(); });

async function failedOrder(phone, hoursAgo) {
  const c = await checkout(new Client(), product, { recipient_phone: phone });
  await payOrder(c.data.reference);
  await mod.jobs.drainJobs();
  const ref = c.data.reference;
  const row = (await sql(`SELECT id, status FROM orders WHERE reference = $1`, [ref]))[0];
  await sql(`UPDATE delivery_attempts SET status = 'failed' WHERE order_id = $1`, [row.id]);
  await sql(`UPDATE orders SET status = 'failed' WHERE id = $1`, [row.id]);
  await sql(`INSERT INTO order_events (order_id, event_type, message, actor_type, from_status, to_status, created_at) VALUES ($1,'x','failed','system',$2,'failed', now() - ($3 || ' hours')::interval)`, [row.id, row.status, String(hoursAgo)]);
  return { ref, token: c.data.accessToken, id: row.id };
}

test('a customer cannot ask for a refund before 24 hours, and can after', async () => {
  const o = await failedOrder('0241230101', 3);
  const g = new Client();
  const v = await g.get(`/api/orders/${o.ref}?t=${o.token}`);
  assert.equal(v.data.order.refundOffer.canRequest, false);
  assert.ok(v.data.order.refundOffer.hoursLeft > 0);
  const early = await g.post(`/api/orders/${o.ref}/refund-request?t=${o.token}`, { momo: '0551234567', name: 'Kofi Mensah' });
  assert.equal(early.status, 409);
  await sql(`INSERT INTO order_events (order_id, event_type, message, actor_type, to_status, created_at) VALUES ($1,'x','failed','system','failed', now() - interval '30 hours')`, [o.id]);
  // the latest failed event is still the 3-hour one, so make the timing honest: replace by a fresh order
  const o2 = await failedOrder('0241230102', 30);
  const noMomo = await g.post(`/api/orders/${o2.ref}/refund-request?t=${o2.token}`, {});
  assert.equal(noMomo.status, 400);
  // without any proof of payment the request is refused
  const noProof = await g.post(`/api/orders/${o2.ref}/refund-request?t=${o2.token}`, { momo: '0551234567', name: 'Kofi Mensah' });
  assert.equal(noProof.status, 400); assert.equal(noProof.data.error.code, 'proof_required');
  const ok = await g.post(`/api/orders/${o2.ref}/refund-request?t=${o2.token}`, { momo: '0551234567', name: 'Kofi Mensah', paid_time: '25 Dec, about 11:03 am', txn_id: 'MP2612251103' });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.order.refund.status, 'requested');
  const again = await g.post(`/api/orders/${o2.ref}/refund-request?t=${o2.token}`, { momo: '0551234567', name: 'Kofi Mensah', paid_time: 'x time' });
  assert.equal(again.status, 409);
  const detail = (await owner.get(`/api/admin/orders/${o2.ref}`)).data;
  assert.equal(detail.refunds[0].payout_momo, '0551234567');
  assert.equal(detail.refunds[0].payout_name, 'Kofi Mensah');
  assert.equal(detail.refunds[0].proof_time, '25 Dec, about 11:03 am');
  assert.equal(detail.refunds[0].proof_txn, 'MP2612251103');
  // admin marks it refunded: the waiting request is closed, no second refund row
  const done = await owner.post(`/api/admin/orders/${o2.ref}/mark-refunded`, { note: 'MoMo sent to 0551234567' });
  assert.equal(done.status, 200, JSON.stringify(done.data));
  const rows = await sql(`SELECT status FROM refunds WHERE order_id = $1`, [o2.id]);
  assert.equal(rows.length, 1); assert.equal(rows[0].status, 'processed');
  assert.equal((await sql(`SELECT status FROM orders WHERE id = $1`, [o2.id]))[0].status, 'refunded');
});

test('admin can mark refund needed inside 24 hours, then mark it refunded', async () => {
  const o = await failedOrder('0241230103', 2);
  const need = await owner.post(`/api/admin/orders/${o.ref}/refund-needed`, { note: 'Customer called, wants money back' });
  assert.equal(need.status, 200, JSON.stringify(need.data));
  const twice = await owner.post(`/api/admin/orders/${o.ref}/refund-needed`, { note: 'again please ok' });
  assert.equal(twice.status, 409);
  const done = await owner.post(`/api/admin/orders/${o.ref}/mark-refunded`, { note: 'Sent by MoMo' });
  assert.equal(done.status, 200, JSON.stringify(done.data));
  assert.equal((await sql(`SELECT status FROM orders WHERE id = $1`, [o.id]))[0].status, 'refunded');
});

test('admin can put an order under investigation and the customer sees it', async () => {
  const o = await failedOrder('0241230104', 1);
  const on = await owner.post(`/api/admin/orders/${o.ref}/investigate`, { on: true, note: 'Checking with the supplier' });
  assert.equal(on.status, 200);
  const v = await new Client().get(`/api/orders/${o.ref}?t=${o.token}`);
  assert.equal(v.data.order.investigating, true);
  const off = await owner.post(`/api/admin/orders/${o.ref}/investigate`, { on: false, note: 'All sorted out now' });
  assert.equal(off.status, 200);
  const v2 = await new Client().get(`/api/orders/${o.ref}?t=${o.token}`);
  assert.equal(v2.data.order.investigating, false);
});

test('admin can mark refund needed on an order that is "Being checked" (needs the supplier check)', async () => {
  const c = await checkout(new Client(), product, { recipient_phone: '0241230105' });
  await payOrder(c.data.reference);
  await mod.jobs.drainJobs();
  const ref = c.data.reference;
  const row = (await sql(`SELECT id FROM orders WHERE reference = $1`, [ref]))[0];
  const sup = (await sql(`SELECT id FROM suppliers ORDER BY id LIMIT 1`))[0];
  await sql(`INSERT INTO delivery_attempts (order_id, attempt_no, supplier_id, request_id, status) VALUES ($1,1,$2,$3,'unknown')`, [row.id, sup.id, 'test-req-' + ref]);
  await sql(`UPDATE orders SET status = 'needs_review' WHERE id = $1`, [row.id]);
  const blocked = await owner.post(`/api/admin/orders/${ref}/refund-needed`, { note: 'Supplier said it failed' });
  assert.equal(blocked.status, 409);
  assert.equal((await sql(`SELECT status FROM orders WHERE id = $1`, [row.id]))[0].status, 'needs_review');
  const ok = await owner.post(`/api/admin/orders/${ref}/refund-needed`, { note: 'Supplier said it failed', supplierChecked: true });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal((await sql(`SELECT status FROM orders WHERE id = $1`, [row.id]))[0].status, 'failed');
  const v = await new Client().get(`/api/orders/${ref}?t=${c.data.accessToken}`);
  assert.equal(v.data.order.refund.status, 'requested');
  const done = await owner.post(`/api/admin/orders/${ref}/mark-refunded`, { note: 'Sent by MoMo' });
  assert.equal(done.status, 200, JSON.stringify(done.data));
  assert.equal((await sql(`SELECT status FROM orders WHERE id = $1`, [row.id]))[0].status, 'refunded');
});

test('refund needed: the customer sees Refund (not Pending), is told, sends the MoMo number, and the agents of the store are told', async () => {
  const o = await failedOrder('0241230177', 1); const g = new Client();
  const mk = async (email, slug, parent) => { const u = (await sql(`INSERT INTO users (email, full_name, phone, password_hash, role, status) VALUES ($1,'Ag','0245550077','x','customer','active') RETURNING id`, [email]))[0]; return { uid: Number(u.id), id: Number((await sql(`INSERT INTO agents (user_id, name, phone, referral_code, slug, store_name, status, parent_agent_id) VALUES ($1,'A','0245550099',$2,$2,$2,'active',$3) RETURNING id`, [u.id, slug, parent]))[0].id) }; };
  const top = await mk('rt@example.com', 'rftop', null); const sub = await mk('rs@example.com', 'rfsub', top.id);
  await sql('UPDATE orders SET via_store = true, agent_id = $2, parent_agent_id = $3 WHERE id = $1', [o.id, sub.id, top.id]);
  const look = async () => (await g.post('/api/orders/lookup', { reference: o.ref })).data.orders[0];
  assert.equal((await look()).statusLabel, 'Pending');
  assert.equal((await owner.post(`/api/admin/orders/${o.ref}/refund-needed`, { note: 'Not delivered by the supplier' })).status, 200);
  let l = await look(); assert.equal(l.statusLabel, 'Refund: send your details'); assert.equal(l.refundState, 'number');
  let v = (await g.get(`/api/orders/${o.ref}?t=${o.token}`)).data.order;
  assert.equal(v.refundOffer.canRequest, true, 'no 24 hour wait'); assert.equal(v.refundOffer.numberNeeded, true);
  for (const a of [top, sub]) { const n = await sql(`SELECT body FROM notifications WHERE user_id = $1 AND type = 'store_refund'`, [a.uid]); assert.equal(n.length, 1); assert.match(n[0].body, /Mobile Money number/); }
  assert.equal((await g.post(`/api/orders/${o.ref}/refund-request?t=${o.token}`, { momo: '0551234567', name: 'Kofi Mensah', paid_time: 'today' })).status, 400, 'the transaction ID is needed');
  assert.equal((await new Client().post(`/api/orders/${o.ref}/refund-request`, { momo: '0551234567', name: 'Bad Person', paid_time: 'noon' })).status >= 400, true, 'strangers cannot');
  const ok = await g.post(`/api/orders/${o.ref}/refund-request?t=${o.token}`, { momo: '0551234567', name: 'Kofi Mensah', paid_time: 'today 11am', txn_id: 'MP26122511' }); assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.order.statusLabel, 'Refund coming'); assert.equal((await look()).statusLabel, 'Refund coming');
  assert.equal((await g.post(`/api/orders/${o.ref}/refund-request?t=${o.token}`, { momo: '0200000000', name: 'Other', txn_id: 'MP999999' })).status, 409, 'the number cannot be changed afterwards');
  const rows = await sql('SELECT payout_momo, payout_name FROM refunds WHERE order_id = $1', [o.id]); assert.equal(rows.length, 1); assert.equal(rows[0].payout_momo, '0551234567');
  assert.equal((await owner.post(`/api/admin/orders/${o.ref}/mark-refunded`, { note: 'Sent by MoMo' })).status, 200);
  v = (await g.get(`/api/orders/${o.ref}?t=${o.token}`)).data.order; assert.equal(v.refundNote, 'Refunded'); assert.equal(v.refundState, null);
});
test('an order paid from the wallet: no number is asked, and the buyer gets the notice in the app', async () => {
  const o = await failedOrder('0241230178', 1);
  const u = (await sql(`INSERT INTO users (email, full_name, phone, password_hash, role, status) VALUES ('rw@example.com','W','0245550078','x','customer','active') RETURNING id`))[0];
  await sql(`UPDATE orders SET payment_source = 'wallet', user_id = $2 WHERE id = $1`, [o.id, u.id]);
  assert.equal((await owner.post(`/api/admin/orders/${o.ref}/refund-needed`, { note: 'Not delivered by the supplier' })).status, 200);
  const v = (await new Client().get(`/api/orders/${o.ref}?t=${o.token}`)).data.order; assert.equal(v.statusLabel, 'Refund to wallet'); assert.equal(v.refundOffer.canRequest, false);
  const l = (await new Client().post('/api/orders/lookup', { reference: o.ref })).data.orders[0]; assert.equal(l.refundState, 'wallet'); assert.ok(l.refundMinor > 0);
  const n = await sql(`SELECT body FROM notifications WHERE user_id = $1 AND type = 'order_refund'`, [u.id]); assert.equal(n.length, 1); assert.match(n[0].body, /back to your wallet/);
});
test('the Refund button pays a refund that is already waiting (wallet and Paystack), once', async () => {
  await owner.post('/api/admin/pay-mode', { what: 'refunds', by: 'paystack' });
  const o = await failedOrder('0241230181', 1);
  const u = (await sql(`INSERT INTO users (email, full_name, phone, password_hash, role, status) VALUES ('rw2@example.com','W','0245550081','x','customer','active') RETURNING id`))[0];
  await sql(`UPDATE orders SET payment_source = 'wallet', user_id = $2 WHERE id = $1`, [o.id, u.id]);
  const t = (await sql('SELECT total_minor FROM orders WHERE id = $1', [o.id]))[0].total_minor;
  assert.equal((await owner.post(`/api/admin/orders/${o.ref}/refund-needed`, { note: 'Number not verified' })).status, 200);
  const r = await owner.post(`/api/admin/orders/${o.ref}/refund`, { reason: 'Number not verified yet' }); assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await owner.post(`/api/admin/orders/${o.ref}/refund`, { reason: 'Number not verified yet' })).status, 409);
  const rf = await sql('SELECT status FROM refunds WHERE order_id = $1', [o.id]); assert.deepEqual(rf.map((x) => x.status), ['processed']);
  assert.equal((await sql('SELECT status FROM orders WHERE id = $1', [o.id]))[0].status, 'refunded');
  const w = await sql(`SELECT count(*)::int n, sum(amount_minor)::int s FROM wallet_ledger WHERE order_id = $1 AND amount_minor > 0`, [o.id]); assert.equal(w[0].n, 1); assert.equal(w[0].s, Number(t));
  const p = await failedOrder('0241230182', 1);
  assert.equal((await owner.post(`/api/admin/orders/${p.ref}/refund-needed`, { note: 'Number not verified' })).status, 200);
  assert.equal((await owner.post(`/api/admin/orders/${p.ref}/refund`, { reason: 'Number not verified yet' })).status, 200);
  assert.equal((await owner.post(`/api/admin/orders/${p.ref}/refund`, { reason: 'Number not verified yet' })).status, 409);
  assert.equal((await sql('SELECT count(*)::int n FROM refunds WHERE order_id = $1', [p.id]))[0].n, 1);
});
