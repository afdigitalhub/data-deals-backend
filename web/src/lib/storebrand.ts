// A store link (and the service pages opened from it) shows the store's own name and a small menu,
// never the Richie’s Data Center brand, logins or the full site menu.
import { useEffect, useState } from 'react';
import { get } from './api';
import { useLocation } from './router';

export interface StoreBrand { slug: string; name: string; logo: string | null; whatsapp: string | null; joinSlug?: string | null; group?: string | null; color?: string | null }
const cache = new Map<string, StoreBrand | null>();
const pending = new Map<string, Promise<StoreBrand | null>>();
const SERVICE_PAGES = ['/track', '/afa', '/result-checkers', '/mashup', '/checkout', '/service', '/app'];

export function rememberStoreBrand(s: { slug: string; storeName: string; logo?: string | null; whatsapp?: string | null; joinSlug?: string | null; whatsappGroup?: string | null; appColor?: string | null }) {
  cache.set(String(s.slug).toLowerCase(), { slug: s.slug, name: s.storeName, logo: s.logo ?? null, whatsapp: s.whatsapp ?? null, joinSlug: s.joinSlug ?? null, group: s.whatsappGroup ?? null, color: s.appColor ?? null });
}

function load(slug: string): Promise<StoreBrand | null> {
  if (cache.has(slug)) return Promise.resolve(cache.get(slug)!);
  let p = pending.get(slug);
  if (!p) {
    p = get(`/api/store/${encodeURIComponent(slug)}`).then((r: any) => { rememberStoreBrand(r.store); return cache.get(slug) ?? null; }).catch(() => { cache.set(slug, null); return null; }).finally(() => pending.delete(slug));
    pending.set(slug, p);
  }
  return p;
}

/** The store whose page the visitor is on (or came from, for the service pages opened with ?store=slug). */
export function useStoreBrand(): StoreBrand | null {
  const { path, search } = useLocation();
  const slug = path.startsWith('/store/') ? decodeURIComponent(path.split('/')[2] || '').toLowerCase()
    : SERVICE_PAGES.some((p) => path === p || path.startsWith(p + '/')) ? (search.get('store') || '').toLowerCase() : '';
  const [b, setB] = useState<StoreBrand | null>(slug ? cache.get(slug) ?? null : null);
  useEffect(() => {
    if (!slug) { setB(null); return; }
    let live = true;
    setB(cache.get(slug) ?? null);
    load(slug).then((x) => { if (live) setB(x); });
    return () => { live = false; };
  }, [slug]);
  if (!slug) return null;
  // While the store loads show an empty store header (never the AIG one); a store that does not exist falls back to the normal site.
  return b ?? (cache.get(slug) === null ? null : { slug, name: '', logo: null, whatsapp: null });
}

/** While a store page (or the owner's "Get app" page) is open, the phone app that gets installed is that store's own app. */
export function useStoreManifest(slug: string | null | undefined) {
  useEffect(() => {
    if (!slug) return;
    const link = document.querySelector('link[rel="manifest"]') as HTMLLinkElement | null;
    if (!link) return;
    const old = link.getAttribute('href');
    link.setAttribute('href', `/api/store/${encodeURIComponent(slug)}/manifest.webmanifest`);
    return () => { if (old) link.setAttribute('href', old); };
  }, [slug]);
}

/** True when the site was opened from the phone's home screen as an installed app. */
export function isInstalledApp(): boolean {
  try { return window.matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone === true; } catch { return false; }
}

/** In the installed store app, the top bar and the phone's status bar take the colour the store owner chose. */
export function useAppColor(color: string | null | undefined) {
  useEffect(() => {
    if (!color || !isInstalledApp() || !/^#[0-9a-fA-F]{6}$/.test(color)) return;
    const metas = Array.from(document.querySelectorAll('meta[name="theme-color"]')) as HTMLMetaElement[];
    const old = metas.map((m) => m.content);
    metas.forEach((m) => { m.content = color; });
    document.documentElement.style.setProperty('--app-color', color);
    document.documentElement.classList.add('store-app');
    return () => { metas.forEach((m, i) => { m.content = old[i]; }); document.documentElement.style.removeProperty('--app-color'); document.documentElement.classList.remove('store-app'); };
  }, [color]);
}
