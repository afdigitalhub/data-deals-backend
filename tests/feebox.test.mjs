// A price typed in the fee box would double what customers pay, so it is refused and nothing changes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, sql, makeOwner, liveDataProduct } from './helpers.mjs';
let owner, p; test.before(async () => { await start(); owner = await makeOwner(); p = await liveDataProduct(owner); }); test.after(stop);
test('a fee as big as the price is refused; a small fee and zero are fine', async () => {
  const [r] = await sql('SELECT * FROM products WHERE id = $1', [p.id]); const body = (fee) => ({ kind: 'data', network_code: r.network_code, name: r.name, category: r.category, data_mb: Number(r.data_mb), validity_label: r.validity_label, price_minor: 1000, fee_minor: fee });
  const save = (fee) => owner.put(`/api/admin/products/${p.id}`, body(fee)); const bad = await save(1010); assert.equal(bad.status, 400, JSON.stringify(bad.data)); assert.match(JSON.stringify(bad.data), /customers would pay GHS 20\.10/); assert.equal(Number((await sql('SELECT fee_minor FROM products WHERE id = $1', [p.id]))[0].fee_minor), 0);
  for (const f of [100, 0]) { const ok = await save(f); assert.equal(ok.status, 200, JSON.stringify(ok.data)); }
});
