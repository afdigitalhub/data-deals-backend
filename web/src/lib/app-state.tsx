import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { ApiError, get, post, safeStorage } from './api';
import type { Network } from './format';

export interface User { id: number; email: string; fullName: string; phone: string | null; role: 'customer' | 'support' | 'admin' | 'owner'; permissions: string[]; twoStep?: boolean; payLater?: boolean }
export interface PublicConfig {
  business: { name: string; tagline: string; supportEmail: string | null; supportPhone: string | null; whatsappNumber: string | null; whatsappChannel?: string | null; address: string | null; showFounders: boolean; founders?: Array<{ name: string; title: string }> };
  maintenance: { enabled: boolean; message: string };
  notice?: { enabled: boolean; message: string };
  services?: { mashup: boolean; checker: boolean };
  payMethods?: { mobile_money: boolean; card: boolean; wallet: boolean };
  confirmNumber?: boolean; priceLockOn?: boolean; payLaterOn?: boolean;
  noCharge?: { enabled: boolean; message: string };
  hasAirtime?: boolean;
  pointsOn?: boolean;
  referralOn?: boolean;
  communityOn?: boolean;
  referralFreeMb?: number | null;
  spinOn?: boolean;
  leaderboardOn?: boolean;
  networks: Network[];
  payments: { enabled: boolean; testMode: boolean };
  agentsEnabled: boolean;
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

export interface MyAgent { id: number; status: string; storeName: string | null; slug: string | null; banner?: boolean; isSubAgent: boolean; level?: 'standard' | 'vip' | 'super' | null; parentName?: string | null; parentWhatsapp?: string | null; closedReason: string | null; lapsed?: boolean; plan: string; feeMinor: number; paidUntil: string | null; storeOpen: boolean; spinEnabled?: boolean; inviteEnabled?: boolean; whatsapp: string | null; whatsappGroup?: string | null; appColor?: string | null; description?: string | null; logo: string | null; recruitFeeMinor: number; maxSubagents: number; autoApproveSubagents: boolean; birthDate?: string | null }

interface State {
  user: User | null; userLoaded: boolean; config: PublicConfig | null;
  agent: MyAgent | null; refreshAgent: () => Promise<void>;
  refreshUser: () => Promise<void>; logout: () => Promise<void>; setUser: (u: User | null) => void;
  products: Product[] | null; loadProducts: (force?: boolean) => Promise<Product[]>;
}
const AppCtx = createContext<State>(null as unknown as State);

let productsPromise: Promise<Product[]> | null = null;

export function AppProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [userLoaded, setUserLoaded] = useState(false);
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [products, setProducts] = useState<Product[] | null>(null);
  const [agent, setAgent] = useState<MyAgent | null>(null);
  const refreshAgent = useCallback(async () => {
    try { const r = await get<{ agent: MyAgent | null }>('/api/agent/programme'); setAgent(r.agent); } catch (e) { if (e instanceof ApiError && (e.status === 401 || e.status === 403)) setAgent(null); }
  }, []);
  useEffect(() => { if (user) refreshAgent(); else setAgent(null); }, [user, refreshAgent]);

  const refreshUser = useCallback(async () => {
    try { const r = await get<{ user: User | null }>('/api/auth/me'); setUser(r.user); } catch (e) { if (e instanceof ApiError && (e.status === 401 || e.status === 403)) setUser(null); } finally { setUserLoaded(true); }
  }, []);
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
  }, [refreshUser]);

  return <AppCtx.Provider value={{ user, userLoaded, config, refreshUser, logout, setUser, products, loadProducts, agent, refreshAgent }}>{children}</AppCtx.Provider>;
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
