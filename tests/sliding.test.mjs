import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, sql, Client } from './helpers.mjs';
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
