// Hackers are blocked on the first obvious probe, and password guessing across accounts is stopped.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, Client } from './helpers.mjs';

process.env.TARPIT_MS = '0'; // these tests check the instant block; the decoy has its own test in ipblock.test.mjs

const security = await import('../dist/server/http/security.js');
let base;
before(async () => { base = await start(); });
after(async () => { await stop(); });
const get = (path, ip) => fetch(base + path, { headers: { 'x-forwarded-for': ip } });

test('a scanner is blocked on the first probe, everywhere', async () => {
  process.env.RATE_LIMITS = 'on'; security.resetRateLimits();
  try {
    const ip = '198.51.100.20';
    assert.equal((await get('/wp-login.php', ip)).status, 403);
    assert.equal((await get('/', ip)).status, 429, 'the home page is closed to them too');
    assert.equal((await get('/api/public/config', ip)).status, 429);
    assert.equal((await get('/', '198.51.100.21')).status, 200, 'other visitors are fine');
  } finally { delete process.env.RATE_LIMITS; security.resetRateLimits(); }
});
test('injection and traversal payloads are blocked, normal searches are not', async () => {
  process.env.RATE_LIMITS = 'on'; security.resetRateLimits();
  try {
    assert.equal((await get('/data-bundles?q=5GB', '198.51.100.30')).status, 200);
    assert.equal((await get("/api/public/config?x=1' OR 1=1", '198.51.100.31')).status, 403);
    assert.equal((await get('/store/..%2f..%2fetc/passwd', '198.51.100.32')).status, 403);
    assert.equal((await get('/data-bundles?q=%3Cscript%3Ealert(1)', '198.51.100.33')).status, 403);
  } finally { delete process.env.RATE_LIMITS; security.resetRateLimits(); }
});
test('guessing passwords on several accounts gets the address blocked', async () => {
  process.env.RATE_LIMITS = 'on'; security.resetRateLimits();
  try {
    const ip = '198.51.100.40'; const c = new Client();
    for (const e of ['a@example.com', 'b@example.com', 'c@example.com']) await c.post('/api/auth/login', { email: e, password: 'wrongpass1' }, { 'x-forwarded-for': ip });
    assert.equal((await get('/', ip)).status, 429);
  } finally { delete process.env.RATE_LIMITS; security.resetRateLimits(); }
});
test('attackers get a strong warning, hacking tools are caught by name, and blocks are remembered', async () => {
  process.env.RATE_LIMITS = 'on'; security.resetRateLimits();
  try {
    const ip = '198.51.100.50';
    const first = await get('/.env', ip);
    assert.equal(first.status, 403);
    assert.match(await first.text(), /SECURITY WARNING/);
    const again = await get('/', ip);
    assert.equal(again.status, 429);
    assert.match(await again.text(), /Stop now/);
    const tool = await fetch(base + '/', { headers: { 'x-forwarded-for': '198.51.100.51', 'user-agent': 'sqlmap/1.7' } });
    assert.equal(tool.status, 403);
    assert.match(await tool.text(), /SECURITY WARNING/);
    await new Promise((r) => setTimeout(r, 300));
    const { sql } = await import('./helpers.mjs');
    const rows = await sql(`SELECT ip, attack FROM banned_ips WHERE ip IN ('198.51.100.50','198.51.100.51') ORDER BY ip`);
    assert.equal(rows.length, 2); assert.ok(rows.every((r) => r.attack));
    assert.ok((await sql(`SELECT 1 FROM security_events WHERE ip = '198.51.100.50'`)).length >= 1);
  } finally { delete process.env.RATE_LIMITS; security.resetRateLimits(); }
});
test('someone hunting for pages that do not exist is blocked after sixty misses; a normal visitor with one typo is not', async () => {
  process.env.RATE_LIMITS = 'on'; security.resetRateLimits();
  try {
    const ip = '198.51.100.60';
    assert.equal((await get('/api/nothing-here-1', '198.51.100.61')).status, 404);
    assert.equal((await get('/', '198.51.100.61')).status, 200);
    for (let i = 0; i < 60; i++) await get('/api/nothing-here-' + i, ip);
    const r = await get('/', ip);
    assert.equal(r.status, 429);
    assert.match(await r.text(), /SECURITY WARNING/);
  } finally { delete process.env.RATE_LIMITS; security.resetRateLimits(); }
});
test('files that phones and browsers ask for by themselves never block a customer', async () => {
  process.env.RATE_LIMITS = 'on'; security.resetRateLimits();
  try {
    let n = 60;
    for (const f of ['passkey-endpoints', 'assetlinks.json', 'apple-app-site-association', 'traffic-advice', 'change-password']) {
      const ip = `198.51.100.${n++}`; const r = await get('/.well-known/' + f, ip); assert.ok(![403, 429].includes(r.status), f + ' ' + r.status);
      assert.equal((await get('/', ip)).status, 200, f + ': the customer can still open the site');
    }
    assert.equal((await get('/.well-known/.env', '198.51.100.70')).status, 403, 'a real probe is still caught');
  } finally { delete process.env.RATE_LIMITS; security.resetRateLimits(); }
});
