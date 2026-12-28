// AFA, Result checkers and MashUp on a store link: the visitor pays with MoMo (no wallet), the store adds its own price.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

let afaState = 'processing';
const calls = [];
const fake = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => { body += d; });
  req.on('end', () => {
    const json = body ? JSON.parse(body) : null;
    calls.push({ url: req.url, json });
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.url === '/api-catalog') return send(200, { services: { result_checkers: { available: true, items: [{ checker_id: 'b7e2f0a1-9c3d-4e5f-8a1b-2c3d4e5f6a7b', key: 'bece', name: 'BECE Results Checker', price: 17.5, in_stock: true, stock: 50 }] }, mtn_afa: { available: true, price: 12 } } });
    if (req.url === '/api-buy-checker') {
      if (json.quantity === 3) return send(500, { error: 'purchase_failed' });
      if (json.quantity === 4) return send(409, { error: 'out_of_stock' });
      return send(200, { order_id: 'SLC-1', status: 'completed', amount_charged: 17.5 * json.quantity, items: Array.from({ length: json.quantity }, (_, i) => ({ serial: `100${i}`, pin: `200${i}` })) });
    }
    if (req.url === '/api-afa-register') return send(200, { registration_id: 'AFA-1', status: 'processing', amount_charged: 12 });
    if (req.url.startsWith('/api-order-status')) return send(200, { order_id: 'AFA-1', status: afaState, terminal: afaState !== 'processing' });
    send(404, { error: 'nope' });
  });
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
process.env.DATASIKA_API_KEY = 'dsk_live_test';
process.env.DATASIKA_API_BASE_URL = `http://127.0.0.1:${fake.address().port}`;
const { start, stop, sql, Client, makeOwner, mod, postWebhook } = await import('./helpers.mjs');
const store = await import('../dist/server/services/storeservices.js');

let owner; let agentC; let n = 0;
before(async () => {
  await start(); owner = await makeOwner();
  await sql(`UPDATE suppliers SET is_enabled = true WHERE adapter = 'datasika'`);
  agentC = new Client();
  const r = await agentC.post('/api/auth/register', { full_name: 'Store Owner', email: 'svcstore@example.com', phone: '0241000777', password: 'Kelewele24x' });
  assert.equal(r.status, 201);
  const ap = await agentC.post('/api/agent/apply', { store_name: 'Svc Store', whatsapp: '0241112233', slug: 'svcstore' });
  assert.equal(ap.status, 201, JSON.stringify(ap.data));
  if (ap.data.agent.status === 'pending') assert.equal((await owner.post(`/api/admin/agents/${ap.data.agent.id}/status`, { action: 'approve', note: 'Looks good' })).status, 200);
  const put = await agentC.put('/api/agent/service-prices', { afa_minor: 300, checker_minor: 150, mashup_minor: 100 });
  assert.equal(put.status, 200, JSON.stringify(put.data));
});
after(async () => { await stop(); await new Promise((r) => fake.close(r)); });

const profit = async () => Number((await sql(`SELECT COALESCE(sum(amount_minor),0) AS s FROM agent_ledger a JOIN agents g ON g.id = a.agent_id WHERE g.slug = 'svcstore' AND a.type = 'service_profit'`))[0].s);
const buyCalls = (u) => calls.filter((c) => c.url === u).length;
async function paid(ref, status = 'success') {
  const p = (await sql(`SELECT p.reference FROM service_payments p JOIN service_orders o ON o.id = p.service_order_id WHERE o.reference = $1 ORDER BY p.id DESC`, [ref]))[0].reference;
  mod.provider.fakeLedger.get(p).status = status;
  return { p, hook: await postWebhook({ event: status === 'success' ? 'charge.success' : 'charge.failed', data: { reference: p, status } }) };
}
const buyer = () => new Client();

test('store catalog: price = platform price + the store markup; only the store owner can set it', async () => {
  const c = (await buyer().get('/api/store/svcstore/services')).data;
  assert.equal(c.checker.items[0].priceMinor, 1750 + 200 + 150);
  assert.equal(c.afa.priceMinor, 1200 + 300 + 300);
  assert.equal((await buyer().put('/api/agent/service-prices', { afa_minor: 1 })).status === 200, false);
  assert.equal((await agentC.put('/api/agent/service-prices', { afa_minor: -5 })).status, 400);
  assert.equal((await buyer().get('/api/store/nostore/services')).status, 404);
});

test('checker on a store link: pay with MoMo, delivered once, the store earns its markup once', async () => {
  const b = buyer();
  const r = await b.post('/api/store/svcstore/services/checker', { checker_id: 'b7e2f0a1-9c3d-4e5f-8a1b-2c3d4e5f6a7b', quantity: 2, email: 'visitor@example.com', price_minor: 1, markup_minor: 0 });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.priceMinor, 2 * 2100, 'price is worked out on the server');
  assert.ok(r.data.authorizationUrl && r.data.token);
  assert.equal(buyCalls('/api-buy-checker'), 0, 'nothing is bought before payment');
  const view = (t) => buyer().get(`/api/store-services/orders/${r.data.reference}?t=${t}`);
  assert.equal((await view(r.data.token)).data.order.status, 'awaiting_payment');
  assert.equal((await view('wrong')).status, 404);
  const x = await paid(r.data.reference);
  assert.equal(x.hook.status, 200);
  const o = (await view(r.data.token)).data.order;
  assert.equal(o.status, 'delivered'); assert.equal(o.items.length, 2);
  assert.equal(await profit(), 300);
  await paid(r.data.reference); // webhook replay
  assert.equal(buyCalls('/api-buy-checker'), 1); assert.equal(await profit(), 300);
  assert.equal((await sql('SELECT user_id FROM service_orders WHERE reference = $1', [r.data.reference]))[0].user_id, null);
});

test('supplier failure after payment: the visitor is refunded to MoMo, the store earns nothing', async () => {
  const b = buyer(); const before = await profit();
  const r = await b.post('/api/store/svcstore/services/checker', { checker_id: 'b7e2f0a1-9c3d-4e5f-8a1b-2c3d4e5f6a7b', quantity: 4, email: 'v2@example.com' });
  assert.equal(r.status, 201);
  const x = await paid(r.data.reference);
  const o = (await b.get(`/api/store-services/orders/${r.data.reference}?t=${r.data.token}`)).data.order;
  assert.equal(o.status, 'failed'); assert.equal(o.refunded, true);
  assert.ok(mod.provider.fakeRefunds.has('fake-refund-' + x.p));
  assert.equal(await profit(), before);
});

test('supplier gives no answer: unverified, and an admin refund goes back to the visitor once', async () => {
  const b = buyer();
  const r = await b.post('/api/store/svcstore/services/checker', { checker_id: 'b7e2f0a1-9c3d-4e5f-8a1b-2c3d4e5f6a7b', quantity: 3, email: 'v5@example.com' });
  const x = await paid(r.data.reference);
  assert.equal((await b.get(`/api/store-services/orders/${r.data.reference}?t=${r.data.token}`)).data.order.status, 'unverified');
  const id = (await sql('SELECT id FROM service_orders WHERE reference = $1', [r.data.reference]))[0].id;
  assert.equal((await owner.post(`/api/admin/services/orders/${id}`, { action: 'refund', note: 'Supplier did not answer' })).status, 200);
  assert.ok(mod.provider.fakeRefunds.has('fake-refund-' + x.p));
  assert.equal((await owner.post(`/api/admin/services/orders/${id}`, { action: 'refund', note: 'again' })).status, 409);
  assert.equal((await b.get(`/api/store-services/orders/${r.data.reference}?t=${r.data.token}`)).data.order.refunded, true);
});

test('unpaid, failed and underpaid payments never start the order; paying again works', async () => {
  const b = buyer();
  const r = await b.post('/api/store/svcstore/services/checker', { checker_id: 'b7e2f0a1-9c3d-4e5f-8a1b-2c3d4e5f6a7b', quantity: 1, email: 'v3@example.com' });
  const before = buyCalls('/api-buy-checker');
  await paid(r.data.reference, 'failed');
  let o = (await b.get(`/api/store-services/orders/${r.data.reference}?t=${r.data.token}`)).data.order;
  assert.equal(o.status, 'payment_failed'); assert.equal(buyCalls('/api-buy-checker'), before);
  const again = await b.post(`/api/store-services/orders/${r.data.reference}/pay?t=${r.data.token}`, {});
  assert.equal(again.status, 200, JSON.stringify(again.data)); assert.ok(again.data.authorizationUrl);
  // Underpaid: the provider says a smaller amount was paid.
  const p = (await sql(`SELECT p.reference FROM service_payments p JOIN service_orders o ON o.id = p.service_order_id WHERE o.reference = $1 ORDER BY p.id DESC`, [r.data.reference]))[0].reference;
  mod.provider.fakeLedger.get(p).status = 'success'; mod.provider.fakeLedger.get(p).amountMinor = 100;
  await postWebhook({ event: 'charge.success', data: { reference: p, status: 'success' } });
  o = (await b.get(`/api/store-services/orders/${r.data.reference}?t=${r.data.token}`)).data.order;
  assert.notEqual(o.status, 'delivered'); assert.equal(buyCalls('/api-buy-checker'), before);
  assert.equal((await sql('SELECT status FROM service_payments WHERE reference = $1', [p]))[0].status, 'needs_review');
});

test('AFA on a store link: Ghana Card is used for the supplier then dropped; profit lands when MTN confirms', async () => {
  const b = buyer(); const before = await profit();
  const body = { full_name: 'Kofi Mensah', phone: '0241230000', id_number: 'GHA-123456789-0', dob: '1990-01-01', region: 'Upper West', town: 'Wa', occupation: 'Farmer', email: 'afa@example.com' };
  const r = await b.post('/api/store/svcstore/services/afa', body);
  assert.equal(r.status, 201, JSON.stringify(r.data)); assert.equal(r.data.priceMinor, 1800);
  assert.equal((await b.post('/api/store/svcstore/services/afa', { ...body, email: 'nope' })).status, 400);
  await paid(r.data.reference);
  const row = (await sql('SELECT status, pending_input FROM service_orders WHERE reference = $1', [r.data.reference]))[0];
  assert.equal(row.status, 'sending'); assert.equal(row.pending_input, null, 'full card number is not kept');
  assert.equal(await profit(), before);
  afaState = 'delivered';
  await mod.serviceorders.pollServiceOrders();
  await sql(`UPDATE service_orders SET updated_at = now() - interval '2 minutes' WHERE reference = $1`, [r.data.reference]);
  await mod.serviceorders.pollServiceOrders();
  assert.equal((await b.get(`/api/store-services/orders/${r.data.reference}?t=${r.data.token}`)).data.order.status, 'delivered');
  assert.equal(await profit(), before + 300);
});

test('Track finds AFA, checker and MashUp orders: status only, never a name, a PIN or an unpaid order', async () => {
  const look = (b) => new Client().post('/api/orders/lookup', b);
  const b = buyer(); const af = await b.post('/api/store/svcstore/services/afa', { full_name: 'Esi Track', phone: '0241239911', id_number: 'GHA-111222333-4', dob: '1992-02-02', region: 'Ashanti', town: 'Kumasi', occupation: 'Tailor', contact_phone: '0241239911' });
  assert.equal(af.status, 201, JSON.stringify(af.data)); assert.equal((await look({ reference: af.data.reference })).status, 404, 'not paid yet');
  afaState = 'processing'; await paid(af.data.reference);
  const o = (await look({ reference: af.data.reference })).data.orders[0]; assert.equal(o.statusLabel, 'Sending'); assert.equal(o.recipient, '024****911'); assert.equal(o.service, true); assert.ok(o.paidAt);
  const real = (await sql(`SELECT p.amount_minor FROM service_payments p JOIN service_orders s ON s.id = p.service_order_id WHERE s.reference = $1 AND p.status = 'success'`, [af.data.reference]))[0]; assert.equal(o.paidMinor, Number(real.amount_minor), 'shows exactly what was paid');
  assert.equal((await look({ phone: '0241239911' })).data.orders[0].reference, af.data.reference);
  await sql(`UPDATE service_orders SET status = 'delivered', updated_at = now() WHERE reference = $1`, [af.data.reference]); const d = (await look({ reference: af.data.reference })).data; assert.equal(d.orders[0].statusLabel, 'Delivered'); assert.equal(d.orders[0].deliveredAt, null, 'a customer does not see the hour');
  const ck = (await sql(`SELECT reference FROM service_orders WHERE kind = 'checker' AND status = 'delivered' LIMIT 1`))[0]; const c = await look({ reference: ck.reference }); assert.equal(c.status, 200);
  for (const x of [JSON.stringify(d), JSON.stringify(c.data)]) assert.ok(!/Esi|serial|pin|1000|2000|GHA|email/i.test(x), x);
});

test('an AFA form that was never paid: after 24 hours the Ghana Card details go, the owner still sees it, and it cannot be paid by mistake', async () => {
  const b = buyer(); const form = { kind: 'afa', full_name: 'Yaa Unpaid', phone: '0241234511', id_number: 'GHA-987654321-0', dob: '1991-02-03', region: 'Ashanti', town: 'Kumasi', occupation: 'Trader', contact_phone: '0241234511' };
  const make = async () => { const r = await b.post('/api/store/svcstore/services/afa', form); assert.equal(r.status, 201, JSON.stringify(r.data)); await paid(r.data.reference, 'failed'); await b.get(`/api/store-services/orders/${r.data.reference}?t=${r.data.token}`); return r.data; };
  const row = async (ref) => (await sql('SELECT status, pending_input, input, note FROM service_orders WHERE reference = $1', [ref]))[0];
  const age = (ref) => sql(`UPDATE service_orders SET updated_at = now() - interval '25 hours' WHERE reference = $1`, [ref]);
  const old = await make(); const fresh = await make(); await age(old.reference);
  const other = await b.post('/api/store/svcstore/services/afa', form); await age(other.data.reference); // still waiting for the payment provider: never touched
  assert.equal(await store.clearUnpaidAfa(), 1); assert.equal(await store.clearUnpaidAfa(), 0);
  const r = await row(old.reference); assert.equal(r.status, 'payment_failed'); assert.equal(r.pending_input, null); assert.equal(r.input.full_name, 'Yaa Unpaid'); assert.ok(!JSON.stringify(r).includes('987654321')); assert.ok(!JSON.stringify(r).includes('1991'));
  assert.ok((await row(fresh.reference)).pending_input, 'a form from today can still be paid'); assert.ok((await row(other.data.reference)).pending_input);
  const seen = (await owner.get('/api/admin/services')).data.orders.find((o) => o.reference === old.reference);
  assert.equal(seen.input.full_name, 'Yaa Unpaid'); assert.equal(seen.statusLabel, 'Not paid'); assert.match(seen.note, /removed/);
  const again = await b.post(`/api/store-services/orders/${old.reference}/pay?t=${encodeURIComponent(old.token)}`, {}); assert.equal(again.status, 409, JSON.stringify(again.data));
  assert.equal((await b.post(`/api/store-services/orders/${fresh.reference}/pay?t=${encodeURIComponent(fresh.token)}`, {})).status, 200);
  const calls0 = buyCalls('/api-afa-register'); await paid(old.reference); // the old payment page is paid late
  assert.equal((await row(old.reference)).status, 'unverified'); assert.equal(buyCalls('/api-afa-register'), calls0, 'nothing is sent without details');
});

test('reconcile picks up a payment whose webhook never came, and the owner sees visitor orders', async () => {
  const b = buyer();
  const r = await b.post('/api/store/svcstore/services/checker', { checker_id: 'b7e2f0a1-9c3d-4e5f-8a1b-2c3d4e5f6a7b', quantity: 1, email: 'v4@example.com' });
  const p = (await sql(`SELECT p.reference FROM service_payments p JOIN service_orders o ON o.id = p.service_order_id WHERE o.reference = $1`, [r.data.reference]))[0].reference;
  mod.provider.fakeLedger.get(p).status = 'success';
  await sql(`UPDATE service_payments SET created_at = now() - interval '3 minutes' WHERE reference = $1`, [p]);
  await store.reconcileServicePayments();
  assert.equal((await sql('SELECT status FROM service_orders WHERE reference = $1', [r.data.reference]))[0].status, 'delivered');
  const adm = (await owner.get('/api/admin/services')).data.orders;
  assert.ok(adm.some((o) => o.reference === r.data.reference && o.store === 'Svc Store' && String(o.customer).startsWith('Guest')));
});

test('flyers: an agent adds up to 5, customers see them on the store, bad files are refused, only the owner can remove', async () => {
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  assert.equal((await buyer().post('/api/agent/flyers', { image: PNG })).status === 201, false, 'a visitor cannot add flyers');
  assert.equal((await agentC.post('/api/agent/flyers', { image: 'data:image/png;base64,AAAA' })).status, 400, 'not a real picture');
  assert.equal((await agentC.post('/api/agent/flyers', { image: PNG, link: 'http://insecure.example' })).status, 400, 'link must be https');
  const first = await agentC.post('/api/agent/flyers', { image: PNG, link: 'https://chat.whatsapp.com/abc' });
  assert.equal(first.status, 201, JSON.stringify(first.data));
  const pub = await buyer().get('/api/store/svcstore/flyers');
  assert.equal(pub.status, 200); assert.equal(pub.data.flyers.length, 1); assert.equal(pub.data.flyers[0].link, 'https://chat.whatsapp.com/abc');
  assert.match(pub.data.flyers[0].image, /^\/api\/store\/svcstore\/flyers\/\d+\/image$/);
  const img = await buyer().get(pub.data.flyers[0].image); assert.equal(img.status, 200);
  for (let i = 0; i < 4; i++) assert.equal((await agentC.post('/api/agent/flyers', { image: PNG })).status, 201);
  assert.equal((await agentC.post('/api/agent/flyers', { image: PNG })).status, 409, 'at most 5');
  assert.equal((await buyer().del(`/api/agent/flyers/${first.data.id}`)).status === 200, false);
  assert.equal((await agentC.del(`/api/agent/flyers/${first.data.id}`)).status, 200);
  assert.equal((await buyer().get('/api/store/svcstore/flyers')).data.flyers.length, 4);
  assert.equal((await buyer().get('/api/store/nostore/flyers')).status, 404);
});

test('store app: each store gets its own phone-app manifest that opens on that store', async () => {
  const r = await buyer().get('/api/store/svcstore/manifest.webmanifest');
  assert.equal(r.status, 200);
  assert.equal(r.data.name, 'Svc Store');
  assert.match(r.data.start_url, /^\/store\/svcstore/);
  assert.equal((await buyer().get('/api/store/nosuchstore/manifest.webmanifest')).status, 404);
});
