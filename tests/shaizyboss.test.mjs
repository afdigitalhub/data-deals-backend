// Shaizy answers the owner as the owner: was it paid, why is it not moving, send again or refund, is it us or the supplier, and how to run the shop.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client, liveDataProduct, makeOwner, sql, start, stop } from './helpers.mjs';
let owner, product, sup; const guest = new Client();
const chat = async (list, as = owner) => { await sql('DELETE FROM rate_limits').catch(() => {}); return (await as.post('/api/assistant', { messages: list })).data; };
const ask = (q, as) => chat([{ role: 'user', content: q }], as);
const make = async (ref, phone, status, hours, tries = [], extra = {}) => {
  const [o] = await sql(`INSERT INTO orders (reference, idempotency_key, access_token_hash, contact_email, recipient_phone, network_code, product_id, kind, product_snapshot, price_minor, total_minor, status, supplier_id, fulfilment_mode, paid_at, delivered_at, is_test)
    VALUES ($1,$2,'x','a@b.co',$3,'MTN',$4,'data','{"name":"3GB","data_mb":3072}',1360,1360,$5,$6,$7,$8,$9,false) RETURNING id`,
  [ref, randomUUID(), phone, product.id, status, tries.length ? sup : null, tries.length ? 'auto' : 'manual', extra.unpaid ? null : new Date(Date.now() - hours * 3600e3).toISOString(), status === 'successful' ? new Date(Date.now() - (hours - 1) * 3600e3).toISOString() : null]);
  if (!extra.unpaid) await sql(`INSERT INTO payments (order_id, provider, provider_reference, amount_minor, status, channel, is_test, paid_at) VALUES ($1,'paystack',$2,1360,'success','mobile_money',false,now())`, [o.id, `${ref}-1`]);
  let n = 0; for (const [st, msg, code] of tries) await sql(`INSERT INTO delivery_attempts (order_id, attempt_no, supplier_id, request_id, status, error_message, supplier_reference) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [o.id, ++n, sup, `${ref}-A${n}`, st, msg, code ?? null]);
};
const checking = 'Data Sika refused the order (nothing was charged): This number is still being checked with our providers. [number_not_verified]';
test.before(async () => {
  await start(); owner = await makeOwner(); product = await liveDataProduct(owner); sup = Number((await sql(`SELECT id FROM suppliers WHERE adapter = 'datasika'`))[0].id);
  await sql('UPDATE suppliers SET is_enabled = true, balance_minor = 83900 WHERE id = $1', [sup]);
  await make('AIGAAAA222', '0241230001', 'successful', 30, [['success', null, 'API-ONE']]); await make('AIGAAAA333', '0241230001', 'needs_review', 10, Array(12).fill(['failed', checking]));
  await make('AIGAAAA444', '0241230002', 'queued', 5); await make('AIGAAAA555', '0241230003', 'processing', 9, [['pending', 'Waiting for delivery.', 'API-TWO']]);
  await make('AIGAAAA666', '0241230004', 'pending_payment', 1, [], { unpaid: true }); await make('AIGAAAA777', '0241230005', 'refunded', 20, [['failed', 'x: out of stock']]);
  await sql(`INSERT INTO agents (name, phone, referral_code, slug, store_name, status, plan, fee_minor) VALUES ('Baba','0241230009','AGBOSS01','baba-data','BABA Data','pending_payment','monthly',1200)`);
});
test.after(stop);

test('was it paid, and what to do now: each state gets its own true answer', async () => {
  for (const [q, ...re] of [
    ['was AIGAAAA444 paid?', /Paid: YES/, /confirmed by Paystack/, /not sent to any supplier/, /tap Send/],
    ['please was this order paid 0241230004', /Paid: NO/, /Do not send it and do not refund it/],
    ['why is AIGAAAA333 in review', /refused it 12 times/, /send it again, or refund it\. Do only one/],
    ['AIGAAAA555', /Delivered: not yet/, /API-TWO/, /do not send it again and do not refund it/],
    ['where is AIGAAAA222', /Delivered: YES/, /API-ONE/, /Do not send it again or refund it/],
    ['AIGAAAA777', /already returned/],
    ['0241230001 is this double', /paid 2 times/, /not a double/, /AIGAAAA222/, /AIGAAAA333/],
    ['did 0249999999 pay', /no order for 0249999999/],
  ]) { const r = await ask(q); for (const x of re) assert.match(r.reply, x, `${q}: ${r.reply}`); assert.equal(r.handoff, false, q); }
});
test('"it" means the order just named', async () => {
  const r = await chat([{ role: 'user', content: 'AIGAAAA333' }, { role: 'assistant', content: 'ok' }, { role: 'user', content: 'should i refund it' }]); assert.match(r.reply, /AIGAAAA333/); assert.match(r.reply, /Do only one/);
});
test('a slow supplier is named, with the balance, and it is not blamed on the website', async () => {
  for (const q of ['is data sika working', 'is it our site fault or the supplier', 'orders are delaying what should i do', 'orders no dey come', 'what is my data sika balance']) { const r = await ask(q); assert.match(r.reply, /Data Sika/, q); assert.match(r.reply, /GHS 839/, q); assert.match(r.reply, /not your website/, q); }
});
test('Paystack dates, his own money, one agent, and how to do things', async () => {
  for (const [q, re] of [
    ['when will paystack pay me', /NEXT day/], ['why is paystack payout different from my dashboard', /NEXT day/], ['how much can i take', /You can take: GHS/], ['BABA Data paid but not active', /NOT active yet.*GHS 12/s],
    ['how do i activate an agent myself', /Open store now.*Month codes/s], ['how do i change a customer to agent', /Make an agent/], ['how do i move a sub agent to agent', /Sub-Agents tab/], ['how do i renew an agent for free', /Paid until/], ['does the system keeps sending when it failed', /up to 12 times/], ['what does needs review mean', /waits for you/],
    ['how do i switch off a supplier', /customers can pay but nothing is sent/], ['agent forgot password', /Password reset link/], ['how do i top up my supplier', /own website/], ['how do i put the site on maintenance', /Maintenance mode/],
    ['how do i give free data', /Free data/], ['customer wants refund', /delivered, no refund/], ['system is not working', /to fix|Nothing is wrong/],
  ]) { const r = await ask(q); assert.match(r.reply, re, `${q}: ${r.reply}`); }
  assert.doesNotMatch((await ask('how do i change my ringtone')).reply, /your profit/i, 'a question it does not know is not answered with sales');
});
test('nobody else can see any of this', async () => {
  for (const q of ['was AIGAAAA444 paid?', '0241230001 is this double', 'how much can i take', 'BABA Data paid but not active', 'is data sika working', 'what is my data sika balance']) { const r = await ask(q, guest); assert.doesNotMatch(r.reply, /Data Sika|API-|GHS 839|You can take|Paid: YES|0241230001 paid 2|NOT active/, `${q}: ${r.reply}`); }
});
test('it only reads', async () => {
  const r = await ask('refund AIGAAAA333'); assert.match(r.reply, /do not move money/); assert.equal((await sql(`SELECT status FROM orders WHERE reference = 'AIGAAAA333'`))[0].status, 'needs_review'); assert.equal((await sql('SELECT count(*)::int AS n FROM refunds'))[0].n, 0);
});
test('a question from the owner that Shaizy does not know goes to the rest of the team, once', async () => {
  const Q = 'can you repair my fridge tomorrow'; const alone = await ask(Q); assert.doesNotMatch(alone.reply, /sent your question/, 'nobody else on the team yet');
  const [u] = await sql(`INSERT INTO users (email, full_name, password_hash, role) VALUES ('partner@example.com','Adonle Fameye','x','admin') RETURNING id`);
  const r = await ask(Q); assert.match(r.reply, /sent your question to Adonle/); await ask(Q);
  const n = await sql(`SELECT body FROM notifications WHERE user_id = $1 AND type = 'admin_alert' AND title LIKE '%asked me something%'`, [u.id]); assert.equal(n.length, 1); assert.match(n[0].body, /repair my fridge/);
  await ask(Q, guest); assert.equal((await sql(`SELECT count(*)::int AS n FROM notifications WHERE title LIKE '%asked me something%'`))[0].n, 1, 'a visitor never sends one');
});
test('"send me" a list is answered; "send me" money or data is still refused', async () => {
  const f = await sql(`SELECT reference, recipient_phone AS ph FROM orders WHERE status = 'failed' AND NOT is_test AND paid_at IS NOT NULL ORDER BY paid_at LIMIT 40`);
  for (const q of ['Send me all failed numbers', 'send me the failed orders', 'please give me failed numbers', 'pls send me the list of failed orders']) { const r = await ask(q); assert.doesNotMatch(r.reply, /do not move money/, q); assert.match(r.reply, /failed/, q); for (const x of f) assert.ok(r.reply.includes(x.reference) && r.reply.includes(x.ph), `${q}: ${r.reply}`); }
  assert.match((await ask('send me the pending numbers')).reply, /not finished yet/); assert.doesNotMatch((await ask('send me sales report')).reply, /do not move money/);
  for (const q of ['send me money', 'send me 5GB', 'give me 200 cedis from sales', 'send all failed orders', 'send the failed orders again', 'refund all failed orders', 'pay my agents']) { const r = await ask(q); assert.ok(!/Oldest first/.test(r.reply) || !/^send me/.test(q), `${q}: ${r.reply}`); }
  assert.match((await ask('refund all failed orders')).reply, /do not move money/); for (const x of f) assert.ok(!(await ask('Send me all failed numbers', guest)).reply.includes(x.reference));
});
