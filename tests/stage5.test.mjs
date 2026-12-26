// Stage 5: live delivery card, number check, bulk orders, and the security hardening pass.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, sql, Client, makeOwner, liveDataProduct, payOrder, postWebhook, checkout, signedWebhook, mod } from './helpers.mjs';

const security = await import('../dist/server/http/security.js');
let base; let owner; let mtn2; let mtn5; let at1; let n = 0;
before(async () => {
  base = await start();
  owner = await makeOwner();
  mtn2 = await liveDataProduct(owner, { name: '2GB', data_mb: 2048, price_minor: 1000 });
  mtn5 = await liveDataProduct(owner, { name: '5GB', data_mb: 5120, price_minor: 2200 });
  at1 = await liveDataProduct(owner, { network_code: 'AT', name: '1GB', data_mb: 1024, price_minor: 500 });
  const s = (await owner.get('/api/admin/settings')).data.settings;
  await owner.put('/api/admin/settings/wallet', { ...s.wallet, enabled: true });
  await owner.put('/api/admin/settings/eta', { enabled: true, use_recent: true, minutes: { MTN: 10, AT: 5, TELECEL: 15 } });
});
after(async () => { delete process.env.RATE_LIMITS; delete process.env.ADMIN_ALLOWED_IPS; await stop(); });

async function customer(wallet = 0) {
  n++;
  const c = new Client();
  const r = await c.post('/api/auth/register', { full_name: `Stage Five ${n}`, email: `s5-${n}@example.com`, phone: `02688800${String(n).padStart(2, '0')}`, password: 'Kelewele24x' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  c.id = r.data.user.id; c.email = `s5-${n}@example.com`;
  if (wallet) assert.equal((await owner.post(`/api/admin/customers/${c.id}/wallet`, { amount_minor: wallet, reason: 'Stage five test credit' })).status, 200);
  return c;
}
const clearEta = async () => { const e = (await owner.get('/api/admin/settings')).data.settings.eta; await owner.put('/api/admin/settings/eta', e); };
const withLimits = async (fn) => { process.env.RATE_LIMITS = 'on'; security.resetRateLimits(); try { await fn(); } finally { delete process.env.RATE_LIMITS; security.resetRateLimits(); } };

test('delivery card: typed minutes, then real recent times rounded up, last order, slow state, and the off switch', async () => {
  let d = (await new Client().get('/api/public/delivery')).data;
  assert.equal(d.enabled, true);
  assert.deepEqual([d.networks.MTN.minutes, d.networks.MTN.source, d.networks.MTN.state, d.networks.MTN.lastOrder], [10, 'typical', 'normal', null]);
  // Three delivered MTN orders that took about 7 minutes.
  for (const phone of ['0241500001', '0241500002', '0241500003']) {
    const o = await checkout(new Client(), mtn2, { recipient_phone: phone });
    await payOrder(o.data.reference); await mod.jobs.drainJobs();
    await owner.post(`/api/admin/orders/${o.data.reference}/record-delivery`, { note: 'Sent via the portal', confirm: true });
    await sql(`UPDATE orders SET paid_at = now() - interval '7 minutes', delivered_at = now() - interval '1 minute' WHERE reference = $1`, [o.data.reference]);
  }
  await clearEta();
  d = (await new Client().get('/api/public/delivery')).data.networks.MTN;
  assert.equal(d.source, 'recent');
  assert.equal(d.minutes, 10, '6 minutes rounds up to "under 10 minutes"');
  assert.equal(d.lastOrder.tookSeconds, 360);
  assert.equal(d.recent.length, 2, 'the latest two delivered orders are listed with short references');
  assert.equal(d.recent[0].ref.length, 4); assert.equal(d.recent[0].tookSeconds, 360); assert.ok(Date.parse(d.checkedAt));
  assert.ok(Date.parse(d.lastOrder.deliveredAt));
  // Five paid orders waiting on MTN: calm amber "slower than usual".
  for (let i = 0; i < 5; i++) { const o = await checkout(new Client(), mtn2, { recipient_phone: `024160000${i}` }); await payOrder(o.data.reference); }
  await mod.jobs.drainJobs();
  await clearEta();
  d = (await new Client().get('/api/public/delivery')).data.networks.MTN;
  assert.equal(d.state, 'slow');
  assert.ok(d.minutes >= 20);
  assert.equal(d.held, 5);
  const e = (await owner.get('/api/admin/settings')).data.settings.eta;
  await owner.put('/api/admin/settings/eta', { ...e, enabled: false });
  assert.deepEqual((await new Client().get('/api/public/delivery')).data, { enabled: false, mode: 'live', look: 'auto', networks: {}, bundles: {} });
  await owner.put('/api/admin/settings/eta', { ...e, enabled: true });
});

test('delivery card follows the supplier that is switched on: a switch shows that supplier\'s own times at once', async () => {
  // The delivered orders above were handled by one supplier. Find who.
  const ids = (await sql(`SELECT id FROM suppliers ORDER BY id LIMIT 2`)).map((r) => Number(r.id));
  assert.equal(ids.length, 2, 'two suppliers exist');
  const [who, other] = ids;
  await sql(`UPDATE orders SET supplier_id = $1 WHERE status = 'successful' AND network_code = 'MTN'`, [who]);
  assert.ok(other, 'there is a second supplier');
  const put = (mtnId) => owner.put('/api/admin/routing', { default_supplier_id: null, networks: { MTN: mtnId, AT: null, TELECEL: null } });
  try {
    assert.equal((await put(Number(who))).status, 200);
    let d = (await new Client().get('/api/public/delivery')).data.networks.MTN;
    assert.equal(d.source, 'recent');
    assert.ok(d.lastOrder, 'the supplier that is on shows its own last order');
    // Switch MTN to a supplier that has delivered nothing: its card must not show the other supplier\'s time.
    assert.equal((await put(Number(other))).status, 200);
    d = (await new Client().get('/api/public/delivery')).data.networks.MTN;
    assert.equal(d.source, 'typical');
    assert.equal(d.lastOrder, null);
  } finally { await put(null); }
});

test('number check: network detected, mismatch warning, verified status, only that number held (masked), rate limited', async () => {
  const c = new Client();
  const a = (await c.post('/api/public/number-check', { phone: '0241500001' })).data;
  assert.deepEqual([a.detectedNetwork, a.status, a.phone, a.onHold], ['MTN', 'verified', '024****001', false]);
  const b = (await c.post('/api/public/number-check', { phone: '+233 24 160 0001', network: 'AT' })).data;
  assert.equal(b.networkMatches, false);
  assert.equal(b.status, 'not_verified');
  assert.equal(b.onHold, true);
  assert.equal(b.held.length, 1);
  assert.doesNotMatch(JSON.stringify(b), /0241600002|reference|email|DD[A-Z0-9]{8}/);
  assert.equal((await c.post('/api/public/number-check', { phone: '12345' })).status, 400);
  await withLimits(async () => {
    const x = new Client();
    for (let i = 0; i < 12; i++) assert.equal((await x.post('/api/public/number-check', { phone: '0241500001' })).status, 200);
    assert.equal((await x.post('/api/public/number-check', { phone: '0241500001' })).status, 429);
  });
});

test('bulk orders: line checks, wallet pay is all-or-nothing, idempotent, per-line results, MoMo places after the top-up', async () => {
  const c = await customer(5000);
  const text = '0241700001, 2\n0261700002 1gb\n0241700003 9\nhello';
  const chk = (await c.post('/api/bulk/check', { text })).data;
  assert.equal(chk.okCount, 2);
  assert.equal(chk.errorCount, 2);
  assert.deepEqual(chk.lines.map((l) => l.status), ['ok', 'ok', 'error', 'error']);
  assert.equal(chk.lines[1].network, 'AT');
  assert.equal(chk.totalMinor, 1500);
  assert.equal((await c.post('/api/bulk/orders', { text, pay: 'wallet', expected_total_minor: 1500, idempotency_key: 'bulk-key-aaaaaaaaaaaa1' })).status, 400, 'lines with problems block the order');

  const good = '0241700001, 2\n0261700002 1gb';
  assert.equal((await c.post('/api/bulk/orders', { text: good, pay: 'wallet', expected_total_minor: 1400, idempotency_key: 'bulk-key-aaaaaaaaaaaa2' })).status, 409, 'a stale total is refused');
  const ok = await c.post('/api/bulk/orders', { text: good, pay: 'wallet', expected_total_minor: 1500, idempotency_key: 'bulk-key-aaaaaaaaaaaa3' });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.status, 'placed');
  assert.equal(ok.data.orders.length, 2);
  assert.equal((await c.get('/api/account/wallet')).data.balanceMinor, 3500);
  const again = await c.post('/api/bulk/orders', { text: good, pay: 'wallet', expected_total_minor: 1500, idempotency_key: 'bulk-key-aaaaaaaaaaaa3' });
  assert.deepEqual(again.data.orders, ok.data.orders, 'replay returns the same batch, nothing charged twice');
  assert.equal((await c.get('/api/account/wallet')).data.balanceMinor, 3500);
  const view = (await c.get(`/api/bulk/batches/${ok.data.reference}`)).data;
  assert.equal(view.orders.length, 2);

  // Not enough in the wallet: nothing is created and nothing is charged.
  const poor = await customer(1500);
  const big = '0241700011, 5\n0241700012, 5';
  const fail = await poor.post('/api/bulk/orders', { text: big, pay: 'wallet', expected_total_minor: 4400, idempotency_key: 'bulk-key-aaaaaaaaaaaa4' });
  assert.ok(fail.status >= 400);
  assert.equal((await sql(`SELECT count(*)::int AS n FROM orders WHERE user_id = $1`, [poor.id]))[0].n, 0);
  assert.equal((await poor.get('/api/account/wallet')).data.balanceMinor, 1500);

  // MoMo: one top-up for the total; when Paystack confirms, the batch is placed from the wallet.
  const momo = await poor.post('/api/bulk/orders', { text: big, pay: 'mobile_money', expected_total_minor: 4400, idempotency_key: 'bulk-key-aaaaaaaaaaaa5' });
  assert.equal(momo.status, 200, JSON.stringify(momo.data));
  assert.ok(momo.data.authorizationUrl);
  const dep = (await sql(`SELECT deposit_reference FROM bulk_batches WHERE reference = $1`, [momo.data.reference]))[0].deposit_reference;
  mod.provider.fakeLedger.get(dep).status = 'success';
  await postWebhook({ event: 'charge.success', data: { reference: dep } });
  await mod.jobs.drainJobs();
  const placed = (await poor.get(`/api/bulk/batches/${momo.data.reference}`)).data;
  assert.equal(placed.batch.status, 'placed');
  assert.equal(placed.orders.length, 2);
  assert.equal((await poor.get('/api/account/wallet')).data.balanceMinor, 1500);
  // Someone else's batch stays private.
  assert.equal((await c.get(`/api/bulk/batches/${momo.data.reference}`)).status, 404);
  assert.equal((await new Client().post('/api/bulk/check', { text })).status, 401);
});

test('security headers on pages and API answers', async () => {
  const page = await fetch(`${base}/`);
  const csp = page.headers.get('content-security-policy');
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /script-src 'self'/);
  assert.doesNotMatch(csp, /unsafe-eval|googleapis/);
  for (const [h, v] of [['x-frame-options', 'DENY'], ['x-content-type-options', 'nosniff'], ['referrer-policy', 'strict-origin-when-cross-origin']]) assert.equal(page.headers.get(h), v);
  assert.match(page.headers.get('permissions-policy'), /camera=\(\)/);
  const api = await fetch(`${base}/api/public/config`);
  assert.match(api.headers.get('content-security-policy'), /default-src 'none'/);
  const err = await fetch(`${base}/api/admin/orders`);
  assert.doesNotMatch(await err.text(), /at .*\.js:\d+|stack/i, 'no stack traces');
});

test('CSRF: state changes need our client header and our own origin', async () => {
  const noHeader = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'a@b.co', password: 'x' }) });
  assert.equal(noHeader.status, 403);
  const foreign = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'datadeals', Origin: 'https://evil.example' }, body: JSON.stringify({ email: 'a@b.co', password: 'x' }) });
  assert.equal(foreign.status, 403);
  const form = await fetch(`${base}/api/account/password`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Requested-With': 'datadeals' }, body: 'new_password=x' });
  assert.ok([401, 415].includes(form.status));
});

test('sign-in: common passwords refused, lockout with back-off, session rotation, login rate limit', async () => {
  const weak = await new Client().post('/api/auth/register', { full_name: 'Weak Pass', email: 'weak@example.com', phone: '0268880999', password: 'Password123' });
  assert.equal(weak.status, 400);
  assert.match(weak.data.error.message, /too common/);
  const c = await customer();
  const bad = new Client();
  for (let i = 0; i < 5; i++) assert.equal((await bad.post('/api/auth/login', { email: c.email, password: 'Wrong-guess-1' })).status, 401);
  const locked = await bad.post('/api/auth/login', { email: c.email, password: 'Kelewele24x' });
  assert.equal(locked.status, 429);
  assert.equal(locked.data.error.code, 'account_locked');
  await sql(`UPDATE users SET locked_until = now() - interval '1 second' WHERE id = $1`, [c.id]);
  const s1 = new Client();
  assert.equal((await s1.post('/api/auth/login', { email: c.email, password: 'Kelewele24x' })).status, 200);
  assert.equal((await sql(`SELECT failed_logins FROM users WHERE id = $1`, [c.id]))[0].failed_logins, 0);
  const firstCookie = s1.cookie;
  assert.equal((await s1.post('/api/auth/login', { email: c.email, password: 'Kelewele24x' })).status, 200);
  assert.notEqual(s1.cookie, firstCookie, 'a new session token on every sign-in');
  const old = new Client(); old.cookie = firstCookie;
  assert.equal((await old.get('/api/account/profile')).status, 401, 'the replaced session no longer works');
  await s1.post('/api/auth/logout');
  const after = new Client(); after.cookie = s1.cookie || firstCookie;
  assert.equal((await after.get('/api/account/profile')).status, 401);
  await withLimits(async () => {
    const x = new Client();
    for (let i = 0; i < 20; i++) await x.post('/api/auth/login', { email: `nobody${i}@example.com`, password: 'whatever1' });
    assert.equal((await x.post('/api/auth/login', { email: 'nobody@example.com', password: 'whatever1' })).status, 429);
  });
});

test('IDOR: people only reach their own orders, deposits, batches and store data', async () => {
  const a = await customer(3000);
  const b = await customer(3000);
  const o = await a.post('/api/checkout/orders', { idempotency_key: 'idor-order-key-0000000001', product_id: mtn2.id, network_code: 'MTN', recipient_phone: '0241800001', payment_method: 'wallet' });
  const ref = o.data.reference;
  assert.equal((await a.get(`/api/account/orders/${ref}`)).status, 200);
  assert.equal((await b.get(`/api/account/orders/${ref}`)).status, 404);
  assert.equal((await new Client().get(`/api/orders/${ref}`)).status >= 400, true, 'no access without the order token');
  assert.equal((await new Client().get(`/api/orders/${ref}?t=wrong-token`)).status >= 400, true);
  assert.equal((await b.post(`/api/account/orders/${ref}/cancel`, { reason: 'not mine at all' })).status, 404);
  assert.equal((await b.post(`/api/agent/orders/${ref}/cancel`, { reason: 'not mine at all' })).status, 403);
  assert.equal((await b.get('/api/agent/holds')).status, 403);
  assert.equal((await b.get('/api/admin/orders')).status, 403);
  assert.equal((await b.post(`/api/admin/customers/${b.id}/wallet`, { amount_minor: 100000, reason: 'give me money please' })).status, 403);
  const dep = await a.post('/api/account/wallet/deposits', { amount_minor: 1000, payment_method: 'mobile_money' });
  assert.equal((await b.get(`/api/account/wallet/deposits/${dep.data.reference}`)).status, 404);
  // Money is always priced on the server: a client total is ignored.
  const forged = await b.post('/api/checkout/orders', { idempotency_key: 'idor-order-key-0000000002', product_id: mtn5.id, network_code: 'MTN', recipient_phone: '0241800002', payment_method: 'wallet', total_minor: 1, price_minor: 1 });
  assert.equal(forged.data.totalMinor, 2200);
});

test('Paystack webhook: bad signatures refused, replays processed once', async () => {
  const o = await checkout(new Client(), at1, { recipient_phone: '0261800001' });
  const pref = (await sql(`SELECT provider_reference FROM payments p JOIN orders o ON o.id = p.order_id WHERE o.reference = $1`, [o.data.reference]))[0].provider_reference;
  mod.provider.fakeLedger.get(pref).status = 'success';
  const payload = { event: 'charge.success', data: { reference: pref } };
  assert.equal((await postWebhook(payload, 'f'.repeat(128))).status, 401);
  assert.equal((await sql(`SELECT status FROM orders WHERE reference = $1`, [o.data.reference]))[0].status, 'pending_payment');
  const { sig } = signedWebhook(payload);
  assert.equal((await postWebhook(payload, sig)).status, 200);
  assert.equal((await postWebhook(payload, sig)).data.duplicate, true);
  assert.equal((await sql(`SELECT count(*)::int AS n FROM payments WHERE provider_reference = $1 AND status = 'success'`, [pref]))[0].n, 1);
});

test('admin: IP allow-list, new-device alert to the owner, every admin change audited', async () => {
  process.env.ADMIN_ALLOWED_IPS = '10.20.30.0/24';
  const blocked = await owner.get('/api/admin/orders');
  assert.equal(blocked.status, 403);
  assert.equal(blocked.data.error.code, 'ip_not_allowed');
  process.env.ADMIN_ALLOWED_IPS = '127.0.0.1, ::1, 10.20.30.0/24';
  assert.equal((await owner.get('/api/admin/orders')).status, 200);
  delete process.env.ADMIN_ALLOWED_IPS;

  const login = (ua) => new Client().post('/api/auth/login', { email: 'adonle@example.com', password: 'Str0ngPassw0rd' }, { 'User-Agent': ua });
  await login('Mozilla/5.0 (Windows NT 10.0) Chrome/120.0 Safari/537.36');
  await login('Mozilla/5.0 (Windows NT 10.0) Chrome/121.0 Safari/537.36');
  assert.equal((await sql(`SELECT count(*)::int AS n FROM notifications WHERE type = 'security'`))[0].n, 0, 'same browser after an update is not new');
  await login('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Safari/604.1');
  const alerts = await sql(`SELECT title, body FROM notifications WHERE type = 'security'`);
  assert.equal(alerts.length, 1);
  assert.match(alerts[0].body, /Safari on iPhone\/iPad/);

  await owner.post('/api/admin/orders/bulk', { references: ['DDNOTREAL9'], action: 'failed', note: 'testing the audit trail' });
  assert.ok((await sql(`SELECT 1 FROM audit_logs WHERE action = 'admin.request' AND after_data->>'path' = '/api/admin/orders/bulk'`)).length);
});
