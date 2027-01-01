// Refer friends, get free data: no account needed, only really new buyers count, each once, and the admin sends the prize exactly once.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, sql, Client, makeOwner, liveDataProduct, payOrder, newKey, mod } from './helpers.mjs';
let owner, big, small, prize, n = 0;
before(async () => { await start(); owner = await makeOwner(); big = await liveDataProduct(owner, { name: '2GB G', price_minor: 1000 }); small = await liveDataProduct(owner, { name: '1GB G', data_mb: 1024, price_minor: 460 }); await sql(`UPDATE products SET status = 'paused' WHERE network_code = 'MTN' AND data_mb = 4096`); prize = await liveDataProduct(owner, { name: '4GB G', data_mb: 4096, price_minor: 1850 }); await set({ friends: 3 }); });
after(async () => { await stop(); });
const set = async (gift) => { const cur = (await owner.get('/api/admin/settings')).data.settings.rewards; const r = await owner.put('/api/admin/settings/rewards', { ...cur, referral: { ...cur.referral, gift: { ...cur.referral.gift, ...gift } } }); assert.equal(r.status, 200, JSON.stringify(r.data)); };
const phone = () => `02431${String(++n).padStart(5, '0')}`;
const person = async (ref, p = phone()) => { const c = new Client(); const r = await c.post('/api/auth/register', { full_name: `Person ${n}`, email: `g${n}x${Date.now()}@example.com`, phone: p, password: 'Kelewele24x', ...(ref ? { ref } : {}) }); assert.equal(r.status, 201, JSON.stringify(r.data)); c.id = r.data.user.id; c.phone = p; return c; };
const order = async (code, { to = phone(), c = new Client(), product = big, payer } = {}) => { const o = await c.post('/api/checkout/orders', { idempotency_key: newKey(), product_id: product.id, network_code: 'MTN', recipient_phone: to, email: 'g@example.com', gift_code: code }); assert.equal(o.status, 200, JSON.stringify(o.data)); await payOrder(o.data.reference); await sql(`UPDATE payments SET payer = $2 WHERE order_id = (SELECT id FROM orders WHERE reference = $1)`, [o.data.reference, payer ?? `MTN ${to}`]); await mod.jobs.drainJobs(); return o.data.reference; };
const deliver = async (ref) => { const d = await owner.post(`/api/admin/orders/${ref}/record-delivery`, { note: 'Sent via the portal', confirm: true }); assert.equal(d.status, 200, JSON.stringify(d.data)); return ref; };
const buy = async (code, o) => deliver(await order(code, o));
const link = async (p = phone(), c = new Client()) => { const r = await c.post('/api/gift-link', { phone: p }); assert.equal(r.status, 200, JSON.stringify(r.data)); return { ...r.data.gift, c }; };
const see = async (l) => (await l.c.post('/api/gift-link/see', { code: l.code, key: l.key, phone: l.phone })).data.gift;
const why = async (ref) => (await sql(`SELECT b.status, b.note FROM gift_buyers b JOIN orders o ON o.id = b.order_id WHERE o.reference = $1`, [ref]))[0];
const admin = async () => (await owner.get('/api/admin/rewards/gifts')).data;

test('a guest types a number, friends buy without an account, the winner claims, and the admin sends it once', async () => {
  assert.deepEqual((await new Client().get('/api/public/config')).data.referGift, { friends: 3, dataMb: 4096, network: 'MTN', minOrderMinor: 1000 });
  assert.equal((await new Client().post('/api/gift-link', { phone: '0201234567' })).data.error.code, 'wrong_network'); const L = await link(); assert.ok(L.key); assert.equal(L.have, 0);
  const friends = [phone(), phone(), phone()]; const r0 = await order(L.code, { to: friends[0] }); assert.equal((await see(L)).buyers[0].status, 'coming'); assert.equal((await see(L)).have, 0, 'paid is not enough'); await deliver(r0); assert.equal((await see(L)).have, 1);
  await buy(L.code, { to: friends[0] }); assert.equal((await see(L)).have, 1, 'a friend counts once'); await buy(L.code, { to: friends[1] });
  const sm = phone(); const s = await buy(L.code, { to: sm, product: small }); assert.equal((await why(s)).status, 'small'); assert.equal((await see(L)).have, 2);
  await buy(L.code, { to: friends[2] }); let g = await see(L); assert.equal(g.have, 0); assert.equal(g.gifts.length, 1); assert.equal(g.gifts[0].state, 'ready'); assert.ok(!JSON.stringify(g.buyers).includes(friends[0]), 'friends stay hidden');
  await new Promise((r) => setTimeout(r, 150)); const a = (await sql(`SELECT body FROM notifications WHERE type = 'admin_alert' AND title LIKE '%won by referring%'`))[0]; for (const f of friends) assert.ok(a.body.includes(f), 'the alert names the new buyers');
  const id = g.gifts[0].id; assert.equal((await owner.post(`/api/admin/rewards/gifts/${id}/send`, {})).status, 409, 'not before the claim'); assert.equal((await admin()).toSend.length, 0);
  const url = `/api/gift-link/gifts/${id}/claim`; const X = await link(); assert.equal((await X.c.post(url, { code: X.code, key: X.key })).status, 404, 'only the winner'); assert.equal((await new Client().post(url, { code: L.code })).status, 404, 'the code alone is not enough: friends know it');
  assert.equal((await L.c.post(url, { code: L.code, key: L.key })).status, 200); assert.equal((await see(L)).gifts[0].state, 'asked'); assert.equal((await sql('SELECT count(*)::int AS n FROM orders WHERE free_code_id IS NOT NULL'))[0].n, 0, 'nothing is sent by itself');
  const t = (await admin()).toSend; assert.equal(t.length, 1); assert.equal(t[0].phone, L.phone); assert.deepEqual(t[0].people.map((p) => p.phone).sort(), [...friends].sort());
  await sql('UPDATE products SET sold_out = true WHERE id = $1', [prize.id]); assert.equal((await owner.post(`/api/admin/rewards/gifts/${id}/send`, {})).data.error.code, 'network_break'); await sql('UPDATE products SET sold_out = false WHERE id = $1', [prize.id]);
  for (const c of [new Client(), L.c]) assert.ok([401, 403, 404].includes((await c.post(`/api/admin/rewards/gifts/${id}/send`, {})).status));
  const both = await Promise.all([1, 2].map(() => owner.post(`/api/admin/rewards/gifts/${id}/send`, {}))); assert.deepEqual(both.map((x) => x.status).sort(), [200, 409], JSON.stringify(both.map((x) => x.data)));
  const o = await sql('SELECT reference, product_id, recipient_phone FROM orders WHERE free_code_id IS NOT NULL'); assert.equal(o.length, 1); assert.equal(Number(o[0].product_id), prize.id); assert.equal(o[0].recipient_phone, L.phone);
  assert.equal((await see(L)).gifts[0].state, 'sending'); await mod.jobs.drainJobs(); await deliver(o[0].reference); assert.equal((await see(L)).gifts[0].state, 'delivered'); assert.equal((await owner.post(`/api/admin/rewards/gifts/${id}/send`, {})).status, 409);
  assert.equal((await why(o[0].reference)), undefined, 'free data never counts as a friend');
});
test('own numbers, old buyers and borrowed friends do not count; the same MoMo waits for the admin', async () => {
  const L = await link(); assert.match((await why(await buy(L.code, { to: L.phone }))).note, /Own number/);
  const old = phone(); await buy(undefined, { to: old }); assert.match((await why(await buy(L.code, { to: old }))).note, /Not new/);
  const f = phone(); await buy(L.code, { to: f }); const M = await link(); assert.equal(await why(await buy(M.code, { to: f })), undefined); assert.equal((await see(M)).have, 0, 'one friend, one link');
  const r = await buy(L.code, { payer: `MTN ${L.phone}` }); assert.equal((await why(r)).status, 'check'); assert.equal((await see(L)).have, 1); const c = (await admin()).toCheck; assert.equal(c.length, 1);
  assert.equal((await owner.post(`/api/admin/rewards/friends/${c[0].id}`, { allow: true })).status, 200); assert.equal((await see(L)).have, 2); assert.equal((await owner.post(`/api/admin/rewards/friends/${c[0].id}`, { allow: true })).status, 409);
  assert.equal((await see({ ...M, c: new Client() })).code, M.code); const r2 = await buy('WRONGXX'); assert.equal(await why(r2), undefined, 'a wrong code never stops a sale');
});
test('the number can be changed only by who made the link; the same number gives the same link', async () => {
  const L = await link(); const again = await link(L.phone); assert.equal(again.code, L.code); assert.equal(again.key, undefined, 'no key for somebody who only knows the number');
  const p = phone(); assert.equal((await new Client().post('/api/gift-link/number', { code: L.code, key: 'x'.repeat(32), phone: p })).status, 404); const ok = await L.c.post('/api/gift-link/number', { code: L.code, key: L.key, phone: p }); assert.equal(ok.status, 200); assert.equal(ok.data.gift.phone, p);
});
test('a refund stops a friend counting, and a prize with a refunded friend is not sent', async () => {
  const L = await link(); const refund = async (ref) => { await sql(`UPDATE orders SET status = 'failed' WHERE reference = $1`, [ref]); assert.equal((await owner.post(`/api/admin/orders/${ref}/refund`, { reason: 'Bundle was reversed' })).status, 200); await mod.orders.finishRefund((await sql(`SELECT id FROM refunds ORDER BY id DESC LIMIT 1`))[0].id, 'processed', 'test'); };
  const r = await buy(L.code); assert.equal((await see(L)).have, 1); await refund(r); assert.equal((await see(L)).have, 0);
  const rs = [await buy(L.code), await buy(L.code), await buy(L.code)]; const id = (await see(L)).gifts[0].id; await L.c.post(`/api/gift-link/gifts/${id}/claim`, { code: L.code, key: L.key }); await refund(rs[0]);
  assert.equal((await owner.post(`/api/admin/rewards/gifts/${id}/send`, {})).data.error.code, 'not_complete'); assert.equal((await owner.post(`/api/admin/rewards/gifts/${id}/refuse`, { note: 'One friend was refunded' })).status, 200); assert.equal((await see(L)).gifts[0].state, 'refused'); assert.equal((await admin()).toSend.length, 0);
});
test('friends at the same moment win one prize; accounts and old sign-up links work; agents keep their own programme', async () => {
  await set({ friends: 2 }); const A = await person(); const mine = async () => (await A.post('/api/gift-link/see', {})).data.gift; const g = await mine(); assert.equal(g.phone, A.phone, 'the account number is used');
  const refs = [await order(g.code), await order(g.code)]; await Promise.all(refs.map(deliver)); let x = await mine(); assert.equal(x.gifts.length, 1); assert.equal(x.have, 0);
  const p = phone(); assert.equal((await A.post('/api/gift-link', { phone: p })).data.gift.phone, p); assert.equal((await A.post(`/api/gift-link/gifts/${x.gifts[0].id}/claim`, {})).status, 200); assert.equal((await admin()).toSend[0].phone, p);
  const code = (await A.get('/api/rewards/referral')).data.referral.code; const f = await person(code); await buy(undefined, { to: f.phone, c: f, product: small }); assert.equal((await mine()).have, 0); await buy(undefined, { to: f.phone, c: f }); assert.equal((await mine()).have, 1, 'signed up with the older link');
  assert.match((await why(await buy(g.code, { c: A }))).note, /Own/); await sql(`INSERT INTO agents (user_id, name, phone, referral_code, status) VALUES ($1,'Ag','0243199999','AGGIFT','active')`, [A.id]); assert.equal(await mine(), null); await sql(`UPDATE users SET role = 'support' WHERE id = $1`, [A.id]); assert.ok(await mine());
  await set({ enabled: false }); assert.equal((await new Client().get('/api/public/config')).data.referGift, null); assert.equal((await new Client().post('/api/gift-link', { phone: phone() })).status, 404);
});
