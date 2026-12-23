import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, sql, Client, makeOwner, liveDataProduct, checkout } from './helpers.mjs';
const orders = await import('../dist/server/services/orders.js');

let owner; let c; let product;
before(async () => { await start(); owner = await makeOwner(); c = new Client(); product = await liveDataProduct(owner); });
after(async () => { await stop(); });

test('unpaid order: owners are told once, with details, after 10 minutes', async () => {
  const r = await checkout(c, product, { recipient_phone: '0551234567' });
  const ref = r.data?.order?.reference || r.data?.reference;
  assert.ok(ref, JSON.stringify(r.data));
  await orders.unpaidOrderAlerts();
  assert.equal((await sql(`SELECT 1 FROM notifications WHERE type='unpaid_order'`)).length, 0, 'too early');
  await sql(`UPDATE orders SET created_at = now() - interval '20 minutes', unpaid_alerted_at = NULL WHERE reference = $1`, [ref]);
  await orders.unpaidOrderAlerts();
  const n = await sql(`SELECT body FROM notifications WHERE type='unpaid_order'`);
  assert.ok(n.length >= 1);
  assert.match(n[0].body, new RegExp(ref));
  assert.match(n[0].body, /0551234567/);
  assert.equal((await sql(`SELECT 1 FROM order_events WHERE event_type='unpaid_alert'`)).length, 1, 'recorded on the order');
  await orders.unpaidOrderAlerts();
  assert.equal((await sql(`SELECT 1 FROM notifications WHERE type='unpaid_order'`)).length, n.length, 'only once');
});
