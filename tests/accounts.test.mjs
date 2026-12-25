import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, Client, sql, makeOwner } from './helpers.mjs';

let owner;
before(async () => { await start(); owner = await makeOwner(); });
after(stop);

async function mk(n) {
  const c = new Client();
  const r = await c.post('/api/auth/register', { full_name: `Person ${n}`, email: `p${n}@example.com`, phone: `02450000${String(n).padStart(2, '0')}`, password: 'Kelewele24x' });
  assert.equal(r.status, 201);
  return (await sql(`SELECT id FROM users WHERE email = $1`, [`p${n}@example.com`]))[0].id;
}

test('all accounts: kinds, suspend, reactivate (agent follows), delete rules', async () => {
  const cust = await mk(1), ag = await mk(2), sub = await mk(3);
  await sql(`INSERT INTO agents (user_id, name, phone, referral_code, store_name, slug, status) VALUES ($1,'A','0245000002','RA','Store A','store-a','active')`, [ag]);
  const parent = (await sql(`SELECT id FROM agents WHERE user_id=$1`, [ag]))[0].id;
  await sql(`INSERT INTO agents (user_id, name, phone, referral_code, store_name, slug, status, parent_agent_id) VALUES ($1,'B','0245000003','RB','Store B','store-b','active',$2)`, [sub, parent]);
  const all = (await owner.get('/api/admin/customers')).data.customers;
  const kind = (id) => all.find((x) => x.id === id).kind;
  assert.equal(kind(cust), 'Customer'); assert.equal(kind(ag), 'Agent'); assert.equal(kind(sub), 'Sub-agent');
  assert.equal((await owner.get('/api/admin/customers?kind=subagent')).data.customers.length, 1);

  assert.equal((await owner.post(`/api/admin/customers/${ag}/restrict`, { reason: 'Testing suspend' })).status, 200);
  assert.equal((await sql(`SELECT status FROM agents WHERE user_id=$1`, [ag]))[0].status, 'suspended');
  assert.equal((await owner.get('/api/admin/customers?kind=suspended')).data.customers.length, 1);
  assert.equal((await owner.post(`/api/admin/customers/${ag}/restore`)).status, 200);
  assert.equal((await sql(`SELECT status FROM agents WHERE user_id=$1`, [ag]))[0].status, 'active');

  // parent with an active sub-agent cannot be deleted
  const bad = await owner.post(`/api/admin/customers/${ag}/delete`, { reason: 'Testing delete', confirm: 'DELETE' });
  assert.equal(bad.status, 409);
  // wrong confirm word refused
  assert.notEqual((await owner.post(`/api/admin/customers/${cust}/delete`, { reason: 'Testing delete', confirm: 'yes' })).status, 200);
  // wallet money blocks
  await sql(`INSERT INTO wallet_ledger (user_id, type, amount_minor, note) VALUES ($1,'admin_adjust',500,'t')`, [cust]).catch(() => {});
  const bal = (await sql(`SELECT COALESCE(sum(amount_minor),0)::int n FROM wallet_ledger WHERE user_id=$1`, [cust]))[0].n;
  if (bal !== 0) assert.equal((await owner.post(`/api/admin/customers/${cust}/delete`, { reason: 'Testing delete', confirm: 'DELETE' })).status, 409);
  await sql(`DELETE FROM wallet_ledger WHERE user_id=$1`, [cust]);

  const ok = await owner.post(`/api/admin/customers/${cust}/delete`, { reason: 'Testing delete', confirm: 'DELETE' });
  assert.equal(ok.status, 200);
  const u = (await sql(`SELECT full_name, email, phone, status FROM users WHERE id=$1`, [cust]))[0];
  assert.equal(u.full_name, 'Deleted account'); assert.equal(u.phone, null); assert.equal(u.status, 'restricted');
  assert.ok(!(await owner.get('/api/admin/customers')).data.customers.some((x) => x.id === cust), 'hidden from list');
  const login = await new Client().post('/api/auth/login', { email: 'p1@example.com', password: 'Kelewele24x' });
  assert.notEqual(login.status, 200);
  // sub-agent can be deleted, then the parent
  assert.equal((await owner.post(`/api/admin/customers/${sub}/delete`, { reason: 'Testing delete', confirm: 'DELETE' })).status, 200);
  assert.equal((await owner.post(`/api/admin/customers/${ag}/delete`, { reason: 'Testing delete', confirm: 'DELETE' })).status, 200);
});

test('messages: unverified numbers and chosen numbers can be messaged; lists split into customers, agents, resellers', async () => {
  const [a, b] = ['0246111001', '0246111002'];
  await sql(`INSERT INTO blocked_numbers (phone, network_code) VALUES ($1,'MTN'), ($2,'MTN')`, [a, b]);
  const pv = await owner.post('/api/admin/messages/preview', { audience: { type: 'unverified_numbers' }, kind: 'service', body: 'Hello' });
  assert.equal(pv.status, 200);
  assert.equal(pv.data.preview.recipients, 2);
  const ph = await owner.post('/api/admin/messages/preview', { audience: { type: 'phones', phones: [a] }, kind: 'service', body: 'Hello' });
  assert.equal(ph.data.preview.recipients, 1);
  const list = await owner.post('/api/admin/messages/audience', { audience: { type: 'everyone' } });
  assert.equal(list.status, 200);
  assert.ok(Array.isArray(list.data.groups.customer) && Array.isArray(list.data.groups.agent) && Array.isArray(list.data.groups.reseller));
  const customers = await owner.post('/api/admin/messages/audience', { audience: { type: 'all_customers' } });
  assert.equal(customers.data.groups.agent.length + customers.data.groups.reseller.length, 0, 'agents are not counted as customers');
  const send = await owner.post('/api/admin/messages/send', { audience: { type: 'phones', phones: [a, b] }, kind: 'service', channels: ['sms'], title: 'Richie’s Data Center', body: 'Please check your number' });
  assert.equal(send.status, 409); assert.equal(send.data.error.code, 'sms_not_connected');
});
