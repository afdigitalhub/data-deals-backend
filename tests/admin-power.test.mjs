// Stage 4: supplier routing, hold list, order control, cancellations/refunds, messages, brand, two-step login.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { start, stop, sql, Client, makeOwner, liveDataProduct, payOrder, checkout, orderStatus, newKey, mod } from './helpers.mjs';

const totp = await import('../dist/server/services/totp.js');
const web = await import('../dist/server/web.js');

let base; let owner; let mtn; let at; let S1; let S2; let S3; let n = 0;
before(async () => {
  base = await start();
  owner = await makeOwner();
  for (const [code, key] of [['sbx-a', 'sandbox'], ['sbx-b', 'sandbox:SBXB'], ['sbx-c', 'sandbox:SBXC']]) {
    await sql(`INSERT INTO suppliers (code, name, adapter, is_enabled, networks) VALUES ($1,$2,$3,true,ARRAY['MTN','TELECEL','AT'])`, [code, `Sandbox ${code}`, key]);
  }
  [S1, S2, S3] = (await sql(`SELECT id FROM suppliers WHERE code IN ('sbx-a','sbx-b','sbx-c') ORDER BY code`)).map((r) => Number(r.id));
  mtn = await liveDataProduct(owner, { name: '2GB MTN', supplier_product_code: '2' });
  at = await liveDataProduct(owner, { network_code: 'AT', name: '1GB AT', data_mb: 1024, supplier_product_code: '1' });
  const w = (await owner.get('/api/admin/settings')).data.settings.wallet;
  await owner.put('/api/admin/settings/wallet', { ...w, enabled: true });
});
after(async () => { await stop(); });

async function customer(extra = {}) {
  n++;
  const c = new Client();
  const r = await c.post('/api/auth/register', { full_name: `Buyer ${n}`, email: `p4buyer${n}@example.com`, phone: `02777000${String(n).padStart(2, '0')}`, password: 'Kelewele24x', ...extra });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  c.id = r.data.user.id; c.phone = r.data.user.phone;
  return c;
}
const setRouting = (b) => owner.put('/api/admin/routing', b);
const noRouting = { default_supplier_id: null, networks: { MTN: null, AT: null, TELECEL: null } };
async function paidGuestOrder(product, phone) {
  const o = await checkout(new Client(), product, { recipient_phone: phone });
  assert.ok([200, 201].includes(o.status), JSON.stringify(o.data));
  await payOrder(o.data.reference);
  await mod.jobs.drainJobs();
  return o.data.reference;
}
const routeOf = async (ref) => (await sql(`SELECT o.route_source, s.code FROM orders o LEFT JOIN suppliers s ON s.id = o.supplier_id WHERE o.reference = $1`, [ref]))[0];

test('supplier routing: bundle rule beats network rule beats default, and the order records who handled it', async () => {
  // Pure priority
  const pick = mod.orders.pickSupplierId;
  const routing = { default_supplier_id: 1, networks: { MTN: 2, AT: null } };
  assert.deepEqual(pick({ routeSupplierId: 9, productSupplierId: 3, network: 'MTN' }, routing), { supplierId: 9, source: 'admin' });
  assert.deepEqual(pick({ routeSupplierId: null, productSupplierId: 3, network: 'MTN' }, routing), { supplierId: 3, source: 'bundle' });
  assert.deepEqual(pick({ routeSupplierId: null, productSupplierId: null, network: 'MTN' }, routing), { supplierId: 2, source: 'network' });
  assert.deepEqual(pick({ routeSupplierId: null, productSupplierId: null, network: 'AT' }, routing), { supplierId: 1, source: 'default' });
  assert.deepEqual(pick({ routeSupplierId: null, productSupplierId: null, network: 'AT' }, null), { supplierId: null, source: null });

  // Through real orders
  assert.equal((await setRouting({ default_supplier_id: 99999, networks: { MTN: null, AT: null, TELECEL: null } })).status, 404);
  assert.equal((await setRouting({ default_supplier_id: S1, networks: { MTN: S2, AT: null, TELECEL: null } })).status, 200);
  const r1 = await paidGuestOrder(at, '0261000010');
  assert.deepEqual(await routeOf(r1), { route_source: 'default', code: 'sbx-a' });
  const r2 = await paidGuestOrder(mtn, '0241000010');
  assert.deepEqual(await routeOf(r2), { route_source: 'network', code: 'sbx-b' });
  assert.equal((await owner.put('/api/admin/routing/products', { items: [{ product_id: mtn.id, supplier_id: S3 }] })).status, 200);
  const r3 = await paidGuestOrder(mtn, '0241000020');
  assert.deepEqual(await routeOf(r3), { route_source: 'bundle', code: 'sbx-c' });
  assert.equal(await orderStatus(r3), 'successful');
  // Flip back instantly: next MTN order follows the network rule again.
  await owner.put('/api/admin/routing/products', { items: [{ product_id: mtn.id, supplier_id: null }] });
  assert.deepEqual(await routeOf(await paidGuestOrder(mtn, '0241000030')), { route_source: 'network', code: 'sbx-b' });

  // Up to 5 supplier APIs; Data Sika can only be switched on once its key is set.
  const view = (await owner.get('/api/admin/routing')).data;
  const sika = view.suppliers.find((s) => s.code === 'datasika');
  assert.equal(sika.status, 'not_connected');
  assert.equal((await owner.patch(`/api/admin/suppliers/${sika.id}`, { is_enabled: true, notes: null })).status, 409);
  const add = await owner.post('/api/admin/suppliers', { name: 'DataMart (second account)', type: 'datamart', env_prefix: 'DATAMART2' });
  assert.equal(add.status, 200, JSON.stringify(add.data));
  assert.equal(add.data.supplier.adapter, 'datamart:DATAMART2');
  assert.deepEqual(add.data.supplier.missingConfig, ['DATAMART2_API_KEY']);
  assert.equal((await owner.post('/api/admin/suppliers', { name: 'MyZtaData', type: 'myztadata' })).status, 200);
  const sixth = await owner.post('/api/admin/suppliers', { name: 'One too many', type: 'datamart', env_prefix: 'DATAMART3' });
  assert.equal(sixth.status, 409);
  assert.equal(sixth.data.error.code, 'supplier_limit');
  await setRouting(noRouting);
});

test('hold list groups held orders by number; bulk send to a supplier, mark delivered/failed/registering', async () => {
  await setRouting(noRouting);
  const a = await paidGuestOrder(mtn, '0241000040');
  const b = await paidGuestOrder(mtn, '0241000040');
  const c = await paidGuestOrder(mtn, '0241000050');
  const d = await paidGuestOrder(mtn, '0241000060');
  for (const r of [a, b, c, d]) assert.equal(await orderStatus(r), 'queued');

  const reg = await owner.post('/api/admin/orders/bulk', { references: [b], action: 'registering', note: 'First-time number' });
  assert.equal(reg.data.ok, 1);
  const holds = (await owner.get('/api/admin/holds?test=1')).data;
  const newestFirst = (l, k) => l.every((x, i) => !i || !x[k] || !l[i - 1][k] || Date.parse(l[i - 1][k]) >= Date.parse(x[k]));
  const at = (r) => holds.groups.flatMap((x) => x.orders).findIndex((o) => o.reference === r);
  assert.ok(at(d) >= 0 && at(d) < at(c) && at(c) < at(b) && at(b) < at(a), 'hold list: newest first');
  assert.ok((await owner.get('/api/admin/orders?queue=manual')).data.orders.length > 1);
  for (const u of ['', '?queue=review', '?queue=manual', '?queue=failed', '?queue=escalated']) assert.ok(newestFirst((await owner.get('/api/admin/orders' + u)).data.orders, 'createdAt'), 'newest first ' + u);
  const g = holds.groups.find((x) => x.phone === '0241000040');
  assert.equal(g.orders.length, 2);
  assert.equal(g.firstTime, true);
  assert.deepEqual(g.orders.map((o) => o.reason).sort(), ['registering', 'waiting_manual']);
  assert.ok(holds.suppliers.length === 0, 'sandbox connections are not offered as API suppliers');

  // Send both of that number's orders to a chosen supplier, plus one bad reference.
  const sent = await owner.post('/api/admin/orders/bulk', { references: [a, b, 'DDNOTREAL1'], action: 'send_to', supplier_id: S1, note: 'Route held MTN numbers' });
  assert.equal(sent.status, 200, JSON.stringify(sent.data));
  assert.equal(sent.data.ok, 2);
  assert.equal(sent.data.failed, 1);
  await mod.jobs.drainJobs();
  assert.equal(await orderStatus(a), 'successful');
  assert.equal(await orderStatus(b), 'successful');
  assert.deepEqual(await routeOf(a), { route_source: 'admin', code: 'sbx-a' });

  // Not connected / switched off suppliers are refused.
  await sql(`UPDATE suppliers SET is_enabled = false WHERE id = $1`, [S2]);
  const off = await owner.post('/api/admin/orders/bulk', { references: [c], action: 'send_to', supplier_id: S2, note: 'Try a switched off one' });
  assert.equal(off.data.failed, 1);
  await sql(`UPDATE suppliers SET is_enabled = true WHERE id = $1`, [S2]);

  const del = await owner.post('/api/admin/orders/bulk', { references: [c], action: 'delivered', note: 'Sent by hand from the portal' });
  const fail = await owner.post('/api/admin/orders/bulk', { references: [d], action: 'failed', note: 'Network rejected the number' });
  assert.equal(del.data.ok + fail.data.ok, 2);
  assert.equal(await orderStatus(c), 'successful');
  assert.equal(await orderStatus(d), 'failed');
  // The customer sees the new word at once.
  assert.equal(mod.orders.customerStatus(await orderStatus(c)).status, 'delivered');
  assert.equal(mod.orders.customerStatus(await orderStatus(d)).status, 'failed');
  const again = await owner.post('/api/admin/orders/bulk', { references: [c], action: 'failed', note: 'Too late, already delivered' });
  assert.equal(again.data.failed, 1);
  // Support staff cannot use bulk actions.
  assert.equal((await new Client().post('/api/admin/orders/bulk', { references: [c], action: 'failed', note: 'nope nope' })).status, 401);
});

test('an order leaves the hold list the moment it is being sent, and comes back if nobody took it', async () => {
  const r = await paidGuestOrder(mtn, '0241000077'); const id = (await sql('SELECT id FROM orders WHERE reference = $1', [r]))[0].id;
  const held = async () => { const d = (await owner.get('/api/admin/holds?test=1')).data; return { on: d.groups.some((g) => g.orders.some((o) => o.reference === r)), sending: d.sending }; };
  const before = await held(); assert.equal(before.on, true);
  const job = (run, status = 'pending') => sql(`INSERT INTO jobs (type, payload, status, run_at, locked_at) VALUES ('fulfil', $1, $2, now() + make_interval(secs => $3), now())`, [{ orderId: id }, status, run]);
  const clear = () => sql(`DELETE FROM jobs WHERE type = 'fulfil' AND payload->>'orderId' = $1`, [String(id)]);
  await clear(); await job(0); const now = await held(); assert.equal(now.on, false, 'being sent'); assert.equal(now.sending, before.sending + 1);
  await clear(); await job(-20, 'running'); assert.equal((await held()).on, false);
  await clear(); await job(600); assert.equal((await held()).on, true, 'waiting for a later try is still on hold');
  await clear(); await job(-900); assert.equal((await held()).on, true, 'stuck for 15 minutes is on hold');
  await clear(); await sql(`UPDATE orders SET status = 'processing' WHERE id = $1`, [id]); assert.equal((await held()).on, false);
});

test('hold status for customers shows only the typed number, masked, with no other people’s data', async () => {
  await setRouting(noRouting);
  const mine = await paidGuestOrder(mtn, '0241000070');
  await paidGuestOrder(mtn, '0241000080'); // someone else's held order
  await owner.post('/api/admin/orders/bulk', { references: [mine], action: 'registering', note: 'Being registered' });
  const r = await new Client().get('/api/public/hold-status?phone=0241000070');
  assert.equal(r.status, 200);
  assert.equal(r.data.onHold, true);
  assert.equal(r.data.phone, '024****070');
  assert.equal(r.data.orders.length, 1);
  assert.equal(r.data.orders[0].status, 'registering');
  const raw = JSON.stringify(r.data);
  for (const leak of ['0241000080', '0241000070', 'buyer@example.com', mine, 'reference', 'email', 'customer']) assert.ok(!raw.includes(leak), `leaked ${leak}`);
  const none = await new Client().get('/api/public/hold-status?phone=0241000099');
  assert.deepEqual([none.data.onHold, none.data.orders.length], [false, 0]);
  assert.equal((await new Client().get('/api/public/hold-status?phone=12345')).status, 400);
  // Agents' hold view is for agents only.
  const c = await customer();
  assert.equal((await c.get('/api/agent/holds')).status, 403);
});

test('cancelled orders show who cancelled; refunds list across suppliers with method, filters and CSV', async () => {
  await setRouting(noRouting);
  const c = await customer();
  assert.equal((await owner.post(`/api/admin/customers/${c.id}/wallet`, { amount_minor: 5000, reason: 'Test wallet credit' })).status, 200);
  const buy = async (phone) => {
    const o = await c.post('/api/checkout/orders', { idempotency_key: newKey(), product_id: mtn.id, network_code: 'MTN', recipient_phone: phone, payment_method: 'wallet' });
    assert.ok([200, 201].includes(o.status), JSON.stringify(o.data));
    await mod.jobs.drainJobs();
    return o.data.reference;
  };
  const x = await buy('0241000090');
  const y = await buy('0241000091');
  const other = await customer();
  assert.equal((await other.post(`/api/account/orders/${x}/cancel`, { reason: 'Not mine' })).status, 404);
  assert.equal((await c.post(`/api/account/orders/${x}/cancel`, { reason: 'Bought for the wrong number' })).status, 200);
  const adm = await owner.post('/api/admin/orders/bulk', { references: [y], action: 'cancel', note: 'Number cannot receive data' });
  assert.equal(adm.data.ok, 1, JSON.stringify(adm.data));

  const list = (await owner.get('/api/admin/cancelled')).data.cancelled;
  const byRef = Object.fromEntries(list.map((o) => [o.reference, o]));
  assert.equal(byRef[x].role, 'customer');
  assert.match(byRef[x].by, /^Buyer \d+$/);
  assert.equal(byRef[y].role, 'admin');
  assert.equal(byRef[y].by, 'Adonle Fameye');
  assert.deepEqual((await owner.get('/api/admin/cancelled?role=admin')).data.cancelled.map((o) => o.reference), [y]);

  const refunds = (await owner.get('/api/admin/refunds/all?method=wallet')).data;
  const rx = refunds.refunds.find((r) => r.reference === x);
  const ry = refunds.refunds.find((r) => r.reference === y);
  assert.equal(rx.status, 'requested');
  assert.equal(ry.status, 'processed', 'admin cancel of a wallet order refunds the wallet at once');
  assert.equal(ry.method, 'wallet');
  assert.equal((await c.get('/api/account/wallet')).data.balanceMinor, 5000 - 1000);
  assert.equal((await owner.get('/api/admin/refunds/all?method=paystack')).data.refunds.filter((r) => [x, y].includes(r.reference)).length, 0);

  // The search box: order number in any case, phone in any style, and nothing for a word that is not there.
  const find = async (v, path = 'refunds/all') => { const d = (await owner.get(`/api/admin/${path}?q=${encodeURIComponent(v)}`)).data; return (d.refunds ?? d.cancelled).map((r) => r.reference); };
  const ph = (await sql('SELECT recipient_phone FROM orders WHERE reference = $1', [y]))[0].recipient_phone;
  for (const p of ['refunds/all', 'cancelled']) {
    assert.deepEqual(await find(y.toLowerCase(), p), [y]);
    for (const v of [ph, ph.slice(-6), `+233 ${ph.slice(1, 3)} ${ph.slice(3, 6)} ${ph.slice(6)}`]) assert.ok((await find(v, p)).includes(y), `${p} ${v}`);
    for (const v of ['%', '_', "nobody'here"]) assert.deepEqual(await find(v, p), [], v);
  }
  const csv = await fetch(`${base}/api/admin/refunds/all?format=csv`, { headers: { Cookie: owner.cookie, 'X-Requested-With': 'datadeals' } });
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  const text = await csv.text();
  assert.match(text, /Refund,Order,Created,Status,Method/);
  assert.ok(text.includes(y));
  const ccsv = await fetch(`${base}/api/admin/cancelled?format=csv`, { headers: { Cookie: owner.cookie, 'X-Requested-With': 'datadeals' } });
  assert.match(await ccsv.text(), /Cancelled by,Role/);
  assert.equal(mod.orders.customerStatus('failed').status, 'failed');
});

test('messages: audience selection, promotional opt-out, SMS not connected, WhatsApp links; contacts export', async () => {
  const keen = await customer();
  const quiet = await customer();
  assert.equal((await quiet.post('/api/account/preferences', { promo_opt_out: true })).status, 200);
  const total = (await sql(`SELECT count(*)::int AS n FROM users WHERE role = 'customer' AND status = 'active'`))[0].n;

  const promo = (await owner.post('/api/admin/messages/preview', { audience: { type: 'all_customers' }, kind: 'promo', body: 'Weekend deal: 10% off MTN' })).data.preview;
  assert.equal(promo.total, total);
  assert.equal(promo.optedOut, (await sql(`SELECT count(*)::int AS n FROM users WHERE role = 'customer' AND promo_opt_out`))[0].n);
  assert.equal(promo.recipients, total - promo.optedOut);
  assert.equal(promo.sms.connected, false);
  const service = (await owner.post('/api/admin/messages/preview', { audience: { type: 'all_customers' }, kind: 'service', body: 'Delivery delays on MTN today' })).data.preview;
  assert.equal(service.optedOut, 0, 'order/delivery messages always go');

  const sms = await owner.post('/api/admin/messages/send', { audience: { type: 'all_customers' }, kind: 'promo', channels: ['in_app', 'sms'], title: 'Weekend deal', body: '10% off MTN this weekend' });
  assert.equal(sms.status, 409);
  assert.equal(sms.data.error.code, 'sms_not_connected');
  assert.equal((await sql(`SELECT count(*)::int AS n FROM message_campaigns`))[0].n, 0, 'nothing is sent or logged when SMS is not connected');

  const sent = await owner.post('/api/admin/messages/send', { audience: { type: 'all_customers' }, kind: 'promo', channels: ['in_app'], title: 'Weekend deal', body: '10% off MTN this weekend' });
  assert.equal(sent.status, 200, JSON.stringify(sent.data));
  const inbox = async (c) => (await c.get('/api/account/notifications')).data.notifications.filter((x) => x.title === 'Weekend deal').length;
  assert.equal(await inbox(keen), 1);
  assert.equal(await inbox(quiet), 0, 'opted-out customer gets no promotion');
  await owner.post('/api/admin/messages/send', { audience: { type: 'all_customers' }, kind: 'service', channels: ['in_app'], title: 'MTN delays', body: 'MTN deliveries are slower today' });
  assert.equal((await quiet.get('/api/account/notifications')).data.notifications.filter((x) => x.title === 'MTN delays').length, 1);

  const one = await owner.post('/api/admin/messages/send', { audience: { type: 'single', phone: keen.phone }, kind: 'service', channels: ['whatsapp'], title: 'Your order', body: 'Your bundle is on its way' });
  assert.equal(one.data.result.whatsapp.length, 1);
  assert.match(one.data.result.whatsapp[0].link, /^https:\/\/wa\.me\/233277700\d+\?text=/);
  // Recent buyers counts real (non-test) paid orders, one person per account or number.
  const preview = async () => (await owner.post('/api/admin/messages/preview', { audience: { type: 'recent_buyers', days: 7 }, kind: 'service', body: 'x' })).data.preview;
  assert.equal((await preview()).total, 0, 'test-mode orders are left out');
  await sql(`UPDATE orders SET is_test = false WHERE recipient_phone IN ('0241000040','0241000050')`);
  assert.equal((await preview()).total, 2);
  const log = (await owner.get('/api/admin/messages')).data;
  assert.equal(log.campaigns.length, 3);
  assert.equal(log.campaigns.find((x) => x.title === 'Weekend deal').opted_out >= 1, true);

  const contacts = (await owner.get('/api/admin/contacts?role=customers')).data;
  assert.ok(contacts.contacts.some((x) => x.phone === quiet.phone && x.promoOptOut));
  const csv = await (await fetch(`${base}/api/admin/contacts?format=csv&role=all`, { headers: { Cookie: owner.cookie, 'X-Requested-With': 'datadeals' } })).text();
  assert.match(csv, /Name,Phone,Email,Role,Store/);
  assert.ok(csv.includes(keen.phone));
});

test('brand colours, homepage text and logo apply site-wide; unreadable colours are refused', async () => {
  const cur = (await owner.get('/api/admin/settings')).data.settings.brand;
  const bad = await owner.put('/api/admin/settings/brand', { ...cur, primary: '#9FD3A8' });
  assert.equal(bad.status, 400);
  assert.match(JSON.stringify(bad.data), /hard to read/);
  const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000' + '1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');
  const up = await owner.post('/api/admin/assets', { kind: 'logo', data: `data:image/png;base64,${png.toString('base64')}` });
  assert.equal(up.status, 200, JSON.stringify(up.data));
  const fake = await owner.post('/api/admin/assets', { kind: 'logo', data: `data:image/png;base64,${Buffer.from('<svg onload=alert(1)>').toString('base64')}` });
  assert.equal(fake.status, 400);
  const ok = await owner.put('/api/admin/settings/brand', { primary: '#1E3A8A', accent: '#F5C542', short_name: 'Kente Data', logo_asset_id: up.data.id });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  const home = await owner.get('/api/admin/settings');
  const hp = home.data.settings.homepage;
  assert.equal((await owner.put('/api/admin/settings/homepage', { ...hp, headline: 'Data for every pocket', banner: { ...hp.banner, enabled: true, title: 'Free 1GB weekend', text: 'Buy 5GB, get 1GB', cta_label: 'Buy now', cta_url: '/data-bundles' } })).status, 200);

  const cfg = (await new Client().get('/api/public/config')).data;
  assert.deepEqual(cfg.brand, { primary: '#1E3A8A', accent: '#F5C542', shortName: 'Kente Data', logoUrl: `/api/public/media/${up.data.id}` });
  assert.equal(cfg.homepage.headline, 'Data for every pocket');
  assert.equal(cfg.homepage.banner.title, 'Free 1GB weekend');
  const html = await (await fetch(`${base}/`)).text();
  assert.match(html, /--aig-green:#1E3A8A/);
  assert.match(html, /--yellow:#F5C542/);
  assert.match(html, /<meta name="theme-color" content="#1E3A8A"/);
  const img = await fetch(`${base}${cfg.brand.logoUrl}`);
  assert.equal(img.headers.get('content-type'), 'image/png');
  // Back to AIG colours: no override is injected.
  assert.equal((await owner.put('/api/admin/settings/brand', { ...cur, text: { words: 110, headings: 130 } })).status, 200);
  assert.match(await (await fetch(`${base}/`)).text(), /--site-ts:1\.1;--hs:1\.3/); assert.match(await (await fetch(`${base}/data-bundles`)).text(), /--site-ts:1\.1/);
  assert.equal((await owner.put('/api/admin/settings/brand', { ...cur, text: { words: 300, headings: 100 } })).status, 400, 'only the sizes that fit a phone');
  assert.equal((await owner.put('/api/admin/settings/brand', cur)).status, 200);
  assert.doesNotMatch(await (await fetch(`${base}/`)).text(), /brand-colours|text-size/);
  assert.equal(web.brandCss({ primary: '#0D4F38', accent: '#FFC800' }), '');
  // Pages editor: custom text replaces the built-in page.
  const pages = (await owner.get('/api/admin/settings')).data.settings.pages;
  await owner.put('/api/admin/settings/pages', { ...pages, about: '## Who we are\nAIG Data sells bundles.' });
  assert.equal((await new Client().get('/api/public/page/about')).data.text, '## Who we are\nAIG Data sells bundles.');
});

test('two-step verification: setup, login needs the code, codes cannot be replayed, backup codes, enforcement, hidden admin path', async () => {
  const start2 = await owner.post('/api/admin/security/2fa/start');
  assert.equal(start2.status, 200);
  const secret = start2.data.secret;
  assert.match(start2.data.uri, /^otpauth:\/\/totp\//);
  assert.equal((await owner.post('/api/admin/security/2fa/confirm', { code: '000000' })).status, 400);
  const now = totp.currentStep();
  const conf = await owner.post('/api/admin/security/2fa/confirm', { code: totp.totpAt(secret, now) });
  assert.equal(conf.status, 200, JSON.stringify(conf.data));
  assert.equal(conf.data.backupCodes.length, 10);
  const stored = (await sql(`SELECT totp_secret_enc FROM users WHERE email = 'adonle@example.com'`))[0].totp_secret_enc;
  assert.ok(stored && !stored.includes(secret), 'secret is stored encrypted');

  const fresh = new Client();
  const step1 = await fresh.post('/api/auth/login', { email: 'adonle@example.com', password: 'Str0ngPassw0rd' });
  assert.equal(step1.status, 200);
  assert.equal(step1.data.twoFactor, true);
  assert.equal((await fresh.get('/api/admin/me')).status, 401, 'no session before the second step');
  assert.equal((await fresh.post('/api/auth/login/2fa', { challenge: step1.data.challenge, code: '123456' })).status, 401);
  const code = totp.totpAt(secret, now + 1);
  const ok = await fresh.post('/api/auth/login/2fa', { challenge: step1.data.challenge, code });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal((await fresh.get('/api/admin/me')).status, 200);
  // The same code cannot open a second session.
  const again = new Client();
  const ch = (await again.post('/api/auth/login', { email: 'adonle@example.com', password: 'Str0ngPassw0rd' })).data.challenge;
  assert.equal((await again.post('/api/auth/login/2fa', { challenge: ch, code })).status, 401);
  // A backup code works once.
  const bc = conf.data.backupCodes[0];
  assert.equal((await again.post('/api/auth/login/2fa', { challenge: ch, code: bc })).status, 200);
  const third = new Client();
  const ch3 = (await third.post('/api/auth/login', { email: 'adonle@example.com', password: 'Str0ngPassw0rd' })).data.challenge;
  assert.equal((await third.post('/api/auth/login/2fa', { challenge: ch3, code: bc })).status, 401);

  // Require two-step for owners/admins: a new admin without it can only reach the setup screens.
  const token = randomBytes(24).toString('base64url');
  await sql(`INSERT INTO admin_invites (token_hash, role, label, expires_at) VALUES ($1,'admin','test', now() + interval '1 day')`, [createHash('sha256').update(token).digest('hex')]);
  const admin = new Client();
  assert.equal((await admin.post(`/api/auth/invite/${token}`, { full_name: 'Efo Admin', email: 'efo@example.com', phone: '0241119999', password: 'Str0ngPassw0rd' })).status, 201);
  assert.equal((await admin.get('/api/admin/orders')).status, 200);
  assert.equal((await admin.put('/api/admin/security/require', { require_staff_2fa: true })).status, 403, 'only owners');
  assert.equal((await fresh.put('/api/admin/security/require', { require_staff_2fa: true })).status, 200);
  const blocked = await admin.get('/api/admin/orders');
  assert.equal(blocked.status, 403);
  assert.equal(blocked.data.error.code, 'two_factor_setup_required');
  assert.equal((await admin.get('/api/admin/security')).status, 200);
  assert.equal((await fresh.get('/api/admin/orders')).status, 200, 'owner with two-step continues');
  assert.equal((await fresh.post('/api/admin/security/2fa/disable', { password: 'Str0ngPassw0rd', code: conf.data.backupCodes[1] })).status, 409, 'cannot switch off while required');
  await fresh.put('/api/admin/security/require', { require_staff_2fa: false });
  assert.equal((await admin.get('/api/admin/orders')).status, 200);

  // Hidden admin path: /admin is "not found" for visitors and sends staff on to the hidden path.
  const visitor = await fetch(`${base}/admin`, { redirect: 'manual' });
  assert.equal(visitor.status, 404);
  assert.doesNotMatch(await visitor.text(), /dd-ab/);
  const staff = await fetch(`${base}/admin/orders`, { redirect: 'manual', headers: { Cookie: fresh.cookie } });
  assert.equal(staff.status, 302);
  const hidden = staff.headers.get('location');
  assert.equal(hidden, `${web.adminPath()}/orders`);
  assert.notEqual(web.adminPath(), '/admin');
  const page = await fetch(`${base}${hidden}`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<meta name="dd-ab" content="\/office-[0-9a-f]{10}">/);
  assert.doesNotMatch(await (await fetch(`${base}/`)).text(), /office-/);
});
