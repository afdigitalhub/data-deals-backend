// The site assistant: knows the founder, quotes live prices, hands order problems to the team.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, Client, makeOwner, liveDataProduct } from './helpers.mjs';

let c;
before(async () => { await start(); const owner = await makeOwner(); await liveDataProduct(owner, { name: '5GB', data_mb: 5120, price_minor: 2250 }); c = new Client(); });
after(async () => { await stop(); });
const ask = async (q, history = []) => (await c.post('/api/assistant', { messages: [...history, { role: 'user', content: q }] })).data;

test('knows the founder', async () => {
  for (const q of ['Who is the founder?', 'who owns this company', 'Who is the CEO of AIG?']) {
    const r = await ask(q);
    assert.match(r.reply, /Mohammed Shaibu/, q);
  }
});
test('quotes live prices', async () => {
  const r = await ask('how much is 5gb mtn');
  assert.match(r.reply, /MTN 5GB: GHS 22\.5/);
});
test('explains buying, delivery, refunds and agents', async () => {
  assert.match((await ask('how do I buy data')).reply, /choose the network/i);
  assert.match((await ask('how long does delivery take')).reply, /minutes/i);
  assert.match((await ask('can I get a refund')).reply, /refund/i);
  assert.match((await ask('I want to become an agent')).reply, /own data store/i);
});
test('an order problem asks for the number, nonsense is admitted, then goes to the team', async () => {
  assert.match((await ask('my data has not arrived')).reply, /phone number that was to get the data/);
  const r = await ask('what is the weather on mars');
  assert.match(r.reply, /did not understand|outside what I know/); assert.ok(r.chips.includes('Talk to a person'));
  assert.equal((await ask('what is the weather on mars', [{ role: 'assistant', content: r.reply }])).handoff, true);
});
test('rejects bad input', async () => {
  assert.equal((await c.post('/api/assistant', { messages: [] })).status, 400);
  assert.equal((await c.post('/api/assistant', { messages: [{ role: 'assistant', content: 'x' }] })).status, 400);
});
