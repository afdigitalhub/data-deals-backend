// Stage 8: spin every N orders, "Claim a code" campaign codes, the floating claim button, agent control over resellers,
// team promo codes, and the reseller fee range with the platform / agent split.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, sql, Client, makeOwner, liveDataProduct, payOrder, checkout, newKey, mod } from './helpers.mjs';

let owner; let product; let n = 0;
before(async () => {
  await start();
  owner = await makeOwner();
  product = await liveDataProduct(owner, { name: '2GB', price_minor: 1000 });
  assert.equal((await owner.put('/api/admin/agent-pricing', { items: [{ product_id: product.id, price_minor: 800 }] })).status, 200);
  const s = (await owner.get('/api/admin/settings')).data.settings;
  await owner.put('/api/admin/settings/wallet', { ...s.wallet, enabled: true });
  await owner.put('/api/admin/settings/agents', { ...s.agents, enabled: true, auto_approve: true, plan: 'free' });
});
after(async () => { await stop(); });

const CASH = [{ id: 'c100', label: 'GHS 1.00 credit', kind: 'wallet', value: 100, weight: 1 }, { id: 'none', label: 'Try again', kind: 'none', value: 0, weight: 0 }];
async function setSpin(patch) {
  const r0 = (await owner.get('/api/admin/settings')).data.settings.rewards;
  const spin = { ...r0.spin, enabled: true, mode: 'per_order', min_order_minor: 500, max_per_day: 10, daily_budget_minor: 100000, prizes: CASH, ...patch };
  const r = await owner.put('/api/admin/settings/rewards', { ...r0, spin });
  assert.equal(r.status, 200, JSON.stringify(r.data));
}
async function setRewards(patch) {
  const r0 = (await owner.get('/api/admin/settings')).data.settings.rewards;
  const r = await owner.put('/api/admin/settings/rewards', { ...r0, ...patch });
  assert.equal(r.status, 200, JSON.stringify(r.data));
}
async function setAgents(patch) {
  const cur = (await owner.get('/api/admin/settings')).data.settings.agents;
  const r = await owner.put('/api/admin/settings/agents', { ...cur, ...patch });
  assert.equal(r.status, 200, JSON.stringify(r.data));
}
async function customer(name = 'Kwame Asante') {
  n++;
  const c = new Client();
  c.phone = `02477700${String(n).padStart(2, '0')}`;
  const r = await c.post('/api/auth/register', { full_name: name, email: `s8u${n}@example.com`, phone: c.phone, password: 'Kelewele24x' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  c.id = r.data.user.id;
  return c;
}
async function credit(c, amount) {
  assert.equal((await owner.post(`/api/admin/customers/${c.id}/wallet`, { amount_minor: amount, reason: 'Test credit for stage 8' })).status, 200);
}
async function agentStore(slug, extra = {}) {
  const c = await customer(`Agent ${slug}`);
  const r = await c.post('/api/agent/apply', { store_name: `Store ${slug}`, whatsapp: c.phone, slug, ...extra });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  if (r.data.agent.status === 'pending' && !extra.parent_slug) await owner.post(`/api/admin/agents/${r.data.agent.id}/status`, { action: 'approve', note: 'Looks good' });
  c.agentId = r.data.agent.id;
  return c;
}
async function deliver(ref) {
  await mod.jobs.drainJobs();
  const r = await owner.post(`/api/admin/orders/${ref}/record-delivery`, { note: 'Sent via the portal', confirm: true });
  assert.equal(r.status, 200, JSON.stringify(r.data));
}
async function guestPaid(phone, extra = {}) {
  const o = await checkout(new Client(), product, { recipient_phone: phone, ...extra });
  assert.equal(o.status < 300, true, JSON.stringify(o.data));
  await payOrder(o.data.reference);
  await mod.jobs.drainJobs();
  return { ref: o.data.reference, t: o.data.accessToken };
}
async function deliveredOrders(phone, count, extra = {}) {
  for (let i = 0; i < count; i++) { const o = await guestPaid(phone, extra); await deliver(o.ref); }
}
const spinGet = (ref, t) => new Client().get(`/api/orders/${ref}/spin?t=${t}`);
const spinPost = (ref, t) => new Client().post(`/api/orders/${ref}/spin?t=${t}`);
const ledger = (agentId) => sql(`SELECT type, amount_minor::int AS amt FROM agent_ledger WHERE agent_id = $1 ORDER BY id`, [agentId]);

// ---------------- 1. Spin every N delivered orders ----------------
test('guest by phone: one spin every 3 delivered orders, with progress; N=1 brings back "every order"', async () => {
  await setSpin({ customer_every: 3, agent_every: 10 });
  const phone = '0244800001';
  const a = await guestPaid(phone);
  let st = (await spinGet(a.ref, a.t)).data.spin;
  assert.equal(st.state, 'progress');
  assert.deepEqual(st.progress, { every: 3, have: 1, need: 2, role: 'customer' });
  const no = await spinPost(a.ref, a.t);
  assert.equal(no.status, 409);
  assert.match(no.data.error.message, /2 more orders to your next spin/);
  await deliver(a.ref);
  const b = await guestPaid(phone); await deliver(b.ref);
  const c = await guestPaid(phone);
  st = (await spinGet(c.ref, c.t)).data.spin;
  assert.equal(st.state, 'ready', JSON.stringify(st));
  assert.equal((await spinPost(c.ref, c.t)).status, 200);
  await deliver(c.ref);
  const d = await guestPaid(phone);
  st = (await spinGet(d.ref, d.t)).data.spin;
  assert.equal(st.state, 'progress');
  assert.equal(st.progress.need, 2, 'the next spin needs 3 more orders counted from the last one');
  assert.equal((await spinPost(a.ref, a.t)).status, 409, 'an older order cannot take a spin that is not earned');

  await setSpin({ customer_every: 1 });
  const e = await guestPaid('0244800002');
  assert.equal((await spinGet(e.ref, e.t)).data.spin.state, 'ready', 'N=1 is every qualifying order');
  // The minimum amount rule still applies.
  await setSpin({ customer_every: 1, min_order_minor: 2000 });
  const f = await guestPaid('0244800003');
  assert.equal((await spinGet(f.ref, f.t)).data.spin.reason, 'below_minimum');
  await setSpin({ customer_every: 1 });
});

test('signed-in customer: every 2 delivered orders; the daily max still applies', async () => {
  await setSpin({ customer_every: 2, max_per_day: 1 });
  const c = await customer('Spin Customer');
  const buy = async () => {
    const o = await checkout(c, product, { recipient_phone: '0244800010' });
    await payOrder(o.data.reference); await deliver(o.data.reference);
  };
  await buy();
  let st = (await c.get('/api/rewards/spin')).data;
  assert.equal(st.available ?? st.spin?.available, 0);
  const prog = st.progress ?? st.spin?.progress;
  assert.deepEqual(prog, { every: 2, have: 1, need: 1, role: 'customer' });
  await buy();
  st = (await c.get('/api/rewards/spin')).data;
  assert.equal(st.available ?? st.spin?.available, 1);
  assert.equal((await c.post('/api/rewards/spin')).status, 200);
  await buy(); await buy();
  st = (await c.get('/api/rewards/spin')).data;
  assert.equal(st.available ?? st.spin?.available, 0, 'earned another, but the daily max of 1 is reached');
  await setSpin({ customer_every: 1, max_per_day: 10 });
});

test('agent: one spin every N store orders (counted on the store, not their own buys)', async () => {
  await setSpin({ customer_every: 1, agent_every: 3 });
  const ag = await agentStore('spin-team');
  const sale = async () => {
    const o = await new Client().post('/api/checkout/orders', { idempotency_key: newKey(), product_id: product.id, network_code: 'MTN', recipient_phone: '0244800020', email: 'g@example.com', store_slug: 'spin-team' });
    assert.equal(o.status < 300, true, JSON.stringify(o.data));
    await payOrder(o.data.reference); await deliver(o.data.reference);
  };
  await sale(); await sale();
  let st = (await ag.get('/api/rewards/spin')).data;
  assert.deepEqual(st.progress ?? st.spin?.progress, { every: 3, have: 2, need: 1, role: 'agent' });
  await sale();
  st = (await ag.get('/api/rewards/spin')).data;
  assert.equal(st.available ?? st.spin?.available, 1);
  await setSpin({ customer_every: 1, agent_every: 1 });
});

// ---------------- 2. Claim a code ----------------
async function campaign(code, extra = {}) {
  const r = await owner.post('/api/admin/promos', { code, kind: 'fixed', value: 200, campaign: true, reward_kind: 'amount', min_delivered_orders: 0, min_delivered_agent: 0, ...extra });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.promo;
}
const claim = (code, phone, c = new Client()) => c.post('/api/claim', { code, phone });
const clearAttempts = () => sql('DELETE FROM claim_attempts');

test('claim rules: unknown number, N delivered orders, once per number, total limit, expiry; reward applies at the next checkout on any store', async () => {
  await clearAttempts();
  const p = await campaign('AIGXMAS', { min_delivered_orders: 2, max_claims: 2 });
  // Campaign codes cannot be typed at checkout; they must be claimed first.
  const direct = await new Client().post('/api/checkout/quote', { product_id: product.id, recipient_phone: '0244810001', promo_code: 'AIGXMAS' });
  assert.equal(direct.status >= 400, true);

  const unknown = await claim('AIGXMAS', '0244810009');
  assert.equal(unknown.status, 400);
  assert.equal(unknown.data.error.code, 'claim_unknown_number');

  await deliveredOrders('0244810001', 1);
  const few = await claim('aigxmas', '0244810001');
  assert.equal(few.status, 403);
  assert.equal(few.data.error.code, 'claim_needs_orders');
  assert.match(few.data.error.message, /needs 2 delivered orders\. You have 1\. 1 more to go/);

  await deliveredOrders('0244810001', 1);
  const ok = await claim(' aig-xmas ', '0244810001');
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.claim.reward, 'GHS 2.00 off your next bundle');
  assert.equal(ok.data.claim.phone, '024****001', 'phone is masked in the reply');
  const twice = await claim('AIGXMAS', '0244810001');
  assert.equal(twice.status, 409);
  assert.equal(twice.data.error.code, 'claim_already');

  // The reward comes off automatically at that number's next checkout, on an agent store too.
  await agentStore('claim-shop');
  const q = await new Client().post('/api/checkout/quote', { product_id: product.id, recipient_phone: '0244810001', store_slug: 'claim-shop' });
  assert.ok(q.data.quote.discounts?.some((d) => d.label === 'Code AIGXMAS' && d.minor === 200), JSON.stringify(q.data.quote));

  await deliveredOrders('0244810002', 2);
  assert.equal((await claim('AIGXMAS', '0244810002')).status, 200);
  await deliveredOrders('0244810003', 2);
  const full = await claim('AIGXMAS', '0244810003');
  assert.equal(full.status, 410);
  assert.equal(full.data.error.code, 'claim_full');

  const old = await campaign('OLDCODE');
  await sql(`UPDATE promo_codes SET expires_at = now() - interval '1 minute' WHERE id = $1`, [old.id]);
  const exp = await claim('OLDCODE', '0244810003');
  assert.equal(exp.status, 410);
  assert.equal(exp.data.error.code, 'claim_expired');

  // Percent and free-bundle rewards.
  await campaign('PCTOFF', { kind: 'percent', value: 2500, reward_kind: 'percent' });
  assert.equal((await claim('PCTOFF', '0244810003')).data.claim.reward, '25% off your next bundle');
  const qp = await new Client().post('/api/checkout/quote', { product_id: product.id, recipient_phone: '0244810003' });
  assert.ok(qp.data.quote.discounts?.some((d) => d.label === 'Code PCTOFF' && d.minor === 250), JSON.stringify(qp.data.quote));

  // Admin sees the claims per code.
  const list = (await owner.get(`/api/admin/promos/${p.id}/claims`)).data.claims;
  assert.equal(list.length, 2);
  const row = (await owner.get('/api/admin/promos')).data.promos.find((x) => x.code === 'AIGXMAS');
  assert.equal(row.claims, 2);
  assert.equal((await new Client().get(`/api/admin/promos/${p.id}/claims`)).status >= 401, true);
});

test('claim rules: customers vs agents have separate order counts and audiences', async () => {
  await clearAttempts();
  await campaign('AGENTSONLY', { audience: 'agents', min_delivered_agent: 2 });
  await campaign('CUSTONLY', { audience: 'customers', min_delivered_orders: 1 });
  const ag = await agentStore('claim-agent');
  const sale = async () => {
    const o = await new Client().post('/api/checkout/orders', { idempotency_key: newKey(), product_id: product.id, network_code: 'MTN', recipient_phone: '0244820001', email: 'g@example.com', store_slug: 'claim-agent' });
    await payOrder(o.data.reference); await deliver(o.data.reference);
  };
  await sale();
  const few = await claim('AGENTSONLY', ag.phone);
  assert.equal(few.data.error.code, 'claim_needs_orders');
  assert.match(few.data.error.message, /in your store/);
  await sale();
  assert.equal((await claim('AGENTSONLY', ag.phone)).status, 200);
  assert.equal((await claim('CUSTONLY', ag.phone)).data.error.code, 'claim_audience');
  assert.equal((await claim('AGENTSONLY', '0244820001')).data.error.code, 'claim_audience', 'a customer number cannot use an agents code');
  assert.equal((await claim('CUSTONLY', '0244820001')).status, 200);
});

test('claim lockout: 5 wrong codes per number (or address) in an hour locks it, even for a right code', async () => {
  await clearAttempts();
  await campaign('LOCKTEST');
  await deliveredOrders('0244830001', 1);
  for (let i = 0; i < 5; i++) {
    const r = await claim(`WRONG${i}`, '0244830001');
    assert.equal(r.data.error.code, 'claim_bad_code');
  }
  const locked = await claim('LOCKTEST', '0244830001');
  assert.equal(locked.status, 429);
  assert.equal(locked.data.error.code, 'claim_locked');
  assert.equal((await sql(`SELECT count(*)::int AS n FROM promo_claims WHERE phone = '0244830001'`))[0].n, 0);
  // An hour later it opens again.
  await sql(`UPDATE claim_attempts SET created_at = now() - interval '61 minutes'`);
  assert.equal((await claim('LOCKTEST', '0244830001')).status, 200);
  await clearAttempts();
});

// ---------------- 3. Floating button visibility ----------------
test('floating claim button: only with an open campaign; signed-in users only if they qualify or are close; admin switch', async () => {
  await clearAttempts();
  await sql(`UPDATE promo_codes SET active = false WHERE campaign`);
  const avail = async (c = new Client()) => (await c.get('/api/claim/available')).data.available;
  assert.equal((await avail()).show, false, 'nothing to claim');
  await campaign('SHOWME', { min_delivered_orders: 3 });
  assert.equal((await avail()).show, true, 'guests see it while a campaign is open');
  const far = await customer('Far Away');
  assert.deepEqual(await avail(far), { show: false, active: true, qualifies: false, close: false }, '0 of 3 orders is not close');
  await deliveredOrders(far.phone, 1);
  assert.deepEqual(await avail(far), { show: true, active: true, qualifies: false, close: true }, 'within 2 orders');
  await deliveredOrders(far.phone, 2);
  assert.equal((await avail(far)).qualifies, true);
  assert.equal((await claim('SHOWME', far.phone)).status, 200);
  assert.equal((await avail(far)).show, false, 'already claimed');
  await setRewards({ claim_button: { enabled: false } });
  assert.equal((await avail()).show, false, 'admin switched it off');
  await setRewards({ claim_button: { enabled: true } });
});

// ---------------- 4. Agent promo codes still work, and team codes for resellers ----------------
test('agent store codes still work beside claimed codes; team codes give resellers a discount out of the agent profit only', async () => {
  const lead = await agentStore('team-promo');
  assert.equal((await lead.post('/api/agent/promos', { code: 'STORE5', kind: 'percent', value: 5 })).status, 201);
  assert.equal((await lead.post('/api/agent/promos', { code: 'TEAM50P', kind: 'fixed', value: 0.5, audience: 'subagents' })).status, 201);
  const g = await new Client().post('/api/store/team-promo/promo', { code: 'STORE5', product_id: product.id });
  assert.equal(g.data.totalMinor, 950);
  assert.equal((await new Client().post('/api/store/team-promo/promo', { code: 'TEAM50P', product_id: product.id })).status, 400, 'team codes are not for customers');

  await setAgents({ sub_fee_min_minor: 1000, sub_fee_max_minor: 8000, sub_fee_platform_bps: 3000 });
  assert.equal((await lead.patch('/api/agent/recruitment', { recruit_fee_minor: 1000, recruit_plan: 'one_time', max_subagents: 5, auto_approve: true })).status, 200);
  assert.equal((await lead.put('/api/agent/sub-prices', { items: [{ product_id: product.id, price_minor: 900 }] })).status, 200);
  const sub = await customer('Team Sub');
  await credit(sub, 5000);
  const ap = await sub.post('/api/agent/apply', { store_name: 'Team Sub', whatsapp: sub.phone, slug: 'team-sub', parent_slug: 'team-promo', pay_with: 'wallet' });
  assert.equal(ap.status, 201, JSON.stringify(ap.data));
  assert.equal((await sub.post('/api/agent/promos', { code: 'NOPE1', kind: 'fixed', value: 1, audience: 'subagents' })).status, 403);
  // The reseller buys at their cost (9.00) with the team code: 0.50 off, taken from the lead's 1.00 team profit.
  const o = await sub.post('/api/checkout/orders', { idempotency_key: newKey(), product_id: product.id, network_code: 'MTN', recipient_phone: '0244840001', store_slug: 'team-sub', promo_code: 'TEAM50P', payment_method: 'wallet' });
  assert.equal(o.status, 200, JSON.stringify(o.data));
  assert.equal(o.data.totalMinor, 850);
  const [row] = await sql('SELECT agent_profit_minor::int AS ap, parent_profit_minor::int AS pp, discount_minor::int AS d FROM orders WHERE reference = $1', [o.data.reference]);
  assert.deepEqual(row, { ap: 0, pp: 50, d: 50 });
  // A customer number with a claimed code still gets the code on a store that has its own promo.
  await deliveredOrders('0244840002', 1);
  await campaign('BESIDE');
  assert.equal((await claim('BESIDE', '0244840002')).status, 200);
  const q = await new Client().post('/api/checkout/quote', { product_id: product.id, recipient_phone: '0244840002', store_slug: 'team-promo', promo_code: 'STORE5' });
  const labels = q.data.quote.discounts.map((d) => d.label);
  assert.ok(labels.includes('Store promo STORE5') && labels.includes('Code BESIDE'), JSON.stringify(labels));
});

// ---------------- 5 & 6. Reseller controls, fee range and split ----------------
test('reseller fee: inside the admin range only, split 30/70 into both ledgers exactly once; monthly option', async () => {
  await setAgents({ sub_fee_min_minor: 1000, sub_fee_max_minor: 8000, sub_fee_platform_bps: 3000 });
  const lead = await agentStore('fee-lead');
  const set = (fee, plan = 'one_time') => lead.patch('/api/agent/recruitment', { recruit_fee_minor: fee, recruit_plan: plan, max_subagents: 10, auto_approve: true });
  assert.equal((await set(0)).status, 400, 'free is not allowed while the minimum is GHS 10');
  assert.equal((await set(999)).status, 400);
  assert.equal((await set(8001)).status, 400);
  const ok = await set(2500);
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.data.split, { platformShare: 750, agentShare: 1750 });

  const sub = await customer('Fee Sub');
  await credit(sub, 10000);
  const ap = await sub.post('/api/agent/apply', { store_name: 'Fee Sub', whatsapp: sub.phone, slug: 'fee-sub', parent_slug: 'fee-lead', pay_with: 'wallet' });
  assert.equal(ap.status, 201, JSON.stringify(ap.data));
  assert.deepEqual(await ledger(lead.agentId), [{ type: 'sub_fee', amt: 1750 }]);
  const pl = await sql(`SELECT amount_minor::int AS amt FROM platform_ledger WHERE agent_id = $1`, [lead.agentId]);
  assert.deepEqual(pl, [{ amt: 750 }]);
  const fp = (await sql(`SELECT id, amount_minor::int AS a, agent_share_minor::int AS ag, platform_share_minor::int AS pf FROM agent_fee_payments WHERE agent_id = $1`, [ap.data.agent.id]))[0];
  assert.deepEqual([fp.a, fp.ag, fp.pf], [2500, 1750, 750]);
  // Replaying the same payment (a duplicate webhook) does not pay twice.
  const again = await mod.pool.pool.query(`INSERT INTO platform_ledger (type, amount_minor, fee_payment_id, agent_id) VALUES ('sub_fee_share', 750, $1, $2) ON CONFLICT DO NOTHING`, [fp.id, lead.agentId]);
  assert.equal(again.rowCount, 0);
  const view = (await lead.get('/api/agent/subagents')).data;
  assert.equal(view.subagents[0].myFeesMinor, 1750);
  assert.equal(view.fees[0].agent_share_minor, 1750);
  const adminView = (await owner.get('/api/admin/sub-fees')).data;
  assert.equal(Number(adminView.totals.platform_minor) >= 750, true);
  assert.ok(adminView.fees.some((f) => f.agent === 'Store fee-lead' && Number(f.platform_share_minor) === 750));

  // Admin can move the range; the agent's fee is kept inside it.
  await setAgents({ sub_fee_min_minor: 0, sub_fee_max_minor: 2000, sub_fee_platform_bps: 2000 });
  assert.equal((await new Client().get('/api/join/fee-lead')).data.team.feeMinor, 2000, 'clamped to the new maximum');
  assert.equal((await set(0)).status, 200, 'free is possible once the admin sets the minimum to 0');
  assert.equal((await owner.put('/api/admin/settings/agents', { ...(await owner.get('/api/admin/settings')).data.settings.agents, sub_fee_min_minor: 3000, sub_fee_max_minor: 2000 })).status, 400, 'max below min');

  // No monthly reseller fees: a stale page asking for 'monthly' is stored as one-time, and the fee is paid once with the 30/70 split.
  await setAgents({ sub_fee_min_minor: 1000, sub_fee_max_minor: 8000, sub_fee_platform_bps: 3000 });
  assert.equal((await set(1000, 'monthly')).status, 200);
  assert.equal((await sql('SELECT recruit_plan FROM agents WHERE id = $1', [lead.agentId]))[0].recruit_plan, 'one_time');
  const m = await customer('Monthly Sub');
  await credit(m, 10000);
  const mp = await m.post('/api/agent/apply', { store_name: 'Monthly Sub', whatsapp: m.phone, slug: 'monthly-sub', parent_slug: 'fee-lead', pay_with: 'wallet' });
  assert.equal(mp.status, 201, JSON.stringify(mp.data));
  assert.equal((await sql('SELECT plan, paid_until FROM agents WHERE id = $1', [mp.data.agent.id]))[0].plan, 'sub', 'a reseller never gets a monthly plan');
  const shares = await sql(`SELECT kind, agent_share_minor::int AS ag, platform_share_minor::int AS pf FROM agent_fee_payments WHERE agent_id = $1 ORDER BY id`, [mp.data.agent.id]);
  assert.deepEqual(shares.map((x) => [x.kind, x.ag, x.pf]), [['sub_registration', 700, 300]]);
  // The agent's 70% is part of the profit they can withdraw, and shows on the profit page as a joining fee.
  const prof = (await lead.get('/api/agent/profit')).data;
  assert.equal(prof.feesMinor >= 700, true);
  assert.equal(prof.history.some((h) => h.type === 'sub_fee' && h.amountMinor === 700), true);
});

test('reseller controls: suspend, block withdrawals (enforced), reset password (never exposed), remove; admin can override; all audited', async () => {
  await setAgents({ sub_fee_min_minor: 1000, sub_fee_max_minor: 8000, sub_fee_platform_bps: 3000, min_withdrawal_minor: 100 });
  const lead = await agentStore('ctl-lead');
  assert.equal((await lead.patch('/api/agent/recruitment', { recruit_fee_minor: 1000, recruit_plan: 'one_time', max_subagents: 10, auto_approve: true })).status, 200);
  const sub = await customer('Ctl Sub');
  await credit(sub, 5000);
  const ap = await sub.post('/api/agent/apply', { store_name: 'Ctl Sub', whatsapp: sub.phone, slug: 'ctl-sub', parent_slug: 'ctl-lead', pay_with: 'wallet' });
  const id = ap.data.agent.id;
  const act = (a, c = lead) => c.post(`/api/agent/subagents/${id}/${a}`);
  // Give the reseller some earnings.
  const o = await new Client().post('/api/checkout/orders', { idempotency_key: newKey(), product_id: product.id, network_code: 'MTN', recipient_phone: '0244850001', email: 'g@example.com', store_slug: 'ctl-sub' });
  await payOrder(o.data.reference); await deliver(o.data.reference);
  assert.equal((await sql('SELECT COALESCE(sum(amount_minor),0)::int AS b FROM agent_ledger WHERE agent_id = $1', [id]))[0].b > 0, true);

  // Search and stats.
  const found = (await lead.get('/api/agent/subagents?q=ctl')).data.subagents;
  assert.equal(found.length, 1);
  assert.equal(found[0].salesMinor, 1000);
  assert.equal((await lead.get('/api/agent/subagents?q=zzzz')).data.subagents.length, 0);

  // Suspend: the store pauses.
  const storeState = async () => (await new Client().get('/api/store/ctl-sub')).data.store.closedReason;
  assert.equal((await act('pause')).status, 200);
  assert.equal(await storeState(), 'paused');
  assert.equal((await act('restore')).status, 200);
  assert.equal(await storeState(), null);

  // Block withdrawals: enforced on the request.
  assert.equal((await sub.post('/api/agent/withdraw-pin', { password: 'Kelewele24x', pin: '135790' })).status, 200);
  const wd = { amount_minor: 100, network: 'MTN', number: '0244850002', name: 'Ctl Sub', pin: '135790' };
  assert.equal((await act('block_withdrawals')).status, 200);
  const blocked = await sub.post('/api/agent/withdrawals', wd);
  assert.equal(blocked.status, 403);
  assert.equal(blocked.data.error.code, 'withdrawals_blocked');
  // The admin can override.
  assert.equal((await owner.post(`/api/admin/agents/${id}/controls`, { action: 'unblock_withdrawals', note: 'Checked with the agent' })).status, 200);
  assert.equal((await sub.post('/api/agent/withdrawals', wd)).status, 201);

  // Reset password: nothing secret comes back to the agent.
  const rs = await act('reset_password');
  assert.equal(rs.status, 200);
  assert.deepEqual(Object.keys(rs.data).sort(), ['ok', 'sent']);
  assert.ok(!/token|password|reset-password/i.test(JSON.stringify(rs.data).replace('"sent"', '')));

  // Another agent cannot touch this reseller.
  const other = await agentStore('ctl-other');
  assert.equal((await act('pause', other)).status, 404);

  // Remove: the store closes, history stays, earnings stay payable.
  assert.equal((await act('remove')).status, 200);
  assert.equal(await storeState(), 'paused');
  assert.equal((await sql('SELECT count(*)::int AS n FROM orders WHERE agent_id = $1', [id]))[0].n, 1, 'order history is kept');
  assert.equal((await sub.post('/api/agent/withdrawals', { ...wd, amount_minor: 100 })).status, 201, 'earnings remain payable');
  assert.equal((await lead.get('/api/agent/subagents')).data.subagents[0].status, 'removed');
  assert.equal((await act('restore')).status, 409, 'a removed reseller cannot be restored by the agent');
  assert.equal((await owner.post(`/api/admin/agents/${id}/controls`, { action: 'reinstate', note: 'Brought back by the owner' })).status, 200);
  assert.equal(await storeState(), null);

  const actions = (await sql(`SELECT action FROM audit_logs WHERE entity_type = 'agent' AND entity_id = $1 ORDER BY id`, [String(id)])).map((r) => r.action);
  for (const a of ['subagent.pause', 'subagent.restore', 'subagent.block_withdrawals', 'agent.unblock_withdrawals', 'subagent.reset_password', 'subagent.remove', 'agent.reinstate']) assert.ok(actions.includes(a), `${a} in ${actions}`);
});
