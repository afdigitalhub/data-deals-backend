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
export function useNumberCheck(phone: string | null, network?: string | null, delayMs = 300): { phone: string; status: NumberStatus } | null {
  const [res, setRes] = useState<{ phone: string; status: NumberStatus } | null>(null);
  useEffect(() => {
    if (!phone) { setRes(null); return; }
    let off = false;
    const t = setTimeout(() => {
      post<{ phone: string; status: NumberStatus }>('/api/checkout/recipient-check', { phone, ...(network ? { network } : {}) })
        .then((r) => { if (!off) setRes({ phone, status: r.status }); }).catch(() => {});
    }, delayMs);
    return () => { off = true; clearTimeout(t); };
  }, [phone, network, delayMs]);
  return res && res.phone === phone ? res : null;
}

export const NOT_VERIFIED_NOTE = 'This number has not received a bundle from us before. The first delivery to a new number can take longer, because the network may need to register it first. You can still pay now and follow the delivery live on your order page.';
