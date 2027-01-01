import { one, q } from '../db/pool.js';
import { datasikaNumberCheckDetail, datamartVerifyNumbers } from '../suppliers/adapters.js';
import { getSetting } from './settings.js';
import { activeSupplierId } from './eta.js';

export type NumberStatus = 'verified' | 'not_verified';
export interface NumberCheck { phone: string; status: NumberStatus; source: 'history' | 'supplier'; /** DataSika is still checking this number: try again in a minute or two. */ pending?: boolean; /** DataSika did not answer in time. Its answer is still being fetched and is used on the next check. */ slow?: boolean; /** Still being checked after two minutes: the customer may go on, but the number is NOT called verified. */ letIn?: boolean; /** The supplier was asked and gave no clear answer, so nothing is known. */ noAnswer?: boolean }

/** The one word every page uses for a number. 'unverified' is the network's final no; 'checking' means it has not answered yet; 'new' means nobody could tell us. */
export type NumberState = 'verified' | 'checking' | 'unverified' | 'new';
export const numberState = (c: NumberCheck): NumberState => (c.status === 'verified' ? 'verified' : c.pending ? 'checking' : c.source === 'supplier' ? 'unverified' : 'new');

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
const sikaCache = new Map<string, { at: number; status: NumberStatus; pending?: boolean }>();
/** One question per number at a time. The answer is remembered even when the customer did not wait for it. */
const asking = new Map<string, Promise<{ status: NumberStatus; pending: boolean } | null>>();
function askSika(phone: string) {
  let p = asking.get(phone);
  if (!p) {
    p = datasikaNumberCheckDetail(phone).catch(() => null).then((d) => { if (d) { sikaCache.set(phone, { at: Date.now(), status: d.status, pending: d.pending }); if (d.status === 'not_verified' && !d.pending) void rememberNo(phone); } return d; }).finally(() => asking.delete(phone));
    asking.set(phone, p);
  }
  return p;
}
/** Customers wait at most this long for the number check while typing. */
const CHECK_WAIT_MS = 3_500;
/** Before money is taken we wait longer for the real answer, so a slow reply never lets an unverified number through. */
export const PAY_WAIT_MS = 12_000;
/** Someone who tapped "Check" is waiting for the answer itself, so we give the supplier time to reply. */
export const ASK_WAIT_MS = 10_000;
async function rememberNo(phone: string) {
  await q(`INSERT INTO blocked_numbers (phone, network_code, last_source, blocked, state, refused_at) VALUES ($1,'MTN','check',true,'unverified',now())
      ON CONFLICT (phone, network_code) DO UPDATE SET refused_at = now()`, [phone]).catch(() => {});
}
/**
 * The supplier has already said no to this number and nothing was delivered to it since. An order it refused counts for 7 days
 * (it says itself that verification takes weeks), a no from its number check for 24 hours. The admin can always let a number through
 * with "Always verify this number".
 */
async function saidNo(phone: string) {
  return !!(await one(`SELECT 1 FROM (
      SELECT max(a.started_at) AS at FROM delivery_attempts a JOIN orders o ON o.id = a.order_id WHERE o.recipient_phone = $1 AND o.network_code = 'MTN' AND a.started_at > now() - interval '7 days'
        AND a.error_message ~ '\\[number_not_(verified|eligible)\\]' AND (a.error_message !~* 'still being checked|few minutes' OR a.error_message ~* 'week|month')
      UNION ALL SELECT refused_at FROM blocked_numbers WHERE phone = $1 AND network_code = 'MTN' AND refused_at > now() - interval '24 hours') n
    WHERE n.at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM orders d WHERE d.recipient_phone = $1 AND d.status = 'successful' AND d.delivered_at > n.at) LIMIT 1`, [phone]).catch(() => null));
}
/** When DataSika first said "still checking" for a number. */
const stillChecking = new Map<string, number>();
let sikaOn: { at: number; on: boolean; avail: boolean } | null = null;
/** 'active': DataSika delivers MTN now, so its answer both blocks and verifies. 'helper': DataSika is only asked to confirm a number is fine. */
async function dataSikaMode(): Promise<'active' | 'helper' | null> {
  if (!sikaOn || Date.now() - sikaOn.at >= 15_000) await refreshSika();
  // Mohammed's rule: every MTN number goes through DataSika's verification, whichever supplier delivers it.
  return sikaOn!.avail || sikaOn!.on ? 'active' : null;
}
async function dataSikaOn() { return (await dataSikaMode()) === 'active'; }
async function refreshSika() {
  // Only DataSika's answer is used, and only while DataSika is the supplier switched on for MTN (DataMart's orders are not limited by it).
  const r = await one<{ id: number }>(`SELECT id FROM suppliers WHERE adapter = 'datasika' AND is_enabled`).catch(() => null);
  const active = r ? await activeSupplierId('MTN').catch(() => null) : null;
  sikaOn = { at: Date.now(), on: !!r && active === r.id && !!process.env.DATASIKA_API_KEY, avail: !!r && !!process.env.DATASIKA_API_KEY };
}

/**
 * DataMart's own number check, used while DataMart delivers MTN and DataSika's check is not connected. Numbers asked at the same moment
 * travel together in one question (they allow 10 questions a minute, 100 numbers each). Nothing is ordered or charged.
 */
const DM_PER_MINUTE = 9; const DM_AGAIN_MS = 1_200; const DM_YES_MS = 30 * 60_000, DM_NO_MS = 10 * 60_000, DM_NONE_MS = 60_000;
const dmSeen = new Map<string, { at: number; status: NumberStatus | null }>(); const dmAsking = new Map<string, Promise<NumberStatus | null>>();
let dmQueue: { phone: string; adapter: string; done: (s: NumberStatus | null) => void }[] = []; let dmTimer: NodeJS.Timeout | null = null; let dmSent: number[] = [];
export function clearDatamartNumbers() { dmSeen.clear(); dmSent = []; }
async function dmFlush() {
  dmTimer = null; const adapter = dmQueue[0]?.adapter; if (!adapter) return;
  const now = Date.now(); dmSent = dmSent.filter((t) => now - t < 60_000);
  // Over their limit: nobody is refused because of it, the number is simply shown as not checked.
  if (dmSent.length >= DM_PER_MINUTE) { const all = dmQueue; dmQueue = []; for (const x of all) x.done(null); return; }
  dmSent.push(now); const mine = dmQueue.filter((x) => x.adapter === adapter).slice(0, 100); dmQueue = dmQueue.filter((x) => !mine.includes(x));
  if (dmQueue.length) dmTimer = setTimeout(() => void dmFlush(), 50);
  const got = await datamartVerifyNumbers(adapter, mine.map((x) => x.phone)).catch(() => new Map<string, NumberStatus>());
  // "Check unavailable" often clears in a moment, so the ones without an answer are asked once more.
  const left = mine.filter((x) => !got.has(x.phone.slice(-9)));
  if (left.length && dmSent.filter((t) => Date.now() - t < 60_000).length < DM_PER_MINUTE) {
    await new Promise((r) => setTimeout(r, DM_AGAIN_MS)); dmSent.push(Date.now());
    for (const [k, v] of await datamartVerifyNumbers(adapter, left.map((x) => x.phone)).catch(() => new Map<string, NumberStatus>())) got.set(k, v);
  }
  if (dmSeen.size > 5000) dmSeen.clear();
  for (const x of mine) { const s = got.get(x.phone.slice(-9)) ?? null; /* "No answer" is remembered for a minute too. Otherwise every look starts a new slow question and the customer stays on "Checking" and cannot pay. */ dmSeen.set(x.phone, { at: Date.now(), status: s }); x.done(s); }
}
function askDatamart(phone: string, adapter: string): Promise<NumberStatus | null> {
  const hit = dmSeen.get(phone); if (hit && Date.now() - hit.at < (hit.status === 'verified' ? DM_YES_MS : hit.status ? DM_NO_MS : DM_NONE_MS)) return Promise.resolve(hit.status);
  let p = dmAsking.get(phone);
  if (!p) { p = new Promise<NumberStatus | null>((done) => { dmQueue.push({ phone, adapter, done }); dmTimer ??= setTimeout(() => void dmFlush(), 150); }).finally(() => dmAsking.delete(phone)); dmAsking.set(phone, p); }
  return p;
}
/** The DataMart connection that delivers MTN now, or null. */
async function dmForMtn(): Promise<string | null> {
  const id = await activeSupplierId('MTN').catch(() => null); if (!id) return null;
  const s = await one<{ adapter: string }>(`SELECT adapter FROM suppliers WHERE id = $1 AND is_enabled`, [id]).catch(() => null);
  return s && s.adapter.split(':')[0] === 'datamart' ? s.adapter : null;
}

export async function checkNumber(phone: string, network: string | null = null, waitMs = CHECK_WAIT_MS): Promise<NumberCheck> {
  if (supplierNumberCheck) {
    const s = await supplierNumberCheck(phone, network).catch(() => null);
    if (s) return { phone, status: s, source: 'supplier' };
  }
  const always = await one(`SELECT 1 FROM verified_numbers WHERE phone = $1`, [phone]).catch(() => null);
  if (always) return { phone, status: 'verified', source: 'history' };
  const mode = network === 'MTN' ? await dataSikaMode() : null;
  if (mode && await saidNo(phone)) return { phone, status: 'not_verified', source: 'supplier' };
  const seen = await one(`SELECT 1 FROM orders WHERE recipient_phone = $1 AND status = 'successful' LIMIT 1`, [phone]);
  if (seen) return { phone, status: 'verified', source: 'history' };
  // Not seen here before: ask Data Sika (when it is switched on) whether it can serve this MTN number.
  if (mode) {
    const hit = sikaCache.get(phone);
    const fresh = !!hit && Date.now() - hit.at < (hit.status === 'verified' ? 30 * 60_000 : hit.pending ? 20_000 : 60_000);
    const d = fresh ? { status: hit!.status, pending: !!hit!.pending } : await Promise.race([askSika(phone), new Promise<'slow'>((r) => setTimeout(() => r('slow'), waitMs).unref())]);
    if (d === 'slow') return { phone, status: 'not_verified', source: 'supplier', pending: true, slow: true };
    // Mohammed's rule: if DataSika is STILL checking a number on the second try (at least 2 minutes after the first "still checking"), let the customer in.
    if (d && !fresh) {
      if (d.pending) {
        const first = stillChecking.get(phone);
        if (!first || Date.now() - first > 6 * 3600_000) stillChecking.set(phone, Date.now());
        else if (Date.now() - first >= 2 * 60_000) return { phone, status: 'not_verified', source: 'supplier', pending: true, letIn: true };
      } else stillChecking.delete(phone);
    } else if (d && d.pending && Date.now() - (stillChecking.get(phone) ?? Date.now()) >= 2 * 60_000) return { phone, status: 'not_verified', source: 'supplier', pending: true, letIn: true };
    // While DataMart (or another supplier) delivers, DataSika can only confirm a number is fine. It never blocks or counts against one.
    if (d && (mode === 'active' || d.status === 'verified')) return { phone, status: d.status, source: 'supplier', pending: d.pending };
  }
  const dm = network === 'MTN' && !mode ? await dmForMtn() : null;
  if (dm) {
    const d = await Promise.race([askDatamart(phone, dm), new Promise<'slow'>((r) => setTimeout(() => r('slow'), waitMs).unref())]);
    if (d === 'slow') return { phone, status: 'not_verified', source: 'supplier', pending: true, slow: true };
    return d ? { phone, status: d, source: 'supplier' } : { phone, status: 'not_verified', source: 'history', noAnswer: true };
  }
  return { phone, status: 'not_verified', source: 'history' };
}

/**
 * Registered name for a Mobile Money number ("Registered as Kofi Mensah"), shown to signed-in people on the website only.
 * A lookup is plugged in with setNameLookup (a supplier that offers it, e.g. Data Sika). Paystack can be tried with
 * NAME_LOOKUP=paystack. With none connected the site simply shows the Verified badge. Never throws, cached for 30 minutes.
 */
export type NameLookup = (phone: string, network: string | null) => Promise<string | null>;
let nameLookup: NameLookup | null = null;
export function setNameLookup(fn: NameLookup | null) { nameLookup = fn; nameCache.clear(); }
const nameCache = new Map<string, { name: string | null; at: number }>();

const PAYSTACK_MOMO: Record<string, string> = { MTN: 'MTN', TELECEL: 'VDF', AT: 'ATL' };
const paystackLookup: NameLookup = async (phone, network) => {
  const key = process.env.PAYSTACK_SECRET_KEY;
  const code = network ? PAYSTACK_MOMO[network] : null;
  if (!key || !code) return null;
  const res = await fetch(`https://api.paystack.co/bank/resolve?account_number=${encodeURIComponent(phone)}&bank_code=${code}`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(6000) });
  if (!res.ok) return null;
  const j: any = await res.json();
  return typeof j?.data?.account_name === 'string' ? j.data.account_name : null;
};

export async function registeredName(phone: string, network: string | null): Promise<string | null> {
  const fn = nameLookup ?? (process.env.NAME_LOOKUP === 'paystack' ? paystackLookup : null);
  if (!fn) return null;
  const hit = nameCache.get(phone);
  if (hit && Date.now() - hit.at < 30 * 60_000) return hit.name;
  let name: string | null = null;
  try { name = (await fn(phone, network))?.trim().replace(/\s+/g, ' ').slice(0, 80) || null; } catch { name = null; }
  nameCache.set(phone, { name, at: Date.now() });
  return name;
}

/** True when the supplier itself says the number is not verified (whether or not we block it). */
export const supplierUnverified = (c: NumberCheck) => c.status === 'not_verified' && c.source === 'supplier';

export const UNVERIFIED_PENDING_TEXT = 'We are still verifying this number with the network. This takes a few minutes. You have not been charged. Please try again within 15 minutes.';
export const UNVERIFIED_BLOCK_TEXT = 'This number is not verified. The network does not accept data for it right now, mostly because the SIM is new or was registered again. We cannot take payment for it, so you lose no money. Use another number, or try again later.';
/** True when the supplier says the number is not verified and the owner has not switched the block off (default on). */
export async function numberBlocked(c: NumberCheck): Promise<boolean> {
  if (c.status !== 'not_verified' || c.source !== 'supplier') return false;
  const l: any = await getSetting('limits').catch(() => null);
  // Default: while the supplier is still checking, the customer may place the order. The owner can switch on "stop Checking numbers too".
  if (c.pending) return !c.letIn && l?.block_checking === true && l?.block_unverified !== false;
  return l?.block_unverified !== false;
}

export const TRIAL_MAX_MB = 1024;
/** True when the owner has switched on the 1GB trial for unverified numbers (Settings, off by default). */
export async function trialEnabled(): Promise<boolean> {
  const l: any = await getSetting('limits').catch(() => null);
  return l?.trial_unverified === true && l?.block_unverified !== false;
}
export const TRIAL_WARNING = 'We could not confirm this number yet. You can try 1GB or less. It may not arrive right away. If it cannot be delivered, you get a full refund. Please give a Mobile Money number for the refund and tap Accept.';

/**
 * Keeps a record of a number we could not take payment for (not verified by the supplier), so the admin can see every one.
 * A number typed again within two minutes counts once. Never throws: a failed note must not stop a customer.
 */
export async function recordBlockedNumber(phone: string, network: string | null, source: 'check' | 'checkout' | 'held', storeSlug?: string | null, blocked = true, state: NumberState = 'unverified') {
  try {
    await q(`INSERT INTO blocked_numbers (phone, network_code, last_store_id, last_source, blocked, state)
        VALUES ($1, $2, (SELECT id FROM agents WHERE slug = $3), $4, $5, $6)
        ON CONFLICT (phone, network_code) DO UPDATE SET
          attempts = blocked_numbers.attempts + CASE WHEN blocked_numbers.last_seen < now() - interval '2 minutes' THEN 1 ELSE 0 END,
          last_seen = now(), last_source = EXCLUDED.last_source, blocked = EXCLUDED.blocked, state = EXCLUDED.state, last_store_id = COALESCE(EXCLUDED.last_store_id, blocked_numbers.last_store_id)`,
      [phone, network || 'MTN', storeSlug ? storeSlug.toLowerCase() : null, source, blocked, state]);
  } catch { /* best effort */ }
}
