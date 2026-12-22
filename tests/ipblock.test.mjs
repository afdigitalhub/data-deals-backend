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
