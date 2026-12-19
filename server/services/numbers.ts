import { one } from '../db/pool.js';

export type NumberStatus = 'verified' | 'not_verified';
export interface NumberCheck { phone: string; status: NumberStatus; source: 'history' | 'supplier' }

/**
 * Optional supplier number check (e.g. a supplier API that says whether a number is registered for data).
 * Not connected yet: when a supplier offers one, implement it here and return its answer, or null to fall
 * back to our own delivery history. It must be fast (it runs while the customer types) and must never throw.
 */
export type SupplierNumberCheck = (phone: string, network: string | null) => Promise<NumberStatus | null>;
let supplierNumberCheck: SupplierNumberCheck | null = null;
export function setSupplierNumberCheck(fn: SupplierNumberCheck | null) { supplierNumberCheck = fn; }

/**
 * Checks a recipient number before payment. "Verified" means this site has delivered to the number at least
 * once before, so the network already knows it. A number we have never delivered to is "not verified": its first
 * delivery can take longer because the network may register it first. Payment is allowed either way.
 */
export async function checkNumber(phone: string, network: string | null = null): Promise<NumberCheck> {
  if (supplierNumberCheck) {
    const s = await supplierNumberCheck(phone, network).catch(() => null);
    if (s) return { phone, status: s, source: 'supplier' };
  }
  const seen = await one(`SELECT 1 FROM orders WHERE recipient_phone = $1 AND status = 'successful' LIMIT 1`, [phone]);
  return { phone, status: seen ? 'verified' : 'not_verified', source: 'history' };
}
