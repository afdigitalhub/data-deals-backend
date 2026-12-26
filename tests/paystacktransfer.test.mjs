// The exact requests sent to Paystack for a transfer, and how each kind of answer is read.
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
let recipient = [200, { status: true, data: { recipient_code: 'RCP_1' } }]; let transfer = [200, { status: true, data: { status: 'pending', transfer_code: 'TRF_1' } }]; let verify = [200, { status: true, data: { status: 'success', transfer_code: 'TRF_1' } }]; const seen = [];
const srv = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { seen.push([req.method, req.url, b ? JSON.parse(b) : null, req.headers.authorization]);
  const [code, body] = req.url === '/transferrecipient' ? recipient : req.url === '/transfer' ? transfer : req.url === '/balance' ? [200, { status: true, data: [{ currency: 'GHS', balance: 12345 }] }] : verify; if (code === 0) return req.socket.destroy(); res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); }); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
process.env.PAYSTACK_SECRET_KEY = 'sk_test_abc'; process.env.PAYSTACK_BASE_URL = `http://127.0.0.1:${srv.address().port}`; process.env.PAYMENTS_MODE = 'test';
const { paymentProvider } = await import('../dist/server/payments/provider.js'); const p = paymentProvider(); test.after(() => srv.close());
const go = () => p.transfer({ reference: 'aigwd-1-00112233445566778899', amountMinor: 4900, network: 'TELECEL', phone: '0201234567', name: 'Ama Owusu', reason: 'Withdrawal 1' });
test('requests and answers', async () => {
  assert.equal(p.name, 'paystack'); assert.equal((await go()).state, 'pending');
  assert.deepEqual(seen[0].slice(0, 3), ['POST', '/transferrecipient', { type: 'mobile_money', name: 'Ama Owusu', account_number: '0201234567', bank_code: 'VOD', currency: 'GHS' }]);
  assert.deepEqual(seen[1].slice(0, 3), ['POST', '/transfer', { source: 'balance', amount: 4900, reference: 'aigwd-1-00112233445566778899', recipient: 'RCP_1', reason: 'Withdrawal 1', currency: 'GHS' }]); assert.equal(seen[1][3], 'Bearer sk_test_abc');
  transfer = [400, { status: false, message: 'Your balance is not enough to fulfil this request' }]; const low = await go(); assert.equal(low.state, 'failed'); assert.match(low.message, /balance is not enough/);
  transfer = [500, { status: false, message: 'oops' }]; assert.equal((await go()).state, 'unknown', 'server trouble may still have sent it');
  transfer = [0]; await assert.rejects(go(), 'a cut line is handled as unknown by the caller');
  transfer = [200, { status: true, data: { status: 'otp', transfer_code: 'TRF_2' } }]; assert.equal((await go()).state, 'otp');
  recipient = [400, { status: false, message: 'Invalid number' }]; const n = seen.length; assert.equal((await go()).state, 'failed'); assert.equal(seen.length, n + 1, 'no money request without a receiver');
  assert.equal((await p.transferStatus('x')).state, 'success'); verify = [404, { status: false, message: 'Transfer not found' }]; assert.equal((await p.transferStatus('x')).state, 'not_found'); verify = [503, {}]; assert.equal((await p.transferStatus('x')).state, 'unknown');
  assert.equal(await p.balance(), 12345);
});
