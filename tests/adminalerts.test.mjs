// The owner sees every alert inside the admin, money is never hidden behind hacking noise, and each person clears only their own.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, sql, Client, makeOwner } from './helpers.mjs';
let owner, me; before(async () => { await start(); owner = await makeOwner(); me = Number((await sql(`SELECT id FROM users WHERE role = 'owner' LIMIT 1`))[0].id); }); after(async () => { await stop(); });
const put = (uid, type, title) => sql(`INSERT INTO notifications (user_id, type, title, body, channel, status) VALUES ($1,$2,$3,'words','in_app','sent')`, [uid, type, title]);
test('bell, list and read', async () => {
  await sql('DELETE FROM notifications'); const c = new Client(); const u = (await c.post('/api/auth/register', { full_name: 'Esi Alert', email: 'esi.al@example.com', phone: '0243990077', password: 'Kelewele24x' })).data.user;
  await put(me, 'admin_alert', 'Withdrawal request 1: Kojo, GHS 7.00'); await put(me, 'admin_alert', 'Blocked a hacking attempt'); await put(me, 'order_delivered', 'Delivered: 1GB'); await put(u.id, 'admin_alert', 'Not his');
  for (const p of ['alerts', 'alerts/count']) { assert.equal((await new Client().get(`/api/admin/${p}`)).status, 401); assert.equal((await c.get(`/api/admin/${p}`)).status, 403); }
  assert.equal((await owner.get('/api/admin/alerts/count')).data.unread, 1);
  const l = (await owner.get('/api/admin/alerts')).data.alerts; assert.deepEqual(l.map((x) => x.title), ['Withdrawal request 1: Kojo, GHS 7.00']); assert.equal(l[0].read, false);
  assert.deepEqual((await owner.get('/api/admin/alerts?kind=security')).data.alerts.map((x) => x.title), ['Blocked a hacking attempt']);
  await put(me, 'admin_alert', 'Came a second later'); assert.equal((await owner.post('/api/admin/alerts/read', { kind: 'work', up_to: l[0].id })).status, 200);
  assert.equal((await owner.get('/api/admin/alerts/count')).data.unread, 1, 'an alert that came after the list was read stays new'); assert.equal((await sql(`SELECT count(*)::int AS n FROM notifications WHERE read_at IS NOT NULL`))[0].n, 1);
  assert.equal((await c.post('/api/admin/alerts/read', { kind: 'work', up_to: 9 })).status, 403);
});
