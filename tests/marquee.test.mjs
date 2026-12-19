// Stage 7: moving words strip setting (Admin -> Site & brand).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, Client, makeOwner } from './helpers.mjs';

let owner;
before(async () => { await start(); owner = await makeOwner(); });
after(async () => { await stop(); });

test('moving words: defaults, save and load, limits, off switch, staff only', async () => {
  const cfg = (await new Client().get('/api/public/config')).data.marquee;
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.items.length, 8);
  assert.equal(cfg.items[0], 'Cheap data for MTN, AirtelTigo and Telecel');
  for (const t of cfg.items) assert.ok(t.length <= 60);

  const items = ['Fast MTN bundles', 'Pay with Mobile Money'];
  assert.equal((await owner.put('/api/admin/settings/marquee', { enabled: true, live_facts: false, items: ['  Fast MTN bundles  ', 'Pay with Mobile Money'] })).status, 200);
  assert.deepEqual((await owner.get('/api/admin/settings')).data.settings.marquee, { enabled: true, live_facts: false, items });
  assert.deepEqual((await new Client().get('/api/public/config')).data.marquee, { enabled: true, liveFacts: false, items });

  const eleven = Array.from({ length: 11 }, (_, i) => `Line number ${i + 1}`);
  assert.equal((await owner.put('/api/admin/settings/marquee', { enabled: true, live_facts: true, items: eleven })).status, 400);
  const long = await owner.put('/api/admin/settings/marquee', { enabled: true, live_facts: true, items: ['x'.repeat(61)] });
  assert.equal(long.status, 400);
  assert.match(long.data.error.message, /60 characters/);
  assert.equal((await owner.put('/api/admin/settings/marquee', { enabled: true, live_facts: true, items: [] })).status, 400);
  assert.equal((await owner.put('/api/admin/settings/marquee', { enabled: true, live_facts: true, items: ['a'] })).status, 400);

  assert.equal((await owner.put('/api/admin/settings/marquee', { enabled: false, live_facts: false, items })).status, 200);
  assert.equal((await new Client().get('/api/public/config')).data.marquee.enabled, false);

  const c = new Client();
  await c.post('/api/auth/register', { full_name: 'Not Staff', email: 'ns@example.com', phone: '0241119876', password: 'Kelewele24x' });
  assert.equal((await c.put('/api/admin/settings/marquee', { enabled: true, live_facts: true, items })).status, 403);
});
