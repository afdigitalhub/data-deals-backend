// A shared store link shows that store's own logo; a store without one shows the official logo.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const { start, stop, sql, Client } = await import('./helpers.mjs');
let base; test.before(async () => { base = await start(); }); test.after(stop);
const og = async (p) => (/og:image" content="([^"]+)"/.exec(await (await fetch(base + p)).text()) || [])[1];

test('the store link and join link show the store logo after it is saved, and the official one after it is removed', async () => {
  const c = new Client(); await c.post('/api/auth/register', { full_name: 'Logo Seller', email: 'logo@example.com', phone: '0245551234', password: 'Str0ngPassw0rd', accept_terms: true });
  const u = (await sql(`SELECT id FROM users WHERE email = 'logo@example.com'`))[0].id;
  await sql(`INSERT INTO agents (user_id, name, phone, referral_code, store_name, slug, whatsapp, status, approved_at) VALUES ($1,'Logo Seller','0245551234','LOGO1','Logo Shop','logo-shop','0245551234','active',now())`, [u]);
  assert.match(await og('/store/logo-shop'), /app-icon\.png$/); assert.equal((await fetch(`${base}/api/store/logo-shop/logo`)).status, 404);
  const png = readFileSync(new URL('../web/public/icons/icon-192.png', import.meta.url)); const save = (logo) => c.patch('/api/agent/store', { store_name: 'Logo Shop', whatsapp: '0245551234', store_open: true, logo });
  const r = await save(`data:image/png;base64,${png.toString('base64')}`); assert.equal(r.status, 200, JSON.stringify(r.data));
  const url = await og('/store/logo-shop'); assert.match(url, /\/api\/store\/logo-shop\/logo\?v=[0-9a-f]{8}$/); assert.equal(await og('/join/logo-shop'), url);
  const img = await fetch(base + url.slice(url.indexOf('/api/'))); assert.equal(img.headers.get('content-type'), 'image/png'); assert.ok(Buffer.from(await img.arrayBuffer()).equals(png));
  assert.match(await og('/'), /app-icon\.png$/, 'the main site link is unchanged');
  assert.match(await (await fetch(`${base}/robots.txt`)).text(), /Allow: \/api\/store\/\*\/logo/);
  assert.equal((await save(null)).status, 200); assert.match(await og('/store/logo-shop'), /app-icon\.png$/);
});
