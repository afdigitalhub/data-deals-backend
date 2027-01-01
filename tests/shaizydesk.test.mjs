// Shaizy for whoever looks after the shop: which number, last orders, who sold, prices, stock, logins, what next. It only reads.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client, liveDataProduct, makeOwner, sql, start, stop } from './helpers.mjs';
let owner, product, sup, shop; const guest = new Client();
const chat = async (list, as = owner) => { await sql('DELETE FROM rate_limits').catch(() => {}); return (await as.post('/api/assistant', { messages: list.map((content, i) => ({ role: i % 2 ? 'assistant' : 'user', content })) })).data; };
const ask = (q, as) => chat([q], as);
const make = async (ref, phone, status, hours, agent = null) => { const [o] = await sql(`INSERT INTO orders (reference, idempotency_key, access_token_hash, contact_email, recipient_phone, network_code, product_id, kind, product_snapshot, price_minor, total_minor, status, supplier_id, paid_at, created_at, delivered_at, is_test, agent_id, via_store, agent_profit_minor)
    VALUES ($1,$2,'x','a@b.co',$3,'MTN',$4,'data','{"name":"3GB","data_mb":3072}',1360,1360,$5::text,$6,now() - make_interval(hours => $7),now() - make_interval(hours => $7),CASE WHEN $5::text = 'successful' THEN now() END,false,$8::bigint,$8::bigint IS NOT NULL,60) RETURNING id`, [ref, randomUUID(), phone, product.id, status, sup, hours, agent]); return o.id; };
test.before(async () => {
  await start(); owner = await makeOwner(); product = await liveDataProduct(owner, { price_minor: 1000 }); sup = Number((await sql(`SELECT id FROM suppliers WHERE adapter = 'datasika'`))[0].id);
  const ag = async (name, slug) => Number((await sql(`INSERT INTO agents (name, phone, referral_code, slug, store_name, status) VALUES ($1,'0241239999',$2,$2,$1,'active') RETURNING id`, [name, slug]))[0].id); shop = await ag('Hawa Hub', 'hawahub'); await ag('Quiet Store', 'quietstore');
  await sql(`INSERT INTO agent_cost_prices (product_id, price_minor) VALUES ($1, 960) ON CONFLICT (product_id) DO UPDATE SET price_minor = 960`, [product.id]);
  await make('AIGDDDD222', '0241230001', 'successful', 0, shop); await make('AIGDDDD333', '0241230002', 'processing', 0); await make('AIGDDDD444', '0241230003', 'needs_review', 1); await make('AIGDDDD555', '0241230004', 'queued', 1);
});
test.after(stop);

test('"was this number delivered" asks for the number, and answers once it has one', async () => {
  for (const q of ['Was this number delivered', 'Has the number received the data', 'was this nuber deliverd', 'is this delivered', 'did he get the data']) assert.match((await ask(q)).reply, /Which number, boss\?/, q);
  const r = await chat(['Was this number delivered', 'Which number?', '0241230001']); assert.match(r.reply, /AIGDDDD222/); assert.match(r.reply, /Delivered: YES/);
  const again = await chat(['0241230001', 'ok', 'was this number delivered']); assert.match(again.reply, /AIGDDDD222/);
});
test('orders, agents, prices, stock, logins and what to do next', async () => {
  for (const [q, ...re] of [
    ['last 2 orders', /The last 2 paid orders/, /0241230002/], ['who bought today', /paid order/, /AIGDDDD222/], ['how many orders are sending now', /1 order sending/, /AIGDDDD333/], ['which orders are reviewing', /1 order under review/, /AIGDDDD444/], ['show orders on hold', /1 order on hold/, /AIGDDDD555/],
    ['how many agents do i have', /Active agents: 2/], ['which agents have not sold this week', /1 agent sold nothing/, /Quiet Store: never sold/], ['how much did hawa hub sell this month', /Hawa Hub \(active\)/, /GHS 13\.60, 1 order/], ['who is my best customer', /numbers that bought the most/],
    ['what is the agent price of 2GB', /MTN/, /Customers pay GHS/], ['which bundles are out of stock', /MTN: /], ['who logged in to my admin', /can open this admin/, /Audit log/, /developer updates the website/], ['what should i do now', /Do these first|Nothing is waiting/], ['compare today and yesterday', /higher|lower|same/],
    ['explain sending and reviewing', /On hold: paid/], ['how do i remove the short break notice', /Show this notice/], ['how do i make a popup', /Pop-up/], ['how do i put mtn back in stock', /Back in stock/], ['how do i add a worker to help me', /invite link/], ['how does the system work', /Paystack confirms/], ['how much do i owe agents', /agent/],
  ]) { const r = await ask(q); for (const x of re) assert.match(r.reply, x, `${q}: ${r.reply}`); }
});
test('visitors get none of it, and nothing is changed by asking', async () => {
  for (const q of ['last 5 orders', 'who bought today', 'who logged in to my admin', 'how much did hawa hub sell this month', 'who is my best customer', 'which agents have not sold', 'how much do i owe agents', 'what is the agent price of 2GB']) assert.doesNotMatch((await ask(q, guest)).reply, /AIGDDDD|02412300|can open this admin|Quiet Store|Agents pay|The supplier took|You hold/, q);
  assert.match((await ask('refund 0241230001')).reply, /do not move money/); assert.deepEqual((await sql(`SELECT status FROM orders WHERE reference LIKE 'AIGDDDD%' ORDER BY reference`)).map((x) => x.status), ['successful', 'processing', 'needs_review', 'queued']);
});
