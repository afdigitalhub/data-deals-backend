// What customers see. Once an order is paid, customers only ever see four delivery words:
// Sending, Reviewing, Delivered, Failed. Admins keep the full internal statuses.

export type CustomerStatus = 'pending_payment' | 'payment_failed' | 'expired' | 'sending' | 'registering' | 'delivered' | 'failed';

export const CUSTOMER_STATUS_LABEL: Record<CustomerStatus, string> = {
  pending_payment: 'Awaiting payment', payment_failed: 'Payment failed', expired: 'Not paid',
  sending: 'Sending', registering: 'Reviewing', delivered: 'Delivered', failed: 'Failed',
};

const MAP: Record<string, CustomerStatus> = {
  pending_payment: 'pending_payment', payment_failed: 'payment_failed', expired: 'expired',
  paid: 'sending', queued: 'sending', processing: 'sending',
  // Held, first-time or unverified numbers: the network may be registering the number before the bundle lands.
  needs_review: 'registering',
  successful: 'delivered',
  failed: 'failed', refund_pending: 'failed', refunded: 'failed',
};

/** An undelivered order whose money is going back: either we still need details from the customer (transaction ID, and a Mobile Money number when refunds are paid by hand), or the refund is being sent. */
export type RefundState = 'number' | 'waiting' | 'wallet' | null;
export const REFUND_LABEL = { number: 'Refund: send your details', waiting: 'Refund coming', wallet: 'Refund to wallet' } as const;

/** Maps an internal order status to the word a customer sees. Unknown statuses fall back to "sending" (never leak internals). */
export function customerStatus(internal: string, refund: RefundState = null, free = false): { status: CustomerStatus; label: string; refundNote: string | null } {
  const status = MAP[internal] ?? 'sending';
  const refundNote = free && ['refunded', 'refund_pending'].includes(internal) ? 'Closed' : internal === 'refunded' ? 'Refunded' : internal === 'refund_pending' ? 'Refund on the way' : null;
  if (internal === 'failed' && refund) return { status, label: REFUND_LABEL[refund], refundNote };
  // Failed but not refunded yet: customers see "Pending" (payment is safe, we are sending it another way). Once the money goes back they read exactly that.
  return { status, label: refundNote ? refundNote : internal === 'failed' ? 'Pending' : CUSTOMER_STATUS_LABEL[status], refundNote };
}

/** Turns an order's internal status history into the customer's timeline: same words collapsed, internal hops hidden. */
export function customerTimeline(events: { to_status: string; created_at: Date | string }[]) {
  const out: { status: CustomerStatus; label: string; at: Date | string }[] = [];
  for (const e of events) {
    const c = customerStatus(e.to_status);
    if (out.length && out[out.length - 1].label === c.label) continue;
    out.push({ status: c.status, label: c.label, at: e.created_at });
  }
  return out;
}
