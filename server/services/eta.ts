import { paymentsMode } from '../config.js';
import { one, q } from '../db/pool.js';
import { supplierDown } from './watch.js';
import { getSetting } from './settings.js';
import { datamartLastDelivery, isAdapterReady, type LastDelivery } from '../suppliers/adapters.js';

export type EtaNetwork = 'MTN' | 'AT' | 'TELECEL';
export interface Eta { network: EtaNetwork; minutes: number; seconds: number; source: 'recent' | 'typical'; sample: number; text: string }

/** At least this many recent deliveries are needed before real times replace the typed estimate. */
export const ETA_MIN_SAMPLE = 5;
const RECENT_WINDOW = 20;
const CACHE_MS = 60_000;
const cache = new Map<string, { at: number; value: Eta }>();

/** The supplier currently handling a network (Suppliers & routing: the network's own pick, else the default), or null if none is set.
 * While that one is switched off, the owner's second supplier for the network, when it is on and connected. */
export async function activeSupplierId(net: string): Promise<number | null> {
  const routing: any = await getSetting('routing').catch(() => null);
  const id = routing?.networks?.[net] ?? routing?.default_supplier_id ?? null;
  if (!id) return null;
  return (await standIn(Number(id), net, routing)) ?? Number(id);
}
/** The second supplier, only when the first one (never the manual one) is switched off and the second is on and connected. */
export async function standIn(firstId: number, net: string, routing: any): Promise<number | null> {
  const id = Number(routing?.backup?.[net] ?? 0); if (!id || id === firstId) return null;
  const rows = await q<{ id: number; adapter: string; is_enabled: boolean }>('SELECT id, adapter, is_enabled FROM suppliers WHERE id = ANY($1)', [[firstId, id]]);
  const first = rows.find((r) => Number(r.id) === firstId); const second = rows.find((r) => Number(r.id) === id);
  return first && first.adapter !== 'manual' && !first.is_enabled && second?.is_enabled && second.adapter !== 'manual' && isAdapterReady(second.adapter) ? id : null;
}
/** Orders that failed, went to review, or were fixed by hand are left out of the speed numbers: one late retry must not make the whole network look slow. */
/** SQL test: the order was delivered by supplier $n (no filter when no supplier is set). */
const BY_SUPPLIER = (n: number) => `($${n}::int IS NULL OR orders.supplier_id = $${n}::int)`;

/**
 * SQL test: a waiting order says something about the network's speed only while newer orders are not getting through.
 * Once two orders paid after it have been delivered, that one order is stuck, not the network (the team still sees it in review).
 */
const NOT_OVERTAKEN = `(SELECT count(*) FROM orders newer WHERE newer.network_code = orders.network_code AND newer.supplier_id IS NOT DISTINCT FROM orders.supplier_id
  AND newer.status = 'successful' AND newer.paid_at > orders.paid_at) < 2`;

/** SQL test: an order waiting because the supplier has a problem with that one number says nothing about how fast the network is. */
const NOT_NUMBER_ISSUE = `NOT EXISTS (SELECT 1 FROM delivery_attempts na WHERE na.order_id = orders.id AND na.status = 'failed' AND na.error_message ~ 'number_(check_unavailable|not_verified|not_eligible)')`;

/**
 * When the order really reached its supplier. An order the supplier refused first and took hours later has waited only since it was taken:
 * counting from payment would make the network look hours slow when it is not.
 */
const SENT_AT = `COALESCE((SELECT max(sa.started_at) FROM delivery_attempts sa WHERE sa.order_id = orders.id AND sa.supplier_id IS NOT DISTINCT FROM orders.supplier_id), orders.paid_at)`;

export function clearEtaCache() { cache.clear(); liveCache.clear(); }

/** "under a minute", "about 5 minutes", "about 1 hour", "about 2 hours 30 minutes" */
export function durationText(seconds: number): string {
  if (seconds < 60) return 'under a minute';
  const mins = Math.max(1, Math.round(seconds / 60));
  if (mins < 60) return `about ${mins} minute${mins === 1 ? '' : 's'}`;
  const h = Math.floor(mins / 60);
  const m = Math.round((mins % 60) / 5) * 5;
  const hours = `${h} hour${h === 1 ? '' : 's'}`;
  return m && m < 60 ? `about ${hours} ${m} minutes` : `about ${hours}`;
}

/**
 * Estimated delivery time for a network, or null when the owner has switched estimates off.
 * With "use real recent times" on, it is the median paid→delivered time of the last 20 delivered orders
 * on that network; with fewer than 5 such orders it falls back to the typed minutes.
 */
export async function estimateDelivery(network: string): Promise<Eta | null> {
  const s = await getSetting('eta');
  if (!s?.enabled) return null;
  const net = network as EtaNetwork;
  const typed = s.minutes?.[net];
  if (!typed) return null;
  const sup = await activeSupplierId(net);
  const key = `${net}:${s.use_recent}:${typed}:${sup ?? 0}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;

  let value: Eta = { network: net, minutes: typed, seconds: typed * 60, source: 'typical', sample: 0, text: `Estimated delivery: ${durationText(typed * 60)}` };
  if (s.use_recent) {
    // While the shop runs on test payments every order is a test order, so count them; in live mode only real orders count.
    const includeTest = paymentsMode() !== 'live';
    const r = await one<{ n: number; median: number | null }>(`SELECT count(*)::int AS n, percentile_cont(0.5) WITHIN GROUP (ORDER BY secs) AS median FROM (
        SELECT extract(epoch FROM delivered_at - paid_at) AS secs FROM orders
        WHERE network_code = $1 AND status = 'successful' AND paid_at IS NOT NULL AND delivered_at >= paid_at AND ($2 OR NOT is_test OR product_snapshot->>'admin_placed' = 'true') AND NOT EXISTS (SELECT 1 FROM order_events ev WHERE ev.order_id = orders.id AND ev.event_type IN ('delivery_failed','review_required','admin_requeued','review_resolved_delivered')) AND delivered_at > now() - interval '24 hours' AND ${BY_SUPPLIER(3)}
        ORDER BY delivered_at DESC LIMIT ${RECENT_WINDOW}) t`, [net, includeTest, sup]);
    if (r && r.n >= ETA_MIN_SAMPLE && r.median !== null) {
      const secs = Math.max(0, Math.round(Number(r.median)));
      value = { network: net, minutes: Math.max(1, Math.ceil(secs / 60)), seconds: secs, source: 'recent', sample: r.n,
        text: secs < 60 ? 'Recent orders arrived in under a minute' : `Recent orders arrived in ${durationText(secs)}` };
    }
  }
  cache.set(key, { at: Date.now(), value });
  return value;
}

export async function estimateAll(): Promise<{ enabled: boolean; networks: Partial<Record<EtaNetwork, Eta>> }> {
  const s = await getSetting('eta');
  if (!s?.enabled) return { enabled: false, networks: {} };
  const networks: Partial<Record<EtaNetwork, Eta>> = {};
  for (const n of ['MTN', 'AT', 'TELECEL'] as EtaNetwork[]) {
    const e = await estimateDelivery(n);
    if (e) networks[n] = e;
  }
  return { enabled: true, networks };
}

// ---------- Live delivery card ----------
/** Headline buckets: "Arriving in under N minutes". Real times are rounded UP to the next bucket. */
const BUCKETS = [5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240, 360, 480, 720, 1440];
export const bucketUp = (minutes: number) => BUCKETS.find((b) => b >= minutes) ?? Math.ceil(minutes / 60) * 60;

export interface LiveDelivery {
  network: EtaNetwork;
  state: 'normal' | 'slow';
  /** Headline: arriving in under this many minutes (normal), or about this many (slow). */
  minutes: number;
  source: 'recent' | 'typical';
  lastOrder: { tookSeconds: number; deliveredAt: string } | null;
  /** The latest two delivered orders (short reference, how long, when), newest first. */
  recent: { ref: string; tookSeconds: number; deliveredAt: string }[];
  /** The newest order still being delivered right now. */
  /** The supplier's own latest delivery, shown (and named as theirs) only while we have no fresh delivery of our own. */
  supplier?: LastDelivery | null;
  inFlight: { ref: string; since: string } | null;
  checkedAt: string;
  /** Which supplier's way of showing times the card follows. */
  style: 'datasika' | 'datamart';
  held: number;
  /** The supplier of this network does not answer right now. */
  down: boolean;
}

/**
 * How long each bundle size really takes: the middle half of its last 20 deliveries by the supplier in use, in the past 7 days.
 * Fewer than 5 deliveries: nothing is claimed, and the network's own time is shown instead.
 */
export async function bundleTimes(): Promise<Record<string, { lo: number; hi: number }>> {
  const out: Record<string, { lo: number; hi: number }> = {};
  if (!(await getSetting('eta'))?.use_recent) return out;
  for (const net of ['MTN', 'AT', 'TELECEL']) {
    const sup = await activeSupplierId(net);
    const rows = await q<any>(`SELECT mb, count(*)::int AS n, percentile_cont(0.25) WITHIN GROUP (ORDER BY secs) AS lo, percentile_cont(0.75) WITHIN GROUP (ORDER BY secs) AS hi FROM (
        SELECT (product_snapshot->>'data_mb')::int AS mb, extract(epoch FROM delivered_at - paid_at) AS secs, row_number() OVER (PARTITION BY product_snapshot->>'data_mb' ORDER BY delivered_at DESC) AS k
        FROM orders WHERE network_code = $1 AND kind = 'data' AND status = 'successful' AND delivered_at > now() - interval '7 days' AND paid_at IS NOT NULL AND delivered_at >= paid_at AND ($3 OR NOT is_test) AND ${BY_SUPPLIER(2)}) t
      WHERE k <= 20 GROUP BY mb HAVING count(*) >= ${ETA_MIN_SAMPLE}`, [net, sup, paymentsMode() !== 'live']);
    for (const r of rows) if (r.mb) out[`${net}:${r.mb}`] = { lo: Math.max(1, Math.floor(Number(r.lo) / 60)), hi: Math.max(1, Math.ceil(Number(r.hi) / 60)) };
  }
  return out;
}
const liveCache = new Map<string, { at: number; value: LiveDelivery }>();
export function clearLiveCache() { liveCache.clear(); }

/**
 * What the delivery card shows for a network. Normal: the median time of recent deliveries (last 20 in the past
 * 24 hours, at least 3), rounded up, or the owner's typed minutes. Slow: the last 2 hours run well above the typed
 * time (more than double and 15+ minutes over), 5+ paid orders are waiting on that network, or 2+ paid orders have waited far longer than usual without being delivered.
 */
const theirs = new Map<string, { at: number; busy: boolean; value: LastDelivery | null }>();
const THEIRS_MAX_AGE = 24 * 3600_000;
/** Kept for a minute and refreshed in the background, so a slow supplier never holds up a page. The first caller waits at most 2 seconds. */
export async function supplierLast(adapter: string, read: (a: string) => Promise<LastDelivery | null> = datamartLastDelivery): Promise<LastDelivery | null> {
  const c = theirs.get(adapter) ?? { at: 0, busy: false, value: null }; theirs.set(adapter, c);
  if (!c.busy && Date.now() - c.at > 60_000) {
    c.busy = true; const job = read(adapter).then((v) => { c.value = v; }).catch(() => { /* the last answer stays until it is too old */ }).finally(() => { c.at = Date.now(); c.busy = false; });
    if (!c.at) await Promise.race([job, new Promise((r) => setTimeout(r, 2000))]);
  }
  return c.value && Date.now() - new Date(c.value.deliveredAt).getTime() < THEIRS_MAX_AGE ? c.value : null;
}

export async function liveDelivery(network: string): Promise<LiveDelivery | null> {
  const s = await getSetting('eta');
  if (!s?.enabled) return null;
  const net = network as EtaNetwork;
  const typed = s.minutes?.[net];
  if (!typed) return null;
  const sup = await activeSupplierId(net);
  const hit = liveCache.get(`${net}:${sup ?? 0}`);
  if (hit && Date.now() - hit.at < 30_000) return hit.value;
  const includeTest = paymentsMode() !== 'live';
  const supRow = sup ? await one<{ adapter: string }>('SELECT adapter FROM suppliers WHERE id = $1', [sup]) : null;
  const supStyle: 'datasika' | 'datamart' = String(supRow?.adapter ?? '').startsWith('datamart') ? 'datamart' : 'datasika';
  const stats = (window: string) => one<{ n: number; median: number | null; n2: number; median2: number | null; last_secs: number | null; last_at: Date | null; held: number; waiting: number; wait_median: number | null; recent: { secs: number; at: string; ref: string }[] | null; flight_ref: string | null; flight_at: Date | null }>(`
    WITH d AS (SELECT extract(epoch FROM delivered_at - paid_at) AS secs, delivered_at, reference AS ref FROM orders
               WHERE network_code = $1 AND status = 'successful' AND paid_at IS NOT NULL AND delivered_at >= paid_at AND ($2 OR NOT is_test OR product_snapshot->>'admin_placed' = 'true') AND NOT EXISTS (SELECT 1 FROM order_events ev WHERE ev.order_id = orders.id AND ev.event_type IN ('delivery_failed','review_required','admin_requeued','review_resolved_delivered'))
                 AND delivered_at > now() - interval '${window}' AND ${BY_SUPPLIER(3)} ORDER BY delivered_at DESC LIMIT 10)
    SELECT (SELECT count(*)::int FROM d) AS n,
           (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY secs) FROM d) AS median,
           (SELECT count(*)::int FROM d WHERE delivered_at > now() - interval '2 hours') AS n2,
           (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY secs) FROM d WHERE delivered_at > now() - interval '2 hours') AS median2,
           (SELECT secs FROM d ORDER BY delivered_at DESC LIMIT 1) AS last_secs,
           (SELECT delivered_at FROM d ORDER BY delivered_at DESC LIMIT 1) AS last_at,
           (SELECT COALESCE(json_agg(x), '[]'::json) FROM (SELECT secs, delivered_at AS at, right(ref, 4) AS ref FROM d ORDER BY delivered_at DESC LIMIT 2) x) AS recent,
           (SELECT right(reference, 4) FROM orders WHERE network_code = $1 AND status = 'processing' AND paid_at > now() - interval '3 hours' AND ($2 OR NOT is_test OR product_snapshot->>'admin_placed' = 'true') AND ${BY_SUPPLIER(3)} ORDER BY paid_at DESC LIMIT 1) AS flight_ref,
           (SELECT paid_at FROM orders WHERE network_code = $1 AND status = 'processing' AND paid_at > now() - interval '3 hours' AND ($2 OR NOT is_test OR product_snapshot->>'admin_placed' = 'true') AND ${BY_SUPPLIER(3)} ORDER BY paid_at DESC LIMIT 1) AS flight_at,
           (SELECT count(*)::int FROM orders WHERE network_code = $1 AND status IN ('processing','needs_review') AND ${SENT_AT} < now() - make_interval(mins => $4::int) AND paid_at > now() - interval '6 hours' AND ($2 OR NOT is_test OR product_snapshot->>'admin_placed' = 'true') AND ${BY_SUPPLIER(3)} AND ${NOT_OVERTAKEN} AND ${NOT_NUMBER_ISSUE}) AS waiting,
           (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM now() - ${SENT_AT})) FROM orders WHERE network_code = $1 AND status IN ('processing','needs_review') AND ${SENT_AT} < now() - make_interval(mins => $4::int) AND paid_at > now() - interval '6 hours' AND ($2 OR NOT is_test OR product_snapshot->>'admin_placed' = 'true') AND ${BY_SUPPLIER(3)} AND ${NOT_OVERTAKEN} AND ${NOT_NUMBER_ISSUE}) AS wait_median,
           (SELECT count(*)::int FROM orders WHERE network_code = $1 AND status IN ('queued','needs_review') AND paid_at > now() - interval '6 hours' AND ($2 OR NOT is_test OR product_snapshot->>'admin_placed' = 'true') AND ${NOT_NUMBER_ISSUE}) AS held`,
    [net, includeTest, sup, Math.max(30, typed * 2)]);
  // Only fresh orders from the supplier that is switched on. Old ones (yesterday, hours ago) are never shown: with none, the card shows just the headline.
  const r = await stats('3 hours');
  const useRecent = s.use_recent && r && r.n >= 3 && r.median !== null; // one odd late order must not set the headline
  const medMin = useRecent ? Math.max(1, Math.ceil(Number(r!.median) / 60)) : typed;
  const recentMin = r && r.n2 >= 3 && r.median2 !== null ? Math.ceil(Number(r.median2) / 60) : null;
  const slowByTime = recentMin !== null && recentMin > typed * 2 && recentMin - typed >= 15;
  const slowByQueue = (r?.held ?? 0) >= 5;
  // Orders still waiting long after payment count too: finished orders alone hide a network that has stopped delivering.
  // Two or more waiting, or even one when nothing at all has been delivered in the last 2 hours (the typed time must not be shown as if it were real).
  const slowByWait = ((r?.waiting ?? 0) >= 2 || ((r?.waiting ?? 0) >= 1 && (r?.n2 ?? 0) === 0)) && r?.wait_median != null;
  const waitMin = slowByWait ? Math.ceil(Number(r!.wait_median) / 60) : 0;
  const slow = slowByTime || slowByQueue || slowByWait;
  // Nothing of our own to measure yet: DataMart's live tracker (its MTN line) says how long the last order there really took.
  const theirLast = net === 'MTN' && supStyle === 'datamart' && !r?.last_at ? await supplierLast(String(supRow!.adapter)) : null;
  const theirMin = theirLast ? Math.max(1, Math.ceil(theirLast.tookSeconds / 60)) : null; const theirSlow = theirMin !== null && theirMin > typed * 2 && theirMin - typed >= 15;
  const slowMin = Math.max(recentMin ?? 0, slowByQueue ? Math.max(typed * 2, 30) : 0, waitMin, theirSlow ? theirMin! : 0, typed);
  const value: LiveDelivery = {
    network: net, state: slow || theirSlow ? 'slow' : 'normal',
    minutes: slow || theirSlow ? Math.ceil(slowMin / 5) * 5 : bucketUp(Math.max(medMin, 10)), source: useRecent ? 'recent' : 'typical',
    lastOrder: r?.last_at ? { tookSeconds: Math.max(0, Math.round(Number(r.last_secs))), deliveredAt: new Date(r.last_at).toISOString() } : null,
    supplier: theirLast,
    held: r?.held ?? 0, down: !!sup && supplierDown(sup),
    recent: (r?.recent ?? []).map((x) => ({ ref: x.ref, tookSeconds: Math.max(0, Math.round(Number(x.secs))), deliveredAt: new Date(x.at).toISOString() })),
    inFlight: r?.flight_ref && r.flight_at ? { ref: r.flight_ref, since: new Date(r.flight_at).toISOString() } : null,
    checkedAt: new Date().toISOString(),
    style: supStyle,
  };
  liveCache.set(`${net}:${sup ?? 0}`, { at: Date.now(), value });
  return value;
}
