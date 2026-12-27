import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, sql, Client } from './helpers.mjs';
process.env.AGENT_RULE_START = '2020-01-01T00:00:00Z'; // the 48-hour rule began long ago
before(start); after(stop);
test('active people stay signed in: session end date slides forward', async () => {
  const c = new Client();
  const r = await c.post('/api/auth/register', { full_name: 'Kofi Stay', email: 'stay@example.com', phone: '0240000888', password: 'Passw0rd!x1' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  await sql(`UPDATE sessions SET last_seen_at = now() - interval '10 minutes', expires_at = now() + interval '1 day'`);
  assert.equal((await c.get('/api/auth/me')).data.user.email, 'stay@example.com');
  await new Promise((x) => setTimeout(x, 300));
  const [s] = await sql(`SELECT expires_at > now() + interval '20 days' AS ok FROM sessions`);
  assert.equal(s.ok, true);
});

test('an agent logs in again every 48 hours; a customer does not, and opening a store never signs anyone out at once', async () => {
  const c = new Client();
  const r = await c.post('/api/auth/register', { full_name: 'Ama Agent', email: 'agent48@example.com', phone: '0240000889', password: 'Passw0rd!x1' });
  assert.equal(r.status, 201, JSON.stringify(r.data)); const uid = (await sql(`SELECT id FROM users WHERE email = 'agent48@example.com'`))[0].id;
  const me = async () => (await c.get('/api/auth/me')).data.user?.email ?? null;
  await sql(`UPDATE sessions SET created_at = now() - interval '5 days' WHERE user_id = $1`, [uid]);
  assert.equal(await me(), 'agent48@example.com', 'a customer stays signed in');
  await sql(`INSERT INTO agents (user_id, name, phone, referral_code, status, store_name, slug, approved_at) VALUES ($1, 'Ama Agent', '0240000889', 'AMA48X', 'active', 'Ama 48', 'ama-48', now())`, [uid]);
  assert.equal(await me(), 'agent48@example.com', 'the 48 hours start when the store opens');
  await sql(`UPDATE sessions SET last_seen_at = now() - interval '10 minutes' WHERE user_id = $1`, [uid]);
  assert.equal(await me(), 'agent48@example.com'); await new Promise((x) => setTimeout(x, 300));
  const max = Date.now() + 48 * 3600_000 + 60_000;
  assert.ok(new Date((await sql(`SELECT expires_at FROM sessions WHERE user_id = $1`, [uid]))[0].expires_at).getTime() <= max, 'using the site does not push the end past 48 hours');
  await sql(`UPDATE agents SET approved_at = now() - interval '49 hours' WHERE user_id = $1`, [uid]);
  assert.equal(await me(), null, 'after 48 hours the login page comes back');
  assert.equal((await c.get('/api/agent/dashboard')).data.error.code, 'unauthenticated');
  const pid = (await sql(`SELECT id FROM products WHERE network_code = 'MTN' AND kind = 'data' LIMIT 1`))[0].id; const n0 = (await sql('SELECT count(*)::int AS n FROM orders'))[0].n;
  const late = await c.post('/api/checkout/orders', { idempotency_key: 'late-checkout-000000001', product_id: Number(pid), network_code: 'MTN', recipient_phone: '0240000777', payment_method: 'mobile_money', signed_in: true });
  assert.equal(late.status, 401, JSON.stringify(late.data)); assert.equal(late.data.error.code, 'unauthenticated'); assert.equal((await sql('SELECT count(*)::int AS n FROM orders'))[0].n, n0, 'no order at the visitor price');
  assert.equal((await c.post('/api/auth/login', { email: 'agent48@example.com', password: 'Passw0rd!x1' })).status, 200); assert.equal(await me(), 'agent48@example.com', 'and a login opens it for another 48 hours');
});
