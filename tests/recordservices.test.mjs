// AFA, result checkers and MashUp are in the sales, the profit and every report, counted once, on the right day.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { makeOwner, sql, start, stop } from './helpers.mjs';
const { businessRecord, comingProfit, recordText } = await import('../dist/server/services/records.js'); const { morningReport } = await import('../dist/server/services/morning.js');
let owner, buyer, agent, sub, i = 0; const today = new Date().toISOString().slice(0, 10); const yday = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
const add = async (kind, price, cost, status, o = {}) => {
  const at = o.at ?? new Date().toISOString(); const [s] = await sql(`INSERT INTO service_orders (reference, user_id, kind, title, price_minor, cost_minor, status, store_agent_id, markup_minor, refunded, guest_phone, created_at, updated_at) VALUES ($1,$2,$3,'T',$4,$5,$6,$7,$8,$9,'0240000000',$10,$11) RETURNING id`, [`SVT${++i}`, o.store ? null : buyer, kind, price, cost, status, o.store ?? null, o.markup ?? 0, !!o.refunded, at, o.done ?? at]);
  if (o.paystack) await sql(`INSERT INTO service_payments (service_order_id, reference, amount_minor, status, is_test, paid_at) VALUES ($1,$2,$3,'success',$4,$5)`, [s.id, randomUUID(), price, !!o.test, at]); return s.id;
};
test.before(async () => {
  await start(); owner = await makeOwner(); buyer = (await sql(`INSERT INTO users (email, full_name, password_hash, role) VALUES ('sv@example.com','Sv','x','customer') RETURNING id`))[0].id;
  const ag = async (s, p) => (await sql(`INSERT INTO agents (name, phone, referral_code, slug, store_name, status, parent_agent_id) VALUES ('A','0245550011',$1,$1,$1,'active',$2) RETURNING id`, [s, p]))[0].id; agent = await ag('svcstore', null); sub = await ag('svcsub', agent);
});
test.after(stop);

test('every kind is in the sales and the profit, with cost, store part and Paystack fee taken out', async () => {
  await add('afa', 1800, 1300, 'delivered'); // from the wallet: no Paystack fee here
  await add('mashup', 1400, 1150, 'delivered', { store: agent, markup: 100, paystack: true }); await add('checker', 2200, 1700, 'delivered', { store: sub, markup: 200, paystack: true });
  const r = (await owner.get('/api/admin/records?range=day')).data.record; const fee = Math.round(1400 * .0195) + Math.round(2200 * .0195);
  assert.deepEqual([r.orders, r.delivered, r.salesMinor, r.doneSalesMinor, r.costMinor], [3, 3, 5400, 5400, 4150]); assert.deepEqual([r.agentsMinor, r.subAgentsMinor, r.feesMinor], [100, 200, fee]); assert.equal(r.profitMinor, 5400 - 4150 - 300 - fee);
  assert.deepEqual([r.afa, r.afaMinor, r.mashup, r.mashupMinor, r.checkers, r.checkersMinor, r.bills], [1, 1800, 1, 1400, 1, 2200, 0]);
  assert.match(recordText({ ...r }), /AFA: 1, GHS 18\.00 \(inside the sales\)/); const m = await morningReport(today); assert.match(m.body, /Sales: GHS 54\.00/); assert.match(m.body, /AFA: 1 sold, GHS 18\.00/); assert.match(m.body, /Result checkers: 1 sold, GHS 22\.00/); assert.match(m.body, /MashUp: 1 sold, GHS 14\.00/);
  const csv = await owner.get('/api/admin/records/list?format=csv'); assert.match(String(csv.data), /AFA sales/);
});
test('not paid and test orders are never counted; waiting, checking and refunded ones sit where they belong', async () => {
  const at = async () => businessRecord('day', today); const b = await at();
  await add('afa', 1800, null, 'awaiting_payment', { store: agent }); await add('mashup', 1300, null, 'payment_failed', { store: agent }); let r = await at(); assert.deepEqual([r.orders, r.salesMinor, r.profitMinor], [b.orders, b.salesMinor, b.profitMinor]);
  await add('afa', 1800, 1300, 'sending'); await add('checker', 2000, null, 'unverified'); await add('mashup', 1300, null, 'failed', { refunded: true }); r = await at();
  assert.deepEqual([r.orders - b.orders, r.onWay - b.onWay, r.review - b.review, r.refunded - b.refunded, r.salesMinor - b.salesMinor], [2, 1, 1, 1, 3800]); assert.equal(r.profitMinor, b.profitMinor, 'no profit before delivery'); const c = await comingProfit(); assert.deepEqual([c.comingOrders, c.comingMinor], [1, 500]);
});
test('sold yesterday, delivered today: sales stay yesterday, profit is today, and the total counts it once', async () => {
  const t0 = await businessRecord('day', today), y0 = await businessRecord('day', yday); await add('afa', 1800, 1300, 'delivered', { at: `${yday}T12:00:00Z`, done: new Date().toISOString() });
  const t = await businessRecord('day', today), y = await businessRecord('day', yday); assert.equal(y.salesMinor - y0.salesMinor, 1800); assert.equal(t.salesMinor, t0.salesMinor); assert.equal(t.profitMinor - t0.profitMinor, 500); assert.equal(y.profitMinor, y0.profitMinor);
});
