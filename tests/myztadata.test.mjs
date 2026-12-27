import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
const { start, stop, sql } = await import('./helpers.mjs'); // first: it chooses the test database
const { interpretMyztaOrder, interpretMyztaTransaction, readMyztaPackages, adapterFor, ADAPTER_TYPES, myztaPrices } = await import('../dist/server/suppliers/adapters.js');

test('myztadata: order replies are strict and never guess', () => {
  const ok = interpretMyztaOrder(200, { success: true, message: 'Package purchased successfully.', transaction_code: 'txn_1' });
  assert.equal(ok.outcome, 'pending'); assert.equal(ok.supplierReference, 'txn_1');
  assert.equal(interpretMyztaOrder(200, { success: true }).outcome, 'unknown', 'no code: do not guess');
  assert.equal(interpretMyztaOrder(200, null).outcome, 'unknown');
  assert.equal(interpretMyztaOrder(200, { success: false, message: 'x' }).outcome, 'failed');
  assert.equal(interpretMyztaOrder(403, { success: false, message: 'Your store is paused by your store owner.' }).outcome, 'failed');
  assert.equal(interpretMyztaOrder(400, { success: false, message: 'Insufficient wallet balance' }).lowBalance, true);
  for (const h of [500, 502, 408, 409, 0]) assert.equal(interpretMyztaOrder(h, null).outcome, 'unknown');
});

test('myztadata: only DELIVERED counts as delivered', () => {
  const t = (...s) => ({ transaction_code: 'txn_1', amount: 5, order_items: s.map((status) => ({ status, price: 5 })) });
  assert.equal(interpretMyztaTransaction(t('DELIVERED'), 'txn_1').outcome, 'success'); assert.equal(interpretMyztaTransaction(t('DELIVERED'), 'txn_1').costMinor, 500);
  for (const s of ['PLACED', 'PROCESSING', 'SOMETHING NEW', '']) assert.equal(interpretMyztaTransaction(t(s), 'txn_1').outcome, 'pending');
  for (const s of ['FAILED', 'REFUNDED', 'CANCELLED']) assert.equal(interpretMyztaTransaction(t(s), 'txn_1').outcome, 'failed');
  assert.equal(interpretMyztaTransaction(t('DELIVERED', 'PLACED'), 'txn_1').outcome, 'pending'); assert.equal(interpretMyztaTransaction({}, 'txn_1').outcome, 'pending');
});

test('myztadata: the exact line, size and id come from their list, and nothing is bought when it does not match', async () => {
  const seen = []; let single = false;
  const pk = (network_id, network, volume, console_price, status = 'In Stock') => ({ id: network_id * 10 + volume, name: network, network_id, network, volume, volumeGB: `${volume}GB`, console_price, status });
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
      seen.push({ m: req.method, u: req.url, h: req.headers, b: b ? JSON.parse(b) : null }); res.setHeader('content-type', 'application/json');
      if (req.headers['x-api-key'] === 'blocked') { res.statusCode = 403; res.setHeader('server', 'shield'); return res.end('<html><title>Just a moment</title><script>x()</script><p>Access denied</p></html>'); }
      if (req.headers['x-api-key'] !== 'test-key-not-real') { res.statusCode = 401; return res.end('{"message":"Invalid API key"}'); }
      if (req.url === '/check-console-balance') return res.end(JSON.stringify({ status: 'Success', userConsoleWalletBalance: 150.5 }));
      if (req.url === '/fetch-data-packages') return res.end(JSON.stringify([pk(9, 'INACTIVE MTN XPRESS', 1, '1.00'), pk(3, 'MTN', 1, '4.10'), pk(3, 'MTN', 2, 8.2, 'Out of Stock'), pk(76, 'MTN XPRESS', 1, 5), pk(5, 'AT - iSHare', 5, 20), pk(6, 'AT - BigTime', 5, 15), pk(4, 'TELECEL', 10, 38)]));
      if (req.url === '/buy-other-package') return res.end(JSON.stringify({ success: true, message: 'Package purchased successfully.', transaction_code: 'txn_9' }));
      if (req.url === '/fetch-other-network-transaction' && single) return res.end(JSON.stringify({ transaction_code: 'txn_9', amount: 5, order_items: [{ status: 'DELIVERED' }] }));
      if (req.url === '/fetch-other-network-transactions') return res.end(JSON.stringify([{ transaction_code: 'txn_8', order_items: [{ status: 'DELIVERED' }] }, { transaction_code: 'txn_9', order_items: [{ status: 'PLACED' }] }]));
      res.statusCode = 404; res.end('{"message":"No active transactions found."}');
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  process.env.MZTEST_API_KEY = 'test-key-not-real'; process.env.MZTEST_API_BASE_URL = `http://127.0.0.1:${srv.address().port}`;
  const buys = () => seen.filter((s) => s.u === '/buy-other-package');
  const go = (o) => adapterFor('myztadata:MZTEST').deliver({ requestId: 'AIGX-A1', kind: 'data', network: 'MTN', recipient: '0241234567', productCode: null, faceValueMinor: null, dataMb: 1024, ...o });
  try {
    const a = adapterFor('myztadata:MZTEST'); assert.ok(ADAPTER_TYPES.some((t) => t.type === 'myztadata'));
    const t = await a.testConnection(); assert.equal(t.ok, true); assert.equal(t.balanceMinor, 15050);
    const n = await go({}); assert.equal(n.outcome, 'pending'); assert.equal(n.supplierReference, 'txn_9'); assert.equal(n.costMinor, 410);
    assert.deepEqual(buys().at(-1).b, { recipient_msisdn: '0241234567', network_id: 3, shared_bundle: 1000, external_api_ref: 'AIGX-A1' }); assert.equal(buys().at(-1).h['idempotency-key'], 'aig-AIGX-A1');
    const x = await go({ productCode: 'EXPRESS' }); assert.equal(x.costMinor, 500); assert.equal(buys().at(-1).b.network_id, 76, 'Express goes to MTN XPRESS, never to INACTIVE');
    await go({ network: 'AT', dataMb: 5120 }); assert.equal(buys().at(-1).b.network_id, 5);
    const before = buys().length;
    assert.equal((await go({ dataMb: 2048 })).outcome, 'failed', 'out of stock'); assert.equal((await go({ dataMb: 3072 })).outcome, 'failed', 'no such size');
    assert.ok(a.unsupported({ requestId: 'x', kind: 'airtime', network: 'MTN', recipient: '0', productCode: null, faceValueMinor: 500 }));
    assert.equal(buys().length, before, 'nothing was bought');
    assert.equal((await a.checkStatus({}, 'txn_9')).outcome, 'pending', 'read from the list'); single = true; assert.equal((await a.checkStatus({}, 'txn_9')).outcome, 'success');
    assert.equal((await a.checkStatus({}, 'txn_7')).outcome, 'pending', 'an order they do not show is never called delivered');
    const p = await a.priceList(); assert.equal(p.items.filter((i) => i.network === 'MTN').length, 3); assert.ok(!p.items.some((i) => i.priceMinor === 100), 'the inactive line is left out');
    const lines = await myztaPrices('MZTEST'); assert.equal(lines.items.length, 7); assert.ok(!JSON.stringify(lines).includes('test-key'));
    process.env.MZBAD_API_KEY = 'wrong'; process.env.MZBAD_API_BASE_URL = process.env.MZTEST_API_BASE_URL;
    assert.match((await adapterFor('myztadata:MZBAD').testConnection()).message, /rejected the API key/);
    process.env.MZBAD_API_KEY = 'blocked'; assert.match((await adapterFor('myztadata:MZBAD').testConnection()).message, /blocked our server/); assert.equal((await myztaPrices('MZBAD')).note, 'shield: Just a moment Access denied');
  } finally { srv.close(); }
  assert.deepEqual(readMyztaPackages({ message: 'No active packages found.' }), []);
});

test('myztadata: the update adds it switched off, only once, and routes nothing to it', async () => {
  await start();
  try {
    const m = readFileSync(new URL('../server/db/migrations/068_myztadata.sql', import.meta.url), 'utf8');
    assert.equal((await sql(`SELECT count(*)::int AS n FROM suppliers WHERE adapter = 'myztadata'`))[0].n, 0);
    await sql(`INSERT INTO suppliers (code, name, adapter, is_enabled) VALUES ('databosshub', 'DataBossHub', 'databosshub', false)`);
    await sql(m); await sql(m);
    const rows = await sql(`SELECT is_enabled FROM suppliers WHERE adapter = 'myztadata'`); assert.deepEqual(rows.map((r) => r.is_enabled), [false]);
  } finally { await stop(); }
});
