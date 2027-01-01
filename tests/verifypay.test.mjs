// Admin "Verify payment", the delivery card with stuck orders, and the activity feed tabs.
import test from 'node:test';
import assert from 'node:assert/strict';

const { start, stop, sql, makeOwner, liveDataProduct, checkout, payOrder, orderStatus, Client, mod } = await import('./helpers.mjs');
let owner, product;
test.before(async () => { await start(); owner = await makeOwner(); product = await liveDataProduct(owner, { network_code: 'MTN' }); });
test.after(async () => { await stop(); });
const verify = (c, ref) => c.post(`/api/admin/orders/${ref}/verify-payment`, {});

test('verify payment: unpaid stays unpaid, really paid goes through, even after the order expired', async () => {
  const a = (await checkout(new Client(), product, { recipient_phone: '0241250001' })).data.reference;
  assert.ok([401, 403].includes((await verify(new Client(), a)).status));
  const no = await verify(owner, a);
  assert.equal(no.status, 200);
  assert.notEqual(no.data.result, 'confirmed');
  assert.equal(await orderStatus(a), 'pending_payment', 'not paid at Paystack means not paid here');
  await payOrder(a, { webhook: false });
  assert.equal((await verify(owner, a)).data.result, 'confirmed');
  assert.notEqual(await orderStatus(a), 'pending_payment');
  assert.equal((await verify(owner, a)).data.result, 'already_paid', 'a second tap changes nothing');
  assert.equal((await sql(`SELECT count(*)::int AS n FROM payments p JOIN orders o ON o.id = p.order_id WHERE o.reference = $1 AND p.status = 'success'`, [a]))[0].n, 1);
  const b = (await checkout(new Client(), product, { recipient_phone: '0241250002' })).data.reference;
  await sql(`UPDATE orders SET status = 'expired' WHERE reference = $1`, [b]);
  await sql(`UPDATE payments SET status = 'abandoned' WHERE order_id = (SELECT id FROM orders WHERE reference = $1)`, [b]);
  await payOrder(b, { webhook: false });
  assert.equal((await verify(owner, b)).data.result, 'confirmed');
  assert.equal((await verify(owner, 'AIGNOTREAL')).status, 404);
});

test('one or two stuck orders do not make the delivery card say slow while newer orders arrive', async () => {
  const sup = Number((await sql('SELECT id FROM suppliers ORDER BY id LIMIT 1'))[0].id);
  await owner.put('/api/admin/routing', { default_supplier_id: null, networks: { MTN: sup, AT: null, TELECEL: null } });
  const cur = (await owner.get('/api/admin/settings')).data.settings.eta;
  assert.equal((await owner.put('/api/admin/settings/eta', { ...cur, enabled: true, use_recent: true, minutes: { ...cur.minutes, MTN: 15 } })).status, 200);
  await sql(`UPDATE orders SET status = 'expired'`);
  const { liveDelivery, clearLiveCache } = await import('../dist/server/services/eta.js');
  const add = async (i, status, paidAgo, tookMin) => {
    const ref = (await checkout(new Client(), product, { recipient_phone: `02412600${String(i).padStart(2, '0')}` })).data.reference;
    await sql(`UPDATE orders SET status = $2, supplier_id = $3, paid_at = now() - make_interval(mins => $4), delivered_at = CASE WHEN $5::int IS NULL THEN NULL ELSE now() - make_interval(mins => $4 - $5::int) END WHERE reference = $1`, [ref, status, sup, paidAgo, tookMin]);
  };
  await add(1, 'processing', 101, null); await add(2, 'needs_review', 109, null);
  clearLiveCache();
  assert.equal((await liveDelivery('MTN')).state, 'slow', 'nothing newer is arriving: slow is right');
  await add(3, 'successful', 60, 7); await add(4, 'successful', 40, 9); await add(5, 'successful', 25, 6);
  clearLiveCache();
  const d = await liveDelivery('MTN');
  assert.equal(d.state, 'normal'); assert.equal(d.minutes, 10); assert.equal(d.source, 'recent');
  await add(6, 'processing', 45, null); await add(7, 'processing', 38, null); await sql(`UPDATE orders SET paid_at = now() - interval '80 minutes', delivered_at = now() - interval '72 minutes' WHERE status = 'successful'`);
  clearLiveCache();
  assert.equal((await liveDelivery('MTN')).state, 'slow', 'the newest orders are the ones waiting: slow again');
});

test('every tab of the live activity feed opens on its own', async () => {
  for (const t of ['order_paid', 'delivered', 'failed', 'refund', 'topup', 'withdrawal', 'agent_signup', 'sub_fee', 'promo_claim', 'spin_win', 'admin_action']) {
    assert.equal((await owner.get(`/api/admin/command/feed?types=${t}&limit=40`)).status, 200, t);
  }
});

test('the tracker stops showing the last fast time soon after orders stop arriving: two orders waiting 16 minutes is slow, two waiting 10 minutes is not', async () => {
  const { liveDelivery, clearLiveCache, clearEtaCache } = await import('../dist/server/services/eta.js');
  await sql(`UPDATE orders SET paid_at = now() - interval '2 days', delivered_at = NULL, status = 'refunded'`);
  const mk = async (phone) => { const r = (await checkout(new Client(), product, { recipient_phone: phone })).data.reference; await payOrder(r); return r; };
  const refs = []; for (let i = 0; i < 5; i++) refs.push(await mk(`02410009${10 + i}`));
  for (const r of refs.slice(0, 3)) await sql(`UPDATE orders SET status = 'successful', paid_at = now() - interval '40 minutes', delivered_at = now() - interval '36 minutes' WHERE reference = $1`, [r]);
  const sup = Number((await sql('SELECT id FROM suppliers ORDER BY id LIMIT 1'))[0].id); await sql('UPDATE orders SET supplier_id = $2 WHERE reference = ANY($1)', [refs, sup]);
  const wait = async (m) => { for (const r of refs.slice(3)) await sql(`UPDATE orders SET status = 'processing', paid_at = now() - make_interval(mins => $2) WHERE reference = $1`, [r, m]); clearLiveCache(); clearEtaCache(); return liveDelivery('MTN'); };
  assert.equal((await wait(10)).state, 'normal'); const d = await wait(16); assert.equal(d.state, 'slow'); assert.ok(d.minutes >= 16, String(d.minutes));
  await sql(`UPDATE orders SET status = 'successful', delivered_at = now() WHERE reference = ANY($1)`, [refs.slice(3)]); clearLiveCache(); assert.equal((await liveDelivery('MTN')).state, 'normal', 'and it is fast again by itself');
});

test('orders the supplier refused first and took much later count from when it took them, not from payment', async () => {
  const { liveDelivery, clearLiveCache, clearEtaCache } = await import('../dist/server/services/eta.js');
  await sql(`UPDATE orders SET paid_at = now() - interval '2 days', delivered_at = NULL, status = 'refunded'`);
  const sup = Number((await sql('SELECT id FROM suppliers ORDER BY id LIMIT 1'))[0].id); const refs = [];
  for (let i = 0; i < 2; i++) { const r = (await checkout(new Client(), product, { recipient_phone: `02410008${10 + i}` })).data.reference; await payOrder(r); refs.push(r); }
  await sql(`UPDATE orders SET status = 'processing', supplier_id = $2, paid_at = now() - interval '113 minutes' WHERE reference = ANY($1)`, [refs, sup]);
  await sql(`DELETE FROM delivery_attempts WHERE order_id IN (SELECT id FROM orders WHERE reference = ANY($1))`, [refs]);
  const add = (n, status, mins) => sql(`INSERT INTO delivery_attempts (order_id, attempt_no, supplier_id, request_id, status, started_at) SELECT id, $2, $3, reference || '-T' || $2::int, $4, now() - make_interval(mins => $5) FROM orders WHERE reference = ANY($1)`, [refs, n, sup, status, mins]);
  const look = async () => { clearLiveCache(); clearEtaCache(); return liveDelivery('MTN'); };
  await add(1, 'failed', 113); await add(2, 'pending', 14);
  assert.equal((await look()).state, 'normal', 'taken 14 minutes ago: not slow');
  await sql(`UPDATE delivery_attempts SET started_at = now() - interval '18 minutes' WHERE attempt_no = 2 AND request_id LIKE '%-T2'`);
  const d = await look(); assert.equal(d.state, 'slow'); assert.ok(d.minutes >= 18 && d.minutes <= 25, `the real wait, not two hours: ${d.minutes}`);
});
