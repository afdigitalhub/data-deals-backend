// The owner can open a store that waits for payment, and can turn a customer into an agent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Client, makeOwner, sql, start, stop } from './helpers.mjs';
let owner; const cust = new Client();
const user = async (email, phone) => Number((await sql(`INSERT INTO users (email, full_name, phone, password_hash, role) VALUES ($1,'Baba Ubaidatu',$2,'x','customer') RETURNING id`, [email, phone]))[0].id);
const waiting = async (uid, slug, plan = 'monthly', fee = 1200, parent = null) => Number((await sql(`INSERT INTO agents (user_id, name, phone, referral_code, store_name, slug, status, plan, fee_minor, parent_agent_id) VALUES ($1,'Baba','0241110000',$2,'BABA Data',$3,'pending_payment',$4,$5,$6) RETURNING id`, [uid, `R${slug}`, slug, plan, fee, parent]))[0].id);
const state = async (id) => (await sql('SELECT status, plan, fee_minor::int AS fee, paid_until FROM agents WHERE id = $1', [id]))[0];
test.before(async () => { await start(); owner = await makeOwner(); });
test.after(stop);

test('changing the plan to free opens a store that waited for payment', async () => {
  const id = await waiting(await user('b1@example.com', '0241110001'), 'baba-one');
  const r = await owner.post(`/api/admin/agents/${id}/plan`, { plan: 'free', fee_minor: 0 }); assert.equal(r.status, 200); assert.equal(r.data.opened, true);
  assert.equal((await state(id)).status, 'active');
  const n = await sql(`SELECT body FROM notifications WHERE type = 'agent_status' AND user_id = (SELECT user_id FROM agents WHERE id = $1)`, [id]); assert.match(n[0].body, /store\/baba-one/);
});
test('a fee that is still there keeps the store waiting', async () => {
  const id = await waiting(await user('b2@example.com', '0241110002'), 'baba-two');
  const r = await owner.post(`/api/admin/agents/${id}/plan`, { plan: 'monthly', fee_minor: 1000, paid_until: null }); assert.equal(r.data.opened, false); assert.equal((await state(id)).status, 'pending_payment');
});
test('open store now works without payment: free, and monthly gets a full month', async () => {
  const a = await waiting(await user('b3@example.com', '0241110003'), 'baba-three', 'free', 0);
  assert.equal((await owner.post(`/api/admin/agents/${a}/status`, { action: 'approve', note: 'Opened for her' })).status, 200); assert.equal((await state(a)).status, 'active');
  const b = await waiting(await user('b4@example.com', '0241110004'), 'baba-four');
  await owner.post(`/api/admin/agents/${b}/status`, { action: 'approve', note: 'Opened for her' }); const s = await state(b); assert.equal(s.status, 'active'); assert.ok(new Date(s.paid_until) - Date.now() > 29 * 864e5);
  const again = await owner.post(`/api/admin/agents/${b}/status`, { action: 'approve', note: 'Opened twice' }); assert.equal(again.status, 409);
});
test('a reseller who owes his own agent is not opened over the agent’s head', async () => {
  const top = (await sql(`SELECT id FROM agents WHERE slug = 'baba-one'`))[0].id; const id = await waiting(await user('b5@example.com', '0241110005'), 'baba-five', 'sub', 500, top);
  assert.equal((await owner.post(`/api/admin/agents/${id}/status`, { action: 'approve', note: 'Open it' })).status, 409); assert.equal((await state(id)).status, 'pending_payment');
});
test('a customer becomes an agent with the same account, once, and the store sells', async () => {
  const uid = await user('b6@example.com', '0241110006'); const body = { store_name: 'Hawa Data', slug: 'Hawa-Data', whatsapp: '0241110006' };
  const r = await owner.post(`/api/admin/customers/${uid}/make-agent`, body); assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.slug, 'hawa-data');
  const s = await state(r.data.agentId); assert.deepEqual([s.status, s.plan, s.fee], ['active', 'free', 0]);
  assert.equal((await cust.get('/api/store/hawa-data')).status, 200); assert.equal((await owner.get(`/api/admin/customers/${uid}`)).data.agent.slug, 'hawa-data');
  assert.equal((await owner.post(`/api/admin/customers/${uid}/make-agent`, { ...body, slug: 'hawa-two' })).status, 409);
  const other = await user('b7@example.com', '0241110007');
  assert.equal((await owner.post(`/api/admin/customers/${other}/make-agent`, { ...body, whatsapp: '0241110007' })).status, 409, 'link taken');
  assert.equal((await owner.post(`/api/admin/customers/${other}/make-agent`, { ...body, slug: 'other-x' })).status, 409, 'number of another agent');
  assert.equal((await sql('SELECT count(*)::int AS n FROM agents WHERE user_id = $1', [other]))[0].n, 0);
});
test('only people who manage agents can do it', async () => {
  const uid = await user('b8@example.com', '0241110008'); assert.ok([401, 403, 404].includes((await cust.post(`/api/admin/customers/${uid}/make-agent`, { store_name: 'X Data', slug: 'x-data', whatsapp: '0241110008' })).status));
});

test('resellers become agents of their own, many at once: nothing earned is lost and the price is the agent price', async () => {
  const mk = async (email, phone, slug, parent, status = 'active') => Number((await sql(`INSERT INTO agents (user_id, name, phone, referral_code, store_name, slug, status, plan, parent_agent_id) VALUES ($1,'N',$2,$3,$3,$3,$4,$5,$6) RETURNING id`, [await user(email, phone), phone, slug, status, parent ? 'sub' : 'free', parent]))[0].id);
  const top = await mk('t1@example.com', '0241110101', 'topstore', null); const a = await mk('t2@example.com', '0241110102', 'resone', top); const b = await mk('t3@example.com', '0241110103', 'restwo', top, 'pending');
  await sql(`INSERT INTO agent_ledger (agent_id, type, amount_minor, note, ref) VALUES ($1,'service_profit',700,'x','tp1'), ($2,'service_profit',300,'x','tp2')`, [a, top]);
  const r = await owner.post('/api/admin/make-full-agents', { ids: [a, b, top] }); assert.equal(r.status, 200, JSON.stringify(r.data)); assert.deepEqual(r.data.done, ['resone', 'restwo']); assert.equal(r.data.failed.length, 1); assert.match(r.data.failed[0].message, /already an agent/);
  for (const id of [a, b]) { const [x] = await sql('SELECT parent_agent_id, plan, status, slug FROM agents WHERE id = $1', [id]); assert.equal(x.parent_agent_id, null); assert.equal(x.plan, 'free'); assert.equal(x.status, 'active'); }
  const bal = async (id) => Number((await sql('SELECT COALESCE(sum(amount_minor),0) AS b FROM agent_ledger WHERE agent_id = $1', [id]))[0].b); assert.equal(await bal(a), 700); assert.equal(await bal(top), 300);
  const note = async (id) => (await sql(`SELECT title FROM notifications WHERE user_id = (SELECT user_id FROM agents WHERE id = $1) ORDER BY id DESC LIMIT 1`, [id]))[0].title; assert.equal(await note(a), 'You are now an agent'); assert.match(await note(top), /left your team/);
  assert.equal((await sql(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'agent.made_full_agent'`))[0].n, 2); assert.ok([401, 403, 404].includes((await cust.post('/api/admin/make-full-agents', { ids: [a] })).status));
});
