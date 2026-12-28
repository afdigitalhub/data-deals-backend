// The owner's own words for the short break card.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, Client, makeOwner } from './helpers.mjs';

let owner;
before(async () => { await start(); owner = await makeOwner(); });
after(async () => { await stop(); });
const seen = async () => (await new Client().get('/api/public/config')).data.netBreak;

test('short break words: empty at first, saved, limited, cleared, staff only', async () => {
  assert.deepEqual(await seen(), { title: '', text: '' });
  assert.equal((await owner.put('/api/admin/settings/netbreak', { title: ' MTN is back on Friday ', text: 'Thank you for waiting.' })).status, 200);
  assert.deepEqual(await seen(), { title: 'MTN is back on Friday', text: 'Thank you for waiting.' });
  assert.equal((await owner.put('/api/admin/settings/netbreak', { title: 'x'.repeat(91), text: '' })).status, 400);
  assert.equal((await owner.put('/api/admin/settings/netbreak', { title: '', text: 'x'.repeat(241) })).status, 400);
  assert.ok([401, 403].includes((await new Client().put('/api/admin/settings/netbreak', { title: 'no', text: 'no' })).status));
  assert.equal((await owner.put('/api/admin/settings/netbreak', { title: '', text: '' })).status, 200);
  assert.deepEqual(await seen(), { title: '', text: '' });
});
