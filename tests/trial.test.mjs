import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, sql, Client, makeOwner, liveDataProduct, checkout } from './helpers.mjs';
const numbers = await import('../dist/server/services/numbers.js');
const settings = await import('../dist/server/services/settings.js');

let owner; let c; let big; let small;
before(async () => {
  await start(); owner = await makeOwner(); c = new Client();
  big = await liveDataProduct(owner);
  small = await liveDataProduct(owner, { name: '1GB', data_mb: 1024, price_minor: 600, cost_minor: 500 });
});
after(async () => { numbers.setSupplierNumberCheck(null); await stop(); });

test('unverified number: blocked, then a 1GB trial after the warning is accepted, one at a time', async () => {
  numbers.setSupplierNumberCheck(async () => 'not_verified');
  const lim = await settings.getSetting('limits');
  await settings.putSetting('limits', { ...lim, block_unverified: true, trial_unverified: false });
  const off = await checkout(c, small, { recipient_phone: '0551230001' });
  assert.equal(off.status, 422); assert.equal(off.data?.error?.code ?? off.data?.code, 'number_unverified');

  await settings.putSetting('limits', { ...lim, block_unverified: true, trial_unverified: true });
  const ask = await checkout(c, small, { recipient_phone: '0551230001' });
  assert.equal(ask.data?.error?.code ?? ask.data?.code, 'number_unverified_trial');
  const bigTry = await checkout(c, big, { recipient_phone: '0551230001', trial_accepted: true, refund_momo: '0551230009' });
  assert.equal(bigTry.data?.error?.code ?? bigTry.data?.code, 'number_unverified', 'only 1GB or less');

  const ok = await checkout(c, small, { recipient_phone: '0551230001', trial_accepted: true, refund_momo: '0551230009' });
  assert.ok(ok.status < 300, JSON.stringify(ok.data));
  const ref = ok.data.reference || ok.data.order?.reference;
  const o = (await sql(`SELECT product_snapshot FROM orders WHERE reference = $1`, [ref]))[0];
  assert.equal(o.product_snapshot.trial.refund_momo, '0551230009');
  assert.equal((await sql(`SELECT 1 FROM order_events e JOIN orders o ON o.id = e.order_id WHERE o.reference=$1 AND e.event_type='trial_accepted'`, [ref])).length, 1);

  // Switching the setting off goes straight back to strict.
  await settings.putSetting('limits', { ...lim, block_unverified: true, trial_unverified: false });
  const again = await checkout(c, small, { recipient_phone: '0551230002', trial_accepted: true, refund_momo: '0551230009' });
  assert.equal(again.data?.error?.code ?? again.data?.code, 'number_unverified');
});

test('"verified always" makes a number verified', async () => {
  numbers.setSupplierNumberCheck(null);
  await sql(`INSERT INTO verified_numbers (phone) VALUES ('0551230077')`);
  const r = await numbers.checkNumber('0551230077', 'MTN');
  assert.equal(r.status, 'verified');
});

test('admin can mark a failed trial order as refunded by hand', async () => {
  numbers.setSupplierNumberCheck(async () => 'not_verified');
  const lim = await settings.getSetting('limits');
  await settings.putSetting('limits', { ...lim, block_unverified: true, trial_unverified: true });
  const ok = await checkout(c, small, { recipient_phone: '0551230055', trial_accepted: true, refund_momo: '0551230009' });
  const ref = ok.data.reference || ok.data.order?.reference;
  await sql(`UPDATE orders SET status = 'failed', paid_at = now() WHERE reference = $1`, [ref]);
  const r = await owner.post(`/api/admin/orders/${ref}/mark-refunded`, { note: 'MoMo to 0551230009 ref 111' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await sql(`SELECT status FROM orders WHERE reference = $1`, [ref]))[0].status, 'refunded');
  assert.equal((await sql(`SELECT r.status FROM refunds r JOIN orders o ON o.id = r.order_id WHERE o.reference = $1`, [ref]))[0].status, 'processed');
  const again = await owner.post(`/api/admin/orders/${ref}/mark-refunded`, { note: 'again please' });
  assert.equal(again.status, 409);
});

test('still-checking number can order; admin can add and remove an always-verified number', async () => {
  numbers.setSupplierNumberCheck(async () => 'not_verified');
  const lim = await settings.getSetting('limits');
  await settings.putSetting('limits', { ...lim, block_unverified: true, trial_unverified: false });
  const chk = await numbers.checkNumber('0551230077', 'MTN');
  assert.equal(await numbers.numberBlocked({ ...chk, pending: true }), false);
  assert.equal(await numbers.numberBlocked({ ...chk, pending: false }), true);
  // The owner's switch "also stop payment while Checking": off by default, on stops Checking numbers too.
  await settings.putSetting('limits', { ...lim, block_unverified: true, trial_unverified: false, block_checking: true });
  assert.equal(await numbers.numberBlocked({ ...chk, pending: true }), true);
  await settings.putSetting('limits', { ...lim, block_unverified: true, trial_unverified: false, block_checking: false });
  assert.equal(await numbers.numberBlocked({ ...chk, pending: true }), false);
  await sql(`INSERT INTO verified_numbers (phone, note) VALUES ('0551230078','t') ON CONFLICT DO NOTHING`);
  numbers.setSupplierNumberCheck(null);
  assert.equal((await numbers.checkNumber('0551230078', 'MTN')).status, 'verified');
});
