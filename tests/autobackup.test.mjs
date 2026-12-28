// The nightly copy: complete, locked, sent once, and every table can be rebuilt from it exactly.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, sql, Client, makeOwner, liveDataProduct, checkout } from './helpers.mjs';
const bk = await import('../dist/server/services/autobackup.js');
let owner; before(async () => { await start(); owner = await makeOwner(); const p = await liveDataProduct(owner); for (let i = 0; i < 3; i++) await checkout(new Client(), p, { recipient_phone: `024355000${i}` }); }); after(async () => { await stop(); });
test('every table can be rebuilt from the copy, row for row', async () => {
  const b = await bk.makeBackup(true); const rows = bk.openBackup(b.file); assert.equal(rows.length, b.rows); assert.ok(b.counts.orders >= 3); assert.equal(b.counts.sessions, undefined);
  await sql('CREATE SCHEMA rebuilt'); let checked = 0;
  for (const [t, n] of Object.entries(b.counts)) {
    if (!n) continue; await sql(`CREATE TABLE rebuilt."${t}" (LIKE public."${t}")`); const list = rows.filter((r) => r.table === t).map((r) => r.row);
    await sql(`INSERT INTO rebuilt."${t}" SELECT * FROM jsonb_populate_recordset(NULL::rebuilt."${t}", $1::jsonb)`, [JSON.stringify(list)]);
    const [d] = await sql(`SELECT (SELECT count(*) FROM (SELECT to_jsonb(a) FROM public."${t}" a EXCEPT ALL SELECT to_jsonb(b) FROM rebuilt."${t}" b) x)::int AS missing, (SELECT count(*) FROM rebuilt."${t}")::int AS n`); assert.equal(d.missing, 0, t); assert.equal(d.n, n, t); checked++;
  }
  assert.ok(checked > 8);
});
test('it is locked: no names inside, a wrong key or one changed letter does not open it', async () => {
  const { file } = await bk.makeBackup(); assert.ok(!file.includes('0243550001')); assert.throws(() => bk.openBackup(file, 'another-key')); const i = Math.floor(file.length / 2); assert.throws(() => bk.openBackup(file.slice(0, i) + (file[i] === 'A' ? 'B' : 'A') + file.slice(i + 1))); assert.throws(() => bk.openBackup('hello'));
});
test('from 2 am, once a day, to owners only; a refused email is not counted as sent', async () => {
  const day = '2026-12-28'; assert.equal(await bk.backupDue(new Date(`${day}T01:59:00Z`)), null); assert.equal(await bk.backupDue(new Date(`${day}T02:01:00Z`)), day);
  await assert.rejects(bk.sendBackup(day, async () => false)); assert.equal(await bk.backupDue(new Date(`${day}T09:00:00Z`)), day);
  const got = []; const send = async (to, subject, text, file) => { got.push({ to, subject, text, file }); return true; }; await bk.sendBackup(day, send); await bk.sendBackup(day, send);
  assert.equal(got.length, 1); assert.match(got[0].subject, /Daily backup, 2026-12-28/); assert.ok(bk.openBackup(Buffer.from(got[0].file.base64, 'base64').toString('utf8')).length > 5); assert.equal(await bk.backupDue(new Date(`${day}T09:00:00Z`)), null);
});
