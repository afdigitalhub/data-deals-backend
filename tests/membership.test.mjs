// Stage 11: membership card (tier, rank, payment code, saved MoMo), leaderboard modes and minimum, menu by role.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { start, stop, sql, Client, makeOwner, liveDataProduct, payOrder, newKey, mod } from './helpers.mjs';

const mem = await import('../dist/server/services/membership.js');
let owner; let product; let n = 0; const people = {};
before(async () => {
  await start();
  owner = await makeOwner();
  product = await liveDataProduct(owner, { name: '2GB', price_minor: 1000 });
  const s = (await owner.get('/api/admin/settings')).data.settings;
  await owner.put('/api/admin/settings/wallet', { ...s.wallet, enabled: true });
  await owner.put('/api/admin/settings/rewards', { ...s.rewards, leaderboard: { enabled: true, metric: 'amount', reward_note: 'Top buyer wins GHS 20 credit', min_qualify_minor: 0 } });
});
after(async () => { await stop(); });

async function customer(name) {
  n++;
  const c = new Client();
  c.phone = `02488800${String(n).padStart(2, '0')}`;
  const r = await c.post('/api/auth/register', { full_name: name, email: `m${n}@example.com`, phone: c.phone, password: 'Kelewele24x' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  c.id = r.data.user.id;
  return c;
}
async function delivered(c, count, lastWeek = false) {
  for (let i = 0; i < count; i++) {
    const o = await c.post('/api/checkout/orders', { idempotency_key: newKey(), product_id: product.id, network_code: 'MTN', recipient_phone: c.phone, email: 'x@example.com' });
    assert.equal(o.status < 300, true, JSON.stringify(o.data));
    await payOrder(o.data.reference); await mod.jobs.drainJobs();
    assert.equal((await owner.post(`/api/admin/orders/${o.data.reference}/record-delivery`, { note: 'Sent via the portal', confirm: true })).status, 200);
    if (lastWeek) {
      // Move it into last week (the week starts on Sunday, Ghana time).
      await sql(`UPDATE orders SET delivered_at = (date_trunc('week', (now() AT TIME ZONE 'Africa/Accra') + interval '1 day') - interval '1 day') AT TIME ZONE 'Africa/Accra' - interval '3 days',
        paid_at = (date_trunc('week', (now() AT TIME ZONE 'Africa/Accra') + interval '1 day') - interval '1 day') AT TIME ZONE 'Africa/Accra' - interval '3 days' WHERE reference = $1`, [o.data.reference]);
    }
  }
}

test('tiers: thresholds, next tier and progress', () => {
  const t = { window_days: 90, silver_minor: 20000, gold_minor: 100000, platinum_minor: 300000 };
  assert.deepEqual([mem.tierFor(0, t).tier, mem.tierFor(19999, t).tier, mem.tierFor(20000, t).tier, mem.tierFor(150000, t).tier, mem.tierFor(300000, t).tier], ['bronze', 'bronze', 'silver', 'gold', 'platinum']);
  const b = mem.tierFor(5000, t);
  assert.equal(b.next, 'silver'); assert.equal(b.toNextMinor, 15000); assert.equal(b.progress, 0.25);
  const p = mem.tierFor(400000, t);
  assert.equal(p.next, null); assert.equal(p.toNextMinor, 0); assert.equal(p.progress, 1);
});

test('seed: three buyers across this week and last week', async () => {
  people.A = await customer('Ama Asante'); people.B = await customer('Kojo Boateng'); people.C = await customer('Esi Coffie');
  await delivered(people.A, 1, true); await delivered(people.A, 3);
  await delivered(people.B, 1);
  await delivered(people.C, 5, true); await delivered(people.C, 4);
  mem.clearLeaderboardCache();
});

test('membership: rank by all-time delivered spend, tier and next step, success rate, admin-editable thresholds', async () => {
  const m = (c) => c.get('/api/account/membership').then((r) => r.data.membership);
  const [a, b, c] = [await m(people.A), await m(people.B), await m(people.C)];
  assert.deepEqual([c.rank, a.rank, b.rank], [1, 2, 3]);
  assert.equal(a.rankOf, 3);
  assert.equal(c.spentMinor, 9000);
  assert.equal(c.tier.tier, 'bronze');
  assert.equal(c.tier.toNextMinor, 11000);
  assert.equal(c.tier.ordersToNext, 11, '11 more orders of about GHS 10');
  assert.equal(a.successPct, 100);
  const nobody = await customer('New Person');
  assert.equal((await m(nobody)).rank, null);
  // Admin lowers Silver: C becomes Silver.
  const s = (await owner.get('/api/admin/settings')).data.settings.rewards;
  assert.equal((await owner.put('/api/admin/settings/rewards', { ...s, tiers: { window_days: 90, silver_minor: 5000, gold_minor: 50000, platinum_minor: 100000 } })).status, 200);
  mod.settings.clearSettingsCache();
  assert.equal((await m(people.C)).tier.tier, 'silver');
  assert.equal((await owner.put('/api/admin/settings/rewards', { ...s, tiers: { window_days: 90, silver_minor: 60000, gold_minor: 50000, platinum_minor: 100000 } })).status, 400, 'silver above gold is refused');
});

test('payment code: made on request, kept, unique per person', async () => {
  const c1 = (await people.A.post('/api/account/payment-code')).data.paymentCode;
  const c2 = (await people.A.post('/api/account/payment-code')).data.paymentCode;
  const c3 = (await people.B.post('/api/account/payment-code')).data.paymentCode;
  assert.match(c1, /^AIG[A-Z0-9]{6}$/);
  assert.equal(c1, c2, 'the same code every time');
  assert.notEqual(c1, c3);
  await assert.rejects(sql('UPDATE users SET payment_code = $1 WHERE id = $2', [c1, people.B.id]), 'database refuses a duplicate');
  assert.equal((await people.A.get('/api/account/membership')).data.membership.paymentCode, c1);
});

test('saved MoMo numbers: add, duplicate refused, at most five, remove; only your own', async () => {
  const add = (num) => people.A.post('/api/account/momo', { network: 'MTN', number: num, label: 'Mine' });
  assert.equal((await add('0244111001')).status, 201);
  assert.equal((await add('0244111001')).status, 409);
  for (const x of ['0244111002', '0244111003', '0244111004', '0244111005']) assert.equal((await add(x)).status, 201);
  assert.equal((await add('0244111006')).status, 409, 'five at most');
  const list = (await people.A.get('/api/account/momo')).data.momo;
  assert.equal(list.length, 5);
  await people.B.del(`/api/account/momo/${list[0].id}`);
  assert.equal((await people.A.get('/api/account/momo')).data.momo.length, 5, 'someone else cannot remove it');
  await people.A.del(`/api/account/momo/${list[0].id}`);
  assert.equal((await people.A.get('/api/account/momo')).data.momo.length, 4);
});

test('leaderboard: top buyers, most improved, both; minimum to qualify; your own rank', async () => {
  mem.clearLeaderboardCache();
  const lb = (c, mode) => c.get(`/api/rewards/leaderboard?mode=${mode}`).then((r) => r.data);
  const top = await lb(people.B, 'top');
  assert.deepEqual(top.top.map((t) => t.amountMinor), [4000, 3000, 1000]);
  assert.equal(top.you.rank, 3);
  assert.ok(top.weekStart && top.weekEnd && top.generatedAt);
  const imp = await lb(people.A, 'improved');
  assert.deepEqual(imp.top.map((t) => t.gainMinor), [2000, 1000], 'C went down and is left out');
  assert.equal(imp.you.rank, 1);
  const cImp = await lb(people.C, 'improved');
  assert.equal(cImp.you.rank, null);
  const both = await lb(people.A, 'both');
  assert.deepEqual(both.top.map((t) => t.amountMinor), [3000, 1000]);

  const s = (await owner.get('/api/admin/settings')).data.settings.rewards;
  await owner.put('/api/admin/settings/rewards', { ...s, leaderboard: { ...s.leaderboard, min_qualify_minor: 1500 } });
  mod.settings.clearSettingsCache();
  const q = await lb(people.B, 'top');
  assert.equal(q.minQualifyMinor, 1500);
  assert.deepEqual(q.top.map((t) => t.amountMinor), [4000, 3000]);
  assert.deepEqual([q.you.rank, q.you.qualifies, q.you.needMinor], [null, false, 500]);
  const guest = await new Client().get('/api/rewards/leaderboard?mode=both');
  assert.equal(guest.status, 200);
  assert.equal(guest.data.you, null);
});

test('customers can turn on two-step verification (optional)', async () => {
  const r = await people.A.post('/api/account/security/2fa/start');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.uri, /^otpauth:\/\//);
  assert.equal((await people.A.get('/api/account/security')).data.me.enabled, false);
  assert.equal((await people.A.post('/api/admin/security/2fa/start')).status, 403, 'the staff route stays staff-only');
});

test('menu and quick actions by role: customer, agent, visitor', async () => {
  const esbuild = await import('esbuild');
  const out = join(mkdtempSync(join(tmpdir(), 'menu-')), 'menu.mjs');
  await esbuild.build({ entryPoints: [new URL('../web/src/lib/menu.ts', import.meta.url).pathname], bundle: true, format: 'esm', platform: 'neutral', outfile: out, logLevel: 'silent' });
  const m = await import(pathToFileURL(out).href);
  // The agent menu is a new order, not a smaller menu: every place an agent could go before is still in it.
  for (const isSubAgent of [false, true]) { const v = { signedIn: true, isAgent: true, isSubAgent, whatsapp: '0240000000', express: true, offers: { spin: true, promo: true, free: true } }; const now = m.agentMenu(v).flatMap((g) => g.items.map((i) => i.to)); for (const g of m.buildMenu(v)) for (const i of g.items) assert.ok(now.includes(i.to), i.to); assert.equal(now.includes('/agent/subagents'), !isSubAgent); }
  const labels = (v) => m.buildMenu(v).flatMap((g) => g.items.map((i) => i.label));
  const titles = (v) => m.buildMenu(v).map((g) => g.title);
  const cust = labels({ signedIn: true, isAgent: false, whatsapp: '0241112233' });
  const agent = labels({ signedIn: true, isAgent: true });
  const guest = labels({ signedIn: false, isAgent: false });
  assert.ok(cust.includes('Become an agent') && !cust.includes('Agent store'));
  assert.ok(agent.includes('Agent store') && !agent.includes('Become an agent'));
  assert.ok(!guest.includes('Transactions') && !titles({ signedIn: false, isAgent: false }).includes('Account and help') && guest.includes('Become an agent'));
  assert.deepEqual(titles({ signedIn: true, isAgent: false, whatsapp: '024' }), ['Main', 'More services', 'Rewards', 'Account and help']);
  assert.ok(cust.includes('WhatsApp us') && cust.indexOf('Buy data') < cust.indexOf('Spin & win'));
  const more = m.buildMenu({ signedIn: true, isAgent: false }).find((g) => g.title === 'More services').items;
  assert.ok(more.filter((i) => i.soon).every((i) => ['MTN Express', 'ECG electricity', 'Ghana Water'].includes(i.label)));
  assert.ok(['/afa', '/result-checkers'].every((to) => more.some((i) => i.to === to && !i.soon)));
  for (const bad of ['WhatsApp bot', 'Boosting', 'Pay bills']) assert.ok(!cust.some((l) => l.includes(bad)));
  assert.deepEqual(m.quickActions({ isAgent: false }).map((a) => a.label), ['Deposit', 'Orders', 'Transactions', 'Bulk', 'Become an agent']);
  assert.equal(m.quickActions({ isAgent: true }).at(-1).label, 'Agent store');
  assert.equal(m.quickActions({ isAgent: true, onAgentPortal: true, slug: 'kofi' }).at(-1).to, '/store/kofi');
});
