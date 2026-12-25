// Two orders for the same number must be a few minutes apart, even after the first one is delivered.
import test from 'node:test';
import assert from 'node:assert/strict';

const { start, stop, sql, makeOwner, liveDataProduct, checkout, payOrder, Client } = await import('./helpers.mjs');
let owner, product, cur;
test.before(async () => { await start({ keepGap: true }); owner = await makeOwner(); product = await liveDataProduct(owner); cur = (await owner.get('/api/admin/settings')).data.settings.limits; });
test.after(async () => { await stop(); });

test('the gap setting is on for this shop (5 minutes) and can be changed in settings', async () => {
  assert.equal(cur.same_number_gap_minutes, 5);
  assert.equal((await owner.put('/api/admin/settings/limits', { ...cur, same_number_gap_minutes: 7 })).status, 200);
  assert.equal((await owner.get('/api/admin/settings')).data.settings.limits.same_number_gap_minutes, 7);
  assert.equal((await owner.put('/api/admin/settings/limits', { ...cur, same_number_gap_minutes: 5 })).status, 200);
});

test('a delivered order blocks a new one for the same number until the gap has passed', async () => {
  const phone = '0241230101';
  const first = await checkout(new Client(), product, { recipient_phone: phone });
  assert.equal(first.status, 200);
  await payOrder(first.data.reference);
  await sql(`UPDATE orders SET status = 'successful', delivered_at = now(), paid_at = now() - interval '2 minutes' WHERE reference = $1`, [first.data.reference]);
  const blocked = await checkout(new Client(), product, { recipient_phone: phone });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.data.error.code, 'same_number_recent');
  assert.match(blocked.data.error.message, /just received an order/);
  assert.match(blocked.data.error.message, /about [1-5] minute/);
  // other numbers are not affected
  assert.equal((await checkout(new Client(), product, { recipient_phone: '0241230102' })).status, 200);
  // after the gap, the same number can order again
  await sql(`UPDATE orders SET paid_at = now() - interval '6 minutes' WHERE reference = $1`, [first.data.reference]);
  assert.equal((await checkout(new Client(), product, { recipient_phone: phone })).status, 200);
});

test('an order that was never paid does not block the number, and 0 switches the gap off', async () => {
  const phone = '0241230103';
  assert.equal((await checkout(new Client(), product, { recipient_phone: phone })).status, 200);
  assert.equal((await checkout(new Client(), product, { recipient_phone: phone })).status, 200);
  const paid = await checkout(new Client(), product, { recipient_phone: '0241230104' });
  await payOrder(paid.data.reference);
  await sql(`UPDATE orders SET status = 'successful', delivered_at = now() WHERE reference = $1`, [paid.data.reference]);
  assert.equal((await checkout(new Client(), product, { recipient_phone: '0241230104' })).status, 409);
  await owner.put('/api/admin/settings/limits', { ...cur, same_number_gap_minutes: 0 });
  assert.equal((await checkout(new Client(), product, { recipient_phone: '0241230104' })).status, 200);
  await owner.put('/api/admin/settings/limits', { ...cur, same_number_gap_minutes: 5 });
});
