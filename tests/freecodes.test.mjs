import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, sql, Client, makeOwner, liveDataProduct, mod } from './helpers.mjs';

let owner; let product;
before(async () => {
  await start();
  owner = await makeOwner();
  product = await liveDataProduct(owner, { name: '2GB F', price_minor: 1000 });
  await owner.put('/api/admin/agent-pricing', { items: [{ product_id: product.id, price_minor: 800 }] });
});
after(async () => { await stop(); });

async function agent(slug) {
  const c = new Client();
  const r = await c.post('/api/auth/register', { full_name: 'Free Agent', email: `${slug}@example.com`, phone: `02400${String([...slug].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 100000, 7)).padStart(5, '0')}`, password: 'Kelewele24x' });
  c.id = r.data.user.id;
  const a = await c.post('/api/agent/apply', { store_name: 'Free Data Shop', whatsapp: `02411${String([...slug].reduce((h, ch) => (h * 17 + ch.charCodeAt(0)) % 100000, 3)).padStart(5, '0')}`, slug });
  assert.equal(a.status, 201, JSON.stringify(a.data));
  const ap = await owner.post(`/api/admin/agents/${a.data.agent.id}/status`, { action: 'approve', note: 'Checked her details' }); assert.equal(ap.status, 200);
  c.agentId = a.data.agent.id;
  return c;
}

test('agent makes free codes from profit, a customer claims once, delivery is queued, and rules apply', async () => {
  const a = await agent('freeshop');
  const gen = { product_id: product.id, qty: 2, expires_minutes: 60, pay_from: 'profit' };
  assert.equal((await a.post('/api/agent/free-codes', gen)).status, 409, 'no profit yet');
  await sql(`INSERT INTO agent_ledger (agent_id, type, amount_minor, note) VALUES ($1,'adjustment',5000,'test')`, [a.agentId]);
  const r = await a.post('/api/agent/free-codes', gen);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.totalMinor, 1600);
  assert.equal((await sql(`SELECT COALESCE(sum(amount_minor),0)::int AS b FROM agent_ledger WHERE agent_id = $1`, [a.agentId]))[0].b, 3400);
  const [c1, c2] = r.data.codes;
  const pub = new Client();
  assert.equal((await pub.get('/api/free/available?store=freeshop')).data.available.enabled, true);
  assert.equal((await pub.get('/api/free/available')).data.available.hasCodes, false, 'main site has no codes yet');
  assert.equal((await pub.post('/api/free/claim', { code: c1, phone: '0241234567' })).status, 404, 'agent codes do not work on the main site');
  const ok = await pub.post('/api/free/claim', { code: c1, phone: '0241234567', store_slug: 'freeshop' });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.claim.gb, 2);
  await mod.jobs.drainJobs();
  assert.ok((await sql(`SELECT 1 FROM orders WHERE reference = $1 AND status IN ('queued','processing','successful','paid','needs_review')`, [ok.data.claim.reference])).length);
  assert.equal((await pub.post('/api/free/claim', { code: c1, phone: '0241234568', store_slug: 'freeshop' })).status, 409, 'used');
  // Minimum orders rule, then the OFF switch.
  const cur = (await owner.get('/api/admin/settings')).data.settings.agents;
  assert.equal((await owner.put('/api/admin/free-codes/settings', { claim_enabled: true, min_orders_customer: 1, min_orders_agent: 0 })).status, 200);
  const blocked = await pub.post('/api/free/claim', { code: c2, phone: '0249999999', store_slug: 'freeshop' });
  assert.equal(blocked.status, 403, JSON.stringify(blocked.data));
  await owner.put('/api/admin/free-codes/settings', { claim_enabled: true, min_orders_customer: 0, min_orders_agent: 0 });
  assert.equal((await a.post('/api/agent/free-claim', { enabled: false })).status, 200);
  assert.equal((await pub.post('/api/free/claim', { code: c2, phone: '0249999999', store_slug: 'freeshop' })).status, 403, 'button off');
  const list = await a.get('/api/agent/free-codes');
  assert.equal(list.data.batches[0].claimed, 1);
  assert.equal(list.data.batches[0].active, 1);
  void cur;
});

test('admin codes work on the main site without charging anyone', async () => {
  const r = await owner.post('/api/admin/free-codes', { product_id: product.id, qty: 1, expires_minutes: 30 });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const ok = await new Client().post('/api/free/claim', { code: r.data.codes[0], phone: '0201112222' });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
});

test('owner-funded spin: budget, own prize, pay from profit only on a win, code claimed with FREE DATA', async () => {
  const a = await agent('spinshop');
  await sql(`INSERT INTO agent_ledger (agent_id, type, amount_minor, note) VALUES ($1,'adjustment',5000,'test')`, [a.agentId]);
  const bad = await a.post('/api/agent/spin-promo', { budget_minor: 2000, pay_from: 'profit', try_again_weight: 0, prizes: [{ network: 'MTN', gb: 33, weight: 10 }] });
  assert.equal(bad.status, 400, 'not a bundle we sell');
  const mb = (await sql(`SELECT data_mb FROM products WHERE id = $1`, [product.id]))[0].data_mb;
  const ok = await a.post('/api/agent/spin-promo', { budget_minor: 2000, pay_from: 'profit', try_again_weight: 0, prizes: [{ network: 'MTN', gb: mb / 1024, weight: 10 }] });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  const buyer = new Client();
  const o = await buyer.post('/api/checkout/orders', { idempotency_key: Math.random().toString(36).slice(2) + Date.now(), product_id: product.id, network_code: 'MTN', recipient_phone: '0241234560', email: 'b@example.com', store_slug: 'spinshop' });
  assert.equal(o.status, 200, JSON.stringify(o.data));
  const { payOrder } = await import('./helpers.mjs');
  await payOrder(o.data.reference);
  const t = o.data.accessToken;
  const st = await buyer.get(`/api/orders/${o.data.reference}/spin?t=${t}`);
  assert.equal(st.data.spin.state, 'ready', JSON.stringify(st.data));
  const sp = await buyer.post(`/api/orders/${o.data.reference}/spin?t=${t}`);
  assert.equal(sp.status, 200, JSON.stringify(sp.data));
  assert.equal(sp.data.result.kind, 'free_bundle');
  assert.ok(sp.data.result.code);
  assert.equal((await sql(`SELECT COALESCE(sum(amount_minor),0)::int AS b FROM agent_ledger WHERE agent_id = $1 AND type = 'adjustment'`, [a.agentId]))[0].b, 5000 - 800);
  const claim = await new Client().post('/api/free/claim', { code: sp.data.result.code, phone: '0249998888', store_slug: 'spinshop' });
  assert.equal(claim.status, 200, JSON.stringify(claim.data));
  const ov = await a.get('/api/agent/spin-promo');
  assert.equal(ov.data.current.spentMinor, 800);
});

test('unverified numbers are held for the admin when the switch is on', async () => {
  const { setSupplierNumberCheck } = await import('../dist/server/services/numbers.js');
  assert.equal((await owner.put('/api/admin/free-codes/settings', { claim_enabled: true, min_orders_customer: 0, min_orders_agent: 0, hold_unverified: true })).status, 200);
  const { payOrder, newKey } = await import('./helpers.mjs');
  const c = new Client();
  const o = await c.post('/api/checkout/orders', { idempotency_key: newKey(), product_id: product.id, network_code: 'MTN', recipient_phone: '0207771234', email: 'h@example.com' });
  assert.equal(o.status, 200, JSON.stringify(o.data));
  // The supplier says no after the order was placed: only that holds it (a number that is simply new here is not held, see holdnew.test).
  setSupplierNumberCheck(async () => 'not_verified');
  await payOrder(o.data.reference);
  await mod.jobs.drainJobs(); setSupplierNumberCheck(null);
  assert.equal((await sql(`SELECT status FROM orders WHERE reference = $1`, [o.data.reference]))[0].status, 'needs_review');
  await owner.put('/api/admin/free-codes/settings', { claim_enabled: true, min_orders_customer: 0, min_orders_agent: 0, hold_unverified: false });
});
