// A crowd ordering at the same second: everybody waits in line, nobody gets an error, nobody is ordered twice.
import test from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, sql, makeOwner, liveDataProduct, Client, checkout, mod } from './helpers.mjs';
let p; test.before(async () => { await start(); p = await liveDataProduct(await makeOwner(), { network_code: 'MTN' }); }); test.after(stop);
test('250 orders at once with cold settings: all go through, once each', async () => {
  mod.settings.clearSettingsCache(); const again = setInterval(() => mod.settings.clearSettingsCache(), 5);
  const r = await Promise.all(Array.from({ length: 250 }, (_, i) => checkout(new Client(), p, { recipient_phone: `024${7000000 + i}`, email: `crowd${i}@example.com` }))); clearInterval(again);
  assert.deepEqual([...new Set(r.map((x) => x.status))], [200]); assert.equal(new Set(r.map((x) => x.data.reference)).size, 250); assert.equal((await sql('SELECT count(*)::int AS n FROM orders'))[0].n, 250);
});
test('a transaction inside a transaction does not wait for itself, and places are given back after an error', async () => {
  const { tx } = mod.pool; const out = await Promise.all(Array.from({ length: 40 }, () => tx(async () => tx(async (d) => (await d.query('SELECT 1 AS n')).rows[0].n)))); assert.equal(out.length, 40);
  await Promise.all(Array.from({ length: 40 }, () => assert.rejects(tx(async () => { throw new Error('no'); }), /no/))); assert.equal(await tx(async (d) => (await d.query('SELECT 2 AS n')).rows[0].n), 2);
});
