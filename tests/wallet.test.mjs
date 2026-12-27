import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, sql, Client, makeOwner, liveDataProduct, checkout, payOrder, postWebhook, orderStatus, newKey, mod } from './helpers.mjs';

let owner; let product; let big;
before(async () => {
  await start();
  owner = await makeOwner();
  product = await liveDataProduct(owner, { name: '2GB W', price_minor: 1000 });
  big = await liveDataProduct(owner, { name: '5GB W', data_mb: 5120, price_minor: 2000 });
});
after(async () => { await stop(); });

async function customer(email, phone = '0241000001') {
  const c = new Client();
  const r = await c.post('/api/auth/register', { full_name: 'Abena Ofori', email, phone, password: 'Kelewele24x' });
  assert.equal(r.status, 201);
  c.id = r.data.user.id;
  return c;
}
const balance = async (c) => (await c.get('/api/account/wallet')).data.balanceMinor;
const deposit = async (c, amount) => c.post('/api/account/wallet/deposits', { amount_minor: amount, payment_method: 'mobile_money' });
const buy = (c, p, body = {}) => c.post('/api/checkout/orders', { idempotency_key: newKey(), product_id: p.id, network_code: p.network_code, recipient_phone: '0241234570', payment_method: 'wallet', ...body });
async function credit(c, amount) {
  const r = await owner.post(`/api/admin/customers/${c.id}/wallet`, { amount_minor: amount, reason: 'Test credit for wallet' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
}

test('deposit: validated, only credited after Paystack verifies success, exactly once (webhook + verify replays)', async () => {
  assert.equal((await new Client().post('/api/account/wallet/deposits', { amount_minor: 1000 })).status, 401, 'guests have no wallet');
  const c = await customer('dep@example.com');
  assert.equal((await deposit(c, 50)).status, 400, 'below GHS 1.00');
  assert.equal((await deposit(c, 600000)).status, 400, 'above the maximum');

  const d = await deposit(c, 2500);
  assert.equal(d.status, 200, JSON.stringify(d.data));
  assert.match(d.data.reference, /^WD[A-Z0-9]{10}$/, 'deposits use their own reference prefix');
  assert.ok(d.data.authorizationUrl);
  const ref = d.data.reference;

  // Signed webhook arrives before the money is really there: nothing is credited.
  await postWebhook({ event: 'charge.success', data: { reference: ref, n: 1 } });
  assert.equal(await balance(c), 0);
  const pending = (await c.get('/api/account/wallet')).data.transactions;
  assert.equal(pending[0].status, 'pending');

  // Paystack confirms: webhook, a replay of it, a different webhook copy, the return page and reconciliation all run.
  mod.provider.fakeLedger.get(ref).status = 'success';
  const hook = { event: 'charge.success', data: { reference: ref, n: 2 } };
  assert.equal((await postWebhook(hook)).status, 200);
  assert.equal((await postWebhook(hook)).data.duplicate, true);
  assert.equal((await postWebhook({ event: 'charge.success', data: { reference: ref, n: 3 } })).status, 200);
  const view = await c.get(`/api/account/wallet/deposits/${ref}`);
  assert.equal(view.data.deposit.status, 'credited');

  assert.equal(await balance(c), 2500);
  const rows = await sql(`SELECT count(*)::int AS n FROM wallet_ledger WHERE type = 'deposit' AND user_id = $1`, [c.id]);
  assert.equal(rows[0].n, 1, 'credited exactly once');
  // Another customer cannot see this top-up.
  const other = await customer('other@example.com', '0241000002');
  assert.equal((await other.get(`/api/account/wallet/deposits/${ref}`)).status, 404);
  // Ledger is append-only.
  await assert.rejects(sql(`UPDATE wallet_ledger SET amount_minor = 999999`), /immutable/);
  await assert.rejects(sql(`DELETE FROM wallet_ledger`), /immutable/);
});

test('deposit: a wrong amount from Paystack is never credited; a failed payment is marked failed', async () => {
  const c = await customer('mismatch@example.com', '0241000003');
  const d = await deposit(c, 3000);
  const t = mod.provider.fakeLedger.get(d.data.reference);
  t.status = 'success'; t.amountMinor = 100;
  await postWebhook({ event: 'charge.success', data: { reference: d.data.reference } });
  assert.equal(await balance(c), 0);
  assert.equal((await sql('SELECT status FROM wallet_deposits WHERE reference = $1', [d.data.reference]))[0].status, 'needs_review');

  const f = await deposit(c, 1500);
  mod.provider.fakeLedger.get(f.data.reference).status = 'failed';
  const v = await c.get(`/api/account/wallet/deposits/${f.data.reference}`);
  assert.equal(v.data.deposit.status, 'failed');
  assert.equal(await balance(c), 0);
});

test('wallet purchase: paid at once from the balance, no Paystack payment, and too little balance is refused', async () => {
  const c = await customer('buyer@example.com', '0241000004');
  assert.equal((await buy(new Client(), product)).status, 401, 'guests cannot pay from a wallet');
  const none = await buy(c, product);
  assert.equal(none.status, 409);
  assert.equal(none.data.error.code, 'insufficient_balance');
  assert.equal((await sql('SELECT count(*)::int AS n FROM orders WHERE user_id = $1', [c.id]))[0].n, 0, 'a refused wallet purchase leaves no order behind');

  await credit(c, 2500);
  const key = newKey();
  const r = await buy(c, product, { idempotency_key: key });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.status, 'paid');
  assert.equal(r.data.authorizationUrl, null);
  assert.equal(r.data.paymentSource, 'wallet');
  const again = await buy(c, product, { idempotency_key: key });
  assert.equal(again.data.reference, r.data.reference, 'double tap is the same order');
  assert.equal(await balance(c), 1500, 'charged once');
  assert.equal((await sql('SELECT count(*)::int AS n FROM payments p JOIN orders o ON o.id = p.order_id WHERE o.reference = $1', [r.data.reference]))[0].n, 0);
  await mod.jobs.drainJobs();
  assert.equal(await orderStatus(r.data.reference), 'queued', 'goes into the normal delivery flow');

  const tooMuch = await buy(c, big);
  assert.equal(tooMuch.status, 409);
  assert.match(tooMuch.data.error.message, /GHS 15\.00/);
  assert.equal(await balance(c), 1500);
});

test('wallet purchase is race-safe: two purchases at the same moment cannot overspend', async () => {
  const c = await customer('race@example.com', '0241000005');
  await credit(c, 1500);
  const results = await Promise.all([buy(c, product, { recipient_phone: '0241234571' }), buy(c, product, { recipient_phone: '0241234572' }), buy(c, product, { recipient_phone: '0241234573' })]);
  const ok = results.filter((x) => x.status === 200);
  assert.equal(ok.length, 1, 'only one purchase fits the balance: ' + results.map((x) => x.status).join(','));
  assert.equal(await balance(c), 500);
  // Even a direct database write cannot take the balance below zero.
  const [o] = await sql('SELECT id FROM orders WHERE reference = $1', [ok[0].data.reference]);
  await assert.rejects(sql(`INSERT INTO wallet_ledger (user_id, type, amount_minor, order_id) VALUES ($1,'purchase',-600,$2)`, [c.id, o.id]), /Insufficient wallet balance|wallet_ledger_one_purchase/);
  const [o2] = await sql(`INSERT INTO orders (reference, idempotency_key, access_token_hash, user_id, contact_email, recipient_phone, network_code, product_id, kind, product_snapshot, price_minor, total_minor)
    VALUES ('DDTESTX01', 'k-overdraft', 'x', $1, 'race@example.com', '0241234574', 'MTN', $2, 'data', '{}', 600, 600) RETURNING id`, [c.id, product.id]);
  await assert.rejects(sql(`INSERT INTO wallet_ledger (user_id, type, amount_minor, order_id) VALUES ($1,'purchase',-600,$2)`, [c.id, o2.id]), /Insufficient wallet balance/);
});

test('a failed wallet order is refunded back into the wallet, exactly once', async () => {
  const c = await customer('refund@example.com', '0241000006');
  await credit(c, 1000);
  const r = await buy(c, product, { recipient_phone: '0241234575' });
  await mod.jobs.drainJobs();
  assert.equal(await balance(c), 0);
  assert.equal((await owner.post(`/api/admin/orders/${r.data.reference}/refund`, { reason: 'Customer wants money back' })).status, 409, 'not before it failed');
  assert.equal((await owner.post(`/api/admin/orders/${r.data.reference}/mark-failed`, { reason: 'Network rejected the number' })).status, 200);
  const failedView = (await c.get(`/api/orders/${r.data.reference}`)).data.order;
  assert.equal(failedView.status, 'failed');
  const ref = await owner.post(`/api/admin/orders/${r.data.reference}/refund`, { reason: 'Not delivered, refund to wallet' });
  assert.equal(ref.status, 200, JSON.stringify(ref.data));
  assert.equal(await orderStatus(r.data.reference), 'refunded');
  assert.equal(await balance(c), 1000, 'money is back in the wallet');
  assert.equal((await owner.post(`/api/admin/orders/${r.data.reference}/refund`, { reason: 'Refund it again please' })).status, 409);
  assert.equal(await balance(c), 1000, 'refunded once only');
  const v = (await c.get(`/api/orders/${r.data.reference}`)).data.order;
  assert.equal(v.status, 'failed');
  assert.equal(v.refundNote, 'Refunded');
  assert.equal(v.refund.toWallet, true);
  const tx = (await c.get('/api/account/wallet')).data.transactions.map((t) => t.type);
  assert.deepEqual(tx, ['refund', 'purchase', 'adjustment']);
  assert.ok((await sql(`SELECT 1 FROM audit_logs WHERE action = 'order.refund' AND entity_id = $1`, [r.data.reference])).length);
});

test('admin wallet adjustment needs a reason, cannot overdraw, is audited, and is admin-only', async () => {
  const c = await customer('adjust@example.com', '0241000007');
  assert.equal((await c.post(`/api/admin/customers/${c.id}/wallet`, { amount_minor: 1000, reason: 'Free money please' })).status, 403);
  assert.equal((await owner.post(`/api/admin/customers/${c.id}/wallet`, { amount_minor: 1000 })).status, 400, 'reason required');
  assert.equal((await owner.post(`/api/admin/customers/${c.id}/wallet`, { amount_minor: 1000, reason: 'MoMo received by hand, ref 123' })).status, 200);
  const over = await owner.post(`/api/admin/customers/${c.id}/wallet`, { amount_minor: -1500, reason: 'Correction of an error' });
  assert.equal(over.status, 409);
  assert.equal((await owner.post(`/api/admin/customers/${c.id}/wallet`, { amount_minor: -400, reason: 'Correction of an error' })).status, 200);
  assert.equal(await balance(c), 600);
  const detail = await owner.get(`/api/admin/customers/${c.id}`);
  assert.equal(detail.data.wallet.balanceMinor, 600);
  assert.equal(detail.data.wallet.ledger.length, 2);
  const logs = await sql(`SELECT after_data FROM audit_logs WHERE action = 'wallet.adjust' AND entity_id = $1 ORDER BY id`, [String(c.id)]);
  assert.equal(logs.length, 2);
  assert.equal(logs[1].after_data.reason, 'Correction of an error');
});

test('customer dashboard: one call with balance, today figures and recent orders', async () => {
  const c = await customer('dash@example.com', '0241000008');
  await credit(c, 5000);
  const d = await deposit(c, 2000);
  mod.provider.fakeLedger.get(d.data.reference).status = 'success';
  await c.get(`/api/account/wallet/deposits/${d.data.reference}`);
  const r = await buy(c, product, { recipient_phone: '0241234576' });
  await buy(c, big, { recipient_phone: '0241234577' });
  await mod.jobs.drainJobs();
  await owner.post(`/api/admin/orders/${r.data.reference}/record-delivery`, { note: 'Sent via portal', confirm: true });
  const dash = (await c.get('/api/account/dashboard')).data.dashboard;
  assert.equal(dash.balanceMinor, 5000 + 2000 - 1000 - 2000);
  assert.equal(dash.ordersToday, 2);
  assert.equal(dash.dataTodayMb, 2048, 'only delivered data counts as GB sold');
  assert.equal(dash.spentTodayMinor, 3000);
  assert.equal(dash.totalDepositsMinor, 2000, 'admin adjustments are not deposits');
  assert.equal(dash.recentOrders.length, 2);
  assert.ok(dash.recentOrders.every((o) => ['sending', 'registering', 'delivered', 'failed'].includes(o.status)));
  assert.equal((await new Client().get('/api/account/dashboard')).status, 401);
});

test('customer-facing words: only Sending, Reviewing, Delivered, Failed once paid; admin keeps full statuses', async () => {
  const map = (s) => mod.orders.customerStatus(s);
  for (const s of ['paid', 'queued', 'processing']) assert.equal(map(s).label, 'Sending');
  assert.equal(map('needs_review').label, 'Reviewing');
  assert.equal(map('successful').label, 'Delivered');
  assert.equal(map('failed').label, 'Pending', 'failed but not refunded shows Pending');
  assert.equal(map('refund_pending').label, 'Refund on the way'); assert.equal(map('refunded').label, 'Refunded', 'a refunded order never reads Failed');
  assert.equal(map('refunded').refundNote, 'Refunded');
  assert.equal(map('refund_pending').refundNote, 'Refund on the way');
  assert.equal(map('pending_payment').label, 'Awaiting payment');
  assert.equal(map('some_future_state').label, 'Sending', 'unknown internal states never leak');

  const c = new Client();
  const o = await checkout(c, product, { recipient_phone: '0241234580' });
  const url = `/api/orders/${o.data.reference}?t=${o.data.accessToken}`;
  assert.equal((await c.get(url)).data.order.statusLabel, 'Awaiting payment');
  await payOrder(o.data.reference);
  await mod.jobs.drainJobs();
  let v = (await c.get(url)).data.order;
  assert.equal(v.status, 'sending');
  assert.equal(v.statusLabel, 'Sending');

  // Admin: "Unverified (unverified)" needs a note, is audited, and the customer sees it straight away.
  assert.equal((await owner.post(`/api/admin/orders/${o.data.reference}/set-registering`, {})).status, 400);
  const set = await owner.post(`/api/admin/orders/${o.data.reference}/set-registering`, { note: 'First-time number, MTN registering it' });
  assert.equal(set.status, 200, JSON.stringify(set.data));
  assert.equal(await orderStatus(o.data.reference), 'needs_review');
  v = (await c.get(url)).data.order;
  assert.equal(v.status, 'registering');
  assert.equal(v.statusLabel, 'Reviewing');
  assert.deepEqual(v.timeline.map((t) => t.label), ['Sending', 'Reviewing']);
  const admin = (await owner.get(`/api/admin/orders/${o.data.reference}`)).data;
  assert.equal(admin.order.status, 'needs_review', 'admins keep the internal status');
  assert.ok((await sql(`SELECT 1 FROM audit_logs WHERE action = 'order.set_registering' AND entity_id = $1`, [o.data.reference])).length);
  assert.equal((await owner.post(`/api/admin/orders/${o.data.reference}/set-registering`, { note: 'Try it a second time' })).status, 409);

  await owner.post(`/api/admin/orders/${o.data.reference}/record-delivery`, { note: 'Delivered after registration', confirm: true });
  v = (await c.get(url)).data.order;
  assert.equal(v.statusLabel, 'Delivered');
  const words = new Set(v.timeline.map((t) => t.label));
  for (const w of words) assert.ok(['Awaiting payment', 'Sending', 'Reviewing', 'Delivered'].includes(w), w);
  // Account order list uses the same words.
  const reg = await customer('words@example.com', '0241000009');
  await credit(reg, 1000);
  await buy(reg, product, { recipient_phone: '0241234581' });
  const list = (await reg.get('/api/account/orders')).data.orders;
  assert.equal(list[0].statusLabel, 'Sending');
});

test('estimated delivery time: off shows nothing; typed minutes; real recent times once 5 orders exist', async () => {
  const c = new Client();
  const settings = (await owner.get('/api/admin/settings')).data.settings.eta;
  assert.equal(settings.enabled, true);
  // Off
  assert.equal((await owner.put('/api/admin/settings/eta', { ...settings, enabled: false })).status, 200);
  let eta = (await c.get('/api/public/eta')).data;
  assert.equal(eta.enabled, false);
  assert.deepEqual(eta.networks, {});
  const o = await checkout(c, product, { recipient_phone: '0241234590' });
  await payOrder(o.data.reference); await mod.jobs.drainJobs();
  const url = `/api/orders/${o.data.reference}?t=${o.data.accessToken}`;
  assert.equal((await c.get(url)).data.order.eta, null);

  // On, typed minutes only
  assert.equal((await owner.put('/api/admin/settings/eta', { enabled: true, use_recent: false, minutes: { MTN: 7, AT: 3, TELECEL: 90 } })).status, 200);
  eta = (await c.get('/api/public/eta')).data;
  assert.equal(eta.networks.MTN.text, 'Estimated delivery: about 7 minutes');
  assert.equal(eta.networks.TELECEL.text, 'Estimated delivery: about 1 hour 30 minutes');
  assert.equal((await c.get(url)).data.order.eta.text, 'Estimated delivery: about 7 minutes', 'shown on the order page while sending');
  assert.equal((await owner.put('/api/admin/settings/eta', { enabled: true, use_recent: false, minutes: { MTN: 0, AT: 3, TELECEL: 9 } })).status, 400);

  // Real recent times: fewer than 5 delivered MTN orders -> typed minutes; 5 or more -> median of real times.
  assert.equal((await owner.put('/api/admin/settings/eta', { enabled: true, use_recent: true, minutes: { MTN: 7, AT: 3, TELECEL: 9 } })).status, 200);
  assert.match((await c.get('/api/public/eta')).data.networks.MTN.text, /about 30 minutes/, 'five or more paid orders waiting: the same slow time as the tracker');
  await sql(`UPDATE orders SET paid_at = now() - interval '2 days' WHERE status IN ('queued','needs_review')`); mod.orders.clearEtaCache();
  assert.equal((await c.get('/api/public/eta')).data.networks.MTN.source, 'typical');
  const refs = [];
  for (let i = 0; i < 5; i++) {
    const x = await checkout(c, product, { recipient_phone: `024123460${i}` });
    await payOrder(x.data.reference);
    refs.push(x.data.reference);
  }
  await mod.jobs.drainJobs();
  for (const ref of refs) await owner.post(`/api/admin/orders/${ref}/record-delivery`, { note: 'Sent via the portal', confirm: true });
  await sql(`UPDATE orders SET delivered_at = paid_at + interval '40 seconds' WHERE reference = ANY($1)`, [refs]);
  mod.orders.clearEtaCache();
  eta = (await c.get('/api/public/eta')).data;
  assert.equal(eta.networks.MTN.source, 'recent');
  assert.equal(eta.networks.MTN.text, 'Recent orders arrived in under a minute');
  await sql(`UPDATE orders SET delivered_at = paid_at + interval '6 minutes' WHERE reference = ANY($1)`, [refs]);
  mod.orders.clearEtaCache();
  assert.equal((await c.get('/api/public/eta')).data.networks.MTN.text, 'Recent orders arrived in about 6 minutes');
  assert.equal((await c.get('/api/public/eta')).data.networks.AT.source, 'typical', 'other networks keep the typed time');
  // Yesterday's slow orders that arrive this morning do not frighten new customers: only the newest orders count.
  const late = [];
  for (let i = 0; i < 8; i++) { const x = await checkout(c, product, { recipient_phone: `024123470${i}` }); await payOrder(x.data.reference); late.push(x.data.reference); }
  await mod.jobs.drainJobs();
  await sql(`UPDATE orders SET status = 'successful', paid_at = now() - interval '12 hours', delivered_at = now() - interval '1 minute' WHERE reference = ANY($1)`, [late]);
  mod.orders.clearEtaCache();
  assert.equal((await c.get('/api/public/eta')).data.networks.MTN.text, 'Recent orders arrived in about 6 minutes');
  assert.equal((await c.get('/api/public/delivery')).data.networks.MTN.state, 'normal', 'the tracker agrees');
  // The network slows down now: orders wait, nothing new is delivered, so the longer time is shown by itself.
  await sql(`UPDATE orders SET paid_at = now() - interval '5 hours', delivered_at = now() - interval '4 hours 54 minutes' WHERE reference = ANY($1)`, [refs]);
  await sql(`UPDATE orders SET delivered_at = now() - interval '5 hours' WHERE reference = ANY($1)`, [late]);
  await sql(`UPDATE orders SET paid_at = now() - interval '2 days', delivered_at = now() - interval '47 hours' WHERE status = 'successful' AND NOT reference = ANY($1)`, [[...refs, ...late]]);
  await sql(`UPDATE orders SET status = 'processing', delivered_at = NULL, paid_at = now() - interval '3 hours' WHERE reference = ANY($1)`, [late.slice(0, 2)]);
  mod.orders.clearEtaCache();
  assert.match((await c.get('/api/public/eta')).data.networks.MTN.text, /^Estimated delivery: about 3 hours/);
});

test('number check before payment: verified after a delivery, otherwise not verified', async () => {
  const c = new Client();
  const fresh = await c.post('/api/checkout/recipient-check', { phone: '0551112233', network: 'MTN' });
  assert.equal(fresh.status, 200);
  assert.equal(fresh.data.status, 'not_verified');
  assert.equal(fresh.data.verified, false);
  const o = await checkout(c, product, { recipient_phone: '0551112233' });
  await payOrder(o.data.reference); await mod.jobs.drainJobs();
  assert.equal((await c.post('/api/checkout/recipient-check', { phone: '0551112233' })).data.status, 'not_verified', 'paid but not delivered yet');
  await owner.post(`/api/admin/orders/${o.data.reference}/record-delivery`, { note: 'Sent via the portal', confirm: true });
  const after = await c.post('/api/checkout/recipient-check', { phone: '+233 55 111 2233' });
  assert.equal(after.data.status, 'verified');
  assert.equal(after.data.verified, true);
  assert.equal((await c.post('/api/checkout/recipient-check', { phone: '123' })).status, 400);
});
