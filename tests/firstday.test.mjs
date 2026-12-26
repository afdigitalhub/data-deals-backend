// A brand new owner: the first thing the office asks for is two-step login, and referral bonuses come only from the bonus wallet.
import test from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, sql, makeOwner } from './helpers.mjs';
test.before(() => start({ firstDay: true })); test.after(stop);
test('two-step login is required and the bonus wallet is used from the first day', async () => {
  const owner = await makeOwner(); const r = await owner.get('/api/admin/orders'); assert.equal(r.status, 403); assert.equal(r.data.error.code, 'two_factor_setup_required');
  const s = await owner.get('/api/admin/security'); assert.equal(s.status, 200); assert.equal(s.data.me.enforced, true); assert.equal((await owner.post('/api/admin/security/2fa/start')).status, 200);
  assert.equal((await sql(`SELECT value->>'enabled' AS v FROM settings WHERE key = 'bonus'`))[0].v, 'true');
});
