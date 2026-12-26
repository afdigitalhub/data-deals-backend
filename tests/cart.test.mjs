// Cart: different bundles and numbers, one payment, one order each. One problem never stops the others, and no money is lost.
import test from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, sql, Client, makeOwner, liveDataProduct, newKey, postWebhook, mod } from './helpers.mjs';
const BK = await import('../dist/server/services/bulk.js').catch(() => null);
let owner, five, two, tel, ama; const it = (p, phone) => ({ product_id: Number(p.id), phone });
const bal = async () => (await ama.get('/api/account/wallet')).data.balanceMinor; const give = (m) => owner.post(`/api/admin/customers/${ama.id}/wallet`, { amount_minor: m, reason: 'Test credit for cart' });
const order = (items, pay, total, key = newKey()) => ama.post('/api/cart/orders', { items, pay, expected_total_minor: total, idempotency_key: key });
const batch = async (r) => (await ama.get(`/api/bulk/batches/${r}`)).data;
test.before(async () => { await start(); owner = await makeOwner(); five = await liveDataProduct(owner, { name: '5GB', data_mb: 5120, price_minor: 2500, cost_minor: 2000 }); two = await liveDataProduct(owner, { name: '3GB', data_mb: 3072, price_minor: 1500, cost_minor: 1200 }); tel = await liveDataProduct(owner, { name: '2GB', network_code: 'TELECEL', price_minor: 1200, cost_minor: 1000 });
  ama = new Client(); const r = await ama.post('/api/auth/register', { full_name: 'Ama Cart', email: 'ama.cart@example.com', phone: '0241277001', password: 'Str0ng!Passw0rd' }); ama.id = r.data.user.id; });
test.after(stop);
test("Richard's example: 25 + 12 + 15 = 52, three orders of their own", async () => {
  const items = [it(five, '0241277101'), it(tel, '0201277102'), it(two, '0241277103')]; const c = await new Client().post('/api/cart/check', { items }); assert.equal(c.status, 200, JSON.stringify(c.data)); assert.equal(c.data.totalMinor, 5200); assert.equal(c.data.errorCount, 0);
  assert.equal((await new Client().post('/api/cart/orders', { items, pay: 'wallet', expected_total_minor: 5200, idempotency_key: newKey() })).status, 401); assert.equal((await order(items, 'wallet', 5200)).status, 409, 'no money, nothing happens'); assert.equal((await sql('SELECT count(*)::int AS n FROM orders'))[0].n, 0);
  await give(6000); const key = newKey(); const [a, b] = await Promise.all([order(items, 'wallet', 5200, key), order(items, 'wallet', 5200, key)]); assert.ok([a, b].some((x) => x.status === 200)); assert.equal(await bal(), 800, 'a double tap pays once');
  const rows = await sql('SELECT reference, total_minor::int AS t, network_code FROM orders ORDER BY id'); assert.deepEqual(rows.map((r) => r.t), [2500, 1200, 1500]); assert.equal(new Set(rows.map((r) => r.reference)).size, 3);
});
test('the server sets the price; wrong numbers, repeats and strange input are caught before paying', async () => {
  await sql(`UPDATE orders SET supplier_id = (SELECT id FROM suppliers WHERE adapter = 'datasika') WHERE recipient_phone = '0241277101'`);
  const c = (await ama.post('/api/cart/check', { items: [it(five, '0241277201'), it(two, '0241277201'), it(two, '12345'), { product_id: 999999, phone: '0241277202' }, it(two, '0201277203'), it(two, '0241277101')] })).data;
  assert.equal(c.lines[0].status, 'ok'); assert.match(c.lines[1].error, /already in bundle 1/); assert.match(c.lines[2].error, /10 digits/); assert.match(c.lines[3].error, /not on sale/); assert.match(c.lines[4].warn, /looks like Telecel/); assert.match(c.lines[5].error, /still being delivered/);
  await give(10000); assert.equal((await order([it(five, '0241277204')], 'wallet', 1)).status, 409); assert.equal((await order([it(five, '0241277204'), it(two, '12345')], 'wallet', 2500)).status, 400); assert.equal((await order([], 'wallet', 100)).status, 400);
  assert.equal((await order(Array.from({ length: 21 }, (_, i) => it(two, `02412773${String(i).padStart(2, '0')}`)), 'wallet', 100)).status, 400);
});
test('paid with Mobile Money: what can go goes, and the money of the other stays in the wallet', async () => {
  const before = await bal(); const items = [it(five, '0241277301'), it(two, '0241277302'), it(tel, '0201277303')]; const r = await order(items, 'mobile_money', 5200); assert.equal(r.status, 200, JSON.stringify(r.data)); assert.ok(r.data.authorizationUrl); assert.equal((await batch(r.data.reference)).orders.length, 0, 'nothing is sent before the payment');
  await owner.post(`/api/admin/products/${two.id}/stock`, { sold_out: true }); const ref = (await sql('SELECT deposit_reference AS d FROM bulk_batches WHERE reference = $1', [r.data.reference]))[0].d; mod.provider.fakeLedger.get(ref).status = 'success';
  for (let i = 0; i < 2; i++) { await postWebhook({ event: 'charge.success', data: { reference: ref, status: 'success', i } }); await mod.jobs.drainJobs(); }
  const b = await batch(r.data.reference); assert.equal(b.batch.status, 'placed'); assert.equal(b.orders.length, 2); assert.match(b.batch.lines[1].error, /not on sale/); assert.equal(await bal(), before + 1500); await owner.post(`/api/admin/products/${two.id}/stock`, { sold_out: false });
  const n = await sql(`SELECT title, body FROM notifications WHERE user_id = $1 AND title LIKE '2 of 3%'`, [ama.id]); assert.equal(n.length, 1); assert.match(n[0].body, /safe in your wallet/);
});
test('one failed order in a cart is refunded alone', async () => {
  await give(5000); const b0 = await bal(); const r = await order([it(five, '0241277401'), it(tel, '0201277402')], 'wallet', 3700); assert.equal(r.status, 200, JSON.stringify(r.data)); const refs = r.data.orders; assert.equal(await bal(), b0 - 3700);
  await mod.jobs.drainJobs(); const f = await owner.post(`/api/admin/orders/${refs[0]}/refund-needed`, { note: 'Not delivered', supplier_checked: true }).catch(() => null); if (!f || f.status !== 200) await sql(`UPDATE orders SET status = 'failed' WHERE reference = $1`, [refs[0]]);
  const x = await owner.post(`/api/admin/orders/${refs[0]}/refund`, { reason: 'Not delivered' }); assert.equal(x.status, 200, JSON.stringify(x.data)); assert.equal(await bal(), b0 - 1200); assert.notEqual((await sql('SELECT status FROM orders WHERE reference = $1', [refs[1]]))[0].status, 'refunded');
  assert.equal((await new Client().get(`/api/bulk/batches/${r.data.reference}`)).status, 401);
});
test('delivery time of a bundle comes from its real deliveries', async () => {
  const e = (await owner.get('/api/admin/settings')).data.settings.eta; assert.equal((await owner.put('/api/admin/settings/eta', { ...e, enabled: true })).status, 200); const none = (await ama.get('/api/public/delivery')).data; assert.equal(none.bundles['MTN:5120'], undefined, 'nothing is claimed without enough deliveries');
  for (let i = 0; i < 6; i++) await sql(`INSERT INTO orders (reference, idempotency_key, access_token_hash, contact_email, recipient_phone, network_code, product_id, kind, product_snapshot, price_minor, total_minor, status, paid_at, delivered_at) VALUES ($1,$1,'x','a@b.co','0241277500','MTN',$2,'data','{"name":"5GB","data_mb":5120}',2500,2500,'successful', now() - make_interval(mins => $3), now())`, [`RDCTIME0000${i}`, five.id, [2, 3, 3, 4, 5, 90][i]]);
  const t = (await ama.get('/api/public/delivery')).data.bundles['MTN:5120']; assert.ok(t.lo >= 2 && t.hi <= 5, JSON.stringify(t)); assert.equal((await ama.get('/api/public/delivery')).data.networks.MTN.down, false);
});
