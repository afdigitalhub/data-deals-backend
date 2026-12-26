import { createGzip } from 'node:zlib';
import { once } from 'node:events';
import type { ServerResponse } from 'node:http';
import { tx } from '../db/pool.js';

/** Log-in material is never in a downloaded file: whoever finds the file must not be able to log in with it. */
const SKIP_TABLES = new Set(['sessions', 'backup_codes', 'login_challenges', 'password_reset_tokens', 'withdraw_codes', 'passkeys', 'push_subscriptions', 'admin_invites', 'known_devices', 'invite_tokens', 'site_visitors', 'database_move']);
const SKIP_COLUMN = /(_hash|_enc)$/;
const ident = (s: string) => '"' + s.replace(/"/g, '""') + '"';

/** Every record of the business as one packed file, taken at a single moment. One line per record: {"table":"orders","row":{...}}. */
export async function writeBackup(res: ServerResponse): Promise<void> {
  const gz = createGzip(); gz.pipe(res); let gone = false; res.on('close', () => { gone = true; gz.destroy(); });
  const put = async (s: string) => { if (gone) throw new Error('download stopped'); if (!gz.write(s)) await Promise.race([once(gz, 'drain'), once(res, 'close')]); };
  await tx(async (db) => {
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const tables = (await db.query(`SELECT c.relname AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY 1`)).rows.map((r) => r.t as string).filter((t) => !SKIP_TABLES.has(t));
    await put(JSON.stringify({ backup: 'RICHIE’S DATA CENTER', at: new Date().toISOString(), tables: tables.length, note: 'Money is in pesewas (100 = GHS 1). Passwords and log-in codes are left out on purpose.' }) + '\n');
    for (const t of tables) {
      const drop = (await db.query(`SELECT column_name AS c FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`, [t])).rows.map((r) => r.c as string).filter((c) => SKIP_COLUMN.test(c));
      await db.query(`DECLARE bk NO SCROLL CURSOR FOR SELECT (to_jsonb(t) - $1::text[])::text AS j FROM ${ident(t)} t`.replace('$1::text[]', `ARRAY[${drop.map((c) => `'${c.replace(/'/g, "''")}'`).join(',')}]::text[]`));
      for (;;) { const b = (await db.query('FETCH 300 FROM bk')).rows; if (!b.length) break; await put(b.map((r) => `{"table":${JSON.stringify(t)},"row":${r.j}}\n`).join('')); }
      await db.query('CLOSE bk');
    }
  });
  gz.end('{"end":true}\n'); await Promise.race([once(res, 'finish'), once(res, 'close')]);
}
