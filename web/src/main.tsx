import './styles.css';
import { Suspense, lazy, useEffect, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { usePresence } from './lib/presence';
import { AppProvider, useApp } from './lib/app-state';
import { RouterProvider, match, navigate, useLocation } from './lib/router';
import { Loading } from './components/ui';
import { AirtimePage, DataBundlesPage, HomePage, RatesPage } from './pages/shop';
import { CheckoutPage, OrderPage } from './pages/checkout';
import { ForgotPage, InviteAcceptPage, LoginPage, RegisterPage, ResetPage } from './pages/auth';
import { AccountSecurity } from './pages/membership';
import { AccountDeposit, AccountHome, AccountOrders, AccountTransactions, AccountProfile, AccountRecipients, AccountTickets, AccountInbox, GuestOrdersPage } from './pages/account';
import { HoldListPage, TrackPage, NotificationsPage } from './pages/track';
import { BulkPage, NumberCheckPage } from './pages/tools';
import { AgentRoute, JoinPage, StorePage } from './pages/agent';
import { CustomerLeaderboardPage, InviteLanding, ClaimPage, PromosPage, ReferPage, SpinPage } from './pages/rewards';
import { adminBase, navigate } from './lib/router';
import { AboutPage, ContactPage, HowItWorksPage, NotFoundPage, PrivacyPage, RefundPolicyPage, SupportPage, TermsPage, TicketPage } from './pages/content';

const AdminApp = lazy(() => import('./admin/AdminApp'));

type R = [string, (p: Record<string, string>) => ReactNode];
const routes: R[] = [
  ['/', () => <HomePage />],
  ['/airtime', () => <AirtimePage />],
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

function App() {
  const { path } = useLocation();
  const isAdmin = path === '/admin' || path.startsWith('/admin/');
  usePresence(!isAdmin);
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
  <RouterProvider><AppProvider><App /></AppProvider></RouterProvider>,
);

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  window.addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch(() => {}); });
}

function GroupLanding({ slug }: { slug: string }) {
  useEffect(() => { try { localStorage.setItem('dd_grp', slug); } catch { /* private mode */ } navigate('/'); }, [slug]);
  return null;
}
