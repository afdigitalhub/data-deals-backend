// MTN Express: a separate package. It must never mix with the normal MTN bundles, and it must go to the Express line only.
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const calls = [];
const fake = http.createServer((req, res) => {
  let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
    calls.push({ m: req.method, u: decodeURIComponent(req.url), b: b ? JSON.parse(b) : null });
    res.setHeader('content-type', 'application/json');
    if (req.url.startsWith('/balance')) return res.end(JSON.stringify({ success: true, balance: 500 }));
    if (req.url.startsWith('/bundles')) return res.end(JSON.stringify({ success: true, data: [{ network: 'Express(MTN)', data_plan: '1GB', price: '4.05' }, { network: 'Express(MTN)', data_plan: '2GB', price: '8.00' }, { network: 'MTN', data_plan: '1GB', price: '3.98' }] }));
    if (req.url === '/order') return res.end(JSON.stringify({ reference: 'EX' + calls.length, status: 'delivered' }));
    res.statusCode = 404; res.end('{}');
  });
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
process.env.DATABOSSHUB_API_KEY = 'test-key-not-real';
process.env.DATABOSSHUB_API_BASE_URL = `http://127.0.0.1:${fake.address().port}`;
process.env.DATABOSSHUB_MTN_NETWORK = 'MTN'; // the normal line is set to "MTN": Express must still go to Express(MTN)

const { start, stop, sql, makeOwner, liveDataProduct, checkout, payOrder, Client, mod } = await import('./helpers.mjs');
let owner, normal, sup;
const orders = () => calls.filter((c) => c.u === '/order');
const list = async () => (await owner.get('/api/admin/express')).data;
test.before(async () => {
  await start(); owner = await makeOwner(); normal = await liveDataProduct(owner);
  sup = (await sql(`INSERT INTO suppliers (code, name, adapter, is_enabled) VALUES ('databosshub', 'DataBossHub', 'databosshub', false) RETURNING *`))[0];
  const m = readFileSync(new URL('../server/db/migrations/066_mtn_express.sql', import.meta.url), 'utf8');
  await sql(m); await sql(m); // safe to run twice
});
test.after(async () => { await stop(); fake.close(); });

test('after the update: 15 sizes, all hidden, each above the normal cost, normal bundles untouched', async () => {
  const d = await list();
  assert.equal(d.products.length, 15); assert.equal(d.on, false);
  assert.ok(d.products.every((p) => p.profitMinor > 0), 'every price makes a profit after the Paystack fee');
  assert.equal((await sql(`SELECT count(*)::int AS n FROM products WHERE category = 'express' AND status <> 'paused'`))[0].n, 0);
  assert.equal((await sql('SELECT status FROM products WHERE id = $1', [normal.id]))[0].status, 'live');
  const pub = await owner.get('/api/public/express'); assert.deepEqual(pub.data.products, []);
  assert.equal((await owner.get('/api/public/config')).data.expressOn, false);
});

test('the owner can test it from the dashboard while customers cannot see it, and only through DataBossHub', async () => {
  const id = (await list()).products[0].id; await sql('UPDATE suppliers SET balance_minor = 50000 WHERE id = $1', [sup.id]);
  const other = (await sql(`SELECT id FROM suppliers WHERE code = 'datamart'`))[0];
  if (other) assert.ok((await owner.post('/api/admin/send-from-supplier', { supplier_id: Number(other.id), product_id: id, phones: ['0241234564'], batch_key: 'exbatch-a1', confirm: false })).status >= 400);
  const opt = (await owner.get('/api/admin/send-options')).data;
  assert.equal(opt.products.filter((p) => p.express).length, 15); assert.deepEqual(opt.suppliers.filter((s) => s.express).map((s) => s.name), ['DataBossHub']);
  const r = await owner.post('/api/admin/send-from-supplier', { supplier_id: Number(sup.id), product_id: id, phones: ['0241234564'], batch_key: 'exbatch-b1', confirm: true });
  assert.equal(r.data.ok, 1, JSON.stringify(r.data));
  assert.deepEqual(orders().at(-1).b, { network: 'Express(MTN)', data_plan: '1GB', beneficiary: '0241234564' });
});

test('it cannot be shown while the supplier is off, and a hidden bundle cannot be bought', async () => {
  const no = await owner.post('/api/admin/express/switch', { on: true });
  assert.equal(no.status, 409); assert.equal((await list()).on, false);
  const id = (await list()).products[0].id;
  assert.equal((await owner.post('/api/checkout/quote', { product_id: id })).status, 404);
  assert.equal((await owner.post(`/api/admin/products/${id}/status`, { status: 'live', confirm_pricing: true })).status, 409, 'it can never become a normal live bundle');
  await assert.rejects(sql(`UPDATE products SET status = 'live' WHERE id = $1`, [id]), 'the database refuses it too');
  await assert.rejects(sql(`UPDATE products SET status = 'express' WHERE id = $1`, [normal.id]));
});

test('the prices are the ones Mohammed gave (100GB is higher, because GHS 410 would make a loss)', async () => {
  assert.deepEqual((await list()).products.map((p) => p.priceMinor), [500, 1000, 1450, 1830, 2300, 2680, 3530, 4320, 6450, 8450, 10400, 12500, 16600, 20800, 42000]);
  assert.equal((await owner.put('/api/admin/express/prices', { items: [{ id: (await list()).products[14].id, price_minor: 41000 }] })).status, 400);
});

test('the owner changes a price; a price that makes a loss is refused and nothing is saved', async () => {
  const [a, b] = (await list()).products;
  const bad = await owner.put('/api/admin/express/prices', { items: [{ id: a.id, price_minor: 600 }, { id: b.id, price_minor: 811 }] });
  assert.equal(bad.status, 400); assert.equal((await list()).products[0].priceMinor, a.priceMinor);
  const ok = await owner.put('/api/admin/express/prices', { items: [{ id: a.id, price_minor: 520 }] });
  assert.equal(ok.status, 200); assert.equal(ok.data.products[0].priceMinor, 520); assert.equal((await owner.put('/api/admin/express/prices', { items: [{ id: a.id, price_minor: 500 }] })).status, 200);
  assert.equal((await sql(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'product.update' AND entity_id = $1`, [String(a.id)]))[0].n, 2);
  assert.equal((await owner.put('/api/admin/express/prices', { items: [{ id: Number(normal.id), price_minor: 500 }] })).status, 404, 'normal bundles cannot be changed here');
  const c = await owner.post('/api/admin/express/costs', {}); assert.equal(c.data.changed, 1); assert.equal(c.data.products[1].costMinor, 800); assert.equal(c.data.products[0].costMinor, 405);
});

test('on sale: its own list only, never in the normal list, bulk, stores or prizes; paid orders go to the Express line', async () => {
  await sql('UPDATE suppliers SET is_enabled = true WHERE id = $1', [sup.id]);
  const on = await owner.post('/api/admin/express/switch', { on: true }); assert.equal(on.data.on, true, JSON.stringify(on.data));
  const pub = (await owner.get('/api/public/express')).data.products; assert.equal(pub.length, 15); assert.equal(pub[0].name, 'MTN Express 1GB');
  assert.ok(!('costMinor' in pub[0]) && !JSON.stringify(pub).toLowerCase().includes('databoss'), 'customers never see the cost or the supplier');
  assert.equal((await owner.get('/api/public/config')).data.expressOn, true);
  const all = (await owner.get('/api/public/products')).data.products; assert.ok(all.length && all.every((p) => p.category !== 'express'));
  assert.equal((await sql(`SELECT count(*)::int AS n FROM products WHERE status = 'live' AND category = 'express'`))[0].n, 0);
  const qt = await owner.post('/api/checkout/quote', { product_id: pub[0].id }); assert.equal(qt.data.quote.totalMinor, 500); assert.equal(qt.data.quote.express, true);
  assert.equal((await owner.post('/api/checkout/quote', { product_id: pub[0].id, promo_code: 'ANYCODE' })).data.error?.code ?? 'promo_express', 'promo_express');
  const o = await checkout(owner, { ...pub[0], network_code: 'MTN' }, { recipient_phone: '0241234999' });
  assert.ok(o.data.reference, JSON.stringify(o.data)); const before = orders().length;
  await payOrder(o.data.reference);
  await mod.jobs.drainJobs();
  assert.equal(orders().length, before + 1); assert.deepEqual(orders().at(-1).b, { network: 'Express(MTN)', data_plan: '1GB', beneficiary: '0241234999' });
});

test('a spin credit on the phone is kept for a normal bundle, not used on Express', async () => {
  await sql(`INSERT INTO phone_credits (phone, kind, value_bps, source, expires_at) VALUES ('0241234777', 'percent', 1000, 'spin', now() + interval '1 day')`);
  assert.equal((await owner.post('/api/checkout/quote', { product_id: Number(normal.id), recipient_phone: '0241234777' })).data.quote.totalMinor, 900);
  const id = (await list()).products[0].id;
  const e = await owner.post('/api/checkout/quote', { product_id: id, recipient_phone: '0241234777' }); assert.equal(e.data.quote.totalMinor, 500);
});

test('agent and sub agent stores: on the store and the price list, own prices on top, right profit, never in bulk, wheels or free codes', async () => {
  const mk = async (n, slug) => {
    const c = new Client(); const r = await c.post('/api/auth/register', { full_name: `Kofi ${slug}`, email: `${slug}@example.com`, phone: `024001009${n}`, password: 'Kelewele24x' }); assert.equal(r.status, 201);
    const ap = await c.post('/api/agent/apply', { store_name: `${slug} Data`, whatsapp: '0241112233', slug }); assert.equal(ap.status, 201, JSON.stringify(ap.data));
    c.agentId = ap.data.agent.id; await sql(`UPDATE agents SET status = 'active' WHERE id = $1`, [c.agentId]); return c;
  };
  const agent = await mk(1, 'ex-agent'); const sub = await mk(2, 'ex-sub'); await sql('UPDATE agents SET parent_agent_id = $2 WHERE id = $1', [sub.agentId, agent.agentId]);
  const id = (await list()).products[0].id; const guest = new Client();
  const mine = async (c) => (await c.get('/api/agent/products')).data.products.filter((p) => p.category === 'express');
  assert.equal((await mine(agent)).length, 15); assert.equal((await mine(agent))[0].costMinor, 500, 'the agent pays the Express price');
  assert.equal((await agent.put('/api/agent/prices', { items: [{ product_id: id, price_minor: 499 }] })).status, 400, 'never below cost');
  assert.equal((await agent.put('/api/agent/prices', { items: [{ product_id: id, price_minor: 550 }] })).status, 200);
  assert.equal((await mine(sub))[0].costMinor, 550);
  assert.equal((await sub.put('/api/agent/prices', { items: [{ product_id: id, price_minor: 600 }] })).status, 200);
  for (const [slug, price] of [['ex-agent', 550], ['ex-sub', 600]]) {
    const st = (await guest.get(`/api/store/${slug}`)).data.products; const ex = st.filter((p) => p.category === 'express');
    assert.equal(ex.length, 15); assert.equal(ex[0].name, 'MTN Express 1GB'); assert.equal(ex[0].priceMinor, price); assert.ok(st.length > 15, 'normal bundles are still there');
    const qt = await guest.post('/api/checkout/quote', { product_id: id, store_slug: slug }); assert.equal(qt.data.quote.totalMinor, price);
    const chk = (await guest.post(`/api/store/${slug}/bulk/check`, { text: '0241700001 @ 1GB', network: 'MTN' })).data; assert.equal(chk.lines[0].status, 'ok'); assert.notEqual(chk.lines[0].productId, id, 'bulk never picks Express');
  }
  assert.ok((await agent.get('/api/agent/free-codes')).data.products.every((p) => p.id !== id));
  assert.equal((await agent.get('/api/agent/spin-promo')).data.products.length, (await sql(`SELECT count(*)::int AS n FROM products WHERE status = 'live' AND kind = 'data' AND data_mb <= 51200`))[0].n, 'only the normal bundles');
  const o = await checkout(guest, { id, network_code: 'MTN' }, { recipient_phone: '0241234888', store_slug: 'ex-sub' }); assert.ok(o.data.reference, JSON.stringify(o.data)); assert.equal(o.data.totalMinor, 600);
  const before = orders().length; await payOrder(o.data.reference);
  await mod.jobs.drainJobs();
  assert.deepEqual(orders().at(-1).b, { network: 'Express(MTN)', data_plan: '1GB', beneficiary: '0241234888' });
  const r = (await sql('SELECT agent_profit_minor AS a, parent_profit_minor AS p FROM orders WHERE reference = $1', [o.data.reference]))[0]; assert.equal(Number(r.a), 50); assert.equal(Number(r.p), 50);
  await sql('UPDATE suppliers SET is_enabled = false WHERE id = $1', [sup.id]);
  assert.equal((await guest.get('/api/store/ex-sub')).data.products.filter((p) => p.category === 'express').length, 0); assert.equal((await mine(agent)).length, 0);
  assert.equal((await guest.post('/api/checkout/quote', { product_id: id, store_slug: 'ex-sub' })).status, 404);
  await sql('UPDATE suppliers SET is_enabled = true WHERE id = $1', [sup.id]);
});

test('switching the supplier off hides it at once and stops new orders; the switch hides it too', async () => {
  const id = (await list()).products[0].id;
  await sql('UPDATE suppliers SET is_enabled = false WHERE id = $1', [sup.id]);
  assert.deepEqual((await owner.get('/api/public/express')).data.products, []);
  assert.equal((await owner.post('/api/checkout/quote', { product_id: id })).status, 404);
  await sql('UPDATE suppliers SET is_enabled = true WHERE id = $1', [sup.id]);
  assert.equal((await owner.post('/api/checkout/quote', { product_id: id })).status, 200);
  assert.equal((await owner.post('/api/admin/express/switch', { on: false })).data.on, false);
  assert.equal((await owner.post('/api/checkout/quote', { product_id: id })).status, 404);
});
