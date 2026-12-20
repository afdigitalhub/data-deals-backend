import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

let fake; let afaState = 'processing';
const calls = [];
fake = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => { body += d; });
  req.on('end', () => {
    const json = body ? JSON.parse(body) : null;
    calls.push({ url: req.url, json, idem: req.headers['idempotency-key'] });
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.url === '/api-catalog') return send(200, { services: { result_checkers: { available: true, items: [{ checker_id: 'b7e2f0a1-9c3d-4e5f-8a1b-2c3d4e5f6a7b', key: 'bece', name: 'BECE Results Checker', price: 17.5, in_stock: true, stock: 9 }] }, mtn_afa: { available: true, price: 12 } } });
    if (req.url === '/api-buy-checker') {
      if (json.quantity === 3) return send(500, { error: 'purchase_failed' });
      if (json.quantity === 4) return send(409, { error: 'out_of_stock' });
      return send(200, { order_id: 'SLC-1', status: 'completed', amount_charged: 17.5 * json.quantity, items: Array.from({ length: json.quantity }, (_, i) => ({ serial: `100${i}`, pin: `200${i}` })) });
    }
    if (req.url === '/api-afa-register') {
      if (json.town === 'Already') return send(409, { error: 'already_registered' });
      return send(200, { registration_id: 'AFA-1', status: 'processing', amount_charged: 12 });
    }
    if (req.url.startsWith('/api-order-status')) return send(200, { order_id: 'AFA-1', status: afaState, terminal: afaState !== 'processing' });
    send(404, { error: 'nope' });
  });
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
process.env.DATASIKA_API_KEY = 'dsk_live_test';
process.env.DATASIKA_API_BASE_URL = `http://127.0.0.1:${fake.address().port}`;
const { start, stop, sql, Client, makeOwner, mod } = await import('./helpers.mjs');

let owner; let c;
before(async () => {
  await start();
  owner = await makeOwner();
  await sql(`UPDATE suppliers SET is_enabled = true WHERE adapter = 'datasika'`);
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
