// "Hold unverified numbers" stops only a number the supplier refused. A first-time number, on any network, goes out by itself.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, sql, Client, makeOwner, liveDataProduct, checkout } from './helpers.mjs';
const numbers = await import('../dist/server/services/numbers.js'); const settings = await import('../dist/server/services/settings.js'); const orders = await import('../dist/server/services/orders.js');
let bundle;
before(async () => { await start(); const owner = await makeOwner(); bundle = await liveDataProduct(owner); await settings.putSetting('agents', { ...(await settings.getSetting('agents')), hold_unverified_numbers: true }); await settings.putSetting('limits', { ...(await settings.getSetting('limits')), block_unverified: false }); });
after(async () => { numbers.setSupplierNumberCheck(null); await stop(); });
const paid = async (phone) => { const r = await checkout(new Client(), bundle, { recipient_phone: phone }); assert.ok(r.status < 300, JSON.stringify(r.data)); const ref = r.data.reference ?? r.data.order?.reference; const [o] = await sql(`UPDATE orders SET status = 'paid', paid_at = now() WHERE reference = $1 RETURNING id`, [ref]); await orders.fulfil(o.id); return (await sql(`SELECT o.status, (SELECT count(*)::int FROM order_events e WHERE e.order_id = o.id AND e.event_type = 'unverified_number') AS held FROM orders o WHERE id = $1`, [o.id]))[0]; };
test('a first-time number nobody could check is not held', async () => { const o = await paid('0241660001'); assert.equal(o.held, 0); });
test('a number the supplier says is not verified is still held', async () => { numbers.setSupplierNumberCheck(async () => 'not_verified'); const o = await paid('0241660002'); assert.equal(o.status, 'needs_review'); assert.equal(o.held, 1); });
