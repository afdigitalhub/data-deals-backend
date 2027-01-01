// The sections the owner asked for on the wheel, and a checkout without the lines he asked us to take off.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const { start, stop, sql, makeOwner, liveDataProduct, Client } = await import('./helpers.mjs');
const { pickPrize, winPercent } = await import('../dist/server/services/rewards.js');
let owner, p; test.before(async () => { await start(); owner = await makeOwner(); p = await liveDataProduct(owner); }); test.after(stop);
const spin = async () => (await sql(`SELECT value->'spin' AS s FROM settings WHERE key = 'rewards'`))[0].s;

test('sections in his order, still off, budget kept, old prizes saved, accepted by the office form', async () => {
  const s = await spin(); assert.deepEqual(s.prizes.map((x) => x.label), ['1GB', 'Try again', '1GB', '3GB', 'Try again', '2GB']); assert.equal(s.enabled, false); assert.ok(s.daily_budget_minor > 0);
  assert.ok((await sql(`SELECT jsonb_array_length(value) AS n FROM settings WHERE key = 'spin_prizes_before_075'`))[0].n >= 2); assert.equal(winPercent(s.prizes), 2);
  const cur = (await owner.get('/api/admin/settings')).data.settings.rewards; assert.equal((await owner.put('/api/admin/settings/rewards', cur)).status, 200);
  await sql(readFileSync(new URL('../server/db/migrations/075_wheel_sections.sql', import.meta.url), 'utf8')); assert.ok((await sql(`SELECT value::text AS t FROM settings WHERE key = 'spin_prizes_before_075'`))[0].t.includes('wallet'), 'running it twice keeps the first copy');
  const n = {}; for (let i = 0; i < 20000; i++) { const x = pickPrize(s.prizes); n[x.kind] = (n[x.kind] || 0) + 1; } assert.ok(n.free_bundle > 250 && n.free_bundle < 560, JSON.stringify(n));
});
test('the promo box only shows when a code could be used', async () => {
  const q = async (c, x = {}) => (await c.post('/api/checkout/quote', { product_id: p.id, recipient_phone: '0241234567', ...x })).data.quote.hasCodes; const g = new Client();
  await sql('UPDATE promo_codes SET active = false'); assert.equal(await q(g), false);
  await sql(`INSERT INTO promo_codes (code, kind, value, personal_phone, source) VALUES ('MINE1','percent',1000,'0241234567','spin')`); assert.equal(await q(g), true); assert.equal(await q(g, { recipient_phone: '0241234568' }), false, 'somebody else\'s code');
  await sql(`UPDATE promo_codes SET expires_at = now() - interval '1 day' WHERE code = 'MINE1'`); assert.equal(await q(g), false);
  await sql(`INSERT INTO promo_codes (code, kind, value, source) VALUES ('SHOP1','percent',1000,'admin')`); assert.equal(await q(g), true);
});
