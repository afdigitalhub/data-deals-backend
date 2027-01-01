// Numbers refused before and verified now: split by customer and agent, checked again on request, and each agent told only his own, once.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Client, liveDataProduct, makeOwner, sql, start, stop } from './helpers.mjs';
let owner, a1, a2, u1, u2, product; const guest = new Client();
const blocked = (phone, store = null, net = 'MTN') => sql(`INSERT INTO blocked_numbers (phone, network_code, last_store_id, last_source, blocked, state, first_seen, last_seen) VALUES ($1,$3,$2,'check',true,'unverified',now() - interval '3 days',now() - interval '2 days')`, [phone, store, net]);
const ready = (phone, days = 0) => sql(`INSERT INTO number_checks (phone, status, checked_at, ready_at) VALUES ($1,'ready',now() - make_interval(days => $2),now() - make_interval(days => $2)) ON CONFLICT (phone) DO UPDATE SET status = 'ready', ready_at = EXCLUDED.ready_at`, [phone, days]);
const see = async () => { const r = await owner.get('/api/admin/blocked-numbers/verified'); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
test.before(async () => {
  await start(); owner = await makeOwner(); product = await liveDataProduct(owner);
  const ag = async (i, slug, parent) => { const u = (await sql(`INSERT INTO users (email, full_name, phone, password_hash, role) VALUES ($1,'N',$2,'x','customer') RETURNING id`, [`${slug}@example.com`, `024222000${i}`]))[0].id; return [Number((await sql(`INSERT INTO agents (user_id, name, phone, referral_code, slug, store_name, status, parent_agent_id) VALUES ($1,'N',$2,$3,$3,$3,'active',$4) RETURNING id`, [u, `024222000${i}`, slug, parent]))[0].id), u]; };
  [a1, u1] = await ag(1, 'vnagent', null); [a2, u2] = await ag(2, 'vnresell', a1);
  await blocked('0242110001'); await blocked('0242110002'); await blocked('0242110003', a1); await blocked('0242110004', a1); await blocked('0242110005', a2); await blocked('0242220001'); await blocked('0242110006');
});
test.after(stop);

test('only numbers the network accepts now are listed, in the right group', async () => {
  let d = await see(); assert.equal(d.customers.length + d.agents.length, 0); assert.equal(d.waiting, 7);
  for (const p of ['0242110001', '0242110003', '0242110004', '0242110005', '0242220001']) await ready(p); await ready('0242110006', 9);
  d = await see(); assert.deepEqual(d.customers.map((x) => x.phone), ['0242110001'], 'an answer from 9 days ago is not trusted'); assert.equal(d.waiting, 2);
  const g = Object.fromEntries(d.agents.map((x) => [x.store, x])); assert.deepEqual(g.vnagent.numbers.map((x) => x.phone).sort(), ['0242110003', '0242110004', '0242220001'], 'his own phone counts as his'); assert.equal(g.vnagent.reseller, false); assert.equal(g.vnresell.reseller, true); assert.equal(g.vnresell.numbers.length, 1);
});
test('a number that already got data is marked, and nobody is told about it', async () => {
  await sql(`INSERT INTO orders (reference, idempotency_key, access_token_hash, contact_email, recipient_phone, network_code, product_id, kind, product_snapshot, price_minor, total_minor, status, paid_at, delivered_at) VALUES ('AIGVNN2222','vn1','x','a@b.co','0242110004','MTN',$1,'data','{"name":"1GB","data_mb":1024}',500,500,'successful',now(),now())`, [product.id]);
  const r = await owner.post('/api/admin/blocked-numbers/tell-agents', { ids: [a1, a2] }); assert.equal(r.status, 200, JSON.stringify(r.data)); assert.deepEqual([r.data.agents, r.data.numbers], [2, 3]);
  const [m1] = await sql(`SELECT title, body FROM notifications WHERE user_id = $1 AND type = 'numbers_verified'`, [u1]); assert.match(m1.body, /0242110003/); assert.match(m1.body, /0242220001/); assert.doesNotMatch(m1.body, /0242110004|0242110005|0242110001/);
  const [m2] = await sql(`SELECT title, body FROM notifications WHERE user_id = $1 AND type = 'numbers_verified'`, [u2]); assert.match(m2.body, /0242110005/); assert.doesNotMatch(m2.body, /0242110003/);
  assert.equal((await owner.post('/api/admin/blocked-numbers/tell-agents', { ids: [a1, a2] })).status, 409, 'never twice'); assert.ok((await see()).agents.every((g) => g.numbers.every((x) => x.told || x.bought)));
});
test('an SMS goes to the phone he registered with, only his own numbers, once; a failed one can be tried again', async () => {
  const { SMS_PROVIDERS } = await import('../dist/server/services/sms.js'); const url = '/api/admin/blocked-numbers/sms-agents'; const sent = [];
  assert.equal((await owner.post(url, { ids: [a1] })).data.error.code, 'sms_not_connected'); assert.equal((await see()).smsOn, false);
  const p = SMS_PROVIDERS.sailup; let ok = false; p.connected = () => true; p.send = async (to, text) => { sent.push([to, text]); return { ok, message: ok ? 'Sent' : 'Sailup: no credit' }; };
  await sql(`UPDATE users SET phone = '0242999001' WHERE id = $1`, [u1]); await sql(`UPDATE agents SET whatsapp = '0242999009' WHERE id = $1`, [a1]);
  const bad = await owner.post(url, { ids: [a1] }); assert.equal(bad.status, 502); assert.match(bad.data.error.message, /no credit/); assert.ok((await see()).agents.find((g) => g.id === a1).sms, 'still there to try again');
  ok = true; sent.length = 0; const r = await owner.post(url, { ids: [a1, a2] }); assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.agents, 2); assert.equal(sent.length, 2);
  const m = sent.find((x) => x[0][0] === '0242999001'); assert.ok(m, 'his registered phone, not his WhatsApp'); assert.match(m[1], /0242110003/); assert.doesNotMatch(m[1], /0242110004|0242110005|0242110001/); assert.ok(m[1].length <= 160);
  assert.equal((await owner.post(url, { ids: [a1, a2] })).data.error.code, 'nothing_new'); assert.equal(sent.length, 2, 'never twice');
  assert.ok([401, 403, 404].includes((await guest.post(url, { ids: [a1] })).status)); await sql(`UPDATE users SET phone = '0242220001' WHERE id = $1`, [u1]); p.connected = () => false;
});
test('check again puts only the ones still waiting in line; visitors can do none of it', async () => {
  const left = (await owner.get('/api/admin/blocked-numbers')).data; assert.deepEqual(left.items.map((x) => x.phone).sort(), ['0242110002', '0242110006'], 'verified numbers are not in the unverified list'); assert.equal(left.moved, 5);
  const aud = await owner.post('/api/admin/messages/preview', { audience: { type: 'unverified_numbers' }, kind: 'service', body: 'Hello there' }); assert.equal(aud.data.preview.total, 2, JSON.stringify(aud.data));
  await sql(`UPDATE blocked_numbers SET last_seen = now() + interval '1 second' WHERE phone = '0242110001'`); assert.equal((await owner.get('/api/admin/blocked-numbers?q=0242110001')).data.items.length, 1, 'refused again: it comes back'); assert.ok(!(await see()).customers.some((x) => x.phone === '0242110001')); await sql(`UPDATE blocked_numbers SET last_seen = now() - interval '2 days' WHERE phone = '0242110001'`);
  const r = await owner.post('/api/admin/blocked-numbers/recheck', {}); assert.equal(r.data.count, 2); const q = await sql(`SELECT phone FROM number_checks WHERE status = 'checking' ORDER BY phone`); assert.deepEqual(q.map((x) => x.phone), ['0242110002', '0242110006']);
  assert.ok([401, 403, 404].includes((await guest.get('/api/admin/blocked-numbers/verified')).status)); assert.ok([401, 403, 404].includes((await guest.post('/api/admin/blocked-numbers/recheck', {})).status)); assert.ok([401, 403, 404].includes((await guest.post('/api/admin/blocked-numbers/tell-agents', { ids: [a1] })).status));
});
