// Messages page: people with stuck orders, a contact number that can change, and who already got a text.
import test from 'node:test';
import assert from 'node:assert/strict';
const { start, stop, sql, makeOwner, liveDataProduct, checkout, payOrder, Client } = await import('./helpers.mjs');
let owner, p; test.before(async () => { await start(); owner = await makeOwner(); p = await liveDataProduct(owner); }); test.after(stop);
const aud = { type: 'problem_orders' }; const preview = async (x = {}) => (await owner.post('/api/admin/messages/preview', { audience: aud, kind: 'service', body: 'Hello there', ...x })).data.preview;
const order = async (phone, status) => { const r = await checkout(new Client(), p, { recipient_phone: phone }); assert.equal(r.status, 200, JSON.stringify(r.data)); await payOrder(r.data.reference); await sql(`UPDATE orders SET status = $2, is_test = false, paid_at = COALESCE(paid_at, now()) WHERE reference = $1`, [r.data.reference, status]); return r.data.reference; };

test('only paid orders that are stuck are in the list, and people already texted can be left out', async () => {
  await order('0241110001', 'needs_review'); await order('0241110002', 'failed'); await order('0241110003', 'successful'); await order('0241110004', 'processing');
  let v = await preview(); assert.equal(v.recipients, 2); assert.equal(v.told, 0);
  const u = (await sql(`SELECT id FROM users WHERE role <> 'customer' LIMIT 1`))[0].id;
  const c = (await sql(`INSERT INTO message_campaigns (kind, audience, audience_label, channels, title, body, created_by) VALUES ('service','{}','x','{sms}','AIG Data','Your number is under verification',$1) RETURNING id`, [u]))[0].id;
  await sql(`INSERT INTO message_deliveries (campaign_id, phone, channel, status) VALUES ($1,'0241110001','sms','sent'), ($1,'0241110002','sms','failed')`, [c]);
  v = await preview(); assert.equal(v.told, 1); assert.equal(v.recipients, 2, 'nobody is left out by surprise'); v = await preview({ skip_told: true }); assert.equal(v.recipients, 1);
  const who = (await owner.post('/api/admin/messages/audience', { audience: aud })).data.groups; const all = Object.values(who).flat(); assert.match(all.find((x) => x.phone === '0241110001').told.title, /under verification/); assert.equal(all.find((x) => x.phone === '0241110002').told, null);
  const s = await owner.post('/api/admin/messages/send', { audience: aud, kind: 'service', channels: ['whatsapp'], title: 'AIG Data', body: 'Hello there', skip_told: true }); assert.deepEqual(s.data.result.whatsapp.map((x) => x.phone), ['0241110002']);
  await sql(`UPDATE message_deliveries SET created_at = now() - interval '8 days'`); assert.equal((await preview({ skip_told: true })).recipients, 2, 'an old text no longer counts');
});
test('the contact number is the business one until the owner changes it; only an admin can', async () => {
  const num = async () => (await owner.get('/api/admin/messages')).data.sms.supportPhone; assert.match(await num(), /^0\d{9}$/);
  assert.equal((await owner.post('/api/admin/messages/support-number', { phone: '12' })).status, 400); assert.equal((await new Client().post('/api/admin/messages/support-number', { phone: '0241119999' })).status, 401);
  const before = (await sql(`SELECT value FROM settings WHERE key = 'messaging'`))[0].value; assert.equal((await owner.post('/api/admin/messages/support-number', { phone: '0241119999' })).status, 200); assert.equal(await num(), '0241119999');
  const after = (await sql(`SELECT value FROM settings WHERE key = 'messaging'`))[0].value; assert.deepEqual(after, { ...before, support_phone: '0241119999' }, 'nothing else changed');
});
test('agents who are not selling: those with no sale in the days chosen, or who never sold; paused agents and sellers are left out', async () => {
  const mk = async (n, status = 'active') => { const u = (await sql(`INSERT INTO users (email, full_name, phone, password_hash, role, status) VALUES ($1,$2,$3,'x','customer','active') RETURNING id`, [`idle${n}@example.com`, `Idle ${n}`, `024555000${n}`]))[0].id; return (await sql(`INSERT INTO agents (user_id, name, phone, referral_code, store_name, slug, status) VALUES ($1,$2,$3,$7,$4,$5,$6) RETURNING id`, [u, `Idle ${n}`, `024555000${n}`, `Store ${n}`, `idle-store-${n}`, status, `IDLE${n}`]))[0].id; };
  const [never, old, sells] = [await mk(1), await mk(2), await mk(3)]; await mk(4, 'paused');
  const sale = async (agent, days, phone) => { const ref = await order(phone, 'successful'); await sql(`UPDATE orders SET agent_id = $2, via_store = true, paid_at = now() - make_interval(days => $3) WHERE reference = $1`, [ref, agent, days]); };
  await sale(old, 10, '0241112001'); await sale(sells, 1, '0241112002');
  const names = async (days) => Object.values((await owner.post('/api/admin/messages/audience', { audience: { type: 'idle_agents', days } })).data.groups).flat().map((x) => x.name).sort();
  assert.deepEqual(await names(7), ['Store 1', 'Store 2']); assert.deepEqual(await names(30), ['Store 1']); assert.deepEqual(await names(0), ['Store 1']); assert.ok(never);
  assert.equal((await new Client().post('/api/admin/messages/audience', { audience: { type: 'idle_agents', days: 7 } })).status, 401, 'nobody else can see the list');
});
