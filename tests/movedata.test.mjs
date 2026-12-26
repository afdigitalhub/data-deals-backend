// Moving the site to a new database: everything arrives and matches, or nothing changes at all.
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { start, stop, sql, makeOwner, liveDataProduct } from './helpers.mjs';
const { moveData } = await import('../dist/server/db/movedata.js');
const base = process.env.DATABASE_URL; const name = `mv_${process.pid}_${Date.now()}`; const to = (() => { const u = new URL(base); u.pathname = `/${name}`; return u.toString(); })();
const on = async (q, p) => { const c = new pg.Client({ connectionString: to }); await c.connect(); try { return (await c.query(q, p)).rows; } finally { await c.end(); } };
test.before(async () => { await start(); const o = await makeOwner(); await liveDataProduct(o, { network_code: 'MTN' }); });
test.after(async () => { await sql(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); await stop(); });
test('a table that cannot arrive stops the move and leaves the new database as it was', async () => {
  await sql(`CREATE DATABASE ${name}`); const { readdirSync, readFileSync } = await import('node:fs');
  for (const f of readdirSync(new URL('../server/db/migrations', import.meta.url)).filter((x) => x.endsWith('.sql')).sort()) await on(readFileSync(new URL(`../server/db/migrations/${f}`, import.meta.url), 'utf8'));
  await on('CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())');
  await sql('CREATE TABLE only_here (id int)'); const before = (await on('SELECT count(*)::int AS n FROM suppliers'))[0].n;
  await assert.rejects(moveData(base, to), /no table only_here/); await sql('DROP TABLE only_here');
  assert.equal((await on('SELECT count(*)::int AS n FROM suppliers'))[0].n, before); assert.equal((await on(`SELECT to_regclass('public.database_move') AS t`))[0].t, null); assert.ok((await on(`SELECT count(*)::int AS n FROM pg_constraint WHERE contype = 'f'`))[0].n > 50);
});
test('everything arrives once, with the same numbers, links and next ids', async () => {
  const r = await moveData(base, to); assert.ok(r.tables > 80 && r.rows > 20); assert.equal(await moveData(base, to), null, 'only once');
  for (const t of ['users', 'products', 'settings', 'audit_logs', 'schema_migrations']) assert.equal((await on(`SELECT count(*)::int AS n FROM ${t}`))[0].n, (await sql(`SELECT count(*)::int AS n FROM ${t}`))[0].n, t);
  const fk = `SELECT count(*)::int AS n FROM pg_constraint WHERE contype = 'f'`; assert.equal((await on(fk))[0].n, (await sql(fk))[0].n); assert.equal(Number((await on('SELECT last_value AS v FROM users_id_seq'))[0].v), Number((await sql('SELECT last_value AS v FROM users_id_seq'))[0].v));
  assert.equal((await on(`SELECT count(*)::int AS n FROM pg_trigger WHERE NOT tgisinternal AND tgenabled <> 'O'`))[0].n, 0);
  assert.equal(await moveData('', to), null, 'nothing to do without an old database');
});
