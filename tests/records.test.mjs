// The owner's record: every cedi accounted for, daily and weekly, and orders marked delivered by hand still carry their cost.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { start, stop, sql, makeOwner, liveDataProduct, Client } from './helpers.mjs';
const { fillMissingCosts } = await import('../dist/server/services/costs.js');
const { businessRecord, recordText, recordTitle } = await import('../dist/server/services/records.js');
let owner, product, sup, agent, subAgent, i = 0;
const iso = (d) => new Date(d).toISOString().slice(0, 10);
const today = iso(Date.now());
test.before(async () => {
  await start(); owner = await makeOwner(); product = await liveDataProduct(owner, { network_code: 'MTN' });
  sup = Number((await sql(`SELECT id FROM suppliers WHERE adapter = 'datasika'`))[0].id);
  const ag = async (slug, parent) => Number((await sql(`INSERT INTO agents (name, phone, referral_code, slug, store_name, status, parent_agent_id) VALUES ('A','0245550099',$1,$1,$1,'active',$2) RETURNING id`, [slug, parent]))[0].id);
  agent = await ag('recstore', null); subAgent = await ag('recsub', agent);
});
test.after(stop);
const add = async (o) => {
  const [r] = await sql(`INSERT INTO orders (reference, idempotency_key, access_token_hash, contact_email, recipient_phone, network_code, product_id, kind, product_snapshot, price_minor, total_minor, status, supplier_id, actual_cost_minor, agent_id, via_store, agent_profit_minor, parent_agent_id, parent_profit_minor, paid_at, delivered_at, is_test)
    VALUES ($1,$2,'x','a@b.co','0241234567','MTN',$3,'data',$4,$5,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::timestamptz,$15::timestamptz,false) RETURNING id`,
  [`AIGR${String(++i).padStart(6, '0')}`, randomUUID(), product.id, { name: 'x', data_mb: (o.gb ?? 1) * 1024 }, o.total, o.status ?? 'successful', sup, o.cost ?? null, o.agent ?? null, !!o.agent, o.ap ?? 0, o.parent ?? null, o.pp ?? 0, o.paid ?? new Date().toISOString(), (o.status ?? 'successful') === 'successful' ? o.done ?? o.paid ?? new Date().toISOString() : null]);
  if (o.fee !== undefined) await sql(`INSERT INTO payments (order_id, provider, provider_reference, amount_minor, status, provider_fees_minor, is_test, paid_at) VALUES ($1,'paystack',$2,$3,'success',$4,false,$5)`, [r.id, randomUUID(), o.total, o.fee, o.paid ?? new Date().toISOString()]);
  if (o.tried) await sql(`INSERT INTO delivery_attempts (order_id, attempt_no, supplier_id, request_id, status) VALUES ($1,1,$2,$3,'unknown')`, [r.id, sup, randomUUID()]);
  return Number(r.id);
};

test('daily: orders, GB, agents, sub agents, held money, my profit and the Paystack payout all add up', async () => {
  await add({ total: 1000, cost: 800, fee: 20, gb: 2 });
  await add({ total: 1200, cost: 800, fee: 24, gb: 2, agent, ap: 150 });
  await add({ total: 1300, cost: 800, fee: 26, gb: 2, agent: subAgent, ap: 100, parent: agent, pp: 50 });
  await add({ total: 500, fee: 10, status: 'failed', tried: true }); await add({ total: 700, fee: 14, status: 'needs_review', tried: true });
  await add({ total: 900, fee: 18, status: 'needs_review' }); await add({ total: 400, fee: 8, status: 'processing' }); await add({ total: 300, fee: 6, status: 'refunded' });
  const hand = await add({ total: 1100, fee: 22, gb: 2 });
  let r = await businessRecord('day', today); assert.equal(r.noCost, 1);
  assert.equal(await fillMissingCosts(), 1); assert.equal(Number((await sql('SELECT expected_cost_minor AS c FROM orders WHERE id = $1', [hand]))[0].c), 800); assert.equal(await fillMissingCosts(), 0);
  r = (await owner.get('/api/admin/records?range=day')).data.record;
  assert.deepEqual([r.orders, r.delivered, r.onWay, r.failed, r.failedMinor, r.review, r.reviewMinor, r.hold, r.holdMinor, r.refunded], [8, 4, 1, 1, 500, 1, 700, 1, 900, 1]);
  assert.equal(r.orders, r.delivered + r.onWay + r.failed + r.review + r.hold); assert.equal(r.salesMinor, 7100); assert.equal(r.noCost, 0);
  assert.deepEqual([r.agentsMinor, r.subAgentsMinor], [200, 100]);
  assert.deepEqual([r.paystackInMinor, r.paystackFeeMinor, r.payoutMinor], [7400, 148, 7252]);
  assert.equal(r.feesMinor, 20 + 24 + 26 + 22 + 6); assert.equal(r.profitMinor, 4600 - 3200 - 300 - 98); assert.equal(r.comingOrders, 0);
  const txt = recordText({ ...r }); assert.match(txt, /Sub agents' profit: GHS 1\.00/); assert.match(txt, /On hold: 1 order, GHS 9\.00/); assert.match(txt, /My profit: GHS 10\.02/); assert.match(txt, /Paystack will pay you: GHS 72\.52/);
  assert.match(recordTitle(r), /^Daily record, .*: profit GHS 10\.02$/);
});
test('a new order never lowers the profit: it shows as coming, and is added when delivered', async () => {
  const at = async () => (await owner.get('/api/admin/records?range=day')).data.record; const before = await at();
  const id = await add({ total: 1000, fee: 20, gb: 2, status: 'processing', agent, ap: 50 });
  let r = await at(); assert.equal(r.profitMinor, before.profitMinor); assert.deepEqual([r.comingOrders, r.comingMinor], [1, 1000 - 800 - 50 - 20]); assert.equal(r.paystackFeeMinor, before.paystackFeeMinor + 20);
  await sql(`UPDATE orders SET status = 'successful', actual_cost_minor = 800, delivered_at = now() WHERE id = $1`, [id]);
  r = await at(); assert.equal(r.profitMinor, before.profitMinor + 130); assert.equal(r.comingOrders, 0);
  await sql('DELETE FROM payments WHERE order_id = $1', [id]); await sql('DELETE FROM orders WHERE id = $1', [id]);
});
test('weekly: Monday to Sunday, adds up its days; an order paid Sunday and delivered Monday counts its profit once', async () => {
  await add({ total: 1000, cost: 800, fee: 20, paid: '2026-11-08T23:50:00Z', done: '2026-11-09T00:10:00Z' }); await add({ total: 1000, cost: 800, fee: 20, paid: '2026-11-15T10:00:00Z' }); await add({ total: 1000, cost: 800, fee: 20, paid: '2026-11-16T10:00:00Z' });
  const w = await businessRecord('week', '2026-11-11');
  assert.deepEqual([w.from, w.to, w.days.length, w.orders, w.doneSalesMinor, w.costMinor, w.profitMinor], ['2026-11-09', '2026-11-15', 7, 1, 2000, 1600, 360]);
  const before = await businessRecord('week', '2026-11-08'); assert.deepEqual([before.orders, before.doneSalesMinor, before.profitMinor], [1, 0, 0]);
});
test('the list and its file; only people who may see money; bad and future dates are safe', async () => {
  const l = (await owner.get('/api/admin/records/list')).data.days; assert.equal(l[0].day, today); assert.equal(l[0].profitMinor, 1002);
  const c = await owner.get('/api/admin/records/list?format=csv'); assert.equal(c.status, 200);
  assert.equal((await owner.get('/api/admin/records?day=2099-01-01')).data.record.day, today); assert.equal((await owner.get('/api/admin/records?day=2026-13-45')).data.record.day, today); assert.equal((await owner.get('/api/admin/records?day=nonsense&range=week')).status, 200);
  assert.equal((await new Client().get('/api/admin/records')).status, 401);
});
test('the morning and night reports carry the record', async () => {
  const { mod } = await import('./helpers.mjs'); await import('../dist/server/services/report.js');
  await mod.jobs.enqueue('owner_eod', { day: today }); await mod.jobs.enqueue('owner_report', { day: '2026-11-15' }); await mod.jobs.drainJobs();
  const n = await sql(`SELECT title, body FROM notifications WHERE type = 'owner_report' ORDER BY id`); const t = n.map((x) => x.title).join('\n');
  assert.match(t, /Daily record/); assert.match(t, /Final daily record, Sun,? 15 Nov/); assert.match(t, /Final weekly record/);
  assert.ok(n.some((x) => /MONEY TO PUT ASIDE/.test(x.body) && /MORE DETAILS/.test(x.body)));
});
