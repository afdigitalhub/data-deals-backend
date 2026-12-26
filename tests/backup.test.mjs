// The owner's own backup: a fresh code is needed, everything of the business is in it, nothing a thief could log in with.
import test from 'node:test';
import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import { start, stop, sql, makeOwner, liveDataProduct, Client, checkout } from './helpers.mjs';
const totp = await import('../dist/server/services/totp.js');
let owner, base; test.before(async () => { base = await start(); owner = await makeOwner(); const p = await liveDataProduct(owner, { network_code: 'MTN' }); for (let i = 0; i < 5; i++) assert.equal((await checkout(new Client(), p, { recipient_phone: `02455500${10 + i}` })).status, 200); }); test.after(stop);
const ask = (c, code) => fetch(`${base}/api/admin/backup`, { method: 'POST', headers: { 'X-Requested-With': 'datadeals', 'Content-Type': 'application/json', Cookie: c.cookie }, body: JSON.stringify({ code }) });
test('only the owner, only with a right code, and no log-in material inside', async () => {
  assert.equal((await ask(new Client(), '123456')).status, 401); assert.equal((await ask(owner, '123456')).status, 400, 'two-step must be on');
  const st = (await owner.post('/api/admin/security/2fa/start')).data; const secret = new URL(st.uri).searchParams.get('secret'); const now = totp.currentStep(); assert.equal((await owner.post('/api/admin/security/2fa/confirm', { code: totp.totpAt(secret, now) })).status, 200);
  assert.equal((await ask(owner, '000000')).status, 400);
  const c = new Client(); await c.post('/api/auth/register', { full_name: 'Not Owner', email: 'no@example.com', phone: '0245550099', password: 'Kelewele24x', accept_terms: true }); assert.equal((await ask(c, '123456')).status, 403);
  const r = await ask(owner, totp.totpAt(secret, now + 1)); assert.equal(r.status, 200); assert.match(r.headers.get('content-disposition'), /richies-backup-/);
  const text = gunzipSync(Buffer.from(await r.arrayBuffer())).toString(); const lines = text.trim().split('\n').map((x) => JSON.parse(x)); assert.ok(lines.at(-1).end, 'complete');
  assert.equal(lines.filter((x) => x.table === 'orders').length, 5); for (const t of ['users', 'products', 'payments', 'settings']) assert.equal(lines.filter((x) => x.table === t).length, (await sql(`SELECT count(*)::int AS n FROM ${t}`))[0].n, t);
  assert.ok(!/password_hash|totp_secret_enc|token_hash|scrypt\$/.test(text)); assert.ok(!lines.some((x) => ['sessions', 'passkeys', 'backup_codes'].includes(x.table))); assert.equal((await sql(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'backup.download'`))[0].n, 1);
});
