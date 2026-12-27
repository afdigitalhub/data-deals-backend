// "Check many numbers": the site keeps asking Data Sika in the background, tells the person when a number is ready, and lets it be ordered.
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
const answer = {}; let asked = 0, most = 0, now = 0;
const fake = http.createServer(async (req, res) => {
  const send = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (req.url.startsWith('/api-eligibility')) { asked++; now++; most = Math.max(most, now); await new Promise((r) => setTimeout(r, 15)); now--; const p = new URL(req.url, 'http://x').searchParams.get('recipient'); const a = answer[p] ?? 'wait';
    return send(a === 'yes' ? { eligible: true } : a === 'no' ? { eligible: false, status: 'not_eligible' } : { eligible: null, status: 'unable_to_verify', can_order_now: false }); }
  if (req.url.startsWith('/api-wallet')) return send({ balance: 500 });
  send({});
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
process.env.DATASIKA_API_KEY = 'ds-test-key'; process.env.DATASIKA_API_BASE_URL = `http://127.0.0.1:${fake.address().port}`;
const { start, stop, sql, makeOwner, Client } = await import('./helpers.mjs');
const { checkDueNumbers } = await import('../dist/server/services/numberlists.js');
let owner; const guest = new Client();
test.before(async () => { await start(); owner = await makeOwner(); await sql(`UPDATE suppliers SET is_enabled = true WHERE adapter = 'datasika'`); });
test.after(async () => { await stop(); fake.close(); });
const make = (c, text) => c.post('/api/numbers/lists', { text });
const view = (l) => guest.get(`/api/numbers/lists/${l.reference}?t=${l.token}`).then((r) => r.data);
const quiet = () => new Promise((r) => setTimeout(r, 250));
const later = () => sql(`UPDATE number_checks SET checked_at = now() - interval '4 hours' WHERE status <> 'ready'`);

test('reads numbers however they are written, leaves out other networks and wrong ones', async () => {
  answer['0557774213'] = 'yes';
  const r = await make(guest, '0557774213\n1. 054 777 1510\n+233536684105 @ 5GB, 0557774213\n0201234567\n12345');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.numbers.map((n) => n.phone), ['0557774213', '0547771510', '0536684105']);
  assert.equal(r.data.skipped.length, 2); assert.match(r.data.skipped[0].why, /Not MTN/);
  assert.equal((await make(guest, '0201234567')).status, 400);
  assert.equal((await make(guest, Array.from({ length: 101 }, (_, i) => `0241${String(100000 + i)}`).join('\n'))).status, 400);
  await quiet(); const v = await view(r.data); assert.equal(v.ready, 1); assert.equal(v.checking, 2);
  assert.equal((await guest.get(`/api/numbers/lists/${r.data.reference}?t=no`)).status, 404);
});

test('keeps checking after the page is closed, tells the owner of the list once, and the number can then be ordered', async () => {
  const c = new Client(); const u = await c.post('/api/auth/register', { full_name: 'Kofi List', email: 'list@example.com', phone: '0240020001', password: 'Kelewele24x' }); assert.equal(u.status, 201);
  answer['0547000001'] = 'wait'; answer['0547000002'] = 'no'; answer['0547000003'] = 'wait';
  const l = (await make(c, '0547000001\n0547000002\n0547000003')).data; await quiet();
  let v = await view(l); assert.deepEqual([v.ready, v.checking, v.refused], [0, 2, 1]);
  const n = asked; await checkDueNumbers(); assert.equal(asked, n, 'not asked again straight away');
  answer['0547000001'] = 'yes'; answer['0547000002'] = 'yes'; await later(); await checkDueNumbers();
  v = await view(l); assert.deepEqual([v.ready, v.checking, v.refused], [2, 1, 0], 'a refused number can become ready later');
  const told = await sql(`SELECT title, body FROM notifications WHERE user_id = $1 AND type = 'numbers_ready'`, [u.data.user.id]);
  assert.equal(told.length, 1); assert.match(told[0].title, /2 numbers are ready/);
  await later(); await checkDueNumbers();
  assert.equal((await sql(`SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND type = 'numbers_ready'`, [u.data.user.id]))[0].n, 1, 'told once');
  // The old "no" of the network does not block it any more.
  const chk = await guest.post('/api/checkout/recipient-check', { phone: '0547000002', network: 'MTN' }); assert.equal(chk.data.state, 'verified', JSON.stringify(chk.data)); assert.equal(chk.data.blocked, false);
  const mine = (await c.get('/api/numbers/mine')).data.list; assert.equal(mine.reference, l.reference);
  assert.equal((await guest.get('/api/numbers/mine')).status, 401);
});

test('a long list is asked a few at a time, and stops after a week', async () => {
  most = 0; const l = (await make(guest, Array.from({ length: 40 }, (_, i) => `02430000${String(i).padStart(2, '0')}`).join('\n'))).data;
  await quiet(); for (let i = 0; i < 5; i++) await checkDueNumbers();
  assert.ok(most <= 4, `asked ${most} side by side`);
  assert.equal((await sql(`SELECT count(*)::int AS n FROM number_checks WHERE phone = ANY($1::text[]) AND checked_at IS NULL`, [l.numbers.map((x) => x.phone)]))[0].n, 0, 'every number was asked about');
  await sql(`UPDATE number_checks SET asked_at = now() - interval '8 days', checked_at = now() - interval '1 day'`); const n = asked; await checkDueNumbers(); assert.equal(asked, n);
  assert.equal((await sql('SELECT count(*)::int AS n FROM orders'))[0].n, 0, 'nothing is ever ordered');
});
