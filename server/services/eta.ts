import { paymentsMode } from '../config.js';
import { one } from '../db/pool.js';
import { getSetting } from './settings.js';

export type EtaNetwork = 'MTN' | 'AT' | 'TELECEL';
export interface Eta { network: EtaNetwork; minutes: number; seconds: number; source: 'recent' | 'typical'; sample: number; text: string }

/** At least this many recent deliveries are needed before real times replace the typed estimate. */
export const ETA_MIN_SAMPLE = 5;
const RECENT_WINDOW = 20;
const CACHE_MS = 60_000;
const cache = new Map<string, { at: number; value: Eta }>();

export function clearEtaCache() { cache.clear(); }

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
  const key = `${net}:${s.use_recent}:${typed}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;

  let value: Eta = { network: net, minutes: typed, seconds: typed * 60, source: 'typical', sample: 0, text: `Estimated delivery: ${durationText(typed * 60)}` };
  if (s.use_recent) {
    // While the shop runs on test payments every order is a test order, so count them; in live mode only real orders count.
    const includeTest = paymentsMode() !== 'live';
    const r = await one<{ n: number; median: number | null }>(`SELECT count(*)::int AS n, percentile_cont(0.5) WITHIN GROUP (ORDER BY secs) AS median FROM (
        SELECT extract(epoch FROM delivered_at - paid_at) AS secs FROM orders
        WHERE network_code = $1 AND status = 'successful' AND paid_at IS NOT NULL AND delivered_at >= paid_at AND ($2 OR NOT is_test)
        ORDER BY delivered_at DESC LIMIT ${RECENT_WINDOW}) t`, [net, includeTest]);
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
