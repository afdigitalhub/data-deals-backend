// A list of numbers on a store link: one payment, one order for each number. And the "please be patient" message.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, sql, Client, makeOwner, liveDataProduct, postWebhook, payOrder, newKey, mod, checkout } from './helpers.mjs';
const bulk = await import('../dist/server/services/bulk.js');
const { patienceMessages } = await import('../dist/server/services/patience.js');

let owner; let p2; let p5; let at1; let n = 0; let agent; let sub;
const guest = new Client();
async function customer(name) {
  n++; const c = new Client();
  const r = await c.post('/api/auth/register', { full_name: name, email: `sb${n}@example.com`, phone: `02400100${String(n).padStart(2, '0')}`, password: 'Kelewele24x' });
  assert.equal(r.status, 201, JSON.stringify(r.data)); c.id = r.data.user.id; return c;
}
async function store(slug, name, parent) {
  const c = await customer(name);
  const r = await c.post('/api/agent/apply', { store_name: `${name} Data`, whatsapp: '0241112233', slug, ...(parent ? { parent_slug: parent } : {}) });
  assert.equal(r.status, 201, JSON.stringify(r.data)); c.agentId = r.data.agent.id;
  await sql(`UPDATE agents SET status = 'active' WHERE id = $1`, [c.agentId]); return c;
}
before(async () => {
  await start(); owner = await makeOwner();
  p2 = await liveDataProduct(owner, { name: '2GB', data_mb: 2048, price_minor: 1000 });
  p5 = await liveDataProduct(owner, { name: '5GB', data_mb: 5120, price_minor: 2200 });
  at1 = await liveDataProduct(owner, { network_code: 'AT', name: '1GB', data_mb: 1024, price_minor: 500 });
  await owner.put('/api/admin/agent-pricing', { items: [{ product_id: p2.id, price_minor: 800 }, { product_id: p5.id, price_minor: 2000 }, { product_id: at1.id, price_minor: 400 }] });
  agent = await store('kofi-lists', 'Kofi'); sub = await store('ama-lists', 'Ama');
  await sql('UPDATE agents SET parent_agent_id = $2 WHERE id = $1', [sub.agentId, agent.agentId]);
  // The agent sells 2GB at 9.00, the sub agent (cost 9.00) at 11.00.
  await sql('INSERT INTO agent_prices (agent_id, product_id, price_minor) VALUES ($1,$2,900),($3,$2,1100)', [agent.agentId, p2.id, sub.agentId]);
});
after(stop);

const place = (slug, text, total, extra = {}, c = guest) => c.post(`/api/store/${slug}/bulk/orders`, { text, expected_total_minor: total, idempotency_key: newKey(), ...extra });
const hook = (ref, status = 'success') => { mod.provider.fakeLedger.get(ref).status = status; return postWebhook({ event: status === 'success' ? 'charge.success' : 'charge.failed', data: { reference: ref, status } }); };
const ordersOf = (ref) => sql(`SELECT o.*, p.status AS pay_status, p.provider_fees_minor, p.amount_minor AS paid_minor FROM payments p JOIN payment_groups g ON g.id = p.group_id JOIN orders o ON o.id = p.order_id WHERE g.reference = $1 ORDER BY p.id`, [ref]);

test('a line is understood however people write it', () => {
  const s = (x) => { const r = bulk.splitLine(x); return r && `${r.phone.replace(/\D/g, '')}|${r.size}`; };
  for (const x of ['0244123456 @ 5GB', '0244123456@5GB', '0244123456, 5GB', '0244123456 5 GB', '0244123456-5GB', '0244123456 - 5GB', '0244123456=5GB', '0244123456: 5GB', '1. 0244123456 @ 5GB', '024 412 3456 @ 5GB', '024-412-3456 5GB', '3) 024 412 3456 5GB'])
    assert.equal(s(x), '0244123456|5GB', x);
  assert.equal(s('+233 24 412 3456 @ 5GB'), '233244123456|5GB');
  assert.equal(s('0244123456 1.5GB'), '0244123456|1.5GB');
  assert.equal(s('024412345 5 5GB'), '024412345|55GB', 'a missing digit is never taken from the size');
  assert.equal(s('0244123456'), null);
});

test('check: store prices, wrong lines named, a number only once, and a missing store', async () => {
  const r = (await guest.post('/api/store/kofi-lists/bulk/check', { text: '0241700001 @ 2GB\n0241700002@5GB\n0271700003 1GB\n0241700001 @ 5GB\n12345 @ 2GB\n0241700004 @ 77GB' })).data;
  assert.deepEqual(r.lines.map((l) => l.priceMinor), [900, 2200, 500, 2200, null, null]);
  assert.equal(r.okCount, 3); assert.equal(r.errorCount, 3); assert.equal(r.totalMinor, 3600);
  assert.match(r.lines[3].error, /already on line 1/);
  assert.ok(!JSON.stringify(r).includes('cost'), 'the store owner\'s cost is never shown');
  assert.equal((await guest.post('/api/store/ama-lists/bulk/check', { text: '0241700001 2' })).data.totalMinor, 1100, 'a sub agent\'s own price');
  assert.equal((await guest.post('/api/store/nobody-here/bulk/check', { text: '0241700001 2' })).status, 404);
  assert.equal((await place('kofi-lists', '0241700001 2\n12345 2', 900)).status, 400);
  assert.equal((await place('kofi-lists', '0241700001 2', 800)).status, 409, 'an old total is refused');
  assert.equal((await sql('SELECT count(*)::int AS n FROM orders'))[0].n, 0, 'nothing was made');
});

test('one payment makes every order paid once, with fee split, profits, tracking and no double from a repeated webhook', async () => {
  const text = '0241710001 @ 2GB\n0241710002 @ 5GB\n0271710003 @ 1GB'; const key = newKey();
  const r = await place('kofi-lists', text, 3600, { idempotency_key: key, contact_phone: '0201112233' });
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.match(r.data.reference, /^BP[A-Z0-9]{8}$/); assert.ok(r.data.authorizationUrl);
  const same = await place('kofi-lists', text, 3600, { idempotency_key: key, contact_phone: '0201112233' });
  assert.equal(same.data.reference, r.data.reference, 'pressing twice is the same payment');
  assert.equal(mod.provider.fakeLedger.get(r.data.reference).amountMinor, 3600);
  let v = (await guest.get(`/api/store/kofi-lists/bulk/${r.data.reference}?t=${r.data.token}`)).data;
  assert.equal(v.list.status, 'initialized'); assert.equal(v.orders.length, 3);
  assert.equal((await guest.get(`/api/store/kofi-lists/bulk/${r.data.reference}?t=wrong`)).status, 404);
  assert.equal((await guest.get(`/api/store/ama-lists/bulk/${r.data.reference}?t=${r.data.token}`)).status, 404);
  await Promise.all([hook(r.data.reference), hook(r.data.reference), hook(r.data.reference)]); await hook(r.data.reference);
  const os = await ordersOf(r.data.reference);
  assert.equal(os.length, 3);
  for (const o of os) { assert.ok(['paid', 'processing', 'queued'].includes(o.status), o.status); assert.equal(o.pay_status, 'success'); assert.equal(Number(o.total_minor), Number(o.paid_minor)); assert.equal(Number(o.agent_id), Number(agent.agentId)); assert.equal(o.contact_phone, '0201112233'); }
  assert.deepEqual(os.map((o) => Number(o.agent_profit_minor)), [100, 200, 100]);
  assert.equal(os.reduce((a, o) => a + Number(o.provider_fees_minor), 0), Math.round(3600 * 0.0195), 'the fee is shared with nothing lost');
  assert.equal((await sql(`SELECT count(*)::int AS n FROM jobs WHERE type = 'fulfil' AND (payload->>'orderId')::bigint = ANY($1::bigint[])`, [os.map((o) => o.id)]))[0].n, 3, 'each order is sent once');
  assert.equal((await sql(`SELECT count(*)::int AS n FROM refunds WHERE order_id = ANY($1::bigint[])`, [os.map((o) => o.id)]))[0].n, 0);
  v = (await guest.get(`/api/store/kofi-lists/bulk/${r.data.reference}?t=${r.data.token}`)).data;
  assert.equal(v.list.status, 'success');
  assert.equal((await guest.get(`/api/orders/${v.orders[0].reference}?t=${v.orders[0].token}`)).status, 200, 'every order opens on its own page');
  await mod.jobs.drainJobs();
  await owner.post(`/api/admin/orders/${os[0].reference}/record-delivery`, { note: 'Sent via the portal', confirm: true });
  assert.equal(Number((await sql(`SELECT sum(amount_minor)::int AS n FROM agent_ledger WHERE order_id = $1`, [os[0].id]))[0].n), 100, 'profit lands when that order is delivered');
});

test('a sub agent\'s list pays the sub agent and the agent above', async () => {
  const r = await place('ama-lists', '0241720001 2\n0241720002 2', 2200); assert.equal(r.status, 200, JSON.stringify(r.data));
  await hook(r.data.reference);
  for (const o of await ordersOf(r.data.reference)) { assert.equal(Number(o.agent_id), Number(sub.agentId)); assert.equal(Number(o.agent_profit_minor), 200); assert.equal(Number(o.parent_agent_id), Number(agent.agentId)); assert.equal(Number(o.parent_profit_minor), 100); }
});

test('one line failing refunds only that line, on the shared payment', async () => {
  const r = await place('kofi-lists', '0241730001 2\n0241730002 5', 3100); await hook(r.data.reference); await mod.jobs.drainJobs();
  const [a, b] = await ordersOf(r.data.reference);
  await sql(`UPDATE orders SET status = 'failed' WHERE id = $1`, [a.id]); await sql(`UPDATE delivery_attempts SET status = 'failed' WHERE order_id = $1`, [a.id]);
  const seen = []; const real = mod.provider.fakeLedger.get(r.data.reference);
  const f = await owner.post(`/api/admin/orders/${a.reference}/refund`, { reason: 'Network refused this number' });
  assert.equal(f.status, 200, JSON.stringify(f.data)); assert.ok(real && seen);
  const rf = await sql('SELECT * FROM refunds WHERE order_id = ANY($1::bigint[])', [[a.id, b.id]]);
  assert.equal(rf.length, 1); assert.equal(Number(rf[0].amount_minor), 900); assert.equal(rf[0].provider_refund_id, `fake-refund-${r.data.reference}`);
  assert.notEqual((await ordersOf(r.data.reference))[1].status, 'refund_pending');
});

test('a wrong amount is held for review; a failed payment sends nothing', async () => {
  const r = await place('kofi-lists', '0241740001 2\n0241740002 2', 1800);
  mod.provider.fakeLedger.get(r.data.reference).amountMinor = 100; await hook(r.data.reference); await mod.jobs.drainJobs();
  assert.deepEqual((await ordersOf(r.data.reference)).map((o) => o.status), ['needs_review', 'needs_review']);
  const f = await place('kofi-lists', '0241740003 2\n0241740004 2', 1800); await hook(f.data.reference, 'failed'); await mod.orders.confirmPayment(f.data.reference, 'verify');
  assert.deepEqual((await ordersOf(f.data.reference)).map((o) => o.status), ['payment_failed', 'payment_failed']);
  // The money shows up late: everything is sent.
  await hook(f.data.reference, 'success'); assert.ok((await ordersOf(f.data.reference)).every((o) => o.pay_status === 'success' && o.status !== 'payment_failed'));
});

test('a missed webhook is found by the regular check, and one line paid alone is not paid twice', async () => {
  const r = await place('kofi-lists', '0241750001 2\n0241750002 2', 1800); const [a] = await ordersOf(r.data.reference);
  const { orders } = (await guest.get(`/api/store/kofi-lists/bulk/${r.data.reference}?t=${r.data.token}`)).data; assert.equal(orders[0].reference, a.reference);
  const alone = await guest.post(`/api/orders/${a.reference}/pay?t=${orders[0].token}`, {});
  assert.equal(alone.status, 200, JSON.stringify(alone.data)); await payOrder(a.reference);
  mod.provider.fakeLedger.get(r.data.reference).status = 'success';
  await sql(`UPDATE payments SET created_at = now() - interval '5 minutes', verified_at = NULL WHERE status = 'initialized'`);
  await mod.orders.reconcileOpenPayments();
  const os = await ordersOf(r.data.reference); assert.ok(os.every((o) => o.pay_status === 'success'));
  assert.equal((await sql(`SELECT count(*)::int AS n FROM refunds WHERE order_id = ANY($1::bigint[])`, [os.map((o) => o.id)]))[0].n, alone.status === 200 ? 1 : 0);
});

test('a line the site cannot take closes the whole list, and nothing is charged', async () => {
  const l = (await owner.get('/api/admin/settings')).data.settings.limits;
  assert.equal((await owner.put('/api/admin/settings/limits', { ...l, same_number_minutes: 30 })).status, 200);
  const o = await checkout(guest, p2, { recipient_phone: '0241760002' }); await payOrder(o.data.reference);
  const r = await place('kofi-lists', '0241760001 2\n0241760002 2', 1800);
  assert.notEqual(r.status, 200, 'that number is already waiting for data');
  assert.match(JSON.stringify(r.data.error), /Line 2 \(0241760002\)/);
  assert.equal((await sql(`SELECT status FROM orders WHERE recipient_phone = '0241760001'`))[0].status, 'expired');
});

test('"please be patient" goes once, only to waiting orders, in the day, and one message for many', async () => {
  await sql(`UPDATE orders SET patience_at = now()`);
  const c = await customer('Yaa');
  const mk = async (cl, phone, min, st = 'processing') => { const o = await checkout(cl, p2, { recipient_phone: phone }); await sql(`UPDATE orders SET status = $2, is_test = false, paid_at = now() - make_interval(mins => $3) WHERE reference = $1`, [o.data.reference, st, min]); return o.data.reference; };
  await mk(c, '0241770001', 60); await mk(c, '0241770002', 90); await mk(c, '0241770003', 10); await mk(guest, '0241770004', 60); await mk(guest, '0241770005', 60, 'successful'); await mk(guest, '0241770006', 60 * 20);
  const day = new Date('2026-12-26T12:00:00Z');
  assert.equal(await patienceMessages(new Date('2026-12-26T23:00:00Z')), 0, 'nobody is woken at night');
  assert.equal(await patienceMessages(day), 2);
  const m = await sql(`SELECT title, body FROM notifications WHERE user_id = $1 AND type = 'patience'`, [c.id]);
  assert.equal(m.length, 1); assert.match(m[0].title, /2 orders/); assert.match(m[0].body, /do not order again/i);
  assert.equal(await patienceMessages(day), 0, 'never twice');
});
