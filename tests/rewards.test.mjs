import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, sql, Client, makeOwner, liveDataProduct, payOrder, orderStatus, newKey, mod } from './helpers.mjs';

let owner; let product; let at; let n = 0;
before(async () => {
  await start();
  owner = await makeOwner();
  product = await liveDataProduct(owner, { name: '2GB R', price_minor: 1000 });                      // MTN GHS 10.00
  at = await liveDataProduct(owner, { name: '1GB AT', network_code: 'AT', data_mb: 1024, price_minor: 500 });
  await owner.put('/api/admin/agent-pricing', { items: [{ product_id: product.id, price_minor: 800 }] });
});
after(async () => { await stop(); });

const phone = () => `02420000${String(++n).padStart(2, '0')}`;
async function customer(name, extra = {}) {
  const c = new Client(); const p = extra.phone || phone();
  const r = await c.post('/api/auth/register', { full_name: name, email: `r${n}x${Date.now()}@example.com`, phone: p, password: 'Kelewele24x', ...extra });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  c.id = r.data.user.id; c.phone = p;
  return c;
}
async function credit(c, amount) { assert.equal((await owner.post(`/api/admin/customers/${c.id}/wallet`, { amount_minor: amount, reason: 'Test credit for rewards' })).status, 200); }
async function rewards(patch) {
  const cur = (await owner.get('/api/admin/settings')).data.settings.rewards;
  const next = { ...cur }; for (const [k, v] of Object.entries(patch)) next[k] = { ...cur[k], ...v };
  const r = await owner.put('/api/admin/settings/rewards', next); assert.equal(r.status, 200, JSON.stringify(r.data));
}
const buy = (c, body = {}) => c.post('/api/checkout/orders', { idempotency_key: newKey(), product_id: product.id, network_code: 'MTN', recipient_phone: c.phone || '0241234567', email: 'guest@example.com', ...body });
async function deliver(ref) {
  await mod.jobs.drainJobs();
  const r = await owner.post(`/api/admin/orders/${ref}/record-delivery`, { note: 'Sent via the portal', confirm: true });
  assert.equal(r.status, 200, JSON.stringify(r.data));
}
const wallet = async (c) => (await c.get('/api/account/wallet')).data.balanceMinor;
const rewardRows = (uid) => sql(`SELECT type, amount_minor::int AS amt, reward_ref FROM wallet_ledger WHERE user_id = $1 AND type IN ('reward','reward_reversal') ORDER BY id`, [uid]);

let A; let B;
test('referrals: code and link, attribution at signup, self-referral blocked, a referred account counts once', async () => {
  A = await customer('Akosua Mensah');
  const ref = (await A.get('/api/rewards/referral')).data.referral;
  assert.match(ref.code, /^[A-Z2-9]{6}$/);
  B = await customer('Bright Ofori', { ref: ref.code.toLowerCase() });
  const same = await customer('Same Phone', { ref: ref.code, phone: A.phone }); // same phone as the referrer
  const rows = await sql('SELECT referred_user_id, status FROM referrals WHERE referrer_user_id = $1', [A.id]);
  assert.deepEqual(rows.map((r) => Number(r.referred_user_id)), [B.id], 'same-phone signup is not attached');
  assert.equal(same.id > 0, true);
  // A referred account whose first delivery goes to the referrer's own number is blocked.
  const D = await customer('Dodgy Friend', { ref: ref.code });
  await credit(D, 2000);
  const o = await buy(D, { payment_method: 'wallet', recipient_phone: A.phone });
  await deliver(o.data.reference);
  assert.equal((await sql('SELECT status FROM referrals WHERE referred_user_id = $1', [D.id]))[0].status, 'blocked');
  const s = (await A.get('/api/rewards/referral')).data.referral;
  assert.equal(s.joined, 2); assert.equal(s.verified, 0);
});

test('commission: 1% of verified referrals\' purchases, credited once on delivery, inside the window only, reversed on refund', async () => {
  await credit(B, 10000);
  const o1 = await buy(B, { payment_method: 'wallet' });
  await deliver(o1.data.reference);
  assert.deepEqual((await rewardRows(A.id)).map((r) => [r.type, r.amt]), [['reward', 10]], '1% of GHS 10.00');
  assert.equal((await A.get('/api/rewards/referral')).data.referral.verified, 1);
  // Reversal when a delivered sale is refunded.
  await sql(`UPDATE orders SET status = 'failed' WHERE reference = $1`, [o1.data.reference]);
  assert.equal((await owner.post(`/api/admin/orders/${o1.data.reference}/refund`, { reason: 'Bundle was reversed' })).status, 200);
  assert.deepEqual((await rewardRows(A.id)).map((r) => [r.type, r.amt]), [['reward', 10], ['reward_reversal', -10]]);
  // Outside the window (first purchase more than 30 days ago): no commission.
  await sql(`UPDATE orders SET paid_at = now() - interval '40 days' WHERE reference = $1`, [o1.data.reference]);
  const o2 = await buy(B, { payment_method: 'wallet' });
  await deliver(o2.data.reference);
  assert.equal((await rewardRows(A.id)).length, 2);
  await sql(`UPDATE orders SET paid_at = now() WHERE reference = $1`, [o1.data.reference]);
});

test('flagged referrals wait for review; unflagging pays them; reward choice switches to cheaper prices', async () => {
  const [r] = await sql('SELECT id FROM referrals WHERE referred_user_id = $1', [B.id]);
  assert.equal((await owner.post(`/api/admin/rewards/referrals/${r.id}/flag`, { flagged: true, note: 'Check this one' })).status, 200);
  const o = await buy(B, { payment_method: 'wallet' });
  await deliver(o.data.reference);
  assert.equal((await A.get('/api/rewards/referral')).data.referral.heldMinor, 10);
  assert.equal((await rewardRows(A.id)).length, 2, 'nothing paid while flagged');
  assert.equal((await owner.post(`/api/admin/rewards/referrals/${r.id}/flag`, { flagged: false, note: 'Looks fine' })).status, 200);
  assert.equal((await rewardRows(A.id)).at(-1).amt, 10);
  assert.ok((await sql(`SELECT 1 FROM audit_logs WHERE action = 'referral.unflag'`)).length);

  await rewards({ referral: { discount_min_referrals: 1, discount_bps: 200 } });
  assert.equal((await A.post('/api/rewards/referral/choice', { choice: 'discount' })).data.referral.discountActive, true);
  const q = await A.post('/api/checkout/quote', { product_id: product.id, recipient_phone: '0241234500' });
  assert.equal(q.data.quote.totalMinor, 980, '2% off');
  assert.deepEqual(q.data.quote.discounts, [{ label: 'Referral reward', minor: 20 }]);
  const before = (await rewardRows(A.id)).length;
  const o3 = await buy(B, { payment_method: 'wallet' });
  await deliver(o3.data.reference);
  assert.equal((await rewardRows(A.id)).length, before, 'no commission while the discount is chosen');
  await A.post('/api/rewards/referral/choice', { choice: 'commission' });
});

test('free store activation once referral sales reach the target from enough people', async () => {
  await rewards({ referral: { free_store_total_minor: 2500, free_store_min_buyers: 1 } });
  const fs = (await A.get('/api/rewards/referral')).data.referral.freeStore;
  assert.equal(fs.eligible, true, JSON.stringify(fs));
  const cur = (await owner.get('/api/admin/settings')).data.settings.agents;
  await owner.put('/api/admin/settings/agents', { ...cur, plan: 'one_time', fee_minor: 5000, auto_approve: true });
  const r = await A.post('/api/agent/apply', { store_name: 'Akosua Data', whatsapp: '0241112233', slug: 'akosua-data', pay_with: 'mobile_money' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.payment, null, 'no fee to pay');
  assert.equal(r.data.agent.status, 'active');
  assert.equal((await A.get('/api/rewards/referral')).data.referral.freeStore.used, true);
  await owner.put('/api/admin/settings/agents', { ...cur, plan: 'free', fee_minor: 0, auto_approve: true });
});

test('invite a friend: first-time buyers only, credit applied at the sharer\'s next checkout, store sale pays from agent profit', async () => {
  const sharer = new Client();
  const o = await buy(sharer, { recipient_phone: '0559990001' });
  await payOrder(o.data.reference); await deliver(o.data.reference);
  const inv = await sharer.get(`/api/orders/${o.data.reference}/invite?t=${o.data.accessToken}`);
  assert.equal(inv.data.invite.amountMinor, 100);
  const token = inv.data.invite.token;
  // A first-time guest buys through the link on Akosua's store (profit GHS 2.00 there).
  await A.put('/api/agent/prices', { items: [{ product_id: product.id, price_minor: 1000 }] });
  const f = await buy(new Client(), { recipient_phone: '0559990002', invite_token: token, store_slug: 'akosua-data' });
  assert.equal(f.status, 200, JSON.stringify(f.data));
  await payOrder(f.data.reference); await deliver(f.data.reference);
  const [ir] = await sql('SELECT * FROM invite_rewards WHERE sharer_phone = $1', ['0559990001']);
  assert.equal(Number(ir.amount_minor), 100);
  assert.equal(Number(ir.agent_covered_minor), 100, 'the agent store pays for its own new customer');
  const [ord] = await sql('SELECT agent_profit_minor::int AS p FROM orders WHERE reference = $1', [f.data.reference]);
  assert.equal(ord.p, 100);
  assert.equal((await sql(`SELECT amount_minor::int AS a FROM agent_ledger WHERE order_id = (SELECT id FROM orders WHERE reference = $1)`, [f.data.reference]))[0].a, 100);
  // The same buyer again, or someone who already bought before, earns nothing more.
  const again = await buy(new Client(), { recipient_phone: '0559990002', invite_token: token });
  await payOrder(again.data.reference); await deliver(again.data.reference);
  const old = await buy(new Client(), { recipient_phone: B.phone, invite_token: token });
  assert.equal(old.status, 200);
  assert.equal((await sql('SELECT count(*)::int AS n FROM invite_rewards')).at(0).n, 1);
  // The sharer (a guest) gets GHS 1.00 off automatically at the next checkout with that phone.
  const q = await new Client().post('/api/checkout/quote', { product_id: product.id, recipient_phone: '0559990001' });
  assert.deepEqual(q.data.quote.discounts, [{ label: 'Invite credit', minor: 100 }]);
  // The owner can say the credit does not apply to small orders: the 1000 order below gets no credit when the minimum is 2000.
  const rs = (await owner.get('/api/admin/settings')).data.settings.rewards;
  const putMin = (m) => owner.put('/api/admin/settings/rewards', { ...rs, invite: { ...rs.invite, min_order_minor: m } });
  assert.equal((await putMin(2000)).status, 200);
  const blocked = await new Client().post('/api/checkout/quote', { product_id: product.id, recipient_phone: '0559990001' });
  assert.equal(blocked.data.quote.totalMinor, 1000, 'below the minimum, no credit');
  assert.equal((await putMin(0)).status, 200);
  const next = await buy(new Client(), { recipient_phone: '0559990001' });
  assert.equal(next.data.totalMinor, 900);
  assert.equal((await sql('SELECT status FROM invite_rewards WHERE id = $1', [ir.id]))[0].status, 'reserved');
  await payOrder(next.data.reference); await deliver(next.data.reference);
  assert.equal((await sql('SELECT status FROM invite_rewards WHERE id = $1', [ir.id]))[0].status, 'used');
  assert.equal((await new Client().post('/api/checkout/quote', { product_id: product.id, recipient_phone: '0559990001' })).data.quote.totalMinor, 1000, 'used once');

  // Account version, and a store sale whose profit is small: the store pays only what it earned, the platform adds nothing.
  const acc = await customer('Inviter Account');
  await credit(acc, 3000);
  const ao = await buy(acc, { payment_method: 'wallet' });
  await deliver(ao.data.reference);
  const tok2 = (await acc.get(`/api/orders/${ao.data.reference}/invite`)).data.invite.token;
  await A.put('/api/agent/prices', { items: [{ product_id: product.id, price_minor: 850 }] }); // profit GHS 0.50
  const g = await buy(new Client(), { recipient_phone: '0559990003', invite_token: tok2, store_slug: 'akosua-data' });
  await payOrder(g.data.reference); await deliver(g.data.reference);
  const [ir2] = await sql('SELECT * FROM invite_rewards WHERE sharer_phone = $1', [acc.phone]);
  assert.equal(Number(ir2.agent_covered_minor), 50); assert.equal(Number(ir2.platform_covered_minor), 0); assert.equal(Number(ir2.amount_minor), 50);
  const aq = await acc.post('/api/checkout/quote', { product_id: product.id, recipient_phone: '0241234511' });
  assert.equal(aq.data.quote.totalMinor, 950, 'credit follows the account phone');
});

test('platform promo codes: network, minimum order, eligibility, limits, expiry and no stacking with store codes', async () => {
  const mk = (b) => owner.post('/api/admin/promos', { kind: 'percent', value: 1000, ...b });
  assert.equal((await mk({ code: 'MTN10', networks: ['MTN'], max_uses: 2, max_per_customer: 1 })).status, 201);
  assert.equal((await mk({ code: 'BIG', kind: 'fixed', value: 200, min_order_minor: 2000 })).status, 201);
  assert.equal((await mk({ code: 'LOYAL', min_delivered_orders: 2 })).status, 201);
  assert.equal((await mk({ code: 'GONE', expires_at: new Date(Date.now() - 1000).toISOString() })).status, 201);
  assert.equal((await mk({ code: 'MTN10' })).status, 409);
  const quote = (c, body) => c.post('/api/checkout/quote', { product_id: product.id, recipient_phone: '0241234599', ...body });
  const g = new Client();
  assert.equal((await quote(g, { promo_code: 'mtn10' })).data.quote.totalMinor, 900);
  assert.equal((await g.post('/api/checkout/quote', { product_id: at.id, promo_code: 'MTN10' })).status, 400, 'wrong network');
  assert.equal((await quote(g, { promo_code: 'BIG' })).status, 400, 'below minimum order');
  assert.equal((await quote(g, { promo_code: 'GONE' })).status, 400, 'expired');
  assert.equal((await quote(g, { promo_code: 'NOPE' })).status, 400, 'unknown');
  const newbie = await customer('New Buyer');
  assert.equal((await quote(newbie, { promo_code: 'LOYAL' })).status, 400, 'needs 2 delivered orders');
  assert.equal((await quote(B, { promo_code: 'LOYAL' })).status, 200, 'B has delivered orders');
  await credit(newbie, 5000);
  const o = await buy(newbie, { payment_method: 'wallet', promo_code: 'MTN10' });
  assert.equal(o.status, 200, JSON.stringify(o.data)); assert.equal(o.data.totalMinor, 900);
  assert.equal((await buy(newbie, { payment_method: 'wallet', promo_code: 'MTN10' })).status, 400, 'once per customer');
  await buy(new Client(), { promo_code: 'MTN10', email: 'other@example.com' });
  assert.equal((await buy(new Client(), { promo_code: 'MTN10', email: 'third@example.com' })).status, 400, 'total limit reached');
  // Store + platform codes do not stack unless the admin allows it.
  await A.post('/api/agent/promos', { code: 'AKO5', kind: 'fixed', value: 0.1 });
  await mk({ code: 'ALL5', value: 500 });
  const both = await quote(g, { store_slug: 'akosua-data', promo_codes: ['AKO5', 'ALL5'] });
  assert.equal(both.status, 409); assert.equal(both.data.error.code, 'promo_no_stacking');
  await rewards({ promos: { allow_stacking: true } });
  const ok = await quote(g, { store_slug: 'akosua-data', promo_codes: ['AKO5', 'ALL5'] });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.data.quote.discounts.map((d) => d.label), ['Store promo AKO5', 'Promo ALL5']);
  await rewards({ promos: { allow_stacking: false } });
});

test('claim a free promo: locked until enough delivered orders, then one personal single-use code', async () => {
  await rewards({ claim: { enabled: true, min_delivered_orders: 1, kind: 'fixed', value: 150 } });
  const c = await customer('Claimer');
  const s0 = (await c.get('/api/rewards/promos')).data.claim;
  assert.equal(s0.unlocked, false); assert.equal(s0.done, 0); assert.equal(s0.required, 1);
  assert.equal((await c.post('/api/rewards/claim')).status, 409);
  await credit(c, 3000);
  const o = await buy(c, { payment_method: 'wallet' }); await deliver(o.data.reference);
  const cl = (await c.post('/api/rewards/claim')).data.claim;
  assert.match(cl.claimed.code, /^FREE/);
  assert.equal((await c.post('/api/rewards/claim')).data.claim.claimed.code, cl.claimed.code, 'claims once');
  assert.equal((await new Client().post('/api/checkout/quote', { product_id: product.id, promo_code: cl.claimed.code })).status, 400, 'personal code');
  const o2 = await buy(c, { payment_method: 'wallet', promo_code: cl.claimed.code });
  assert.equal(o2.data.totalMinor, 850);
  assert.equal((await buy(c, { payment_method: 'wallet', promo_code: cl.claimed.code })).status, 400, 'single use');
});

test('spin & win: decided on the server, credited exactly once, daily budget cap, one spin per qualifying order', async () => {
  await rewards({ spin: { enabled: true, mode: 'per_order', min_order_minor: 500, max_per_day: 5, daily_budget_minor: 150,
    prizes: [{ id: 'c100', label: 'GHS 1.00 wallet credit', kind: 'wallet', value: 100, weight: 1 }, { id: 'none', label: 'Try again', kind: 'none', value: 0, weight: 0 }] } });
  const c = await customer('Spinner');
  assert.equal((await c.post('/api/rewards/spin')).status, 409, 'no qualifying order yet');
  await credit(c, 5000);
  const o1 = await buy(c, { payment_method: 'wallet' }); await deliver(o1.data.reference);
  const o2 = await buy(c, { payment_method: 'wallet' }); await deliver(o2.data.reference);
  assert.equal((await c.get('/api/rewards/spin')).data.spin.available, 2);
  const before = await wallet(c);
  const s1 = await c.post('/api/rewards/spin', { prize: 'c100', cheat: true });
  assert.equal(s1.status, 200, JSON.stringify(s1.data));
  assert.equal(s1.data.spin.prizeId, 'c100');
  assert.equal(await wallet(c), before + 100);
  const s2 = await c.post('/api/rewards/spin');
  assert.equal(s2.data.spin.prizeId, 'none', 'budget of GHS 1.50 reached: only non-cash prizes');
  assert.equal(await wallet(c), before + 100);
  assert.equal((await c.post('/api/rewards/spin')).status, 409, 'no spins left');
  assert.equal((await rewardRows(c.id)).length, 1, 'credited exactly once');
  const log = (await owner.get('/api/admin/rewards/spins')).data;
  assert.equal(log.today.spent, 100);
  assert.equal(log.spins[0].capped, true);
  await assert.rejects(sql(`UPDATE spins SET prize_id = 'c100'`), /immutable/);
});

test('customer leaderboard ranks weekly buyers with masked names and shows your rank', async () => {
  await rewards({ leaderboard: { enabled: true, metric: 'amount', reward_note: 'Top buyer gets GHS 10.00 credit' } });
  const lb = (await B.get('/api/rewards/leaderboard')).data;
  assert.equal(lb.enabled, true);
  assert.equal(lb.rewardNote, 'Top buyer gets GHS 10.00 credit');
  assert.equal(lb.top[0].rank, 1);
  for (let i = 1; i < lb.top.length; i++) assert.ok(lb.top[i - 1].amountMinor >= lb.top[i].amountMinor);
  assert.ok(lb.top.every((t) => !/\d{4}/.test(t.phone) && /^\S+( \S\.)?$/.test(t.name)), 'masked: ' + JSON.stringify(lb.top.slice(0, 3)));
  assert.equal(lb.you.name, 'Bright O.');
  await rewards({ leaderboard: { enabled: false } });
  assert.equal((await B.get('/api/rewards/leaderboard')).data.enabled, false);
});

test('join bonus: referrer wins the admin-chosen prize when someone signs up with their code, capped per day', async () => {
  const jb = (patch) => rewards({ referral: { join_bonus: { enabled: true, kind: 'wallet', amount_minor: 100, discount_bps: 2000, network: 'MTN', data_mb: 1024, valid_days: 30, max_per_day: 2, ...patch } } });
  const R = await customer('Referrer Joy');
  const code = (await R.get('/api/rewards/referral')).data.referral.code;
  await jb({});
  const before = await wallet(R);
  await customer('Friend One', { ref: code });
  assert.equal(await wallet(R), before + 100, 'GHS 1.00 credited');
  assert.equal((await sql(`SELECT * FROM notifications WHERE user_id = $1 AND type = 'referral_bonus'`, [R.id])).length, 1);
  await jb({ kind: 'percent_off', discount_bps: 2500 });
  await customer('Friend Two', { ref: code });
  const promo = (await sql(`SELECT value, max_uses, source FROM promo_codes WHERE personal_user_id = $1 AND source = 'referral'`, [R.id]))[0];
  assert.equal(promo.value, 2500); assert.equal(promo.max_uses, 1);
  await customer('Friend Three', { ref: code }); // over the daily cap of 2: linked, but no prize
  assert.equal((await sql(`SELECT * FROM notifications WHERE user_id = $1 AND type = 'referral_bonus'`, [R.id])).length, 2);
  assert.equal((await sql(`SELECT count(*)::int AS n FROM referrals WHERE referrer_user_id = $1`, [R.id]))[0].n, 3);
  const shown = (await R.get('/api/rewards/referral')).data.referral.joinBonus;
  assert.equal(shown.kind, 'percent_off');
  await jb({ enabled: false });
});

test('refer a friend, get 1GB free: only after the friend buys and it is delivered, once per friend, and the code really works', async () => {
  const jb = (patch) => rewards({ referral: { join_bonus: { enabled: true, kind: 'free_bundle', amount_minor: 100, discount_bps: 2000, network: 'MTN', data_mb: mb, valid_days: 30, max_per_day: 10, when: 'first_order', min_order_minor: 0, ...patch } } });
  const mb = Number((await sql(`SELECT data_mb FROM products WHERE id = $1`, [product.id]))[0].data_mb);
  const codes = (u) => u.get('/api/rewards/referral').then((x) => x.data.referral.freeData);
  await jb({});
  const R = await customer('Referrer Gig'); const code = (await R.get('/api/rewards/referral')).data.referral.code;
  const F = await customer('Friend Buyer', { ref: code });
  assert.equal((await codes(R)).length, 0, 'signing up alone wins nothing');
  await credit(F, 9000);
  const o1 = await buy(F, { payment_method: 'wallet' }); assert.equal((await codes(R)).length, 0, 'paying alone wins nothing');
  await deliver(o1.data.reference);
  let c = await codes(R); assert.equal(c.length, 1); assert.equal(c[0].state, 'ready');
  const o2 = await buy(F, { payment_method: 'wallet' }); await deliver(o2.data.reference);
  assert.equal((await codes(R)).length, 1, 'once per friend');
  const n = await sql(`SELECT body FROM notifications WHERE user_id = $1 AND type = 'referral_bonus'`, [R.id]); assert.equal(n.length, 1); assert.match(n[0].body, /Your friend bought data with your link/);
  const j = (await R.get('/api/rewards/referral')).data.referral.joinBonus; assert.equal(j.won, 1); assert.equal(j.when, 'first_order');
  // The friend's number has no orders of its own: the prize still works, with nothing to pay, and only once. It is not counted as a sale.
  const agentsSet = (await owner.get('/api/admin/settings')).data.settings?.agents ?? null; assert.ok(agentsSet !== undefined);
  assert.equal((await R.get('/api/free/available')).data.available.hasCodes, false, 'a won bundle is not offered to the public');
  const free = await R.post('/api/free/claim', { code: c[0].code, phone: '0241777888' }); assert.ok(free.status < 300, JSON.stringify(free.data));
  const row = (await sql('SELECT total_minor, status, recipient_phone FROM orders WHERE reference = $1', [free.data.claim.reference]))[0]; assert.equal(Number(row.total_minor), 1); assert.equal(row.recipient_phone, '0241777888'); assert.equal(row.status, 'paid');
  assert.ok((await R.post('/api/free/claim', { code: c[0].code, phone: '0241777999' })).status >= 400); assert.equal((await codes(R))[0].state, 'used');
  // Buying for the referrer's own number wins nothing.
  const G = await customer('Fake Friend', { ref: code }); await credit(G, 5000);
  const o3 = await buy(G, { payment_method: 'wallet', recipient_phone: R.phone }); await deliver(o3.data.reference); assert.equal((await codes(R)).length, 1);
  // The smallest order: a small first order waits, a bigger one wins.
  await jb({ min_order_minor: 999_999 }); const H = await customer('Friend Small', { ref: code }); await credit(H, 9000);
  const o4 = await buy(H, { payment_method: 'wallet' }); await deliver(o4.data.reference); assert.equal((await codes(R)).length, 1);
  await jb({}); const o5 = await buy(H, { payment_method: 'wallet' }); await deliver(o5.data.reference); assert.equal((await codes(R)).length, 2);
  assert.equal((await R.get('/api/public/config')).data.referralFreeMb, mb);
  await jb({ enabled: false });
});
