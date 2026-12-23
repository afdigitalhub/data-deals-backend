import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, sql, Client, makeOwner } from './helpers.mjs';
const orders = await import('../dist/server/services/orders.js');

let owner; let c;
before(async () => {
  await start();
  owner = await makeOwner();
  c = new Client();
  const r = await c.post('/api/auth/register', { full_name: 'Ama Birthday', email: 'bday@example.com', phone: '0240000777', password: 'Passw0rd!x1' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  c.id = r.data.user.id;
  const a = await c.post('/api/agent/apply', { store_name: 'Ama Data', whatsapp: '0241112233', slug: 'ama-data' });
  assert.equal(a.status, 201, JSON.stringify(a.data));
  c.agentId = a.data.agent.id;
  if (a.data.agent.status === 'pending') await owner.post(`/api/admin/agents/${c.agentId}/status`, { action: 'approve' });
  await sql(`UPDATE agents SET status='active' WHERE id=$1`, [c.agentId]);
});
after(async () => { await stop(); });

test('birthday: validation, save, greeting once a year', async () => {
  assert.equal((await c.put('/api/agent/birthday', { birth_date: 'nope' })).status, 400);
  assert.equal((await c.put('/api/agent/birthday', { birth_date: '2031-01-01' })).status, 400);
  const today = new Date().toISOString().slice(5, 10);
  const r = await c.put('/api/agent/birthday', { birth_date: `1999-${today}` });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.agent.birthDate, `1999-${today}`);
  await orders.birthdayGreetings();
  const n1 = await sql(`SELECT * FROM notifications WHERE user_id=$1 AND type='birthday'`, [c.id]);
  assert.equal(n1.length, 1);
  const s1 = await sql(`SELECT * FROM notifications WHERE user_id<>$1 AND type='birthday'`, [c.id]);
  assert.ok(s1.length >= 1, 'staff told');
  await orders.birthdayGreetings();
  assert.equal((await sql(`SELECT * FROM notifications WHERE user_id=$1 AND type='birthday'`, [c.id])).length, 1);
  const l = await owner.get('/api/admin/agents');
  const row = (l.data.agents || l.data.items || []).find((x) => x.id === c.agentId);
  assert.equal(row?.birth_date, `1999-${today}`);
});
