// Birthdays (one SMS, one free bundle a year), "same number" marks, and which supplier can serve a number.
import test from 'node:test';
import assert from 'node:assert/strict';
process.env.DATASIKA_API_KEY = 'k'; process.env.DATAMART_API_KEY = 'k';
const { Client, liveDataProduct, makeOwner, mod, sql, start, stop } = await import('./helpers.mjs');
let owner, big, aid, uid; const guest = new Client(); const today = new Date().toISOString().slice(5, 10);
test.before(async () => {
  await start(); owner = await makeOwner(); big = await liveDataProduct(owner, { name: '1GB C', data_mb: 1024, price_minor: 500 });
  uid = (await sql(`INSERT INTO users (email, full_name, phone, password_hash, role) VALUES ('bd@example.com','Ama Mensah','0242000001','x','customer') RETURNING id`))[0].id;
  aid = Number((await sql(`INSERT INTO agents (user_id, name, phone, referral_code, slug, store_name, status, birth_date) VALUES ($1,'Ama Mensah','0242000001','BDA','bda','Ama Data','active',$2) RETURNING id`, [uid, `1999-${today}`]))[0].id);
  await sql(`INSERT INTO agents (name, phone, referral_code, slug, store_name, status) VALUES ('No date','0242000002','BDB','bdb','B Data','active')`);
});
test.after(stop);
const order = async (ref, phone, status, { test: t = false, hours = 1, hand = false, mb = 1024 } = {}) => (await sql(`INSERT INTO orders (reference, idempotency_key, access_token_hash, contact_email, recipient_phone, network_code, product_id, kind, product_snapshot, price_minor, total_minor, status, paid_at, delivered_at, is_test, fulfilment_mode) VALUES ($1,$1,'x','a@b.co',$2,'MTN',$3,'data',$4,500,500,$5::text,now() - make_interval(hours => $6), CASE WHEN $5::text = 'successful' THEN now() END,$7,'manual') RETURNING id`, [ref, phone, big.id, { name: '1GB', data_mb: mb, ...(hand ? { admin_placed: true } : {}) }, status, hours, t]))[0].id;

test('a birthday: one SMS and one free bundle a year, by the owner or by itself', async () => {
  const { SMS_PROVIDERS } = await import('../dist/server/services/sms.js'); const p = SMS_PROVIDERS.sailup; const sent = []; let ok = false; p.connected = () => true; p.send = async (to, text) => { sent.push([to[0], text]); return { ok, message: 'no credit' }; };
  let d = (await owner.get('/api/admin/birthdays')).data; assert.equal(d.people.length, 1); assert.equal(d.people[0].days, 0); assert.equal(d.withoutDate, 1); assert.equal(d.auto, false);
  const u = `/api/admin/birthdays/${aid}`; assert.ok([401, 403, 404].includes((await guest.post(`${u}/sms`, {})).status)); assert.equal((await owner.post(`${u}/sms`, {})).status, 502); ok = true;
  const two = await Promise.all([owner.post(`${u}/sms`, {}), owner.post(`${u}/sms`, {})]); assert.deepEqual(two.map((x) => x.status).sort(), [200, 409]); assert.equal(sent.at(-1)[0], '0242000001'); assert.match(sent.at(-1)[1], /Happy birthday Ama!/); assert.equal(sent.length, 2);
  await sql(`UPDATE products SET network_code = 'TELECEL' WHERE id = $1`, [big.id]); assert.equal((await owner.post(`${u}/gift`, { product_id: big.id })).data.error.code, 'wrong_network'); await sql(`UPDATE products SET network_code = 'MTN' WHERE id = $1`, [big.id]);
  const g = await Promise.all([1, 2].map(() => owner.post(`${u}/gift`, { product_id: big.id }))); assert.deepEqual(g.map((x) => x.status).sort(), [200, 409], JSON.stringify(g.map((x) => x.data)));
  const free = await sql(`SELECT recipient_phone FROM orders WHERE free_code_id IS NOT NULL`); assert.equal(free.length, 1); assert.equal(free[0].recipient_phone, '0242000001'); d = (await owner.get('/api/admin/birthdays')).data; assert.ok(d.people[0].gift && d.people[0].smsAt);
  await sql('UPDATE agent_birthdays SET sms_at = NULL'); await mod.orders.birthdayGreetings(); assert.equal(sent.length, 2, 'not by itself unless the owner turned it on');
  assert.equal((await owner.post('/api/admin/birthdays/settings', { auto: true, text: 'Enjoy your day {name}, from AIG' })).status, 200); await sql('UPDATE agents SET birthday_greeted_year = NULL'); await mod.orders.birthdayGreetings(); assert.equal(sent.length, 3); assert.equal(sent[2][1], 'Enjoy your day Ama, from AIG'); await mod.orders.birthdayGreetings(); assert.equal(sent.length, 3); p.connected = () => false;
});
test('an open order is marked when the same number already got the bundle; one sent by hand cannot be sent again by mistake', async () => {
  await order('AIGOPEN222', '0242110001', 'queued'); await order('AIGDONE222', '0242110001', 'successful', { hours: 3 }); await order('AIGOTHR222', '0242110002', 'queued'); await order('AIGOTHR333', '0242110002', 'successful', { mb: 2048 });
  const list = async () => Object.fromEntries((await owner.get('/api/admin/holds')).data.groups.flatMap((g) => g.orders).map((o) => [o.reference, o])); let h = await list(); assert.equal(h.AIGOPEN222.repeat.reference, 'AIGDONE222'); assert.equal(h.AIGOPEN222.repeat.hand, false); assert.equal(h.AIGOTHR222.repeat, null, 'another size is another order');
  await order('AIGHAND222', '0242110001', 'successful', { test: true, hours: 0, hand: true }); h = await list(); assert.equal(h.AIGOPEN222.repeat.reference, 'AIGHAND222'); assert.equal(h.AIGOPEN222.repeat.hand, true);
  const r = await owner.post('/api/admin/orders/bulk', { references: ['AIGOPEN222'], action: 'sending', note: 'send again' }); assert.match(r.data.results[0].error, /by hand/); const r2 = await owner.post('/api/admin/orders/bulk', { references: ['AIGOPEN222'], action: 'sending', note: 'send again', supplier_checked: true }); assert.equal(r2.data.ok, 1);
  const row = (await owner.get('/api/admin/orders?q=AIGOTHR')).data.orders.find((o) => o.reference === 'AIGOTHR222'); assert.equal(row.repeat, null); assert.equal((await owner.get('/api/admin/orders/AIGDONE222')).data.order.repeat, null, 'a delivered order is not marked');
});
test('each number shows what every supplier says; numbers are asked about again by themselves', async () => {
  await sql(`UPDATE suppliers SET is_enabled = true WHERE code IN ('datasika','datamart')`); const ins = (p, state) => sql(`INSERT INTO blocked_numbers (phone, network_code, last_source, blocked, state, first_seen, last_seen) VALUES ($1,'MTN','check',true,$2,now() - interval '3 days',now() - interval '2 days')`, [p, state]);
  await ins('0242220001', 'checking'); await ins('0242220002', 'unverified'); await ins('0242220003', 'unverified'); await sql(`INSERT INTO number_checks (phone, status, checked_at) VALUES ('0242220002','refused',now())`);
  const rdy = await import('../dist/server/services/supplierready.js'); await rdy.keepChecking(); const q = await sql(`SELECT phone, status FROM number_checks ORDER BY phone`); assert.deepEqual(q.map((x) => [x.phone, x.status]), [['0242220001', 'checking'], ['0242220002', 'refused'], ['0242220003', 'checking']]);
  await sql(`UPDATE number_checks SET status = 'ready', ready_at = now() WHERE phone = '0242220003'`); const dm = (await sql(`SELECT id FROM suppliers WHERE code = 'datamart'`))[0].id; const oid = await order('AIGWORK222', '0242220001', 'failed'); await sql(`INSERT INTO delivery_attempts (order_id, attempt_no, supplier_id, request_id, status) VALUES ($1,1,$2,'rq1','success')`, [oid, dm]);
  const un = Object.fromEntries((await owner.get('/api/admin/blocked-numbers')).data.items.map((x) => [x.phone, Object.fromEntries(x.suppliers.map((s) => [s.name.replace(/\W/g, '').toLowerCase().slice(0, 8), s.state]))])); assert.deepEqual(un['0242220001'], { datamart: 'worked', datasika: 'checking' }); assert.deepEqual(un['0242220002'], { datamart: 'try', datasika: 'refused' }); assert.equal(un['0242220003'], undefined);
  const v = (await owner.get('/api/admin/blocked-numbers/verified')).data.customers.find((x) => x.phone === '0242220003'); assert.equal(v.suppliers.find((s) => /sika/i.test(s.name)).state, 'ready');
  await rdy.tellOwnerReady(['0242220003', '0249999999']); const a = (await sql(`SELECT title, body FROM notifications WHERE type = 'admin_alert' AND title LIKE '%verified now%'`))[0]; assert.match(a.title, /0242220003/); assert.ok(!a.body.includes('0249999999'));
});
