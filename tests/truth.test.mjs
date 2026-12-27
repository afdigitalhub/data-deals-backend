// The number labels, the payment check and the profit always say what is really true.
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
const answers = {
  '0241280001': { eligible: true, status: 'eligible' },
  '0241280002': { eligible: false, status: 'not_eligible', can_order_now: false, message: 'It usually affects new or recently re-registered SIMs.' },
  '0241280003': { eligible: false, status: 'not_eligible', can_order_now: false, check_state: 'still_checking', retry_after_sec: 120 },
};
const fake = http.createServer((req, res) => { const p = new URL(req.url, 'http://x'); const send = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (p.pathname.startsWith('/api-eligibility')) return send(answers[p.searchParams.get('recipient')] ?? { eligible: true }); if (p.pathname.startsWith('/api-wallet')) return send({ balance: 500 }); res.writeHead(404); res.end('{}'); });
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
process.env.DATASIKA_API_KEY = 'ds-test-key'; process.env.DATASIKA_API_BASE_URL = `http://127.0.0.1:${fake.address().port}`;
const { start, stop, sql, makeOwner, liveDataProduct, checkout, payOrder, orderStatus, Client, mod, newKey } = await import('./helpers.mjs');
let owner, product;
test.before(async () => { await start(); owner = await makeOwner(); product = await liveDataProduct(owner, { network_code: 'MTN' }); await sql(`UPDATE suppliers SET is_enabled = true WHERE adapter = 'datasika'`); });
test.after(async () => { await stop(); fake.close(); });

test('Verified, Checking and Unverified are three different answers, the same on every page', async () => {
  const c = new Client(); const at = async (phone) => [(await c.post('/api/checkout/recipient-check', { phone, network: 'MTN' })).data, (await c.post('/api/public/number-check', { phone, network: 'MTN' })).data];
  for (const x of await at('0241280001')) { assert.equal(x.state, 'verified'); assert.equal(x.blocked, false); }
  for (const x of await at('0241280002')) { assert.equal(x.state, 'unverified'); assert.equal(x.blocked, true); }
  for (const x of await at('0241280003')) { assert.equal(x.state, 'checking'); assert.equal(x.blocked, false); }
  const saved = await sql(`SELECT phone, state FROM blocked_numbers ORDER BY phone`); assert.deepEqual(saved.map((x) => [x.phone, x.state]), [['0241280002', 'unverified'], ['0241280003', 'checking']]);
  assert.deepEqual((await owner.get('/api/admin/blocked-numbers')).data.items.map((x) => x.state).sort(), ['checking', 'unverified']);
  // Long after the first "still checking" the customer may go on, but it is still not called verified.
  const { numberState, numberBlocked } = await import('../dist/server/services/numbers.js'); const late = { phone: 'x', status: 'not_verified', source: 'supplier', pending: true, letIn: true };
  assert.equal(numberState(late), 'checking'); assert.equal(await numberBlocked(late), false);
  const no = await checkout(new Client(), product, { recipient_phone: '0241280002' }); assert.equal(no.status, 422); assert.match(JSON.stringify(no.data), /lose no money/);
  assert.equal((await checkout(new Client(), product, { recipient_phone: '0241280003' })).status, 200);
  const say = async (q) => { await sql('DELETE FROM rate_limits').catch(() => {}); return (await c.post('/api/assistant', { messages: [{ role: 'user', content: q }] })).data.reply; };
  assert.match(await say('0241280001 is it verified'), /is verified ✅/); assert.match(await say('is 0241280002 verified?'), /is unverified/); assert.match(await say('is 0241280003 verified'), /still being checked/);
});

test('Verify payment on an unpaid order says so and shows the paid orders of the same amount near that time', async () => {
  const a = (await checkout(new Client(), product, { recipient_phone: '0241280001' })).data.reference; await sql(`UPDATE payments SET status = 'abandoned' WHERE order_id = (SELECT id FROM orders WHERE reference = $1)`, [a]); await sql(`UPDATE orders SET status = 'expired' WHERE reference = $1`, [a]);
  const b = (await checkout(new Client(), product, { recipient_phone: '0241280009' })).data.reference; await payOrder(b);
  const r = (await owner.post(`/api/admin/orders/${a}/verify-payment`, {})).data;
  assert.equal(r.status, 'expired'); assert.ok(r.similar.some((x) => x.reference === b && x.phone === '0241280009')); assert.ok(!r.similar.some((x) => x.reference === a)); assert.ok(r.amountMinor > 0);
  assert.equal(await orderStatus(a), 'expired');
});

test('money that shows up late at Paystack pays the order by itself, even after it closed', async () => {
  const a = (await checkout(new Client(), product, { recipient_phone: '0241280001' })).data.reference; const id = (await sql('SELECT id FROM orders WHERE reference = $1', [a]))[0].id;
  await sql(`UPDATE orders SET status = 'expired' WHERE id = $1`, [id]); await sql(`UPDATE payments SET status = 'abandoned', verified_at = now() - interval '2 hours', created_at = now() - interval '5 hours' WHERE order_id = $1`, [id]);
  await mod.orders.reconcileOpenPayments(); assert.equal(await orderStatus(a), 'expired', 'still no money: nothing changes');
  await payOrder(a, { webhook: false }); await mod.orders.reconcileOpenPayments(); assert.equal(await orderStatus(a), 'expired', 'asked again once an hour, not every minute');
  await sql(`UPDATE payments SET verified_at = now() - interval '2 hours' WHERE order_id = $1`, [id]); await mod.orders.reconcileOpenPayments();
  assert.notEqual(await orderStatus(a), 'expired'); assert.ok((await sql('SELECT paid_at FROM orders WHERE id = $1', [id]))[0].paid_at);
});

test('an agent sees the profit as soon as the order is paid; it leaves when the order fails; only delivered profit can be withdrawn', async () => {
  const c = new Client(); const reg = await c.post('/api/auth/register', { full_name: 'Ama Agent', email: 'ama.truth@example.com', phone: '0245550555', password: 'Str0ng!Passw0rd' }); assert.ok([200, 201].includes(reg.status), JSON.stringify(reg.data));
  await sql(`UPDATE users SET email_verified_at = now() WHERE email = 'ama.truth@example.com'`).catch(() => {});
  const ap = await c.post('/api/agent/apply', { store_name: 'Truth Data', whatsapp: '0241112233', slug: 'truth-data' }); assert.equal(ap.status, 201, JSON.stringify(ap.data)); const id = ap.data.agent.id;
  await sql(`UPDATE agents SET status = 'active', paid_until = now() + interval '30 days' WHERE id = $1`, [id]);
  await sql(`UPDATE users SET role = role WHERE id = 1`);
  const dash = async () => (await c.get('/api/agent/dashboard')).data; const day = async () => (await c.get('/api/agent/today')).data.today; const at = async () => { const d = await dash(); return [d.money.availableMinor, d.money.pendingMinor, d.stats.today.profitMinor, (await day()).profitMinor]; };
  assert.deepEqual(await at(), [0, 0, 0, 0]);
  const o = (await checkout(new Client(), product, { recipient_phone: '0241280001' })).data.reference;
  await sql(`UPDATE orders SET via_store = true, agent_id = $2, agent_profit_minor = 150, status = 'processing', paid_at = now() WHERE reference = $1`, [o, id]);
  assert.deepEqual(await at(), [0, 150, 150, 150]);
  for (const st of ['queued', 'needs_review']) { await sql('UPDATE orders SET status = $2 WHERE reference = $1', [o, st]); assert.deepEqual(await at(), [0, 0, 0, 0], st + ' adds nothing'); }
  await sql(`UPDATE orders SET status = 'processing' WHERE reference = $1`, [o]); assert.deepEqual(await at(), [0, 150, 150, 150]);
  const w = await c.post('/api/agent/withdrawals', { amount_minor: 100, network: 'MTN', number: '0245550555', name: 'Ama Agent' }); assert.ok(w.status >= 400, 'profit of an order still being sent cannot leave');
  await sql(`UPDATE orders SET status = 'failed' WHERE reference = $1`, [o]); assert.deepEqual(await at(), [0, 0, 0, 0]);
});
