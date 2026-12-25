// WhatsApp channel: link on the public config, and the morning post written from live prices.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, Client, makeOwner } from './helpers.mjs';

let owner;
before(async () => { await start(); owner = await makeOwner(); });
after(async () => { await stop(); });

test('the public config carries the channel link', async () => {
  const c = new Client();
  const r = await c.get('/api/public/config');
  assert.match(r.data.business.whatsappChannel, /^https:\/\/whatsapp\.com\/channel\//);
});

test('the morning post uses real prices and only the owner team can read it', async () => {
  const anon = await new Client().get('/api/admin/channel-post');
  assert.ok([401, 403, 404].includes(anon.status));
  const r = await owner.get('/api/admin/channel-post');
  assert.equal(r.status, 200);
  assert.match(r.data.text, /RICHIE’S DATA CENTER/);
  assert.match(r.data.text, /GHS \d/);
  assert.match(r.data.channelUrl, /whatsapp\.com\/channel/);
});
