// Richie's shop ships with Spin & win and the leaderboards switched off, and the site hides them.
import test from 'node:test';
import assert from 'node:assert/strict';

const { start, stop, Client } = await import('./helpers.mjs');
test.before(async () => { await start(); });
test.after(async () => { await stop(); });

test('public config says spin and leaderboard are off; referrals and promos are untouched', async () => {
  const c = (await new Client().get('/api/public/config')).data;
  assert.equal(c.spinOn, false);
  assert.equal(c.leaderboardOn, false);
  assert.equal(c.referralFreeMb, 1024); assert.ok(c.marquee.items.includes('Refer a friend and get 1GB free')); assert.ok(!c.marquee.items.some((x) => /spin/i.test(x)));
  const sp = await new Client().get('/api/rewards/leaderboard?mode=gb');
  assert.ok(sp.status === 200 || sp.status === 401);
  if (sp.status === 200) assert.equal(sp.data.enabled, false);
});
