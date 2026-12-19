// Stage 9: owner command center — period totals and the profit formula, comparisons, last seen, online window,
// the live feed and what each staff role may see.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { start, stop, sql, Client, makeOwner, liveDataProduct, payOrder, newKey, mod } from './helpers.mjs';

const cmd = await import('../dist/server/services/command.js');
let owner; let product; let n = 0;
before(async () => {
  await start();
  owner = await makeOwner();
  product = await liveDataProduct(owner, { name: '2GB', price_minor: 1000, cost_minor: 850 });
  assert.equal((await owner.put('/api/admin/agent-pricing', { items: [{ product_id: product.id, price_minor: 900 }] })).status, 200);
  const s = (await owner.get('/api/admin/settings')).data.settings;
  await owner.put('/api/admin/settings/wallet', { ...s.wallet, enabled: true });
  await owner.put('/api/admin/settings/agents', { ...s.agents, enabled: true, auto_approve: true, plan: 'free' });
});
after(async () => { await stop(); });

async function staff(role) {
  const token = randomBytes(24).toString('base64url');
  await sql(`INSERT INTO admin_invites (token_hash, role, label, expires_at) VALUES ($1,$2,'test', now() + interval '1 day')`, [createHash('sha256').update(token).digest('hex'), role]);
  const c = new Client();
  n++;
  const r = await c.post(`/api/auth/invite/${token}`, { full_name: `Staff ${role} ${n}`, email: `staff${n}@example.com`, phone: `02066600${String(n).padStart(2, '0')}`, password: 'Str0ngPassw0rd' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return c;
}
async function customer(name = 'Ama Mensah') {
  n++;
  const c = new Client();
  c.phone = `02466600${String(n).padStart(2, '0')}`;
  const r = await c.post('/api/auth/register', { full_name: name, email: `cc${n}@example.com`, phone: c.phone, password: 'Kelewele24x' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  c.id = r.data.user.id;
  return c;
}
const buy = async (c, extra = {}) => {
  const o = await c.post('/api/checkout/orders', { idempotency_key: newKey(), product_id: product.id, network_code: 'MTN', recipient_phone: '0244700001', email: 'b@example.com', ...extra });
  assert.equal(o.status < 300, true, JSON.stringify(o.data));
  if (o.data.authorizationUrl) await payOrder(o.data.reference);
  await mod.jobs.drainJobs();
  return o.data.reference;
};
const deliver = async (ref) => assert.equal((await owner.post(`/api/admin/orders/${ref}/record-delivery`, { note: 'Sent via the portal', confirm: true })).status, 200);

test('periods: calendar windows, previous period of the same length, and the comparison percentage', () => {
  const now = new Date('2026-12-19T16:30:00Z');
  const t = cmd.resolvePeriod('today', null, null, now);
  assert.equal(t.from.toISOString(), '2026-12-19T00:00:00.000Z');
  assert.equal(t.prevFrom.toISOString(), '2026-12-18T00:00:00.000Z');
  assert.equal(t.prevTo.toISOString(), '2026-12-18T16:30:00.000Z', 'same time yesterday');
  assert.equal(t.bucket, 'hour');
  const w = cmd.resolvePeriod('week', null, null, now);
  assert.equal(w.from.toISOString(), '2026-12-14T00:00:00.000Z', 'weeks start on Monday');
  const m = cmd.resolvePeriod('month', null, null, now);
  assert.equal(m.prevFrom.toISOString(), '2026-11-01T00:00:00.000Z');
  assert.equal(m.prevTo.toISOString(), '2026-11-19T16:30:00.000Z');
  assert.equal(m.bucket, 'day');
  const y = cmd.resolvePeriod('yesterday', null, null, now);
  assert.equal(y.to.toISOString(), '2026-12-19T00:00:00.000Z');
  const c = cmd.resolvePeriod('custom', '2026-12-01', '2026-12-10', now);
  assert.equal(c.to.toISOString(), '2026-12-11T00:00:00.000Z', 'end date is included');
  assert.equal(c.prevFrom.toISOString(), '2026-11-21T00:00:00.000Z');
  assert.throws(() => cmd.resolvePeriod('custom', '2026-12-10', '2026-12-01', now));
  assert.equal(cmd.pctChange(150, 100), 50);
  assert.equal(cmd.pctChange(80, 100), -20);
  assert.equal(cmd.pctChange(1, 3), -66.7);
  assert.equal(cmd.pctChange(100, 0), null, 'no base to compare with');
  assert.equal(cmd.pctChange(0, 0), 0);
});

test('money: gross sales, platform profit formula, fee share and comparison on seeded data', async () => {
  // Main-site sale (10.00, supplier cost 8.50) and an agent-store sale (agent sells at 11.00, cost to agent 9.00).
  const a = await customer('Store Owner');
  const ap = await a.post('/api/agent/apply', { store_name: 'Cmd Store', whatsapp: a.phone, slug: 'cmd-store' });
  assert.equal(ap.status, 201, JSON.stringify(ap.data));
  await a.put('/api/agent/prices', { items: [{ product_id: product.id, price_minor: 1100 }] });
  const r1 = await buy(new Client());
  const r2 = await buy(new Client(), { store_slug: 'cmd-store' });
  const r3 = await buy(new Client()); // paid, not delivered
  await deliver(r1); await deliver(r2);
  // Reward cash credited to a wallet (e.g. a spin prize) and an older sale in yesterday's window.
  const c = await customer();
  await sql(`INSERT INTO wallet_ledger (user_id, type, amount_minor, reward_ref, note) VALUES ($1,'reward',150,'test:1','Spin prize')`, [c.id]);
  const old = await buy(new Client());
  await sql(`UPDATE orders SET paid_at = paid_at - interval '1 day', created_at = created_at - interval '1 day' WHERE reference = $1`, [old]);
  cmd.clearCommandCache();

  const res = await owner.get('/api/admin/command/summary?range=today');
  assert.equal(res.status, 200, JSON.stringify(res.data));
  const cur = res.data.current;
  assert.equal(cur.orders, 3);
  assert.equal(cur.grossSalesMinor, 1000 + 1100 + 1000);
  assert.equal(cur.delivered, 2);
  assert.equal(cur.deliveredSalesMinor, 2100);
  assert.equal(cur.supplierCostMinor, 1700);
  const [{ payout }] = await sql(`SELECT (COALESCE(agent_profit_minor,0) + COALESCE(parent_profit_minor,0))::int AS payout FROM orders WHERE reference = $1`, [r2]);
  assert.ok(payout > 0);
  assert.equal(cur.agentPayoutsMinor, payout);
  assert.equal(cur.rewardsCashMinor, 150);
  assert.equal(cur.platformProfitMinor, 2100 - 1700 - payout - 150, 'delivered sales − supplier cost − agent profit − reward cash');
  assert.equal(cur.deliveredMb, 4096);
  // Yesterday's window had one paid order of 10.00 at this time of day: 31.00 vs 10.00 is +210%.
  assert.equal(res.data.previous.grossSalesMinor, 1000);
  assert.equal(res.data.change.grossSalesMinor, 210);
  assert.equal(res.data.now.agentPendingMinor, 0);
  assert.ok(res.data.now.agentAvailableMinor >= payout);
  assert.ok(res.data.charts.series.length >= 1 && res.data.charts.series.length <= 24);
  assert.equal(res.data.charts.series.reduce((s, x) => s + x.salesMinor, 0), 3100);
  assert.equal(res.data.charts.outcome.held, 1);
  assert.equal(res.data.charts.stores.find((s) => s.store === 'Cmd Store').salesMinor, 1100);
  assert.ok(r3);

  // Sub-agent joining fee: only the platform share counts as fee income.
  await a.patch('/api/agent/recruitment', { recruit_fee_minor: 1000, recruit_plan: 'one_time', max_subagents: 5, auto_approve: true });
  const sub = await customer('Fee Sub');
  await owner.post(`/api/admin/customers/${sub.id}/wallet`, { amount_minor: 2000, reason: 'Test credit for the fee' });
  assert.equal((await sub.post('/api/agent/apply', { store_name: 'Sub Store', whatsapp: sub.phone, slug: 'cmd-sub', parent_slug: 'cmd-store', pay_with: 'wallet' })).status, 201);
  cmd.clearCommandCache();
  const r = (await owner.get('/api/admin/command/summary?range=today')).data;
  assert.equal(r.current.feeIncomeMinor, 300);
  assert.equal(r.current.subFeeShareMinor, 300);
  assert.equal(r.now.walletOwedMinor, Number((await sql('SELECT COALESCE(sum(amount_minor),0)::bigint AS b FROM wallet_ledger'))[0].b));

  // Export: every paid order of the range is a row; phones masked for admins below the owner.
  const csv = await owner.get('/api/admin/command/export?range=today');
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  assert.equal((String(csv.data).match(/\r\n/g) || []).length >= 4, true);
});

test('last seen: updated on signed-in requests at most once a minute', async () => {
  const c = await customer('Seen Person');
  await sql(`UPDATE users SET last_seen_at = now() - interval '30 seconds' WHERE id = $1`, [c.id]);
  const before = (await sql('SELECT last_seen_at FROM users WHERE id = $1', [c.id]))[0].last_seen_at;
  await c.get('/api/account/profile');
  await new Promise((r) => setTimeout(r, 150));
  assert.equal((await sql('SELECT last_seen_at FROM users WHERE id = $1', [c.id]))[0].last_seen_at.getTime(), before.getTime(), 'within the minute: no write');
  await sql(`UPDATE users SET last_seen_at = now() - interval '90 seconds' WHERE id = $1`, [c.id]);
  await c.get('/api/account/profile');
  await new Promise((r) => setTimeout(r, 150));
  const after1 = (await sql('SELECT last_seen_at FROM users WHERE id = $1', [c.id]))[0].last_seen_at;
  assert.ok(Date.now() - after1.getTime() < 5000, 'updated');
});

test('online window: 2 minutes; people list and live visitors (anonymous, hashed)', async () => {
  const on = await customer('Online Now');
  const off = await customer('Away Person');
  await sql(`UPDATE users SET last_seen_at = now() - interval '100 seconds' WHERE id = $1`, [on.id]);
  await sql(`UPDATE users SET last_seen_at = now() - interval '3 minutes' WHERE id = $1`, [off.id]);
  const list = (await owner.get('/api/admin/command/people?kind=customer&q=online')).data;
  assert.equal(list.people.length, 1);
  assert.equal(list.people[0].online, true);
  const away = (await owner.get('/api/admin/command/people?kind=customer&q=away')).data.people[0];
  assert.equal(away.online, false);
  assert.match(away.phone, /\*\*\*\*/, 'masked by default');
  const onlyOnline = (await owner.get('/api/admin/command/people?online=1&kind=customer')).data.people.map((p) => p.name);
  assert.ok(onlyOnline.includes('Online Now') && !onlyOnline.includes('Away Person'));
  // Never seen.
  await sql(`UPDATE users SET last_seen_at = NULL WHERE id = $1`, [off.id]);
  assert.equal((await owner.get('/api/admin/command/people?kind=customer&q=away')).data.people[0].lastSeenAt, null);

  const v = 'a'.repeat(24);
  assert.equal((await new Client().post('/api/public/presence', { vid: v })).status, 200);
  assert.equal((await new Client().post('/api/public/presence', { vid: v })).status, 200);
  assert.equal((await new Client().post('/api/public/presence', { vid: 'b'.repeat(24) })).status, 200);
  assert.equal((await new Client().post('/api/public/presence', { vid: 'bad id!' })).status, 400);
  const rows = await sql('SELECT vid_hash FROM site_visitors');
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => !r.vid_hash.includes('aaaa')), 'only a hash is kept');
  cmd.clearCommandCache();
  const pres = (await owner.get('/api/admin/command/people')).data.presence;
  assert.equal(pres.visitorsNow, 2);
  assert.ok(pres.onlineNow >= 2, 'the owner and "Online Now"');
});

test('feed: newest first, filters by type, paging with before', async () => {
  const f = (await owner.get('/api/admin/command/feed?limit=100')).data.items;
  assert.ok(f.length > 5);
  for (let i = 1; i < f.length; i++) assert.ok(new Date(f[i - 1].at) >= new Date(f[i].at), 'newest first');
  const types = new Set(f.map((x) => x.type));
  for (const t of ['order_paid', 'delivered', 'agent_signup', 'sub_fee']) assert.ok(types.has(t), `${t} in ${[...types]}`);
  assert.ok(!f.some((x) => x.type === 'admin_action' && /login/.test(x.title)), 'sign-ins are not actions');
  const only = (await owner.get('/api/admin/command/feed?types=delivered')).data.items;
  assert.ok(only.length >= 2 && only.every((x) => x.type === 'delivered'));
  assert.ok(only[0].amountMinor > 0 && /\*\*\*\*/.test(only[0].phone));
  const page1 = (await owner.get('/api/admin/command/feed?types=order_paid&limit=2')).data;
  const page2 = (await owner.get(`/api/admin/command/feed?types=order_paid&limit=2&before=${encodeURIComponent(page1.next)}`)).data;
  assert.equal(page1.items.length, 2);
  assert.ok(page2.items.length >= 1);
  assert.ok(new Date(page2.items[0].at).getTime() < new Date(page1.next).getTime(), 'older than the first page');
});

test('roles: support sees no money and no admin actions; only the owner can reveal numbers', async () => {
  const sup = await staff('support');
  assert.equal((await sup.get('/api/admin/command/summary')).status, 403);
  assert.equal((await sup.get('/api/admin/command/export')).status, 403);
  const h = (await sup.get('/api/admin/command/health')).data.health;
  assert.equal(h.pendingWithdrawalsMinor, null);
  assert.equal(typeof h.held, 'number');
  const f = (await sup.get('/api/admin/command/feed?limit=100')).data.items;
  assert.ok(f.length > 0 && f.every((x) => x.amountMinor === null && x.type !== 'admin_action'));
  assert.equal((await sup.get('/api/admin/command/people')).status, 200);
  assert.equal((await sup.post('/api/admin/command/reveal')).status, 403);

  const adm = await staff('admin');
  assert.equal((await adm.get('/api/admin/command/summary')).status, 200);
  const masked = (await adm.get('/api/admin/command/feed?types=delivered&reveal=1')).data.items[0];
  assert.match(masked.phone, /\*\*\*\*/, 'admins cannot reveal');
  assert.equal((await owner.post('/api/admin/command/reveal')).status, 200);
  const full = (await owner.get('/api/admin/command/feed?types=delivered&reveal=1')).data.items[0];
  assert.equal(full.phone, '0244700001');
  assert.equal((await sql(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'command.reveal_contacts'`))[0].n, 1);
  assert.equal((await new Client().get('/api/admin/command/people')).status, 401);
});
