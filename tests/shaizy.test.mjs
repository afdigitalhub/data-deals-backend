// Shaizy: understands how people really write, checks real orders, calls the team only when needed, and learns from the owner.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
const { start, stop, sql, makeOwner, liveDataProduct, Client } = await import('./helpers.mjs');
const { clean, asksAboutOrder, phoneIn, refIn, close, speedNews } = await import('../dist/server/services/shaizy.js');
let owner, product, sup, i = 0; const c = new Client();
test.before(async () => { await start(); owner = await makeOwner(); product = await liveDataProduct(owner, { name: '5GB', data_mb: 5120, price_minor: 2250 }); sup = Number((await sql(`SELECT id FROM suppliers WHERE adapter = 'datasika'`))[0].id); });
test.after(stop);
const ask = async (q, { history = [], as = c, ...x } = {}) => { const r = await as.post('/api/assistant', { messages: [...history, { role: 'user', content: q }], ...x }); assert.equal(r.status, 200, JSON.stringify(r.data)); await sql('DELETE FROM rate_limits').catch(() => {}); return r.data; };
const order = async (o = {}) => { const ref = `AIG${String(++i).padStart(7, 'S')}`; const ago = o.mins ?? 10;
  const [r] = await sql(`INSERT INTO orders (reference, idempotency_key, access_token_hash, user_id, contact_email, recipient_phone, network_code, product_id, kind, product_snapshot, price_minor, total_minor, status, supplier_id, paid_at, delivered_at, created_at, is_test, payment_source)
    VALUES ($1,$2,'x',$3,'a@b.co',$4,'MTN',$5,'data','{"name":"5GB","data_mb":5120}',2250,2250,$6,$7, now() - make_interval(mins => $8), CASE WHEN $6 = 'successful' THEN now() - make_interval(mins => $9) END, now() - make_interval(mins => $8), false, $10) RETURNING id`, [ref, randomUUID(), o.user ?? null, o.phone ?? '0241110001', product.id, o.status ?? 'processing', sup, ago, Math.max(0, ago - (o.took ?? 5)), o.source ?? 'paystack']);
  return { ref, id: Number(r.id) }; };

test('it understands many ways of saying "where is my data"', () => {
  for (const s of ["My data hasn't arrived", 'my data no come', 'I have not received my bundle', 'havent recieved my data', 'Where is my order?', 'pls my order is still pending', 'my gig never come', 'Will I get my bundle', 'All my orders today have not been delivered', 'i didnt get the data', 'when will my data come', 'my oda dey pending', 'order not delivered yet', 'still waiting'])
    assert.ok(asksAboutOrder(clean(s)), s);
  for (const s of ['how much is 5gb', 'How do I buy data?', 'who is the founder', 'I want to become an agent', 'Good morning']) assert.ok(!asksAboutOrder(clean(s)), s);
  assert.equal(refIn('my order aig 4cwcsn7 please'), 'AIG4CWCSN7'); assert.equal(phoneIn('number is 024 111 0001').phone, '0241110001'); assert.equal(phoneIn('+233241110001').phone, '0241110001'); assert.equal(phoneIn('02411100').wrong, '02411100');
  assert.ok(close('delivry', 'delivery')); assert.ok(!close('data', 'date'));
});
test('a visitor asks, gives the number, and gets the real status; the number is remembered', async () => {
  const o = await order({ mins: 20 });
  const a = await ask('My data hasnt arrived'); assert.match(a.reply, /phone number that was to get the data/); assert.equal(a.handoff, false);
  const h = [{ role: 'user', content: 'My data hasnt arrived' }, { role: 'assistant', content: a.reply }];
  const b = await ask('0241110001', { history: h }); assert.match(b.reply, new RegExp(o.ref)); assert.match(b.reply, /on the way/); assert.match(b.reply, /do not need to pay again/); assert.ok(!b.reply.includes('0241110001'), 'the number is hidden');
  const d = await ask('it has still not arrived', { history: [...h, { role: 'user', content: '0241110001' }, { role: 'assistant', content: b.reply }] }); assert.match(d.reply, new RegExp(o.ref));
  assert.match((await ask(`check ${o.ref}`)).reply, /on the way/);
});
test('delivered, failed, reviewing, long wait and refunds each get the right words', async () => {
  const done = await order({ status: 'successful', phone: '0241110002' }); const a = await ask(done.ref); assert.match(a.reply, /is delivered/); assert.ok(a.links.some((l) => l.to === '/rewards/refer')); assert.equal(a.handoff, false);
  const bad = await order({ status: 'failed', phone: '0241110003' }); const b = await ask(`${bad.ref} what happened`); assert.match(b.reply, /was not delivered/); assert.match(b.reply, /full refund/); assert.equal(b.handoff, true);
  await sql(`INSERT INTO refunds (order_id, amount_minor, reason, status, requested_by_type) VALUES ($1,2250,'x','requested','admin')`, [bad.id]); assert.match((await ask(bad.ref)).reply, /We only need to know where to send it/);
  const wal = await order({ status: 'failed', phone: '0241110004', source: 'wallet' }); await sql(`INSERT INTO refunds (order_id, amount_minor, reason, status, requested_by_type) VALUES ($1,2250,'x','requested','admin')`, [wal.id]); assert.match((await ask(wal.ref)).reply, /going back to your wallet/);
  const rev = await order({ status: 'needs_review', phone: '0241110005', mins: 60 }); const r = await ask(rev.ref); assert.match(r.reply, /being checked/); assert.equal(r.handoff, true);
  const late = await order({ phone: '0241110006', mins: 200 }); const l = await ask(late.ref); assert.match(l.reply, /longer than it should/); assert.equal(l.handoff, true);
});
test('it corrects people: a wrong number, a wrong order number, a PIN, a typed mistake', async () => {
  assert.match((await ask('my data has not come 024111000')).reply, /has 9 digits/); assert.match((await ask('AIGZZZZZZZ')).reply, /cannot find AIGZZZZZZZ/);
  assert.match((await ask('my momo pin is 1234')).reply, /never send your PIN/); assert.match((await ask('I typed the wrong number')).reply, /tell the team at once/);
  assert.match((await ask('my data has not come 0249998887')).reply, /do not see any paid order/);
});
test('an angry customer is calmed first and still gets the answer', async () => {
  const o = await order({ phone: '0241110007', mins: 90 }); const r = await ask(`you people are scammers!!! ${o.ref} never came`); assert.match(r.reply, /sorry/i); assert.match(r.reply, new RegExp(o.ref)); assert.equal(r.handoff, true);
  assert.equal((await ask('this is nonsense, very bad service')).handoff, true);
});
test('everyday questions: password, withdraw, deposit, speed, prices, buying, thanks, a person', async () => {
  assert.ok((await ask('I have registered as an agent and I have forgotten my password')).links.some((l) => l.to === '/forgot-password'));
  assert.match((await ask('I have deposit and wants to withdraw')).reply, /for buying data/); assert.match((await ask('how do i deposit')).reply, /open Deposit/);
  assert.match((await ask('is mtn slow today?')).reply, /MTN/); const p = await ask('how much is 5gb mtn'); assert.match(p.reply, /MTN 5GB: GHS 22\.5/);
  const b = await ask('i want 5gb mtn'); assert.match(b.reply, /MTN 5GB/); assert.ok(b.links.some((l) => l.to.startsWith('/data-bundles'))); assert.match((await ask('i need 77gb')).reply, /do not have 77GB/);
  assert.match((await ask('thank you')).reply, /friends and family/); assert.equal((await ask('I want to talk to a person')).handoff, true); assert.match((await ask('the momo prompt is not showing')).reply, /\*170#/);
});
test('it says so when it does not know, then learns the answer from the owner', async () => {
  const q = 'do you people fix broken phones'; const a = await ask(q); assert.match(a.reply, /did not understand|outside what I know/); assert.equal(a.handoff, false);
  assert.equal((await ask(q, { history: [{ role: 'user', content: q }, { role: 'assistant', content: a.reply }] })).handoff, true, 'never loops');
  const d = (await owner.get('/api/admin/shaizy')).data; const x = d.questions.find((y) => y.question === q); assert.ok(x && x.times === 2);
  assert.equal((await owner.post('/api/admin/shaizy/answers', { question: q, answer: 'No, we only sell data.', question_id: x.id })).status, 200);
  assert.equal((await ask('do you fix a broken phone?')).reply, 'No, we only sell data.'); assert.equal((await owner.get('/api/admin/shaizy')).data.questions.length, 0);
  assert.equal((await new Client().get('/api/admin/shaizy')).status, 401);
});
test('the owner asks about money, suppliers and what needs him; a customer never gets it', async () => {
  const r = await ask('how much profit did i make today', { as: owner }); assert.match(r.reply, /your profit(:| is)/i); assert.match(r.reply, /Agents’ profit/); assert.match((await ask('profit this week', { as: owner })).reply, /This week/);
  assert.match((await ask('which supplier is fast', { as: owner })).reply, /connected suppliers|No supplier/); assert.match((await ask('what needs me now?', { as: owner })).reply, /Failed orders/);
  assert.doesNotMatch((await ask('how much profit did you make today')).reply, /your profit(:| is)|Agents’ profit:|For your agents/i);
});
test('live chat: Shaizy answers at once, calls the team only when needed, and is quiet when a person is there', async () => {
  await order({ phone: '0241110008', mins: 15 }); const g = new Client(); const s = await g.post('/api/chat/start', { name: 'Ama', phone: '0241110008', message: 'My data has not arrived' }); assert.equal(s.status, 200, JSON.stringify(s.data)); const H = { 'X-Chat-Token': s.data.token };
  let m = (await g.get('/api/chat', H)).data.messages; const bot = m.find((x) => x.bot); assert.ok(bot); assert.equal(bot.staffName, 'Shaizy'); assert.match(bot.body, /on the way/);
  const conv = (await sql(`SELECT * FROM chat_conversations WHERE name = 'Ama'`))[0]; assert.equal(conv.needs_team, false);
  await g.post('/api/chat/messages', { message: 'I want to speak to a person' }, H); assert.equal((await sql('SELECT needs_team FROM chat_conversations WHERE id = $1', [conv.id]))[0].needs_team, true);
  await owner.post(`/api/admin/chat/${conv.id}/messages`, { message: 'Hello Ama, I am here' }); const n = (await sql('SELECT count(*)::int AS n FROM chat_messages WHERE conversation_id = $1 AND bot', [conv.id]))[0].n;
  await g.post('/api/chat/messages', { message: 'How much is 5gb?' }, H); assert.equal((await sql('SELECT count(*)::int AS n FROM chat_messages WHERE conversation_id = $1 AND bot', [conv.id]))[0].n, n);
  await owner.put('/api/admin/shaizy', { enabled: false, reply_in_chat: true, speed_alerts: true }); assert.equal((await ask('hello')).topic, 'off'); await owner.put('/api/admin/shaizy', { enabled: true, reply_in_chat: true, speed_alerts: true });
});
test('fast and slow news goes out once, only in the day, and only when it is sure', async () => {
  await sql(`UPDATE orders SET paid_at = now() - interval '13 hours' WHERE status <> 'pending_payment'`); const noon = new Date(); noon.setUTCHours(12, 0, 0, 0); const night = new Date(noon); night.setUTCHours(23);
  assert.deepEqual(await speedNews(noon), []); for (let k = 0; k < 3; k++) await order({ mins: 45, phone: `024222000${k}` });
  assert.deepEqual(await speedNews(night), []); assert.deepEqual(await speedNews(noon), ['MTN:slow']); assert.deepEqual(await speedNews(noon), []);
  await sql(`UPDATE orders SET status = 'successful', delivered_at = now() WHERE status = 'processing'`); for (let k = 0; k < 3; k++) await order({ status: 'successful', mins: 10, took: 5 });
  assert.deepEqual(await speedNews(noon), []); assert.deepEqual(await speedNews(new Date(noon.getTime() + 4 * 3600_000)), ['MTN:fast']);
});
test('Reviewing to Sending in one tap, followed by the supplier number; never for an order no supplier has', async () => {
  const o = await order({ status: 'needs_review' }); assert.equal((await owner.post(`/api/admin/orders/${o.ref}/sending`, {})).status, 409);
  await sql(`INSERT INTO delivery_attempts (order_id, attempt_no, supplier_id, request_id, status) VALUES ($1,1,$2,$3,'unknown')`, [o.id, sup, randomUUID()]);
  assert.equal((await owner.get(`/api/admin/orders/${o.ref}`)).data.actions.markSending, true);
  const r = await owner.post(`/api/admin/orders/${o.ref}/sending`, { supplier_reference: 'API-ABC123' }); assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.tracked, true);
  assert.equal((await sql('SELECT status FROM orders WHERE id = $1', [o.id]))[0].status, 'processing'); assert.deepEqual((await sql('SELECT status, supplier_reference FROM delivery_attempts WHERE order_id = $1', [o.id]))[0], { status: 'pending', supplier_reference: 'API-ABC123' });
  const p = await order({ status: 'needs_review' }); await sql(`INSERT INTO delivery_attempts (order_id, attempt_no, supplier_id, request_id, status) VALUES ($1,1,$2,$3,'unknown')`, [p.id, sup, randomUUID()]);
  assert.equal((await owner.post(`/api/admin/orders/${p.ref}/sending`, { supplier_reference: 'API-ABC123' })).status, 409, 'one supplier number, one order');
  assert.equal((await owner.post(`/api/admin/orders/${p.ref}/sending`, {})).data.tracked, false); assert.equal((await owner.post(`/api/admin/orders/${p.ref}/record-delivery`, { note: 'Seen on the supplier page', confirm: true })).status, 200);
});
test('the community can be closed and opened by the owner', async () => {
  assert.equal((await c.get('/api/public/config')).data.communityOn, true); assert.equal((await owner.put('/api/community/switch', { enabled: false })).status, 200); assert.equal((await c.get('/api/public/config')).data.communityOn, false);
  assert.equal((await owner.get('/api/community')).data.enabled, false); assert.ok([401, 403].includes((await c.put('/api/community/switch', { enabled: true })).status)); await owner.put('/api/community/switch', { enabled: true });
});
test('words read well: no doubled "about", and an angry person is answered about the order already given', async () => {
  const o = await order({ phone: '0241110099', mins: 200 }); const a = await ask(o.ref); assert.doesNotMatch(a.reply, /about about|about under/);
  const b = await ask('you people are scammers', { history: [{ role: 'user', content: o.ref }, { role: 'assistant', content: a.reply }] }); assert.match(b.reply, new RegExp(o.ref)); assert.match(b.reply, /sorry/i);
});

test('it knows the whole website, and fees and limits come from the live settings', async () => {
  const know = [['How do I buy data?', /choose the network/], ['can i buy for my mother', /buy for anyone/], ['what does reviewing mean', /Reviewing:/], ['how many days does the data last', /how long it lasts/], ['my data is not working', /restart the phone/], ['can i buy for many numbers', /up to 50 lines/],
    ['is this site legit?', /real business/], ['someone is asking me for my otp code', /Do not give it/], ['i was charged twice', /refunded in full/], ['can i pay with visa card', /Paystack/], ['do i need an account to buy', /without an account/], ['how do i create an acount', /Create free account/],
    ['how do i install the app', /Add to Home Screen/], ['how does the referral work', /share your own link/], ['how does spin work', /spin/i], ['i have a promo code', /at checkout/], ['do you sell airtime', /airtime/i], ['how do i register afa', /Ghana Card/], ['do you have wassce checker', /WASSCE/], ['can i pay ecg here', /do not take ECG/],
    ['what is a sub agent', /joins under another agent/], ['how much is the agent registration', /agent store costs/], ['who are you', /I am Shaizy/], ['are you a human', /not a person/], ['where are you located', /all of Ghana/], ['what is your whatsapp number', /chat with our team/], ['do you work at night', /day and night/], ['how do i cancel my order', /can be cancelled/], ['why cant i buy again for the same number', /one order at a time/],
    ['how do i change my email', /Profile/], ['turn on two step', /two-step/], ['i need a receipt', /receipt is there/]];
  const miss = []; for (const [q, re] of know) { const r = await ask(q); if (!re.test(r.reply)) miss.push(`${q} -> ${r.topic}: ${r.reply.slice(0, 90)}`); if (0) assert.match(r.reply, re, `${q} -> ${r.topic}: ${r.reply.slice(0, 90)}`); assert.doesNotMatch(r.reply, /undefined|NaN|null/, q); }
  assert.deepEqual(miss, []);
  const s = (await owner.get('/api/admin/settings')).data.settings.agents; await owner.put('/api/admin/settings/agents', { ...s, plan: 'monthly', fee_minor: 1200 }); assert.match((await ask('how do i become an agent')).reply, /GHS 12 a month/);
});
test('it explains how to run the shop, only to the owner', async () => {
  for (const [q, re] of [['how do i change the price', /Price list/], ['how do i approve a refund', /tap Approve/], ['how do i add a new supplier', /Suppliers & routing/], ['how do i turn off the community', /switch at the top/], ['how do i change the picture', /Site & brand/]]) assert.match((await ask(q, { as: owner })).reply, re, q);
  assert.doesNotMatch((await ask('how do i change the price')).reply, /what the supplier charges you/);
  const d = (await owner.get('/api/admin/shaizy')).data.days[0]; assert.ok(d.answered > 20 && d.passed > 0);
});

test('the hard ones: wrong person, credit, wrong network, Twi, a repeated answer goes to a person', async () => {
  for (const [q, re] of [['i sent the data to the wrong person', /tell the team at once/], ['can i pay later', /do not sell on credit/], ['i bought telecel but my number is mtn', /same network/], ['i did not get any prompt', /\*170#/], ['the site is not opening', /Close the page/], ['are you there', /I am Shaizy/], ['your prices are too high', /Bigger bundles/], ['free 1gb please', /free data/i], ['i won a prize where is it', /My codes/], ['is joining free', /account for buying data is free/], ['medaase', /welcome/], ['me data no aba', /phone number/], ['i will call police', /marked this for the team/], ['is this a scam?', /^Yes\./], ['can i transfer money from my wallet to momo', /for buying data/]]) assert.match((await ask(q)).reply, re, q);
  const o = await order({ status: 'successful', phone: '0241110077' }); const a = await ask(o.ref); assert.equal(a.handoff, false);
  const b = await ask('it says delivered but i have not received it', { history: [{ role: 'user', content: o.ref }, { role: 'assistant', content: a.reply }] }); assert.equal(b.handoff, true); assert.match(b.reply, /want a person to look/);
});

test('it answers the question that was asked: who built it, who owns it, a budget, a sum, a follow-up, small talk', async () => {
  for (const q of ['Who built the app', 'who made this website?', 'who is the developer', 'who created you', 'i want a website like this']) assert.match((await ask(q)).reply, /built by Adonle Fameye/, q);
  for (const q of ['who owns this business', 'who is the CEO', 'who is mohammed']) assert.match((await ask(q)).reply, /Mohammed Shaibu/, q);
  for (const [q, re] of [['what can i get for 25 cedis', /GHS 25 the biggest/], ['12 x 7', /= 84/], ['what network is 0241234567', /looks like MTN/], ['how are you', /doing well/], ['bye', /bye for now/], ['what is transaction id', /MoMo message/], ['an agent cheated me', /order number or the phone number/], ['i am in nigeria can i buy', /must be a Ghana number/], ['what is the withdrawal fee', /The fee is/], ['tell me everything about this website', /Track:/], ['can i buy 1.5gb', /nearest sizes/], ['where can i find my order number', /starts with AIG/], ['how do i see my old orders', /My orders/], ['i want to buy 5gb for 0241234567', /MTN 5GB/]]) assert.match((await ask(q)).reply, re, q);
  const f = await ask('what about 10gb', { history: [{ role: 'user', content: 'how much is mtn 5gb' }, { role: 'assistant', content: 'x' }] }); assert.match(f.reply, /MTN 10GB/); assert.doesNotMatch(f.reply, /Telecel/);
});

test('greetings typed any way get a greeting, and a taught good morning stays in the morning', async () => {
  const G = ['hi', 'Hii', 'hiiii', 'heyyy', 'helloo', 'Hello there', 'good evening', 'gm', 'morning', 'Goodmorning'];
  for (const q of G) assert.match((await ask(q)).reply, /Akwaaba/, q);
  const [a] = await sql(`INSERT INTO shaizy_answers (question, answer) VALUES ('Hii good morning', 'Good morning Boss, how may I help you today') RETURNING id`);
  for (const q of ['hi good morning', 'Good morning', 'Hiii good morning']) assert.match((await ask(q)).reply, /Good morning Boss/, q);
  for (const q of ['hii', 'hi good evening', 'good afternoon', 'hello']) assert.match((await ask(q)).reply, /Akwaaba/, q);
  assert.match((await ask('good morning how much is mtn 5gb')).reply, /5GB/);
  assert.match((await ask('hello, who built this website')).reply, /Adonle Fameye/);
  assert.match((await ask('hi boss i have not received my data')).reply, /Send me the phone number/);
  await sql('DELETE FROM shaizy_answers WHERE id = $1', [a.id]);
});

test('site questions people really type each get their own answer', async () => {
  for (const [q, re] of [["what's up", /All good here/], ['how much does a website cost', /Adonle Fameye/], ['developer contact', /Adonle Fameye/], ['owner number', /Mohammed Shaibu/], ['when was aig started', /do not have the exact date/], ['what are your opening hours', /any time/], ['how do i change to dark mode', /sun and moon/], ['how do i check my data balance', /cannot see the balance/], ['how do i set my prices', /open Prices/], ['how do i share my store', /own link/], ['do you have an api', /Bulk orders/], ['is my payment safe', /never see or keep/], ['give me the admin password', /private/], ['what can you do', /Check your order/], ['what pages are on this website', /leaderboard/], ['what language is the site built with', /code is private/], ['you are not smart', /sorry/]]) assert.match((await ask(q)).reply, re, q);
  assert.doesNotMatch((await ask('someone hacked my account')).reply, /cannot share it/); assert.doesNotMatch((await ask('tell me about my refund')).reply, /outside what I know/);
});
test('a number with many orders: it lists every open one with its own facts and never picks one by guess', async () => {
  const src = (await sql(`SELECT * FROM orders WHERE status = 'successful' OR paid_at IS NOT NULL LIMIT 1`))[0]; assert.ok(src, 'an order to copy');
  const buyer = '0592006499'; const made = [];
  const mk = async (ref, to, status, hours, err) => { const cols = Object.keys(src).filter((k) => !['id', 'reference', 'idempotency_key', 'access_token_hash', 'status', 'recipient_phone', 'contact_phone', 'created_at', 'paid_at', 'delivered_at', 'user_id'].includes(k));
    const [o] = await sql(`INSERT INTO orders (reference, idempotency_key, access_token_hash, status, recipient_phone, contact_phone, created_at, paid_at, delivered_at, ${cols.join(',')}) SELECT $1, $1 || 'idempotency-key', $1, $2, $3, $4, now() - ($5 || ' hours')::interval, now() - ($5 || ' hours')::interval, CASE WHEN $2 = 'successful' THEN now() END, ${cols.join(',')} FROM orders WHERE id = $6 RETURNING id`, [ref, status, to, buyer, String(hours), src.id]);
    if (err) await sql(`INSERT INTO delivery_attempts (order_id, attempt_no, request_id, supplier_id, status, error_message) SELECT $1, 1, $2, id, 'failed', $3 FROM suppliers LIMIT 1`, [o.id, `${ref}-A1`, err]); made.push(o.id); };
  await mk('AIGZZZZZA2', '0551254010', 'failed', 10, 'refused: This number is still being checked with our providers.');
  await mk('AIGZZZZZB3', '0241231510', 'failed', 26, 'order refunded');
  for (let i = 4; i < 10; i++) await mk(`AIGZZZZZ${i}C`, '0241112222', 'successful', i - 3);
  const a = await ask(buyer); assert.match(a.reply, /I found 8 orders for 0592006499/); assert.match(a.reply, /AIGZZZZZA2: .*055\*\*\*\*010.*not delivered/); assert.match(a.reply, /AIGZZZZZB3: .*024\*\*\*\*510.*not delivered/); assert.match(a.reply, /delivered ✅/); assert.doesNotMatch(a.reply, /trying to send/); assert.ok(a.chips.includes('AIGZZZZZA2') && a.chips.includes('AIGZZZZZB3'));
  const b = await ask('AIGZZZZZA2'); assert.match(b.reply, /AIGZZZZZA2 was not delivered/); assert.match(b.reply, /still checking this number/); assert.doesNotMatch(b.reply, /trying to send/);
  const d = await ask('AIGZZZZZ4C'); assert.match(d.reply, /AIGZZZZZ4C is delivered/);
  const e = await ask('0551254010'); assert.match(e.reply, /AIGZZZZZA2 was not delivered/);
  await sql('DELETE FROM delivery_attempts WHERE order_id = ANY($1)', [made]); await sql('DELETE FROM orders WHERE id = ANY($1)', [made]);
});
