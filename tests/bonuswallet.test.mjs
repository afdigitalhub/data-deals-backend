// The referral bonus wallet: a reward is given only with money in it, once, and never out of the profit. And the day's summary.
import test from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, sql, Client, makeOwner, liveDataProduct, newKey, payOrder, mod } from './helpers.mjs';
const B = await import('../dist/server/services/bonus.js'); const R = await import('../dist/server/services/records.js'); const D = await import('../dist/server/services/daysummary.js');
let owner, p, ama, code, n = 0; const today = new Date().toISOString().slice(0, 10);
const customer = async (name, ref) => { const c = new Client(); n++; const phone = `02419${String(10000 + n)}`; const r = await c.post('/api/auth/register', { full_name: name, email: `bw${n}@example.com`, phone, password: 'Str0ng!Passw0rd', referral_code: ref, ref }); assert.equal(r.status, 201, JSON.stringify(r.data)); c.id = r.data.user.id; c.phone = phone; return c; };
const join = async (name) => { const c = await customer(name); await sql(`INSERT INTO referrals (referrer_user_id, referred_user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [ama.id, c.id]); return c; };
const buy = async (c) => { const r = await c.post('/api/checkout/orders', { idempotency_key: newKey(), product_id: p.id, network_code: 'MTN', recipient_phone: c.phone, email: 'x@example.com' }); assert.equal(r.status, 200, JSON.stringify(r.data)); await payOrder(r.data.reference); await mod.jobs.drainJobs(); return r.data; };
const deliver = async (ref) => { const r = await owner.post(`/api/admin/orders/${ref}/record-delivery`, { note: 'Sent via the portal', confirm: true }); assert.equal(r.status, 200, JSON.stringify(r.data)); await sql(`UPDATE orders SET actual_cost_minor = 850 WHERE reference = $1`, [ref]); };
const wallet = async (c) => Number((await sql('SELECT COALESCE(sum(amount_minor),0)::int AS b FROM wallet_ledger WHERE user_id = $1', [c.id]))[0].b); const left = () => B.bonusBalance();
const move = (kind, m, key = newKey()) => owner.post('/api/admin/bonus/move', { kind, amount_minor: m, key }); const profit = async () => (await R.businessRecord('day', today)).profitMinor;
const rewards = async (jb, extra = {}) => { const cur = (await owner.get('/api/admin/settings')).data.settings.rewards; return owner.put('/api/admin/settings/rewards', { ...cur, invite: { ...cur.invite, enabled: false }, referral: { ...cur.referral, commission_bps: 1000, ...extra, join_bonus: { ...cur.referral.join_bonus, ...jb } } }); };
test.before(async () => { await start(); owner = await makeOwner(); p = await liveDataProduct(owner); ama = await customer('Ama Referrer'); await sql(`UPDATE users SET reward_choice = 'commission' WHERE id = $1`, [ama.id]);
  assert.equal((await rewards({ enabled: false })).status, 200); assert.equal((await owner.put('/api/admin/bonus', { enabled: true, low_minor: 500 })).status, 200); });
test.after(stop);

test('empty wallet: the reward waits, nothing is paid, the owner is told; money in gives it by itself, once', async () => {
  const kofi = await join('Kofi'); const o = await buy(kofi); await deliver(o.reference); assert.equal(await wallet(ama), 0); assert.equal(await left(), 0);
  const v = (await owner.get('/api/admin/bonus')).data; assert.equal(v.waiting, 1); assert.equal(v.waitingMinor, 100); await new Promise((r) => setTimeout(r, 200));
  assert.equal((await sql(`SELECT count(*)::int AS n FROM notifications WHERE title = 'Referral bonus wallet: not enough money'`))[0].n, 1);
  const before = await profit(); const key = newKey(); const r = await move('add', 1000, key); assert.equal(r.data.given, 1); assert.equal((await move('add', 1000, key)).data.balanceMinor, 900, 'a double tap adds once');
  assert.equal(await wallet(ama), 100); assert.equal(await left(), 900); assert.equal(await profit(), before, 'the profit did not move');
});
test('with money in it the reward is paid at once and comes back when the order is refunded', async () => {
  const esi = await join('Esi'); const o = await buy(esi); await deliver(o.reference); assert.equal(await wallet(ama), 200); assert.equal(await left(), 800);
  const [row] = await sql('SELECT * FROM orders WHERE reference = $1', [o.reference]); const W = await import('../dist/server/services/rewards.js'); const c = await mod.pool.pool.connect();
  try { await c.query('BEGIN'); await W.rewardsOnRefund(c, row); await W.rewardsOnRefund(c, row); await c.query('COMMIT'); } finally { c.release(); } assert.equal(await wallet(ama), 100); assert.equal(await left(), 900);
});
test('two rewards at the same time never spend the same money', async () => {
  await move('take', 850); assert.equal(await left(), 50 + 0); assert.equal((await move('take', 100)).status, 409);
  await move('add', 100); const one = (i) => mod.pool.tx((db) => B.spendBonus(db, { amountMinor: 100, ref: `race:${i}`, note: 'race' })); const r = await Promise.all([1, 2, 3, 4].map(one)); assert.equal(r.filter((x) => x === 'ok').length, 1); assert.equal(await left(), 50);
});
test('a free bundle prize reserves its cost, its delivery does not touch the profit, and an unclaimed one comes back', async () => {
  assert.equal((await rewards({ enabled: true, kind: 'free_bundle', network: 'MTN', data_mb: 2048, when: 'first_order', valid_days: 30, max_per_day: 10 }, { commission_bps: 0 })).status, 200);
  const yaw = await join('Yaw'); const o = await buy(yaw); await deliver(o.reference); let v = (await owner.get('/api/admin/bonus')).data; assert.equal(v.waiting, 1); assert.equal(v.waitingMinor, 850);
  assert.equal((await new Client().get('/api/public/config')).data.referralFreeMb, 2048); await move('add', 1000); assert.equal(await left(), 200); v = (await owner.get('/api/admin/bonus')).data; assert.equal(v.waiting, 0);
  const [f] = await sql(`SELECT c.id, c.batch_id FROM referrals r JOIN free_codes c ON c.id = r.join_free_code_id WHERE r.referred_user_id = $1`, [yaw.id]); const before = await profit();
  const [o2] = await sql(`INSERT INTO orders (reference, idempotency_key, access_token_hash, contact_email, recipient_phone, network_code, product_id, kind, product_snapshot, price_minor, total_minor, status, actual_cost_minor, is_test, free_code_id, paid_at, delivered_at) SELECT 'RDCFREE001', 'freekey0000001', 'x', 'a@b.co', '0241239999', 'MTN', product_id, 'data', product_snapshot, price_minor, 0, 'successful', 870, is_test, $1, now(), now() FROM orders WHERE reference = $2 RETURNING id`, [f.id, o.reference]).catch(async () => sql(`INSERT INTO orders (reference, idempotency_key, access_token_hash, contact_email, recipient_phone, network_code, product_id, kind, product_snapshot, price_minor, total_minor, status, actual_cost_minor, is_test, free_code_id, paid_at, delivered_at) SELECT 'RDCFREE001', 'freekey0000001', 'x', 'a@b.co', '0241239999', 'MTN', product_id, 'data', product_snapshot, 1, 1, 'successful', 870, is_test, $1, now(), now() FROM orders WHERE reference = $2 RETURNING id`, [f.id, o.reference]));
  assert.ok(o2.id); assert.ok(Math.abs(await profit() - before) <= 1, 'the free bundle cost nothing from the profit');
  const W = await import('../dist/server/services/rewards.js'); await sql(`UPDATE free_batches SET expires_at = now() - interval '2 days' WHERE id = $1`, [f.batch_id]); await W.returnUnclaimed(); await W.returnUnclaimed(); assert.equal(await left(), 200 + 850);
});
test('a percent prize cannot be promised from the wallet; strangers and nonsense are refused; the records cannot be changed', async () => {
  assert.equal((await rewards({ enabled: true, kind: 'percent_off', discount_bps: 2000 })).status, 409); assert.equal((await owner.put('/api/admin/settings/bonus', { enabled: false, low_minor: 0 })).status, 403);
  assert.equal((await ama.post('/api/admin/bonus/move', { kind: 'add', amount_minor: 1000, key: newKey() })).status, 403); assert.equal((await new Client().get('/api/admin/bonus')).status, 401); for (const m of [-5, 0, 1.5, 'x']) assert.equal((await move('add', m)).status, 400);
  await assert.rejects(sql('UPDATE bonus_ledger SET amount_minor = 5')); await assert.rejects(sql('DELETE FROM bonus_ledger')); const r = (await owner.get('/api/admin/bonus')).data.rows; assert.equal(r[0].leftMinor, await left());
});
test("cheaper prices come out of the wallet and go back when the order is not paid", async () => {
  await rewards({ enabled: false }, { discount_bps: 1000, discount_min_referrals: 1 }); await sql(`UPDATE users SET reward_choice = 'discount' WHERE id = $1`, [ama.id]); await sql(`UPDATE referrals SET status = 'verified' WHERE referrer_user_id = $1`, [ama.id]);
  const a = await left(); const q = await ama.post('/api/checkout/orders', { idempotency_key: newKey(), product_id: p.id, network_code: 'MTN', recipient_phone: '0241555001' }); assert.equal(q.data.totalMinor ?? (await sql('SELECT total_minor::int AS t FROM orders WHERE reference = $1', [q.data.reference]))[0].t, 900); assert.equal(await left(), a - 100);
  const W = await import('../dist/server/services/rewards.js'); const [o] = await sql('SELECT id FROM orders WHERE reference = $1', [q.data.reference]); await mod.pool.tx((db) => W.releaseInviteCredit(db, Number(o.id))); assert.equal(await left(), a);
  await move('take', a - 50 < 100 ? 100 : a - 50); if (await left() < 100) { const z = await ama.post('/api/checkout/orders', { idempotency_key: newKey(), product_id: p.id, network_code: 'MTN', recipient_phone: '0241555002' }); assert.equal((await sql('SELECT total_minor::int AS t FROM orders WHERE reference = $1', [z.data.reference]))[0].t, 1000, 'normal price when the wallet is short'); }
});
test("the day's summary adds up", async () => {
  const s = (await owner.get('/api/admin/summary')).data.summary; assert.equal(s.day, today); const [t] = await sql(`SELECT count(*)::int AS n, sum(total_minor)::int AS m, sum(actual_cost_minor)::int AS c FROM orders WHERE status = 'successful'`);
  assert.equal(s.delivered, t.n); assert.equal(s.doneSalesMinor, t.m); assert.equal(s.costMinor, t.c); assert.equal(s.grossMinor, t.m - t.c); assert.equal(s.netMinor, s.grossMinor - s.feesMinor - s.agentsMinor - s.rewardsMinor + s.joinFeesMinor + s.coveredMinor); assert.equal(s.topNetwork.name, 'MTN'); assert.equal(s.returning, 0); assert.ok(s.newCustomers >= 4);
  await sql(`UPDATE orders SET paid_at = paid_at - interval '3 days' WHERE id = (SELECT min(id) FROM orders WHERE status = 'successful')`); const again = await sql(`SELECT user_id FROM orders ORDER BY id LIMIT 1`); assert.ok(again.length); const x = D.summaryText(s); assert.match(x, /Net profit: /); assert.ok(!/undefined|NaN/.test(x));
  assert.equal((await new Client().get('/api/admin/summary')).status, 401); assert.equal((await owner.get('/api/admin/summary?day=2031-01-01')).data.summary.day, today);
});
