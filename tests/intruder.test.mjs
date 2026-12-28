// A thief must not be able to look like a new visitor on every try, and the owner hears at once when somebody touches wallets or the team.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, sql, Client, makeOwner } from './helpers.mjs';
let owner, base; before(async () => { base = await start(); owner = await makeOwner(); }); after(async () => { await stop(); });
test('the address our host writes wins over anything a visitor types', async () => {
  const r = await fetch(`${base}/api/auth/register`, { method: 'POST', headers: { 'content-type': 'application/json', 'X-Requested-With': 'datadeals', 'true-client-ip': '1.1.1.1', 'x-forwarded-for': '2.2.2.2', 'cf-connecting-ip': '3.3.3.3' }, body: JSON.stringify({ full_name: 'Kofi Test', email: 'kofi.ip@example.com', phone: '0243990012', password: 'Kelewele24x' }) });
  assert.equal(r.status, 201); assert.equal((await sql(`SELECT s.ip FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.email = 'kofi.ip@example.com'`))[0].ip, '3.3.3.3');
});
test('wallet money added by hand, a team invite and a role change each alert the owner', async () => {
  const c = new Client(); const r = await c.post('/api/auth/register', { full_name: 'Ama Test', email: 'ama.int@example.com', phone: '0243990011', password: 'Kelewele24x' }); assert.equal(r.status, 201);
  const id = r.data.user.id; const has = async (t) => { for (let i = 0; i < 20; i++) { if ((await sql(`SELECT 1 FROM notifications WHERE title ILIKE $1`, [`%${t}%`])).length) return true; await new Promise((x) => setTimeout(x, 50)); } return false; };
  assert.equal((await owner.post(`/api/admin/customers/${id}/wallet`, { amount_minor: 500, reason: 'Testing the alert' })).status, 200); assert.ok(await has('Money added to a wallet by hand'));
  assert.ok((await owner.post('/api/admin/team/invites', { label: 'Helper', role: 'support' })).status < 300); assert.ok(await has('New team invite made'));
  assert.equal((await owner.post(`/api/admin/team/${id}/role`, { role: 'support' })).status, 200); assert.ok(await has('A team role was changed'));
});
