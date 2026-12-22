import './styles.css';
import { Suspense, lazy, useEffect, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { usePresence } from './lib/presence';
import { AppProvider, useApp } from './lib/app-state';
import { Link, RouterProvider, match, navigate, useLocation } from './lib/router';
import { Empty, Loading } from './components/ui';
import { SiteLayout } from './components/layout';
import { IcAlert } from './components/icons';
import { get } from './lib/api';
import { resyncPush } from './lib/push';
import { AirtimePage, DataBundlesPage, HomePage, RatesPage } from './pages/shop';
import { CheckoutPage, OrderPage } from './pages/checkout';
import { ForgotPage, InviteAcceptPage, LoginPage, RegisterPage, ResetPage } from './pages/auth';
import { AccountSecurity } from './pages/membership';
import { AccountDeposit, AccountHome, AccountOrders, AccountTransactions, AccountProfile, AccountRecipients, AccountTickets, AccountInbox, GuestOrdersPage } from './pages/account';
import { HoldListPage, TrackPage, NotificationsPage } from './pages/track';
import { BulkPage, NumberCheckPage } from './pages/tools';
import { AfaPage, BillsPage, MashupPage, ResultCheckersPage, ServiceOrderPage } from './pages/services';
import { InstallPage } from './pages/app';
import { AgentRoute, JoinPage, StorePage } from './pages/agent';
import { CustomerLeaderboardPage, InviteLanding, ClaimPage, PromosPage, ReferPage, SpinPage } from './pages/rewards';
import { adminBase, navigate } from './lib/router';
import { AboutPage, ContactPage, HowItWorksPage, NotFoundPage, PrivacyPage, RefundPolicyPage, SupportPage, TermsPage, TicketPage } from './pages/content';

const AdminApp = lazy(() => import('./admin/AdminApp'));

type R = [string, (p: Record<string, string>) => ReactNode];
const routes: R[] = [
  ['/', () => <HomePage />],
  ['/airtime', () => <AirtimePage />],
  ['/app', () => <InstallPage />],
  ['/result-checkers', () => <ResultCheckersPage />],
  ['/afa', () => <AfaPage />],
  ['/mashup', () => <MashupPage />],
  ['/electricity', () => <BillsPage kind="electricity" />],
  ['/water', () => <BillsPage kind="water" />],
  ['/service/:ref', (p) => <ServiceOrderPage key={p.ref} reference={p.ref.toUpperCase()} />],
  ['/data-bundles', () => <DataBundlesPage />],
  ['/rates', () => <RatesPage />],
  ['/how-it-works', () => <HowItWorksPage />],
  ['/track', () => <TrackPage />],
  ['/hold-list', () => <HoldListPage />],
  ['/number-check', () => <NumberCheckPage />],
  ['/bulk', () => <BulkPage />],
  ['/account/inbox', () => <AccountInbox />],
  ['/notifications', () => <NotificationsPage />],
  ['/support', () => <SupportPage />],
  ['/about', () => <AboutPage />],
  ['/contact', () => <ContactPage />],
  ['/terms', () => <TermsPage />],
  ['/privacy', () => <PrivacyPage />],
  ['/refund-policy', () => <RefundPolicyPage />],
  ['/login', () => <LoginPage />],
  ['/register', () => <RegisterPage />],
  ['/forgot-password', () => <ForgotPage />],
  ['/reset-password', () => <ResetPage />],
  ['/checkout', () => <CheckoutPage />],
  ['/order/:ref', (p) => <OrderPage key={p.ref} reference={p.ref.toUpperCase()} />],
  ['/ticket/:ref', (p) => <TicketPage reference={p.ref.toUpperCase()} />],
  ['/account', () => <AccountHome />],
  ['/account/orders', () => <AccountOrdersOrGuest />],
  ['/account/deposit', () => <AccountDeposit />],
  ['/account/transactions', () => <AccountTransactions />],
  ['/account/recipients', () => <AccountRecipients />],
  ['/account/tickets', () => <AccountTickets />],
  ['/account/profile', () => <AccountProfile />],
  ['/account/security', () => <AccountSecurity />],
  ['/account/agent', () => <Redirect to="/agent" />],
  ['/agent', () => <AgentRoute path="/agent" />],
  ['/agent/:page', (p) => <AgentRoute path={`/agent/${p.page}`} />],
  ['/store/:slug', (p) => <StorePage key={p.slug} slug={p.slug.toLowerCase()} />],
  ['/rewards/refer', () => <ReferPage />],
  ['/rewards/spin', () => <SpinPage />],
  ['/rewards/claim', () => <ClaimPage />],
  ['/rewards/promos', () => <PromosPage />],
  ['/rewards/leaderboard', () => <CustomerLeaderboardPage />],
  ['/refer', () => <Redirect to="/rewards/refer" />],
  ['/i/:token', (p) => <InviteLanding token={p.token} />],
  ['/g/:slug', (p) => <GroupLanding key={p.slug} slug={p.slug.toLowerCase()} />],
  ['/join/:slug', (p) => <JoinPage key={p.slug} slug={p.slug.toLowerCase()} />],
  ['/admin/invite/:token', (p) => <InviteAcceptPage token={p.token} />],
];

function Redirect({ to }: { to: string }) {
  useEffect(() => { navigate(to, { replace: true }); }, [to]);
  return <Loading />;
}

function AccountOrdersOrGuest() {
  const { user, userLoaded } = useApp();
  if (!userLoaded) return <Loading />;
  return user ? <AccountOrders /> : <GuestOrdersPage />;
}

/** A deploy happened while this page was open: offer a one-tap refresh so nobody keeps working on an old version. */
function UpdateBar() {
  const [stale, setStale] = useState(false);
  useEffect(() => {
    const mine = document.querySelector('script[type="module"][src*="/assets/"]')?.getAttribute('src');
    if (!mine) return;
    let off = false;
    const check = async () => {
      try {
        const t = await (await fetch('/', { cache: 'no-store' })).text();
        const m = t.match(/<script[^>]+type="module"[^>]+src="([^"]+)"/);
        if (!off && m && m[1] !== mine) setStale(true);
      } catch { /* offline: try again later */ }
    };
    const onVis = () => { if (document.visibilityState === 'visible') check(); };
    document.addEventListener('visibilitychange', onVis);
    const every = window.setInterval(check, 3 * 60_000);
    const first = window.setTimeout(check, 15_000);
    return () => { off = true; document.removeEventListener('visibilitychange', onVis); clearInterval(every); clearTimeout(first); };
  }, []);
  if (!stale) return null;
  return <div className="update-bar" role="status"><span>A new version is ready.</span><button type="button" onClick={() => location.reload()}>Refresh now</button></div>;
}

function App() {
  const { path } = useLocation();
  const isAdmin = path === '/admin' || path.startsWith('/admin/');
  usePresence(!isAdmin);
  const { user: signedIn } = useApp();
  useEffect(() => {
    if (!signedIn) return;
    const t = window.setTimeout(resyncPush, 4000);
    const onVis = () => { if (document.visibilityState === 'visible') resyncPush(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { clearTimeout(t); document.removeEventListener('visibilitychange', onVis); };
  }, [signedIn?.id]);
  if (path === '/admin' || (path.startsWith('/admin/') && !path.startsWith('/admin/invite/'))) {
    if (!adminBase()) return <NotFoundPage />;
    return <Suspense fallback={<Loading text="Opening dashboard…" />}><AdminApp /></Suspense>;
  }
  for (const [pattern, render] of routes) {
    const m = match(pattern, path);
    if (m) return <>{render(m)}</>;
  }
  return <NotFoundPage />;
}

createRoot(document.getElementById('root')!).render(
  <RouterProvider><AppProvider><App /><UpdateBar /></AppProvider></RouterProvider>,
);

// Opening screen (the brand in index.html): stays long enough to read, then fades away. It also shows again when the app
// is brought back after being away for a while (a phone keeps the app alive in the background, so it would not reload).
{
  const SHOW_MS = 2700;
  const splash = document.getElementById('splash');
  const markup = splash ? splash.outerHTML : '';
  const hideAfter = (el: HTMLElement, ms: number) => window.setTimeout(() => { el.classList.add('hide'); window.setTimeout(() => el.remove(), 700); }, ms);
  if (splash) hideAfter(splash, Math.max(0, SHOW_MS - performance.now()));
  let leftAt = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { leftAt = Date.now(); return; }
    const away = leftAt ? Date.now() - leftAt : 0;
    leftAt = 0;
    // Not on agent pages (their own brand) and not in the staff area.
    if (!markup || away < 30_000 || document.getElementById('splash') || document.documentElement.classList.contains('no-splash') || document.querySelector('meta[name="dd-ab"]')) return;
    if (/^\/(store|join|g|agent)(\/|$)/.test(location.pathname)) return;
    const wrap = document.createElement('div');
    wrap.innerHTML = markup;
    const el = wrap.firstElementChild as HTMLElement | null;
    if (!el) return;
    document.body.appendChild(el);
    hideAfter(el, 2300);
  });
}

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  window.addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch(() => {}); });
}

function GroupLanding({ slug }: { slug: string }) {
  const [state, setState] = useState<'load' | 'bad'>('load');
  useEffect(() => {
    get(`/api/group/${encodeURIComponent(slug)}`).then((r) => {
      try { localStorage.setItem('dd_grp', r.group.slug); localStorage.setItem('dd_grpname', r.group.name); } catch { /* private mode */ }
      navigate('/data-bundles', { replace: true });
    }).catch(() => setState('bad'));
  }, [slug]);
  return state === 'bad' ? <SiteLayout><div className="container section"><Empty icon={<IcAlert />} title="This group link is not active">Ask the person who sent it for a new link, or buy on the main site.</Empty><div className="row" style={{ justifyContent: 'center' }}><Link to="/data-bundles" className="btn btn-dark">Buy data</Link></div></div></SiteLayout> : <Loading />;
}
