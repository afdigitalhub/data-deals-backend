import pg from 'pg';
import { config } from '../config.js';
import { log } from '../lib/log.js';

/**
 * Moves everything from the old database (DATABASE_URL) to the new one (NEW_DATABASE_URL), once, when the site starts.
 * All in one transaction on the new side: either every table arrives and matches the old one, or nothing changes and the
 * start fails, so the running site stays on the old database. The old database is only read, never changed.
 */
const ident = (s: string) => '"' + s.replace(/"/g, '""') + '"';
function client(raw: string) {
  const url = new URL(raw);
  const plain = url.searchParams.has('host') || !url.hostname.includes('.'); // same private network, or this machine
  url.searchParams.delete('sslmode'); url.searchParams.delete('channel_binding');
  // int8 stays text here, so nothing is rounded on the way.
  return new pg.Client({ connectionString: url.toString(), ssl: plain ? undefined : { rejectUnauthorized: true }, connectionTimeoutMillis: 20_000, types: { getTypeParser: () => (v: any) => v } as any });
}
const TABLES = `SELECT c.relname AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r','p') AND NOT c.relispartition AND c.relname <> 'database_move' ORDER BY 1`;
const COLS = `SELECT column_name AS c, is_generated AS g, is_identity AS i FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position`;
const SUM = (t: string, cols: string) => `SELECT count(*) AS n, md5(COALESCE(string_agg(h, '' ORDER BY h COLLATE "C"), '')) AS sum FROM (SELECT md5(ROW(${cols})::text) AS h FROM ${ident(t)}) x`;

export async function moveData(from = config.oldDatabaseUrl, to = config.databaseUrl): Promise<{ tables: number; rows: number } | null> {
  if (!from || !to || from === to) return null;
  const dst = client(to); await dst.connect();
  let src: pg.Client | null = null;
  try {
    if ((await dst.query(`SELECT to_regclass('public.database_move') AS t`)).rows[0].t) return null; // already moved
    src = client(from); await src.connect();
    for (const c of [src, dst]) await c.query(`SET TIME ZONE 'UTC'`);
    await src.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'); await dst.query('BEGIN');
    await dst.query('SELECT pg_advisory_xact_lock(727274002)');
    if ((await dst.query(`SELECT to_regclass('public.database_move') AS t`)).rows[0].t) { await dst.query('ROLLBACK'); return null; }
    const names = (await src.query(TABLES)).rows.map((r) => r.t as string); const have = new Set((await dst.query(TABLES)).rows.map((r) => r.t as string));
    const missing = names.filter((n) => !have.has(n)); if (missing.length) throw new Error(`the new database has no table ${missing.join(', ')}`);
    // Links between tables are taken off while the rows go in, and put back at the end, which checks every one of them.
    const links = (await dst.query(`SELECT conrelid::regclass::text AS t, conname AS n, pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE contype = 'f' AND connamespace = 'public'::regnamespace AND conparentid = 0`)).rows;
    for (const l of links) await dst.query(`ALTER TABLE ${l.t} DROP CONSTRAINT ${ident(l.n)}`);
    for (const t of have) await dst.query(`ALTER TABLE ${ident(t)} DISABLE TRIGGER USER`);
    await dst.query(`TRUNCATE ${[...have].map(ident).join(', ')}`);
    let rows = 0;
    for (const t of names) {
      const cols = (await src.query(COLS, [t])).rows; const there = new Set((await dst.query(COLS, [t])).rows.map((r) => r.c));
      const lost = cols.filter((c) => !there.has(c.c)); if (lost.length) throw new Error(`the new table ${t} has no column ${lost.map((c) => c.c).join(', ')}`);
      const put = cols.filter((c) => c.g !== 'ALWAYS').map((c) => ident(c.c)).join(', '); const all = cols.map((c) => ident(c.c)).join(', ');
      await src.query(`DECLARE mv NO SCROLL CURSOR FOR SELECT to_jsonb(t)::text AS j FROM ${ident(t)} t`);
      for (;;) {
        const b = (await src.query('FETCH 200 FROM mv')).rows; if (!b.length) break; rows += b.length;
        await dst.query(`INSERT INTO ${ident(t)} (${put}) OVERRIDING SYSTEM VALUE SELECT ${put} FROM jsonb_populate_recordset(NULL::${ident(t)}, $1::jsonb)`, [`[${b.map((r) => r.j).join(',')}]`]);
      }
      await src.query('CLOSE mv');
      const [a, z] = [(await src.query(SUM(t, all))).rows[0], (await dst.query(SUM(t, all))).rows[0]];
      if (a.n !== z.n || a.sum !== z.sum) throw new Error(`table ${t} does not match after the copy (${a.n} and ${z.n} rows)`);
    }
    for (const s of (await src.query(`SELECT c.relname AS s FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'S'`)).rows) {
      const v = (await src.query(`SELECT last_value AS v, is_called AS u FROM ${ident(s.s)}`)).rows[0];
      await dst.query('SELECT setval($1::regclass, $2::bigint, $3::boolean)', [ident(s.s), v.v, v.u]);
    }
    for (const t of have) await dst.query(`ALTER TABLE ${ident(t)} ENABLE TRIGGER USER`);
    for (const l of links) await dst.query(`ALTER TABLE ${l.t} ADD CONSTRAINT ${ident(l.n)} ${l.d}`);
    await dst.query('CREATE TABLE database_move (moved_at timestamptz NOT NULL DEFAULT now(), tables int NOT NULL, row_count bigint NOT NULL)');
    await dst.query('INSERT INTO database_move (tables, row_count) VALUES ($1, $2)', [names.length, rows]);
    await dst.query('COMMIT'); await src.query('COMMIT');
    log.info('database moved, every table checked', { tables: names.length, rows });
    return { tables: names.length, rows };
  } catch (e) {
    try { await dst.query('ROLLBACK'); } catch { /* ignore */ }
    log.error('database move failed, nothing was changed', { reason: e instanceof Error ? e.message : 'unknown' });
    throw e;
  } finally { await dst.end().catch(() => {}); await src?.end().catch(() => {}); }
}
