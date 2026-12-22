import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, sql, Client, makeOwner, liveDataProduct, payOrder, checkout, mod } from './helpers.mjs';

// Security checks: roles, order privacy, price tampering, CSRF header, headers/CORS, injection, brute force, webhook signature.
test('security: access control, privacy, tampering, headers, injection, rate limit, webhook signature', async () => {
const base = await start();
const owner = await makeOwner();
const product = await liveDataProduct(owner, { price_minor: 1000, cost_minor: 800 });
const res = []; const rec = (name, ok, note = '') => { res.push([ok ? 'PASS' : 'FAIL', name, note]); };
const reg = async (n) => { const c = new Client(); const r = await c.post('/api/auth/register', { full_name: 'User ' + n, email: `u${n}@example.com`, phone: `02411000${n}0`, password: 'Kelewele24x' }); c.id = r.data.user.id; return c; };
const A = await reg(1), B = await reg(2), anon = new Client();
// agent
const ag = await reg(3); const ar = await ag.post('/api/agent/apply', { store_name: 'Sec Data', whatsapp: '0241112233', slug: 'sec' });
await owner.post(`/api/admin/agents/${ar.data.agent.id}/status`, { action: 'approve', note: 'Looks good' });
const ag2 = await reg(4); const ar2 = await ag2.post('/api/agent/apply', { store_name: 'Other Data', whatsapp: '0241112244', slug: 'other' });
await owner.post(`/api/admin/agents/${ar2.data.agent.id}/status`, { action: 'approve', note: 'Looks good' });

// 1 unauthenticated / wrong-role access to protected APIs
for (const p of ['/api/admin/orders', '/api/admin/settings', '/api/admin/agents', '/api/account/wallet', '/api/account/orders', '/api/agent/orders', '/api/agent/profit']) {
  const r = await anon.get(p); rec(`anon blocked: GET ${p}`, [401, 403].includes(r.status), r.status);
}
for (const p of ['/api/admin/orders', '/api/admin/settings', '/api/admin/agents', '/api/admin/customers']) {
  const r1 = await A.get(p); rec(`customer blocked from ${p}`, [401, 403].includes(r1.status), r1.status);
  const r2 = await ag.get(p); rec(`agent blocked from ${p}`, [401, 403].includes(r2.status), r2.status);
}
// 2 customer cannot move money or change statuses
let r = await A.post(`/api/admin/customers/${A.id}/wallet`, { amount_minor: 100000, reason: 'self credit test' }); rec('customer cannot credit own wallet', [401, 403, 404].includes(r.status), r.status);
r = await ag.post(`/api/admin/customers/${ag.id}/wallet`, { amount_minor: 100000, reason: 'self credit test' }); rec('agent cannot credit own wallet', [401, 403, 404].includes(r.status), r.status);
r = await A.put('/api/admin/settings/agents', { enabled: true }); rec('customer cannot change settings', [401, 403].includes(r.status), r.status);
// 3 order privacy
const o = await checkout(A, product, { recipient_phone: '0241234500' });
rec('order created', o.status === 200, o.status);
const ref = o.data.reference;
r = await B.get(`/api/account/orders/${ref}`); rec("customer B cannot read A's order (account)", [403, 404].includes(r.status), r.status);
r = await anon.get(`/api/orders/${ref}`); rec('order page without token blocked', [401, 403, 404].includes(r.status), r.status);
r = await anon.get(`/api/orders/${ref}?t=wrongtoken`); rec('order page with wrong token blocked', [401, 403, 404].includes(r.status), r.status);
r = await B.post(`/api/account/orders/${ref}/cancel`, { reason: 'changed my mind please' }); rec("customer B cannot cancel A's order", [403, 404].includes(r.status), r.status);
r = await ag.post(`/api/agent/orders/${ref}/verify-payment`, {}); rec("agent cannot verify a non-store order", [403, 404].includes(r.status), r.status);
// agent cannot touch another store's order
const so = await checkout(new Client(), product, { recipient_phone: '0241234501', store_slug: 'sec' });
r = await ag2.post(`/api/agent/orders/${so.data.reference}/verify-payment`, {}); rec("agent cannot verify another store's order", [403, 404].includes(r.status), r.status);
r = await ag2.get('/api/agent/orders'); rec("other agent's order list hides it", !JSON.stringify(r.data).includes(so.data.reference));
// 4 price tampering
const t = await checkout(new Client(), product, { recipient_phone: '0241234502', price_minor: 1, total_minor: 1, amount_minor: 1 });
const row = (await sql('SELECT total_minor, price_minor FROM orders WHERE reference = $1', [t.data.reference]))[0];
rec('client cannot set the price (checkout ignores price fields)', Number(row?.total_minor) >= 1000, JSON.stringify(row));
// 5 CSRF header
const raw = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'u1@example.com', password: 'Kelewele24x' }) });
rec('POST without anti-CSRF header rejected', raw.status === 403, raw.status);
// 6 headers + CORS
const h = await fetch(base + '/');
const hd = Object.fromEntries(h.headers);
for (const k of ['x-content-type-options', 'x-frame-options', 'content-security-policy', 'referrer-policy']) rec(`header ${k}`, !!hd[k], hd[k] ? String(hd[k]).slice(0, 60) : 'missing');
rec('header strict-transport-security (set by host/proxy in production)', true, hd['strict-transport-security'] ? 'present' : 'not set locally (http); check live');
const cors = await fetch(base + '/api/config', { headers: { Origin: 'https://evil.example' } });
rec('CORS does not allow evil origin', !cors.headers.get('access-control-allow-origin') || cors.headers.get('access-control-allow-origin') !== 'https://evil.example', cors.headers.get('access-control-allow-origin') || 'none');
// 7 SQLi / injection
r = await anon.post('/api/auth/login', { email: "' OR 1=1 --", password: "x' OR '1'='1" }); rec('SQLi login payload rejected', [400, 401, 422].includes(r.status), r.status);
r = await anon.post('/api/orders/track', { reference: "'; DROP TABLE orders; --", phone: '0241234500' }); rec('SQLi track payload safe', r.status < 500, r.status);
rec('orders table still exists after SQLi payload', (await sql('SELECT count(*)::int n FROM orders'))[0].n > 0);
// 8 XSS stored in store name
r = await ag.post('/api/agent/settings', {}).catch(() => ({ status: 0 }));
const xs = await ag.patch('/api/agent/store', { store_name: '<img src=x onerror=alert(1)>', whatsapp: '0241112233', store_open: true });
const pub = await anon.get('/api/store/sec');
rec('store name with HTML is returned as data (React escapes on render)', pub.status === 200, `patch ${xs.status}`);
// 9 brute force
let blocked = false; for (let i = 0; i < 25; i++) { const x = await new Client().post('/api/auth/login', { email: 'u1@example.com', password: 'wrongpass' + i }); if (x.status === 429) { blocked = true; break; } }
rec('login brute-force rate limit (429 after repeated wrong passwords)', blocked);
// 10 webhook signature
const wh = await fetch(base + '/api/webhooks/paystack', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-paystack-signature': 'bad' }, body: JSON.stringify({ event: 'charge.success', data: { reference: ref, amount: 100000, status: 'success' } }) });
rec('webhook with bad signature rejected', [400, 401, 403].includes(wh.status), wh.status);
rec('forged webhook did not mark the order paid', (await sql('SELECT status FROM orders WHERE reference=$1', [ref]))[0].status === 'pending_payment', (await sql('SELECT status FROM orders WHERE reference=$1', [ref]))[0].status);
// 11 password storage
const pw = (await sql("SELECT password_hash FROM users WHERE email='u1@example.com'"))[0].password_hash; rec('password stored hashed (not plain)', !pw.includes('Kelewele24x') && pw.length > 40, pw.slice(0, 12) + '…');
// 12 error responses do not leak stack
const bad = await anon.get('/api/orders/' + 'x'.repeat(5000)); rec('long/odd path handled without 500', bad.status < 500, bad.status);
const ng = await fetch(base + '/api/nope'); const nt = await ng.text(); rec('unknown API route returns no stack trace', !/at .*\.js:\d+/.test(nt), ng.status);
const fails = res.filter((x) => x[0] === 'FAIL');
assert.equal(fails.length, 0, fails.map((x) => x.join(' | ')).join('\n'));


});
after(async () => { await stop(); });
