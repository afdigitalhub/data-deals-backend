import { paymentsMode } from '../config.js';
import { one } from '../db/pool.js';
import { getSetting } from './settings.js';

export type EtaNetwork = 'MTN' | 'AT' | 'TELECEL';
export interface Eta { network: EtaNetwork; minutes: number; seconds: number; source: 'recent' | 'typical'; sample: number; text: string }

/** At least this many recent deliveries are needed before real times replace the typed estimate. */
export const ETA_MIN_SAMPLE = 5;
/** Only the newest orders count, so yesterday's slow night does not frighten today's customers. */
const RECENT_WINDOW = 5;
const CACHE_MS = 60_000;
const cache = new Map<string, { at: number; value: Eta }>();

/** The supplier currently handling a network (Suppliers & routing: the network's own pick, else the default), or null if none is set. */
export async function activeSupplierId(net: string): Promise<number | null> {
  const routing: any = await getSetting('routing').catch(() => null);
  const id = routing?.networks?.[net] ?? routing?.default_supplier_id ?? null;
  return id ? Number(id) : null;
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
 * With "use real recent times" on, it is the median paid→delivered time of the 5 newest orders that were delivered
 * on that network (or the tracker's longer time while the network is slow); with fewer than 5 such orders it falls back to the typed minutes.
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
        ORDER BY paid_at DESC LIMIT ${RECENT_WINDOW}) t`, [net, includeTest, sup]);
    if (r && r.n >= ETA_MIN_SAMPLE && r.median !== null) {
      const secs = Math.max(0, Math.round(Number(r.median)));
      value = { network: net, minutes: Math.max(1, Math.ceil(secs / 60)), seconds: secs, source: 'recent', sample: r.n,
        text: secs < 60 ? 'Recent orders arrived in under a minute' : `Recent orders arrived in ${durationText(secs)}` };
    }
    // Finished orders alone hide a network that has just slowed down. When the tracker says slow (orders are waiting), the longer time is shown.
    const live = await liveDelivery(net);
    if (live?.state === 'slow' && live.minutes * 60 > value.seconds) value = { network: net, minutes: live.minutes, seconds: live.minutes * 60, source: 'recent', sample: r?.n ?? 0, text: `Estimated delivery: ${durationText(live.minutes * 60)}` };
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
  inFlight: { ref: string; since: string } | null;
  checkedAt: string;
  /** Which supplier's way of showing times the card follows. */
  style: 'datasika' | 'datamart';
  held: number;
}
/** Two paid orders waiting longer than this (or the owner's typed time, if longer), with nothing newer getting through, means the network slowed down: the tracker must stop showing the last fast delivery. */
const WAIT_ALARM_MIN = 15;
const liveCache = new Map<string, { at: number; value: LiveDelivery }>();
export function clearLiveCache() { liveCache.clear(); }

/**
 * What the delivery card shows for a network. Normal: the median time of the 5 newest orders delivered in the past
 * 3 hours (at least 3; by when they were paid, so an old order that finally arrives does not count as today's speed), rounded up, or the owner's typed minutes. Slow: the last 2 hours run well above the typed
 * time (more than double and 15+ minutes over), 5+ paid orders are waiting on that network, or 2+ paid orders have waited far longer than usual without being delivered.
 */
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
    WITH d AS (SELECT extract(epoch FROM delivered_at - paid_at) AS secs, delivered_at, paid_at, reference AS ref FROM orders
               WHERE network_code = $1 AND status = 'successful' AND paid_at IS NOT NULL AND delivered_at >= paid_at AND ($2 OR NOT is_test OR product_snapshot->>'admin_placed' = 'true') AND NOT EXISTS (SELECT 1 FROM order_events ev WHERE ev.order_id = orders.id AND ev.event_type IN ('delivery_failed','review_required','admin_requeued','review_resolved_delivered'))
                 AND delivered_at > now() - interval '${window}' AND ${BY_SUPPLIER(3)} ORDER BY paid_at DESC LIMIT 5)
    SELECT (SELECT count(*)::int FROM d) AS n,
           (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY secs) FROM d) AS median,
           (SELECT count(*)::int FROM d WHERE delivered_at > now() - interval '2 hours') AS n2,
           (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY secs) FROM d WHERE delivered_at > now() - interval '2 hours') AS median2,
           (SELECT secs FROM d ORDER BY paid_at DESC LIMIT 1) AS last_secs,
           (SELECT delivered_at FROM d ORDER BY paid_at DESC LIMIT 1) AS last_at,
           (SELECT COALESCE(json_agg(x), '[]'::json) FROM (SELECT secs, delivered_at AS at, right(ref, 4) AS ref FROM d ORDER BY paid_at DESC LIMIT 2) x) AS recent,
           (SELECT right(reference, 4) FROM orders WHERE network_code = $1 AND status = 'processing' AND paid_at > now() - interval '3 hours' AND ($2 OR NOT is_test OR product_snapshot->>'admin_placed' = 'true') AND ${BY_SUPPLIER(3)} ORDER BY paid_at DESC LIMIT 1) AS flight_ref,
           (SELECT paid_at FROM orders WHERE network_code = $1 AND status = 'processing' AND paid_at > now() - interval '3 hours' AND ($2 OR NOT is_test OR product_snapshot->>'admin_placed' = 'true') AND ${BY_SUPPLIER(3)} ORDER BY paid_at DESC LIMIT 1) AS flight_at,
           (SELECT count(*)::int FROM orders WHERE network_code = $1 AND status IN ('processing','needs_review') AND ${SENT_AT} < now() - make_interval(mins => $4::int) AND paid_at > now() - interval '6 hours' AND ($2 OR NOT is_test OR product_snapshot->>'admin_placed' = 'true') AND ${BY_SUPPLIER(3)} AND ${NOT_OVERTAKEN} AND ${NOT_NUMBER_ISSUE}) AS waiting,
           (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM now() - ${SENT_AT})) FROM orders WHERE network_code = $1 AND status IN ('processing','needs_review') AND ${SENT_AT} < now() - make_interval(mins => $4::int) AND paid_at > now() - interval '6 hours' AND ($2 OR NOT is_test OR product_snapshot->>'admin_placed' = 'true') AND ${BY_SUPPLIER(3)} AND ${NOT_OVERTAKEN} AND ${NOT_NUMBER_ISSUE}) AS wait_median,
           (SELECT count(*)::int FROM orders WHERE network_code = $1 AND status IN ('queued','needs_review') AND paid_at > now() - interval '6 hours' AND ($2 OR NOT is_test OR product_snapshot->>'admin_placed' = 'true') AND ${NOT_NUMBER_ISSUE}) AS held`,
    [net, includeTest, sup, Math.max(WAIT_ALARM_MIN, typed)]);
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
  const slowMin = Math.max(recentMin ?? 0, slowByQueue ? Math.max(typed * 2, 30) : 0, waitMin, typed);
  const value: LiveDelivery = {
    network: net, state: slow ? 'slow' : 'normal',
    minutes: slow ? Math.ceil(slowMin / 5) * 5 : bucketUp(Math.max(medMin, 10)), source: useRecent ? 'recent' : 'typical',
    lastOrder: r?.last_at ? { tookSeconds: Math.max(0, Math.round(Number(r.last_secs))), deliveredAt: new Date(r.last_at).toISOString() } : null,
    held: r?.held ?? 0,
    recent: (r?.recent ?? []).map((x) => ({ ref: x.ref, tookSeconds: Math.max(0, Math.round(Number(x.secs))), deliveredAt: new Date(x.at).toISOString() })),
    inFlight: r?.flight_ref && r.flight_at ? { ref: r.flight_ref, since: new Date(r.flight_at).toISOString() } : null,
    checkedAt: new Date().toISOString(),
    style: supStyle,
  };
  liveCache.set(`${net}:${sup ?? 0}`, { at: Date.now(), value });
  return value;
}
