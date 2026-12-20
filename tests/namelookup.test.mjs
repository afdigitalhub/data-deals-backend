// Registered name under the number: signed-in people see it, guests get the Verified badge only.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, Client, makeOwner } from './helpers.mjs';

const numbers = await import('../dist/server/services/numbers.js');
let user;
before(async () => {
  await start(); await makeOwner();
  user = new Client();
  const r = await user.post('/api/auth/register', { full_name: 'Efua Mensah', email: 'efua.name@example.com', phone: '0244000111', password: 'Sup3rSecret99' });
  assert.ok(r.status < 300, JSON.stringify(r.data));
  numbers.setNameLookup(async (phone) => (phone === '0541075952' ? 'Dramani Rafatu' : null));
});
after(async () => { numbers.setNameLookup(null); await stop(); });

test('signed-in customers see the registered name; guests do not', async () => {
  const signedIn = await user.post('/api/checkout/recipient-check', { phone: '0541075952', network: 'MTN' });
  assert.equal(signedIn.data.name, 'Dramani Rafatu');
  assert.ok('status' in signedIn.data);
  const guest = await new Client().post('/api/checkout/recipient-check', { phone: '0541075952', network: 'MTN' });
  assert.equal(guest.status, 200);
  assert.equal(guest.data.name, undefined);
  assert.ok('status' in guest.data, 'guests still get the verification');
});
test('no name when the lookup finds nothing', async () => {
  const r = await user.post('/api/checkout/recipient-check', { phone: '0541075953', network: 'MTN' });
  assert.equal(r.data.name, undefined);
});
