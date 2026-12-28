// WAEC and BECE cards from DataMart: the buyer gets the serial and PIN, money moves once, and nothing is refunded on a guess.
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
const calls = []; let mode = 'ok', status = null;
const card = (i, type) => ({ purchaseId: `p${i}`, reference: `CHKW${i}`, checkerType: type, serialNumber: `WEC${i}`, pin: `99${i}`, price: 15.7 });
const srv = http.createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => {
  const j = b ? JSON.parse(b) : null; calls.push({ url: req.url, j, key: req.headers['x-api-key'] }); const send = (c, o) => { res.writeHead(c, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (req.url === '/api/checkers/products') return send(200, { status: 'success', data: [{ id: 'a', name: 'WAEC', price: 15.7, inStock: true, stockCount: 6 }, { id: 'b', name: 'BECE', price: 15.7, inStock: false, stockCount: 0 }] });
  if (req.url.startsWith('/api/checkers/order-status/')) return status ? send(200, { status: 'success', data: { ...status, orderStatus: 'completed' } }) : send(404, { status: 'error', message: 'Reference not found' });
  if (mode === 'poor') return send(400, { status: 'error', message: 'Insufficient wallet balance' });
  if (mode === 'dup') return send(400, { status: 'error', message: 'Duplicate reference' });
  if (mode === 'crash') return send(500, { status: 'error', message: 'Server error' });
  if (mode === 'gateway') { res.writeHead(502); return res.end('<html>bad gateway</html>'); }
  if (mode === 'drop') return req.socket.destroy();
  if (mode === 'short') return send(201, { status: 'success', data: { cards: [card(1, 'WAEC')], totalCost: 31.4 } });
  if (req.url === '/api/checkers/purchase') return send(201, { status: 'success', data: card(1, j.checkerType) });
  if (req.url === '/api/checkers/bulk-purchase') return send(201, { status: 'success', data: { totalCost: 15.7 * j.quantity, cards: Array.from({ length: j.quantity }, (_, i) => card(i + 1, j.checkerType)) } });
  send(404, {}); }); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
process.env.DATAMART_API_KEY = 'dm_test_key'; process.env.DATAMART_API_BASE_URL = `http://127.0.0.1:${srv.address().port}/api/developer`; delete process.env.DATASIKA_API_KEY;
const { start, stop, sql, Client, makeOwner, mod, postWebhook } = await import('./helpers.mjs');
let owner, c; const PRICE = 1570 + 200; const bal = async () => (await c.get('/api/account/wallet')).data.balanceMinor; const buy = (quantity = 1, extra = {}) => c.post('/api/services/checker', { checker_id: 'datamart:WAEC', quantity, ...extra });
test.before(async () => { await start(); owner = await makeOwner(); await sql(`UPDATE suppliers SET is_enabled = (adapter = 'datamart')`); c = new Client();
  const r = await c.post('/api/auth/register', { full_name: 'Abena Card', email: 'card@example.com', phone: '0241000019', password: 'Kelewele24x' }); assert.equal((await owner.post(`/api/admin/customers/${r.data.user.id}/wallet`, { amount_minor: 50000, reason: 'Test credit' })).status, 200); });
test.after(async () => { await stop(); srv.close(); });

test('only cards in stock are on sale, at their price plus the profit', async () => {
  const k = (await new Client().get('/api/services')).data.checker; assert.equal(k.available, true); assert.deepEqual(k.items, [{ id: 'datamart:WAEC', name: 'WAEC checker', priceMinor: PRICE }]); assert.equal(calls[0].key, 'dm_test_key');
  assert.deepEqual((await new Client().get('/api/public/config')).data.services, { mashup: false, checker: true }, 'the menu shows only what is on sale');
});
test('one card, then several: serial and PIN shown, paid once, cost kept; a text only when a number was typed', async () => {
  const b0 = await bal(); calls.length = 0; const r = await buy(); assert.equal(r.status, 201, JSON.stringify(r.data)); assert.equal(r.data.order.status, 'delivered'); assert.deepEqual(r.data.order.items, [{ serial: 'WEC1', pin: '991' }]); assert.equal(await bal(), b0 - PRICE);
  const one = calls.find((x) => x.url === '/api/checkers/purchase').j; assert.equal(one.checkerType, 'WAEC'); assert.equal(one.phoneNumber, '0241000019'); assert.equal(one.skipSms, true); assert.equal(one.ref, r.data.order.reference);
  const m = await buy(3, { phone: '0551112223' }); assert.equal(m.data.order.items.length, 3); assert.equal(await bal(), b0 - 4 * PRICE); const many = calls.find((x) => x.url === '/api/checkers/bulk-purchase').j; assert.equal(many.quantity, 3); assert.equal(many.skipSms, false); assert.equal(many.phoneNumber, '0551112223');
  assert.deepEqual((await sql(`SELECT cost_minor::int AS n FROM service_orders ORDER BY id`)).map((x) => x.n), [1570, 4710]);
});
test('more than they have, or more than 20, is refused before any money moves', async () => {
  const b0 = await bal(); calls.length = 0; const r = await buy(7); assert.equal(r.status, 409); assert.match(r.data.error.message, /Only 6 left/); assert.equal((await buy(21)).status, 400); assert.equal((await c.post('/api/services/checker', { checker_id: 'datamart:BECE', quantity: 1 })).status, 404); assert.equal(await bal(), b0); assert.equal(calls.filter((x) => /purchase/.test(x.url)).length, 0);
});
test('a plain refusal gives the money back; anything unclear waits for a person', async () => {
  for (const [m, want] of [['poor', 'failed'], ['crash', 'failed'], ['dup', 'unverified'], ['gateway', 'unverified'], ['drop', 'unverified']]) { mode = m; const b0 = await bal(); const o = (await buy()).data.order; assert.equal(o.status, want, m); assert.equal(await bal(), want === 'failed' ? b0 : b0 - PRICE, m); }
  mode = 'short'; const b0 = await bal(); assert.equal((await buy(2)).data.order.status, 'unverified'); assert.equal(await bal(), b0 - 2 * PRICE); mode = 'ok';
});
test('the line breaks after they sold it: the card is read again, and the admin can check a waiting one', async () => {
  mode = 'drop'; status = card(7, 'WAEC'); const o = (await buy()).data.order; assert.equal(o.status, 'delivered'); assert.deepEqual(o.items, [{ serial: 'WEC7', pin: '997' }]);
  status = null; const w = (await buy()).data.order; assert.equal(w.status, 'unverified'); const id = (await owner.get('/api/admin/services')).data.orders.find((x) => x.reference === w.reference).id; const check = () => owner.post(`/api/admin/services/orders/${id}`, { action: 'check' });
  const b0 = await bal(); assert.equal((await check()).status, 200); assert.equal((await c.get(`/api/services/orders/${w.reference}`)).data.order.status, 'unverified'); status = card(8, 'WAEC'); await check(); await check(); const d = (await c.get(`/api/services/orders/${w.reference}`)).data.order; assert.equal(d.status, 'delivered'); assert.deepEqual(d.items, [{ serial: 'WEC8', pin: '998' }]); assert.equal(await bal(), b0); mode = 'ok';
});
test('on an agent store without a phone number: paid with MoMo, delivered once, nobody is texted', async () => {
  mode = 'ok'; status = null; await sql(`UPDATE settings SET value = jsonb_set(value, '{support_phone}', '"0244000111"') WHERE key = 'business'`);
  await sql(`INSERT INTO settings (key, value) SELECT 'business', '{"name":"Shop","support_phone":"0244000111"}' WHERE NOT EXISTS (SELECT 1 FROM settings WHERE key = 'business')`);
  const a = new Client(); await a.post('/api/auth/register', { full_name: 'Card Agent', email: 'cardag@example.com', phone: '0241000778', password: 'Kelewele24x' }); const ap = await a.post('/api/agent/apply', { store_name: 'Card Store', whatsapp: '0241112233', slug: 'cardstore' }); assert.equal(ap.status, 201);
  if (ap.data.agent.status === 'pending') await owner.post(`/api/admin/agents/${ap.data.agent.id}/status`, { action: 'approve', note: 'Looks good' });
  const v = new Client(); const r = await v.post('/api/store/cardstore/services/checker', { checker_id: 'datamart:WAEC', quantity: 1 }); assert.equal(r.status, 201, JSON.stringify(r.data)); assert.equal(r.data.priceMinor, PRICE); calls.length = 0;
  const p = (await sql(`SELECT p.reference FROM service_payments p JOIN service_orders o ON o.id = p.service_order_id WHERE o.reference = $1`, [r.data.reference]))[0].reference; mod.provider.fakeLedger.get(p).status = 'success';
  for (let i = 0; i < 2; i++) assert.equal((await postWebhook({ event: 'charge.success', data: { reference: p, status: 'success' } })).status, 200);
  const o = (await v.get(`/api/store-services/orders/${r.data.reference}?t=${r.data.token}`)).data.order; assert.equal(o.status, 'delivered'); assert.deepEqual(o.items, [{ serial: 'WEC1', pin: '991' }]);
  const sent = calls.filter((x) => x.url === '/api/checkers/purchase'); assert.equal(sent.length, 1); assert.equal(sent[0].j.skipSms, true); assert.match(sent[0].j.phoneNumber, /^0\d{9}$/);
});
