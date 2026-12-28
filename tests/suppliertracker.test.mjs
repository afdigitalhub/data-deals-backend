// DataMart's live tracker: real times only, named as the supplier's, never holding up a page, and the key never leaves the server.
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
let reply = {}; const seen = [];
const srv = http.createServer((req, res) => { seen.push({ u: req.url, m: req.method, key: req.headers['x-api-key'] }); res.setHeader('content-type', 'application/json'); if (req.url.endsWith('/delivery-tracker')) return res.end(JSON.stringify(reply)); res.statusCode = 404; res.end('{}'); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
process.env.DMTRK_API_KEY = 'test-key-not-real'; process.env.DMTRK_API_BASE_URL = `http://127.0.0.1:${srv.address().port}`;
const { start, stop, sql, makeOwner, Client } = await import('./helpers.mjs');
const { readDatamartTracker, datamartLastDelivery } = await import('../dist/server/suppliers/adapters.js'); const { supplierLast, clearEtaCache } = await import('../dist/server/services/eta.js');
const wrap = (summary, trackingId = '1557392') => ({ status: 'success', data: { lastDelivered: { trackingId, summary } } });
test.after(async () => { await stop(); srv.close(); });

test('both ways they write the time are read exactly', () => {
  const a = readDatamartTracker(wrap('Tracking #1557392 — placed at Apr 03, 10:03 AM, delivered at Apr 03, 11:51 AM'), new Date('2026-04-03T12:00:00Z'));
  assert.deepEqual(a, { ref: '1557392', placedAt: '2026-04-03T10:03:00.000Z', deliveredAt: '2026-04-03T11:51:00.000Z', tookSeconds: 6480 });
  const b = readDatamartTracker(wrap('placed 27 Dec, 01:32 pm → delivered 27 Dec, 04:53 pm'), new Date('2026-12-27T17:00:00Z')); assert.equal(b.tookSeconds, 12060); assert.equal(b.deliveredAt, '2026-12-27T16:53:00.000Z');
  assert.equal(readDatamartTracker(wrap('placed at Dec 31, 11:50 PM, delivered at Jan 01, 12:20 AM'), new Date('2027-01-01T01:00:00Z')).tookSeconds, 1800, 'over the new year');
});
test('anything unclear is left out, never guessed', () => {
  const now = new Date('2026-04-03T12:00:00Z');
  for (const j of [null, {}, { status: 'error' }, wrap(''), wrap('Scanner is resting'), wrap('placed at Apr 03, 11:51 AM, delivered at Apr 03, 10:03 AM'), wrap('placed at soon, delivered at later'), wrap('placed at Mar 01, 10:00 AM, delivered at Apr 03, 10:03 AM')]) assert.equal(readDatamartTracker(j, now), null, JSON.stringify(j));
});
test('it is asked once a minute, and a slow supplier does not hold up the page', async () => {
  reply = wrap('x'); assert.equal(await datamartLastDelivery('datasika'), null); assert.equal(seen.length, 0);
  let calls = 0; const t = Date.now(); const slow = () => { calls++; return new Promise(() => {}); }; assert.equal(await supplierLast('datamart:SLOW', slow), null); assert.ok(Date.now() - t < 3000); await supplierLast('datamart:SLOW', slow); assert.equal(calls, 1);
  assert.equal(await supplierLast('datamart:OLD', async () => ({ ref: '1', placedAt: '2026-01-01T00:00:00Z', deliveredAt: '2026-01-01T01:00:00Z', tookSeconds: 3600 })), null, 'older than a day is not shown');
});
test('the public tracker shows their real time for MTN only, without the key', async () => {
  await start(); const owner = await makeOwner(); const p2 = (n) => String(n).padStart(2, '0'); const M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const f = (d) => `${M[d.getUTCMonth()]} ${p2(d.getUTCDate())}, ${p2(d.getUTCHours() % 12 || 12)}:${p2(d.getUTCMinutes())} ${d.getUTCHours() < 12 ? 'AM' : 'PM'}`; const done = new Date(Date.now() - 20 * 60_000), placed = new Date(done.getTime() - 201 * 60_000);
  reply = wrap(`Tracking #2437100 — placed at ${f(placed)}, delivered at ${f(done)}`, '2437100');
  const [s] = await sql(`INSERT INTO suppliers (code, name, adapter, is_enabled) VALUES ('dmtrk','DataMart','datamart:DMTRK',true) RETURNING id`); const eta = (await owner.get('/api/admin/settings')).data.settings.eta; assert.ok(eta);
  assert.equal((await owner.put('/api/admin/routing', { default_supplier_id: Number(s.id), networks: { MTN: null, AT: null, TELECEL: null } })).status, 200); clearEtaCache();
  const { liveDelivery } = await import('../dist/server/services/eta.js'); const mtn = await liveDelivery('MTN'); assert.equal(mtn.supplier.ref, '2437100'); assert.equal(mtn.supplier.tookSeconds, 201 * 60); assert.equal(mtn.state, 'slow'); assert.equal(mtn.minutes, 205); assert.equal(mtn.lastOrder, null);
  assert.equal((await liveDelivery('TELECEL')).supplier ?? null, null); const hit = seen.find((x) => x.u.endsWith('/delivery-tracker')); assert.equal(hit.m, 'GET'); assert.equal(hit.key, 'test-key-not-real'); assert.ok(!JSON.stringify(mtn).includes('test-key'));
  void Client;
});
