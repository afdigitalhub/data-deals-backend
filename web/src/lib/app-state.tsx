import { createContext, useCallback, useContext, useEffect, useState, type ReactNode, useRef } from 'react';
import { ApiError, get, post, safeStorage } from './api';
import type { Network } from './format';

export interface User { id: number; email: string; fullName: string; phone: string | null; role: 'customer' | 'support' | 'admin' | 'owner'; permissions: string[]; twoStep?: boolean }
export interface PublicConfig {
  business: { name: string; tagline: string; supportEmail: string | null; supportPhone: string | null; whatsappNumber: string | null; whatsappChannel?: string | null; address: string | null; showFounders: boolean; founders?: Array<{ name: string; title: string }> };
  maintenance: { enabled: boolean; message: string };
  offers?: { spin: boolean; promo: boolean; free: boolean };
  spinOn?: boolean; spinMinOrderMinor?: number;
  notice?: { enabled: boolean; message: string };
  referGift?: { friends: number; dataMb: number; network: string; minOrderMinor: number } | null;
  netBreak?: { title: string; text: string; off?: boolean };
  noCharge?: { enabled: boolean; message: string };
  networks: Network[];
  payments: { enabled: boolean; testMode: boolean };
  agentsEnabled: boolean;
  communityOn?: boolean;
  shaizyOn?: boolean;
  expressOn?: boolean;
  instantOn?: boolean;
  wallet?: { enabled: boolean; minDepositMinor: number; maxDepositMinor: number };
  refundWindowDays: number;
  paymentNumbers?: { label: string; number: string; name: string }[];
  brand?: { primary: string; accent: string; shortName: string; logoUrl: string | null };
  homepage?: { kicker: string; headline: string; lead: string; banner: { title: string; text: string; ctaLabel: string; ctaUrl: string; imageUrl: string | null } | null; heroPhotos?: string[]; heroPhotosOff?: boolean; flyers?: { imageUrl: string; link: string }[]; welcome?: { text: string; bg: string; color: string; font: string } | null } | null;
  customPages?: Record<string, boolean>;
  marquee?: { enabled: boolean; liveFacts: boolean; items: string[] };
}
export interface Product {
  id: number; kind: 'data' | 'airtime'; network: string; name: string; category: string; dataMb: number | null; validity: string | null;
  priceMinor: number | null; feeMinor: number; currency: string; airtimeMinMinor: number | null; airtimeMaxMinor: number | null; airtimeFeeBps: number; soldOut?: boolean;
}

export interface MyAgent { id: number; status: string; storeName: string | null; slug: string | null; isSubAgent: boolean; parentName?: string | null; parentWhatsapp?: string | null; closedReason: string | null; lapsed?: boolean; plan: string; feeMinor: number; paidUntil: string | null; storeOpen: boolean; spinEnabled?: boolean; inviteEnabled?: boolean; whatsapp: string | null; whatsappGroup?: string | null; appColor?: string | null; description?: string | null; logo: string | null; recruitFeeMinor: number; maxSubagents: number; autoApproveSubagents: boolean; birthDate?: string | null }

interface State {
  user: User | null; userLoaded: boolean; /** an agent has used this phone */ agentPhone: boolean; config: PublicConfig | null;
  agent: MyAgent | null; /** the site has answered whether this signed-in person is an agent */ agentKnown: boolean; refreshAgent: () => Promise<void>;
  refreshUser: () => Promise<void>; logout: () => Promise<void>; setUser: (u: User | null) => void;
  products: Product[] | null; loadProducts: (force?: boolean) => Promise<Product[]>;
}
const AppCtx = createContext<State>(null as unknown as State);

let productsPromise: Promise<Product[]> | null = null;

export function AppProvider({ children }: { children: ReactNode }) {
  const [user, setUserState] = useState<User | null>(null);
  // Every login or logout counts up, so a slow "who am I" answer from before it can never undo it.
  const turn = useRef(0);
  const known = useRef(false);
  const setUser = useCallback((u: User | null) => { turn.current++; known.current = true; setUserState(u); }, []);
  const [userLoaded, setUserLoaded] = useState(false);
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [products, setProducts] = useState<Product[] | null>(null);
  const [agent, setAgent] = useState<MyAgent | null>(null); const [agentKnown, setAgentKnown] = useState(false);
  // This phone has been used by an agent. After a log out it gets the login page, never the "Become an agent" form again.
  const [agentPhone, setAgentPhone] = useState(() => safeStorage().get('dd_agent') === '1');
  const refreshAgent = useCallback(async () => {
    try {
      const r = await get<{ agent: MyAgent | null }>('/api/agent/programme'); setAgent(r.agent); setAgentKnown(true);
      const is = !!r.agent && ['active', 'paused', 'suspended'].includes(r.agent.status);
      setAgentPhone(is); if (is) safeStorage().set('dd_agent', '1'); else safeStorage().remove('dd_agent');
    } catch (e) { if (e instanceof ApiError && (e.status === 401 || e.status === 403)) setAgent(null); }
  }, []);
  useEffect(() => { if (user) refreshAgent(); else { setAgent(null); setAgentKnown(false); } }, [user, refreshAgent]);

  const refreshUser = useCallback(async () => {
    const started = Date.now();
    for (const wait of [0, 1000, 3000]) {
      if (wait) await new Promise((r) => setTimeout(r, wait));
      const t = turn.current;
      try {
        const r = await get<{ user: User | null }>('/api/auth/me');
        if (t === turn.current) setUserState(r.user);
        known.current = true; break;
      } catch (e) {
        if (e instanceof ApiError && (e.status === 401 || e.status === 403)) { if (t === turn.current) setUserState(null); known.current = true; break; }
        // A weak signal or a restarting server says nothing about the login: ask again before anyone is sent to the login page.
        if (known.current || Date.now() - started > 12_000) break;
      }
    }
    setUserLoaded(true);
  }, []);
  useEffect(() => { const f = () => { void refreshUser(); }; window.addEventListener('dd-signed-out', f); return () => window.removeEventListener('dd-signed-out', f); }, [refreshUser]);
  // Still no answer: keep asking quietly, so a person who is logged in goes straight back in when the signal returns.
  useEffect(() => {
    if (!userLoaded || known.current) return;
    const again = () => { if (known.current) { clearInterval(id); return; } refreshUser(); };
    const id = window.setInterval(again, 15_000);
    window.addEventListener('online', again);
    return () => { clearInterval(id); window.removeEventListener('online', again); };
  }, [userLoaded, refreshUser]);
  const logout = useCallback(async () => { try { await post('/api/auth/logout'); } finally { setUser(null); } }, []);
  const loadProducts = useCallback(async (force = false) => {
    if (!productsPromise || force) productsPromise = get<{ products: Product[] }>('/api/public/products').then((r) => r.products).catch((e) => { productsPromise = null; throw e; });
    const p = await productsPromise;
    setProducts(p);
    return p;
  }, []);

  useEffect(() => {
    refreshUser();
    get<PublicConfig>('/api/public/config').then(setConfig).catch(() => setConfig(null));
    // Remember an agent referral code from ?ref=CODE for this device.
    const ref = new URLSearchParams(location.search).get('ref');
    if (ref && /^[A-Za-z0-9]{4,20}$/.test(ref)) safeStorage().set('dd_ref', ref.toUpperCase());
    // A friend's free data link (?gift=CODE): kept on this phone, so the friend counts even when they buy later.
    const gift = new URLSearchParams(location.search).get('gift'); if (gift && /^[A-Za-z0-9]{4,12}$/.test(gift)) safeStorage().set('aig_gift', gift.toUpperCase());
  }, [refreshUser]);

  return <AppCtx.Provider value={{ user, userLoaded, agentPhone, config, refreshUser, logout, setUser, products, loadProducts, agent, agentKnown, refreshAgent }}>{children}</AppCtx.Provider>;
}

export const useApp = () => useContext(AppCtx);

/** Guest orders are remembered on this device so customers can find their receipts. */
export function rememberOrder(reference: string, token: string) {
  const s = safeStorage();
  let list: { r: string; t: string; at: number }[] = [];
  try { list = JSON.parse(s.get('dd_orders') || '[]'); } catch { list = []; }
  list = [{ r: reference, t: token, at: Date.now() }, ...list.filter((x) => x.r !== reference)].slice(0, 20);
  s.set('dd_orders', JSON.stringify(list));
}
export function rememberedOrders(): { r: string; t: string; at: number }[] {
  try { return JSON.parse(safeStorage().get('dd_orders') || '[]'); } catch { return []; }
}
