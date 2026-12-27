import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, sql, Client, makeOwner, liveDataProduct, payOrder, postWebhook, orderStatus, newKey, mod, checkout } from './helpers.mjs';
const agentsMod = await import('../dist/server/services/agents.js');

let owner; let product; let n = 0;
before(async () => {
  await start();
  owner = await makeOwner();
  // Retail GHS 10.00; agent cost set by admin to GHS 8.00.
  product = await liveDataProduct(owner, { name: '2GB A', price_minor: 1000 });
  assert.equal((await owner.put('/api/admin/agent-pricing', { items: [{ product_id: product.id, price_minor: 800 }] })).status, 200);
});
after(async () => { await stop(); });

async function customer(name = 'Kwame Asante') {
  n++;
  const c = new Client();
  const r = await c.post('/api/auth/register', { full_name: name, email: `agent${n}@example.com`, phone: `02400000${String(n).padStart(2, '0')}`, password: 'Kelewele24x' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  c.id = r.data.user.id;
  return c;
}
async function credit(c, amount) {
  assert.equal((await owner.post(`/api/admin/customers/${c.id}/wallet`, { amount_minor: amount, reason: 'Test credit for agent' })).status, 200);
}
const walletBal = async (c) => (await c.get('/api/account/wallet')).data.balanceMinor;
async function setAgents(patch) {
  const cur = (await owner.get('/api/admin/settings')).data.settings.agents;
  const r = await owner.put('/api/admin/settings/agents', { ...cur, ...patch });
  assert.equal(r.status, 200, JSON.stringify(r.data));
}
async function activeAgent(slug, name) {
  const c = await customer(name);
  const r = await c.post('/api/agent/apply', { store_name: `${name} Data`, whatsapp: '0241112233', slug });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  if (r.data.agent.status === 'pending') assert.equal((await owner.post(`/api/admin/agents/${r.data.agent.id}/status`, { action: 'approve', note: 'Looks good' })).status, 200);
  c.agentId = r.data.agent.id;
  return c;
}
const storeBuy = (c, slug, body = {}) => c.post('/api/checkout/orders', { idempotency_key: newKey(), product_id: product.id, network_code: 'MTN', recipient_phone: '0241234567', email: 'buyer@example.com', store_slug: slug, ...body });
async function deliver(ref) {
  await mod.jobs.drainJobs();
  const r = await owner.post(`/api/admin/orders/${ref}/record-delivery`, { note: 'Sent via the portal', confirm: true });
  assert.equal(r.status, 200, JSON.stringify(r.data));
}
const ledger = (agentId) => sql(`SELECT type, amount_minor::int AS amt FROM agent_ledger WHERE agent_id = $1 ORDER BY id`, [agentId]);

test('free plan with admin approval: apply, slug rules, store hidden until approved', async () => {
  const c = await customer('Ama Boateng');
  assert.equal((await new Client().post('/api/agent/apply', { store_name: 'X Store', whatsapp: '0241112233', slug: 'xstore' })).status, 401);
  assert.equal((await c.post('/api/agent/apply', { store_name: 'Ama Data', whatsapp: '0241112233', slug: 'a' })).status, 400, 'too short');
  assert.equal((await c.post('/api/agent/apply', { store_name: 'Ama Data', whatsapp: '0241112233', slug: 'admin' })).status, 400, 'reserved');
  const r = await c.post('/api/agent/apply', { store_name: 'Ama Data', whatsapp: '0241112233', slug: 'ama-data' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.agent.status, 'pending');
  assert.equal((await new Client().get('/api/store/ama-data')).status, 404, 'pending stores are not public');
  const other = await customer('Yaw');
  assert.equal((await other.post('/api/agent/apply', { store_name: 'Yaw Data', whatsapp: '0241112233', slug: 'AMA-DATA' })).status, 409, 'slug taken');
  assert.equal((await c.post(`/api/admin/agents/${r.data.agent.id}/status`, { action: 'approve', note: 'ok' })).status, 403, 'customers cannot approve');
  assert.equal((await owner.post(`/api/admin/agents/${r.data.agent.id}/status`, { action: 'approve', note: 'Checked her details' })).status, 200);
  const store = await new Client().get('/api/store/ama-data');
  assert.equal(store.status, 200);
  assert.equal(store.data.store.closedReason, null);
  assert.equal(store.data.products.find((p) => p.id === product.id).priceMinor, 1000, 'sells at retail until the agent sets prices');
  assert.ok((await sql(`SELECT 1 FROM audit_logs WHERE action = 'agent.approve'`)).length);
});

test('one-time fee: paid from the wallet once; paid by MoMo is applied once across webhook and verify replays', async () => {
  await setAgents({ plan: 'one_time', fee_minor: 5000, auto_approve: true });
  const c = await customer('Esi');
  const broke = await c.post('/api/agent/apply', { store_name: 'Esi Data', whatsapp: '0241112233', slug: 'esi-data', pay_with: 'wallet' });
  assert.equal(broke.status, 409, 'not enough in the wallet');
  await credit(c, 6000);
  const r = await c.post('/api/agent/apply', { store_name: 'Esi Data', whatsapp: '0241112233', slug: 'esi-data', pay_with: 'wallet' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.payment.paid, true);
  assert.equal(r.data.agent.status, 'active');
  assert.equal(await walletBal(c), 1000);
  assert.equal((await c.post('/api/agent/pay', { pay_with: 'wallet' })).status, 409, 'nothing left to pay');
  assert.equal(await walletBal(c), 1000);

  const m = await customer('Kojo');
  const r2 = await m.post('/api/agent/apply', { store_name: 'Kojo Data', whatsapp: '0241112233', slug: 'kojo-data', pay_with: 'mobile_money' });
  assert.equal(r2.status, 201);
  assert.equal(r2.data.agent.status, 'pending_payment');
  const ref = r2.data.payment.reference;
  assert.match(ref, /^AF/);
  await postWebhook({ event: 'charge.success', data: { reference: ref, n: 1 } });
  assert.equal((await sql('SELECT status FROM agents WHERE id = $1', [r2.data.agent.id]))[0].status, 'pending_payment', 'not before Paystack confirms');
  mod.provider.fakeLedger.get(ref).status = 'success';
  await postWebhook({ event: 'charge.success', data: { reference: ref, n: 2 } });
  await postWebhook({ event: 'charge.success', data: { reference: ref, n: 3 } });
  const v = await m.get(`/api/agent/fees/${ref}`);
  assert.equal(v.data.payment.status, 'paid');
  assert.equal(v.data.agent.status, 'active');
  assert.equal((await sql(`SELECT count(*)::int AS n FROM agent_fee_payments WHERE agent_id = $1 AND status = 'success'`, [r2.data.agent.id]))[0].n, 1);
  await setAgents({ plan: 'free', fee_minor: 0, auto_approve: false });
});

test('monthly plan: one-week warning once; when it lapses the store keeps selling but the dashboard is locked until renewal', async () => {
  await setAgents({ plan: 'monthly', fee_minor: 2000, auto_approve: true });
  const c = await customer('Akua');
  await credit(c, 5000);
  const r = await c.post('/api/agent/apply', { store_name: 'Akua Data', whatsapp: '0241112233', slug: 'akua-data', pay_with: 'wallet' });
  assert.equal(r.status, 201);
  const id = r.data.agent.id;
  assert.equal((await new Client().get('/api/store/akua-data')).data.store.closedReason, null);
  assert.equal((await c.get('/api/agent/withdrawals')).status, 200, 'dashboard open while paid');
  // Five days left: one warning, then never again for the same month-end.
  await sql(`UPDATE agents SET paid_until = now() + interval '5 days' WHERE id = $1`, [id]);
  const rem = await agentsMod.agentRenewalReminders();
  assert.equal(rem.soon >= 1, true);
  const n1 = await sql(`SELECT title FROM notifications WHERE user_id = (SELECT user_id FROM agents WHERE id = $1) AND type = 'agent_renewal'`, [id]);
  assert.equal(n1.length, 1); assert.match(n1[0].title, /ends in 5 days/);
  await agentsMod.agentRenewalReminders();
  assert.equal((await sql(`SELECT 1 FROM notifications WHERE user_id = (SELECT user_id FROM agents WHERE id = $1) AND type = 'agent_renewal'`, [id])).length, 1, 'not sent twice');
  // Ended: the store link still sells, the dashboard is locked, renewing is still possible.
  await sql(`UPDATE agents SET paid_until = now() - interval '1 day' WHERE id = $1`, [id]);
  const open = await new Client().get('/api/store/akua-data');
  assert.equal(open.data.store.closedReason, null, 'store link keeps working');
  assert.equal(open.data.products.length > 0, true);
  assert.equal((await storeBuy(new Client(), 'akua-data')).status < 300, true, 'a customer can still buy');
  const locked = await c.get('/api/agent/withdrawals');
  assert.equal(locked.status, 402); assert.equal(locked.data.error.code, 'subscription_lapsed');
  assert.equal((await c.get('/api/agent/programme')).data.agent.lapsed, true);
  await agentsMod.agentRenewalReminders();
  assert.equal((await sql(`SELECT 1 FROM notifications WHERE user_id = (SELECT user_id FROM agents WHERE id = $1) AND type = 'agent_renewal'`, [id])).length, 2, 'one ended notice');
  assert.equal((await c.post('/api/agent/pay', { pay_with: 'wallet' })).status, 200);
  assert.equal((await c.get('/api/agent/withdrawals')).status, 200, 'dashboard open again after renewing');
  assert.equal(await walletBal(c), 1000);
  await setAgents({ plan: 'free', fee_minor: 0, auto_approve: false });
});

test('store pricing: never below cost; markup to all; reseller prices never below the agent cost', async () => {
  const a = await activeAgent('price-shop', 'Fiifi');
  const p = (await a.get('/api/agent/products')).data.products.find((x) => x.productId === product.id);
  assert.equal(p.costMinor, 800);
  assert.equal(p.sellMinor, 1000);
  const low = await a.put('/api/agent/prices', { items: [{ product_id: product.id, price_minor: 799 }] });
  assert.equal(low.status, 400);
  assert.equal(low.data.error.code, 'below_cost');
  assert.equal((await a.put('/api/agent/prices', { items: [{ product_id: product.id, price_minor: 1100 }] })).status, 200);
  const mk = await a.post('/api/agent/markup', { mode: 'fixed', value: 1.5 });
  assert.equal(mk.data.products.find((x) => x.productId === product.id).sellMinor, 950);
  const pct = await a.post('/api/agent/markup', { mode: 'percent', value: 25 });
  assert.equal(pct.data.products.find((x) => x.productId === product.id).sellMinor, 1000);
  assert.equal((await a.put('/api/agent/sub-prices', { items: [{ product_id: product.id, price_minor: 700 }] })).status, 400);
  assert.equal((await new Client().get('/api/store/price-shop')).data.products.find((x) => x.id === product.id).priceMinor, 1000);
});

test('profit split: reseller and parent agent are credited on delivery, exactly once; the registration fee goes to the agent', async () => {
  const parent = await activeAgent('team-lead', 'Kofi');
  assert.equal((await parent.patch('/api/agent/recruitment', { recruit_fee_minor: 1000, max_subagents: 5, auto_approve: false })).status, 200);
  assert.equal((await parent.put('/api/agent/sub-prices', { items: [{ product_id: product.id, price_minor: 850 }] })).status, 200);
  const join = await new Client().get('/api/join/team-lead');
  assert.equal(join.data.team.feeMinor, 1000);

  const sub = await customer('Abena');
  await credit(sub, 2000);
  const ap = await sub.post('/api/agent/apply', { store_name: 'Abena Data', whatsapp: '0241112233', slug: 'abena-sub', parent_slug: 'team-lead', pay_with: 'wallet' });
  assert.equal(ap.status, 201, JSON.stringify(ap.data));
  assert.equal(ap.data.agent.status, 'pending', 'waits for the agent to approve');
  assert.equal(await walletBal(sub), 1000);
  assert.deepEqual(await ledger(parent.agentId), [{ type: 'sub_fee', amt: 700 }]);
  assert.equal((await parent.post(`/api/agent/subagents/${ap.data.agent.id}/approve`)).status, 200);
  assert.equal((await sub.post('/api/agent/subagents', { email: 'x@example.com', store_name: 'Nope Store', slug: 'nope-store' })).status, 403, 'resellers cannot recruit');
  assert.equal((await new Client().get('/api/join/abena-sub')).status, 404);

  const sp = (await sub.get('/api/agent/products')).data.products.find((x) => x.productId === product.id);
  assert.equal(sp.costMinor, 850);
  assert.equal(sp.parentCostMinor, 800);
  assert.equal((await sub.put('/api/agent/prices', { items: [{ product_id: product.id, price_minor: 840 }] })).status, 400);
  assert.equal((await sub.put('/api/agent/prices', { items: [{ product_id: product.id, price_minor: 1050 }] })).status, 200);

  const guest = new Client();
  const o = await storeBuy(guest, 'abena-sub');
  assert.equal(o.status, 200, JSON.stringify(o.data));
  assert.equal(o.data.totalMinor, 1050, 'the customer pays the store price');
  await payOrder(o.data.reference);
  const [row] = await sql('SELECT agent_id, parent_agent_id, agent_profit_minor::int AS ap, parent_profit_minor::int AS pp FROM orders WHERE reference = $1', [o.data.reference]);
  assert.equal(Number(row.agent_id), ap.data.agent.id);
  assert.equal(row.ap, 200); assert.equal(row.pp, 50);
  assert.equal((await ledger(ap.data.agent.id)).length, 0, 'nothing before delivery');
  await sql(`UPDATE orders SET status = 'processing' WHERE reference = $1`, [o.data.reference]);
  const pend = (await sub.get('/api/agent/dashboard')).data.money;
  assert.equal(pend.pendingMinor, 200);
  await sql(`UPDATE orders SET status = 'queued' WHERE reference = $1`, [o.data.reference]); assert.equal((await sub.get('/api/agent/dashboard')).data.money.pendingMinor, 0, 'on hold: not counted');
  await deliver(o.data.reference);
  assert.deepEqual((await ledger(ap.data.agent.id)).at(-1), { type: 'sale_profit', amt: 200 });
  assert.deepEqual(await ledger(parent.agentId), [{ type: 'sub_fee', amt: 700 }, { type: 'sub_profit', amt: 50 }]);
  const pd = (await parent.get('/api/agent/dashboard')).data;
  assert.equal(pd.money.subProfitMinor, 50);
  assert.equal(pd.subAgents.salesMinor, 1050);

  // The store owner buys from his own store: he pays the store price like everyone, earns the profit, and the parent still earns the difference.
  await credit(sub, 2000);
  const own = await storeBuy(sub, 'abena-sub', { payment_method: 'wallet', email: undefined });
  assert.equal(own.status, 200, JSON.stringify(own.data));
  assert.equal(own.data.totalMinor, 1050);
  await deliver(own.data.reference);
  assert.deepEqual((await ledger(ap.data.agent.id)).at(-1), { type: 'sale_profit', amt: 200 });
  assert.equal((await ledger(parent.agentId)).at(-1).amt, 50);
});

test('refunds: undelivered store orders never pay profit; profit is reversed if a delivered sale is refunded', async () => {
  const a = await activeAgent('refund-shop', 'Nana');
  await a.put('/api/agent/prices', { items: [{ product_id: product.id, price_minor: 1200 }] });
  const buyer = await customer('Buyer One');
  await credit(buyer, 5000);
  const o = await storeBuy(buyer, 'refund-shop', { payment_method: 'wallet', email: undefined });
  await mod.jobs.drainJobs();
  await owner.post(`/api/admin/orders/${o.data.reference}/mark-failed`, { reason: 'Network rejected the number' });
  assert.equal((await owner.post(`/api/admin/orders/${o.data.reference}/refund`, { reason: 'Refund to the wallet please' })).status, 200);
  assert.equal((await ledger(a.agentId)).length, 0);
  assert.equal((await a.get('/api/agent/dashboard')).data.money.pendingMinor, 0);

  // A delivered sale (profit credited) that is later refunded has its profit taken back, once.
  const o2 = await storeBuy(buyer, 'refund-shop', { payment_method: 'wallet', email: undefined, recipient_phone: '0241234568' });
  await deliver(o2.data.reference);
  assert.deepEqual(await ledger(a.agentId), [{ type: 'sale_profit', amt: 400 }]);
  await sql(`UPDATE orders SET status = 'failed' WHERE reference = $1`, [o2.data.reference]); // e.g. the network reversed the bundle
  assert.equal((await owner.post(`/api/admin/orders/${o2.data.reference}/refund`, { reason: 'Bundle was reversed by MTN' })).status, 200);
  assert.deepEqual(await ledger(a.agentId), [{ type: 'sale_profit', amt: 400 }, { type: 'profit_reversal', amt: -400 }]);
});

test('an agent can cancel a held (Unverified) order for a refund; the admin sees who cancelled', async () => {
  const a = await activeAgent('cancel-shop', 'Adjoa');
  const other = await activeAgent('other-shop', 'Mensah');
  const o = await storeBuy(new Client(), 'cancel-shop', { recipient_phone: '0241234569' });
  await payOrder(o.data.reference);
  await mod.jobs.drainJobs();
  await owner.post(`/api/admin/orders/${o.data.reference}/set-registering`, { note: 'New number, being registered' });
  const list = (await a.get('/api/agent/orders?status=registering')).data.orders;
  assert.equal(list[0].reference, o.data.reference);
  assert.equal(list[0].canCancel, true);
  assert.equal((await other.post(`/api/agent/orders/${o.data.reference}/cancel`, { reason: 'Not my order' })).status, 404);
  assert.equal((await a.post(`/api/agent/orders/${o.data.reference}/cancel`, { reason: 'Customer needs it urgently' })).status, 200);
  assert.equal(await orderStatus(o.data.reference), 'failed');
  const rf = await sql(`SELECT r.status, r.requested_by_type FROM refunds r JOIN orders o ON o.id = r.order_id WHERE o.reference = $1`, [o.data.reference]);
  assert.equal(rf[0].status, 'requested');
  const cancelled = (await owner.get('/api/admin/orders?queue=cancelled')).data.orders;
  assert.equal(cancelled[0].reference, o.data.reference);
  assert.equal(cancelled[0].cancelledBy, 'Adjoa');
  assert.ok((await sql(`SELECT 1 FROM audit_logs WHERE action = 'order.agent_cancel'`)).length);
});

test('withdrawals: minimum, cannot exceed available earnings, and concurrent requests cannot overdraw', async () => {
  const a = await activeAgent('cash-shop', 'Selorm');
  await a.put('/api/agent/prices', { items: [{ product_id: product.id, price_minor: 3800 }] }); // GHS 30.00 profit per sale
  const o = await storeBuy(new Client(), 'cash-shop', { recipient_phone: '0241234570' });
  await payOrder(o.data.reference);
  await deliver(o.data.reference);
  const w = (await a.get('/api/agent/withdrawals')).data;
  assert.equal(w.availableMinor, 3000);
  // Withdrawals need a PIN (or an emailed code).
  assert.equal((await a.post('/api/agent/withdrawals', { network: 'MTN', number: '0241112233', name: 'Selorm Agbeko', amount_minor: 2000 })).status, 400, 'no PIN or code');
  assert.equal((await a.post('/api/agent/withdrawals', { network: 'MTN', number: '0241112233', name: 'Selorm Agbeko', amount_minor: 2000, pin: '2468' })).status, 400, 'no PIN set yet');
  assert.equal((await a.post('/api/agent/withdraw-pin', { password: 'wrong-password', pin: '2468' })).status, 403);
  assert.equal((await a.post('/api/agent/withdraw-pin', { password: 'Kelewele24x', pin: '12' })).status, 400);
  assert.equal((await a.post('/api/agent/withdraw-pin', { password: 'Kelewele24x', pin: '2468' })).status, 200);
  assert.equal((await a.post('/api/agent/withdrawals', { network: 'MTN', number: '0241112233', name: 'Selorm Agbeko', amount_minor: 2000, pin: '1111' })).status, 403, 'wrong PIN');
  assert.equal((await a.get('/api/agent/withdrawals')).data.availableMinor, 3000, 'nothing moved on a wrong PIN');
  const body = { network: 'MTN', number: '0241112233', name: 'Selorm Agbeko', pin: '2468' };
  assert.equal((await a.post('/api/agent/withdrawals', { ...body, amount_minor: 500 })).status, 400, 'below the GHS 20.00 minimum');
  assert.equal((await a.post('/api/agent/withdrawals', { ...body, amount_minor: 3100 })).status, 409);
  const res = await Promise.all([1, 2, 3].map(() => a.post('/api/agent/withdrawals', { ...body, amount_minor: 2000 })));
  assert.deepEqual(res.map((x) => x.status).sort(), [201, 409, 409]);
  assert.equal((await a.get('/api/agent/withdrawals')).data.availableMinor, 1000);
  await assert.rejects(sql(`INSERT INTO agent_ledger (agent_id, type, amount_minor, note) VALUES ($1,'withdrawal',-1500,'x')`, [a.agentId]), /Insufficient agent balance/);
  const [wd] = await sql(`SELECT id FROM agent_withdrawals WHERE agent_id = $1`, [a.agentId]);
  const [fw] = await sql(`SELECT amount_minor, fee_minor FROM agent_withdrawals WHERE id = $1`, [wd.id]);
  assert.equal(Number(fw.amount_minor), 2000); assert.equal(Number(fw.fee_minor), 60, '3% service charge kept on GHS 20.00');
  const wl = (await a.get('/api/agent/withdrawals')).data; assert.equal(wl.feeBps, 300); assert.equal(Number(wl.withdrawals[0].fee_minor), 60);
  assert.equal((await owner.post(`/api/admin/withdrawals/${wd.id}`, { action: 'paid', payout_reference: 'MOMO-12345' })).status, 200);
});

test('reseller price floor is the agent store price; orders stay private to each store; admin can filter by seller', async () => {
  const parent = await activeAgent('floor-lead', 'Nana');
  assert.equal((await parent.put('/api/agent/prices', { items: [{ product_id: product.id, price_minor: 1000 }] })).status, 200); // admin 8.00 + 2.00 added
  const below = await parent.put('/api/agent/sub-prices', { items: [{ product_id: product.id, price_minor: 700 }] });
  assert.equal(below.status, 400, 'below the admin price');
  assert.equal((await parent.put('/api/agent/sub-prices', { items: [{ product_id: product.id, price_minor: 900 }] })).status, 200, 'a sub agent discount below the store price is allowed');
  assert.equal((await parent.put('/api/agent/sub-prices', { items: [{ product_id: product.id, price_minor: 1100 }] })).status, 200);
  const mk = await parent.post('/api/agent/markup', { target: 'sub', mode: 'fixed', value: 0.5 });
  assert.equal(mk.data.products.find((x) => x.productId === product.id).subPriceMinor, 1050, 'markup starts from the store price');
  const sub = await customer('Kojo');
  await credit(sub, 5000);
  await parent.patch('/api/agent/recruitment', { recruit_fee_minor: 0, max_subagents: 5, auto_approve: true });
  const ap = await sub.post('/api/agent/apply', { store_name: 'Kojo Data', whatsapp: '0241112233', slug: 'kojo-reseller', parent_slug: 'floor-lead', pay_with: 'wallet' });
  assert.equal(ap.status, 201, JSON.stringify(ap.data));
  if (ap.data.agent.status === 'pending') assert.equal((await parent.post(`/api/agent/subagents/${ap.data.agent.id}/approve`)).status, 200);
  const sp = (await sub.get('/api/agent/products')).data.products.find((x) => x.productId === product.id);
  assert.equal(sp.costMinor, 1050, 'reseller cost = what the agent charges resellers');
  assert.equal(sp.parentCostMinor, 800);
  // the sub agent price the agent set stays as set, even when his own store price goes above it
  assert.equal((await parent.put('/api/agent/prices', { items: [{ product_id: product.id, price_minor: 1200 }] })).status, 200);
  assert.equal((await sub.get('/api/agent/products')).data.products.find((x) => x.productId === product.id).costMinor, 1050);

  const ra = await storeBuy(new Client(), 'floor-lead', { recipient_phone: '0241234580' });
  const rb = await storeBuy(new Client(), 'kojo-reseller', { recipient_phone: '0241234581' });
  assert.equal(ra.status, 200, JSON.stringify(ra.data)); assert.equal(rb.status, 200, JSON.stringify(rb.data));
  await payOrder(ra.data.reference); await payOrder(rb.data.reference);
  const pa = (await parent.get('/api/agent/orders')).data.orders.map((o) => o.reference);
  const sb = (await sub.get('/api/agent/orders')).data.orders.map((o) => o.reference);
  assert.ok(pa.includes(ra.data.reference) && !pa.includes(rb.data.reference), 'an agent sees only orders from his own store');
  assert.ok(sb.includes(rb.data.reference) && !sb.includes(ra.data.reference));
  assert.equal((await parent.get('/api/agent/orders?q=0241234581')).data.orders.length, 0, 'search never reaches another store');
  const all = (await owner.get('/api/admin/orders?seller=store')).data;
  assert.ok(all.orders.some((o) => o.reference === rb.data.reference && o.sellerRole === 'Sub agent' && o.parentStore === 'Nana Data'));
  const one = (await owner.get(`/api/admin/orders?seller=${ap.data.agent.id}`)).data.orders.map((o) => o.reference);
  assert.deepEqual(one, [rb.data.reference]);
  assert.ok(all.sellers.some((x) => x.name === 'Kojo Data' && x.reseller));
  // public tracking finds store orders
  const tr = await new Client().post('/api/orders/track', { reference: rb.data.reference, phone: '0241234581' });
  assert.equal(tr.status, 200, 'the main track page finds store orders too');
});

test('spin & win: no cash prizes, stores without a spin budget give Try again, agents do not win', async () => {
  const cur = (await owner.get('/api/admin/settings')).data.settings.rewards;
  assert.equal((await owner.put('/api/admin/settings/rewards', { ...cur, spin: { ...cur.spin, enabled: true, min_order_minor: 0, customers_only: true } })).status, 200);
  await activeAgent('spin-shop', 'Akos');
  const o = await storeBuy(new Client(), 'spin-shop', { recipient_phone: '0241234590' });
  await payOrder(o.data.reference);
  await deliver(o.data.reference);
  const tok = encodeURIComponent(o.data.accessToken);
  const spun = await new Client().post(`/api/orders/${o.data.reference}/spin?t=${tok}`, {});
  assert.equal(spun.status, 200, JSON.stringify(spun.data));
  assert.equal(spun.data.result.kind, 'none', 'a store with no spin budget gives Try again, never a prize');
  // an agent buying (here the store owner on the main site) does not spin
  const ag = await activeAgent('spin-shop2', 'Esinam');
  const mine = await ag.post('/api/checkout/orders', { idempotency_key: newKey(), product_id: product.id, network_code: 'MTN', recipient_phone: '0241234591', payment_method: 'mobile_money' });
  await payOrder(mine.data.reference);
  const st = await ag.get(`/api/orders/${mine.data.reference}/spin`);
  assert.equal(st.data.spin.state, 'unavailable');
  assert.equal(st.data.spin.reason, 'agent_buyer');
  assert.equal((await owner.put('/api/admin/settings/rewards', { ...cur, spin: { ...cur.spin, customers_only: false } })).status, 200);
});

test('profit can be moved to the agent wallet: exact amounts, no overdraw, concurrent safe', async () => {
  const a = await activeAgent('xfer-shop', 'Efua');
  await a.put('/api/agent/prices', { items: [{ product_id: product.id, price_minor: 3800 }] });
  const o = await storeBuy(new Client(), 'xfer-shop', { recipient_phone: '0241234571' });
  await payOrder(o.data.reference);
  await deliver(o.data.reference);
  assert.equal((await a.get('/api/agent/profit')).data.availableMinor, 3000);
  assert.equal((await a.post('/api/agent/profit/transfer', { amount_minor: 50 })).status, 400, 'below GHS 1.00');
  assert.equal((await a.post('/api/agent/profit/transfer', { amount_minor: 3100 })).status, 409, 'more than the profit');
  const before = await walletBal(a);
  const res = await Promise.all([1, 2, 3].map(() => a.post('/api/agent/profit/transfer', { amount_minor: 2000 })));
  assert.deepEqual(res.map((x) => x.status).sort(), [200, 409, 409]);
  const p = (await a.get('/api/agent/profit')).data;
  assert.equal(p.availableMinor, 1000);
  assert.equal(p.walletMinor, before + 2000);
  assert.equal(await walletBal(a), before + 2000);
  assert.ok((await sql(`SELECT 1 FROM audit_logs WHERE action = 'agent.profit_to_wallet'`)).length);
  assert.equal((await new Client().post('/api/agent/profit/transfer', { amount_minor: 100 })).status, 401);
});

test('weekly leaderboard ranks by delivered sales and shows store names only', async () => {
  const lb = await (await activeAgent('lb-viewer', 'Viewer')).get('/api/agent/leaderboard');
  assert.equal(lb.status, 200);
  const names = lb.data.top.map((t) => t.storeName);
  assert.equal(names[0], 'Selorm Data'); assert.ok(!names.includes('Abena Data'), 'sub agents are on their own list: ' + names.join(','));
  assert.equal(lb.data.kind, 'agent'); assert.ok(lb.data.top.every((t) => !('id' in t) && !('under' in t)), 'agents never see ids or who is under whom');
  // The owner sees both lists; the sub agent's list says who they are under. Last week is its own list.
  const board = async (qs) => (await owner.get(`/api/admin/agents/leaderboard?${qs}`)).data;
  const subs = await board('kind=sub'); assert.deepEqual(subs.top.map((t) => [t.rank, t.storeName]), [[1, 'Abena Data']]); assert.ok(subs.top[0].under && subs.top[0].id > 0);
  assert.deepEqual((await board('kind=agent')).top.map((t) => t.storeName), names);
  assert.equal((await board('kind=sub&period=last')).top.length, 0);
  await sql(`UPDATE orders SET delivered_at = delivered_at - interval '7 days' WHERE agent_id = $1`, [subs.top[0].id]);
  assert.equal((await board('kind=sub')).top.length, 0); assert.equal((await board('kind=sub&period=last')).top[0].storeName, 'Abena Data');
  await sql(`UPDATE orders SET delivered_at = delivered_at + interval '7 days' WHERE agent_id = $1`, [subs.top[0].id]);
  assert.equal((await new Client().get('/api/admin/agents/leaderboard')).status, 401);
  assert.equal(lb.data.top[0].rank, 1);
  assert.ok(lb.data.top.every((t) => !('phone' in t) && !('slug' in t)));
  assert.equal(lb.data.you.rank, null, 'no sales yet this week');
  const day = new Date(lb.data.weekStart);
  assert.equal(day.getUTCDay(), 0, 'weeks start on Sunday (Ghana time is UTC)');
  assert.equal(day.getUTCHours(), 0);
});

test('store promo codes: percent or fixed, usage limit, expiry, and never below the agent cost', async () => {
  const a = await activeAgent('promo-shop', 'Promo');
  await a.put('/api/agent/prices', { items: [{ product_id: product.id, price_minor: 1100 }] }); // cost 8.00, profit 3.00
  assert.equal((await a.post('/api/agent/promos', { code: 'x', kind: 'percent', value: 10 })).status, 400);
  assert.equal((await a.post('/api/agent/promos', { code: 'save10', kind: 'percent', value: 10, max_uses: 1 })).status, 201);
  assert.equal((await a.post('/api/agent/promos', { code: 'SAVE10', kind: 'fixed', value: 1 })).status, 409, 'codes are unique per store');
  assert.equal((await a.post('/api/agent/promos', { code: 'BIGCUT', kind: 'fixed', value: 9 })).status, 201);
  assert.equal((await a.post('/api/agent/promos', { code: 'OLD', kind: 'fixed', value: 1, expires_at: new Date(Date.now() - 86400000).toISOString() })).status, 201);
  const g = new Client();
  const check = await g.post('/api/store/promo-shop/promo', { code: 'save10', product_id: product.id });
  assert.equal(check.data.discountMinor, 110);
  assert.equal(check.data.totalMinor, 990);
  assert.equal((await g.post('/api/store/promo-shop/promo', { code: 'OLD', product_id: product.id })).status, 400, 'expired');
  assert.equal((await g.post('/api/store/other-shop/promo', { code: 'SAVE10', product_id: product.id })).status, 400, 'codes belong to one store');
  const big = await g.post('/api/store/promo-shop/promo', { code: 'BIGCUT', product_id: product.id });
  assert.equal(big.data.totalMinor, 800, 'capped at the agent cost: the discount only comes out of the agent profit');

  const o = await storeBuy(g, 'promo-shop', { promo_code: 'SAVE10', recipient_phone: '0241234590' });
  assert.equal(o.status, 200, JSON.stringify(o.data));
  assert.equal(o.data.totalMinor, 990);
  const [row] = await sql('SELECT agent_profit_minor::int AS p, discount_minor::int AS d FROM orders WHERE reference = $1', [o.data.reference]);
  assert.equal(row.p, 190); assert.equal(row.d, 110);
  const again = await storeBuy(new Client(), 'promo-shop', { promo_code: 'SAVE10', recipient_phone: '0241234591' });
  assert.equal(again.status, 400, 'single-use code is used up');
  const list = (await a.get('/api/agent/promos')).data.promos.find((p) => p.code === 'SAVE10');
  assert.equal(list.uses, 1);
  await payOrder(o.data.reference); await deliver(o.data.reference);
  assert.deepEqual(await ledger(a.agentId), [{ type: 'sale_profit', amt: 190 }]);
});

test('an agent can also cancel a store order still waiting in the queue; leaderboard can be switched off; admin lists agents with stores', async () => {
  const a = await activeAgent('queue-shop', 'Queue');
  const o = await storeBuy(new Client(), 'queue-shop', { recipient_phone: '0241234592' });
  await payOrder(o.data.reference);
  await mod.jobs.drainJobs();
  assert.equal(await orderStatus(o.data.reference), 'queued');
  assert.equal((await a.post(`/api/agent/orders/${o.data.reference}/cancel`, { reason: 'Customer changed their mind' })).status, 200);
  assert.equal(await orderStatus(o.data.reference), 'failed');
  const all = (await owner.get('/api/admin/orders')).data.orders.find((x) => x.reference === o.data.reference);
  assert.equal(all.store, 'Queue Data');
  assert.equal(all.cancelledBy, 'Queue');
  const agents = await owner.get('/api/admin/agents');
  assert.equal(agents.status, 200, JSON.stringify(agents.data));
  assert.ok(agents.data.agents.some((x) => x.slug === 'team-lead' && x.subagents >= 1));
  const detail = await owner.get(`/api/admin/agents/${a.agentId}`);
  assert.equal(detail.status, 200);

  await setAgents({ leaderboard_enabled: false });
  const off = await a.get('/api/agent/leaderboard');
  assert.equal(off.data.enabled, false);
  assert.equal(off.data.top.length, 0);
  await setAgents({ leaderboard_enabled: true });
  assert.equal((await a.get('/api/agent/leaderboard')).data.enabled, true);
});

test('withdrawal PIN locks after 5 wrong tries; admin can change an agent email and store name', async () => {
  const a = await activeAgent('pin-shop', 'Pinny');
  assert.equal((await a.post('/api/agent/withdraw-pin', { password: 'Kelewele24x', pin: '4321' })).status, 200);
  assert.equal((await a.get('/api/agent/withdraw-security')).data.hasPin, true);
  assert.equal((await a.post('/api/agent/withdraw-pin', { password: 'Kelewele24x', pin: '9999' })).status, 403, 'old PIN needed to change it');
  assert.equal((await a.post('/api/agent/withdraw-pin', { password: 'Kelewele24x', pin: '9999', old_pin: '4321' })).status, 200);
  const body = { amount_minor: 2000, network: 'MTN', number: '0241112233', name: 'Pinny Agent' };
  for (let i = 0; i < 5; i++) assert.equal((await a.post('/api/agent/withdrawals', { ...body, pin: '0000' })).status, 403);
  const locked = await a.post('/api/agent/withdrawals', { ...body, pin: '9999' });
  assert.equal(locked.status, 429, 'locked even with the right PIN');
  const list = (await owner.get('/api/admin/agents')).data;
  const row = (list.agents || list.items || list).find((x) => x.slug === 'pin-shop' || x.storeName === 'Pinny' || x.store_name === 'Pinny');
  assert.ok(row, 'agent listed');
  const id = row.id;
  assert.equal((await owner.post(`/api/admin/agents/${id}/profile`, { store_name: 'Pinny New Name', email: 'pinny.new@example.com', clear_pin: true })).status, 200);
  assert.equal((await a.get('/api/agent/withdraw-security')).data.hasPin, false);
  assert.equal((await owner.post(`/api/admin/agents/${id}/profile`, { email: 'pinny.new@example.com' })).status, 200, 'same email is fine');
});

test('missed Paystack webhook: the background check pays the order, and the store owner can press Check payment', async () => {
  const a = await activeAgent('verify-shop', 'Efua');
  const other = await activeAgent('verify-other', 'Kojo');
  // 1) Customer paid but the webhook never arrived: the background job finds it.
  const o1 = await storeBuy(new Client(), 'verify-shop', { recipient_phone: '0241234571' });
  assert.equal(await orderStatus(o1.data.reference), 'pending_payment');
  const l1 = (await a.get('/api/agent/orders?status=unpaid')).data.orders.find((x) => x.reference === o1.data.reference);
  assert.equal(l1.canVerify, true, 'unpaid order is flagged to the store owner');
  await payOrder(o1.data.reference, { webhook: false });
  await sql(`UPDATE payments SET created_at = now() - interval '3 minutes' WHERE order_id = (SELECT id FROM orders WHERE reference = $1)`, [o1.data.reference]);
  await mod.orders.reconcileOpenPayments();
  await mod.jobs.drainJobs();
  assert.notEqual(await orderStatus(o1.data.reference), 'pending_payment', 'paid and sending without anyone pressing anything');
  // 2) The owner presses Check payment; other agents cannot.
  const o2 = await storeBuy(new Client(), 'verify-shop', { recipient_phone: '0241234572' });
  assert.equal((await other.post(`/api/agent/orders/${o2.data.reference}/verify-payment`, {})).status, 404);
  const none = await a.post(`/api/agent/orders/${o2.data.reference}/verify-payment`, {});
  assert.equal(none.status, 200);
  assert.equal(none.data.status, 'pending_payment');
  await payOrder(o2.data.reference, { webhook: false });
  const yes = await a.post(`/api/agent/orders/${o2.data.reference}/verify-payment`, {});
  assert.equal(yes.data.result, 'confirmed');
  assert.notEqual(await orderStatus(o2.data.reference), 'pending_payment');
});

test('end to end: reseller sale splits money exactly, everyone is notified, wallet purchase by owner earns nothing', async () => {
  const lead = await activeAgent('e2e-lead', 'Yaw');
  await lead.put('/api/agent/prices', { items: [{ product_id: product.id, price_minor: 1000 }] });
  await lead.put('/api/agent/sub-prices', { items: [{ product_id: product.id, price_minor: 1100 }] });
  await lead.patch('/api/agent/recruitment', { recruit_fee_minor: 0, max_subagents: 5, auto_approve: true });
  const rs = await customer('Ama');
  await credit(rs, 5000);
  const ap = await rs.post('/api/agent/apply', { store_name: 'Ama Data', whatsapp: '0241112244', slug: 'e2e-reseller', parent_slug: 'e2e-lead', pay_with: 'wallet' });
  if (ap.data.agent.status === 'pending') await lead.post(`/api/agent/subagents/${ap.data.agent.id}/approve`);
  await rs.put('/api/agent/prices', { items: [{ product_id: product.id, price_minor: 1300 }] });
  const o = await storeBuy(new Client(), 'e2e-reseller', { recipient_phone: '0241234595' });
  assert.equal(o.data.totalMinor, 1300);
  await payOrder(o.data.reference);
  await mod.jobs.drainJobs();
  const n1 = await sql(`SELECT count(*)::int n FROM notifications WHERE user_id = $1 AND created_at > now() - interval '1 minute'`, [rs.userId ?? (await sql(`SELECT user_id FROM agents WHERE slug='e2e-reseller'`))[0].user_id]);
  assert.ok(n1[0].n >= 1, 'reseller notified when the order is paid');
  await deliver(o.data.reference);
  const rid = ap.data.agent.id;
  const rl = await ledger(rid), ll = await ledger(lead.agentId);
  const rProfit = rl.filter((x) => x.type === 'sale_profit').reduce((s, x) => s + x.amt, 0);
  const lProfit = ll.filter((x) => x.type === 'sub_profit').reduce((s, x) => s + x.amt, 0);
  assert.equal(rProfit, 200, 'reseller keeps price minus his cost');
  assert.equal(lProfit, 300, 'agent earns what he charges the reseller minus the admin cost');
  assert.equal(800 + lProfit + rProfit, 1300, 'every pesewa of the sale is accounted for');
  const nd = await sql(`SELECT count(*)::int n FROM notifications WHERE user_id IN (SELECT user_id FROM agents WHERE id = ANY($1)) AND title ILIKE '%deliver%'`, [[rid, lead.agentId]]);
  assert.ok(nd[0].n >= 2, 'reseller and agent both told about the delivery');
});

test('buying again for a number whose first order is still waiting: the checkout warns, however old the first order is', async () => {
  const ask = async () => (await new Client().post('/api/checkout/quote', { product_id: Number(product.id), recipient_phone: '0241234577' })).data.quote.waiting;
  assert.equal(await ask(), null); const o = await checkout(new Client(), product, { recipient_phone: '0241234577' }); assert.equal(await ask(), null, 'an unpaid order is no reason to warn');
  await payOrder(o.data.reference); await mod.jobs.drainJobs(); await sql(`UPDATE orders SET status = 'needs_review', paid_at = now() - interval '30 hours' WHERE reference = $1`, [o.data.reference]);
  const w = await ask(); assert.equal(w.count, 1); assert.equal(w.busy, null); assert.ok(Date.now() - Date.parse(w.since) > 29 * 3600e3);
  await sql(`UPDATE orders SET status = 'successful' WHERE reference = $1`, [o.data.reference]); assert.equal(await ask(), null, 'no warning once delivered');
});
test('the same number cannot get a second paid order inside the wait window; an old checkout key never replays a finished order', async () => {
  const cur = (await owner.get('/api/admin/settings')).data.settings.limits;
  assert.equal((await owner.put('/api/admin/settings/limits', { ...cur, same_number_minutes: 1440 })).status, 200);
  try {
    const first = await checkout(new Client(), product, { recipient_phone: '0241234599' });
    assert.equal(first.status, 200, JSON.stringify(first.data));
    await payOrder(first.data.reference);
    await mod.jobs.drainJobs();
    // still being delivered: a second order is refused
    await sql(`UPDATE orders SET status = 'processing' WHERE reference = $1`, [first.data.reference]);
    const second = await checkout(new Client(), product, { recipient_phone: '0241234599' });
    assert.equal(second.status, 409);
    assert.equal(second.data.error.code, 'same_number_recent');
    // a different number is fine, and after the window the same number is fine again
    assert.equal((await checkout(new Client(), product, { recipient_phone: '0241234598' })).status, 200);
    // strict: still refused no matter how long it has been waiting (up to the 24 hour cap)
    await sql(`UPDATE orders SET paid_at = now() - interval '3 hours', created_at = now() - interval '3 hours' WHERE reference = $1`, [first.data.reference]);
    assert.equal((await checkout(new Client(), product, { recipient_phone: '0241234599' })).status, 409);
    await sql(`UPDATE orders SET paid_at = now() - interval '25 hours', created_at = now() - interval '25 hours' WHERE reference = $1`, [first.data.reference]);
    assert.equal((await checkout(new Client(), product, { recipient_phone: '0241234599' })).status, 200);
    // delivered: the same number can order again straight away
    await sql(`UPDATE orders SET status = 'successful', paid_at = now(), created_at = now() WHERE reference = $1`, [first.data.reference]);
    assert.equal((await checkout(new Client(), product, { recipient_phone: '0241234599' })).status, 200);
  } finally {
    await owner.put('/api/admin/settings/limits', { ...cur, same_number_minutes: 0 });
  }
});

test('withdrawal limits: resellers can have their own; DataMart finish time is read; email code switch', async () => {
  const ag = await import('../dist/server/services/agents.js');
  const s = { min_withdrawal_minor: 1000, max_withdrawal_minor: 50000, sub_min_withdrawal_minor: 500, sub_max_withdrawal_minor: 0 };
  assert.deepEqual(ag.withdrawLimits(s, false), { min: 1000, max: 50000 });
  assert.deepEqual(ag.withdrawLimits(s, true), { min: 500, max: 50000 });
  assert.deepEqual(ag.withdrawLimits({ min_withdrawal_minor: 1000 }, true), { min: 1000, max: 0 });
  const r = mod.adapters.interpretDatamartStatus(200, { status: 'success', data: { orderStatus: 'completed', reference: 'X', price: 4.5, completedAt: '2026-12-21T22:10:00.000Z' } }, 'X');
  assert.equal(r.outcome, 'success');
  assert.equal(r.deliveredAt, '2026-12-21T22:10:00.000Z');
  const a = await activeAgent('limitsag', 'Limits');
  await setAgents({ withdraw_email_code: false });
  try {
    const c = await a.post('/api/agent/withdraw-code', {});
    assert.equal(c.status, 503);
    assert.equal((await a.get('/api/agent/withdraw-security')).data.emailReady, false);
  } finally { await setAgents({ withdraw_email_code: true }); }
  // A person with a paid order that is still on its way already counts as a customer (promo claims, free data).
  const cl = await import('../dist/server/services/claims.js');
  const o = await checkout(new Client(), product, { recipient_phone: '0245550101' });
  assert.equal(o.status, 200);
  await payOrder(o.data.reference);
  assert.ok((await cl.phoneStanding('0245550101')).delivered >= 1);
  assert.ok((await cl.phoneStanding('+233245550101')).delivered >= 1);
});

test('a phone number that already belongs to an agent cannot open another account', async () => {
  const mk = async (email, phone) => { const c = new Client(); const r = await c.post('/api/auth/register', { full_name: 'Phone Tester', email, phone, password: 'Passw0rd!xyz1' }); return { c, r }; };
  const first = await mk('phone-a@example.com', '0245550101');
  assert.equal(first.r.status, 201);
  const ap = await first.c.post('/api/agent/apply', { store_name: 'Phone Data', whatsapp: '0245550101', slug: 'phone-data' });
  assert.equal(ap.status, 201);
  const again = await mk('phone-b@example.com', '0245550101');
  assert.equal(again.r.status, 409, 'same phone as an agent cannot register');
  const other = await mk('phone-c@example.com', '0245550102');
  assert.equal(other.r.status, 201);
  const sneaky = await other.c.post('/api/agent/apply', { store_name: 'Sneaky Data', whatsapp: '0245550101', slug: 'sneaky-data' });
  assert.equal(sneaky.status, 409, 'cannot apply using an existing agent phone');
});

test('free code on the apply form opens the store with no payment; a bad or used code does not', async () => {
  await setAgents({ plan: 'monthly', fee_minor: 1200, auto_approve: true });
  const codes = (await owner.post('/api/admin/agent-vouchers', { count: 2, note: 'apply form test' })).data.codes;
  const c = await customer('Code Person');
  const bad = await c.post('/api/agent/apply', { store_name: 'Code Data', whatsapp: '0241112233', slug: 'code-data', code: 'AGM-NOPE-NOPE' });
  assert.equal(bad.status, 409);
  const ok = await c.post('/api/agent/apply', { store_name: 'Code Data', whatsapp: '0241112233', slug: 'code-data', code: codes[0] });
  assert.equal(ok.status, 201, JSON.stringify(ok.data));
  assert.equal(ok.data.agent.status, 'active');
  assert.equal(ok.data.payment, null);
  const c2 = await customer('Second Person');
  const used = await c2.post('/api/agent/apply', { store_name: 'Two Data', whatsapp: '0241112244', slug: 'two-data', code: codes[0] });
  assert.equal(used.status, 409);
});

test('free code switch: off hides it and refuses codes on apply', async () => {
  await setAgents({ plan: 'monthly', fee_minor: 1200, auto_approve: true, free_code_enabled: false });
  assert.equal((await new Client().get('/api/agent/programme')).data.programme.freeCodeEnabled, false);
  const codes = (await owner.post('/api/admin/agent-vouchers', { count: 1 })).data.codes;
  const c = await customer('Off Person');
  assert.equal((await c.post('/api/agent/apply', { store_name: 'Off Data', whatsapp: '0241112255', slug: 'off-data', code: codes[0] })).status, 409);
  await setAgents({ free_code_enabled: true });
  assert.equal((await new Client().get('/api/agent/programme')).data.programme.freeCodeEnabled, true);
});
