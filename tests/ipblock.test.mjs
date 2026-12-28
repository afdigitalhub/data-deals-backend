// Automatic blocking of abusive addresses.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, Client } from './helpers.mjs';

const security = await import('../dist/server/http/security.js');
before(async () => { await start(); });
after(async () => { await stop(); });

test('an address that keeps hitting limits is shut out, others are not', async () => {
  process.env.RATE_LIMITS = 'on'; security.resetRateLimits();
  try {
    const bad = { 'x-forwarded-for': '203.0.113.7' };
    const c = new Client();
    // Forgot-password is limited to 5 an hour; every extra call is a strike.
    let blockedAt = 0;
    for (let i = 0; i < 20; i++) {
      const r = await c.post('/api/auth/forgot', { email: `x${i}@example.com` }, bad);
      if (r.status === 429 && String(r.data).startsWith('Too many requests from your connection')) { blockedAt = i; break; }
    }
    assert.ok(blockedAt > 0, 'the abusive address ends up blocked');
    assert.equal((await c.get('/api/products', bad)).status, 429, 'blocked from everything');
    assert.notEqual((await new Client().get('/api/products', { 'x-forwarded-for': '203.0.113.99' })).status, 429, 'a different visitor is unaffected');
  } finally { delete process.env.RATE_LIMITS; security.resetRateLimits(); }
});

test('a hacker is held, then fed a fake file; real visitors are never touched', async () => {
  process.env.RATE_LIMITS = 'on'; process.env.TARPIT_MS = '600'; security.resetRateLimits();
  try {
    const bad = { 'x-forwarded-for': '203.0.113.50' };
    const c = new Client();
    const t0 = Date.now();
    const r = await c.get('/.env', bad);
    assert.ok(Date.now() - t0 >= 500, 'held before answering');
    assert.equal(r.status, 200);
    assert.match(String(r.data), /DB_PASSWORD=/);
    assert.ok(!String(r.data).includes(process.env.APP_SECRET), 'nothing real inside');
    const t1 = Date.now();
    const w = await c.get('/wp-login.php', bad);
    assert.ok(Date.now() - t1 >= 500);
    assert.match(String(w.data), /Administrator login/);
    // A normal visitor from another address is served normally and fast.
    const t2 = Date.now();
    assert.equal((await new Client().get('/api/public/config', { 'x-forwarded-for': '203.0.113.51' })).status, 200);
    assert.ok(Date.now() - t2 < 500);
  } finally { delete process.env.RATE_LIMITS; delete process.env.TARPIT_MS; security.resetRateLimits(); }
});
test('checking many numbers never shuts anyone out, and the team has no limit', async () => {
  const { makeOwner } = await import('./helpers.mjs'); const owner = await makeOwner(); process.env.RATE_LIMITS = 'on'; security.resetRateLimits();
  try {
    const h = { 'x-forwarded-for': '203.0.113.41' }; const c = new Client(); const ask = (who, hh) => who.post('/api/public/number-check', { phone: '0271500001' }, hh);
    let over = 0; for (let i = 0; i < 60; i++) if ((await ask(c, h)).status === 429) over++; assert.equal(over, 20, 'forty in ten minutes');
    assert.equal((await c.get('/api/public/delivery', h)).status, 200, 'still welcome on the website');
    for (let i = 0; i < 60; i++) assert.equal((await ask(owner, { 'x-forwarded-for': '203.0.113.42' })).status, 200);
  } finally { delete process.env.RATE_LIMITS; security.resetRateLimits(); }
});
