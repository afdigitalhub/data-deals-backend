// The number check never keeps a customer waiting: after 3.5 seconds they can go on, and the late answer is used next time.
import http from 'node:http'; import test from 'node:test'; import assert from 'node:assert/strict';
let delay = 6000, asked = 0;
const fake = http.createServer((q, r) => { const s = (o) => { r.writeHead(200, { 'Content-Type': 'application/json' }); r.end(JSON.stringify(o)); };
  if (q.url.startsWith('/api-eligibility')) { asked++; return void setTimeout(() => s({ eligible: true, status: 'eligible' }), delay); } s({ balance: 10 }); });
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
process.env.DATASIKA_API_KEY = 'k'; process.env.DATASIKA_API_BASE_URL = `http://127.0.0.1:${fake.address().port}`;
const { start, stop, sql, Client } = await import('./helpers.mjs');
test.before(async () => { await start(); await sql(`UPDATE suppliers SET is_enabled = true WHERE adapter = 'datasika'`); }); test.after(async () => { await stop(); fake.closeAllConnections(); fake.close(); });
test('slow network check: answered in under 5 seconds, not blocked, then Verified', async () => {
  const c = new Client(); const t = Date.now();
  const [a, b] = await Promise.all([0, 1].map(() => c.post('/api/checkout/recipient-check', { phone: '0241290001', network: 'MTN' })));
  assert.ok(Date.now() - t < 5000, `took ${Date.now() - t}`); assert.equal(a.status, 200); assert.equal(a.data.blocked, false); assert.equal(a.data.slow, true); assert.equal(b.data.slow, true); assert.equal(asked, 1, 'one question for the same number');
  assert.equal((await sql(`SELECT count(*)::int AS n FROM blocked_numbers WHERE phone = '0241290001'`))[0].n, 0);
  await new Promise((r) => setTimeout(r, 3500));
  const again = await c.post('/api/checkout/recipient-check', { phone: '0241290001', network: 'MTN' }); assert.equal(again.data.verified, true); assert.equal(asked, 1);
});
