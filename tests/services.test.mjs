import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

let fake; let mashDone = false; let ecg2Token = false; let afaState = 'processing';
const calls = [];
fake = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => { body += d; });
  req.on('end', () => {
    const json = body ? JSON.parse(body) : null;
    calls.push({ url: req.url, json, idem: req.headers['idempotency-key'] });
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.url === '/api-catalog') return send(200, { services: { result_checkers: { available: true, items: [{ checker_id: 'b7e2f0a1-9c3d-4e5f-8a1b-2c3d4e5f6a7b', key: 'bece', name: 'BECE Results Checker', price: 17.5, in_stock: true, stock: 9 }] }, mtn_afa: { available: true, price: 12 }, electricity: { available: true }, water: { available: true } } });
    if (req.url === '/api-buy-checker') {
      if (json.quantity === 3) return send(500, { error: 'purchase_failed' });
      if (json.quantity === 4) return send(409, { error: 'out_of_stock' });
      return send(200, { order_id: 'SLC-1', status: 'completed', amount_charged: 17.5 * json.quantity, items: Array.from({ length: json.quantity }, (_, i) => ({ serial: `100${i}`, pin: `200${i}` })) });
    }
    if (req.url === '/api-afa-register') {
      if (json.town === 'Already') return send(409, { error: 'already_registered' });
      return send(200, { registration_id: 'AFA-1', status: 'processing', amount_charged: 12 });
    }
    if (req.url.startsWith('/api-order-status') && req.url.includes('SLB-ECG2')) return send(200, { order_id: 'SLB-ECG2', status: 'delivered', token: ecg2Token ? '1111-2222' : undefined });
    if (req.url.startsWith('/api-order-status')) return send(200, { order_id: 'AFA-1', status: afaState, terminal: afaState !== 'processing' });
    if (req.url === '/mashup/packages') return send(200, { status: 'success', open: true, currency: 'GHS', pricingTier: 'official', data: [{ comboCost: 10, price: 13, title: 'MTN MashUp ₵13', mb: 511, capacity: 0.5, onnetMins: 176, offnetMins: 22, sms: 45, validityDays: 30 }, { comboCost: 20, price: 24, title: 'MTN MashUp ₵24', mb: 1200, capacity: 1, onnetMins: 300, offnetMins: 40, sms: 80, validityDays: 30 }] });
    if (req.url === '/mashup/purchase') {
      if (json.comboCost === 20) return send(400, { status: 'error', code: 'INSUFFICIENT_BALANCE', message: 'Top up your wallet' });
      return send(200, { status: 'success', data: { orderId: 'o1', reference: json.ref, orderStatus: 'pending', price: 13 } });
    }
    if (req.url.startsWith('/order-status/')) return send(200, { status: 'success', data: { orderStatus: mashDone ? 'completed' : 'pending', reference: req.url.split('/').pop(), price: 13 } });
    if (req.url.startsWith('/api-pay-electricity')) {
      if (req.method === 'GET') return req.url.includes('0240000000') ? send(404, { error: 'not_found' }) : send(200, { meters: [{ meter: '0123456789', label: 'Meter 0123456789' }] });
      if (json.amount === 7) return send(502, { error: 'bill_failed' });
      if (json.amount === 8) return send(200, { order_id: 'SLB-ECG2', status: 'delivered', amount_charged: 8 });
      return send(200, { order_id: 'SLB-ECG1', status: 'delivered', amount_charged: json.amount, token: '1234-5678-9012-3456-7890' });
    }
    if (req.url.startsWith('/api-pay-water')) {
      if (req.method === 'GET') return send(200, { account_name: 'KOFI TEST', amount_due: 30, session_id: 'sess-1' });
      return send(200, { order_id: 'SLB-W1', status: 'delivered', amount_charged: json.amount });
    }
    send(404, { error: 'nope' });
  });
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
process.env.DATASIKA_API_KEY = 'dsk_live_test';
process.env.DATAMART_API_KEY = 'dm_test_key';
process.env.DATASIKA_API_BASE_URL = `http://127.0.0.1:${fake.address().port}`;
process.env.DATAMART_API_BASE_URL = `http://127.0.0.1:${fake.address().port}`;
const { start, stop, sql, Client, makeOwner, mod } = await import('./helpers.mjs');

let owner; let c;
before(async () => {
  await start();
  owner = await makeOwner();
  await sql(`UPDATE suppliers SET is_enabled = true WHERE adapter IN ('datasika','datamart')`);
  c = new Client();
  const r = await c.post('/api/auth/register', { full_name: 'Abena Ofori', email: 'svc@example.com', phone: '0241000009', password: 'Kelewele24x' });
  assert.equal(r.status, 201);
  c.id = r.data.user.id;
  const cr = await owner.post(`/api/admin/customers/${c.id}/wallet`, { amount_minor: 20000, reason: 'Test credit for services' });
  assert.equal(cr.status, 200, JSON.stringify(cr.data));
});
after(async () => { await stop(); await new Promise((r) => fake.close(r)); });
const bal = async () => (await c.get('/api/account/wallet')).data.balanceMinor;

test('catalog shows price = supplier price + markup', async () => {
  const r = await new Client().get('/api/services');
  assert.equal(r.data.checker.available, true);
  assert.equal(r.data.checker.items[0].priceMinor, 1750 + 200);
  assert.equal(r.data.afa.priceMinor, 1200 + 300);
});

test('checker: paid from wallet, PIN returned, delivered', async () => {
  const before = await bal();
  const r = await c.post('/api/services/checker', { checker_id: 'b7e2f0a1-9c3d-4e5f-8a1b-2c3d4e5f6a7b', quantity: 2 });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.order.status, 'delivered');
  assert.equal(r.data.order.items.length, 2);
  assert.equal(await bal(), before - 2 * 1950);
});

test('checker: out of stock is refunded in full; unknown outcome stays Unverified (no refund)', async () => {
  const b0 = await bal();
  const failed = await c.post('/api/services/checker', { checker_id: 'b7e2f0a1-9c3d-4e5f-8a1b-2c3d4e5f6a7b', quantity: 4 });
  assert.equal(failed.data.order.status, 'failed');
  assert.equal(failed.data.order.refunded, true);
  assert.equal(await bal(), b0);
  const unk = await c.post('/api/services/checker', { checker_id: 'b7e2f0a1-9c3d-4e5f-8a1b-2c3d4e5f6a7b', quantity: 3 });
  assert.equal(unk.data.order.status, 'unverified');
  assert.equal(await bal(), b0 - 3 * 1950);
  // admin refunds once only
  const list = (await owner.get('/api/admin/services')).data.orders;
  const o = list.find((x) => x.reference === unk.data.order.reference);
  assert.equal((await owner.post(`/api/admin/services/orders/${o.id}`, { action: 'refund' })).status, 200);
  assert.equal(await bal(), b0);
  assert.equal((await owner.post(`/api/admin/services/orders/${o.id}`, { action: 'refund' })).status, 409);
  assert.equal(await bal(), b0);
});

test('checker: cannot pay without enough money, and prices cannot be faked', async () => {
  const broke = new Client();
  await broke.post('/api/auth/register', { full_name: 'No Money', email: 'nm@example.com', phone: '0241000010', password: 'Kelewele24x' });
  const r = await broke.post('/api/services/checker', { checker_id: 'b7e2f0a1-9c3d-4e5f-8a1b-2c3d4e5f6a7b', quantity: 1, price_minor: 1 });
  assert.equal(r.status, 409);
  assert.equal((await new Client().post('/api/services/checker', { checker_id: 'b7e2f0a1-9c3d-4e5f-8a1b-2c3d4e5f6a7b', quantity: 1 })).status, 401);
});

test('afa: accepted, then delivered by polling; rejected one is refunded', async () => {
  const body = { full_name: 'Kwame Mensah', phone: '0241234567', id_number: 'GHA-123456789-0', dob: '1990-01-01', region: 'Ashanti', town: 'Kumasi', occupation: 'Trader' };
  const b0 = await bal();
  const r = await c.post('/api/services/afa', body);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.order.status, 'sending');
  assert.equal(await bal(), b0 - 1500);
  await mod.serviceorders.pollServiceOrders();
  await new Promise((x) => setTimeout(x, 100));
  assert.equal((await c.get(`/api/services/orders/${r.data.order.reference}`)).data.order.status, 'sending');
  await sql(`UPDATE service_orders SET updated_at = now() - interval '2 minutes'`);
  afaState = 'delivered';
  await mod.serviceorders.pollServiceOrders();
  assert.equal((await c.get(`/api/services/orders/${r.data.order.reference}`)).data.order.status, 'delivered');
  const dup = await c.post('/api/services/afa', { ...body, town: 'Already' });
  assert.equal(dup.data.order.status, 'failed');
  assert.equal(dup.data.order.refunded, true);
  assert.equal(await bal(), b0 - 1500);
  assert.equal((await c.post('/api/services/afa', { ...body, id_number: 'bad' })).status, 400);
});

test('bills: ECG meters, pay with token, price = amount + fee; failed is refunded', async () => {
  const cat = (await new Client().get('/api/services')).data.bills;
  assert.equal(cat.electricity, true); assert.equal(cat.water, true);
  const m = await c.get('/api/services/ecg/meters?phone=0241234567');
  assert.equal(m.data.meters.length, 1);
  const none = await c.get('/api/services/ecg/meters?phone=0240000000');
  assert.equal(none.data.ok, false);
  const b0 = await bal();
  const r = await c.post('/api/services/ecg', { phone: '0241234567', meter: '0123456789', amount_minor: 5000 });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.order.status, 'delivered');
  assert.equal(r.data.order.token, '1234-5678-9012-3456-7890');
  assert.equal(await bal(), b0 - 5100);
  const f = await c.post('/api/services/ecg', { phone: '0241234567', meter: '0123456789', amount_minor: 700 });
  assert.equal(f.data.order.status, 'failed'); assert.equal(f.data.order.refunded, true);
  assert.equal(await bal(), b0 - 5100);
  assert.equal((await c.post('/api/services/ecg', { phone: '0241234567', meter: '0123456789', amount_minor: 50 })).status, 400);
  const last = calls.filter((x) => x.url === '/api-pay-electricity' && x.json).pop();
  assert.ok(last.idem?.startsWith('aig-'));
});

test('bills: token arriving later is picked up; water verify then pay', async () => {
  const r = await c.post('/api/services/ecg', { phone: '0241234567', meter: '0123456789', amount_minor: 800 });
  assert.equal(r.data.order.status, 'delivered'); assert.equal(r.data.order.token, null);
  await sql(`UPDATE service_orders SET updated_at = now() - interval '2 minutes'`);
  ecg2Token = true;
  await mod.serviceorders.pollServiceOrders();
  assert.equal((await c.get(`/api/services/orders/${r.data.order.reference}`)).data.order.token, '1111-2222');
  const v = (await c.get('/api/services/water/verify?phone=0241234567&meter=123456')).data;
  assert.equal(v.accountName, 'KOFI TEST'); assert.equal(v.sessionId, 'sess-1');
  const b0 = await bal();
  const w = await c.post('/api/services/water', { phone: '0241234567', meter: '123456', session_id: v.sessionId, amount_minor: 3000, account_name: v.accountName });
  assert.equal(w.status, 201, JSON.stringify(w.data));
  assert.equal(w.data.order.status, 'delivered');
  assert.equal(await bal(), b0 - 3100);
});

test('mashup: price = DataMart price + markup, pending then delivered by polling; refused order is refunded', async () => {
  const cat = (await new Client().get('/api/services')).data.mashup;
  assert.equal(cat.available, true);
  assert.equal(cat.items.find((i) => i.comboCost === 10).priceMinor, 1300 + 100);
  const b0 = await bal();
  const r = await c.post('/api/services/mashup', { combo_cost: 10, phone: '0241234567' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.order.status, 'sending');
  assert.equal(await bal(), b0 - 1400);
  const sent = calls.filter((x) => x.url === '/mashup/purchase').pop();
  assert.equal(sent.json.comboCost, 10); assert.ok(sent.json.ref.startsWith('SV'));
  await sql(`UPDATE service_orders SET updated_at = now() - interval '2 minutes'`);
  mashDone = true;
  await mod.serviceorders.pollServiceOrders();
  assert.equal((await c.get(`/api/services/orders/${r.data.order.reference}`)).data.order.status, 'delivered');
  const f = await c.post('/api/services/mashup', { combo_cost: 20, phone: '0241234567' });
  assert.equal(f.data.order.status, 'failed'); assert.equal(f.data.order.refunded, true);
  assert.equal(await bal(), b0 - 1400);
  assert.equal((await c.post('/api/services/mashup', { combo_cost: 99, phone: '0241234567' })).status, 404);
});
