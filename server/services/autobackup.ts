// A copy of every record, made each night, locked, opened again to prove it is good, and emailed to the owner.
// The email is kept outside the database company and outside the web host, so one of them can fail without losing the business.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { createGzip, gunzipSync } from 'node:zlib';
import { config } from '../config.js';
import { one, q, tx } from '../db/pool.js';
import { log } from '../lib/log.js';
import { enqueue, registerJob } from './jobs.js';
import { alertAdmins, emailConfigured, sendEmail } from './notify.js';

/** Things that are only useful for minutes, or that would let somebody log in. */
const SKIP = new Set(['sessions', 'login_challenges', 'password_reset_tokens', 'withdraw_codes', 'jobs', 'push_log', 'site_visitors', 'report_runs', 'report_deliveries']);
/** Pictures are heavy and change rarely: only in Sunday's copy. */
const PICTURES = new Set(['store_flyers', 'site_assets']);
const HEAD = 'AIG-BACKUP-1'; export const BACKUP_HOUR = 2; const MAX_BYTES = 14 * 1024 * 1024;
const ident = (s: string) => '"' + s.replace(/"/g, '""') + '"';
const keyOf = (secret: string) => createHash('sha256').update(`backup:${secret}`).digest();

export function lockBackup(data: Buffer, secret = config.appSecret): string {
  const iv = randomBytes(12); const c = createCipheriv('aes-256-gcm', keyOf(secret), iv); const body = Buffer.concat([c.update(data), c.final()]);
  return `${HEAD}\n${Buffer.concat([iv, c.getAuthTag(), body]).toString('base64')}\n`;
}
/** Opens a locked copy. Throws when the key is wrong or one letter of the file was changed. */
export function openBackup(text: string, secret = config.appSecret): { table: string; row: Record<string, unknown> }[] {
  const [head, b64] = text.trim().split(/\r?\n/, 2); if (head !== HEAD || !b64) throw new Error('This is not one of our backup files');
  const raw = Buffer.from(b64, 'base64'); const d = createDecipheriv('aes-256-gcm', keyOf(secret), raw.subarray(0, 12)); d.setAuthTag(raw.subarray(12, 28));
  const lines = gunzipSync(Buffer.concat([d.update(raw.subarray(28)), d.final()])).toString('utf8').trimEnd().split('\n');
  const end = JSON.parse(lines[lines.length - 1]!); if (end.end !== true || end.rows !== lines.length - 2) throw new Error('The copy is not complete');
  return lines.slice(1, -1).map((l) => JSON.parse(l));
}

/** Every record at one single moment. */
export async function makeBackup(pictures = false): Promise<{ file: string; rows: number; tables: number; counts: Record<string, number> }> {
  const gz = createGzip(); const parts: Buffer[] = []; gz.on('data', (b) => parts.push(b)); const ended = new Promise<void>((ok, no) => { gz.on('end', ok); gz.on('error', no); });
  const put = (s: string) => new Promise<void>((ok) => { if (gz.write(s)) ok(); else gz.once('drain', () => ok()); });
  const counts: Record<string, number> = {}; let rows = 0;
  await tx(async (db) => {
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const tables = (await db.query(`SELECT c.relname AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY 1`)).rows.map((r) => r.t as string).filter((t) => !SKIP.has(t) && (pictures || !PICTURES.has(t)));
    await put(JSON.stringify({ backup: 'AIG Data Solution', at: new Date().toISOString(), tables, pictures, note: 'Money is in pesewas (100 = GHS 1).' }) + '\n');
    for (const t of tables) {
      counts[t] = 0; await db.query(`DECLARE bk NO SCROLL CURSOR FOR SELECT to_jsonb(t)::text AS j FROM ${ident(t)} t`);
      for (;;) { const b = (await db.query('FETCH 300 FROM bk')).rows; if (!b.length) break; counts[t] += b.length; rows += b.length; await put(b.map((r) => `{"table":${JSON.stringify(t)},"row":${r.j}}\n`).join('')); }
      await db.query('CLOSE bk');
    }
  });
  gz.end(JSON.stringify({ end: true, rows }) + '\n'); await ended;
  const file = lockBackup(Buffer.concat(parts));
  // A copy nobody has opened is not a backup: open it and count it before it is trusted.
  const back = openBackup(file); if (back.length !== rows) throw new Error(`The copy has ${back.length} records, not ${rows}`);
  return { file, rows, tables: Object.keys(counts).length, counts };
}

const done = (day: string) => one(`SELECT 1 AS x FROM audit_logs WHERE action = 'backup.sent' AND entity_id = $1 LIMIT 1`, [day]);
/** Called every few minutes. From 2 am Ghana time the copy of the day is made once, even if the server was asleep at 2. */
export async function backupDue(now = new Date()): Promise<string | null> {
  if (now.getUTCHours() < BACKUP_HOUR) return null; const day = now.toISOString().slice(0, 10);
  return (await done(day)) ? null : day;
}
export async function queueBackup(now = new Date()) { if (!emailConfigured()) return; const day = await backupDue(now); if (day) await enqueue('daily_backup', { day }, { uniqueKey: `backup:${day}`, maxAttempts: 5 }); }

type Send = (to: string, subject: string, text: string, file: { name: string; base64: string }) => Promise<boolean>;
export async function sendBackup(day: string, send: Send = sendEmail) {
  if (await done(day)) return;
  const owners = (await q(`SELECT DISTINCT lower(email) AS e FROM users WHERE role = 'owner' AND status = 'active' AND email !~* '@noemail\\.'`)).map((r) => r.e as string); if (!owners.length) throw new Error('no owner email');
  const b = await makeBackup(new Date(`${day}T12:00:00Z`).getUTCDay() === 0); const bytes = Buffer.byteLength(b.file); if (bytes > MAX_BYTES) throw new Error('the copy is too big for an email');
  const n = (t: string) => (b.counts[t] ?? 0).toLocaleString('en-GB');
  const text = `This is your daily backup for ${day}. It was opened and checked before it was sent.\n\nInside: ${b.rows.toLocaleString('en-GB')} records\n- ${n('orders')} orders\n- ${n('payments')} payments\n- ${n('users')} accounts\n- ${n('agents')} agents and sub agents\n- ${n('wallet_ledger')} wallet records\n\nThe file is locked. Nobody can read it without the key that is kept with your website.\n\nPlease do not delete these emails and do not forward them. You do not need to open the file. If something ever happens to the website, it is used to bring your records back.`;
  let sent = 0; for (const e of owners) if (await send(e, `Daily backup, ${day}`, text, { name: `aig-backup-${day}.txt`, base64: Buffer.from(b.file).toString('base64') })) sent++;
  if (!sent) throw new Error('the email service did not accept the backup');
  await q(`INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, after_data) VALUES (NULL, 'backup.sent', 'system', $1, $2)`, [day, { rows: b.rows, tables: b.tables, kb: Math.round(bytes / 1024), sent }]);
  log.info('daily backup sent', { day, rows: b.rows, tables: b.tables, kb: Math.round(bytes / 1024), sent });
}
registerJob('daily_backup', async ({ day }: { day: string }) => {
  try { await sendBackup(day); } catch (e) { log.warn('daily backup failed', { day, err: e }); throw e; }
});
/** Told once in the afternoon when the night's copy never went out. */
export async function backupMissing(now = new Date()) {
  if (now.getUTCHours() < 12 || !emailConfigured()) return; const day = now.toISOString().slice(0, 10); if (await done(day)) return;
  const j = await one(`SELECT 1 AS x FROM jobs WHERE type = 'daily_backup' AND payload->>'day' = $1 AND status = 'failed' LIMIT 1`, [day]); if (!j) return;
  if (await one(`SELECT 1 AS x FROM audit_logs WHERE action = 'backup.missed' AND entity_id = $1 LIMIT 1`, [day])) return;
  await q(`INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id) VALUES (NULL, 'backup.missed', 'system', $1)`, [day]);
  alertAdmins('Today\'s backup did not go out', 'The daily copy of your records could not be emailed today. Your website is working. Please tell your developer.');
}
