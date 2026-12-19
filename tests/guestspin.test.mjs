// Stage 6: Spin & win after payment, for guests and account holders, on the main site and on agent stores.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, sql, Client, makeOwner, liveDataProduct, payOrder, checkout, newKey, mod } from './helpers.mjs';

const security = await import('../dist/server/http/security.js');
let owner; let product; let n = 0;
before(async () => {
  await start();
  owner = await makeOwner();
  product = await liveDataProduct(owner, { name: '2GB', price_minor: 1000 });
  const s = (await owner.get('/api/admin/settings')).data.settings;
  await owner.put('/api/admin/settings/wallet', { ...s.wallet, enabled: true });
  await owner.put('/api/admin/settings/agents', { ...s.agents, enabled: true, auto_approve: true, plan: 'free' });
});
after(async () => { delete process.env.RATE_LIMITS; await stop(); });

async function setSpin(patch, prizes) {
  const r0 = (await owner.get('/api/admin/settings')).data.settings.rewards;
  const spin = { ...r0.spin, enabled: true, mode: 'per_order', min_order_minor: 500, max_per_day: 10, daily_budget_minor: 100000, ...patch };
  if (prizes) spin.prizes = prizes;
  const r = await owner.put('/api/admin/settings/rewards', { ...r0, spin });
  assert.equal(r.status, 200, JSON.stringify(r.data));
}
const CASH = [{ id: 'c100', label: 'GHS 1.00 credit', kind: 'wallet', value: 100, weight: 1 }, { id: 'none', label: 'Try again', kind: 'none', value: 0, weight: 0 }];
const PCT = [{ id: 'p10', label: '10% off', kind: 'percent_off', value: 1000, weight: 1 }, { id: 'none', label: 'Try again', kind: 'none', value: 0, weight: 0 }];

async function customer() {
  n++;
  const c = new Client();
  const r = await c.post('/api/auth/register', { full_name: `Spin Buyer ${n}`, email: `spin${n}@example.com`, phone: `02599900${String(n).padStart(2, '0')}`, password: 'Kelewele24x' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  c.id = r.data.user.id;
  return c;
}
async function agentStore(slug) {
  const c = await customer();
  const r = await c.post('/api/agent/apply', { store_name: `Store ${slug}`, whatsapp: '0241112233', slug });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  if (r.data.agent.status === 'pending') await owner.post(`/api/admin/agents/${r.data.agent.id}/status`, { action: 'approve', note: 'Looks good' });
  c.agentId = r.data.agent.id;
  return c;
}
async function guestPaid(phone, extra = {}) {
  const o = await checkout(new Client(), product, { recipient_phone: phone, ...extra });
  assert.equal(o.status < 300, true, JSON.stringify(o.data));
  await payOrder(o.data.reference);
  await mod.jobs.drainJobs();
  return { ref: o.data.reference, t: o.data.accessToken };
}
const spinGet = (ref, t, c = new Client()) => c.get(`/api/orders/${ref}/spin${t ? `?t=${t}` : ''}`);
const spinPost = (ref, t, c = new Client()) => c.post(`/api/orders/${ref}/spin${t ? `?t=${t}` : ''}`);

test('guest spins once per paid order, only with the receipt token; the cash prize is a credit on the phone used at the next checkout on another store', async () => {
  await setSpin({}, CASH);
  const unpaid = await checkout(new Client(), product, { recipient_phone: '0244100001' });
  assert.equal((await spinGet(unpaid.data.reference, unpaid.data.accessToken)).data.spin.reason, 'not_paid');
  const { ref, t } = await guestPaid('0244100001');
  assert.equal((await spinGet(ref, t)).data.spin.state, 'ready');
  assert.equal((await spinPost(ref)).status, 404, 'no token, no spin');
  assert.equal((await spinPost(ref, 'not-the-token')).status, 404);
  assert.equal((await spinPost(ref, null, owner)).status, 404, 'staff cannot spin for a buyer');
  const won = await spinPost(ref, t);
  assert.equal(won.status, 200, JSON.stringify(won.data));
  assert.deepEqual([won.data.result.kind, won.data.result.guest, won.data.result.creditMinor], ['wallet', true, 100]);
  const again = await spinPost(ref, t);
  assert.equal(again.status, 409);
  assert.equal((await spinGet(ref, t)).data.spin.state, 'spun');
  const credits = await sql(`SELECT phone, amount_minor::int AS amt, status FROM phone_credits`);
  assert.deepEqual(credits, [{ phone: '0244100001', amt: 100, status: 'available' }]);
  assert.equal((await sql(`SELECT count(*)::int AS n FROM spins WHERE order_id = (SELECT id FROM orders WHERE reference = $1)`, [ref]))[0].n, 1);

  // Next checkout with that number on an agent store: the credit comes off automatically.
  await agentStore('spin-shop');
  const q = await new Client().post('/api/checkout/quote', { product_id: product.id, recipient_phone: '0244100001', store_slug: 'spin-shop' });
  assert.ok(q.data.quote.discounts?.some((d) => d.label === 'Spin & win credit' && d.minor === 100), JSON.stringify(q.data));
  const next = await new Client().post('/api/checkout/orders', { idempotency_key: newKey(), product_id: product.id, network_code: 'MTN', recipient_phone: '0244100001', email: 'g@example.com', store_slug: 'spin-shop' });
  const o2 = (await sql(`SELECT total_minor::int AS total, phone_credit_minor::int AS credit FROM orders WHERE reference = $1`, [next.data.reference]))[0];
  assert.equal(o2.credit, 100);
  assert.equal((await sql(`SELECT status FROM phone_credits`))[0].status, 'reserved');
  await payOrder(next.data.reference); await mod.jobs.drainJobs();
  await owner.post(`/api/admin/orders/${next.data.reference}/record-delivery`, { note: 'Sent via the portal', confirm: true });
  assert.equal((await sql(`SELECT status FROM phone_credits`))[0].status, 'used');
  const third = await new Client().post('/api/checkout/quote', { product_id: product.id, recipient_phone: '0244100001' });
  assert.ok(!third.data.quote.discounts?.some((d) => d.label === 'Spin & win credit'), 'used only once');
});

test('percent prize for a guest is a one-time code tied to that phone', async () => {
  await setSpin({}, PCT);
  const { ref, t } = await guestPaid('0244100002');
  const r = (await spinPost(ref, t)).data.result;
  assert.match(r.code, /^SPIN[A-Z0-9]{6}$/);
  const other = await new Client().post('/api/checkout/quote', { product_id: product.id, recipient_phone: '0244100099', promo_code: r.code });
  assert.equal(other.status, 400);
  const mine = await new Client().post('/api/checkout/quote', { product_id: product.id, recipient_phone: '0244100002', promo_code: r.code });
  assert.equal(mine.status, 200, JSON.stringify(mine.data));
  assert.equal(mine.data.quote.totalMinor, 900);
});

test('daily budget cap: once reached only free prizes come up', async () => {
  await setSpin({ daily_budget_minor: 0 }, CASH);
  const { ref, t } = await guestPaid('0244100003');
  const r = (await spinPost(ref, t)).data.result;
  assert.equal(r.kind, 'none');
  assert.equal((await sql(`SELECT capped FROM spins WHERE order_id = (SELECT id FROM orders WHERE reference = $1)`, [ref]))[0].capped, true);
  assert.equal((await sql(`SELECT count(*)::int AS n FROM phone_credits WHERE phone = '0244100003'`))[0].n, 0);
});

test('store prizes: platform pays by default; with the switch on, the store owner pays up to that sale profit; agents can switch spins off', async () => {
  const agent = await agentStore('pay-shop');
  const storeOrder = async (phone) => {
    const o = await new Client().post('/api/checkout/orders', { idempotency_key: newKey(), product_id: product.id, network_code: 'MTN', recipient_phone: phone, email: 'g@example.com', store_slug: 'pay-shop' });
    await payOrder(o.data.reference); await mod.jobs.drainJobs();
    return { ref: o.data.reference, t: o.data.accessToken };
  };
  const spinRow = (ref) => sql(`SELECT cost_minor::int AS cost, agent_covered_minor::int AS agent, charge_method FROM spins WHERE order_id = (SELECT id FROM orders WHERE reference = $1)`, [ref]).then((r) => r[0]);
  const profit = (ref) => sql(`SELECT agent_profit_minor::int AS p FROM orders WHERE reference = $1`, [ref]).then((r) => r[0].p);

  await setSpin({ charge_store: false }, CASH);
  const a = await storeOrder('0244100010');
  const p0 = await profit(a.ref);
  await spinPost(a.ref, a.t);
  assert.deepEqual(await spinRow(a.ref), { cost: 100, agent: 0, charge_method: null });
  assert.equal(await profit(a.ref), p0);

  await setSpin({ charge_store: true }, CASH);
  const b = await storeOrder('0244100011');
  const pb = await profit(b.ref);
  assert.ok(pb > 0 && pb < 100, `profit ${pb}`);
  await spinPost(b.ref, b.t);
  assert.deepEqual(await spinRow(b.ref), { cost: 100 - pb, agent: pb, charge_method: 'profit' });
  assert.equal(await profit(b.ref), 0, 'never below zero; the platform covers the rest');

  // Already delivered: charged on the earnings ledger instead.
  const c = await storeOrder('0244100012');
  await owner.post(`/api/admin/orders/${c.ref}/record-delivery`, { note: 'Sent via the portal', confirm: true });
  const pc = await profit(c.ref);
  await spinPost(c.ref, c.t);
  assert.deepEqual(await spinRow(c.ref), { cost: 100 - pc, agent: pc, charge_method: 'ledger' });
  assert.equal((await sql(`SELECT amount_minor::int AS a FROM agent_ledger WHERE type = 'spin_charge' AND agent_id = $1`, [agent.agentId]))[0].a, -pc);

  // The store owner switches spins off for their store.
  const st = (await agent.get('/api/agent/programme')).data.agent;
  assert.equal((await agent.patch('/api/agent/store', { store_name: 'Store pay-shop', whatsapp: '0241112233', store_open: true, spin_enabled: false })).status, 200, JSON.stringify(st));
  const d = await storeOrder('0244100013');
  assert.equal((await spinGet(d.ref, d.t)).data.spin.reason, 'store_off');
  assert.equal((await spinPost(d.ref, d.t)).status, 409);
});

test('refunds void the unused prize and give back the store charge; failed orders have no spin', async () => {
  await setSpin({ charge_store: false }, CASH);
  const { ref, t } = await guestPaid('0244100020');
  await spinPost(ref, t);
  assert.equal(await sql(`SELECT status FROM phone_credits WHERE phone = '0244100020'`).then((r) => r[0].status), 'available');
  assert.equal((await owner.post(`/api/admin/orders/${ref}/mark-failed`, { reason: 'Network rejected it' })).status, 200);
  const rf = await owner.post(`/api/admin/orders/${ref}/refund`, { reason: 'Could not deliver this order' });
  assert.equal(rf.status, 200, JSON.stringify(rf.data));
  await mod.jobs.drainJobs();
  const st = (await sql(`SELECT status FROM orders WHERE reference = $1`, [ref]))[0].status;
  assert.ok(['refunded', 'refund_pending'].includes(st));
  assert.equal(await sql(`SELECT status FROM phone_credits WHERE phone = '0244100020'`).then((r) => r[0].status), 'void');

  const f = await guestPaid('0244100021');
  await owner.post(`/api/admin/orders/${f.ref}/mark-failed`, { reason: 'Network rejected it' });
  assert.equal((await spinGet(f.ref, f.t)).data.spin.reason, 'order_failed');
  assert.equal((await spinPost(f.ref, f.t)).status, 409);
});

test('logged-in buyers get the wallet prize from the same card, without a second spin for that order', async () => {
  await setSpin({}, CASH);
  const c = await customer();
  await owner.post(`/api/admin/customers/${c.id}/wallet`, { amount_minor: 2000, reason: 'Test wallet credit' });
  const o = await c.post('/api/checkout/orders', { idempotency_key: newKey(), product_id: product.id, network_code: 'MTN', recipient_phone: '0244100030', payment_method: 'wallet' });
  await mod.jobs.drainJobs();
  const r = await c.post(`/api/orders/${o.data.reference}/spin`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.result.guest, false);
  assert.equal(r.data.balanceMinor, 2000 - 1000 + 100);
  await owner.post(`/api/admin/orders/${o.data.reference}/record-delivery`, { note: 'Sent via the portal', confirm: true });
  assert.equal((await c.get('/api/rewards/spin')).data.spin.available, 0, 'the delivered order already used its spin');
});

test('spin attempts are rate limited', async () => {
  await setSpin({}, CASH);
  const { ref, t } = await guestPaid('0244100040');
  process.env.RATE_LIMITS = 'on'; security.resetRateLimits();
  try {
    const x = new Client();
    for (let i = 0; i < 10; i++) assert.notEqual((await spinPost(ref, t, x)).status, 429);
    assert.equal((await spinPost(ref, t, x)).status, 429);
  } finally { delete process.env.RATE_LIMITS; security.resetRateLimits(); }
});
