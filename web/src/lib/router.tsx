import { createContext, useContext, useEffect, useState, type MouseEvent, type ReactNode, type AnchorHTMLAttributes } from 'react';

interface Loc { path: string; search: URLSearchParams }
const Ctx = createContext<Loc>({ path: '/', search: new URLSearchParams() });

/**
 * The admin dashboard is served at a hidden path chosen on the server. Inside the app it is always addressed as
 * "/admin/...": the server tells admin pages the real path in a meta tag, and links are rewritten here. Public
 * pages never learn the hidden path; a link to /admin from them is a full page load that the server answers.
 */
const AB: string | null = typeof document !== 'undefined' ? document.querySelector('meta[name="dd-ab"]')?.getAttribute('content') || null : null;
export const isAdminInternal = (p: string) => (p === '/admin' || p.startsWith('/admin/') || p.startsWith('/admin?')) && !p.startsWith('/admin/invite/');
export const adminBase = () => AB;
/** The browser URL for an in-app path. */
export function toUrl(to: string): string { return AB && isAdminInternal(to) ? AB + to.slice('/admin'.length) : to; }
function fromUrl(pathname: string): string { return AB && (pathname === AB || pathname.startsWith(AB + '/')) ? '/admin' + pathname.slice(AB.length) : pathname; }

function read(): Loc { return { path: fromUrl(location.pathname).replace(/\/+$/, '') || '/', search: new URLSearchParams(location.search) }; }

export function navigate(to: string, opts: { replace?: boolean } = {}) {
  if (/^https?:/.test(to)) { location.href = to; return; }
  if (isAdminInternal(to) && !AB) { location.href = to; return; }
  const url = toUrl(to);
  if (opts.replace) history.replaceState(null, '', url); else history.pushState(null, '', url);
  window.dispatchEvent(new Event('dd:navigate'));
  if (!to.includes('#')) window.scrollTo(0, 0);
}

export function RouterProvider({ children }: { children: ReactNode }) {
  const [loc, setLoc] = useState(read);
  useEffect(() => {
    const on = () => setLoc(read());
    window.addEventListener('popstate', on);
    window.addEventListener('dd:navigate', on);
    // A page that forwards at once (an old link) moved before we were listening: read the address again.
    if (fromUrl(location.pathname) !== loc.path) on();
    return () => { window.removeEventListener('popstate', on); window.removeEventListener('dd:navigate', on); };
  }, []);
  return <Ctx.Provider value={loc}>{children}</Ctx.Provider>;
}

export const useLocation = () => useContext(Ctx);

export function match(pattern: string, path: string): Record<string, string> | null {
  const keys: string[] = [];
  const re = new RegExp('^' + pattern.replace(/\/:([a-zA-Z]+)/g, (_m, k) => { keys.push(k); return '/([^/]+)'; }).replace(/\*$/, '.*') + '$');
  const m = re.exec(path);
  if (!m) return null;
  const out: Record<string, string> = {};
  keys.forEach((k, i) => { out[k] = decodeURIComponent(m[i + 1]); });
  return out;
}

export function Link({ to, children, onClick, ...rest }: { to: string; children: ReactNode } & AnchorHTMLAttributes<HTMLAnchorElement>) {
  const handle = (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e);
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || rest.target || rest.download !== undefined) return;
    e.preventDefault();
    navigate(to);
  };
  return <a href={toUrl(to)} onClick={handle} {...rest}>{children}</a>;
}

export function usePageTitle(title: string) {
  useEffect(() => { document.title = title.includes('RICHIE’S DATA CENTER') ? title : `${title} | RICHIE’S DATA CENTER`; }, [title]);
}
