// Refer friends, get free data: only really new buyers count, each once, and the prize is given exactly once.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, sql, Client, makeOwner, liveDataProduct, payOrder, newKey, mod } from './helpers.mjs';
let owner, big, small, prize, n = 0;
before(async () => { await start(); owner = await makeOwner(); big = await liveDataProduct(owner, { name: '2GB G', price_minor: 1000 }); small = await liveDataProduct(owner, { name: '1GB G', data_mb: 1024, price_minor: 460 }); await sql(`UPDATE products SET status = 'paused' WHERE network_code = 'MTN' AND data_mb = 4096`); prize = await liveDataProduct(owner, { name: '4GB G', data_mb: 4096, price_minor: 1850 }); });
after(async () => { await stop(); });
const phone = () => `02431${String(++n).padStart(5, '0')}`;
const person = async (ref, p = phone()) => { const c = new Client(); const r = await c.post('/api/auth/register', { full_name: `Person ${n}`, email: `g${n}x${Date.now()}@example.com`, phone: p, password: 'Kelewele24x', ...(ref ? { ref } : {}) }); assert.equal(r.status, 201, JSON.stringify(r.data)); c.id = r.data.user.id; c.phone = p; return c; };
const buy = async (c, product = big, to = c.phone) => { const o = await c.post('/api/checkout/orders', { idempotency_key: newKey(), product_id: product.id, network_code: 'MTN', recipient_phone: to, email: 'g@example.com' }); assert.equal(o.status, 200, JSON.stringify(o.data)); await payOrder(o.data.reference); await sql(`UPDATE payments SET payer = $2 WHERE order_id = (SELECT id FROM orders WHERE reference = $1)`, [o.data.reference, c.payer ?? `MTN ${c.phone}`]); await mod.jobs.drainJobs(); const d = await owner.post(`/api/admin/orders/${o.data.reference}/record-delivery`, { note: 'Sent via the portal', confirm: true }); assert.equal(d.status, 200, JSON.stringify(d.data)); return o.data.reference; };
const page = async (c) => (await c.get('/api/rewards/referral')).data.referral;
const row = async (c) => (await sql('SELECT * FROM referrals WHERE referred_user_id = $1', [c.id]))[0];
const balance = async (c) => (await c.get('/api/account/wallet')).data.balanceMinor;

test('five new friends who buy win one gift, claimed once', async () => {
  assert.deepEqual((await new Client().get('/api/public/config')).data.referGift, { friends: 5, dataMb: 4096, network: 'MTN', minOrderMinor: 1000 });
  const A = await person(); const code = (await page(A)).code; const friends = [];
  for (let i = 0; i < 5; i++) friends.push(await person(code));
  assert.equal((await page(A)).gift.have, 0, 'signing up alone is not enough'); assert.equal(await balance(A), 0, 'no sign-up cash');
  await buy(friends[0], small); assert.equal((await page(A)).gift.have, 0, 'below the smallest order');
  for (let i = 0; i < 4; i++) { await buy(friends[i]); await buy(friends[i]); }
  let g = (await page(A)).gift; assert.equal(g.have, 4, 'a friend counts once'); assert.equal(g.gifts.length, 0);
  await buy(friends[4]); g = (await page(A)).gift; assert.equal(g.have, 0); assert.equal(g.gifts.length, 1); assert.equal(g.gifts[0].claim.state, 'ready'); assert.equal(await balance(A), 0, 'no commission on top');
  const url = `/api/rewards/gifts/${g.gifts[0].id}/claim`; const B = await person(); assert.equal((await B.post(url, {})).status, 404, 'only the winner');
  await sql('UPDATE products SET sold_out = true WHERE id = $1', [prize.id]); const wait = await A.post(url, {}); assert.equal(wait.status, 409); assert.match(wait.data.error.message, /gift is safe/); assert.equal((await page(A)).gift.gifts[0].resting, true);
  await sql('UPDATE products SET sold_out = false WHERE id = $1', [prize.id]);
  const both = await Promise.all([A.post(url, {}), A.post(url, { phone: phone() })]); assert.deepEqual(both.map((x) => x.status).sort(), [200, 409], JSON.stringify(both.map((x) => x.data)));
  assert.equal((await sql(`SELECT count(*)::int AS n FROM orders WHERE free_code_id IS NOT NULL`))[0].n, 1); const o = (await sql(`SELECT product_id, user_id FROM orders WHERE free_code_id IS NOT NULL`))[0]; assert.equal(Number(o.product_id), prize.id); assert.equal(o.user_id, null);
  assert.equal((await A.post(url, {})).status, 409); assert.equal((await owner.get('/api/admin/rewards/gifts')).data.gifts.length, 1);
});
test('old buyers, own numbers and borrowed numbers do not count; the same MoMo waits for the admin', async () => {
  const A = await person(); const code = (await page(A)).code;
  const oldPhone = phone(); const guest = new Client(); guest.phone = oldPhone; await buy(guest); const old = await person(code, oldPhone); await buy(old); assert.equal((await row(old)).status, 'blocked');
  await buy(A); const mine = await person(code); await buy(mine, big, A.phone); assert.equal((await row(mine)).status, 'blocked');
  const f1 = await person(code); await buy(f1); const f2 = await person(code); await buy(f2, big, f1.phone); assert.equal((await row(f2)).status, 'joined'); await buy(f2); assert.equal((await page(A)).gift.have, 2);
  const f3 = await person(code); f3.payer = `MTN ${A.phone}`; await buy(f3); assert.equal((await row(f3)).flagged, true); assert.equal((await page(A)).gift.have, 2);
  assert.equal((await owner.post(`/api/admin/rewards/referrals/${(await row(f3)).id}/flag`, { flagged: false, note: 'He is a real brother' })).status, 200); assert.equal((await page(A)).gift.have, 3);
});
test('a refunded friend stops counting', async () => {
  const A = await person(); const f = await person((await page(A)).code); const ref = await buy(f); assert.equal((await page(A)).gift.have, 1);
  await sql(`UPDATE orders SET status = 'failed' WHERE reference = $1`, [ref]); assert.equal((await owner.post(`/api/admin/orders/${ref}/refund`, { reason: 'Bundle was reversed' })).status, 200); await mod.orders.finishRefund((await sql(`SELECT id FROM refunds ORDER BY id DESC LIMIT 1`))[0].id, 'processed', 'test'); assert.equal((await page(A)).gift.have, 0);
});
test('two friends at the same moment win one gift, not two; agents keep their own programme', async () => {
  const set = async (gift) => { const cur = (await owner.get('/api/admin/settings')).data.settings.rewards; const r = await owner.put('/api/admin/settings/rewards', { ...cur, referral: { ...cur.referral, gift: { ...cur.referral.gift, ...gift } } }); assert.equal(r.status, 200, JSON.stringify(r.data)); };
  await set({ friends: 2 }); const A = await person(); const code = (await page(A)).code; const fs = [await person(code), await person(code)]; await Promise.all(fs.map((f) => buy(f))); assert.equal((await page(A)).gift.gifts.length, 1); assert.equal((await page(A)).gift.have, 0);
  await sql(`INSERT INTO agents (user_id, name, phone, referral_code, status) VALUES ($1,'Ag','0243199999','AGGIFT','active')`, [A.id]); assert.equal((await page(A)).gift, null); await sql(`UPDATE users SET role = 'support' WHERE id = $1`, [A.id]); assert.ok((await page(A)).gift, 'the team can check it even with a store'); await set({ enabled: false }); assert.equal((await new Client().get('/api/public/config')).data.referGift, null);
});
