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
  assert.match(await og('/store/logo-shop'), /app-icon\.png$/);
  const png = readFileSync(new URL('../web/public/icons/icon-192.png', import.meta.url)); const save = (logo) => c.patch('/api/agent/store', { store_name: 'Logo Shop', whatsapp: '0245551234', store_open: true, logo });
  const r = await save(`data:image/png;base64,${png.toString('base64')}`); assert.equal(r.status, 200, JSON.stringify(r.data));
  const url = await og('/store/logo-shop'); assert.match(url, /\/store-logo\/logo-shop\.png\?v=[0-9a-f]{8}$/); assert.equal(await og('/join/logo-shop'), url);
  const img = await fetch(base + url.slice(url.indexOf('/store-logo/'))); assert.equal(img.headers.get('content-type'), 'image/png'); assert.ok(Buffer.from(await img.arrayBuffer()).equals(png));
  assert.match(await og('/'), /app-icon\.png$/, 'the main site link is unchanged');
  assert.equal((await save(null)).status, 200); assert.match(await og('/store/logo-shop'), /app-icon\.png$/);
});

test('a renamed store link: the old name still opens the store, nobody else can take it, and the top banner can be off', async () => {
  const file = readFileSync(new URL('../server/db/migrations/076_store_link_name.sql', import.meta.url), 'utf8');
  await sql(`UPDATE agents SET slug = 'richy-s-data-hub' WHERE slug = 'logo-shop'`);
  await sql(file); await sql(file);
  const g = new Client(); const now = (await g.get('/api/store/richie-s-data-center')).data.store; const old = (await g.get('/api/store/richy-s-data-hub')).data.store;
  assert.equal(now.slug, 'richie-s-data-center'); assert.equal(old.slug, 'richie-s-data-center'); assert.equal(now.banner, false);
  assert.equal((await g.get('/api/join/richy-s-data-hub')).status, 200); assert.match(await (await fetch(`${base}/store/richy-s-data-hub`)).text(), /Logo Shop \| Cheap data bundles/);
  const o = new Client(); await o.post('/api/auth/register', { full_name: 'Other Person', email: 'other@example.com', phone: '0245559876', password: 'Str0ngPassw0rd', accept_terms: true });
  assert.equal((await o.get('/api/agent/slug-check?slug=richy-s-data-hub')).data.ok, false);
  assert.equal((await o.post('/api/agent/apply', { store_name: 'Copy Cat', whatsapp: '0245559876', slug: 'richy-s-data-hub' })).status, 409);
  const c = new Client(); await c.post('/api/auth/login', { identifier: 'logo@example.com', email: 'logo@example.com', password: 'Str0ngPassw0rd' });
  const r = await c.patch('/api/agent/store', { store_name: 'Logo Shop', whatsapp: '0245551234', store_open: true, store_banner: true }); assert.equal(r.status, 200); assert.equal(r.data.agent.banner, true);
  assert.equal((await c.patch('/api/agent/store', { store_name: 'Logo Shop', whatsapp: '0245551234', store_open: true })).data.agent.banner, true, 'left alone when not sent');
});
test('the rename does nothing when the new name belongs to another store', async () => {
  const file = readFileSync(new URL('../server/db/migrations/076_store_link_name.sql', import.meta.url), 'utf8');
  await sql(`DELETE FROM agent_old_slugs`); const u = (await sql(`SELECT id FROM users WHERE email = 'other@example.com'`))[0].id;
  await sql(`INSERT INTO agents (user_id, name, phone, referral_code, store_name, slug, whatsapp, status) VALUES ($1,'Other','0245559876','OTH1','Other','richy-s-data-hub','0245559876','active')`, [u]);
  await sql(file); assert.equal((await sql(`SELECT count(*)::int AS n FROM agents WHERE slug IN ('richy-s-data-hub','richie-s-data-center')`))[0].n, 2); assert.equal((await sql('SELECT count(*)::int AS n FROM agent_old_slugs'))[0].n, 0);
});
