// The owner is told when a supplier stops answering, when many payments fail, and when something looks unusual. Each once.
import test from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, sql, makeOwner, liveDataProduct, checkout, payOrder, Client, mod } from './helpers.mjs';
const w = await import('../dist/server/services/watch.js');
let owner, product; const titles = async () => (await sql(`SELECT title FROM notifications WHERE type = 'admin_alert' ORDER BY id`)).map((x) => x.title);
test.before(async () => { await start(); owner = await makeOwner(); product = await liveDataProduct(owner); });
test.after(stop);
test('supplier down, told once, then back', async () => {
  const t = Date.now(); const min = 60_000;
  await w.supplierAnswered(9, 'Test Supplier', false, t); await w.supplierAnswered(9, 'Test Supplier', false, t + min);
  assert.equal((await titles()).length, 0, 'a short blip is not reported');
  for (const m of [5, 10, 15]) await w.supplierAnswered(9, 'Test Supplier', false, t + m * min);
  await w.supplierAnswered(9, 'Test Supplier', true, t + 20 * min); await w.supplierAnswered(9, 'Test Supplier', true, t + 25 * min);
  assert.deepEqual(await titles(), ['Test Supplier is not answering', 'Test Supplier is back']);
});
test('normal sales are quiet; many failures, many orders and a large order are reported once', async () => {
  const c = new Client(); const refs = [];
  for (let i = 0; i < 10; i++) { const r = await checkout(c, product, { recipient_phone: `02412801${String(i).padStart(2, '0')}`, contact_phone: '0241280100' }); assert.equal(r.status, 200, JSON.stringify(r.data)); refs.push(r.data.reference); }
  for (const r of refs.slice(0, 9)) await payOrder(r);
  await sql('UPDATE orders SET is_test = false');
  const before = (await titles()).length; await w.watchActivity(); assert.equal((await titles()).length, before, 'nothing unusual yet');
  await payOrder(refs[9]); await sql(`UPDATE orders SET contact_phone = '0241280100'`);
  await sql(`UPDATE orders SET total_minor = 45000 WHERE reference = $1`, [refs[0]]);
  await sql(`UPDATE payments SET status = 'failed', gateway_response = 'Timeout', updated_at = now() WHERE order_id IN (SELECT id FROM orders ORDER BY id LIMIT 5)`);
  await w.watchActivity(); await w.watchActivity();
  const now = (await titles()).slice(before); assert.deepEqual(now.sort(), ['Many payments are failing', `Large order: ${refs[0]}`, 'Unusual: 10 orders in 30 minutes'].sort());
});
