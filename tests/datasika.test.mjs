import test from 'node:test';
import assert from 'node:assert/strict';
const { interpretDatasikaBuy, interpretDatasikaStatus } = await import('../dist/server/suppliers/adapters.js');

test('data sika: buy outcomes are strict and never guess', () => {
  assert.equal(interpretDatasikaBuy(200, { order_id: 'API-1', status: 'Pending', amount_charged: 21 }).outcome, 'pending');
  assert.equal(interpretDatasikaBuy(200, { order_id: 'API-1', status: 'Pending', amount_charged: 21 }).costMinor, 2100);
  assert.equal(interpretDatasikaBuy(200, { order_id: 'API-1', status: 'Pending', held_for_review: true }).outcome, 'pending');
  assert.equal(interpretDatasikaBuy(202, { order_id: 'API-1', status: 'Pending' }).outcome, 'pending');
  assert.equal(interpretDatasikaBuy(200, {}).outcome, 'unknown');
  assert.equal(interpretDatasikaBuy(402, { error: 'insufficient_balance' }).lowBalance, true);
  assert.equal(interpretDatasikaBuy(403, { error: 'number_not_verified', detail: 'x' }).outcome, 'failed');
  assert.equal(interpretDatasikaBuy(502, { error: 'dispatch_failed' }).outcome, 'failed');
  for (const [h, e] of [[409, 'request_in_progress'], [500, 'purchase_failed']]) assert.equal(interpretDatasikaBuy(h, { error: e }).outcome, 'unknown');
  { const d = interpretDatasikaBuy(409, { error: 'duplicate_in_flight' }); assert.equal(d.outcome, 'failed'); assert.equal(d.retryLater, true); }
});

test('data sika: status mapping', () => {
  assert.equal(interpretDatasikaStatus(200, { order_id: 'A', status: 'delivered' }, 'A').outcome, 'success');
  assert.equal(interpretDatasikaStatus(200, { order_id: 'A', status: 'refunded' }, 'A').outcome, 'failed');
  assert.equal(interpretDatasikaStatus(200, { order_id: 'A', status: 'processing' }, 'A').outcome, 'pending');
  assert.equal(interpretDatasikaStatus(503, null, 'A').outcome, 'unknown');
});

test('data sika: airtime settles in the call, or goes to polling, or is refunded', () => {
  assert.equal(interpretDatasikaBuy(200, { order_id: 'SLA-1', status: 'delivered', amount_charged: 20 }).outcome, 'success');
  assert.equal(interpretDatasikaBuy(202, { order_id: 'SLA-1', status: 'processing' }).outcome, 'pending');
  assert.equal(interpretDatasikaBuy(502, { error: 'airtime_failed', refunded: true }).outcome, 'failed');
  assert.equal(interpretDatasikaBuy(400, { error: 'network_mismatch' }).outcome, 'failed');
});

test('data sika: a number still being checked waits and is tried again; "weeks" is a real failure', () => {
  const busy = interpretDatasikaBuy(503, { error: 'number_check_unavailable', detail: "We couldn't verify this number right now. Please try again shortly." });
  assert.equal(busy.outcome, 'failed'); assert.equal(busy.numberChecking, true);
  assert.equal(interpretDatasikaBuy(403, { error: 'number_not_verified', detail: 'This number is still being checked with our providers. This usually takes a few minutes.' }).numberChecking, true);
  assert.equal(interpretDatasikaBuy(403, { error: 'number_not_verified', detail: "We've captured 024 and submitted it for verification. Verification can take a few weeks, sometimes a month or more." }).numberChecking, false);
  assert.equal(interpretDatasikaBuy(402, { error: 'insufficient_balance' }).numberChecking, false);
});
