import { randomBytes } from 'node:crypto';
import { one, q, tx } from '../db/pool.js';
import { HttpError, conflict, notFound, type Ctx } from '../http/core.js';
import { log } from '../lib/log.js';
import { formatGhs } from '../lib/util.js';
import { paymentProvider, type TransferResult } from '../payments/provider.js';
import { audit } from './audit.js';
import { assertMoneyOut } from './guard.js';
import { alertAdmins, notify } from './notify.js';
import { queueUserPush } from './push.js';
import { getSetting } from './settings.js';

/**
 * Agent and sub agent withdrawals sent by Paystack, after the owner approves each one.
 *  - Nothing is ever sent without the owner's tap, and only when he chose "Through Paystack".
 *  - Our reference is saved first. While Paystack has not given a final answer, the withdrawal can not be sent again,
 *    marked paid by hand or rejected, so an agent is never paid twice.
 *  - A failed transfer puts the withdrawal back on the list. The agent's money stays reserved for it.
 */
export const TRANSFER_MIN_MINOR = 1000; // Paystack Ghana: smallest transfer
export const TRANSFER_FEE_MINOR = 100; // Paystack Ghana: each Mobile Money transfer
export const TRANSFER_OPEN = ['sending', 'pending', 'otp', 'unknown'];
export const isTransferReference = (ref: string) => /^rdcwd-\d+-[0-9a-f]{20}$/.test(ref);
export const withdrawByPaystack = async () => (await getSetting('agents'))?.withdraw_by === 'paystack';

export async function sendWithdrawal(ctx: Ctx, id: number) {
  await assertMoneyOut();
  const provider = paymentProvider();
  if (!provider) throw new HttpError(503, 'Paystack is not connected', 'payments_unavailable');
  if (!(await withdrawByPaystack())) throw conflict('Withdrawals are set to be paid by hand. Change the switch to Paystack first.');
  const w = await tx(async (db) => {
    const x = await one<any>('SELECT w.*, a.withdrawals_blocked, a.name AS agent_name FROM agent_withdrawals w JOIN agents a ON a.id = w.agent_id WHERE w.id = $1 FOR UPDATE OF w', [id], db);
    if (!x) throw notFound('Withdrawal not found');
    if (['paid', 'rejected'].includes(x.status)) throw conflict('Already processed');
    if (TRANSFER_OPEN.includes(x.transfer_state)) throw conflict('Paystack already has this one. Wait for its answer or tap Check.');
    if (x.withdrawals_blocked) throw conflict('Withdrawals are on hold for this agent. Allow them first.');
    const net = Number(x.amount_minor) - Number(x.fee_minor || 0);
    if (net < TRANSFER_MIN_MINOR) throw new HttpError(400, `Paystack sends ${formatGhs(TRANSFER_MIN_MINOR)} or more. Send this ${formatGhs(net)} by hand.`, 'below_paystack_minimum');
    if (!['MTN', 'TELECEL', 'AT'].includes(x.momo_network)) throw new HttpError(400, 'The Mobile Money network is missing. Pay this one by hand.', 'no_network');
    const ref = `rdcwd-${id}-${randomBytes(10).toString('hex')}`;
    await db.query(`UPDATE agent_withdrawals SET status = 'processing', transfer_ref = $2, transfer_state = 'sending', transfer_error = NULL, transfer_started_at = now(), processed_by = $3 WHERE id = $1`, [id, ref, ctx.user!.id]);
    await audit(ctx, 'withdrawal.send', 'agent_withdrawal', id, { status: x.status }, { amountMinor: net, to: x.momo_number, ref }, db);
    return { ref, net, network: x.momo_network as string, phone: x.momo_number as string, name: (x.momo_name || x.agent_name || 'Agent') as string };
  });
  let r: TransferResult;
  try { r = await provider.transfer({ reference: w.ref, amountMinor: w.net, network: w.network, phone: w.phone, name: w.name, reason: `Withdrawal ${id}` }); }
  catch (e) { log.warn('transfer without an answer', { id, err: e }); r = { state: 'unknown', code: null, message: 'Paystack did not answer. We keep asking.' }; }
  return { ok: true, state: await applyTransfer(w.ref, r), message: r.message };
}

/** Saves what Paystack says. Safe to run many times with the same answer. */
export async function applyTransfer(ref: string, r: TransferResult): Promise<string> {
  const done = await tx(async (db) => {
    const w = await one<any>('SELECT w.*, a.user_id AS agent_user_id, a.store_name FROM agent_withdrawals w JOIN agents a ON a.id = w.agent_id WHERE w.transfer_ref = $1 FOR UPDATE OF w', [ref], db);
    if (!w) return null;
    const net = Number(w.amount_minor) - Number(w.fee_minor || 0);
    if (r.state === 'success') {
      if (w.transfer_state === 'success' || w.status === 'paid' || w.status === 'rejected') return null;
      await db.query(`UPDATE agent_withdrawals SET status = 'paid', transfer_state = 'success', transfer_error = NULL, payout_reference = $2, processed_at = now(), receipt_sent_at = now(), receipt_sms = 'not_connected' WHERE id = $1`, [w.id, r.code || ref]);
      return { kind: 'paid', w, net };
    }
    if (r.state === 'failed') {
      if (w.transfer_state === 'failed' || w.status === 'rejected') return null;
      await db.query(`UPDATE agent_withdrawals SET status = 'requested', transfer_state = 'failed', transfer_error = $2, payout_reference = NULL, processed_at = NULL, receipt_sent_at = NULL, receipt_sms = NULL WHERE id = $1`, [w.id, r.message.slice(0, 300)]);
      return { kind: 'failed', w, net };
    }
    if (TRANSFER_OPEN.includes(w.transfer_state)) await db.query('UPDATE agent_withdrawals SET transfer_state = $2, transfer_error = $3 WHERE id = $1', [w.id, r.state, r.state === 'pending' ? null : r.message.slice(0, 300)]);
    return null;
  });
  if (done?.kind === 'paid') {
    const title = 'Payment sent to your Mobile Money'; const body = `${formatGhs(done.net)} has been paid to ${done.w.momo_number}. Payment ID: ${r.code || ref}.`;
    if (done.w.agent_user_id) {
      await notify({ userId: Number(done.w.agent_user_id), type: 'withdrawal', title, body }).catch(() => {});
      queueUserPush([Number(done.w.agent_user_id)], { title: '💸 ' + title, body, url: '/agent/profit', tag: 'withdrawal' } as any, `wd-paid-${ref}`).catch(() => {});
    }
  } else if (done?.kind === 'failed') {
    alertAdmins('Withdrawal not sent', `Paystack did not send ${formatGhs(done.net)} to ${done.w.store_name || 'the agent'} (${done.w.momo_number}): ${r.message} It is back on your list. You can send it again or pay it by hand.`).catch(() => {});
  }
  return r.state;
}

/** Asks Paystack about one transfer (webhook, the Check button, and every few minutes while one is open). */
export async function checkTransfer(ref: string): Promise<string> {
  const provider = paymentProvider();
  if (!provider) return 'payments_not_configured';
  const w = await one<any>(`SELECT transfer_state, transfer_started_at < now() - interval '45 minutes' AS old FROM agent_withdrawals WHERE transfer_ref = $1`, [ref]);
  if (!w) {
    // An earlier try we had closed as "not sent" went through after all: the owner must know, because the agent may be paid twice.
    const late = await provider.transferStatus(ref);
    if (late.state === 'success') alertAdmins('Check a withdrawal payment', `Paystack says an earlier transfer (${ref}) was sent after all. Check withdrawal ${ref.split('-')[1]} in your Paystack dashboard before paying it again.`).catch(() => {});
    return 'unknown_reference';
  }
  const r = await provider.transferStatus(ref);
  // Paystack has never heard of it: our request did not reach them. Only said after a long wait, never guessed early.
  if (r.state === 'not_found') return w.old && TRANSFER_OPEN.includes(w.transfer_state) ? applyTransfer(ref, { state: 'failed', code: null, message: 'Paystack never received this request, so nothing was sent.' }) : 'waiting';
  return applyTransfer(ref, r as TransferResult);
}
export async function reconcileTransfers() {
  for (const w of await q(`SELECT transfer_ref FROM agent_withdrawals WHERE transfer_state = ANY($1) AND transfer_started_at < now() - interval '30 seconds' ORDER BY id LIMIT 30`, [TRANSFER_OPEN]))
    await checkTransfer(w.transfer_ref).catch((e) => log.warn('transfer check failed', { ref: w.transfer_ref, err: e }));
}

/** What the owner sees above the withdrawals: how they are paid, his 2% so far, and the money ready in Paystack. */
export async function payoutOverview() {
  const s = await getSetting('agents'); const byPaystack = s?.withdraw_by === 'paystack'; const provider = paymentProvider();
  const f = (await one<any>(`SELECT COALESCE(sum(fee_minor) FILTER (WHERE processed_at >= date_trunc('day', now())),0)::bigint AS today, COALESCE(sum(fee_minor) FILTER (WHERE processed_at >= date_trunc('month', now())),0)::bigint AS month,
      COALESCE(sum(fee_minor),0)::bigint AS total, count(*) FILTER (WHERE transfer_state = 'success')::int AS sent, count(*) FILTER (WHERE transfer_state = 'success' AND processed_at >= date_trunc('day', now()))::int AS sent_today, count(*) FILTER (WHERE transfer_state = 'success' AND processed_at >= date_trunc('month', now()))::int AS sent_month FROM agent_withdrawals WHERE status = 'paid'`))!;
  return { minMinor: s?.min_withdrawal_minor ?? 100, maxMinor: s?.max_withdrawal_minor ?? 0, byPaystack, feeBps: s?.withdraw_fee_bps ?? 300, keptTodayMinor: Number(f.today), keptMonthMinor: Number(f.month), keptTotalMinor: Number(f.total), sentCount: f.sent, chargeTodayMinor: f.sent_today * TRANSFER_FEE_MINOR, chargeMonthMinor: f.sent_month * TRANSFER_FEE_MINOR, chargeTotalMinor: f.sent * TRANSFER_FEE_MINOR, transferFeeMinor: TRANSFER_FEE_MINOR, transferMinMinor: TRANSFER_MIN_MINOR,
    balanceMinor: byPaystack && provider ? await provider.balance().catch(() => null) : null };
}
