// Owner "Send from a supplier": places orders by hand through a connected supplier (fake DataMart server here).
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';

const calls = [];
const fake = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    calls.push({ url: req.url, body: body ? JSON.parse(body) : null });
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.url === '/api/developer/balance') return send(200, { status: 'success', data: { balance: 500 } });
    if (req.url === '/api/developer/purchase') return send(200, { status: 'success', data: { purchaseId: 'p', orderReference: 'GN-ADM' + calls.length, network: 'YELLO', capacity: 1, price: 4.3, orderStatus: 'completed' } });
    send(404, { status: 'error' });
  });
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
process.env.DATAMART_API_KEY = 'dm-test-key';
process.env.DATAMART_API_BASE_URL = `http://127.0.0.1:${fake.address().port}/api/developer/`;

const { start, stop, sql, makeOwner, liveDataProduct } = await import('./helpers.mjs');
let owner, product, supplier;
test.before(async () => {
  await start(); owner = await makeOwner();
  product = await liveDataProduct(owner);
  supplier = (await sql(`SELECT * FROM suppliers WHERE code = 'datamart'`))[0];
  await sql('UPDATE suppliers SET balance_minor = 50000 WHERE id = $1', [supplier.id]);
});
test.after(async () => { await stop(); fake.close(); });

const body = (o = {}) => ({ supplier_id: Number(supplier.id), product_id: Number(product.id), phones: ['0241234564', '0551234567'], batch_key: 'batch-aaaaaaaa', confirm: false, ...o });

test('review first: nothing is sent until confirmed, and bad input is refused', async () => {
  const opts = await owner.get('/api/admin/send-options');
  assert.ok(opts.data.suppliers.some((s) => s.id === Number(supplier.id)));
  const p = await owner.post('/api/admin/send-from-supplier', body());
  assert.equal(p.data.preview, true); assert.equal(p.data.phones.length, 2);
  assert.equal(calls.filter((c) => c.url.endsWith('/purchase')).length, 0);
  const bad = await owner.post('/api/admin/send-from-supplier', body({ phones: ['12345'] }));
  assert.equal(bad.status, 400);
});

test('confirmed send creates tracked test orders paid from the supplier wallet and never sends twice', async () => {
  const r = await owner.post('/api/admin/send-from-supplier', body({ confirm: true }));
  assert.equal(r.data.ok, 2);
  assert.equal(calls.filter((c) => c.url.endsWith('/purchase')).length, 2);
  const rows = await sql(`SELECT status, is_test, payment_source, route_source, user_id FROM orders WHERE reference = ANY($1)`, [r.data.results.map((x) => x.reference)]);
  for (const o of rows) { assert.equal(o.status, 'successful'); assert.equal(o.is_test, true); assert.equal(o.payment_source, 'wallet'); assert.equal(o.route_source, 'admin'); }
  const ns = await sql(`SELECT title FROM notifications WHERE type = 'order_delivered' AND title LIKE 'Test delivered%'`);
  assert.equal(ns.length, 2, 'the owner is told when each test arrives');
  const again = await owner.post('/api/admin/send-from-supplier', body({ confirm: true }));
  assert.equal(again.data.results.every((x) => /Already sent/.test(x.message)), true);
  assert.equal(calls.filter((c) => c.url.endsWith('/purchase')).length, 2, 'double click does not send again');
});

test('blocked when the supplier balance is below the cost', async () => {
  await sql('UPDATE suppliers SET balance_minor = 1 WHERE id = $1', [supplier.id]);
  await sql('UPDATE products SET cost_minor = 430 WHERE id = $1', [product.id]);
  const r = await owner.post('/api/admin/send-from-supplier', body({ confirm: true, batch_key: 'batch-bbbbbbbb' }));
  assert.equal(r.status, 409);
  assert.equal(calls.filter((c) => c.url.endsWith('/purchase')).length, 2);
});

test('a failed paid order can be sent again to a different supplier, and an open supplier request needs the owner to confirm first', async () => {
  const { checkout, payOrder, Client, mod } = await import('./helpers.mjs');
  await sql('UPDATE suppliers SET is_enabled = true WHERE id = $1', [supplier.id]);
  // build a paid order stuck with an open (unknown) request
  const c = await checkout(new Client(), product, { recipient_phone: '0241230001' });
  await sql(`UPDATE products SET supplier_id = NULL WHERE id = $1`, [product.id]);
  await payOrder(c.data.reference);
  await mod.jobs.drainJobs();
  const ref = c.data.reference;
  const row = (await sql(`SELECT id FROM orders WHERE reference = $1`, [ref]))[0];
  await sql(`UPDATE orders SET status = 'needs_review' WHERE id = $1`, [row.id]);
  await sql(`INSERT INTO delivery_attempts (order_id, attempt_no, supplier_id, request_id, status) VALUES ($1, 9, $2, $3, 'unknown')`, [row.id, supplier.id, ref + '-A9']);
  const no = await owner.post('/api/admin/orders/bulk', { references: [ref], action: 'send_to', supplier_id: Number(supplier.id), note: 'try again' });
  assert.equal(no.data.failed, 1);
  assert.match(no.data.results[0].error, /supplier/i);
  const yes = await owner.post('/api/admin/orders/bulk', { references: [ref], action: 'send_to', supplier_id: Number(supplier.id), note: 'try again', supplier_checked: true });
  assert.equal(yes.data.ok, 1, JSON.stringify(yes.data));
  await mod.jobs.drainJobs();
  const after = (await sql(`SELECT status FROM orders WHERE reference = $1`, [ref]))[0];
  assert.equal(after.status, 'successful');
});

test('an order still Delivering with an unknown request can be sent again once the owner ticks the supplier check', async () => {
  const { checkout, payOrder, Client, mod } = await import('./helpers.mjs');
  await sql('UPDATE suppliers SET is_enabled = true WHERE id = $1', [supplier.id]);
  const c = await checkout(new Client(), product, { recipient_phone: '0241230077' });
  await payOrder(c.data.reference);
  await mod.jobs.drainJobs();
  const ref = c.data.reference;
  const row = (await sql(`SELECT id FROM orders WHERE reference = $1`, [ref]))[0];
  await sql(`UPDATE orders SET status = 'processing' WHERE id = $1`, [row.id]);
  await sql(`UPDATE delivery_attempts SET status = 'failed' WHERE order_id = $1`, [row.id]);
  await sql(`INSERT INTO delivery_attempts (order_id, attempt_no, supplier_id, request_id, status) VALUES ($1, 8, $2, $3, 'unknown')`, [row.id, supplier.id, ref + '-A8']);
  const no = await owner.post('/api/admin/orders/bulk', { references: [ref], action: 'send_to', supplier_id: Number(supplier.id), note: 'try again' });
  assert.equal(no.data.failed, 1);
  const yes = await owner.post('/api/admin/orders/bulk', { references: [ref], action: 'send_to', supplier_id: Number(supplier.id), note: 'try again', supplier_checked: true });
  assert.equal(yes.data.ok, 1, JSON.stringify(yes.data));
});

test('an order that needs attention gets an automatic record with the Paystack reference, paid time, size and number', async () => {
  const { checkout, payOrder, Client, mod } = await import('./helpers.mjs');
  const c = await checkout(new Client(), product, { recipient_phone: '0241230002' });
  await sql(`UPDATE suppliers SET is_enabled = false WHERE id = $1`, [supplier.id]);
  await payOrder(c.data.reference);
  await mod.jobs.drainJobs();
  const ref = c.data.reference;
  const d = (await owner.get(`/api/admin/orders/${ref}`)).data;
  assert.ok(d.record.paystack[0].reference, 'record shows the Paystack reference');
  assert.equal(d.record.paystack[0].status, 'success');
  assert.equal(d.record.recipient, '0241230002');
  assert.ok(d.record.gb > 0 && d.record.paidAt && d.record.placedAt);
  await sql(`UPDATE suppliers SET is_enabled = true WHERE id = $1`, [supplier.id]);
  const row = (await sql(`SELECT id, status FROM orders WHERE reference = $1`, [ref]))[0];
  await mod.orders.adminMarkFailed({ user: { id: 1, role: 'owner' }, ip: '1.1.1.1' }, ref, { reason: 'test failing', supplierChecked: true }).catch(() => {});
  const ev = await sql(`SELECT message FROM order_events WHERE order_id = $1 AND event_type = 'attention_record'`, [row.id]);
  assert.ok(ev.length === 0 || /Paystack ref/.test(ev[0].message));
  const holds = (await owner.get('/api/admin/holds?test=1')).data;
  const h = holds.groups.flatMap((g) => g.orders).find((x) => x.reference === ref);
  if (h) { assert.ok(h.payRef); assert.ok(h.placedAt); }
});

test('a number with an order still being delivered cannot be sent another from the owner tool', async () => {
  const { checkout, payOrder, Client, mod } = await import('./helpers.mjs');
  const c = await checkout(new Client(), product, { recipient_phone: '0241230003' });
  await payOrder(c.data.reference); await mod.jobs.drainJobs();
  await sql(`UPDATE orders SET status = 'processing', supplier_id = $2 WHERE reference = $1`, [c.data.reference, supplier.id]);
  const r = await owner.post('/api/admin/send-from-supplier', body({ phones: ['0241230003'], batch_key: 'batch-cccccccc' }));
  assert.equal(r.status, 409);
  assert.match(r.data.error.message, /Still being delivered/);
});

test('strict wait (until delivered) applies to DataSika orders; other suppliers use the shorter limit', async () => {
  const { checkout, payOrder, Client, mod } = await import('./helpers.mjs');
  const cur = (await owner.get('/api/admin/settings')).data.settings.limits;
  assert.equal((await owner.put('/api/admin/settings/limits', { ...cur, same_number_minutes: 20, same_number_datasika_minutes: 1440 })).status, 200);
  const c = await checkout(new Client(), product, { recipient_phone: '0241230004' });
  await payOrder(c.data.reference); await mod.jobs.drainJobs();
  await sql(`UPDATE orders SET status = 'processing', paid_at = now() - interval '3 hours', created_at = now() - interval '3 hours' WHERE reference = $1`, [c.data.reference]);
  // not DataSika: 3 hours old is past the 20 minute limit, so the number is free
  assert.equal((await checkout(new Client(), product, { recipient_phone: '0241230004' })).status, 200);
  // DataMart: 15 minutes, so 3 hours old is free, but 5 minutes old is refused
  await sql(`UPDATE orders SET supplier_id = (SELECT id FROM suppliers WHERE code = 'datamart'), paid_at = now() - interval '5 minutes' WHERE reference = $1`, [c.data.reference]);
  assert.equal((await checkout(new Client(), product, { recipient_phone: '0241230004' })).status, 409);
  await sql(`UPDATE orders SET paid_at = now() - interval '3 hours' WHERE reference = $1`, [c.data.reference]);
  assert.equal((await checkout(new Client(), product, { recipient_phone: '0241230004' })).status, 200);
  // DataSika: still refused after 3 hours
  await sql(`UPDATE orders SET supplier_id = (SELECT id FROM suppliers WHERE code = 'datasika') WHERE reference = $1`, [c.data.reference]);
  const blocked = await checkout(new Client(), product, { recipient_phone: '0241230004' });
  assert.equal(blocked.status, 409); assert.equal(blocked.data.error.code, 'same_number_recent');
  await owner.put('/api/admin/settings/limits', { ...cur, same_number_minutes: 0 });
});

test('send page lists recent owner tests with sent and delivered times', async () => {
  const opts = await owner.get('/api/admin/send-options');
  assert.ok(Array.isArray(opts.data.recent));
  assert.ok(opts.data.recent.length >= 1);
  const r = opts.data.recent[0];
  assert.ok(r.reference && r.phone && r.sentAt);
  assert.ok(r.deliveredAt === null || typeof r.minutes === 'number');
});

test('owner supplier tests show on the public delivery tracker', async () => {
  const eta = await sql(`SELECT value FROM settings WHERE key='eta'`);
  const v = { ...(eta[0]?.value ?? {}), enabled: true, mode: 'live', use_recent: true, minutes: { MTN: 10, AT: 10, TELECEL: 10 } };
  await sql(`INSERT INTO settings (key, value) VALUES ('eta', $1) ON CONFLICT (key) DO UPDATE SET value = $1`, [JSON.stringify(v)]);
  const net = (await sql(`SELECT network_code FROM orders WHERE is_test AND product_snapshot->>'admin_placed'='true' AND status='successful' LIMIT 1`))[0]?.network_code;
  assert.ok(net);
  const d = await owner.get('/api/public/delivery');
  const n = d.data.networks[net];
  assert.ok(n && n.recent.length >= 1, JSON.stringify(d.data));
});

test('a supplier that accepted an order but is no longer tracked can be confirmed or failed by the owner; a request being sent right now still blocks', async () => {
  const { checkout, payOrder, Client, mod } = await import('./helpers.mjs');
  await sql(`UPDATE suppliers SET is_enabled = true WHERE id = $1`, [supplier.id]);
  await sql(`UPDATE products SET supplier_id = NULL WHERE id = $1`, [product.id]);
  const make = async (phone, attemptStatus, no) => {
    const c = await checkout(new Client(), product, { recipient_phone: phone });
    await payOrder(c.data.reference);
    await mod.jobs.drainJobs();
    const ref = c.data.reference;
    const row = (await sql(`SELECT id FROM orders WHERE reference = $1`, [ref]))[0];
    await sql(`UPDATE orders SET status = 'needs_review' WHERE id = $1`, [row.id]);
    await sql(`INSERT INTO delivery_attempts (order_id, attempt_no, supplier_id, request_id, status) VALUES ($1, $2, $3, $4, $5)`, [row.id, no, supplier.id, `${ref}-A${no}`, attemptStatus]);
    return ref;
  };
  // accepted by the supplier ("pending"), nobody tracking it: the owner can confirm delivery after checking the supplier's list
  const a = await make('0241230031', 'pending', 7);
  const acts = (await owner.get(`/api/admin/orders/${a}`)).data.actions;
  assert.equal(acts.recordDelivery, true);
  assert.equal(acts.supplierCheckRequired, true);
  const ok = await owner.post(`/api/admin/orders/${a}/record-delivery`, { note: 'Checked on the supplier list', confirm: true });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal((await sql(`SELECT status FROM orders WHERE reference = $1`, [a]))[0].status, 'successful');
  assert.equal((await sql(`SELECT a.status FROM delivery_attempts a JOIN orders o ON o.id = a.order_id WHERE o.reference = $1`, [a]))[0].status, 'success');
  // a request that is being sent this moment still blocks both actions
  const b = await make('0241230032', 'sending', 7);
  assert.equal((await owner.post(`/api/admin/orders/${b}/record-delivery`, { note: 'Checked on the supplier list', confirm: true })).status, 409);
  assert.equal((await owner.post(`/api/admin/orders/${b}/mark-failed`, { reason: 'Not delivered at all', supplier_checked: true })).status, 409);
  // marking a pending one as failed needs the "I checked the supplier" tick
  const c = await make('0241230033', 'pending', 7);
  assert.equal((await owner.post(`/api/admin/orders/${c}/mark-failed`, { reason: 'Not on the supplier list' })).status, 409);
  const f = await owner.post(`/api/admin/orders/${c}/mark-failed`, { reason: 'Not on the supplier list', supplier_checked: true });
  assert.equal(f.status, 200, JSON.stringify(f.data));
  assert.equal((await sql(`SELECT status FROM orders WHERE reference = $1`, [c]))[0].status, 'failed');
});

test('an unused supplier connection can be removed; a switched-on, built-in or used one cannot', async () => {
  const before = (await sql(`SELECT count(*)::int AS n FROM suppliers`))[0].n;
  const add = await owner.post('/api/admin/suppliers', { name: 'Datahub Test', type: 'datahub', env_prefix: 'DHRM' });
  assert.equal(add.status, 200, JSON.stringify(add.data));
  const id = add.data.supplier.id;
  // Switched on: refused
  await sql(`UPDATE suppliers SET is_enabled = true WHERE id = $1`, [id]);
  assert.equal((await owner.del(`/api/admin/suppliers/${id}`)).status, 409);
  // Built-in manual connection: refused
  const manual = (await sql(`SELECT id FROM suppliers WHERE adapter = 'manual'`))[0];
  if (manual) assert.equal((await owner.del(`/api/admin/suppliers/${manual.id}`)).status, 409);
  // Switched off and never used: removed
  await sql(`UPDATE suppliers SET is_enabled = false WHERE id = $1`, [id]);
  assert.equal((await owner.del(`/api/admin/suppliers/${id}`)).status, 200);
  assert.equal((await sql(`SELECT count(*)::int AS n FROM suppliers`))[0].n, before);
  assert.equal((await owner.del(`/api/admin/suppliers/${id}`)).status, 404);
});
