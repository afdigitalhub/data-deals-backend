// The site assistant: knows the founder, quotes live prices, hands order problems to the team.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, Client, makeOwner, liveDataProduct } from './helpers.mjs';

let c;
before(async () => { await start(); const owner = await makeOwner(); await liveDataProduct(owner, { name: '5GB', data_mb: 5120, price_minor: 2250 }); c = new Client(); });
after(async () => { await stop(); });
const ask = async (q, history = []) => (await c.post('/api/assistant', { messages: [...history, { role: 'user', content: q }] })).data;

test('knows the founder', async () => {
  for (const q of ['Who is the founder?', 'who owns this company', 'Who is the CEO of Richie?']) {
    const r = await ask(q);
    assert.match(r.reply, /Richard Tetteh/, q);
  }
});
test('quotes live prices', async () => {
  const r = await ask('how much is 5gb mtn');
  assert.match(r.reply, /MTN 5GB: GHS 26/);
});
test('explains buying, delivery, refunds and agents', async () => {
  assert.match((await ask('how do I buy data')).reply, /choose a network/i);
  assert.match((await ask('how long does delivery take')).reply, /minutes/i);
  assert.match((await ask('can I get a refund')).reply, /refund/i);
  assert.match((await ask('I want to become an agent')).reply, /own RICHIE’S DATA CENTER store/i);
});
test('order problems go to the team, nonsense gets a polite handoff', async () => {
  assert.equal((await ask('my data has not arrived')).handoff, true);
  const r = await ask('what is the weather on mars');
  assert.equal(r.handoff, true);
});
test('rejects bad input', async () => {
  assert.equal((await c.post('/api/assistant', { messages: [] })).status, 400);
  assert.equal((await c.post('/api/assistant', { messages: [{ role: 'assistant', content: 'x' }] })).status, 400);
});
