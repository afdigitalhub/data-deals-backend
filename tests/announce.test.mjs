import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, sql, Client, makeOwner, liveDataProduct, checkout } from './helpers.mjs';

const numbers = await import('../dist/server/services/numbers.js');
let owner; let product; let n = 0;
before(async () => { await start(); owner = await makeOwner(); product = await liveDataProduct(owner, { price_minor: 1000 }); });
after(async () => { numbers.setSupplierNumberCheck(null); await stop(); });

async function person(name) {
  n++;
  const c = new Client();
  const r = await c.post('/api/auth/register', { full_name: name, email: `ann${n}@example.com`, phone: `02402000${String(n).padStart(2, '0')}`, password: 'Kelewele24x' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  c.id = r.data.user.id;
  return c;
}
async function agent(slug, parentSlug) {
  const c = await person(slug);
  const r = await c.post('/api/agent/apply', { store_name: `${slug} Data`, whatsapp: '0241112233', slug, ...(parentSlug ? { parent_slug: parentSlug } : {}) });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  if (r.data.agent.status === 'pending') assert.equal((await owner.post(`/api/admin/agents/${r.data.agent.id}/status`, { action: 'approve', note: 'Looks good' })).status, 200);
  return c;
}

test('announcement banners: owner writes them, agents and resellers see only theirs', async () => {
  const ag = await agent('annagent');
  const rs = await agent('annreseller', 'annagent');
  const cu = await person('Plain Customer');
  const item = (id, extra) => ({ id, title: 'T ' + id, text: 'Message ' + id, audience: 'all', tone: 'green', active: true, ...extra });
  const put = await owner.put('/api/admin/agent-announcements', { items: [
    item('everyone', {}), item('agentsonly', { audience: 'agents', tone: 'gold', link_label: 'Read', link_url: '/agent/products' }),
    item('resellersonly', { audience: 'resellers', tone: 'blue' }), item('off', { active: false }), item('old', { ends_at: '2020-01-01T00:00:00Z' }),
  ] });
  assert.equal(put.status, 200, JSON.stringify(put.data));
  const ids = async (c) => (await c.get('/api/agent/announcements')).data.items.map((x) => x.id).sort();
  assert.deepEqual(await ids(ag), ['agentsonly', 'everyone']);
  assert.deepEqual(await ids(rs), ['everyone', 'resellersonly']);
  assert.notEqual((await cu.get('/api/agent/announcements')).status, 200);
  assert.notEqual((await cu.put('/api/admin/agent-announcements', { items: [] })).status, 200);
  assert.notEqual((await ag.put('/api/admin/agent-announcements', { items: [] })).status, 200);
  assert.equal((await owner.put('/api/admin/agent-announcements', { items: [item('x', { link_url: 'javascript:alert(1)' })] })).status, 400);
  assert.equal((await owner.put('/api/admin/agent-announcements', { items: [item('x', { text: '' })] })).status, 400);
});

test('blocked numbers are recorded for the admin, once per try, and only the admin can see them', async () => {
  numbers.setSupplierNumberCheck(async (phone) => (phone === '0241999001' ? 'not_verified' : null));
  const c = new Client();
  const chk = await c.post('/api/checkout/recipient-check', { phone: '0241999001', network: 'MTN' });
  assert.equal(chk.data.blocked, true);
  await c.post('/api/checkout/recipient-check', { phone: '0241999001', network: 'MTN' }); // typed again at once: still one try
  const buy = await checkout(new Client(), product, { recipient_phone: '0241999001' });
  assert.equal(buy.status, 422);
  assert.equal(buy.data.error.code, 'number_unverified');
  const ok = await c.post('/api/checkout/recipient-check', { phone: '0241999002', network: 'MTN' });
  assert.equal(ok.data.blocked, false);
  const list = await owner.get('/api/admin/blocked-numbers');
  assert.equal(list.status, 200);
  assert.equal(list.data.items.length, 1);
  assert.equal(list.data.items[0].phone, '0241999001');
  assert.equal(list.data.items[0].attempts, 1);
  assert.equal((await owner.get('/api/admin/blocked-numbers?q=999001')).data.items.length, 1);
  assert.equal((await owner.get('/api/admin/blocked-numbers?q=555')).data.items.length, 0);
  const cu = await person('Another Customer');
  assert.notEqual((await cu.get('/api/admin/blocked-numbers')).status, 200);
  assert.notEqual((await new Client().get('/api/admin/blocked-numbers')).status, 200);
  await sql(`UPDATE blocked_numbers SET last_seen = now() - interval '5 minutes'`);
  await checkout(new Client(), product, { recipient_phone: '0241999001' });
  assert.equal((await owner.get('/api/admin/blocked-numbers')).data.items[0].attempts, 2);
});

test('unverified numbers are still saved when the block is switched off (marked let through)', async () => {
  numbers.setSupplierNumberCheck(async (phone) => (phone === '0241999003' ? 'not_verified' : null));
  await sql(`INSERT INTO settings (key, value) VALUES ('limits', '{"block_unverified": false}') ON CONFLICT (key) DO UPDATE SET value = settings.value || '{"block_unverified": false}'::jsonb`);
  (await import('../dist/server/services/settings.js')).clearSettingsCache();
  const chk = await new Client().post('/api/checkout/recipient-check', { phone: '0241999003', network: 'MTN' });
  assert.equal(chk.data.blocked, false);
  const buy = await checkout(new Client(), product, { recipient_phone: '0241999003' });
  assert.equal(buy.status, 200, JSON.stringify(buy.data));
  const it = (await owner.get('/api/admin/blocked-numbers?q=999003')).data.items;
  assert.equal(it.length, 1);
  assert.equal(it[0].blocked, false);
});

test('a pop-up announcement is marked as one, and a switched off one is not sent', async () => {
  const base = { title: 'Hi', text: 'Hello all', audience: 'everyone', tone: 'green' };
  const put = await owner.put('/api/admin/agent-announcements', { items: [{ id: 'pop', ...base, show: 'popup', active: true }, { id: 'line', ...base, active: true }, { id: 'offpop', ...base, show: 'popup', active: false }] }); assert.equal(put.status, 200, JSON.stringify(put.data));
  const r = (await new Client().get('/api/public/announcements')).data.items; assert.deepEqual(r.map((x) => [x.id, x.show]), [['pop', 'popup'], ['line', 'bar']]);
  assert.equal((await owner.put('/api/admin/agent-announcements', { items: [{ id: 'bad', ...base, show: 'x', active: true }] })).status, 400);
});
