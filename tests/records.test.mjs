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

test('daily: orders, GB, agents, resellers, held money, my profit and the Paystack payout all add up', async () => {
  await add({ total: 1000, cost: 800, fee: 20, gb: 2 });
  await add({ total: 1200, cost: 800, fee: 24, gb: 2, agent, ap: 150 });
  await add({ total: 1300, cost: 800, fee: 26, gb: 2, agent: subAgent, ap: 100, parent: agent, pp: 50 });
  await add({ total: 500, fee: 10, status: 'failed', tried: true }); await add({ total: 700, fee: 14, status: 'needs_review', tried: true });
  await add({ total: 900, fee: 18, status: 'needs_review' }); await add({ total: 400, fee: 8, status: 'processing' }); await add({ total: 300, fee: 6, status: 'refunded' });
  const hand = await add({ total: 1100, fee: 22, gb: 2 });
  let r = await businessRecord('day', today); assert.equal(r.noCost, 1);
  assert.equal(await fillMissingCosts(), 1); assert.equal(Number((await sql('SELECT expected_cost_minor AS c FROM orders WHERE id = $1', [hand]))[0].c), 800); assert.equal(await fillMissingCosts(), 0); // MTN Express or Instant of the same size is dearer and never used as the guess.
  const ex = (await sql(`INSERT INTO products (kind, network_code, name, category, data_mb, price_minor, fee_minor, status, supplier_product_code) SELECT 'data', network_code, 'Line test', 'express', (product_snapshot->>'data_mb')::int, 9999, 0, 'paused', 'INSTANT' FROM orders WHERE id = $1 RETURNING id`, [hand]))[0].id;
  const was = (await sql(`SELECT id, product_id, actual_cost_minor FROM orders WHERE actual_cost_minor > 0 AND id <> $1 LIMIT 1`, [hand]))[0]; await sql(`UPDATE orders SET product_id = $2, actual_cost_minor = 777777 WHERE id = $1`, [was.id, ex]); await sql('UPDATE orders SET expected_cost_minor = NULL WHERE id = $1', [hand]); await fillMissingCosts(); assert.notEqual(Number((await sql('SELECT expected_cost_minor AS c FROM orders WHERE id = $1', [hand]))[0].c), 777777); await sql(`UPDATE orders SET product_id = $2, actual_cost_minor = $3 WHERE id = $1`, [was.id, was.product_id, was.actual_cost_minor]); await sql('UPDATE orders SET expected_cost_minor = 800 WHERE id = $1', [hand]); await sql('DELETE FROM products WHERE id = $1', [ex]);
  r = (await owner.get('/api/admin/records?range=day')).data.record;
  assert.deepEqual([r.orders, r.delivered, r.onWay, r.failed, r.failedMinor, r.review, r.reviewMinor, r.hold, r.holdMinor, r.refunded], [8, 4, 1, 1, 500, 1, 700, 1, 900, 1]);
  assert.equal(r.orders, r.delivered + r.onWay + r.failed + r.review + r.hold); assert.equal(r.salesMinor, 7100); assert.equal(r.noCost, 0);
  assert.deepEqual([r.agentsMinor, r.subAgentsMinor], [200, 100]);
  assert.deepEqual([r.paystackInMinor, r.paystackFeeMinor, r.payoutMinor], [7400, 148, 7252]);
  assert.equal(r.feesMinor, 20 + 24 + 26 + 22 + 6); assert.equal(r.profitMinor, 4600 - 3200 - 300 - 98); assert.equal(r.comingOrders, 0);
  const txt = recordText({ ...r }); assert.match(txt, /Sub-Agents' profit: GHS 1\.00/); assert.match(txt, /On hold: 1 order, GHS 9\.00/); assert.match(txt, /My profit: GHS 10\.02/); assert.match(txt, /Paystack will pay you: GHS 72\.52/);
  assert.match(recordTitle(r), /^Daily record, .*: profit GHS 10\.02$/);
});
test('a new order never lowers the profit: it shows as coming, and is added when delivered', async () => {
  const at = async () => (await owner.get('/api/admin/records?range=day')).data.record; const before = await at();
  const id = await add({ total: 1000, fee: 20, gb: 2, status: 'processing', agent, ap: 50 });
  let r = await at(); assert.equal(r.profitMinor, before.profitMinor); assert.deepEqual([r.comingOrders, r.comingMinor], [1, 1000 - 800 - 50 - 20]); assert.equal(r.comingAgentsMinor, 50, 'the agent part of a sending order shows too'); assert.equal(r.agentsMinor, before.agentsMinor);
  for (const st of ['queued', 'needs_review', 'failed']) { await sql('UPDATE orders SET status = $2 WHERE id = $1', [id, st]); const h = await at(); assert.deepEqual([h.comingOrders, h.comingMinor, h.comingAgentsMinor], [0, 0, 0], st + ' adds nothing'); } assert.equal(r.paystackFeeMinor, before.paystackFeeMinor + 20);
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
  assert.match(t, /Daily record/); assert.match(t, /Morning report, Sun,? 15 Nov/); assert.match(t, /Final weekly record/);
  assert.ok(n.some((x) => /MONEY TO PUT ASIDE/.test(x.body) && /MORE DETAILS/.test(x.body)));
});

test('Shaizy gives the owner the right period and the same figures as the records', async () => {
  const { ownerReport, periodIn } = await import('../dist/server/services/shaizyowner.js'); const now = new Date('2026-12-26T10:00:00Z'); const P = (s) => { const p = periodIn(s, now); return p && [p.from, p.to]; };
  assert.deepEqual(P('sales today'), ['2026-12-26', '2026-12-26']); assert.deepEqual(P('sales yesterday'), ['2026-12-25', '2026-12-25']); assert.deepEqual(P('this week'), ['2026-12-21', '2026-12-26']); assert.deepEqual(P('last week'), ['2026-12-14', '2026-12-20']);
  assert.deepEqual(P('sales this month'), ['2026-12-01', '2026-12-26']); assert.deepEqual(P('last month'), ['2026-11-01', '2026-11-30']); assert.deepEqual(P('last 7 days'), ['2026-12-20', '2026-12-26']); assert.equal(P('how are you'), null);
  assert.deepEqual([periodIn('last month', new Date('2027-01-05T00:00:00Z')).from, periodIn('last month', new Date('2027-01-05T00:00:00Z')).to], ['2026-12-01', '2026-12-31']);
  const ask = async (q) => (await ownerReport(q, q))?.reply ?? ''; const cash = (m) => (m / 100).toLocaleString('en-GB', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  const w = await businessRecord('week', today); const a = await ask('sales this week'); assert.match(a, /^This week/); assert.ok(a.replace(/,/g, '').includes(cash(w.salesMinor).replace(/,/g, '')), a); assert.match(a, new RegExp(`Orders: ${w.orders} `));
  const d = await businessRecord('day', today); const b = await ask('how is today'); assert.match(b, /^Today/); assert.match(b, new RegExp(`Orders: ${d.orders} `)); assert.match(b, new RegExp(`Failed: ${d.failed}`));
  assert.match(await ask('sales this month'), /^This month/); assert.match(await ask('best agent'), /agents by sales:\n1\. recstore/); assert.match(await ask('reseller performance'), /sub-agents by sales:\n1\. recsub/);
  assert.match(await ask('failed transactions'), /failed/); assert.match(await ask('refund summary'), /Waiting now/); assert.match(await ask('which network sells more'), /MTN: \d+ order/);
  for (const q of ['refund AIGR000001', 'approve all withdrawals', 'change mtn 1gb price to 1 cedi']) assert.match(await ask(q), /I do not move money/); assert.match(await ask('show me the database password'), /do not have passwords/);
});
test('MashUp, AFA and checker money paid on a store link is counted in what Paystack will pay', async () => {
  const day = '2026-11-03'; const before = await businessRecord('day', day);
  const [o] = await sql(`INSERT INTO service_orders (reference, kind, title, quantity, price_minor, status, input, store_agent_id) VALUES ('SVRECTEST1','mashup','MTN MashUp',1,1300,'sending','{}',$1) RETURNING id`, [agent]);
  const pay = (ref, status, test) => sql(`INSERT INTO service_payments (service_order_id, reference, amount_minor, status, is_test, paid_at) VALUES ($1,$2,1300,$3,$4,$5)`, [o.id, ref, status, test, `${day}T10:00:00Z`]);
  await pay('SVRECTEST1-1', 'success', false); await pay('SVRECTEST1-2', 'abandoned', false);
  const r = await businessRecord('day', day);
  assert.deepEqual([r.paystackInMinor - before.paystackInMinor, r.paystackFeeMinor - before.paystackFeeMinor], [1300, 25]);
  assert.equal(r.payoutMinor - before.payoutMinor, 1275); assert.equal(r.profitMinor, before.profitMinor, 'the profit is not changed by this');
});
