// MTN Instant (Datahub): a second separate package. It must never mix with MTN Express or the normal bundles.
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const calls = [];
const fake = http.createServer((req, res) => {
  let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
    calls.push({ u: req.url, b: b ? JSON.parse(b) : null });
    res.setHeader('content-type', 'application/json');
    if (req.url.startsWith('/balance')) return res.end(JSON.stringify({ success: true, balance: 500, data: { balance: 500 } }));
    if (req.url === '/purchases/instant-eligibility') { const v = globalThis.verifyReply; if (!v) { res.statusCode = 404; return res.end('{}'); } res.statusCode = v[0]; return res.end(JSON.stringify(v[1])); }
    if (req.url === '/data-purchase') return res.end(JSON.stringify({ success: true, data: { reference: 'DH' + calls.length, status: 'SUCCESSFUL' } }));
    if (req.url === '/order') return res.end(JSON.stringify({ reference: 'EX' + calls.length, status: 'delivered' }));
    res.statusCode = 404; res.end('{}');
  });
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${fake.address().port}`;
Object.assign(process.env, { DATAHUB_API_KEY: 'test-key-not-real', DATAHUB_API_BASE_URL: url, DATABOSSHUB_API_KEY: 'test-key-not-real', DATABOSSHUB_API_BASE_URL: url });

const { start, stop, sql, makeOwner, liveDataProduct, checkout, payOrder, Client, mod } = await import('./helpers.mjs');
let owner, normal, dh, hub;
const sent = () => calls.filter((c) => c.u === '/data-purchase');
const list = async (line = 'instant') => (await owner.get(`/api/admin/express?line=${line}`)).data;
const save = (items, line = 'instant') => owner.put('/api/admin/express/prices', { items, line });
const turn = (on, line = 'instant') => owner.post('/api/admin/express/switch', { on, line });
test.before(async () => {
  await start(); owner = await makeOwner(); normal = await liveDataProduct(owner);
  const add = async (code, name) => (await sql(`INSERT INTO suppliers (code, name, adapter, is_enabled) VALUES ($1, $2, $1, false) ON CONFLICT (code) DO UPDATE SET is_enabled = false RETURNING *`, [code, name]))[0];
  hub = await add('databosshub', 'DataBossHub'); dh = await add('datahub', 'Datahub Ghana');
  for (const f of ['066_mtn_express', '072_mtn_instant', '066_mtn_express', '072_mtn_instant']) await sql(readFileSync(new URL(`../server/db/migrations/${f}.sql`, import.meta.url), 'utf8')); // safe to run twice
});
test.after(async () => { await stop(); fake.close(); });

test('after the update: 14 sizes with Mohammed\'s costs, all hidden, every price makes a profit, Express untouched', async () => {
  const d = await list();
  assert.equal(d.supplier.name, 'Datahub Ghana'); assert.equal(d.on, false);
  assert.deepEqual(d.products.map((p) => [p.gb, p.costMinor]), [[1, 490], [2, 980], [3, 1470], [4, 1960], [5, 2450], [6, 2940], [8, 3920], [10, 4760], [15, 7160], [20, 9550], [25, 11850], [30, 14250], [40, 19050], [50, 23700]]);
  assert.ok(d.products.every((p) => p.profitMinor > 0 && p.name.startsWith('MTN Instant')));
  const e = await list('express'); assert.equal(e.products.length, 15); assert.ok(e.products.every((p) => p.name.startsWith('MTN Express')));
  assert.equal((await owner.get('/api/admin/express')).data.products.length, 15);
  const c = (await owner.get('/api/public/config')).data; assert.equal(c.instantOn, false); assert.equal(c.expressOn, false);
});

test('the owner edits price and cost; a loss is refused; one box can never change the other package', async () => {
  const [a, b] = (await list()).products; const x = (await list('express')).products[0];
  assert.equal((await save([{ id: a.id, price_minor: 530 }, { id: b.id, price_minor: 980 }])).status, 400);
  assert.equal((await list()).products[0].priceMinor, a.priceMinor, 'nothing is saved when one price is bad');
  assert.equal((await save([{ id: a.id, price_minor: 530, cost_minor: 500 }])).data.products[0].costMinor, 500);
  assert.equal((await save([{ id: a.id, price_minor: 520, cost_minor: 515 }])).status, 400, 'the new cost is used for the loss check');
  assert.equal((await save([{ id: a.id, price_minor: 520, cost_minor: 490 }])).status, 200);
  assert.equal((await save([{ id: x.id, price_minor: 900 }])).status, 404); assert.equal((await save([{ id: a.id, price_minor: 900 }], 'express')).status, 404);
  await save([{ id: x.id, price_minor: 510, cost_minor: 1 }], 'express'); assert.equal((await list('express')).products[0].costMinor, x.costMinor, 'an Express cost is never typed by hand');
  await save([{ id: x.id, price_minor: x.priceMinor }], 'express');
});

test('the owner can test it while it is hidden and Datahub is off; only through Datahub, on the Instant line', async () => {
  const id = (await list()).products[0].id; await sql('UPDATE suppliers SET balance_minor = 50000');
  const send = (supplier, product, confirm) => owner.post('/api/admin/send-from-supplier', { supplier_id: Number(supplier), product_id: Number(product), phones: ['0241234564'], batch_key: `inst-${supplier}-${product}`, confirm });
  assert.equal((await send(hub.id, id, false)).status, 400); assert.equal((await send(dh.id, (await list('express')).products[0].id, false)).status, 400);
  const o = (await owner.get('/api/admin/send-options')).data; assert.equal(o.products.filter((p) => p.instant).length, 14); assert.equal(o.products.filter((p) => p.express).length, 15);
  assert.deepEqual(o.suppliers.filter((s) => s.instant).map((s) => s.name), ['Datahub Ghana']);
  const r = await send(dh.id, id, true); assert.equal(r.data.ok, 1, JSON.stringify(r.data));
  const b = sent().at(-1).b; assert.equal(b.networkKey, 'MTN_INSTANT'); assert.equal(b.capacity, '1'); assert.equal(b.recipient, '0241234564');
  await send(dh.id, normal.id, true); assert.equal(sent().at(-1).b.networkKey, 'YELLO', 'a normal bundle stays on the normal line');
});

test('each package has its own switch and follows its own supplier', async () => {
  assert.equal((await turn(true)).status, 409, 'Datahub is off'); await sql('UPDATE suppliers SET is_enabled = true WHERE id = $1', [dh.id]);
  assert.equal((await turn(true)).data.on, true); const c = (await owner.get('/api/public/config')).data; assert.equal(c.instantOn, true); assert.equal(c.expressOn, false);
  assert.equal((await list('express')).on, false); assert.deepEqual((await owner.get('/api/public/express')).data.products, []);
  const pub = (await owner.get('/api/public/instant')).data.products; assert.equal(pub.length, 14); assert.ok(!/datahub|cost/i.test(JSON.stringify(pub)), 'customers never see the cost or the supplier');
  assert.ok((await owner.get('/api/public/products')).data.products.every((p) => p.category !== 'express'));
  await sql('UPDATE suppliers SET is_enabled = true WHERE id = $1', [hub.id]); assert.equal((await turn(true, 'express')).data.on, true);
  assert.equal((await owner.get('/api/public/express')).data.products.length, 15); assert.equal((await owner.get('/api/public/instant')).data.products.length, 14);
  const n = calls.length; const p = await owner.post('/api/checkout/quote', { product_id: pub[0].id, promo_code: 'ANYCODE' }); assert.match(JSON.stringify(p.data), /MTN Instant/); assert.equal(calls.length, n);
});

test('a paid order goes to the Instant line once; agents and Sub-Agents set their own prices and earn the right profit', async () => {
  const mk = async (n, slug) => {
    const c = new Client(); await c.post('/api/auth/register', { full_name: `Kofi ${slug}`, email: `${slug}@example.com`, phone: `024001008${n}`, password: 'Kelewele24x' });
    const ap = await c.post('/api/agent/apply', { store_name: `${slug} Data`, whatsapp: '0241112233', slug }); assert.equal(ap.status, 201, JSON.stringify(ap.data));
    c.agentId = ap.data.agent.id; await sql(`UPDATE agents SET status = 'active' WHERE id = $1`, [c.agentId]); return c;
  };
  const agent = await mk(1, 'in-agent'); const sub = await mk(2, 'in-sub'); await sql('UPDATE agents SET parent_agent_id = $2 WHERE id = $1', [sub.agentId, agent.agentId]);
  const id = (await list()).products[0].id; const guest = new Client(); const mine = async (c) => (await c.get('/api/agent/products')).data.products.find((p) => p.productId === id);
  assert.equal((await mine(agent)).costMinor, 520); assert.equal((await agent.put('/api/agent/prices', { items: [{ product_id: id, price_minor: 519 }] })).status, 400, 'never below cost');
  assert.equal((await agent.put('/api/agent/prices', { items: [{ product_id: id, price_minor: 560 }] })).status, 200); assert.equal((await mine(sub)).costMinor, 560);
  assert.equal((await sub.put('/api/agent/prices', { items: [{ product_id: id, price_minor: 600 }] })).status, 200);
  const st = (await guest.get('/api/store/in-sub')).data.products; assert.equal(st.filter((p) => p.name.startsWith('MTN Instant')).length, 14); assert.equal(st.filter((p) => p.name.startsWith('MTN Express')).length, 15);
  globalThis.verifyReply = [200, { success: true, data: { eligible: true } }];
  const o = await checkout(guest, { id, network_code: 'MTN' }, { recipient_phone: '0241234888', store_slug: 'in-sub' }); assert.equal(o.data.totalMinor, 600, JSON.stringify(o.data));
  const before = sent().length; await payOrder(o.data.reference); await mod.jobs.drainJobs(); await mod.jobs.drainJobs();
  assert.equal(sent().length, before + 1); assert.equal(sent().at(-1).b.networkKey, 'MTN_INSTANT'); assert.equal(sent().at(-1).b.recipient, '0241234888');
  const r = (await sql('SELECT status, agent_profit_minor AS a, parent_profit_minor AS p FROM orders WHERE reference = $1', [o.data.reference]))[0]; assert.equal(r.status, 'successful'); assert.equal(Number(r.a), 40); assert.equal(Number(r.p), 40);
  await sql('UPDATE suppliers SET is_enabled = false WHERE id = $1', [dh.id]);
  const off = (await guest.get('/api/store/in-sub')).data.products; assert.equal(off.filter((p) => p.name.startsWith('MTN Instant')).length, 0); assert.equal(off.filter((p) => p.name.startsWith('MTN Express')).length, 15);
  assert.equal((await guest.post('/api/checkout/quote', { product_id: id })).status, 404);
});

test('money is taken only for a number that surely can receive MTN Instant; the rest are sent to the normal bundle', async () => {
  const { interpretDatahubVerify } = await import('../dist/server/suppliers/adapters.js');
  assert.equal(interpretDatahubVerify(400, { message: 'This number is not eligible to buy MTN Instant data.' }), false); assert.equal(interpretDatahubVerify(200, { data: { eligible: true } }), true); assert.equal(interpretDatahubVerify(500, {}), null); assert.equal(interpretDatahubVerify(404, null), null); assert.equal(interpretDatahubVerify(200, { success: true, data: { verified: false } }), null);
  await sql(`UPDATE suppliers SET is_enabled = true, balance_minor = 50000 WHERE id = $1`, [dh.id]); await turn(true); const p = (await list()).products[1]; const buy = (n, more = {}) => checkout(new Client(), { id: p.id, network_code: 'MTN' }, { recipient_phone: n, ...more });
  const look = (n) => new Client().post('/api/checkout/quote', { product_id: p.id, recipient_phone: n }); const orders = async () => Number((await sql('SELECT count(*) AS n FROM orders'))[0].n); const n0 = await orders();
  const same = (await sql(`SELECT id FROM products WHERE status = 'live' AND network_code = 'MTN' AND data_mb = 2048 AND COALESCE(category,'') <> 'express' ORDER BY price_minor, id LIMIT 1`))[0];
  assert.ok(same, 'a normal 2GB is on sale'); const no = [400, { success: false, message: 'This number is not eligible to buy MTN Instant data.' }]; const yes = [200, { success: true, data: { eligible: true } }];
  const busy = [503, { success: false, error: 'Eligibility check unavailable', message: 'MTN Instant eligibility could not be checked right now. Please try again later.', data: { eligible: false, reason: 'check_unavailable' } }]; assert.equal(interpretDatahubVerify(...busy), null); assert.equal(interpretDatahubVerify(200, busy[1]), null);
  for (const v of [no, null, busy, [500, {}], [200, { success: true, data: { verified: false } }]]) { globalThis.verifyReply = v; for (const r of [await look('0241234777'), await buy('0241234777'), await buy('0241234777', { store_slug: 'in-sub' })]) { assert.equal(r.status, 422, JSON.stringify(r.data)); assert.equal(r.data.error.code, 'instant_not_allowed'); assert.match(r.data.error.message, /normal MTN bundle/); assert.equal(r.data.error.details.again, v === no ? undefined : '1'); assert.equal(r.data.error.details.normal_product, same ? String(same.id) : undefined); } }
  assert.equal(await orders(), n0, 'no order and nothing to pay');
  globalThis.verifyReply = null; assert.equal((await look('0241234888')).status, 200, 'it received MTN Instant before'); assert.equal((await list()).numberCheck, false);
  assert.equal((await checkout(new Client(), normal, { recipient_phone: '0241234777' })).status, 200, 'the normal bundle still sells to that number');
  globalThis.verifyReply = no; assert.equal((await look('0241234888')).status, 422, 'their answer today counts more than an old delivery'); { const b = calls.filter((c) => c.u === '/purchases/instant-eligibility').at(-1).b; assert.deepEqual(b, { phone: '0241234888', capacity: 2, is_ported_number: false }); }
  globalThis.verifyReply = yes; assert.equal((await list()).numberCheck, true); assert.equal((await look('0241234778')).status, 200); const r = await buy('0241234778'); assert.equal(r.status, 200, JSON.stringify(r.data));
  await sql(`INSERT INTO delivery_attempts (order_id, attempt_no, supplier_id, request_id, status, error_message) SELECT id, 99, $1, 'x-elig', 'failed', 'Datahub refused the order (nothing was charged): This number is not eligible to buy MTN Instant data.' FROM orders WHERE recipient_phone = '0241234778'`, [dh.id]);
  await sql(`UPDATE orders SET status = 'failed' WHERE recipient_phone = '0241234778'`); globalThis.verifyReply = null; assert.match((await look('0241234778')).data.error.message, /cannot receive MTN Instant/, 'remembered from before');
  assert.equal((await new Client().post('/api/checkout/quote', { product_id: p.id })).status, 200, 'the price can still be seen without a number');
});
