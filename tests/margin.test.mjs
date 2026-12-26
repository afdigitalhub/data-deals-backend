// Minimum profit: counted with the supplier's current price and the Paystack charge. No price moves without the owner's rule.
import test from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, sql, Client, makeOwner, liveDataProduct, checkout, payOrder, mod } from './helpers.mjs';
const M = await import('../dist/server/services/margin.js');
let owner, p, sup; const rule = { enabled: true, min_minor: 0, min_bps: 0, fee_bps: 195, stop_sales: true, auto_raise: false, auto_max_minor: 100 };
const set = (x) => owner.put('/api/admin/margin', { ...rule, ...x }); const row = async () => (await sql('SELECT * FROM products WHERE id = $1', [p.id]))[0];
const cost = async (m) => { await sql(`INSERT INTO supplier_prices (supplier_id, network_code, gb, price_minor) VALUES ($1,'MTN',2,$2) ON CONFLICT (supplier_id, network_code, gb) DO UPDATE SET price_minor = $2, seen_at = now()`, [sup, m]); await M.checkMargins(); };
const alerts = async () => (await sql(`SELECT count(*)::int AS n FROM notifications WHERE title LIKE 'Minimum profit%'`))[0].n; const old = () => sql(`UPDATE notifications SET created_at = now() - interval '2 hours'`);
test.before(async () => { await start(); owner = await makeOwner(); p = await liveDataProduct(owner, { price_minor: 600, cost_minor: 500 });
  sup = Number((await sql(`UPDATE suppliers SET is_enabled = true WHERE adapter = 'datamart' RETURNING id`))[0].id); await sql(`UPDATE settings SET value = jsonb_set(value, '{networks,MTN}', to_jsonb($1::int)) WHERE key = 'routing'`, [sup]); await sql(`INSERT INTO agent_cost_prices (product_id, price_minor) VALUES ($1, 595) ON CONFLICT DO NOTHING`, [p.id]).catch(() => {}); mod.settings.clearSettingsCache(); });
test.after(stop);
test('the lowest price covers the cost, the Paystack charge and the profit', () => {
  for (const [c, min, own] of [[500, 100, null], [550, 100, null], [1234, 0, 75], [10, 0, null], [98765, 500, null]]) { const r = { min_minor: min, min_bps: 0, fee_bps: 195 }; const x = M.lowestPrice(c, r, own); const left = (y) => y - c - M.feeOn(y, 195); assert.equal(x % 10, 0); assert.ok(left(x) >= (own ?? min)); assert.ok(left(x - 10) < (own ?? min)); }
  assert.equal(M.wanted(1000, { min_minor: 50, min_bps: 1000 }, null), 100); assert.equal(M.wanted(1000, { min_minor: 50, min_bps: 1000 }, 20), 20);
});
test("Richard's example: cost rises from 5.00 to 5.50, the bundle stops, he is told once, the price is not touched", async () => {
  await set({ min_minor: 80 }); await cost(500); assert.equal((await row()).sold_out, false); const a = await alerts();
  await cost(550); await M.checkMargins(); await old(); await M.checkMargins(); const r = await row(); assert.equal(r.sold_out, true); assert.equal(r.margin_hold, true); assert.equal(Number(r.price_minor), 600); assert.equal(await alerts(), a + 1);
  assert.equal((await checkout(new Client(), p)).status, 409); assert.equal((await owner.post(`/api/admin/products/${p.id}/stock`, { sold_out: false })).status, 409);
});
test('approving a good price puts it back on sale; a low one keeps it stopped', async () => {
  await owner.post(`/api/admin/margin/${p.id}/price`, { price_minor: 620 }); assert.equal((await row()).margin_hold, true);
  const need = (await owner.get('/api/admin/margin')).data.items.find((x) => x.id === Number(p.id)).needMinor; assert.equal((await owner.post(`/api/admin/margin/${p.id}/price`, { price_minor: need })).status, 200);
  const r = await row(); assert.equal(r.margin_hold, false); assert.equal(r.sold_out, false); assert.equal((await checkout(new Client(), p)).status, 200);
  assert.ok((await sql(`SELECT count(*)::int AS n FROM audit_logs WHERE action IN ('product.margin_stop','product.margin_back')`))[0].n >= 2);
});
test('sell anyway holds only until the cost rises again; the owner can be told only', async () => {
  await cost(600); assert.equal((await row()).margin_hold, true); assert.equal((await owner.post(`/api/admin/margin/${p.id}/allow`)).status, 200); await M.checkMargins(); assert.equal((await row()).sold_out, false);
  await cost(610); assert.equal((await row()).sold_out, true); await set({ min_minor: 80, stop_sales: false }); assert.equal((await row()).sold_out, false);
});
test('automatic price only inside his limit', async () => {
  const was = Number((await row()).price_minor); await cost(1500); await set({ min_minor: 80, auto_raise: true, auto_max_minor: 100 }); assert.equal(Number((await row()).price_minor), was, 'too big a change waits for him'); assert.equal((await row()).margin_hold, true);
  await sql('UPDATE agent_cost_prices SET price_minor = 690 WHERE product_id = $1', [p.id]); await cost(640); const r = await row(); assert.ok(Number(r.price_minor) > was && Number(r.price_minor) <= was + 100); assert.equal(r.sold_out, false); assert.equal((await sql(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'product.price_rule'`))[0].n, 1);
});
test('an agent price below cost is told, and customers can still buy', async () => {
  await sql('UPDATE agent_cost_prices SET price_minor = 600 WHERE product_id = $1', [p.id]); await old(); const a = await alerts(); await M.checkMargins(); assert.equal(await alerts(), a + 1); assert.equal((await owner.get('/api/admin/margin')).data.items.find((x) => x.id === Number(p.id)).agentLoss, true); assert.equal((await row()).sold_out, false);
});
test('a bundle he marked out of stock himself is never put back by the check', async () => {
  await owner.post(`/api/admin/products/${p.id}/stock`, { sold_out: true }); await cost(100); assert.equal((await row()).sold_out, true); await owner.post(`/api/admin/products/${p.id}/stock`, { sold_out: false });
  const c = new Client(); assert.equal((await c.get('/api/admin/margin')).status, 401); assert.equal((await c.put('/api/admin/margin', rule)).status, 401); assert.equal((await set({ fee_bps: 9000 })).status, 400);
});
test('the live page shows real orders with hidden numbers, and can be switched off', async () => {
  const c = new Client(); const o = await checkout(c, p, { recipient_phone: '0241234987' }); await payOrder(o.data.reference); await sql(`UPDATE orders SET status = 'successful', paid_at = now() - interval '12 seconds', delivered_at = now() WHERE reference = $1`, [o.data.reference]);
  const r = await c.get('/api/public/live'); assert.equal(r.data.items[0].phone, '024****987'); assert.equal(r.data.items[0].seconds, 12); assert.ok(!JSON.stringify(r.data).includes('0241234987')); assert.ok(!JSON.stringify(r.data).includes(o.data.reference));
  assert.equal((await owner.put('/api/admin/settings/live_page', { enabled: false })).status, 200); assert.equal((await c.get('/api/public/live')).data.items.length, 0);
});
