// The website finds its own problems, tells the owner once, counts every order once, and says when it is fixed.
import test from 'node:test';
import assert from 'node:assert/strict';
process.env.VAPID_PUBLIC_KEY = 'test'; process.env.VAPID_PRIVATE_KEY = 'test'; // phone alerts are queued, nobody is subscribed
const { start, stop, sql, makeOwner, liveDataProduct, Client, mod } = await import('./helpers.mjs');
const W = await import('../dist/server/services/watch.js'); let owner, p, sup, i = 0; const keys = async () => (await W.findProblems()).map((x) => x.key.split(':')[0]).sort(); const alerts = async (t) => (await sql(`SELECT count(*)::int AS n FROM notifications WHERE type = 'admin_alert' AND title LIKE $1`, [t]))[0].n;
const ask = async (q, as = owner) => { await sql('DELETE FROM rate_limits').catch(() => {}); return (await as.post('/api/assistant', { messages: [{ role: 'user', content: q }] })).data; };
const order = async (status, hours, tries = 1, del = null) => { const [o] = await sql(`INSERT INTO orders (reference, idempotency_key, access_token_hash, contact_email, recipient_phone, network_code, product_id, kind, product_snapshot, price_minor, total_minor, status, supplier_id, paid_at, delivered_at, created_at, is_test) VALUES ($1,$2,'x','a@b.co','0241110001','MTN',$3,'data','{"name":"2GB","data_mb":2048}',940,940,$4,$5, now() - make_interval(mins => ($6::float * 60)::int), CASE WHEN $7::float IS NULL THEN NULL ELSE now() - make_interval(mins => ($7::float * 60)::int) END, now() - make_interval(mins => ($6::float * 60)::int), false) RETURNING id`, [`AIG${String(++i).padStart(7, 'W')}`, `watch-key-${i}-000000`, p.id, status, sup, hours, del]);
  for (let n = 1; n <= tries; n++) await sql(`INSERT INTO delivery_attempts (order_id, supplier_id, attempt_no, request_id, status) VALUES ($1,$2,$3,$4,'pending')`, [o.id, sup, n, `w-${o.id}-${n}`]).catch(async () => { await sql(`UPDATE delivery_attempts SET status = 'failed' WHERE order_id = $1`, [o.id]); await sql(`INSERT INTO delivery_attempts (order_id, supplier_id, attempt_no, request_id, status) VALUES ($1,$2,$3,$4,'pending')`, [o.id, sup, n, `w-${o.id}-${n}`]); }); return Number(o.id); };
test.before(async () => { await start(); owner = await makeOwner(); p = await liveDataProduct(owner, { price_minor: 940 }); sup = Number((await sql(`SELECT id FROM suppliers WHERE adapter = 'datasika'`))[0].id); });
test.after(stop);
test('nothing wrong: no alert, and Shaizy says so', async () => { assert.deepEqual(await keys(), []); await W.watchSite(); assert.equal((await sql('SELECT count(*)::int AS n FROM site_problems'))[0].n, 0); assert.match((await ask('Is anything wrong with my site?')).reply, /Nothing is wrong/); });
test('a price in the fee box: told once, shown, answered, and confirmed when fixed', async () => {
  await sql('UPDATE products SET fee_minor = 940 WHERE id = $1', [p.id]); await Promise.all([W.watchSite(), W.watchSite()]); await W.watchSite(); assert.equal(await alerts('%customers see a wrong price'), 1); const h = (await owner.get('/api/admin/command/health')).data.health; assert.match(h.problems[0].body, /customers see GHS 18\.80/);
  const a = await ask('check my site'); assert.match(a.reply, /1 thing to fix/); assert.match(a.reply, /GHS 18\.80/); assert.doesNotMatch((await ask('Is anything wrong with my site?', new Client())).reply, /18\.80/, 'only the owner hears this');
  await sql('UPDATE products SET fee_minor = 0 WHERE id = $1', [p.id]); await W.watchSite(); await W.watchSite(); assert.equal(await alerts('Fixed:%'), 1); assert.deepEqual(await keys(), []);
});
test('a big price change is told; a normal one is not', async () => {
  const two = await liveDataProduct(owner, { name: '7GB', data_mb: 7168, price_minor: 940 }); const r = (await sql('SELECT * FROM products WHERE id = $1', [two.id]))[0]; const save = (m) => owner.put(`/api/admin/products/${two.id}`, { kind: 'data', network_code: r.network_code, name: r.name, category: r.category, data_mb: Number(r.data_mb), validity_label: r.validity_label, price_minor: m, fee_minor: 0 });
  assert.equal((await save(980)).status, 200); assert.deepEqual(await keys(), []); assert.equal((await save(1880)).status, 200); assert.deepEqual(await keys(), ['jump']); await W.watchSite(); await W.watchSite(new Date(Date.now() + 8 * 3600_000)); assert.equal(await alerts('%big price change'), 1); assert.equal((await save(945)).status, 200); assert.deepEqual(await keys(), [], 'corrected');
  await sql('ALTER TABLE audit_logs DISABLE TRIGGER USER').catch(() => {}); await sql(`UPDATE audit_logs SET created_at = created_at - interval '25 hours' WHERE entity_id = $1 AND (after_data->>'price_minor') IN ('980','1880')`, [String(two.id)]); assert.deepEqual(await keys(), [], 'the correction is not called strange the next day'); await sql('ALTER TABLE audit_logs ENABLE TRIGGER USER').catch(() => {});
});
test('a supplier that stopped: every order counted once, however often it was tried', async () => {
  await order('successful', 5, 1, 4); for (const t of [3, 1, 2]) await order('processing', 3, t); await order('processing', 0.1); const x = (await W.findProblems()).find((y) => y.key === `stop:${sup}`); assert.ok(x); assert.match(x.body, /^3 orders \(GHS 28\.20\)/); await W.watchSite(); assert.equal(await alerts('%has stopped delivering'), 1);
  assert.match((await ask('what is wrong')).reply, /has stopped delivering/); await order('successful', 1, 1, 0.05); assert.ok(!(await keys()).includes('stop')); await W.watchSite(); assert.equal(await alerts('Fixed:%has stopped delivering'), 1);
});
test('selling below the supplier price, and agents above customers', async () => {
  await sql(`UPDATE orders SET actual_cost_minor = 1000 WHERE status = 'successful'`); await sql(`INSERT INTO agent_cost_prices (product_id, price_minor) VALUES ($1, 960) ON CONFLICT (product_id) DO UPDATE SET price_minor = 960`, [p.id]); const k = await keys(); assert.ok(k.includes('loss') && k.includes('agent'), k.join());
  await sql(`UPDATE orders SET is_test = true WHERE status = 'successful'`); assert.ok(!(await keys()).includes('loss'), 'the owner\'s own test order never raises the alarm'); await sql(`UPDATE orders SET is_test = false WHERE status = 'successful'`);
});
test('a supplier that is switched off while orders still go to it, and paid orders nobody sent', async () => {
  const none = { default_supplier_id: null, networks: { MTN: null, AT: null, TELECEL: null } }; const has = async (k) => (await W.findProblems()).find((x) => x.key === k);
  const [was] = await sql('SELECT is_enabled FROM suppliers WHERE id = $1', [sup]);
  assert.equal((await owner.put('/api/admin/routing', { ...none, networks: { ...none.networks, MTN: sup } })).status, 200);
  await sql('UPDATE suppliers SET is_enabled = true WHERE id = $1', [sup]); assert.equal(await has('off:MTN'), undefined);
  await sql('UPDATE suppliers SET is_enabled = false WHERE id = $1', [sup]); const x = await has('off:MTN'); assert.match(x.title, /MTN orders are not being sent/); assert.match(x.body, /switched off/);
  await W.watchSite(); await W.watchSite(); assert.equal(await alerts('MTN orders are not being sent'), 1, 'told once');
  await sql('UPDATE suppliers SET is_enabled = true WHERE id = $1', [sup]); await W.watchSite(); assert.equal(await alerts('Fixed: MTN orders are not being sent%'), 1);
  await sql('UPDATE suppliers SET is_enabled = $2 WHERE id = $1', [sup, was.is_enabled]); assert.equal((await owner.put('/api/admin/routing', none)).status, 200);
  assert.equal(await has('held'), undefined); await order('queued', 1, 0); await sql(`UPDATE orders SET fulfilment_mode = 'auto' WHERE status = 'queued'`); assert.equal(await has('held'), undefined, 'waiting to be tried again is not stuck');
  await sql(`UPDATE orders SET fulfilment_mode = 'manual' WHERE status = 'queued'`); assert.match((await has('held')).body, /1 order .*not sent to any supplier/);
  await sql(`UPDATE orders SET paid_at = now() WHERE status = 'queued'`); assert.equal(await has('held'), undefined, 'the first 10 minutes are quiet');
});
test('orders sending for over a day are told, so nobody is forgotten', async () => {
  const has = async () => (await W.findProblems()).find((x) => x.key === 'long'); const was = await has(); await order('processing', 30); const x = await has(); assert.ok(x); assert.match(x.title, /sending for over a day/); assert.notEqual(x.body, was?.body);
});
test('small talk gets a kind answer, and business questions still work', async () => {
  const c = new Client(); for (const [q, re] of [["I'm hungry", /eat something/], ['Om hungry', /eat something/], ['Water', /eat something/], ["I've heard you", /here if you need/], ['Whom am I to you', /our visitor/], ['I love you', /important here/], ['Massa massa', /I am here/], ['Answer me before I bring canes to you', /no canes/], ['Mati', /here if you need/]]) { const r = await ask(q, c); assert.match(r.reply, re, `${q}: ${r.reply}`); assert.ok(!r.handoff, q); }
  assert.match((await ask('I have a problem with my order', c)).reply, /phone number|order number/); assert.match((await ask('How is today?')).reply, /profit|Sales/i);
});
test('a supplier wallet that is finishing: told at once, again every hour, and confirmed once after the top-up', async () => {
  const [s] = await sql(`INSERT INTO suppliers (code, name, adapter, is_enabled, balance_minor, balance_checked_at) VALUES ('lowtest','LowTest','datahub:LOWT',true,50000,now()) RETURNING id`); const set = (m) => sql(`UPDATE suppliers SET balance_minor = $2, balance_checked_at = now() WHERE id = $1`, [s.id, m]); const mine = async () => (await W.findProblems()).filter((x) => x.key.startsWith(`low:${s.id}`));
  await set(157); assert.deepEqual(await mine(), [], 'nobody uses this supplier, so nobody is disturbed'); await sql(`UPDATE products SET supplier_id = $2 WHERE id = $1`, [p.id, s.id]);
  await set(15100); assert.deepEqual(await mine(), []); await set(14900); assert.equal((await mine()).length, 1, 'told from GHS 150'); await set(50000); assert.deepEqual(await mine(), []); await set(9000); assert.match((await mine())[0].body, /GHS 90\.00 is left in your LowTest wallet/); const noon = new Date(); noon.setUTCHours(12, 0, 0, 0); const told = async () => (await sql(`SELECT told_at FROM site_problems WHERE key LIKE $1 AND fixed_at IS NULL`, [`low:${s.id}%`]))[0]?.told_at?.toISOString();
  const rings = async () => (await sql(`SELECT count(*)::int AS n FROM jobs WHERE type = 'push_users' AND payload->'msg'->>'ring' = 'true'`))[0].n; await W.watchSite(noon); const a = await told(); await W.watchSite(new Date(noon.getTime() + 30 * 60_000)); assert.equal(await told(), a, 'not every minute'); assert.equal(await rings(), 0, 'no ringing after 15 minutes');
  for (const m of [1, 1, 2]) await W.watchSite(new Date(noon.getTime() + m * 60_000)); assert.equal(await rings(), 2, 'rings once a minute'); await sql(`UPDATE notifications SET read_at = now() WHERE type = 'admin_alert'`); await W.watchSite(new Date(noon.getTime() + 3 * 60_000)); assert.equal(await rings(), 2, 'opening the alerts stops it');
  await W.watchSite(new Date(noon.getTime() + 61 * 60_000)); assert.notEqual(await told(), a, 'again after an hour');
  await set(157); await W.watchSite(new Date(noon.getTime() + 62 * 60_000)); assert.equal(await alerts('LowTest money is finished'), 1); assert.equal(await alerts('Fixed: LowTest%'), 0, 'going from low to finished is not fixed');
  await set(60000); await W.watchSite(noon); await W.watchSite(noon); assert.equal(await alerts('Fixed: LowTest%'), 1); await sql(`UPDATE products SET supplier_id = NULL WHERE id = $1`, [p.id]); await sql(`UPDATE suppliers SET is_enabled = false WHERE id = $1`, [s.id]);
});
