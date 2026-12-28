import { useEffect, useState } from 'react';
import { get, post } from './api';

export interface Eta { minutes: number; text: string; source: 'recent' | 'typical' }
export interface EtaInfo { enabled: boolean; networks: Record<string, Eta> }

let etaPromise: Promise<EtaInfo> | null = null;
let etaAt = 0;

/** Estimated delivery per network, fetched once a minute at most. Null while loading or when switched off. */
export function useEta(): EtaInfo | null {
  const [eta, setEta] = useState<EtaInfo | null>(null);
  useEffect(() => {
    if (!etaPromise || Date.now() - etaAt > 60_000) {
      etaAt = Date.now();
      etaPromise = get<EtaInfo>('/api/public/eta').catch(() => ({ enabled: false, networks: {} }));
    }
    let off = false;
    etaPromise.then((e) => { if (!off) setEta(e); });
    return () => { off = true; };
  }, []);
  return eta;
}

export type NumberStatus = 'verified' | 'not_verified';

/** Server check of a recipient number before payment: verified (delivered to before) or not verified. */
export function useNumberCheck(phone: string | null, network?: string | null, delayMs = 300): { phone: string; status: NumberStatus; name?: string; state?: 'verified' | 'checking' | 'unverified' | 'new'; blocked?: boolean; pending?: boolean; trial?: boolean } | null {
  const [res, setRes] = useState<{ phone: string; status: NumberStatus; name?: string; state?: 'verified' | 'checking' | 'unverified' | 'new'; blocked?: boolean; pending?: boolean; trial?: boolean } | null>(null);
  const [again, setAgain] = useState(0);
  useEffect(() => {
    if (!phone) { setRes(null); return; }
    let off = false;
    const t = setTimeout(() => {
      post<{ phone: string; status: NumberStatus; name?: string; state?: 'verified' | 'checking' | 'unverified' | 'new'; blocked?: boolean; pending?: boolean; trial?: boolean; slow?: boolean }>('/api/checkout/recipient-check', { phone, ...(network ? { network } : {}) })
        .then((r) => {
          if (off) return;
          setRes({ phone, state: r.state, status: r.status, name: r.name, blocked: r.blocked, pending: r.pending, trial: r.trial });
          // The network is still checking this number: ask again every 20 seconds (up to 8 times) so it flips to Verified by itself.
          // The network answered slowly: the customer can go on, and the real answer is picked up a few seconds later.
          if (r.slow && again < 4) { setTimeout(() => { if (!off) setAgain((n) => n + 1); }, 5_000); return; }
          if (r.pending && !r.slow && again < 9) setTimeout(() => { if (!off) setAgain((n) => n + 1); }, 20_000);
        }).catch(() => {});
    }, again === 0 ? delayMs : 0);
    return () => { off = true; clearTimeout(t); };
  }, [phone, network, delayMs, again]);
  return res && res.phone === phone ? res : null;
}

export const UNVERIFIED_PENDING_NOTE = 'We are still verifying this number with the network. This can take up to 15 minutes. You are not charged. Please check again within 15 minutes. This page also checks by itself.';
export const UNVERIFIED_BLOCK_NOTE = 'The network does not accept data for this number right now, mostly because the SIM is new or was registered again. You cannot pay for it, so you lose no money. Use another number, or try again later.';
export const NOT_VERIFIED_NOTE = 'This number has not received a bundle from us before. The first delivery to a new number can take longer, because the network may need to register it first. You can still pay now and follow the delivery live on your order page.';

export interface LiveDelivery { network: string; state: 'normal' | 'slow'; minutes: number; source: 'recent' | 'typical'; lastOrder: { tookSeconds: number; deliveredAt: string } | null; recent?: { ref: string; tookSeconds: number; deliveredAt: string }[]; supplier?: { ref: string; placedAt: string; deliveredAt: string; tookSeconds: number } | null; inFlight?: { ref: string; since: string } | null; checkedAt?: string; style?: 'datasika' | 'datamart'; held: number }
export interface DeliveryInfo { enabled: boolean; mode?: 'live' | 'fixed'; look?: string; networks: Record<string, LiveDelivery>; bundles?: Record<string, { lo: number; hi: number }> }
/** The honest delivery time of one bundle: its own recent deliveries, else the network's time, else nothing. */
export function bundleTime(info: DeliveryInfo | null, network: string, mb: number | null): { text: string; slow: boolean } | null {
  const n = info?.enabled ? info.networks[network] : null; if (!n) return null;
  const m = (x: number) => (x < 60 ? `${x} min` : `${Math.round(x / 30) / 2} hr`);
  if ((n as any).down) return { text: 'May take longer now', slow: true };
  if (n.state === 'slow') return { text: `Slow now, about ${m(n.minutes)}`, slow: true };
  const b = info!.bundles?.[`${network}:${mb}`]; if (!b) return { text: n.source === 'recent' ? `Usually under ${m(n.minutes)}` : `Estimate: under ${m(n.minutes)}`, slow: false };
  return { text: b.lo >= b.hi ? `About ${m(b.hi)}` : b.hi < 60 ? `${b.lo} to ${b.hi} min` : `${m(b.lo)} to ${m(b.hi)}`, slow: false };
}
let liveP: Promise<DeliveryInfo> | null = null;
let liveAt = 0;
let lastGood: DeliveryInfo = { enabled: false, networks: {} };
/** The live delivery card data for every network, refreshed every minute while the page is open. */
export function useDelivery(): DeliveryInfo | null {
  const [d, setD] = useState<DeliveryInfo | null>(null);
  useEffect(() => {
    let off = false;
    const load = () => {
      if (!liveP || Date.now() - liveAt > 55_000) {
        liveAt = Date.now();
        // A failed load is tried again once and never remembered, so a bad moment on the phone cannot hide the card.
        liveP = get<DeliveryInfo>('/api/public/delivery').catch(() => new Promise<DeliveryInfo>((res) => setTimeout(res, 1500)).then(() => get<DeliveryInfo>('/api/public/delivery'))).catch(() => { liveP = null; liveAt = 0; return lastGood; });
      }
      liveP.then((x) => { if (x.enabled) lastGood = x; if (!off) setD(x); });
    };
    load();
    const t = setInterval(() => { if (document.visibilityState === 'visible') load(); }, 60_000);
    return () => { off = true; clearInterval(t); };
  }, []);
  return d;
}
const ghanaTime = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Africa/Accra' });
/** "22 Dec, 05:42 am" in Ghana time. */
export const ghStamp = (iso: string) => {
  const d = new Date(iso);
  const day = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Africa/Accra' });
  const t = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Africa/Accra' }).replace(/\s?(am|pm)/i, (m) => ' ' + m.trim().toLowerCase());
  return `${day}, ${t}`;
};
export const ghClock = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true, timeZone: 'Africa/Accra' }).toUpperCase();
export const ghTime = (iso: string) => ghanaTime.format(new Date(iso));
export const tookText = (secs: number) => (secs < 60 ? 'under a minute' : secs < 3600 ? `${Math.round(secs / 60)} min` : `${Math.floor(secs / 3600)} h ${Math.round((secs % 3600) / 60)} min`);
export const minutesText = (m: number) => (m < 60 ? `${m} minutes` : m % 60 === 0 ? `${m / 60} hour${m === 60 ? '' : 's'}` : `${Math.floor(m / 60)} h ${m % 60} min`);

/** "Estimated delivery: about 9 minutes" from the live tracker (latest real delivery, or the slow estimate). Null when there is no live time. */
export function liveEtaText(info: DeliveryInfo | null | undefined, network: string | null | undefined): string | null {
  if (!info?.enabled || info.mode === 'fixed' || !network) return null;
  const d = info.networks[network];
  if (!d) return null;
  const secs = d.state === 'slow' ? d.minutes * 60 : (d.recent?.[0]?.tookSeconds ?? d.lastOrder?.tookSeconds ?? null);
  if (secs === null || secs === undefined) return null;
  if (secs < 60) return 'Estimated delivery: under a minute';
  return `Estimated delivery: about ${minutesText(Math.round(secs / 60))}`;
}
