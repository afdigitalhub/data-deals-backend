import { PageGuard, lazy } from './lib/fresh';
import './styles.css';
import { Suspense, useEffect, useState, type ReactNode, type ComponentType } from 'react';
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
import { adminBase, navigate } from './lib/router';

// lazy() comes from lib/fresh: a page file that is gone after an update reloads the site by itself instead of hanging.
const CheckoutPage = lazy(() => import('./pages/checkout').then((m) => ({ default: m.CheckoutPage as ComponentType<any> })));
const OrderPage = lazy(() => import('./pages/checkout').then((m) => ({ default: m.OrderPage as ComponentType<any> })));
const ForgotPage = lazy(() => import('./pages/auth').then((m) => ({ default: m.ForgotPage as ComponentType<any> })));
const InviteAcceptPage = lazy(() => import('./pages/auth').then((m) => ({ default: m.InviteAcceptPage as ComponentType<any> })));
const LoginPage = lazy(() => import('./pages/auth').then((m) => ({ default: m.LoginPage as ComponentType<any> })));
const RegisterPage = lazy(() => import('./pages/auth').then((m) => ({ default: m.RegisterPage as ComponentType<any> })));
const ResetPage = lazy(() => import('./pages/auth').then((m) => ({ default: m.ResetPage as ComponentType<any> })));
const AccountSecurity = lazy(() => import('./pages/membership').then((m) => ({ default: m.AccountSecurity as ComponentType<any> })));
const AccountDeposit = lazy(() => import('./pages/account').then((m) => ({ default: m.AccountDeposit as ComponentType<any> })));
const AccountHome = lazy(() => import('./pages/account').then((m) => ({ default: m.AccountHome as ComponentType<any> })));
const AccountOrders = lazy(() => import('./pages/account').then((m) => ({ default: m.AccountOrders as ComponentType<any> })));
const AccountTransactions = lazy(() => import('./pages/account').then((m) => ({ default: m.AccountTransactions as ComponentType<any> })));
const AccountProfile = lazy(() => import('./pages/account').then((m) => ({ default: m.AccountProfile as ComponentType<any> })));
const AccountRecipients = lazy(() => import('./pages/account').then((m) => ({ default: m.AccountRecipients as ComponentType<any> })));
const AccountTickets = lazy(() => import('./pages/account').then((m) => ({ default: m.AccountTickets as ComponentType<any> })));
const AccountInbox = lazy(() => import('./pages/account').then((m) => ({ default: m.AccountInbox as ComponentType<any> })));
const GuestOrdersPage = lazy(() => import('./pages/account').then((m) => ({ default: m.GuestOrdersPage as ComponentType<any> })));
const HoldListPage = lazy(() => import('./pages/track').then((m) => ({ default: m.HoldListPage as ComponentType<any> })));
const ReceiptPage = lazy(() => import('./pages/receipt').then((m) => ({ default: m.ReceiptPage as ComponentType<any> })));
const CartPage = lazy(() => import('./pages/cart').then((m) => ({ default: m.CartPage as ComponentType<any> })));
const SchedulesPage = lazy(() => import('./pages/schedules').then((m) => ({ default: m.SchedulesPage as ComponentType<any> })));
const PriceLockPage = lazy(() => import('./pages/plans').then((m) => ({ default: m.PriceLockPage as ComponentType<any> })));
const PayLaterPage = lazy(() => import('./pages/plans').then((m) => ({ default: m.PayLaterPage as ComponentType<any> })));
const LivePage = lazy(() => import('./pages/live').then((m) => ({ default: m.LivePage as ComponentType<any> })));
const CalculatorPage = lazy(() => import('./pages/calculator').then((m) => ({ default: m.CalculatorPage as ComponentType<any> })));
const TrackPage = lazy(() => import('./pages/track').then((m) => ({ default: m.TrackPage as ComponentType<any> })));
const NotificationsPage = lazy(() => import('./pages/track').then((m) => ({ default: m.NotificationsPage as ComponentType<any> })));
const BulkPage = lazy(() => import('./pages/tools').then((m) => ({ default: m.BulkPage as ComponentType<any> })));
const NumberCheckPage = lazy(() => import('./pages/tools').then((m) => ({ default: m.NumberCheckPage as ComponentType<any> })));
const ServiceOrderPage = lazy(() => import('./pages/services').then((m) => ({ default: m.ServiceOrderPage as ComponentType<any> })));
const ResultCheckersPage = lazy(() => import('./pages/services').then((m) => ({ default: m.ResultCheckersPage as ComponentType<any> })));
const MashupPage = lazy(() => import('./pages/services').then((m) => ({ default: m.MashupPage as ComponentType<any> })));
const InstallPage = lazy(() => import('./pages/app').then((m) => ({ default: m.InstallPage as ComponentType<any> })));
const AgentRoute = lazy(() => import('./pages/agent').then((m) => ({ default: m.AgentRoute as ComponentType<any> })));
const JoinPage = lazy(() => import('./pages/agent').then((m) => ({ default: m.JoinPage as ComponentType<any> })));
const StorePage = lazy(() => import('./pages/agent').then((m) => ({ default: m.StorePage as ComponentType<any> })));
const PointsPage = lazy(() => import('./pages/rewards').then((m) => ({ default: m.PointsPage as ComponentType<any> })));
const CustomerLeaderboardPage = lazy(() => import('./pages/rewards').then((m) => ({ default: m.CustomerLeaderboardPage as ComponentType<any> })));
const InviteLanding = lazy(() => import('./pages/rewards').then((m) => ({ default: m.InviteLanding as ComponentType<any> })));
const ClaimPage = lazy(() => import('./pages/rewards').then((m) => ({ default: m.ClaimPage as ComponentType<any> })));
const PromosPage = lazy(() => import('./pages/rewards').then((m) => ({ default: m.PromosPage as ComponentType<any> })));
const ReferPage = lazy(() => import('./pages/rewards').then((m) => ({ default: m.ReferPage as ComponentType<any> })));
const SpinPage = lazy(() => import('./pages/rewards').then((m) => ({ default: m.SpinPage as ComponentType<any> })));
const AboutPage = lazy(() => import('./pages/content').then((m) => ({ default: m.AboutPage as ComponentType<any> })));
const ContactPage = lazy(() => import('./pages/content').then((m) => ({ default: m.ContactPage as ComponentType<any> })));
const HowItWorksPage = lazy(() => import('./pages/content').then((m) => ({ default: m.HowItWorksPage as ComponentType<any> })));
const NotFoundPage = lazy(() => import('./pages/content').then((m) => ({ default: m.NotFoundPage as ComponentType<any> })));
const PrivacyPage = lazy(() => import('./pages/content').then((m) => ({ default: m.PrivacyPage as ComponentType<any> })));
const RefundPolicyPage = lazy(() => import('./pages/content').then((m) => ({ default: m.RefundPolicyPage as ComponentType<any> })));
const SupportPage = lazy(() => import('./pages/content').then((m) => ({ default: m.SupportPage as ComponentType<any> })));
const TermsPage = lazy(() => import('./pages/content').then((m) => ({ default: m.TermsPage as ComponentType<any> })));
const TicketPage = lazy(() => import('./pages/content').then((m) => ({ default: m.TicketPage as ComponentType<any> })));
const CommunityDoor = lazy(() => import('./pages/community').then((m) => ({ default: m.CommunityDoor as ComponentType<any> })));
const AdminApp = lazy(() => import('./admin/AdminApp'));

type R = [string, (p: Record<string, string>) => ReactNode];
const routes: R[] = [
  ['/', () => <HomePage />],
  ['/airtime', () => <AirtimePage />],
  ['/app', () => <InstallPage />],
  ['/result-checkers', () => <ResultCheckersPage />],
  ['/afa', () => <Redirect to="/data-bundles" />],
  ['/mashup', () => <MashupPage />],
  ['/electricity', () => <Redirect to="/data-bundles" />],
  ['/water', () => <Redirect to="/data-bundles" />],
  ['/service/:ref', (p) => <ServiceOrderPage key={p.ref} reference={p.ref.toUpperCase()} />],
  ['/data-bundles', () => <DataBundlesPage />],
  ['/rates', () => <RatesPage />],
  ['/how-it-works', () => <HowItWorksPage />],
  ['/track', () => <TrackPage />],
  ['/price-lock', () => <PriceLockPage />],
  ['/account/pay-later', () => <PayLaterPage />],
  ['/live', () => <LivePage />],
  ['/cart', () => <CartPage />],
  ['/data-calculator', () => <CalculatorPage />],
  ['/receipt/:ref/:code', (p) => <ReceiptPage key={p.ref} reference={p.ref.toUpperCase()} code={p.code.toUpperCase()} />],
  ['/hold-list', () => <HoldListPage />],
  ['/number-check', () => <NumberCheckPage />],
  ['/bulk', () => <BulkPage />],
  ['/account/inbox', () => <AccountInbox />],
  ['/notifications', () => <NotificationsPage />],
  ['/support', () => <SupportPage />],
  ['/community', () => <CommunityDoor />],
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
  ['/account/wallet', () => <Redirect to="/account/transactions" />],
  ['/account/deposit', () => <AccountDeposit />],
  ['/account/transactions', () => <AccountTransactions />],
  ['/account/schedules', () => <SchedulesPage />],
  ['/account/recipients', () => <AccountRecipients />],
  ['/account/tickets', () => <AccountTickets />],
  ['/account/profile', () => <AccountProfile />],
  ['/account/security', () => <AccountSecurity />],
  ['/account/agent', () => <Redirect to="/agent" />],
  ['/agent', () => <AgentRoute path="/agent" />],
  ['/agent/community/:id', (p) => <AgentRoute path={`/agent/community/${p.id}`} />],
  ['/agent/:page', (p) => <AgentRoute path={`/agent/${p.page}`} />],
  ['/store/:slug', (p) => <StorePage key={p.slug} slug={p.slug.toLowerCase()} />],
  ['/rewards/refer', () => <ReferPage />],
  ['/rewards/points', () => <PointsPage />],
  ['/rewards/spin', () => <SpinPage />],
  ['/rewards/claim', () => <ClaimPage />],
  ['/rewards/promos', () => <PromosPage />],
  ['/rewards/leaderboard', () => <CustomerLeaderboardPage />],
  ['/rewards', () => <Redirect to="/rewards/refer" />],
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
    if (m) return <Suspense fallback={<Loading text="Loading…" />}>{render(m)}</Suspense>;
  }
  return <Suspense fallback={<Loading text="Loading…" />}><NotFoundPage /></Suspense>;
}

createRoot(document.getElementById('root')!).render(
  <RouterProvider><AppProvider><PageGuard><App /></PageGuard><UpdateBar /></AppProvider></RouterProvider>,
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
