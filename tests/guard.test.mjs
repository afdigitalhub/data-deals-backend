// Emergency control, the second supplier, price and money alerts, automatic refunds of failed orders, and receipts anybody can check.
import test from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, sql, Client, makeOwner, liveDataProduct, checkout, payOrder, orderStatus, mod } from './helpers.mjs';
const G = await import('../dist/server/services/guard.js'); const W = await import('../dist/server/services/watch.js'); const A = await import('../dist/server/services/autocare.js');
let owner, product, one, two; const calls = { one: [], two: [] }; const say = { one: null, two: null }; const status = { one: { outcome: 'failed' }, two: { outcome: 'failed' } };
const alerts = async () => (await sql(`SELECT title, body FROM notifications WHERE type = 'admin_alert' ORDER BY id`));
const put = (b) => owner.put('/api/admin/guard', b);
function fake(key, name) { const a = mod.adapters.adapterFor(key); Object.assign(a, { missingConfig: () => [], unsupported: () => null, checkStatus: async () => status[name], testConnection: async () => ({ ok: true, message: 'ok', balanceMinor: 100000 }),
  deliver: async (r) => { calls[name].push(r); return typeof say[name] === 'function' ? say[name]() : say[name]; } }); }
const settle = async () => { for (let i = 0; i < 6; i++) { await sql(`UPDATE jobs SET run_at = now() WHERE status = 'pending' AND type IN ('fulfil','retry_delivery')`).catch(() => {}); await mod.jobs.drainJobs(); } };
const buy = async (phone) => { calls.one.length = 0; calls.two.length = 0; const r = await checkout(new Client(), product, { recipient_phone: phone }); assert.equal(r.status, 200, JSON.stringify(r.data)); await payOrder(r.data.reference); await settle(); return r.data; };
test.before(async () => {
  await start(); owner = await makeOwner(); product = await liveDataProduct(owner);
  fake('datamart', 'one'); fake('datasika', 'two');
  for (const [adapter, set] of [['datamart', (id) => (one = id)], ['datasika', (id) => (two = id)]]) {
    let [s] = await sql('SELECT id FROM suppliers WHERE adapter = $1', [adapter]); if (!s) [s] = await sql(`INSERT INTO suppliers (code, name, adapter, networks) VALUES ($1,$1,$1,'{MTN}') RETURNING id`, [adapter]);
    await sql('UPDATE suppliers SET is_enabled = true WHERE id = $1', [s.id]); set(Number(s.id));
  }
  const services = { AIRTIME: null, EXPRESS: null, AFA: null, CHECKER: null, BILLS: null, MASHUP: null };
  assert.equal((await owner.put('/api/admin/routing', { default_supplier_id: null, networks: { MTN: one, AT: null, TELECEL: null }, backup: { MTN: one, AT: null, TELECEL: null }, services })).status, 400, 'first and second must differ');
  assert.equal((await owner.put('/api/admin/routing', { default_supplier_id: null, networks: { MTN: one, AT: null, TELECEL: null }, backup: { MTN: two, AT: null, TELECEL: null }, services })).status, 200);
  await sql('UPDATE orders SET is_test = false');
});
test.after(stop);

test('a sure failure goes to the second supplier once, and the order is delivered', async () => {
  say.one = { outcome: 'failed', message: 'network problem' }; say.two = { outcome: 'success', supplierReference: 'B1' };
  const o = await buy('0241230001'); assert.equal(await orderStatus(o.reference), 'successful'); assert.equal(calls.one.length, 1); assert.equal(calls.two.length, 1);
  assert.equal((await sql(`SELECT count(*)::int AS n FROM order_events e JOIN orders o ON o.id = e.order_id WHERE o.reference = $1 AND e.event_type = 'auto_switch'`, [o.reference]))[0].n, 1);
  say.one = { outcome: 'failed', lowBalance: true, message: 'empty' }; const p = await buy('0241230002'); assert.equal(await orderStatus(p.reference), 'successful'); assert.equal(calls.two.length, 1);
});
test('never sent twice: an unknown answer or a refused number stays with the first supplier', async () => {
  say.one = { outcome: 'unknown', message: 'timeout' }; const o = await buy('0241230003'); assert.equal(calls.two.length, 0); assert.notEqual(await orderStatus(o.reference), 'successful');
  say.one = { outcome: 'failed', numberRefused: true, message: 'unverified' }; await buy('0241230004'); assert.equal(calls.two.length, 0);
});
test('both fail: it stops at failed and does not go round and round', async () => {
  say.one = { outcome: 'failed', message: 'no' }; say.two = { outcome: 'failed', message: 'no' };
  const o = await buy('0241230005'); assert.equal(await orderStatus(o.reference), 'failed'); assert.equal(calls.one.length, 1); assert.equal(calls.two.length, 1);
});
test('a supplier that does not answer is skipped for new orders until it is back', async () => {
  const t = Date.now(); for (const m of [0, 1, 5, 10, 15]) await W.supplierAnswered(one, 'First', false, t + m * 60_000); assert.equal(W.supplierDown(one), true);
  say.two = { outcome: 'success', supplierReference: 'B2' }; const o = await buy('0241230006'); assert.equal(await orderStatus(o.reference), 'successful'); assert.equal(calls.one.length, 0);
  await W.supplierAnswered(one, 'First', true, t + 20 * 60_000); assert.equal(W.supplierDown(one), false);
});
test('a switched-off first supplier: the second one takes new orders, the warning stays away, and nothing goes twice', async () => {
  const P = await import('../dist/server/services/sitecheck.js'); const E = await import('../dist/server/services/eta.js'); const off = async () => (await P.findProblems()).some((x) => x.key === 'off:MTN');
  say.one = { outcome: 'success', supplierReference: 'A3' }; say.two = { outcome: 'success', supplierReference: 'B3' };
  await sql('UPDATE suppliers SET is_enabled = false WHERE id = $1', [one]); assert.equal(await off(), false); assert.equal(await E.activeSupplierId('MTN'), two);
  const o = await buy('0241230016'); assert.equal(await orderStatus(o.reference), 'successful'); assert.equal(calls.one.length, 0); assert.equal(calls.two.length, 1);
  assert.equal(Number((await sql('SELECT supplier_id FROM orders WHERE reference = $1', [o.reference]))[0].supplier_id), two);
  await sql('UPDATE suppliers SET is_enabled = false WHERE id = $1', [two]); assert.equal(await off(), true, 'both off: the owner is warned'); assert.equal(await E.activeSupplierId('MTN'), one);
  const p = await buy('0241230017'); assert.equal(calls.one.length + calls.two.length, 0, 'both off: it waits'); assert.notEqual(await orderStatus(p.reference), 'successful');
  await sql(`UPDATE orders SET status = 'refunded' WHERE reference = $1`, [p.reference]); await sql('UPDATE suppliers SET is_enabled = true WHERE id = ANY($1)', [[one, two]]);
  const r = await buy('0241230018'); assert.equal(await orderStatus(r.reference), 'successful'); assert.equal(calls.one.length, 1, 'the first one is back'); assert.equal(calls.two.length, 0);
});
test('a failed order is refunded by itself, only when the supplier says it was not delivered', async () => {
  say.one = { outcome: 'failed', message: 'no', supplierReference: 'A9' }; say.two = { outcome: 'failed', message: 'no', supplierReference: 'B9' };
  const o = await buy('0241230007'); const [r] = await sql('SELECT id FROM orders WHERE reference = $1', [o.reference]); const n = async () => (await sql('SELECT count(*)::int AS n FROM refunds WHERE order_id = $1', [r.id]))[0].n; await sql(`UPDATE delivery_attempts SET supplier_reference = 'A9' WHERE order_id = $1`, [r.id]);
  assert.equal((await sql(`SELECT count(*)::int AS n FROM jobs WHERE type = 'auto_refund_failed' AND (payload->>'orderId')::int = $1 AND run_at > now() + interval '50 minutes'`, [r.id]))[0].n, 1, 'it waits an hour first');
  status.one = { outcome: 'unknown' }; await A.autoRefundFailed(r.id); assert.equal(await n(), 0, 'doubt never sends money'); await new Promise((x) => setTimeout(x, 300)); assert.ok((await alerts()).some((x) => x.title === `Refund needs you: ${o.reference}`));
  status.one = { outcome: 'failed' }; await put({ auto_refund_failed: false }); await A.autoRefundFailed(r.id); assert.equal(await n(), 0); await put({ auto_refund_failed: true });
  await A.autoRefundFailed(r.id); await A.autoRefundFailed(r.id); assert.equal(await n(), 1, 'once'); assert.match(await orderStatus(o.reference), /refund/);
  await new Promise((x) => setTimeout(x, 300)); assert.ok((await alerts()).some((x) => x.title === `Refunded by itself: ${o.reference}`));
});
test('low money is told once, and again only after a top-up', async () => {
  assert.equal((await put({ low_balance_minor: 5000 })).status, 200); const n = async () => (await alerts()).filter((x) => x.title.endsWith('money is low')).length;
  const bal = (m) => sql('UPDATE suppliers SET balance_minor = $2, balance_checked_at = now() WHERE id = $1', [one, m]);
  await bal(6000); await G.watchBalances(); assert.equal(await n(), 0); await bal(4000); await G.watchBalances(); await G.watchBalances(); assert.equal(await n(), 1);
  await sql(`UPDATE notifications SET created_at = now() - interval '2 hours'`); await bal(9000); await G.watchBalances(); await bal(100); await G.watchBalances(); assert.equal(await n(), 2);
  await put({ low_balance_minor: 0 }); await sql('UPDATE suppliers SET low_told_at = NULL'); await G.watchBalances(); assert.equal(await n(), 2);
});
test('a supplier price change is told with what is left, and our own price stays', async () => {
  let cost = 850; mod.adapters.adapterFor('datamart').priceList = async () => ({ ok: true, message: '', items: [{ network: 'MTN', gb: 2, priceMinor: cost, label: '2GB' }] }); mod.adapters.adapterFor('datasika').priceList = async () => { throw new Error('down'); };
  assert.equal((await G.watchPrices(true)).length, 0, 'the first look only remembers'); assert.equal((await G.watchPrices(true)).length, 0);
  cost = 900; let l = await G.watchPrices(true); assert.equal(l.length, 1); assert.match(l[0], /UP from .*8\.50 to .*9\.00/); assert.match(l[0], /1\.00 is left/);
  cost = 1100; l = await G.watchPrices(true); assert.match(l[0], /YOU LOSE .*1\.00/); assert.ok((await alerts()).some((x) => /losing money/.test(x.title)));
  assert.equal((await sql('SELECT price_minor::int AS p FROM products WHERE id = $1', [product.id]))[0].p, 1000); assert.equal((await owner.get('/api/admin/guard')).data.priceChanges.length, 1);
});
test('receipts: the real code opens it, anything else is refused, and the number is hidden', async () => {
  say.one = { outcome: 'success', supplierReference: 'A3' }; const c = new Client(); const o = await buy('0241230008');
  const code = (await c.get(`/api/orders/${o.reference}?t=${o.accessToken}`)).data.order.receiptCode; assert.match(code, /^[0-9A-F]{16}$/);
  const r = await c.get(`/api/public/receipt/${o.reference}/${code}`); assert.equal(r.status, 200); assert.equal(r.data.receipt.phone, '024****008'); assert.equal(r.data.receipt.totalMinor, 1000); assert.ok(!JSON.stringify(r.data).includes('0241230008')); assert.ok(!JSON.stringify(r.data).includes('buyer@'));
  for (const bad of ['0000000000000000', code.slice(1), 'X']) assert.equal((await c.get(`/api/public/receipt/${o.reference}/${bad}`)).status, 404); assert.equal((await c.get(`/api/public/receipt/RDCNOTREAL1/${code}`)).status, 404);
  const u = await checkout(c, product, { recipient_phone: '0241230009' }); assert.equal((await c.get(`/api/orders/${u.data.reference}?t=${u.data.accessToken}`)).data.order.receiptCode, null, 'nothing paid, no receipt');
});
test('payment ways and networks can be paused one by one', async () => {
  await put({ pay_card: false }); const c = new Client(); const r = await checkout(c, product, { recipient_phone: '0241230010', payment_method: 'card' }); assert.equal(r.status, 503); assert.match(r.data.error.message, /Card payments are paused/);
  assert.equal((await checkout(c, product, { recipient_phone: '0241230010', payment_method: 'mobile_money' })).status, 200); assert.equal((await c.get('/api/public/config')).data.payMethods.card, false); await put({ pay_card: true });
  assert.equal((await owner.put('/api/admin/guard/networks/MTN', { on: false })).status, 200); assert.notEqual((await checkout(c, product, { recipient_phone: '0241230011' })).status, 200); assert.equal((await c.get('/api/public/products')).data.products.filter((p) => p.network === 'MTN').length, 0);
  await owner.put('/api/admin/guard/networks/MTN', { on: true }); assert.equal((await checkout(c, product, { recipient_phone: '0241230011' })).status, 200);
});
test('locking stops buying, sending and refunds, signs others out, and opens only with the password', async () => {
  say.one = { outcome: 'success', supplierReference: 'A4' }; const cust = new Client(); await cust.post('/api/auth/register', { full_name: 'Ama Buyer', email: 'ama.lock@example.com', phone: '0241239001', password: 'Str0ng!Passw0rd' });
  const paid = await checkout(new Client(), product, { recipient_phone: '0241230012' }); const other = new Client();
  assert.equal((await cust.post('/api/admin/guard/lock', { reason: 'test it' })).status, 403); assert.equal((await other.post('/api/admin/guard/lock', { reason: 'test it' })).status, 401);
  assert.equal((await owner.post('/api/admin/guard/lock', { reason: 'test it' })).status, 200); assert.equal((await cust.get('/api/account/wallet')).status, 401, 'signed out'); assert.equal((await owner.get('/api/admin/guard')).data.guard.lockdown, true);
  assert.equal((await checkout(other, product, { recipient_phone: '0241230013' })).status, 503); assert.equal((await owner.post('/api/admin/orders', {})).status !== 200, true); assert.equal((await other.get('/api/public/config')).data.maintenance.enabled, true);
  calls.one.length = 0; await payOrder(paid.data.reference); await mod.jobs.drainJobs(); assert.equal(calls.one.length, 0, 'paid, but held'); assert.ok(['paid', 'queued'].includes(await orderStatus(paid.data.reference)));
  const [f] = await sql(`SELECT reference FROM orders WHERE status = 'failed' LIMIT 1`); if (f) assert.equal((await owner.post(`/api/admin/orders/${f.reference}/refund`, { reason: 'test refund' })).status, 423);
  assert.equal((await owner.post('/api/admin/guard/unlock', { password: 'wrong' })).status, 403); assert.equal((await owner.post('/api/admin/guard/unlock', { password: 'Str0ngPassw0rd' })).status, 200);
  await settle(); assert.equal(await orderStatus(paid.data.reference), 'successful', 'the waiting order goes out by itself');
  const log = (await sql(`SELECT action FROM audit_logs WHERE action LIKE 'guard.%'`)).map((x) => x.action); for (const a of ['guard.lock', 'guard.unlock', 'guard.network', 'guard.update']) assert.ok(log.includes(a), a);
});
test('guard settings refuse nonsense and strangers', async () => {
  for (const b of [{ lockdown: false }, { auto_refund_after_minutes: 1 }, { low_balance_minor: -5 }, { pay_card: 'no' }]) assert.equal((await put(b)).status, 400, JSON.stringify(b));
  assert.equal((await new Client().get('/api/admin/guard')).status, 401); assert.equal((await owner.put('/api/admin/settings/guard', { lockdown: false })).status, 403);
});
