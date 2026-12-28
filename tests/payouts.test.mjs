// Withdrawals sent by Paystack: only after the owner's tap, once, and never closed on a guess.
import test from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, sql, Client, makeOwner, postWebhook, mod } from './helpers.mjs';
let owner, agentId, base; const fake = () => mod.provider.fakeTransfers; const P = await import('../dist/server/services/payouts.js');
test.before(async () => {
  base = await start(); owner = await makeOwner(); const c = new Client(); await c.post('/api/auth/register', { full_name: 'Kojo Agent', email: 'kojo.payout@example.com', phone: '0241290001', password: 'Str0ng!Passw0rd' });
  const [a] = await sql(`INSERT INTO agents (user_id, name, phone, referral_code, store_name, slug, whatsapp, status, approved_at) SELECT id, full_name, phone, 'AGPAYOUT1', 'Kojo Data', 'kojo-payout', phone, 'active', now() FROM users WHERE email = 'kojo.payout@example.com' RETURNING id`); agentId = a.id;
  await sql(`INSERT INTO agent_ledger (agent_id, type, amount_minor, note) VALUES ($1,'adjustment',100000,'test')`, [agentId]);
});
test.after(async () => { await stop(); });
const ask = async (minor = 5000, net = 'MTN') => { const [w] = await sql(`INSERT INTO agent_withdrawals (agent_id, amount_minor, fee_minor, momo_number, momo_network, momo_name) VALUES ($1,$2,$3,'0551234567',$4,'Kojo Agent') RETURNING id`, [agentId, minor, Math.round(minor * 0.02), net]);
  await sql(`INSERT INTO agent_ledger (agent_id, withdrawal_id, type, amount_minor, note) VALUES ($1,$2,'withdrawal',$3,'Withdrawal request')`, [agentId, w.id, -minor]); return Number(w.id); };
const row = async (id) => (await sql('SELECT * FROM agent_withdrawals WHERE id = $1', [id]))[0]; const send = (id, who = owner) => who.post(`/api/admin/withdrawals/${id}/send`, {}); const act = (id, b) => owner.post(`/api/admin/withdrawals/${id}`, b);
const hook = async (event, reference) => (await postWebhook({ event, data: { reference, status: 'success', n: Math.random() } })).status;

test('by hand is the normal way: Paystack refuses to send until the owner switches it on', async () => {
  const id = await ask(); assert.equal((await send(id)).status, 409); assert.equal(fake().made.size, 0);
  assert.equal((await new Client().post('/api/admin/pay-mode', { what: 'withdrawals', by: 'paystack' })).status, 401);
  assert.equal((await owner.post('/api/admin/pay-mode', { what: 'withdrawals', by: 'paystack' })).status, 200); assert.equal((await owner.get('/api/admin/withdrawals/overview')).data.byPaystack, true);
  assert.equal((await act(id, { action: 'rejected', note: 'test' })).status, 200);
});
test('two taps send once, the 2% stays, and only Paystack\'s own answer marks it paid', async () => {
  fake().next = 'pending'; fake().made.clear(); const id = await ask(5000); const both = await Promise.all([send(id), send(id)]); assert.deepEqual(both.map((x) => x.status).sort(), [200, 409]); assert.equal(fake().made.size, 1);
  const [ref, t] = [...fake().made][0]; assert.equal(t.amountMinor, 4900); assert.match(ref, /^[a-z0-9_-]{16,50}$/); let w = await row(id); assert.equal(w.status, 'processing'); assert.equal(w.transfer_ref, ref);
  assert.equal((await act(id, { action: 'paid', payout_reference: 'HAND1' })).status, 409); assert.equal((await act(id, { action: 'rejected' })).status, 409);
  assert.equal(await hook('transfer.success', ref), 200); assert.equal((await row(id)).status, 'processing', 'the notice alone is not believed'); 
  t.state = 'success'; assert.equal((await owner.post(`/api/admin/withdrawals/${id}/check`, {})).data.state, 'success'); w = await row(id); assert.equal(w.status, 'paid'); assert.ok(w.processed_at); assert.ok(w.payout_reference);
  await P.applyTransfer(ref, { state: 'success', code: 'X', message: '' }); assert.equal((await row(id)).payout_reference, w.payout_reference); assert.equal((await send(id)).status, 409);
  assert.equal((await owner.get('/api/admin/withdrawals/overview')).data.keptTotalMinor, 100); { const o = (await owner.get('/api/admin/withdrawals/overview')).data; assert.equal(o.chargeTotalMinor, 100); assert.equal(o.chargeTodayMinor, 100); }
  assert.equal((await sql(`SELECT count(*)::int AS n FROM notifications WHERE title = 'Payment sent to your Mobile Money'`))[0].n, 1);
});
test('no answer from Paystack: not failed, not sent again, settled later', async () => {
  fake().next = 'throw'; fake().made.clear(); const id = await ask(3000); const r = await send(id); assert.equal(r.status, 200); assert.equal(r.data.state, 'unknown'); assert.equal((await send(id)).status, 409); assert.equal((await act(id, { action: 'rejected' })).status, 409); assert.equal(fake().made.size, 1);
  const [, t] = [...fake().made][0]; t.state = 'success'; await sql(`UPDATE agent_withdrawals SET transfer_started_at = now() - interval '2 minutes' WHERE id = $1`, [id]); await P.reconcileTransfers(); assert.equal((await row(id)).status, 'paid');
});
test('Paystack never got the request: closed only after a long wait, then it can be sent again', async () => {
  fake().next = 'throw'; const id = await ask(2000); await send(id); fake().made.clear(); await sql(`UPDATE agent_withdrawals SET transfer_started_at = now() - interval '10 minutes' WHERE id = $1`, [id]); await P.reconcileTransfers(); assert.equal((await row(id)).status, 'processing');
  await sql(`UPDATE agent_withdrawals SET transfer_started_at = now() - interval '50 minutes' WHERE id = $1`, [id]); await P.reconcileTransfers(); let w = await row(id); assert.equal(w.status, 'requested'); assert.equal(w.transfer_state, 'failed');
  fake().next = 'success'; assert.equal((await send(id)).data.state, 'success'); assert.equal((await row(id)).status, 'paid');
});
test('a failed or returned transfer goes back on the list and keeps the agent\'s money safe; small ones go by hand', async () => {
  const bal = async () => Number((await sql('SELECT sum(amount_minor)::bigint AS b FROM agent_ledger WHERE agent_id = $1', [agentId]))[0].b);
  fake().next = 'failed'; const id = await ask(4000); const before = await bal(); assert.equal((await send(id)).data.state, 'failed'); assert.equal((await row(id)).status, 'requested'); assert.equal(await bal(), before);
  fake().next = 'success'; fake().made.clear(); await send(id); const [ref, t] = [...fake().made][0]; assert.equal((await row(id)).status, 'paid'); t.state = 'failed'; assert.equal(await hook('transfer.reversed', ref), 200); assert.equal((await row(id)).status, 'requested', 'Paystack returned the money');
  assert.equal((await act(id, { action: 'processing' })).status, 200); assert.equal((await act(id, { action: 'paid', payout_reference: 'HAND2' })).status, 200);
  const small = await ask(900); assert.equal((await send(small)).status, 400); assert.equal((await act(small, { action: 'rejected', note: 'test' })).status, 200); assert.equal(await bal(), before);
  await owner.post('/api/admin/pay-mode', { what: 'withdrawals', by: 'hand' });
});
test('what Paystack says is read safely', () => {
  const s = mod.provider.transferState, p = mod.provider.payerOf; for (const [a, b] of [['success', 'success'], ['pending', 'pending'], ['otp', 'otp'], ['reversed', 'failed'], ['blocked', 'failed'], ['something new', 'unknown'], [undefined, 'unknown']]) assert.equal(s({ status: a }).state, b);
  assert.equal(p({ channel: 'mobile_money', authorization: { bin: '055XXX', last4: 'X149', bank: 'MTN Mobile Money', account_name: 'Ama' } }), 'MTN Mobile Money 055•••149 (Ama)'); assert.equal(p({ channel: 'card', authorization: { last4: '4081', brand: 'visa' } }), 'visa •••4081'); assert.equal(p({}), null);
});

test('the owner sets the limits himself, and can download every record', async () => {
  assert.equal((await owner.put('/api/admin/withdraw-limits', { min_minor: 5000, max_minor: 2000 })).status, 400); assert.equal((await owner.put('/api/admin/withdraw-limits', { min_minor: 5000, max_minor: 0 })).status, 200); assert.equal((await owner.get('/api/admin/withdrawals/overview')).data.minMinor, 5000);
  assert.equal((await new Client().put('/api/admin/withdraw-limits', { min_minor: 100, max_minor: 0 })).status, 401); assert.equal((await new Client().get('/api/admin/withdrawals/records')).status, 401);
  const n = (await sql('SELECT count(*)::int AS n FROM agent_withdrawals'))[0].n; const csv = await (await fetch(`${base}/api/admin/withdrawals/records`, { headers: { Cookie: owner.cookie, 'X-Requested-With': 'datadeals' } })).text(); assert.equal(csv.trim().split('\n').length, n + 1); assert.match(csv, /Kojo Data/); assert.match(csv, /Paystack/); assert.match(csv, /By hand/);
});
test('two withdrawals close together are two alerts, never one', async () => {
  const A = await import('../dist/server/services/agents.js'); await owner.put('/api/admin/withdraw-limits', { min_minor: 100, max_minor: 0 }); const ids = [];
  for (const m of [700, 800]) ids.push((await A.requestWithdrawal(agentId, { amountMinor: m, network: 'MTN', number: '0551234567', name: 'Kojo Agent' })).id);
  let n = []; for (let i = 0; i < 40 && n.length < 2; i++) { await new Promise((r) => setTimeout(r, 50)); n = await sql(`SELECT title FROM notifications WHERE type = 'admin_alert' AND title LIKE 'Withdrawal request %' ORDER BY id`); }
  assert.deepEqual(n.map((x) => x.title), [`Withdrawal request ${ids[0]}: Kojo Data, GHS 7.00`, `Withdrawal request ${ids[1]}: Kojo Data, GHS 8.00`]);
});
test('the payment message says what was paid, where and the payment ID, and never what the agent has earned', async () => {
  const [w] = await sql(`SELECT id FROM agent_withdrawals WHERE status = 'paid' ORDER BY id DESC LIMIT 1`); await sql(`UPDATE agent_withdrawals SET amount_minor = 100, fee_minor = 2, momo_number = '0551234567', payout_reference = 'PAY123' WHERE id = $1`, [w.id]);
  const r = await owner.post(`/api/admin/withdrawals/${w.id}/receipt`, {}); assert.equal(r.status, 200);
  const [n] = await sql(`SELECT body FROM notifications WHERE type = 'withdrawal' AND title = 'Payment sent to your Mobile Money' ORDER BY id DESC LIMIT 1`); assert.equal(n.body, 'Kojo Data: GHS 0.98 has been paid to 0551234567. Payment ID: PAY123.');
});
