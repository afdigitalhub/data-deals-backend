// One day in full, for the owner: sales, orders, costs, profit, people and best sellers. Every figure is counted from the real records.
import { one, q } from '../db/pool.js';
import { paymentsMode } from '../config.js';
import { bonusOn } from './bonus.js';
import { businessRecord } from './records.js';

export async function daySummary(dayIso?: string | null) {
  const r = await businessRecord('day', dayIso); const p = [r.day, paymentsMode() !== 'live'];
  const D = (c: string) => `${c} >= $1::date AND ${c} < $1::date + 1`; const PAID = `status NOT IN ('pending_payment','payment_failed','expired')`;
  const who = `COALESCE(user_id::text, contact_phone, recipient_phone)`;
  const x = (await one<any>(`SELECT
      (SELECT count(*) FROM refunds f JOIN orders o ON o.id = f.order_id WHERE f.status = 'processed' AND ${D('COALESCE(f.processed_at, f.created_at)')} AND ($2 OR NOT o.is_test))::int AS refunds_n,
      (SELECT COALESCE(sum(f.amount_minor), 0) FROM refunds f JOIN orders o ON o.id = f.order_id WHERE f.status = 'processed' AND ${D('COALESCE(f.processed_at, f.created_at)')} AND ($2 OR NOT o.is_test))::bigint AS refunds_m,
      (SELECT count(*) FROM users WHERE role = 'customer' AND ${D('created_at')})::int AS new_n,
      (SELECT count(*) FROM (SELECT DISTINCT ${who} AS w FROM orders WHERE ${D('paid_at')} AND ${PAID} AND ($2 OR NOT is_test)) t)::int AS buyers,
      (SELECT count(*) FROM (SELECT DISTINCT ${who} AS w FROM orders WHERE ${D('paid_at')} AND ${PAID} AND ($2 OR NOT is_test)) t WHERE EXISTS (SELECT 1 FROM orders e WHERE COALESCE(e.user_id::text, e.contact_phone, e.recipient_phone) = t.w AND e.paid_at < $1::date AND e.${PAID} AND ($2 OR NOT e.is_test)))::int AS returning_n,
      (SELECT COALESCE(-sum(amount_minor), 0) FROM bonus_ledger WHERE type IN ('reward','give_back') AND ${D('created_at')})::bigint AS bonus_wallet,
      (SELECT COALESCE(sum(amount_minor), 0) FROM wallet_ledger WHERE type = 'reward' AND (reward_ref LIKE 'refc:%' OR reward_ref LIKE 'refjoin:%') AND ${D('created_at')})::bigint AS bonus_paid,
      (SELECT count(*) FROM wallet_deposits WHERE status = 'success' AND ${D('paid_at')} AND ($2 OR NOT is_test))::int AS dep_n, (SELECT COALESCE(sum(amount_minor), 0) FROM wallet_deposits WHERE status = 'success' AND ${D('paid_at')} AND ($2 OR NOT is_test))::bigint AS dep_m,
      (SELECT COALESCE(sum(amount_minor), 0) FROM credit_ledger WHERE created_at < $1::date + 1)::bigint AS owed, (SELECT COALESCE(sum(amount_minor), 0) FROM credit_ledger WHERE type = 'use' AND ${D('created_at')})::bigint AS on_credit,
      (SELECT count(*) FROM schedule_runs WHERE result = 'sent' AND ${D('at')})::int AS sched_n, (SELECT count(*) FROM schedule_runs WHERE result = 'missed' AND ${D('at')})::int AS sched_missed,
      (SELECT count(*) FROM agent_withdrawals WHERE status = 'paid' AND ${D('processed_at')})::int AS wd_n, (SELECT COALESCE(sum(amount_minor - COALESCE(fee_minor, 0)), 0) FROM agent_withdrawals WHERE status = 'paid' AND ${D('processed_at')})::bigint AS wd_m`, p))!;
  const top = async (by: string) => (await q<any>(`SELECT ${by} AS name, count(*)::int AS n, sum(total_minor)::bigint AS m FROM orders WHERE ${D('paid_at')} AND ${PAID} AND kind = 'data' AND free_code_id IS NULL AND ($2 OR NOT is_test) GROUP BY 1 ORDER BY 2 DESC, 3 DESC LIMIT 1`, p))[0];
  const [net, bundle] = [await top('network_code'), await top(`network_code || ' ' || (product_snapshot->>'name')`)];
  return {
    day: r.day, orders: r.orders, salesMinor: r.salesMinor, delivered: r.delivered, deliveredMinor: r.deliveredMinor, failed: r.failed, failedMinor: r.failedMinor, pending: r.onWay + r.review + r.hold, pendingMinor: r.onWayMinor + r.reviewMinor + r.holdMinor,
    refunds: x.refunds_n, refundsMinor: Number(x.refunds_m), doneSalesMinor: r.doneSalesMinor, costMinor: r.costMinor, noCost: r.noCost, grossMinor: r.doneSalesMinor - r.costMinor, feesMinor: r.feesMinor, agentsMinor: r.agentsMinor + r.subAgentsMinor, joinFeesMinor: r.joinFeesMinor, rewardsMinor: r.rewardsMinor, coveredMinor: r.coveredMinor, plansMinor: r.plansMinor, lostMinor: r.lostMinor, owedMinor: Number(x.owed), onCreditMinor: Number(x.on_credit), netMinor: r.profitMinor,
    newCustomers: x.new_n, buyers: x.buyers, returning: x.returning_n, bonusMinor: (await bonusOn()) ? Number(x.bonus_wallet) : Number(x.bonus_paid), depositsN: x.dep_n, depositsMinor: Number(x.dep_m), scheduled: x.sched_n, scheduledMissed: x.sched_missed, withdrawalsN: x.wd_n, withdrawalsMinor: Number(x.wd_m),
    topNetwork: net ? { name: net.name, n: net.n, minor: Number(net.m) } : null, topBundle: bundle ? { name: bundle.name, n: bundle.n, minor: Number(bundle.m) } : null,
  };
}
export type DaySummary = Awaited<ReturnType<typeof daySummary>>;
const ghs = (m: number) => `${m < 0 ? '-' : ''}GHS ${(Math.abs(m) / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** The same summary in plain words, for the inbox and email. */
export function summaryText(s: DaySummary): string {
  return ['SALES', `Total sales: ${ghs(s.salesMinor)} (${s.orders} orders)`, `Delivered: ${s.delivered}`, `Failed: ${s.failed}`, `Pending: ${s.pending}`, `Refunded: ${s.refunds} (${ghs(s.refundsMinor)})`, `Scheduled orders sent: ${s.scheduled}${s.scheduledMissed ? `, missed: ${s.scheduledMissed}` : ''}`, '',
    'PROFIT', `Delivered sales: ${ghs(s.doneSalesMinor)}`, `Supplier cost: ${ghs(s.costMinor)}`, `Gross profit: ${ghs(s.grossMinor)}`, `Paystack charges: ${ghs(s.feesMinor)}`, `Net profit: ${ghs(s.netMinor)}`, ...(s.noCost ? [`${s.noCost} delivered order${s.noCost === 1 ? ' has' : 's have'} no supplier cost yet, so the profit may be a little high.`] : []), '',
    'CUSTOMERS', `New accounts: ${s.newCustomers}`, `Bought today: ${s.buyers}, returning: ${s.returning}`, `Referral bonuses given: ${ghs(s.bonusMinor)}`, `Wallet deposits: ${ghs(s.depositsMinor)}`, `Withdrawals paid: ${ghs(s.withdrawalsMinor)}`, ...(s.owedMinor || s.onCreditMinor ? [`Pay later: ${ghs(s.onCreditMinor)} sold today, ${ghs(s.owedMinor)} owed in all`] : []), '',
    'BEST SELLERS', `Network: ${s.topNetwork ? `${s.topNetwork.name} (${s.topNetwork.n} orders)` : 'none yet'}`, `Bundle: ${s.topBundle ? `${s.topBundle.name} (${s.topBundle.n} orders)` : 'none yet'}`].join('\n');
}
