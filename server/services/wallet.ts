import { enqueue } from './jobs.js';
import { can } from '../auth/sessions.js';
import { config, paymentsMode } from '../config.js';
import { one, q, tx, isUniqueViolation, type Queryable } from '../db/pool.js';
import { humanCode } from '../lib/crypto.js';
import { log } from '../lib/log.js';
import { formatGhs } from '../lib/util.js';
import { HttpError, conflict, notFound, type Ctx } from '../http/core.js';
import { paymentProvider, PaymentUnavailable } from '../payments/provider.js';
import { audit } from './audit.js';
import { alertAdmins, notify } from './notify.js';
import { lockCredit, refundToCredit } from './credit.js';
import { assertPayOpen } from './guard.js';
import { getSetting } from './settings.js';

// Customer wallet. Money is an append-only ledger (wallet_ledger): balance = sum of rows.
// Every debit locks the customer's users row first, and a database trigger refuses any debit that would
// take the balance below zero, so two purchases at the same moment can never overspend.

/** Paystack references for wallet top-ups start with this, so webhooks can tell them apart from order payments (DD…). */
export const DEPOSIT_PREFIX = 'WD';
export const isDepositReference = (ref: string) => ref.startsWith(DEPOSIT_PREFIX);

export async function walletBalance(userId: number, db?: Queryable): Promise<number> {
  const r = await one<{ b: number }>('SELECT COALESCE(sum(amount_minor), 0)::bigint AS b FROM wallet_ledger WHERE user_id = $1', [userId], db);
  return Number(r?.b ?? 0);
}

/** Locks the customer's row for the rest of the transaction and returns the current balance. */
export async function lockWallet(db: Queryable, userId: number): Promise<number> {
  // NO KEY UPDATE: serialises wallet debits for this customer without clashing with the key-share lock an order insert takes.
  const u = await one('SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE', [userId], db);
  if (!u) throw notFound('Account not found');
  return walletBalance(userId, db);
}

export const insufficient = (balance: number, needed: number) =>
  new HttpError(409, `Your wallet balance is ${formatGhs(balance)}. You need ${formatGhs(needed)} for this purchase. Top up your wallet or pay with Mobile Money.`, 'insufficient_balance');

/** Debits the wallet for an order inside the caller's transaction. Throws if the balance is too low. */
export async function debitForOrder(db: Queryable, userId: number, orderId: number, amountMinor: number, reference: string) {
  const bal = await lockWallet(db, userId);
  if (bal < amountMinor) throw insufficient(bal, amountMinor);
  await db.query(`INSERT INTO wallet_ledger (user_id, type, amount_minor, order_id, note) VALUES ($1,'purchase',$2,$3,$4)`,
    [userId, -amountMinor, orderId, `Payment for order ${reference}`]);
  return bal - amountMinor;
}

/** Puts an order's wallet payment back into the wallet. Exactly once per order (unique index). Returns false if already refunded. */
export async function creditRefund(db: Queryable, userId: number, orderId: number, amountMinor: number, reference: string, adminId: number | null) {
  await lockCredit(db, userId); await lockWallet(db, userId);
  try {
    await db.query('SAVEPOINT wallet_refund');
    await db.query(`INSERT INTO wallet_ledger (user_id, type, amount_minor, order_id, note, created_by) VALUES ($1,'refund',$2,$3,$4,$5)`,
      [userId, amountMinor, orderId, `Refund for order ${reference}`, adminId]);
    await refundToCredit(db, userId, orderId, amountMinor, reference);
    await db.query('RELEASE SAVEPOINT wallet_refund');
    return true;
  } catch (e) {
    await db.query('ROLLBACK TO SAVEPOINT wallet_refund');
    if (isUniqueViolation(e)) return false;
    throw e;
  }
}

// ---------- Deposits (top-ups through Paystack) ----------
export async function startDeposit(ctx: Ctx, amountMinor: number, method?: 'mobile_money' | 'card', callbackUrl?: string, payFrom?: { network: string; number: string } | null) {
  const s = await getSetting('wallet');
  if (!s?.enabled) throw new HttpError(503, 'Wallet top-ups are switched off right now.', 'wallet_disabled');
  await assertPayOpen(method);
  const maintenance = await getSetting('maintenance');
  if (maintenance?.enabled && !can(ctx.user, 'settings.manage')) throw new HttpError(503, maintenance.message || 'Payments are paused for maintenance', 'maintenance');
  const provider = paymentProvider();
  if (!provider) throw new HttpError(503, 'Online payments are not switched on yet. Please check back soon.', 'payments_unavailable');
  if (amountMinor < s.min_deposit_minor || amountMinor > s.max_deposit_minor) {
    throw new HttpError(400, `Enter an amount between ${formatGhs(s.min_deposit_minor)} and ${formatGhs(s.max_deposit_minor)}`, 'amount_out_of_range', { amount_minor: `Between ${formatGhs(s.min_deposit_minor)} and ${formatGhs(s.max_deposit_minor)}` });
  }
  const user = ctx.user!;
  let dep: any;
  for (let i = 0; i < 5 && !dep; i++) {
    const reference = `${DEPOSIT_PREFIX}${humanCode(10)}`;
    try {
      dep = await one(`INSERT INTO wallet_deposits (reference, user_id, provider, amount_minor, is_test, client_ip) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [reference, user.id, provider.name, amountMinor, paymentsMode() !== 'live', ctx.ip]);
    } catch (e) { if (!isUniqueViolation(e, 'wallet_deposits_reference_key')) throw e; }
  }
  try {
    const init = await provider.initialize({
      reference: dep.reference, amountMinor, email: user.email,
      callbackUrl: callbackUrl ? `${callbackUrl}&ref=${dep.reference}` : `${config.publicBaseUrl}/account/deposit?ref=${dep.reference}`,
      channels: method ? [method] : undefined,
      metadata: { purpose: 'wallet_deposit', deposit_reference: dep.reference, ...(payFrom ? { momo_network: payFrom.network, momo_number: payFrom.number } : {}), cancel_action: `${config.publicBaseUrl}/account/deposit?ref=${dep.reference}` },
    });
    await q(`UPDATE wallet_deposits SET authorization_url = $2, access_code = $3, updated_at = now() WHERE id = $1`, [dep.id, init.authorizationUrl, init.accessCode]);
    return { reference: dep.reference as string, amountMinor, authorizationUrl: init.authorizationUrl };
  } catch (e) {
    await q(`UPDATE wallet_deposits SET status = 'failed', gateway_response = $2, updated_at = now() WHERE id = $1`, [dep.id, e instanceof Error ? e.message.slice(0, 300) : 'init failed']);
    if (e instanceof PaymentUnavailable) throw new HttpError(502, 'We could not reach the payment provider. Please try again in a moment.', 'payment_init_failed');
    throw e;
  }
}

/**
 * Confirms a top-up with Paystack's API (never trusting the browser or the webhook body) and credits the wallet
 * exactly once, only when Paystack says it succeeded for the full amount in GHS.
 */
export async function confirmDeposit(reference: string, source: 'webhook' | 'verify' | 'reconcile' | 'admin'): Promise<string> {
  const provider = paymentProvider();
  if (!provider) return 'payments_not_configured';
  const dep = await one('SELECT * FROM wallet_deposits WHERE reference = $1', [reference]);
  if (!dep) return 'unknown_reference';
  if (dep.status === 'success') return 'already_credited';
  if (dep.status === 'needs_review') return 'needs_review';

  const v = await provider.verify(reference);
  const outcome = await tx(async (db) => {
    const d = (await one('SELECT * FROM wallet_deposits WHERE id = $1 FOR UPDATE', [dep.id], db))!;
    if (d.status === 'success') return 'already_credited';
    if (v.found && v.status === 'success') {
      const matches = v.amountMinor === Number(d.amount_minor) && (v.currency || '').toUpperCase() === d.currency;
      if (!matches) {
        await db.query(`UPDATE wallet_deposits SET status = 'needs_review', channel = $2, gateway_response = $3, verified_at = now(), updated_at = now() WHERE id = $1`,
          [d.id, v.channel, `Paid ${v.currency} ${v.amountMinor} but expected ${d.currency} ${d.amount_minor}: ${v.gatewayResponse || ''}`.slice(0, 300)]);
        return 'amount_mismatch';
      }
      await db.query(`UPDATE wallet_deposits SET status = 'success', channel = $2, gateway_response = $3, provider_fees_minor = $4, paid_at = COALESCE($5::timestamptz, now()), verified_at = now(), updated_at = now() WHERE id = $1`,
        [d.id, v.channel, v.gatewayResponse, v.feesMinor, v.paidAt]);
      await db.query(`INSERT INTO wallet_ledger (user_id, type, amount_minor, deposit_id, note) VALUES ($1,'deposit',$2,$3,$4) ON CONFLICT (deposit_id) WHERE type = 'deposit' DO NOTHING`,
        [d.user_id, d.amount_minor, d.id, `Top-up ${d.reference}${v.channel ? ` (${v.channel === 'mobile_money' ? 'Mobile Money' : v.channel})` : ''}`]);
      await notify({ userId: d.user_id, type: 'wallet_deposit', title: `Wallet topped up: ${formatGhs(Number(d.amount_minor))}`, body: `${formatGhs(Number(d.amount_minor))} was added to your RICHIE’S DATA CENTER wallet. Reference ${d.reference}.` }, db);
      log.info('wallet deposit credited', { reference: d.reference, source });
      return 'credited';
    }
    const ageMin = (Date.now() - new Date(d.created_at).getTime()) / 60000;
    if (v.found && (v.status === 'failed' || v.status === 'reversed' || (v.status === 'abandoned' && ageMin > 120))) {
      const st = v.status === 'abandoned' ? 'abandoned' : 'failed';
      await db.query(`UPDATE wallet_deposits SET status = $2, gateway_response = $3, verified_at = now(), updated_at = now() WHERE id = $1 AND status = 'initialized'`, [d.id, st, v.gatewayResponse]);
      return 'deposit_' + st;
    }
    if (!v.found && ageMin > 180) {
      await db.query(`UPDATE wallet_deposits SET status = 'abandoned', verified_at = now(), updated_at = now() WHERE id = $1 AND status = 'initialized'`, [d.id]);
      return 'deposit_abandoned';
    }
    await db.query('UPDATE wallet_deposits SET verified_at = now() WHERE id = $1', [d.id]);
    return 'still_pending';
  });
  // A bulk order waiting for this top-up is placed from the wallet now.
  if (outcome === 'credited') await enqueue('deposit_goal', { ref: reference }, { uniqueKey: `goal:${reference}` }).catch(() => {});
  if (outcome === 'credited') await enqueue('bulk_place', { depositReference: reference }, { uniqueKey: `bulk:${reference}` }).catch(() => {});
  if (outcome === 'amount_mismatch') alertAdmins('Wallet top-up amount mismatch', `Top-up ${reference}: Paystack amount differs from what was requested. It was NOT credited. Check it and adjust the wallet by hand if right.`);
  return outcome;
}

/** Open top-ups older than 5 minutes: ask Paystack directly (covers missed or late webhooks). */
export async function reconcileDeposits() {
  const stale = await q(`SELECT reference FROM wallet_deposits WHERE status = 'initialized' AND created_at < now() - interval '5 minutes' AND created_at > now() - interval '3 days'
      AND (verified_at IS NULL OR verified_at < now() - interval '4 minutes') ORDER BY id LIMIT 50`);
  for (const d of stale) { try { await confirmDeposit(d.reference, 'reconcile'); } catch (e) { log.warn('deposit reconcile failed', { ref: d.reference, err: e }); } }
}

// ---------- Customer views ----------
const TX_LABEL: Record<string, string> = { deposit: 'Wallet top-up', purchase: 'Bundle purchase', refund: 'Refund to wallet', adjustment: 'Adjustment by RICHIE’S DATA CENTER', agent_fee: 'Agent fee', reward: 'Reward', reward_reversal: 'Reward taken back', plan: 'Price lock', plan_refund: 'Price lock, unused days', credit: 'Pay later', credit_repay: 'Pay later paid back' };

/** Ledger rows plus top-ups that are still pending or did not go through, newest first. */
export async function walletTransactions(userId: number, limit: number, offset: number) {
  const rows = await q(`SELECT * FROM (
      SELECT 'l' || l.id AS id, l.type, l.amount_minor, 'completed' AS status, l.note, COALESCE(o.reference, so.reference) AS order_reference, d.reference AS deposit_reference, l.created_at
        FROM wallet_ledger l LEFT JOIN orders o ON o.id = l.order_id LEFT JOIN service_orders so ON so.id = l.service_order_id LEFT JOIN wallet_deposits d ON d.id = l.deposit_id WHERE l.user_id = $1
      UNION ALL
      SELECT 'd' || d.id, 'deposit', d.amount_minor, CASE d.status WHEN 'initialized' THEN 'pending' WHEN 'needs_review' THEN 'pending' ELSE 'failed' END, NULL, NULL, d.reference, d.created_at
        FROM wallet_deposits d WHERE d.user_id = $1 AND d.status <> 'success'
    ) t ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3`, [userId, limit, offset]);
  const total = await one<{ n: number }>(`SELECT (SELECT count(*) FROM wallet_ledger WHERE user_id = $1) + (SELECT count(*) FROM wallet_deposits WHERE user_id = $1 AND status <> 'success') AS n`, [userId]);
  return {
    total: Number(total?.n ?? 0),
    transactions: rows.map((r) => ({
      id: r.id, type: r.type, label: r.type === 'reward' && r.note ? r.note : TX_LABEL[r.type] ?? 'Wallet change', amountMinor: Number(r.amount_minor), status: r.status as 'completed' | 'pending' | 'failed',
      orderReference: r.order_reference, depositReference: r.deposit_reference, note: r.type === 'adjustment' ? r.note : null, createdAt: r.created_at,
    })),
  };
}

// ---------- Admin ----------
export async function adminAdjustWallet(ctx: Ctx, userId: number, amountMinor: number, reason: string) {
  if (!Number.isInteger(amountMinor) || amountMinor === 0) throw new HttpError(400, 'Enter an amount other than zero', 'bad_amount');
  return tx(async (db) => {
    const u = await one('SELECT id, role, full_name FROM users WHERE id = $1', [userId], db);
    if (!u) throw notFound('Customer not found');
    const before = await lockWallet(db, userId);
    if (before + amountMinor < 0) throw conflict(`This would take the balance below zero. The balance is ${formatGhs(before)}.`, 'insufficient_balance');
    await db.query(`INSERT INTO wallet_ledger (user_id, type, amount_minor, note, created_by) VALUES ($1,'adjustment',$2,$3,$4)`, [userId, amountMinor, reason, ctx.user!.id]);
    await audit(ctx, 'wallet.adjust', 'user', userId, { balance_minor: before }, { amount_minor: amountMinor, balance_minor: before + amountMinor, reason }, db);
    alertAdmins(amountMinor > 0 ? 'Money added to a wallet by hand' : 'Money taken from a wallet by hand', `${ctx.user!.full_name} ${amountMinor > 0 ? 'added' : 'took'} ${formatGhs(Math.abs(amountMinor))} ${amountMinor > 0 ? 'to' : 'from'} the wallet of ${u.full_name}. Reason: ${reason}. If this was not you or your team, change your password now.`);
    await notify({ userId, type: 'wallet_adjustment', title: `Wallet ${amountMinor > 0 ? 'credited' : 'debited'}: ${formatGhs(Math.abs(amountMinor))}`, body: `${reason} New balance: ${formatGhs(before + amountMinor)}.` }, db);
    return { balanceMinor: before + amountMinor };
  });
}
