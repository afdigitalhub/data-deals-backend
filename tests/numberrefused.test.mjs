// Data Sika can say yes to a number it refused a minute ago. A number it refused stays unverified here, for orders and for prizes.
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
let refuse = false; let check = {}; let delay = 0; const buys = [];
const fake = http.createServer((req, res) => {
  let body = ''; req.on('data', (c) => (body += c)); req.on('end', () => {
    const send = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url.startsWith('/api-buy-data')) { buys.push(body); return refuse ? send(403, { error: 'number_not_verified', detail: "We've captured the number and submitted it for verification. This can take a few weeks." }) : send(200, { order_id: 'DS-' + buys.length, status: 'delivered', amount_charged: 4 }); }
    if (req.url.startsWith('/api-catalog')) return send(200, { services: { data_bundles: { items: [1, 2, 5].map((g) => ({ network: 'MTN', bundle_gb: g, price: 4, product_id: `00000000-0000-0000-0000-0000000000${String(g).padStart(2, '0')}` })) } } });
    if (req.url.startsWith('/api-eligibility')) { const no = Object.entries(check).find(([p]) => (req.url + body).includes(p.slice(1))); return setTimeout(() => (no ? send(403, { error: 'number_not_verified', detail: 'This number is not verified.' }) : send(200, { eligible: true, can_order_now: true })), delay); }
    if (req.url.startsWith('/api-wallet')) return send(200, { balance: 500 });
    send(404, {});
  });
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
process.env.DATASIKA_API_KEY = 'ds-test-key'; process.env.DATASIKA_API_BASE_URL = `http://127.0.0.1:${fake.address().port}`;
const { start, stop, sql, makeOwner, liveDataProduct, checkout, payOrder, orderStatus, Client, mod } = await import('./helpers.mjs');
let owner, product;
test.before(async () => {
  await start(); owner = await makeOwner(); product = await liveDataProduct(owner, { name: '1GB', network_code: 'MTN', data_mb: 1024, price_minor: 500 });
  const s = (await sql(`UPDATE suppliers SET is_enabled = true WHERE adapter = 'datasika' RETURNING id`))[0];
  assert.equal((await owner.put('/api/admin/routing', { default_supplier_id: null, networks: { MTN: Number(s.id), AT: null, TELECEL: null } })).status, 200);
  await sql(`UPDATE products SET supplier_product_code = '1' WHERE id = $1`, [product.id]);
  assert.ok([200, 201].includes((await owner.post('/api/admin/spin-promo', { budget_minor: 5000, try_again_weight: 0, prizes: [{ network: 'MTN', gb: 1, weight: 10 }] })).status));
});
test.after(async () => { await stop(); fake.close(); });
const buy = async (c, phone) => { const r = await checkout(c, product, { recipient_phone: phone }); assert.equal(r.status, 200, JSON.stringify(r.data)); await payOrder(r.data.reference); await mod.jobs.drainJobs(); return r.data; };

test('a number the supplier refused stays unverified even when its own check says yes; the admin can still let it through', async () => {
  refuse = true; const o = await buy(new Client(), '0241280001'); assert.equal(await orderStatus(o.reference), 'needs_review'); refuse = false;
  const n = buys.length; const r = await checkout(new Client(), product, { recipient_phone: '0241280001' });
  assert.equal(r.status, 422, JSON.stringify(r.data)); assert.equal(buys.length, n);
  await sql(`UPDATE orders SET status = 'refunded' WHERE reference = $1`, [o.reference]);
  assert.equal((await checkout(new Client(), product, { recipient_phone: '0241280001' })).status, 422, 'still refused after the first order is closed');
  await sql(`INSERT INTO verified_numbers (phone) VALUES ('0241280001') ON CONFLICT DO NOTHING`);
  assert.equal((await checkout(new Client(), product, { recipient_phone: '0241280001' })).status, 200);
});
test('a no from the number check is remembered for a day, and forgotten after it', async () => {
  check = { '0241280002': 1 }; assert.equal((await checkout(new Client(), product, { recipient_phone: '0241280002' })).status, 422);
  check = {}; await sql(`UPDATE blocked_numbers SET refused_at = now() - interval '23 hours' WHERE phone = '0241280002'`);
  assert.equal((await checkout(new Client(), product, { recipient_phone: '0241280002' })).status, 422);
  assert.ok((await sql(`SELECT refused_at < now() - interval '22 hours' AS old FROM blocked_numbers WHERE phone = '0241280002'`))[0].old, 'remembering does not renew itself');
});
test('a slow answer is waited for before money is taken', async () => {
  delay = 5000; check = { '0241280004': 1 }; const r = await checkout(new Client(), product, { recipient_phone: '0241280004' }); assert.equal(r.status, 422); delay = 0; check = {};
});
test('a prize is not sent to an unverified number, stays safe, and a refused one can be claimed once for another number', async () => {
  const g = new Client(); const o = await buy(g, '0241280010'); assert.equal(await orderStatus(o.reference), 'successful');
  const u = `/api/orders/${o.reference}/spin`; const t = `?t=${o.accessToken}`; assert.equal((await g.post(u + t, {})).data.result.claim.state, 'ready');
  check = { '0241280011': 1 }; const no = await g.post(`${u}/claim${t}`, { phone: '0241280011' }); assert.equal(no.status, 422); assert.match(JSON.stringify(no.data), /prize was not used/); check = {};
  assert.equal((await g.get(u + t)).data.spin.result.claim.state, 'ready');
  refuse = true; const first = await g.post(`${u}/claim${t}`, { phone: '0241280012' }); assert.equal(first.status, 200, JSON.stringify(first.data)); 
  assert.equal((await g.post(`${u}/claim${t}`, { phone: '0241280013' })).status, 409, 'not while the first one is still going');
  await mod.jobs.drainJobs(); refuse = false; const old = first.data.claim.reference; assert.equal(await orderStatus(old), 'needs_review');
  const seen = (await g.get(u + t)).data.spin.result.claim; assert.equal(seen.state, 'ready'); assert.equal(seen.retry, true);
  const adm = (await owner.get(`/api/admin/orders/${old}`)).data; assert.equal((adm.actions ?? adm.order.actions).refundNeeded, false);
  const both = await Promise.all([g.post(`${u}/claim${t}`, { phone: '0241280013' }), g.post(`${u}/claim${t}`, { phone: '0241280014' })]);
  assert.deepEqual(both.map((x) => x.status).sort(), [200, 409], JSON.stringify(both.map((x) => x.data)));
  const n = buys.length; await mod.jobs.drainJobs(); assert.equal(buys.length, n + 1, 'sent once only');
  const lk = (await new Client().post('/api/orders/lookup', { reference: old })).data.orders[0]; assert.equal(lk.statusLabel, 'Closed', 'no money was paid, so it never says Refunded');
  assert.equal(await orderStatus(old), 'refunded'); assert.equal(await orderStatus(both.find((x) => x.status === 200).data.claim.reference), 'successful');
  assert.equal((await g.get(u + t)).data.spin.result.claim.state, 'claimed'); assert.equal((await g.post(`${u}/claim${t}`, { phone: '0241280015' })).status, 409);
  assert.equal((await sql('SELECT count(*)::int AS n FROM wallet_ledger'))[0].n, 0); assert.equal((await sql('SELECT count(*)::int AS n FROM refunds'))[0].n, 0);
});
test('the tracker says Refunded once the money went back, never Failed', async () => {
  const o = await buy(new Client(), '0241280020'); const look = async () => (await new Client().post('/api/orders/lookup', { reference: o.reference })).data.orders[0];
  await sql(`UPDATE orders SET status = 'refund_pending', delivered_at = NULL WHERE reference = $1`, [o.reference]); assert.equal((await look()).statusLabel, 'Refund on the way');
  await sql(`UPDATE orders SET status = 'refunded' WHERE reference = $1`, [o.reference]); const l = await look(); assert.equal(l.statusLabel, 'Refunded'); assert.equal(l.refundNote, 'Refunded');
});
test('the admin note is shown to the customer when tracked, without phone numbers, names or how it was paid; asking for the MoMo number sends no money, Refund does', async () => {
  refuse = true; const o = await buy(new Client(), '0241280030'); refuse = false; const look = async () => (await new Client().post('/api/orders/lookup', { reference: o.reference })).data.orders[0];
  assert.equal((await look()).refundReason, null);
  assert.equal((await owner.post(`/api/admin/orders/${o.reference}/refund-needed`, { note: 'Number is not verified, call 0551234567', supplierChecked: true })).status, 200);
  assert.equal(await orderStatus(o.reference), 'failed', 'no money sent'); assert.equal((await look()).refundReason, 'Number is not verified, call •••');
  const r = await owner.post(`/api/admin/orders/${o.reference}/refund`, { reason: 'Unverified number, your money is coming back' }); assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(await orderStatus(o.reference), 'refund_pending'); const l = await look(); assert.equal(l.statusLabel, 'Refund on the way'); assert.equal(l.refundReason, 'Unverified number, your money is coming back');
  assert.equal((await new Client().get(`/api/orders/${o.reference}?t=${o.accessToken}`)).data.order.refundReason, 'Unverified number, your money is coming back');
  const w = mod.orders.refundWords;
  assert.equal(w({ reason: 'Refunded by hand: MoMo to 0551234567 ref 12', notes: 'Refunded by hand: MoMo to 0551234567 ref 12', requested_by_type: 'admin' }), null);
  assert.equal(w({ reason: 'Cancelled by admin Mohammed Ibrahim: Unverified', notes: 'Refunded to wallet: Unverified', requested_by_type: 'admin' }), 'Unverified');
  assert.equal(w({ reason: 'please my money', notes: null, requested_by_type: 'customer' }), null);
  assert.equal(w({ reason: 'Number not accepted', notes: ' | Paystack: insufficient balance', requested_by_type: 'admin' }), 'Number not accepted');
});

test('Cancel and refund sends the money through Paystack at once; the number is kept in the refunded list', async () => {
  refuse = true; const o = await buy(new Client(), '0241280040'); refuse = false; assert.equal(await orderStatus(o.reference), 'needs_review');
  const r = await owner.post('/api/admin/orders/bulk', { references: [o.reference], action: 'cancel', note: 'Unverified number' }); assert.equal(r.data.ok, 1, JSON.stringify(r.data));
  assert.equal(await orderStatus(o.reference), 'refund_pending'); const rf = await sql(`SELECT r.status, r.provider_refund_id FROM refunds r JOIN orders o ON o.id = r.order_id WHERE o.reference = $1`, [o.reference]);
  assert.equal(rf.length, 1, 'one refund only'); assert.equal(rf[0].status, 'processing'); assert.ok(rf[0].provider_refund_id, 'Paystack was asked');
  assert.equal((await owner.post('/api/admin/orders/bulk', { references: [o.reference], action: 'cancel', note: 'Again please' })).data.ok, 0, 'never twice');
  await sql('UPDATE orders SET is_test = false WHERE reference = $1', [o.reference]);
  const list = (await owner.get('/api/admin/blocked-numbers/refunded')).data.items; const me = list.find((x) => x.phone === '0241280040'); assert.ok(me); assert.equal(me.okNow, false); assert.equal(me.reference, o.reference);
  assert.equal((await new Client().get('/api/admin/blocked-numbers/refunded')).status, 401);
});

test('refunds by hand: Paystack is never asked, by any button; the customer sends a MoMo number; the owner marks it sent; a double payment too', async () => {
  const st = (await owner.get('/api/admin/settings')).data.settings.policies; assert.equal((await owner.put('/api/admin/settings/policies', { ...st, refund_by_hand: true })).status, 200);
  const g = new Client(); refuse = true; const o = await buy(g, '0241280050'); refuse = false; const paystack = async () => (await sql('SELECT count(*)::int AS n FROM refunds WHERE provider_refund_id IS NOT NULL'))[0].n; const before = await paystack();
  assert.equal((await owner.post('/api/admin/orders/bulk', { references: [o.reference], action: 'cancel', note: 'Unverified number' })).data.ok, 1); assert.equal(await orderStatus(o.reference), 'failed');
  assert.equal((await owner.post(`/api/admin/orders/${o.reference}/refund`, { reason: 'Send it please' })).status, 409); assert.equal(await paystack(), before);
  const adm = (await owner.get(`/api/admin/orders/${o.reference}`)).data; const act = adm.actions; assert.equal(act.refund, false); assert.equal(act.refundByHand, true);
  const url = `/api/orders/${o.reference}`; assert.equal((await g.get(`${url}?t=${o.accessToken}`)).data.order.refundOffer.numberNeeded, true);
  assert.equal((await g.post(`${url}/refund-request?t=${o.accessToken}`, { momo: '0551234567', name: 'Ama Owusu', txn_id: 'MP261225' })).status, 200);
  assert.equal((await owner.get(`/api/admin/orders/${o.reference}`)).data.refunds[0].payout_momo, '0551234567');
  assert.equal((await owner.post(`/api/admin/orders/${o.reference}/mark-refunded`, { note: 'MoMo sent, ref 123' })).status, 200); assert.equal(await orderStatus(o.reference), 'refunded');
  const l = (await new Client().post('/api/orders/lookup', { reference: o.reference })).data.orders[0]; assert.equal(l.statusLabel, 'Refunded'); assert.equal(l.refundSlow, false); assert.equal(l.refundReason, 'Unverified number');
  const ok = await buy(new Client(), '0241280051'); const [d] = await sql(`INSERT INTO refunds (order_id, amount_minor, reason, status, requested_by_type) SELECT id, total_minor, 'Duplicate payment received', 'requested', 'admin' FROM orders WHERE reference = $1 RETURNING id`, [ok.reference]);
  assert.equal((await owner.post(`/api/admin/orders/${ok.reference}/mark-refunded`, { note: 'Sent back by MoMo', refund_id: Number(d.id) })).status, 200); assert.equal(await orderStatus(ok.reference), 'successful'); assert.equal((await sql('SELECT status FROM refunds WHERE id = $1', [d.id]))[0].status, 'processed');
  assert.equal((await owner.post(`/api/admin/orders/${ok.reference}/mark-refunded`, { note: 'Sent back by MoMo', refund_id: Number(d.id) })).status, 409); assert.equal(await paystack(), before);
  await owner.put('/api/admin/settings/policies', { ...st, refund_by_hand: false });
});

test('the review list: transaction ID shown, one button sends the money through Paystack once, with the time it was sent', async () => {
  const g = new Client(); refuse = true; const o = await buy(g, '0241280060'); refuse = false;
  assert.equal((await owner.post(`/api/admin/orders/${o.reference}/refund-needed`, { note: 'Unverified number', supplierChecked: true })).status, 200);
  const row = async () => (await owner.get('/api/admin/refunds/all')).data.refunds.find((x) => x.reference === o.reference); let x = await row(); assert.equal(x.txnId, null); assert.equal(x.canSend, true);
  await g.post(`/api/orders/${o.reference}/refund-request?t=${o.accessToken}`, { momo: '0551234567', name: 'Ama Owusu', txn_id: 'MP261226' }); x = await row(); assert.equal(x.txnId, 'MP261226');
  const both = await Promise.all([1, 2].map(() => owner.post(`/api/admin/orders/${o.reference}/refund`, { reason: 'Refund approved after review', refund_id: x.id }))); assert.deepEqual(both.map((y) => y.status).sort(), [200, 409]);
  x = await row(); assert.equal(x.status, 'processing'); assert.ok(x.sentRef); assert.equal(x.canSend, false);
  await mod.orders.finishRefund(x.id, 'processed', 'test'); x = await row(); assert.equal(x.status, 'processed'); assert.ok(x.processedAt, 'the time it was sent');
  assert.equal((await new Client().post('/api/orders/lookup', { reference: o.reference })).data.orders[0].refundReason, 'Unverified number', 'the customer reads the real reason');
});

test('refunds by Paystack: the customer gives only the transaction ID; switching to by hand asks for the MoMo number too', async () => {
  const g = new Client(); refuse = true; const o = await buy(g, '0241280070'); refuse = false; const url = `/api/orders/${o.reference}`; const offer = async () => (await g.get(`${url}?t=${o.accessToken}`)).data.order;
  await owner.post(`/api/admin/orders/${o.reference}/refund-needed`, { note: 'Unverified number', supplierChecked: true }); let v = await offer(); assert.equal(v.refundOffer.needsMomo, false); assert.equal(v.refundOffer.needsTxn, true); assert.equal(v.refundState, 'number');
  assert.equal((await g.post(`${url}/refund-request?t=${o.accessToken}`, {})).status, 400); assert.equal((await g.post(`${url}/refund-request?t=${o.accessToken}`, { txn_id: 'MP270001' })).status, 200);
  v = await offer(); assert.equal(v.refundState, 'waiting'); assert.equal(v.refundOffer.canRequest, false);
  await owner.post('/api/admin/pay-mode', { what: 'refunds', by: 'hand' }); v = await offer(); assert.equal(v.refundState, 'number'); assert.equal(v.refundOffer.needsMomo, true); assert.equal(v.refundOffer.needsTxn, false, 'never asked twice');
  assert.equal((await g.post(`${url}/refund-request?t=${o.accessToken}`, { momo: '0551234567', name: 'Ama Owusu' })).status, 200); const r = (await owner.get(`/api/admin/orders/${o.reference}`)).data.refunds[0]; assert.equal(r.payout_momo, '0551234567'); assert.equal(r.proof_txn, 'MP270001');
  await owner.post('/api/admin/pay-mode', { what: 'refunds', by: 'paystack' });
});
