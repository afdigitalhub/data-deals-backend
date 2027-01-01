import { DayBox } from '../components/DayBox';
import { SmsReply } from '../components/SmsReply';
import { CommunityCard, CommunityFeed, CommunityPost } from './community';
import { ClaimNudge } from '../components/Claim';
import { SmallTracker } from '../components/HeroTracker';
import { DashHero, OrderTiles } from '../components/DashHero';
import { Marquee } from '../components/Marquee';
import { AgentAnnouncements } from '../components/Announcements';
import { OrderCard, type OrderCardData } from '../components/OrderCard';
import { StoreExtras, useStoreExtras, ServicePrices } from './storeservices';
import { FlyerLogo, FlyerManager, StoreFlyers, useStoreFlyers } from '../components/Flyers';
import { SpinPromoManager } from '../components/SpinPromoManager';
import { AgentRewardWheel } from '../components/AgentWheel';
import { FreeCodesManager } from '../components/FreeCodesManager';
import { FreeDataButton } from '../components/FreeData';
import { setStoreJoin } from '../lib/storejoin';
import { rememberStoreBrand, useStoreManifest } from '../lib/storebrand';
import { useInstall } from '../components/InstallBanner';
import { NotifyCard } from '../components/NotifyCard';
import { Fragment, useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { ApiError, get, patch, post, put, safeStorage } from '../lib/api';
import { useApp, type MyAgent } from '../lib/app-state';
import { NETWORK_META, dataSize, dateTime, ghs, lineName, normalizePhone } from '../lib/format';
import { Link, navigate, useLocation, usePageTitle } from '../lib/router';
import { SiteLayout } from '../components/layout';
import { useChannelOverride } from '../components/ChannelFab';
import { Alert, CopyButton, Empty, Field, Input, Loading, Modal, NetText, NetworkBadge, Select, Spinner, StatusPill, Textarea, errMsg, fieldErr } from '../components/ui';
import { NetworkPicker } from '../components/BuyWidget';
import { NumberCheckLink, SizeText, validityChip } from '../components/delivery';
import { RewardsRow } from './account';
import { BundleCard } from './shop';
import { LineCard } from '../components/LineCards';
import { NetworkBreak, onBreak } from '../components/NetworkBreak';
import { QuickPay } from '../components/QuickPay';
import { StoreActions, StorePopular, StoreSpeed } from '../components/StoreTop';
import { IcArrow, IcGift, IcBox, IcCard, IcChart, IcChat, IcCheckCircle, IcClock, IcList, IcPhone, IcSearch, IcShare, IcStore, IcTag, IcTeam, IcTrophy, IcUsers, IcWallet, IcWhatsApp, IcWifi } from '../components/icons';

const NET_NAME = (c: string) => (c === 'AT' ? 'AirtelTigo' : NETWORK_META[c]?.name || c);
const storeUrl = (slug: string | null) => `${location.origin}/store/${slug}`;
const waShare = (text: string) => `https://wa.me/?text=${encodeURIComponent(text)}`;
const num = (m: number) => (m / 100).toFixed(2);
const cedis = (v: string) => Math.round(Number(v.replace(/,/g, '')) * 100);

// ---------- Portal shell ----------
const TABS = [
  { to: '/agent', label: 'Dashboard' },
  { to: '/agent/products', label: 'Products & prices' },
  { to: '/agent/orders', label: 'Orders' },
  { to: '/agent/holds', label: 'Hold list' },
  { to: '/agent/customers', label: 'Customers' },
  { to: '/agent/messages', label: 'Messages' },
  { to: '/agent/community', label: 'Community' },
  { to: '/agent/profit', label: 'Profit & withdrawals' },
  { to: '/agent/promos', label: 'Promo codes' },
  { to: '/agent/free', label: 'Free data codes' },
  { to: '/agent/spin', label: 'My spin wheel' },
  { to: '/agent/subagents', label: 'Resellers', topOnly: true },
  { to: '/agent/leaderboard', label: 'Leaderboard' },
  { to: '/agent/flyers', label: 'My flyers' },
  { to: '/agent/sms-reply', label: 'SMS auto-reply' },
  { to: '/agent/app', label: 'Get app' },
  { to: '/support', label: 'Support center' },
  { to: '/agent/settings', label: 'Store settings' },
];

const AgentSmsReply = () => { const { agent, user } = useApp(); return <AgentShell title="SMS auto-reply">{agent?.slug ? <SmsReply key={agent.slug} store={agent.storeName || 'my data store'} link={storeUrl(agent.slug)} number={user?.phone || ''} /> : <Loading />}</AgentShell>; };

function GetStoreApp() {
  const { agent } = useApp();
  const { standalone, ios, canPrompt, install } = useInstall();
  const [done, setDone] = useState(false);
  useStoreManifest(agent?.slug);
  const link = storeUrl(agent?.slug ?? '');
  return (
    <>
      <h2 style={{ fontSize: '1.5rem' }}>Get app</h2>
      <p className="muted">Put your own store on your phone like an app. When you or your customers open it, it goes straight to <b>{agent?.storeName || 'your store'}</b> and your customers buy through you only.</p>
      {standalone || done ? <Alert kind="success">The app is on this phone. Open it from your home screen.</Alert> : (
        <>
          {canPrompt && <button className="btn btn-yellow btn-block btn-lg" onClick={async () => { if (await install()) setDone(true); }}>Install my store app</button>}
          <div className="card" style={{ marginTop: 14 }}>
            <h3 style={{ marginTop: 0 }}>{ios ? 'On iPhone (Safari)' : 'On Android (Chrome)'}</h3>
            {ios ? (
              <ol className="small" style={{ paddingLeft: 18, lineHeight: 1.7 }}><li>Open <b>your store link</b> in Safari (below).</li><li>Tap the <b>Share</b> button.</li><li>Tap <b>Add to Home Screen</b>, then <b>Add</b>.</li></ol>
            ) : (
              <ol className="small" style={{ paddingLeft: 18, lineHeight: 1.7 }}><li>Tap <b>Install my store app</b> above. If it is not there, tap the <b>three dots</b> in Chrome.</li><li>Tap <b>Install app</b> (or <b>Add to Home screen</b>).</li><li>Tap <b>Install</b>.</li></ol>
            )}
          </div>
        </>
      )}
      <div className="card" style={{ marginTop: 14 }}>
        <h3 style={{ marginTop: 0 }}>Share the app with your customers</h3>
        <p className="small muted" style={{ marginTop: 0 }}>Send them your store link. They open it and tap "Add to Home Screen". It saves your store, not ours.</p>
        <div className="mono small" style={{ wordBreak: 'break-all', marginBottom: 10 }}>{link}</div>
        <CopyButton text={link} />
      </div>
      <div style={{ marginTop: 14 }}><NotifyCard variant="settings" /></div>
      <p className="tiny muted">Announcements from us (like slow or fast delivery) show at the top of your store and reach your phone once notifications are on.</p>
    </>
  );
}

function AgentShell({ title, children }: { title: string; children: ReactNode }) {
  const offerPath = useOfferPath();
  usePageTitle(title);
  const { user, userLoaded, agent } = useApp();
  const { path } = useLocation();
  useEffect(() => { if (userLoaded && !user) navigate(`/login?next=${encodeURIComponent(path)}`, { replace: true }); }, [user, userLoaded, path]);
  const isSub = !!agent?.isSubAgent;
  // Resellers get their own colours across the whole dashboard (top bar, menu, buttons), so it never looks like the agent's.
  useEffect(() => { if (!isSub) return; document.documentElement.setAttribute('data-role', 'sub'); return () => document.documentElement.removeAttribute('data-role'); }, [isSub]);
  if (!user) return <SiteLayout><Loading /></SiteLayout>;
  if (!agent || ['pending', 'pending_payment', 'rejected'].includes(agent.status)) return <AgentHome />;
  if (agent.lapsed) return <LapsedLock agent={agent} />;
  return (
    <SiteLayout>
      <div className={`container account-layout agent-layout ${agent.isSubAgent ? "is-reseller" : "is-agent-role"}`}>
        <aside>
          <div className="agent-top">
            <div className="agent-top-id">
              {agent.isSubAgent ? <img src="/images/aig-mark.png" alt="AIG Data Solution" className="store-av" style={{ width: 44, height: 44 }} /> : <StoreAvatar name={agent.storeName || ''} logo={agent.logo} />}
              <div style={{ minWidth: 0 }}><div className="agent-top-name">{agent.storeName}</div><div className="tiny muted"><span className={`role-pill ${agent.isSubAgent ? 'is-sub' : 'is-agent'}`}>{agent.isSubAgent ? 'Reseller' : 'Agent'}</span> /store/{agent.slug}</div>{agent.isSubAgent && agent.parentName && <div className="tiny muted">Under <b className="ink">{agent.parentName}</b></div>}</div>
            </div>
            <Link to={`/store/${agent.slug}`} className="btn btn-light btn-sm">View store</Link>
          </div>
          <nav className="side-nav agent-tabs" aria-label="Agent portal">
            {TABS.filter((t) => !(t.topOnly && agent.isSubAgent) && !offerPath(t.to)).map((t) => <Link key={t.to} to={t.to} className={path === t.to || (t.to === '/agent/community' && path.startsWith(t.to)) ? 'active' : ''}>{t.label}</Link>)}
          </nav>
        </aside>
        <section style={{ minWidth: 0 }}>
          {agent.closedReason && <StoreClosedNote agent={agent} />}
          <RenewSoon agent={agent} />
          {children}
        </section>
      </div>
    </SiteLayout>
  );
}

/** "I have a code": a month voucher from the admin opens the store or renews it without payment. */
function RedeemCode() {
  const { refreshAgent } = useApp();
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (!open) return <button type="button" className="btn btn-ghost btn-sm" style={{ marginTop: 12 }} onClick={() => setOpen(true)}>I have a code</button>;
  return (
    <form style={{ marginTop: 14, textAlign: 'left' }} onSubmit={async (e) => {
      e.preventDefault(); setBusy(true); setErr(null);
      try { await post('/api/agent/redeem', { code }); await refreshAgent(); } catch (x) { setErr(errMsg(x)); } finally { setBusy(false); }
    }}>
      <Field label="Your code"><Input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="AGM-XXXX-XXXX" autoCapitalize="characters" /></Field>
      {err && <Alert>{err}</Alert>}
      <button className="btn btn-dark btn-block" disabled={busy || code.trim().length < 4}>{busy ? <Spinner /> : 'Use code'}</button>
    </form>
  );
}

/** Renew by wallet or Mobile Money / card. Used on the lock screen and on the one-week warning. */
function RenewButtons() {
  const { refreshAgent } = useApp();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const go = async (pay_with: 'wallet' | 'mobile_money') => {
    setBusy(true); setErr(null);
    try { const r = await post('/api/agent/pay', { pay_with }); if (r.payment?.authorizationUrl) { location.href = r.payment.authorizationUrl; return; } await refreshAgent(); }
    catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  return (
    <>
      <div className="row" style={{ marginTop: 12, gap: 8, flexWrap: 'wrap' }}>
        <button className="btn btn-dark" disabled={busy} onClick={() => go('wallet')}>{busy ? <Spinner /> : 'Renew from my wallet'}</button>
        <button className="btn btn-light" disabled={busy} onClick={() => go('mobile_money')}>Pay with MoMo or card</button>
      </div>
      <RedeemCode />
      {err && <div className="small" style={{ marginTop: 8, color: 'var(--danger, #b42318)' }}>{err}</div>}
    </>
  );
}

/** Monthly plan ended: the store link still sells, the owner's dashboard is locked until they renew. */
function LapsedLock({ agent }: { agent: MyAgent }) {
  usePageTitle('Renew your plan');
  return (
    <SiteLayout>
      <div className="container" style={{ maxWidth: 560, padding: '28px 0' }}>
        <div className="card" style={{ textAlign: 'center', padding: '26px 20px' }}>
          <div style={{ fontSize: '2rem' }} aria-hidden="true">🔒</div>
          <h2 style={{ margin: '8px 0 6px' }}>Your monthly plan has ended</h2>
          <p className="muted" style={{ margin: 0 }}>Your dashboard opens again as soon as you renew{agent.feeMinor > 0 && !agent.isSubAgent ? ` (${ghs(agent.feeMinor)})` : ''}. Your profit and history are safe.</p>
          <p style={{ margin: '12px 0 0' }}><b>Good news:</b> your store link still works and customers can still buy from you.</p>
          <div style={{ display: 'flex', justifyContent: 'center' }}><RenewButtons /></div>
          {agent.slug && <p className="small" style={{ marginTop: 16 }}><Link to={`/store/${agent.slug}`}>View my store</Link></p>}
        </div>
      </div>
    </SiteLayout>
  );
}

/** One week before the month ends: a calm reminder at the top of the dashboard. */
function RenewSoon({ agent }: { agent: MyAgent }) {
  if (!agent.paidUntil || !(agent.plan === 'monthly' || agent.plan === 'sub_monthly')) return null;
  const ms = new Date(agent.paidUntil).getTime() - Date.now();
  if (!(ms > 0 && ms <= 7 * 86_400_000)) return null;
  const days = Math.max(1, Math.ceil(ms / 86_400_000));
  return (
    <div style={{ marginBottom: 14 }}>
      <Alert kind="warn">
        <b>Your monthly plan ends in {days} day{days === 1 ? '' : 's'}.</b> Renew now so your dashboard stays open. Your store link keeps working either way.
        <RenewButtons />
      </Alert>
    </div>
  );
}

function StoreAvatar({ name, logo, size = 44 }: { name: string; logo: string | null; size?: number }) {
  return logo ? <img src={logo} alt="" className="store-av" style={{ width: size, height: size }} />
    : <span className="store-av" style={{ width: size, height: size, fontSize: size * 0.4 }} aria-hidden="true">{name.trim().charAt(0).toUpperCase() || 'S'}</span>;
}

function StoreClosedNote({ agent }: { agent: MyAgent }) {
  const { refreshAgent } = useApp();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const msg = agent.closedReason === 'lapsed' ? 'Your monthly plan has ended, so customers see your store as closed. Renew to open it again.'
    : agent.closedReason === 'closed' ? 'You closed your store. Customers see a "store closed" page until you open it in Store settings.'
      : agent.closedReason === 'paused' ? 'Your store has been paused by AIG Data Solution. Please contact support.' : agent.isSubAgent && agent.closedReason === 'pending' ? 'Your application was sent to your agent. Your store opens as soon as they approve you. Ask them to open Resellers and tap Approve.' : 'Your store is not open yet.';
  return (
    <div style={{ marginBottom: 14 }}>
      <Alert kind="warn">
        <div>{msg}</div>
        {agent.closedReason === 'lapsed' && <div className="row" style={{ marginTop: 10 }}>
          <button className="btn btn-dark btn-sm" disabled={busy} onClick={async () => { setBusy(true); setErr(null); try { const r = await post('/api/agent/pay', { pay_with: 'wallet' }); if (r.payment.authorizationUrl) location.href = r.payment.authorizationUrl; else await refreshAgent(); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); } }}>Renew from wallet ({ghs(agent.feeMinor)})</button>
          <button className="btn btn-light btn-sm" disabled={busy} onClick={async () => { setBusy(true); try { const r = await post('/api/agent/pay', { pay_with: 'mobile_money' }); if (r.payment.authorizationUrl) location.href = r.payment.authorizationUrl; } catch (e) { setErr(errMsg(e)); setBusy(false); } }}>Pay with MoMo</button>
        </div>}
        {err && <div style={{ marginTop: 8 }}>{err}</div>}
      </Alert>
    </div>
  );
}

// ---------- Become an agent / application status ----------
interface Programme { enabled: boolean; plan: 'free' | 'one_time' | 'monthly'; feeMinor: number; autoApprove: boolean; freeCodeEnabled?: boolean; defaultDiscountBps: number }

export function AgentHome() {
  const { user, userLoaded, agent, refreshAgent, agentPhone } = useApp();
  const { search } = useLocation();
  const feeRef = search.get('fee');
  const [prog, setProg] = useState<Programme | null>(null);
  const [hasStore, setHasStore] = useState(false);
  useEffect(() => { get('/api/agent/programme').then((r) => { setHasStore(!!r.agent); setProg(r.programme); }).catch(() => {}); }, [user?.id]);
  // Somebody who is already an agent never sees the "Become an agent" form: logged out they get the login, logged in they get their dashboard.
  // A new person on an agent's phone taps "Become an agent" on the login page (?new=1) and gets the form.
  const fresh = search.get('new') === '1'; const toLogin = userLoaded && !user && agentPhone && !fresh;
  useEffect(() => { if (toLogin) navigate(`/login?next=${encodeURIComponent('/agent' + location.search)}`, { replace: true }); }, [toLogin]);
  useEffect(() => { if (user && hasStore && !agent) refreshAgent(); }, [user, hasStore, agent, refreshAgent]);
  // Coming back from Paystack: check the fee payment until it is confirmed.
  const [feeState, setFeeState] = useState<string | null>(null);
  useEffect(() => {
    if (!feeRef || !user) return;
    let off = false; let t: number | undefined; const t0 = Date.now();
    const load = async () => { try { const r = await get(`/api/agent/fees/${feeRef}`); if (off) return; setFeeState(r.payment.status); if (r.payment.status === 'pending' && Date.now() - t0 < 10 * 60_000) t = window.setTimeout(load, 3000); else refreshAgent(); } catch { /* ignore */ } };
    load(); return () => { off = true; clearTimeout(t); };
  }, [feeRef, user, refreshAgent]);
  const isAgent = !!(userLoaded && user && agent && ['active', 'paused', 'suspended'].includes(agent.status));
  usePageTitle(isAgent ? 'Agent dashboard' : 'Become an agent');
  if (isAgent) return <AgentDashboard />;
  if (toLogin || (!userLoaded && agentPhone && !fresh) || (user && !agent && (!prog || hasStore))) return <SiteLayout><Loading /></SiteLayout>;
  return (
    <SiteLayout>
      <section className="agent-hero">
        <div className="container">
          <p className="home-kicker">AIG Data agents</p>
          <h1>Sell data and earn from every bundle</h1>
          <p className="home-lead">Get your own store link, set your own prices and keep the difference. Your profit is paid to your Mobile Money.</p>
          {userLoaded && !user && <Link to="/login?next=/agent" className="btn btn-yellow" style={{ marginTop: 14 }}>Already an agent? Log in</Link>}
        </div>
      </section>
      <div className="container agent-apply-wrap">
        {feeState && <div style={{ marginBottom: 14 }}><Alert kind={feeState === 'paid' ? 'success' : feeState === 'failed' ? 'error' : 'info'}>{feeState === 'paid' ? 'Payment received. Thank you.' : feeState === 'failed' ? 'The payment did not go through. You can try again below.' : <><Spinner /> Confirming your payment with Paystack…</>}</Alert></div>}
        {!userLoaded || !prog ? <Loading /> : !prog.enabled ? <div className="card-soft">The agent programme is not open yet. Please check back soon.</div>
          : agent?.status === 'pending' ? <ApplicationStatus agent={agent} />
            : agent?.status === 'rejected' ? <div className="card"><h2>Application not approved</h2><p className="muted">Please contact support if you think this is a mistake.</p></div>
              : agent?.status === 'pending_payment' ? <PayFee agent={agent} prog={prog} />
                : <ApplyForm prog={prog} />}
        <HowItWorks prog={prog} />
      </div>
    </SiteLayout>
  );
}

function HowItWorks({ prog }: { prog: Programme | null }) {
  return (
    <section id="how" className="how-agent">
      <h2>How it works</h2>
      <ol className="how-steps">
        <li><span className="how-n">1</span><div><b>Open your store</b><span>Choose a store name and your link, for example aigdatasolution.com/store/kofi-data.</span></div></li>
        <li><span className="how-n">2</span><div><b>Set your prices</b><span>You buy at an agent price{prog && prog.defaultDiscountBps ? ' below retail' : ''} and choose what your customers pay.</span></div></li>
        <li><span className="how-n">3</span><div><b>Share your link</b><span>Customers buy on your store with MoMo or card. We deliver the bundle.</span></div></li>
        <li><span className="how-n">4</span><div><b>Get paid</b><span>Your profit is added when each order is delivered. Withdraw to Mobile Money.</span></div></li>
      </ol>
      <p className="small muted">{prog ? prog.plan === 'free' ? `Joining is free${prog.autoApprove ? '.' : '. Our team approves new stores, usually the same day.'}` : prog.plan === 'one_time' ? `Joining costs a one-time ${ghs(prog.feeMinor)}.` : `Your store costs ${ghs(prog.feeMinor)} a month.` : ''} You can also recruit resellers and earn from their sales.</p>
    </section>
  );
}

function ApplicationStatus({ agent }: { agent: MyAgent }) {
  const { config } = useApp();
  const raw = agent.isSubAgent ? agent.parentWhatsapp : config?.business?.whatsappNumber;
  const wa = raw ? `https://wa.me/${raw.replace(/\D/g, '').replace(/^0/, '233')}?text=${encodeURIComponent(`Hello, I applied for the store ${agent.storeName || ''} (/store/${agent.slug}). Please approve me.`)}` : null;
  return (
    <div className="card apply-card">
      <span className="status-icon wait" style={{ margin: '0 0 12px' }}><IcClock /></span>
      <h2>Application received</h2>
      <p className="muted">We are checking <b className="ink">{agent.storeName}</b>{agent.isSubAgent ? '. Your agent will approve you soon.' : '. Our team usually approves new stores the same day.'} We will notify you when your store link is ready.</p>
      <div className="small muted">Your store link will be <span className="mono">/store/{agent.slug}</span></div>
      {wa && <a className="btn btn-whatsapp btn-block" style={{ marginTop: 14 }} href={wa} target="_blank" rel="noopener noreferrer"><IcWhatsApp width={18} height={18} />Chat on WhatsApp for approval</a>}
    </div>
  );
}

function PayMethodPicker({ value, onChange, walletLabel, noWallet }: { noWallet?: boolean; value: string; onChange: (v: 'wallet' | 'mobile_money' | 'card') => void; walletLabel?: string }) {
  const opts = [['wallet', 'Wallet', walletLabel || 'Pay from your wallet balance', <IcWallet key="w" />], ['mobile_money', 'Mobile Money', 'MTN MoMo, Telecel Cash or AT Money', <IcPhone key="m" />], ['card', 'Card', 'Visa or Mastercard', <IcCard key="c" />]] as const;
  return (
    <div className="stack" role="radiogroup" aria-label="Pay with">
      {opts.filter((o) => !(noWallet && o[0] === 'wallet')).map(([v, t, sub, ic]) => (
        <label key={v} className={`pay-opt ${value === v ? 'on' : ''}`}><span className="pay-opt-ic">{ic}</span><span className="pay-opt-text"><b>{t}</b><span className="small muted">{sub}</span></span><input type="radio" name="fee-method" checked={value === v} onChange={() => onChange(v)} /></label>
      ))}
    </div>
  );
}

function PayFee({ agent, prog }: { agent: MyAgent; prog: Programme }) {
  const { refreshAgent } = useApp();
  const [method, setMethod] = useState<'wallet' | 'mobile_money' | 'card'>('mobile_money');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="card apply-card">
      <h2>Pay to open {agent.storeName}</h2>
      <p className="muted">{agent.isSubAgent ? 'Your agent charges a registration fee of' : prog.plan === 'monthly' ? 'Your store plan costs' : 'The one-time joining fee is'} <b className="ink">{ghs(agent.feeMinor)}</b>{prog.plan === 'monthly' && !agent.isSubAgent ? ' a month' : ''}.</p>
      <PayMethodPicker value={method} onChange={setMethod} />
      {err && <div style={{ marginTop: 12 }}><Alert>{err}</Alert></div>}
      <button className="btn btn-yellow btn-block btn-lg" style={{ marginTop: 14 }} disabled={busy} onClick={async () => {
        setBusy(true); setErr(null);
        try { const r = await post('/api/agent/pay', { pay_with: method }); if (r.payment.authorizationUrl) { location.href = r.payment.authorizationUrl; return; } await refreshAgent(); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
      }}>{busy ? <Spinner /> : `Pay ${ghs(agent.feeMinor)}`}</button>
      {!agent.isSubAgent && <div style={{ textAlign: 'center' }}><RedeemCode /></div>}
    </div>
  );
}

export function ApplyForm({ prog, parentSlug, fee }: { prog: Programme | null; parentSlug?: string; fee?: number }) {
  const { user, refreshAgent, setUser } = useApp();
  // Somebody without an account fills everything on this one form: the account is made first, then the store.
  const [me, setMe] = useState({ full_name: '', email: '', password: '' });
  const [agree, setAgree] = useState(false);
  const [f, setF] = useState({ store_name: user ? `${user.fullName.split(' ')[0]} Data` : '', whatsapp: user?.phone || '', slug: user ? `${user.fullName.split(' ')[0]} Data`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) : '' });
  const [method, setMethod] = useState<'wallet' | 'mobile_money' | 'card'>('mobile_money');
  const [slugTouched, setSlugTouched] = useState(false);
  const [slugMsg, setSlugMsg] = useState<{ ok: boolean; reason: string | null } | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [hasCode, setHasCode] = useState(false);
  const [code, setCode] = useState('');
  const useCode = hasCode && !parentSlug && prog?.freeCodeEnabled !== false && code.trim().length >= 4;
  const amount = parentSlug ? fee ?? 0 : prog && prog.plan !== 'free' ? prog.feeMinor : 0;
  useEffect(() => {
    if (f.slug.length < 3) { setSlugMsg(null); return; }
    const t = setTimeout(() => get(`/api/agent/slug-check?slug=${encodeURIComponent(f.slug)}`).then(setSlugMsg).catch(() => {}), 350);
    return () => clearTimeout(t);
  }, [f.slug]);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(null);
    // Checked before the account is made, so nobody ends up with an account and no store because of a typing mistake.
    const bad: Record<string, string> = {};
    if (f.store_name.trim().length < 3) bad.store_name = 'Type your store name, at least 3 letters';
    if (!normalizePhone(f.whatsapp)) bad.whatsapp = 'Enter a Ghana number like 0241234567';
    if (f.slug.length < 3) bad.slug = 'Use 3 to 30 letters, numbers or dashes';
    if (!user && me.full_name.trim().length < 2) bad.full_name = 'Type your full name';
    if (!user && !/^\S+@\S+\.\S+$/.test(me.email.trim())) bad.email = 'Enter a valid email';
    if (!user && me.password.length < 8) bad.password = 'At least 8 characters, with letters and a number';
    if (Object.keys(bad).length) { setErr(new ApiError(400, 'Please check the boxes marked in red', 'validation', bad)); document.querySelector('.apply-card')?.scrollIntoView({ block: 'start', behavior: 'smooth' }); return; }
    if (!user && !agree) { setErr(new Error('Please accept the Terms and Privacy Policy')); return; }
    setBusy(true);
    try {
      if (!user) {
        const a = await post<{ user: any }>('/api/auth/register', { ...me, phone: f.whatsapp, ref: safeStorage().get('dd_refer') || undefined });
        safeStorage().remove('dd_refer'); setUser(a.user);
      }
      const r = await post('/api/agent/apply', { ...f, parent_slug: parentSlug, group_slug: safeStorage().get('dd_grp') || undefined, pay_with: amount > 0 && !useCode ? method : undefined, code: useCode ? code : undefined });
      if (r.payment?.authorizationUrl) { location.href = r.payment.authorizationUrl; return; }
      await refreshAgent(); navigate('/agent');
    } catch (e2) { setErr(e2); setBusy(false); }
  };
  return (
    <form className="card apply-card" onSubmit={submit} noValidate>
      <h2>{parentSlug ? 'Join as a reseller' : 'Become an agent'}</h2>
      {!user && <>
        <p className="small muted" style={{ margin: '0 0 14px' }}>Fill this once and your store is ready. Already have an account? <Link to={`/login?next=${encodeURIComponent(parentSlug ? `/join/${parentSlug}` : '/agent')}`} className="link">Log in</Link></p>
        <Field label="Your full name" error={fieldErr(err, 'full_name')}><Input autoComplete="name" value={me.full_name} onChange={(e) => setMe({ ...me, full_name: e.target.value })} maxLength={80} /></Field>
      </>}
      <Field label="Store name" error={fieldErr(err, 'store_name')} hint="Customers see this on your store"><Input value={f.store_name} onChange={(e) => { const v = e.target.value; setF((c) => ({ ...c, store_name: v, slug: slugTouched ? c.slug : v.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) })); }} maxLength={40} /></Field>
      <Field label="WhatsApp number" error={fieldErr(err, 'whatsapp') || fieldErr(err, 'phone')} hint="Shown on your store so customers can reach you"><Input inputMode="tel" value={f.whatsapp} onChange={(e) => setF({ ...f, whatsapp: e.target.value })} placeholder="e.g. 0241234567" /></Field>
      {!user && <>
        <Field label="Email" error={fieldErr(err, 'email')}><Input type="email" inputMode="email" autoComplete="email" value={me.email} onChange={(e) => setMe({ ...me, email: e.target.value })} /></Field>
        <Field label="Password" error={fieldErr(err, 'password')} hint="At least 8 characters, with letters and a number"><Input type="password" autoComplete="new-password" value={me.password} onChange={(e) => setMe({ ...me, password: e.target.value })} /></Field>
      </>}
      <Field label="Store link" error={fieldErr(err, 'slug') || (slugMsg && !slugMsg.ok ? slugMsg.reason : null)} hint={slugMsg?.ok ? 'This link is free' : 'Letters, numbers and dashes'}>
        <div className="prefix-input slug-input"><span>/store/</span><input value={f.slug} onChange={(e) => { setSlugTouched(true); setF({ ...f, slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') }); }} placeholder="your-store-name" maxLength={30} autoCapitalize="none" autoComplete="off" /></div>
      </Field>
      {amount > 0 && !parentSlug && prog?.freeCodeEnabled !== false && (
        <div style={{ marginTop: 14, padding: 14, border: '2px dashed var(--line-strong, #9aa3b2)', borderRadius: 12 }}>
          <b style={{ display: 'block', fontSize: 15 }}>Got a free registration code?</b>
          <p className="small muted" style={{ margin: '4px 0 10px' }}>If the owner gave you a code, type it here and you will not pay {ghs(amount)}.</p>
          {hasCode
            ? <Field label="Your free code"><Input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="AGM-XXXX-XXXX" autoCapitalize="characters" autoFocus /></Field>
            : <button type="button" className="btn btn-dark btn-block" onClick={() => setHasCode(true)}>Yes, I have a code</button>}
        </div>
      )}
      {amount > 0 && !useCode && <><div className="step-label" style={{ marginTop: 16 }}>Pay {ghs(amount)}{!parentSlug && prog?.plan === 'monthly' ? ' for one month' : ''} with</div><PayMethodPicker value={method} onChange={setMethod} noWallet={!user} /></>}
      {!user && <label className="check" style={{ marginTop: 14 }}><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /><span>I agree to the <Link to="/terms" className="link" target="_blank">Terms</Link> and <Link to="/privacy" className="link" target="_blank">Privacy policy</Link></span></label>}
      {err && !['slug', 'store_name', 'whatsapp', 'phone', 'full_name', 'email', 'password'].some((k) => fieldErr(err, k)) ? <div style={{ marginTop: 12 }}><Alert>{errMsg(err)}</Alert></div> : null}
      <button className="btn btn-yellow btn-block btn-lg" style={{ marginTop: 16 }} disabled={busy || (slugMsg !== null && !slugMsg.ok)}>{busy ? <Spinner /> : useCode ? 'Use code and open my store' : amount > 0 ? `Pay ${ghs(amount)} and open my store` : 'Open my store'}</button>
    </form>
  );
}

// ---------- Dashboard ----------
type Period = 'today' | 'week' | 'month' | 'all';
const PERIOD_LABEL: Record<Period, string> = { today: 'Today', week: 'This week', month: 'This month', all: 'All time' };

/** The owner's own colour for each tool icon. */
const TOOL_COLOR: Record<string, string> = {"/agent/community": "#0B7285", "/number-check?many=1": "#2F80B7", "/agent/products": "#0D4F38", "/agent/free": "#D6336C", "/agent/spin": "#F59F00", "/agent/messages": "#1C7ED6", "/agent/customers": "#7048E8", "/agent/subagents": "#0CA678", "/agent/promos": "#E8590C", "/agent/settings": "#495057", "/agent/flyers": "#C2255C", "/agent/sms-reply": "#1864AB", "/agent/app": "#0B7285", "/agent/profit": "#2B8A3E", "/agent/withdraw": "#2B8A3E"};
function WatchGuide() {
  const [open, setOpen] = useState(false);
  return (
    <section className="card" style={{ marginBottom: 14 }}>
      <b>How to run your store</b>
      <div className="small muted" style={{ margin: '2px 0 10px' }}>A one-minute video.</div>
      {open
        ? <video src="/videos/agent-guide.mp4" poster="/videos/agent-guide.jpg" controls autoPlay playsInline preload="metadata" style={{ width: '100%', maxHeight: 520, borderRadius: 12, background: '#000' }} />
        : <button type="button" onClick={() => setOpen(true)} aria-label="Play the video" style={{ position: 'relative', display: 'block', width: '100%', padding: 0, border: 0, background: 'none', cursor: 'pointer' }}>
            <img src="/videos/agent-guide.jpg" alt="" style={{ width: '100%', maxHeight: 360, objectFit: 'cover', borderRadius: 12, display: 'block' }} />
            <span style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center' }}><span style={{ width: 64, height: 64, borderRadius: '50%', background: 'rgba(0,0,0,.6)', color: '#fff', display: 'grid', placeItems: 'center', fontSize: 26 }}>▶</span></span>
          </button>}
    </section>
  );
}

export function AgentDashboard() {
  const offerPath = useOfferPath();
  const { agent } = useApp();
  const [d, setD] = useState<any>(null);
  const [period, setPeriod] = useState<Period>('today');
  useEffect(() => { get('/api/agent/dashboard').then(setD).catch(() => {}); }, []);
  const st = d?.stats?.[period];
  const link = storeUrl(agent?.slug ?? '');
  return (
    <AgentShell title={agent?.isSubAgent ? "Reseller dashboard" : "Agent dashboard"}>
      <DashHero onAgentPortal />
      <OrderTiles store={agent?.slug} />
      <SmallTracker />
      <DayBox role="agent" />
      <section className="dash-card pnl">
        <div className="dash-card-head"><h3>Recent store orders</h3><Link to="/agent/orders" className="link small">View all</Link></div>
        {!d ? <Loading /> : d.recentOrders.length === 0 ? <Empty icon={<IcStore />} title="No orders yet">Share your store link on WhatsApp to get your first customer.</Empty> : <AgentOrderList orders={d.recentOrders} />}
      </section>
      <section className="pnl" aria-label="Your tools">
      <div className="dash-sec-head"><h2>Quick actions</h2></div>
      <div className="agent-tools">
        {([
          ['/agent/products', agent?.isSubAgent ? 'My prices' : 'Prices', agent?.isSubAgent ? 'Your cost and your store prices' : 'Your prices and reseller prices', IcBox],
          ['/agent/free', 'Free data codes', 'Make codes for your customers', IcGift],
          ['/agent/spin', 'My spin wheel', 'Budget and your own prizes', IcTrophy],
          ['/agent/messages', 'Messages', 'Notify customers and team', IcPhone],
          ['/agent/community', 'Community', 'Ask, share and suggest', IcChat],
          ['/number-check?many=1', 'Verify numbers', 'We keep checking until they are ready', IcCheckCircle],
          ['/agent/customers', 'Customers', 'Ranked by data bought', IcUsers],
          ...(agent?.isSubAgent ? [] : [['/agent/subagents', 'Resellers', 'Team, ranking and approvals', IcTeam]]),
          ['/agent/promos', 'Promo codes', 'Discount codes for your store', IcTag],
          ['/agent/flyers', 'My flyers', 'Show your brand on your store link', IcGift],
          ['/agent/sms-reply', 'SMS auto-reply', 'Your phone answers Hi with your store link', IcChat],
          ['/agent/app', 'Get app', 'Put your store on your phone', IcPhone],
          ['/agent/settings', 'Store settings', 'ON/OFF, WhatsApp group, logo', IcStore],
          ['/agent/withdraw', 'Withdraw', 'Your profit and cash out', IcWallet],
        ] as [string, string, string, any][]).filter(([to]) => !offerPath(to)).map(([to, t, sub, Ic]) => <Link key={to} to={to} className="agent-tool" title={sub} style={{ ['--tc' as any]: TOOL_COLOR[to] || '#0D4F38' }}><span className="agent-tool-ic"><Ic width={22} height={22} /></span><b>{t}</b></Link>)}
      </div>
      </section>
      <AgentRewardWheel />
      <section className="wal-card agent-earn">
        <p className="wal-label">Profit I can still withdraw</p>
        <p className="wal-amount">{d ? <><span className="wal-cur">GHS</span>{((d.money.availableMinor + d.money.pendingMinor) / 100).toLocaleString('en-GH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</> : <span className="skeleton wal-skel" />}</p>
        <div className="earn-row">
          <div><span>Ready to withdraw</span><b>{d ? ghs(d.money.availableMinor) : '—'}</b></div>
          <div><span>Still being sent</span><b>{d ? ghs(d.money.pendingMinor) : '—'}</b></div>
          <div><span>My wallet</span><b>{d ? ghs(d.money.walletMinor ?? 0) : '—'}</b></div>
        </div>
        <div className="wal-quick">
          <Link to="/agent/profit#transfer"><span className="wq-ic"><IcWallet /></span>Move to wallet</Link>
          <Link to="/agent/withdraw"><span className="wq-ic"><IcWallet /></span>Withdraw</Link>
          <a href={waShare(`Buy cheap data from my store: ${link}`)} target="_blank" rel="noopener"><span className="wq-ic"><IcShare /></span>Share store</a>
        </div>
      </section>
      {agent?.slug && (
        <section className="card my-store-link" aria-label="Your store link">
          <b>Your store link</b>
          <div className="store-link-bar"><span className="mono">{link.replace(/^https?:\/\//, '')}</span><CopyButton text={link} label="Copy" /></div>
          <div className="row my-store-acts">
            <a href={waShare(`Buy cheap data from my store: ${link}`)} target="_blank" rel="noopener" className="btn btn-yellow btn-sm"><IcShare width={16} height={16} /> Share</a>
            <Link to={`/store/${agent.slug}`} className="btn btn-light btn-sm">View store</Link>
          </div>
          <details className="fold"><summary>My private dashboard link</summary>
            <div className="store-link-bar" style={{ marginBottom: 6 }}><span className="mono">{`${location.origin}/agent`.replace(/^https?:\/\//, '')}</span><CopyButton text={`${location.origin}/agent`} label="Copy" /></div>
            <div className="small muted">Only for you. Do not share it.</div>
          </details>
        </section>
      )}
      <AgentAnnouncements />
      <ClaimNudge />

      <section className="dash-section">
        <div className="dash-sec-head"><h2>Sales</h2></div>
        <div className="seg period-seg" role="tablist">{(Object.keys(PERIOD_LABEL) as Period[]).map((p) => <button key={p} role="tab" aria-selected={period === p} className={period === p ? 'active' : ''} onClick={() => setPeriod(p)}>{PERIOD_LABEL[p]}</button>)}</div>
        <div className="stat-grid four">
          <Stat label="Revenue" value={st ? ghs(st.revenueMinor) : null} icon={<IcChart />} />
          <Stat label="Profit" value={st ? ghs(st.profitMinor) : null} icon={<IcWallet />} />
          <Stat label="Orders" value={st ? st.orders : null} icon={<IcList />} />
          <Stat label="Customers" value={st ? st.customers : null} icon={<IcUsers />} />
        </div>
      </section>

      {d && !agent?.isSubAgent && (
        <section className="dash-section">
          <div className="dash-sec-head"><h2>Resellers</h2><Link to="/agent/subagents" className="link small">Manage</Link></div>
          <div className="stat-grid four">
            <Stat label="Active" value={d.subAgents.active} icon={<IcTeam />} />
            <Stat label="Waiting" value={d.subAgents.pending} icon={<IcClock />} />
            <Stat label="Their sales" value={ghs(d.subAgents.salesMinor)} icon={<IcChart />} />
            <Stat label="Your profit from them" value={ghs(d.money.subProfitMinor)} icon={<IcWallet />} />
          </div>
        </section>
      )}

      {agent && !agent.isSubAgent && agent.slug && (() => { const rj = `${location.origin}/join/${agent.slug}`; return (
        <div className="card recruit-card" style={{ margin: '10px 0 14px' }}>
          <b>Your recruit link</b>
          <div className="small muted" style={{ margin: '4px 0 8px' }}>For people who want to join your team.</div>
          <div className="store-link-bar flat"><span className="mono" style={{ overflowWrap: 'anywhere', whiteSpace: 'normal' }}>{rj.replace(/^https?:\/\//, '')}</span><CopyButton text={rj} label="Copy" /></div>
          <a href={waShare(`Want to earn selling data? Join my team here: ${rj}`)} target="_blank" rel="noopener" className="btn btn-whatsapp btn-block"><IcWhatsApp width={18} height={18} />Share recruit link on WhatsApp</a>
        </div>); })()}
      <RewardsRow />
      <CommunityCard />

      {d?.rank && <Link to="/agent/leaderboard" className="dash-banner"><IcTrophy /> <span>{d.rank.rank ? <><b>You are number {d.rank.rank}</b> on this week's leaderboard.</> : <><b>Make a sale this week</b> to join the leaderboard.</>}</span></Link>}

      <WatchGuide />
    </AgentShell>
  );
}

function Stat({ label, value, icon, note }: { label: string; value: string | number | null; icon: ReactNode; note?: string }) {
  return (
    <div className="stat">
      <div className="stat-top"><span className="stat-label">{label}</span><span className="stat-ic" aria-hidden="true">{icon}</span></div>
      <div className="stat-value">{value === null ? <span className="skeleton" style={{ display: 'inline-block', width: 64, height: 22 }} /> : value}</div>
      {note && <div className="tiny muted" style={{ marginTop: 2 }}>{note}</div>}
    </div>
  );
}

/** An order shows its profit once it is paid. A failed or refunded one shows none. */
const PROFIT_ON = ['delivered', 'sending', 'registering'];
function VerifyPay({ order, onDone }: { order: any; onDone?: () => void }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  if (!order.canVerify) return null;
  return (
    <div style={{ marginTop: 6 }}>
      <div className="tiny" style={{ color: 'var(--warning, #b45309)', fontWeight: 600 }}>Payment not confirmed yet</div>
      <button className="btn btn-light btn-sm" disabled={busy} onClick={async () => {
        setBusy(true); setNote(null);
        try {
          const r: any = await post(`/api/agent/orders/${order.reference}/verify-payment`, {});
          setNote(r.result === 'confirmed' || r.result === 'already_paid' ? 'Payment found. Sending now.' : r.result === 'no_payment_started' ? 'Customer did not start a payment.' : 'Not paid: Paystack has no money for this order. Please do not refund it.');
          onDone?.();
        } catch (e) { setNote(errMsg(e)); } finally { setBusy(false); }
      }}>{busy ? <Spinner /> : 'Check payment'}</button>
      {note && <div className="tiny muted">{note}</div>}
    </div>
  );
}

function AgentOrderTable({ orders, onCancel, onVerified }: { orders: any[]; onCancel?: (o: any) => void; onVerified?: () => void }) {
  return (
    <div className="table-wrap">
      <table className="table">
        <thead><tr><th>Order</th><th>Number</th><th>Network</th><th>Product</th><th className="num">Paid</th><th>Status</th><th className="num">Profit</th><th>Placed</th>{onCancel && <th />}</tr></thead>
        <tbody>{orders.map((o) => (
          <tr key={o.reference}>
            <td className="mono nowrap">{o.reference}{o.cancelled && <div className="tiny muted">cancelled by you</div>}</td>
            <td className="nowrap">{o.recipientPhone}</td>
            <td><NetworkBadge code={o.network} size="sm" /></td>
            <td>{o.dataMb ? dataSize(o.dataMb) : o.product}</td>
            <td className="num nowrap">{ghs(o.totalMinor)}</td>
            <td><StatusPill status={o.status} label={o.statusLabel} />{o.refundNote && o.refundNote !== o.statusLabel && <div className="tiny muted">{o.refundNote}</div>}<VerifyPay order={o} onDone={onVerified} /></td>
            <td className="num nowrap">{PROFIT_ON.includes(o.status) && o.profitMinor > 0 ? <b style={{ color: 'var(--success)' }}>+{ghs(o.profitMinor)}</b> : <span className="muted">—</span>}</td>
            <td className="nowrap small">{dateTime(o.createdAt)}{o.deliveredAt && <div className="tiny" style={{ color: 'var(--success)' }}>Delivered {dateTime(o.deliveredAt)}</div>}</td>
            {onCancel && <td>{o.canCancel && <button className="btn btn-light btn-sm" onClick={() => onCancel(o)}>Cancel for refund</button>}</td>}
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

/** Store orders as cards: phone, order number and times with copy buttons, and Copy all details. */
function AgentOrderCards({ orders, onCancel, onVerified }: { orders: any[]; onCancel?: (o: any) => void; onVerified?: () => void }) {
  return (
    <div className="ocard-list">{orders.map((o) => (
      <OrderCard key={o.reference} o={{ reference: o.reference, network: o.network, product: o.dataMb ? dataSize(o.dataMb) : o.product, status: o.status, statusLabel: o.statusLabel, totalMinor: o.totalMinor, phone: o.recipientPhone, createdAt: o.createdAt, deliveredAt: o.deliveredAt, paidAt: o.paidAt, note: [o.cancelled ? 'Cancelled by you' : '', o.refundNote !== o.statusLabel ? o.refundNote || '' : ''].filter(Boolean).join(' · ') || null } as OrderCardData}>
        {PROFIT_ON.includes(o.status) && o.profitMinor > 0 && <div className="ocard-line"><span className="ocard-label">Profit</span><b style={{ color: 'var(--success)' }}>+{ghs(o.profitMinor)}</b></div>}
        <VerifyPay order={o} onDone={onVerified} />
        {onCancel && o.canCancel && <button className="btn btn-light btn-sm" onClick={() => onCancel(o)}>Cancel for refund</button>}
      </OrderCard>
    ))}</div>
  );
}

function AgentOrderList({ orders, onCancel, onVerified }: { orders: any[]; onCancel?: (o: any) => void; onVerified?: () => void }) {
  return (
    <div>{orders.map((o) => (
      <div key={o.reference} className="list-row aorder">
        <NetworkBadge code={o.network} size="sm" />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontWeight: 700 }}>{o.dataMb ? dataSize(o.dataMb) : o.product} to {o.recipientPhone}</div>
          <div className="tiny muted">{o.reference}{o.cancelled ? ' · cancelled by you' : ''}</div>
          <div className="tiny muted">Placed {dateTime(o.createdAt)}{o.deliveredAt ? <> · <b style={{ color: 'var(--success)' }}>Delivered {dateTime(o.deliveredAt)}</b> ({Math.max(0, Math.round((new Date(o.deliveredAt).getTime() - new Date(o.createdAt).getTime()) / 60000))} min)</> : ''}</div>
          {onCancel && o.canCancel && <button className="btn btn-light btn-sm" style={{ marginTop: 8 }} onClick={() => onCancel(o)}>Cancel for refund</button>}
        </div>
        <div style={{ textAlign: 'right' }}>
          <div style={{ fontWeight: 800 }}>{ghs(o.totalMinor)}</div>
          <StatusPill status={o.status} label={o.statusLabel} />
          {PROFIT_ON.includes(o.status) && o.profitMinor > 0 && <div className="tiny" style={{ color: 'var(--success)', fontWeight: 700, marginTop: 2 }}>+{ghs(o.profitMinor)} profit</div>}
          {o.refundNote && o.refundNote !== o.statusLabel && <div className="tiny muted">{o.refundNote}</div>}
          <VerifyPay order={o} onDone={onVerified} />
        </div>
      </div>
    ))}</div>
  );
}

// ---------- Products & pricing ----------
export function AgentProducts({ embed }: { embed?: 'sub' } = {}) {
  const { agent } = useApp();
  const [rows, setRows] = useState<any[] | null>(null);
  const [edit, setEdit] = useState<Record<number, string>>({});
  const [target, setTarget] = useState<'sell' | 'sub'>(embed ?? 'sell');
  const [net, setNet] = useState('MTN');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [markup, setMarkup] = useState<{ mode: 'fixed' | 'percent'; value: string } | null>(null);
  const load = () => get('/api/agent/products').then((r) => { setRows(r.products); setEdit({}); }).catch(() => setRows([]));
  useEffect(() => { load(); }, []);
  const field = target === 'sell' ? 'sellMinor' : 'subPriceMinor';
  // MTN Express and MTN Instant each have their own tab.
  const extraOf = (name: string) => (rows || []).filter((r) => r.category === 'express' && lineName(r) === name);
  const extra = net === 'EXPRESS' ? 'MTN Express' : net === 'INSTANT' ? 'MTN Instant' : null;
  const list = extra ? extraOf(extra) : (rows || []).filter((r) => r.network === net && r.category !== 'express');
  const dirty = Object.keys(edit).length > 0;
  const save = async () => {
    setBusy(true); setErr(null); setMsg(null);
    try {
      const items = Object.entries(edit).map(([id, v]) => ({ product_id: Number(id), price_minor: v.trim() === '' ? null : cedis(v) }));
      const r = await put(target === 'sell' ? '/api/agent/prices' : '/api/agent/sub-prices', { items });
      setRows(r.products); setEdit({}); setMsg('Prices saved. Your store shows them now.');
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  const body = (
    <>
      {embed ? <div className="row between" style={{ marginBottom: 10 }}><p className="small muted" style={{ margin: 0, flex: '1 1 220px' }}>What each reseller pays you per bundle. You earn the difference on every bundle they deliver.</p><button className="btn btn-light btn-sm" onClick={() => setMarkup({ mode: 'fixed', value: '1' })}>Apply markup to all</button></div> : <>
      <div className="page-title-row"><h2>Products & prices</h2><button className="btn btn-light btn-sm" onClick={() => setMarkup({ mode: 'fixed', value: '1' })}>Apply markup to all</button></div>
      <p className="small muted" style={{ marginTop: -4 }}>{agent?.isSubAgent ? `Your cost is the price set by your agent${agent.parentName ? `, ${agent.parentName}` : ''}. ` : 'Your cost is what you pay us. '} Your price is what customers pay on your store. Your profit is the difference, added when each order is delivered.</p>
      </>}
      {!agent?.isSubAgent && !embed && <div className="seg" style={{ marginBottom: 12 }}><button className={target === 'sell' ? 'active' : ''} onClick={() => { setTarget('sell'); setEdit({}); }}>My store prices</button><button className={target === 'sub' ? 'active' : ''} onClick={() => { setTarget('sub'); setEdit({}); }}>Reseller prices</button></div>}
      {target === 'sub' && rows && rows.length > 0 && !rows.some((r) => r.customSub) && <div style={{ marginBottom: 12 }}><Alert kind="warn">You have not set reseller prices yet. Right now your resellers pay your own store price. Set a higher price to earn more from them, or tap Apply markup to all.</Alert></div>}
      {target === 'sub' && !embed && <div style={{ marginBottom: 12 }}><Alert kind="info">What your resellers pay per bundle. It can be lower than your own store price to give them a discount, but never below the admin price. You earn the difference from the admin price on every bundle they deliver.</Alert></div>}
      <div className="net-tabs" role="tablist">{['MTN', 'AT', 'TELECEL'].map((n) => <button key={n} role="tab" aria-selected={net === n} className={`net-tab ${net === n ? 'active' : ''}`} onClick={() => setNet(n)}><NetworkBadge code={n} size="sm" />{NET_NAME(n)}</button>)}{([['EXPRESS', 'MTN Express'], ['INSTANT', 'MTN Instant']] as const).map(([k, label]) => extraOf(label).length > 0 && <button key={k} role="tab" aria-selected={net === k} className={`net-tab exp-tab ${net === k ? 'active' : ''}`} onClick={() => setNet(k)}><NetworkBadge code="MTN" size="sm" />{label}</button>)}</div>
      {extra && <p className="small muted" style={{ margin: '0 0 10px' }}>{extra} is a separate package. Until you set your own price, your store sells it at your cost and you make no profit on it.</p>}
      <div className="card price-table">
        <div className="price-row price-head"><span>Bundle</span><span>{target === 'sub' ? 'Your price' : agent?.isSubAgent ? 'Your cost' : 'Cost'}</span><span>{target === 'sell' ? 'Your price' : 'Reseller pays'}</span><span>{target === 'sub' ? 'You earn' : 'Profit'}</span></div>
        {rows === null ? <Loading /> : list.length === 0 ? <Empty icon={<IcWifi />} title="No bundles on sale for this network" /> : list.map((p) => {
          const cur = edit[p.productId] ?? (p[field] / 100).toFixed(2);
          const val = cedis(cur);
          const floor = target === 'sub' ? p.subFloorMinor ?? p.costMinor : p.costMinor;
          const bad = Number.isFinite(val) && val < floor;
          const e = fieldErr(err, String(p.productId));
          return (
            <div key={p.productId} className="price-row">
              <span className="price-name"><b>{p.dataMb ? dataSize(p.dataMb) : p.name}</b><span className="tiny muted">{target === 'sub' ? `Admin price ${num(p.costMinor)}` : `Retail ${num(p.retailMinor)}`}</span></span>
              <span className="price-cost">{num(target === 'sub' ? (p.ownStoreMinor ?? floor) : floor)}</span>
              <span><span className={`prefix-input price-input ${bad || e ? 'is-bad' : ''}`}><span>GHS</span><input inputMode="decimal" aria-label={`Price for ${p.name}`} value={cur} onChange={(ev) => setEdit({ ...edit, [p.productId]: ev.target.value.replace(/[^\d.]/g, '') })} /></span></span>
              <span className={`price-profit ${bad ? 'is-bad' : ''}`}>{Number.isFinite(val) ? (bad ? 'Too low' : `+${num(val - p.costMinor)}`) : '—'}</span>
            </div>
          );
        })}
      </div>
      {(dirty || msg || err) ? <div className="sticky-save">
        {msg && !dirty && <Alert kind="success">{msg}</Alert>}
        {err ? <Alert>{errMsg(err)}</Alert> : null}
        {dirty && <button className="btn btn-yellow btn-block btn-lg" disabled={busy} onClick={save}>{busy ? <Spinner /> : 'Save prices'}</button>}
      </div> : null}
      <p className="tiny muted" style={{ marginTop: 10 }}>All amounts in GHS. Type a new price and press Save prices.</p>
      {!embed && <ServicePrices />}
      {markup && (
        <Modal title="Apply markup to all bundles" onClose={() => setMarkup(null)}>
          <p className="small muted" style={{ marginTop: 0 }}>Sets {target === 'sell' ? 'your store price' : 'the reseller price'} for every bundle, on every network, to your cost plus this markup.</p>
          <div className="seg" style={{ marginBottom: 12 }}><button className={markup.mode === 'fixed' ? 'active' : ''} onClick={() => setMarkup({ ...markup, mode: 'fixed' })}>Fixed GHS</button><button className={markup.mode === 'percent' ? 'active' : ''} onClick={() => setMarkup({ ...markup, mode: 'percent' })}>Percent</button></div>
          <Field label={markup.mode === 'fixed' ? 'Add (GHS) to each bundle' : 'Add (%) to each bundle'}><div className="prefix-input"><span>{markup.mode === 'fixed' ? 'GHS' : '%'}</span><input inputMode="decimal" value={markup.value} onChange={(e) => setMarkup({ ...markup, value: e.target.value.replace(/[^\d.]/g, '') })} /></div></Field>
          <button className="btn btn-dark btn-block" disabled={busy || !markup.value} onClick={async () => { setBusy(true); try { const r = await post('/api/agent/markup', { target, mode: markup.mode, value: Number(markup.value) }); setRows(r.products); setEdit({}); setMarkup(null); setMsg('Markup applied to all bundles.'); } catch (e) { setErr(e); setMarkup(null); } finally { setBusy(false); } }}>Apply to all bundles</button>
        </Modal>
      )}
    </>
  );
  return embed ? body : <AgentShell title="Products & prices">{body}</AgentShell>;
}

// ---------- Orders ----------
const ORDER_FILTERS = [['', 'All'], ['delivered', 'Delivered'], ['sending', 'Sending'], ['registering', 'Reviewing'], ['failed', 'Failed'], ['unpaid', 'Not paid']] as const;
export function AgentOrders() {
  const [filter, setFilter] = useState('');
  const [network, setNetwork] = useState('');
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  const [data, setData] = useState<any>(null);
  const [cancel, setCancel] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const load = () => get(`/api/agent/orders?status=${filter}${network ? `&network=${network}` : ''}${term ? `&q=${encodeURIComponent(term)}` : ''}`).then(setData).catch(() => setData({ orders: [] }));
  // Search while typing: on a phone nobody presses Enter.
  useEffect(() => { const v = q.trim(); if (v === term) return; const t = window.setTimeout(() => { setTerm(v); }, 400); return () => clearTimeout(t); }, [q, term]);
  useEffect(() => { setData(null); load(); }, [filter, term, network]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const t = window.setInterval(() => { if (document.visibilityState === 'visible') load(); }, 12_000); return () => clearInterval(t); }); // statuses update by themselves
  return (
    <AgentShell title="Store orders">
      <h2 style={{ fontSize: '1.5rem' }}>Orders</h2>
      <div className="chip-row" role="tablist">{ORDER_FILTERS.map(([v, l]) => <button key={v} role="tab" aria-selected={filter === v} className={`chip ${filter === v ? 'active' : ''}`} onClick={() => setFilter(v)}>{l}</button>)}</div>
      <div className="toolbar" style={{ marginBottom: 8 }}><select className="select" value={network} onChange={(e) => setNetwork(e.target.value)} aria-label="Network"><option value="">All networks</option><option value="MTN">MTN</option><option value="AT">AirtelTigo</option><option value="TELECEL">Telecel</option></select></div>
      <form className="search-row" onSubmit={(e) => { e.preventDefault(); setTerm(q.trim()); }}><input className="input" placeholder="Search phone number or order number" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search by phone number or order number" /><button className="btn btn-dark">Search</button></form>
      {msg && <div style={{ marginBottom: 12 }}><Alert kind="success">{msg}</Alert></div>}
      {!data ? <Loading /> : data.orders.length === 0 ? <div className="card"><Empty icon={<IcList />} title="No orders here" /></div> : <AgentOrderCards orders={data.orders} onCancel={setCancel} onVerified={() => setTimeout(load, 800)} />}
      {cancel && <CancelModal order={cancel} onClose={() => setCancel(null)} onDone={() => { setCancel(null); setMsg('Order cancelled. A refund request was sent to AIG Data Solution.'); load(); }} />}
    </AgentShell>
  );
}

function CancelModal({ order, onClose, onDone }: { order: any; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Modal title="Cancel this order for a refund" onClose={onClose}>
      <p className="small" style={{ marginTop: 0 }}><b>{order.reference}</b>: {order.dataMb ? dataSize(order.dataMb) : order.product} to {order.recipientPhone}. It is held while the network registers the number. Cancelling stops the delivery and asks AIG Data Solution to refund the customer.</p>
      <Field label="Reason" hint="At least 5 characters"><Textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Customer cannot wait for the number to be registered" /></Field>
      {err && <div style={{ marginBottom: 12 }}><Alert>{err}</Alert></div>}
      <button className="btn btn-dark btn-block" disabled={busy || reason.trim().length < 5} onClick={async () => { setBusy(true); setErr(null); try { await post(`/api/agent/orders/${order.reference}/cancel`, { reason }); onDone(); } catch (e) { setErr(errMsg(e)); setBusy(false); } }}>{busy ? <Spinner /> : 'Cancel order and request refund'}</button>
    </Modal>
  );
}

// ---------- Hold list ----------
function AgentHolds() {
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [cancel, setCancel] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [find, setFind] = useState('');
  const load = () => get('/api/agent/holds').then((r) => { setData(r); setErr(null); }).catch((e) => setErr(errMsg(e)));
  useEffect(() => { load(); }, []);
  return (
    <AgentShell title="Hold list">
      <div className="page-title-row"><h2>Hold list</h2><Link to="/hold-list" className="link small">Customer check page</Link></div>
      <p className="small muted" style={{ marginTop: -4 }}>Orders from your store that are waiting or registering. Your customers see these as Reviewing or Sending. You can cancel a Reviewing order for a refund.</p>
      {msg && <div style={{ marginBottom: 12 }}><Alert kind="success">{msg}</Alert></div>}
      {err && <Alert>{err}</Alert>}
      <div className="search-row"><input className="input" placeholder="Search phone number or order number" value={find} onChange={(e) => setFind(e.target.value)} aria-label="Search the hold list" /></div>
      {!data ? <Loading /> : data.orders.length === 0 ? <div className="card"><Empty icon={<IcCheckCircle />} title="Nothing on hold">Every paid order from your store is on its way or done.</Empty></div> : (
        <div className="ocard-list">{data.orders.filter((o: any) => { const t = find.trim().toUpperCase().replace(/\s/g, ''); return !t || String(o.recipient).includes(t.replace(/\D/g, '') || '@@') || o.reference.includes(t); }).map((o: any) => (
          <OrderCard key={o.reference} o={{ reference: o.reference, network: o.network, product: o.product, status: o.status, statusLabel: o.label, phone: o.recipient, createdAt: o.since, note: o.firstTime ? 'First-time number' : null } as OrderCardData}>
            {o.status === 'registering' && o.canCancel && <button className="btn btn-light btn-sm" onClick={() => setCancel({ ...o, recipientPhone: o.recipient })}>Cancel for refund</button>}
          </OrderCard>
        ))}</div>
      )}
      {cancel && <CancelModal order={cancel} onClose={() => setCancel(null)} onDone={() => { setCancel(null); setMsg('Order cancelled. A refund request was sent to AIG Data Solution.'); load(); }} />}
    </AgentShell>
  );
}

// ---------- Customers ----------
export function AgentCustomers() {
  const [list, setList] = useState<any[] | null>(null);
  useEffect(() => { get('/api/agent/customers').then((r) => setList(r.customers)).catch(() => setList([])); }, []);
  return (
    <AgentShell title="Store customers">
      <h2 style={{ fontSize: '1.5rem' }}>Customers</h2>
      <p className="small muted" style={{ marginTop: -6 }}>People who bought from your store, ranked by total data bought.</p>
      <div className="card" style={{ paddingTop: 4, paddingBottom: 4 }}>
        {list === null ? <Loading /> : list.length === 0 ? <Empty icon={<IcUsers />} title="No customers yet">Share your store link to get started.</Empty> : [...list].sort((a: any, b: any) => a.rank - b.rank).map((c: any) => (
          <div key={c.email} className="list-row">
            <span className="store-av" style={{ width: 38, height: 38, fontSize: 15 }} aria-hidden="true">#{c.rank}</span>
            <div style={{ flex: 1, minWidth: 0 }}><div style={{ fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis' }}>{c.name || c.email}</div><div className="tiny muted">{c.lastNumber} · last order {dateTime(c.lastOrderAt)}</div></div>
            <div style={{ textAlign: 'right' }}><b>{c.dataGb} GB</b><div className="tiny muted">{ghs(c.spentMinor)} · {c.orders} order{c.orders === 1 ? '' : 's'}</div></div>
          </div>
        ))}
      </div>
    </AgentShell>
  );
}

// ---------- Withdrawals ----------
const PROFIT_LABEL: Record<string, string> = { sale_profit: 'Profit from your customer', sub_profit: 'Profit from your reseller', profit_reversal: 'Profit taken back (refund)', sub_fee: 'Reseller joining fee', withdrawal: 'Withdrawal', reversal: 'Withdrawal returned', adjustment: 'Adjustment', commission: 'Commission' };
/** One place for all money: profit from own customers, profit from resellers, what can be withdrawn, and the withdraw form. */
export function AgentProfit() {
  return (
    <AgentShell title="Profit & withdrawals">
      <h2 style={{ fontSize: '1.5rem' }}>Profit & withdrawals</h2>
      <AgentMoneyBody />
    </AgentShell>
  );
}

/** Everything about an agent's money in one place (used on the Profit page and on the Wallet tab). */
export function AgentMoneyBody() {
  const { agent } = useApp();
  const [p, setP] = useState<any>(null);
  const [tAmt, setTAmt] = useState('');
  const [tErr, setTErr] = useState<unknown>(null);
  const [tMsg, setTMsg] = useState<string | null>(null);
  const [tBusy, setTBusy] = useState(false);
  const loadP = () => get('/api/agent/profit').then(setP).catch(() => {});
  useEffect(() => { loadP(); }, []);
  return (
    <>
      {p?.isSubAgent && <p className="small" style={{ margin: '-4px 0 12px' }}><span className="role-pill is-sub">Reseller</span> You are a reseller{agent?.parentName ? <> under <b>{agent.parentName}</b></> : ''}. Your profit is what you earn on your own store sales.</p>}
      <div className="grid-2" style={{ marginBottom: 14, gap: 12 }}>
        <div className="wal-card">
          <div className="small muted">My wallet</div>
          <div style={{ fontWeight: 800, fontSize: '1.8rem' }}>{p ? ghs(p.walletMinor ?? 0) : '—'}</div>
          <div className="tiny muted">Used to buy data and airtime for yourself or your customers. <Link to="/account/deposit" className="link">Add money</Link></div>
        </div>
        <div className="wal-card">
          <div className="small muted">My profit</div>
          <div style={{ fontWeight: 800, fontSize: '1.8rem' }}>{p ? ghs(p.availableMinor + p.pendingMinor) : '—'}</div>
          <div className="tiny muted">{p && p.pendingMinor > 0 ? <><b>{ghs(p.availableMinor)}</b> is ready to withdraw. <b>{ghs(p.pendingMinor)}</b> is on orders still being sent: you can withdraw it once they are delivered. If an order fails or is refunded, its profit is taken away.</> : 'Withdraw it, or move it to your wallet.'}</div>
        </div>
      </div>
      <Link to="/agent/withdraw" className="withdraw-cta">
        <span className="wc-ic"><IcWallet /></span>
        <span className="wc-tx"><b>Withdraw my profit</b><small>{p ? `${ghs(p.availableMinor)} ready to send to your Mobile Money` : 'Send your profit to Mobile Money'}</small></span>
        <span className="wc-go" aria-hidden="true">Tap</span>
      </Link>
      <form id="transfer" className="card" noValidate style={{ marginBottom: 14 }} onSubmit={async (e) => {
        e.preventDefault(); setTErr(null); setTMsg(null); setTBusy(true);
        try { const r: any = await post('/api/agent/profit/transfer', { amount_minor: cedis(tAmt) }); setTAmt(''); setTMsg(`Done. Your wallet now has ${ghs(r.walletMinor)} and your profit is ${ghs(r.profitMinor)}.`); loadP(); } catch (e2) { setTErr(e2); } finally { setTBusy(false); }
      }}>
        <h3 style={{ margin: '0 0 4px' }}>Move profit to my wallet</h3>
        <p className="small muted" style={{ marginTop: 0 }}>Want to buy data instead of withdrawing? Move your profit into your wallet, then buy as usual.</p>
        <Field label="Amount" error={fieldErr(tErr, 'amount_minor')}><div className="prefix-input"><span>GHS</span><input inputMode="decimal" value={tAmt} onChange={(e) => setTAmt(e.target.value.replace(/[^\d.]/g, ''))} placeholder="0.00" /></div></Field>
        {p && p.availableMinor > 0 && <button type="button" className="btn btn-ghost btn-sm" style={{ marginBottom: 8 }} onClick={() => setTAmt((p.availableMinor / 100).toFixed(2))}>Move all ({ghs(p.availableMinor)})</button>}
        {tErr && !fieldErr(tErr, "amount_minor") ? <Alert>{errMsg(tErr)}</Alert> : null}
        {tMsg && <p className="notice success">{tMsg}</p>}
        <button className="btn btn-yellow btn-block" disabled={tBusy || !tAmt}>{tBusy ? 'Moving…' : 'Move to wallet'}</button>
      </form>
      <div className="stat-grid four">
        <Stat label="Total profit earned" value={p ? ghs(p.ownProfitMinor + p.teamProfitMinor + p.feesMinor + p.pendingMinor) : null} icon={<IcWallet />} note={p && !p.isSubAgent && p.feesMinor > 0 ? `Includes ${ghs(p.feesMinor)} from reseller joining fees` : undefined} />
        <Stat label="Profit from my customers" value={p ? ghs(p.ownProfitMinor) : null} icon={<IcChart />} />
        {p && !p.isSubAgent && <Stat label="Profit from my resellers' sales" value={ghs(p.teamProfitMinor)} icon={<IcTeam />} />}
        {p && !p.isSubAgent && <Stat label="Reseller joining fees (your share)" value={ghs(p.feesMinor)} icon={<IcUsers />} note="Added to your profit" />}
        <Stat label="Already withdrawn" value={p ? ghs(p.withdrawnMinor) : null} icon={<IcWallet />} />
      </div>
      {p && p.waiting?.length > 0 && (
        <>
          <h3 style={{ margin: '18px 0 6px' }}>Profit on orders still being sent</h3>
          <div className="card" style={{ paddingTop: 4, paddingBottom: 4 }}>
            {p.waiting.map((w: any) => (
              <div key={w.reference} className="list-row">
                <div style={{ flex: 1, minWidth: 0 }}><b>{w.product}</b> <span className="small muted">to {w.phone}</span><div className="tiny muted"><span className="mono">{w.reference}</span> · {dateTime(w.createdAt)}</div></div>
                <b style={{ color: 'var(--warning, #b45309)' }}>+{ghs(w.profitMinor)}</b>
              </div>
            ))}
          </div>
          <p className="tiny muted">These sales are paid. The profit moves to "Ready to withdraw" when each order is delivered.</p>
        </>
      )}
      <h3 style={{ margin: '18px 0 6px' }}>Profit history</h3>
      <div className="card" style={{ paddingTop: 4, paddingBottom: 4 }}>
        {!p ? <Loading /> : p.history.length === 0 ? <Empty icon={<IcWallet />} title="No profit yet">Your profit shows here after your customers' orders are delivered.</Empty> : p.history.map((l: any) => (
          <div key={l.id} className="list-row"><div style={{ flex: 1, minWidth: 0 }}><b>{PROFIT_LABEL[l.type] || l.type}</b>{l.type === 'sub_fee' && <span className="pill pill-info" style={{ marginLeft: 8 }}>Joining fee</span>}<div className="tiny muted">{l.note || ''} · {dateTime(l.createdAt)}</div></div><b style={{ color: l.amountMinor >= 0 ? 'var(--success)' : 'inherit' }}>{l.amountMinor >= 0 ? '+' : ''}{ghs(l.amountMinor)}</b></div>
        ))}
      </div>
      <div id="withdraw" style={{ marginTop: 18 }}><AgentWithdrawals embedded /></div>
    </>
  );
}

// Defined outside the page so typing in a field never remounts it (that dropped focus after every digit).
/** One withdrawal: reference, amounts, where it goes, and a plain line saying what happened. */
function WithdrawalCard({ w }: { w: any }) {
  const [open, setOpen] = useState(false);
  const stage = w.status === 'paid' ? 'paid' : w.status === 'rejected' ? 'rejected' : 'processing';
  const ref = `WD-${String(w.id).padStart(5, '0')}`;
  const net = w.amount_minor - (w.fee_minor || 0);
  return (
    <div className={`wd-card is-${stage}`}>
      <div className="wd-top"><span className="wd-ref">{ref}</span><span className={`wd-pill is-${stage}`}>{stage === 'paid' ? 'completed' : stage === 'rejected' ? 'rejected' : 'processing'}</span></div>
      <div className="wd-mid"><div><b className="wd-amt">{ghs(w.amount_minor)}</b><div className="wd-net">Net {ghs(net)}</div></div><div className="wd-to"><b>{w.momo_network ? `${w.momo_network} MoMo` : 'Mobile Money'}</b><span>{w.momo_number}</span></div></div>
      <div className="wd-date">{dateTime(w.created_at)}</div>
      <div className="wd-note">
        {stage === 'paid' && <><b>Paid to {w.momo_number}.</b> This withdrawal was sent to your Mobile Money. Please check your MoMo messages around {dateTime(w.processed_at || w.created_at)}.</>}
        {stage === 'processing' && <><b>Processing.</b> We are sending your money by hand. This usually takes up to 24 hours. You will get a notification when it is paid.</>}
        {stage === 'rejected' && <><b>Not paid.</b> {ghs(w.amount_minor)} was returned to "Profit ready to withdraw".{w.note ? ` ${w.note}` : ''}</>}
      </div>
      <button type="button" className="wd-view" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide details' : 'View details'}</button>
      {open && <dl className="wd-details">
        <div><dt>Reference</dt><dd>{ref}</dd></div>
        <div><dt>Asked for</dt><dd>{ghs(w.amount_minor)}</dd></div>
        <div><dt>Service charge</dt><dd>{ghs(w.fee_minor || 0)}</dd></div>
        <div><dt>You receive</dt><dd>{ghs(net)}</dd></div>
        <div><dt>Account name</dt><dd>{w.momo_name || '-'}</dd></div>
        {w.payout_reference && <div><dt>MoMo transaction ID</dt><dd>{w.payout_reference}</dd></div>}
        {w.processed_at && <div><dt>{stage === 'paid' ? 'Paid on' : 'Closed on'}</dt><dd>{dateTime(w.processed_at)}</dd></div>}
      </dl>}
    </div>
  );
}

function WithdrawShell({ embedded, children }: { embedded?: boolean; children: ReactNode }) { return embedded ? <>{children}</> : <AgentShell title="Withdrawals">{children}</AgentShell>; }

/** The withdrawals themselves, with the filter. No sales and no profit here. */
function WithdrawalHistory({ d }: { d: any }) {
  const [wdFilter, setWdFilter] = useState<'all' | 'paid' | 'processing' | 'rejected'>('all');
  return (
    <>
      <div className="wd-filters" role="tablist" aria-label="Filter withdrawals">
        {([['all', 'All'], ['paid', 'Completed'], ['processing', 'Processing'], ['rejected', 'Rejected']] as const).map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={wdFilter === k} className={wdFilter === k ? 'on' : ''} onClick={() => setWdFilter(k)}>{l}</button>)}
      </div>
      {!d ? <Loading /> : d.withdrawals.length === 0 ? <div className="card"><Empty icon={<IcWallet />} title="No withdrawals yet" /></div> : d.withdrawals.filter((w: any) => wdFilter === 'all' || (wdFilter === 'processing' ? (w.status === 'requested' || w.status === 'processing') : w.status === wdFilter)).map((w: any) => <WithdrawalCard key={w.id} w={w} />)}
    </>
  );
}

/** "See my past withdrawals": only past withdrawals. */
export function PastWithdrawalsPage() {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  useEffect(() => { get('/api/agent/withdrawals').then(setD).catch(setErr); }, []);
  return (
    <AgentShell title="Past withdrawals">
      <h2 style={{ fontSize: '1.5rem' }}>Past withdrawals</h2>
      {err ? <Alert>{errMsg(err)}</Alert> : <WithdrawalHistory d={d} />}
      <div className="wd-more"><Link to="/agent/withdraw" className="link">Make a withdrawal</Link></div>
    </AgentShell>
  );
}

/** Straight to the form: what can be withdrawn and where to send it. Wallet, profit and history stay on the Profit page. */
export const WithdrawPage = () => <AgentWithdrawals only />;
export function AgentWithdrawals({ embedded, only }: { embedded?: boolean; only?: boolean } = {}) {
  const { user } = useApp();
  const [d, setD] = useState<any>(null);
  const [f, setF] = useState({ amount: '', network: 'MTN', number: user?.phone || '', name: user?.fullName || '' });
  const [auth, setAuth] = useState({ pin: '', code: '' });
  const [sec, setSec] = useState<any>(null);
  const [codeMsg, setCodeMsg] = useState<string | null>(null);
  const [setup, setSetup] = useState({ password: '', pin: '', old_pin: '' }); const [pinOpen, setPinOpen] = useState(false); const showPin = !only || pinOpen || (!!sec && !sec.hasPin && !sec.emailReady);
  const [setupMsg, setSetupMsg] = useState<{ ok: boolean; t: string } | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => get('/api/agent/withdrawals').then(setD).catch(() => {});
  const loadSec = () => get('/api/agent/withdraw-security').then(setSec).catch(() => {});
  useEffect(() => { load(); loadSec(); }, []);
  useEffect(() => { if (user) setF((cur) => ({ ...cur, number: cur.number || user.phone || '', name: cur.name || user.fullName || '' })); }, [user]);
  return (
    <WithdrawShell embedded={embedded}>
      <h2 style={{ fontSize: embedded ? '1.2rem' : '1.5rem' }}>Withdraw</h2>
      <div className="bal-strip"><span className="small muted">Available to withdraw</span><b>{d ? ghs(d.availableMinor) : '—'}</b></div>
      <form className="card" noValidate onSubmit={async (e) => {
        e.preventDefault(); setErr(null); setMsg(null); setBusy(true);
        try { await post('/api/agent/withdrawals', { amount_minor: cedis(f.amount), network: f.network, number: f.number, name: f.name, pin: auth.pin || undefined, code: auth.code || undefined }); setAuth({ pin: '', code: '' }); setMsg('Request received. Status: Processing. We pay withdrawals to Mobile Money by hand, usually within 24 hours. You will get a notification when it is paid.'); setF({ ...f, amount: '' }); load(); } catch (e2) { setErr(e2); } finally { setBusy(false); }
      }}>
        <Field label="Amount" error={fieldErr(err, 'amount_minor')} hint={d ? `Minimum ${ghs(d.minWithdrawalMinor)}${d.maxWithdrawalMinor ? `, maximum ${ghs(d.maxWithdrawalMinor)} at once` : ''}` : undefined}><div className="prefix-input"><span>GHS</span><input inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value.replace(/[^\d.]/g, '') })} placeholder="0.00" /></div></Field>
        {d && d.feeBps > 0 && (() => { const amt = cedis(f.amount); const fee = Math.round(amt * d.feeBps / 10000); return (
          <div className="wd-preview" role="status">
            <div><span>Service charge ({d.feeBps / 100}%)</span><b>{amt > 0 ? `− ${ghs(fee)}` : 'taken from each withdrawal'}</b></div>
            {amt > 0 && <div className="wd-get"><span>You will receive</span><b>{ghs(Math.max(0, amt - fee))}</b></div>}
          </div>); })()}
        <div className="grid-2" style={{ gap: 0 }}>
          <Field label="Mobile Money network"><Select value={f.network} onChange={(e) => setF({ ...f, network: e.target.value })}><option value="MTN">MTN MoMo</option><option value="TELECEL">Telecel Cash</option><option value="AT">AT Money</option></Select></Field>
          <Field label="Mobile Money number" error={fieldErr(err, 'number')}><Input inputMode="tel" value={f.number} onChange={(e) => setF({ ...f, number: e.target.value })} /></Field>
        </div>
        <Field label="Name on the account" error={fieldErr(err, 'name')}><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        {sec?.hasPin && <Field label="Withdrawal PIN" error={fieldErr(err, 'pin')}><Input type="password" inputMode="numeric" autoComplete="off" maxLength={6} value={auth.pin} onChange={(e) => setAuth({ ...auth, pin: e.target.value.replace(/\D/g, '') })} /></Field>}
        {sec?.emailReady && (
          <Field label={sec.hasPin ? 'Or the code sent to your email' : 'Code sent to your email'} error={fieldErr(err, 'code')} hint={codeMsg || (sec.hasPin ? undefined : 'Tap "Send me a code", then type it here')}>
            <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
              <Input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={auth.code} onChange={(e) => setAuth({ ...auth, code: e.target.value.replace(/\D/g, '') })} />
              <button type="button" className="btn btn-light btn-sm" onClick={async () => { setCodeMsg(null); try { const r = await post('/api/agent/withdraw-code', {}); setCodeMsg(`Code sent to ${r.email}. It works for 10 minutes.`); } catch (e3) { setCodeMsg(errMsg(e3)); } }}>Send me a code</button>
            </div>
          </Field>
        )}
        {sec && !sec.hasPin && !sec.emailReady && <Alert kind="info">Set a withdrawal PIN below before you withdraw.</Alert>}
        {msg && <div style={{ marginBottom: 12 }}><Alert kind="success">{msg}</Alert></div>}
        {err && !fieldErr(err, 'number') && !fieldErr(err, 'name') && !fieldErr(err, 'pin') && !fieldErr(err, 'code') ? <div style={{ marginBottom: 12 }}><Alert>{errMsg(err)}</Alert></div> : null}
        <button className="btn btn-yellow btn-block btn-lg" disabled={busy || !f.amount}>{busy ? <Spinner /> : f.amount ? `Withdraw ${ghs(cedis(f.amount))}${d && d.feeBps > 0 ? ` · you get ${ghs(Math.max(0, cedis(f.amount) - Math.round(cedis(f.amount) * d.feeBps / 10000)))}` : ''}` : 'Withdraw'}</button>
      </form>
      {only && <div className="wd-more">{sec && !showPin && <button type="button" className="link" onClick={() => setPinOpen(true)}>{sec.hasPin ? 'Change my PIN' : 'Set a withdrawal PIN'}</button>}<Link to="/agent/withdrawals" className="link">See my past withdrawals</Link></div>}
      {showPin && <><h3 style={{ marginTop: 20 }}>Withdrawal PIN</h3>
      <form className="card" noValidate onSubmit={async (e) => {
        e.preventDefault(); setSetupMsg(null);
        try { await post('/api/agent/withdraw-pin', { password: setup.password, pin: setup.pin, old_pin: setup.old_pin || undefined }); setSetup({ password: '', pin: '', old_pin: '' }); setSetupMsg({ ok: true, t: 'Your withdrawal PIN is saved.' }); loadSec(); } catch (e4) { setSetupMsg({ ok: false, t: errMsg(e4) }); }
      }}>
        <p className="small muted" style={{ marginTop: 0 }}>{sec?.hasPin ? 'You have a PIN. You can change it here.' : 'Set a 4 to 6 digit PIN. You will need it, or a code sent to your email, every time you withdraw.'}</p>
        {sec?.hasPin && <Field label="Current PIN"><Input type="password" inputMode="numeric" maxLength={6} value={setup.old_pin} onChange={(e) => setSetup({ ...setup, old_pin: e.target.value.replace(/\D/g, '') })} /></Field>}
        <Field label="New PIN (4 to 6 digits)"><Input type="password" inputMode="numeric" maxLength={6} value={setup.pin} onChange={(e) => setSetup({ ...setup, pin: e.target.value.replace(/\D/g, '') })} /></Field>
        <Field label="Your account password"><Input type="password" autoComplete="current-password" value={setup.password} onChange={(e) => setSetup({ ...setup, password: e.target.value })} /></Field>
        {setupMsg && <div style={{ marginBottom: 10 }}><Alert kind={setupMsg.ok ? 'success' : 'error'}>{setupMsg.t}</Alert></div>}
        <button className="btn btn-dark btn-block" disabled={setup.pin.length < 4 || !setup.password}>{sec?.hasPin ? 'Change PIN' : 'Save PIN'}</button>
      </form></>}
      {!only && <><h3 style={{ marginTop: 20 }}>Withdrawal history</h3><WithdrawalHistory d={d} /></>}
    </WithdrawShell>
  );
}

// ---------- Resellers: Team / Applications / Prices ----------
type SubTab = 'team' | 'applications' | 'prices';
const SUB_STATUS: Record<string, { pill: string; label: string }> = {
  active: { pill: 'active', label: 'Active' }, paused: { pill: 'paused', label: 'Suspended' }, removed: { pill: 'neutral', label: 'Removed' },
  pending: { pill: 'pending', label: 'Waiting for you' }, pending_payment: { pill: 'pending', label: 'Fee not paid' }, rejected: { pill: 'neutral', label: 'Rejected' }, suspended: { pill: 'suspended', label: 'Suspended by AIG Data' },
};

export function AgentSubagents() {
  const { agent } = useApp();
  const [tab, setTab] = useState<SubTab>('team');
  const [d, setD] = useState<any>(null);
  const [q, setQ] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [warn, setWarn] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [add, setAdd] = useState(false);
  const [confirm, setConfirm] = useState<{ s: any; action: 'remove' | 'reset_password' | 'block_withdrawals' } | null>(null);
  const load = () => get('/api/agent/subagents').then(setD).catch((e) => setErr(errMsg(e)));
  useEffect(() => { load(); }, []);
  const link = `${location.origin}/join/${agent?.slug}`;
  const act = async (s: any, action: string, done?: string) => {
    setErr(null); setMsg(null); setWarn(null);
    try {
      const r = await post(`/api/agent/subagents/${s.id}/${action}`);
      if (action === 'reset_password') { if (r.sent === 'not_sent') setWarn(`We could not send a reset link to ${s.storeName} right now. Ask them to use Forgot password on the log in page.`); else setMsg(`A reset link was sent to ${s.storeName} by ${r.sent === 'email' ? 'email' : 'SMS'}. You will not see it.`); }
      else if (done) setMsg(done);
      load();
    } catch (e) { setErr(errMsg(e)); }
  };
  const subs: any[] = d?.subagents ?? [];
  const team = subs.filter((s) => ['active', 'paused', 'removed', 'suspended'].includes(s.status));
  const term = q.trim().toLowerCase();
  const digits = term.replace(/\D/g, '');
  const shown = !term ? team : team.filter((s) => [s.storeName, s.name, s.slug].some((x) => String(x || '').toLowerCase().includes(term)) || (digits.length >= 3 && String(s.phone || '').includes(digits)));
  const apps = subs.filter((s) => ['pending', 'pending_payment', 'rejected'].includes(s.status));
  const waiting = apps.filter((s) => s.status === 'pending').length;
  const earned = team.reduce((a, s) => a + s.myProfitMinor + s.myFeesMinor, 0);
  return (
    <AgentShell title="Resellers">
      <div className="page-title-row"><h2>Resellers</h2><button className="btn btn-light btn-sm" onClick={() => setAdd(true)}>Add by email</button></div>
      <div className="sub-summary">
        <div><span>Team</span><b>{d ? team.filter((s) => s.status === 'active').length : '—'}</b><em>active</em></div>
        <div><span>Applications</span><b>{d ? waiting : '—'}</b><em>waiting</em></div>
        <div className="is-earn"><span>You earned</span><b>{d ? ghs(earned) : '—'}</b><em>from your resellers' sales and fees</em></div>
      </div>
      <div className="card recruit-card">
        <b>Your recruitment link</b>
        <div className="store-link-bar flat"><span className="mono">{link.replace(/^https?:\/\//, '')}</span><CopyButton text={link} label="Copy" /></div>
        <a className="btn btn-whatsapp btn-block" href={waShare(`Join my data team and open your own store: ${link}`)} target="_blank" rel="noopener"><IcWhatsApp width={18} height={18} />Share on WhatsApp</a>
      </div>
      <div className="seg sub-tabs" role="tablist" aria-label="Resellers">
        {([['team', 'Team', team.length], ['applications', 'Applications', waiting], ['prices', 'Prices', null]] as const).map(([v, l, n]) => (
          <button key={v} role="tab" aria-selected={tab === v} className={tab === v ? 'active' : ''} onClick={() => { setTab(v); setMsg(null); setWarn(null); setErr(null); }}>{l}{n ? <span className="seg-count">{n}</span> : null}</button>
        ))}
      </div>
      {msg && <div style={{ marginBottom: 12 }}><Alert kind="success">{msg}</Alert></div>}
      {warn && <div style={{ marginBottom: 12 }}><Alert kind="warn">{warn}</Alert></div>}
      {err && <div style={{ marginBottom: 12 }}><Alert>{err}</Alert></div>}

      {tab === 'team' && <>
        <div className="sub-search">
          <IcSearch width={18} height={18} aria-hidden="true" />
          <input className="input" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name, phone or store" aria-label="Search resellers" />
        </div>
        {!d ? <Loading /> : shown.length === 0 ? <div className="card"><Empty icon={<IcTeam />} title={term ? 'No match' : 'No resellers yet'}>{term ? 'Try another name, phone number or store link.' : 'Share your recruitment link. You earn on every bundle your resellers sell.'}</Empty></div> : (
          <div className="sub-list">{[...shown].sort((a: any, b: any) => (a.status === 'pending' ? -1 : 0) - (b.status === 'pending' ? -1 : 0) || b.salesMinor - a.salesMinor).map((s: any, i: number) => <SubCard key={s.id} rank={i + 1} s={s} onAct={act} onConfirm={(action) => setConfirm({ s, action })} />)}</div>
        )}
      </>}

      {tab === 'applications' && <>
        <RecruitSettings d={d} onSaved={(m) => { setMsg(m); load(); }} onError={setErr} />
        <h3 style={{ marginTop: 20 }}>Applications</h3>
        <div className="card" style={{ paddingTop: 4, paddingBottom: 4 }}>
          {!d ? <Loading /> : apps.length === 0 ? <Empty icon={<IcTeam />} title="No applications">People who open your recruitment link and apply show up here.</Empty> : apps.map((s) => (
            <div key={s.id} className="list-row" style={{ flexWrap: 'wrap' }}>
              <div style={{ flex: 1, minWidth: 160 }}><b>{s.storeName}</b><div className="tiny muted">{s.name} · {s.phone} · applied {dateTime(s.createdAt)}</div></div>
              <div className="row" style={{ gap: 8 }}>
                <StatusPill status={SUB_STATUS[s.status]?.pill || 'neutral'} label={SUB_STATUS[s.status]?.label} />
                {s.status === 'pending' && <><button className="btn btn-dark btn-sm" onClick={() => act(s, 'approve', `${s.storeName} is now on your team.`)}>Approve</button><button className="btn btn-light btn-sm" onClick={() => act(s, 'reject', 'Application rejected.')}>Reject</button></>}
              </div>
            </div>
          ))}
        </div>
        {d?.fees?.length > 0 && <>
          <h3 style={{ marginTop: 20 }}>Fees received</h3>
          <div className="card" style={{ paddingTop: 4, paddingBottom: 4 }}>{d.fees.map((f: any) => (
            <div key={f.reference} className="list-row">
              <div style={{ flex: 1, minWidth: 0 }}><b>{f.store_name}</b><div className="tiny muted">{f.kind === 'sub_renewal' ? 'Monthly fee' : 'Joining fee'} {ghs(f.amount_minor)} · {dateTime(f.paid_at)}</div></div>
              <div style={{ textAlign: 'right' }}><b className="text-earn">+{ghs(f.agent_share_minor ?? f.amount_minor)}</b>{f.platform_share_minor ? <div className="tiny muted">AIG Data {ghs(f.platform_share_minor)}</div> : null}</div>
            </div>
          ))}</div>
        </>}
      </>}

      {tab === 'prices' && <AgentProducts embed="sub" />}

      {confirm && <SubConfirm c={confirm} onClose={() => setConfirm(null)} onGo={async () => { const c = confirm; setConfirm(null); await act(c.s, c.action, c.action === 'remove' ? `${c.s.storeName} was removed. Their store is closed; their order history stays.` : c.action === 'block_withdrawals' ? `Withdrawals for ${c.s.storeName} are on hold.` : undefined); }} />}
      {add && <AddSubModal onClose={() => setAdd(false)} onDone={() => { setAdd(false); setMsg('Reseller added and active.'); load(); }} />}
    </AgentShell>
  );
}

function SubActivity({ s, onClose }: { s: any; onClose: () => void }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { get(`/api/agent/subagents/${s.id}/activity`).then(setD).catch((e) => setErr(errMsg(e))); }, [s.id]);
  return (
    <Modal title={`${s.storeName}: activity`} onClose={onClose}>
      {err && <Alert>{err}</Alert>}
      {!d && !err ? <Loading /> : d && <>
        <p className="small muted" style={{ marginTop: 0 }}>{d.sub.name} · {d.sub.phone} · {d.sub.email}<br />Joined {new Date(d.sub.joinedAt).toLocaleDateString('en-GH', { day: 'numeric', month: 'short', year: 'numeric' })} · /store/{d.sub.slug}</p>
        <b className="small">Recent orders on their store</b>
        {d.orders.length === 0 ? <p className="small muted">No orders yet.</p> : d.orders.map((o: any) => (
          <div key={o.reference} className="list-row"><span className="small" style={{ flex: 1 }}>{o.dataMb ? dataSize(o.dataMb) : o.product} · {o.recipientPhone}<span className="tiny muted"> · {new Date(o.createdAt).toLocaleDateString('en-GH', { day: 'numeric', month: 'short' })}</span></span><span className="small">{ghs(o.totalMinor)}</span><StatusPill status={o.status} label={o.statusLabel} /></div>
        ))}
        <b className="small" style={{ display: 'block', marginTop: 12 }}>What you earned from them</b>
        {d.earned.length === 0 ? <p className="small muted">Nothing yet.</p> : d.earned.map((e: any, i: number) => <div key={i} className="list-row"><span className="small" style={{ flex: 1 }}>{e.type === 'sub_fee' ? 'Joining fee' : 'Profit on a sale'}</span><b className="small" style={{ color: 'var(--success)' }}>+{ghs(e.amountMinor)}</b></div>)}
      </>}
    </Modal>
  );
}

function SubCard({ s, rank, onAct, onConfirm }: { rank?: number; s: any; onAct: (s: any, action: string, done?: string) => void; onConfirm: (a: 'remove' | 'reset_password' | 'block_withdrawals') => void }) {
  const [view, setView] = useState(false);
  const st = SUB_STATUS[s.status] || { pill: 'neutral', label: s.status };
  const removed = s.status === 'removed';
  return (
    <article className={`sub-card ${removed ? 'is-removed' : ''}`}>
      <header className="sub-card-head">
        <span className="store-av" style={{ width: 40, height: 40, fontSize: 16 }} aria-hidden="true">{(s.storeName || s.name || '?').charAt(0).toUpperCase()}</span>
        <div className="sub-card-id">
          <b>{rank && s.status === 'active' ? `#${rank} ` : ''}{s.storeName}</b>
          <span className="tiny muted">{s.name} · {s.phone} · /store/{s.slug}</span>
        </div>
        <div className="sub-card-pills">
          <StatusPill status={st.pill} label={st.label} />
          {s.withdrawalsBlocked && <StatusPill status="needs_review" label="Withdrawals on hold" />}
        </div>
      </header>
      <dl className="sub-stats">
        <div><dt>Sales</dt><dd>{ghs(s.salesMinor)}</dd></div>
        <div><dt>Delivered</dt><dd>{s.delivered}</dd></div>
        <div><dt>Data sold</dt><dd>{s.dataGb} GB</dd></div>
        <div><dt>Customers</dt><dd>{s.customers}</dd></div>
        <div><dt>Their balance</dt><dd>{ghs(s.balanceMinor)}</dd></div>
        <div className="is-earn"><dt>You earned</dt><dd>{ghs(s.myProfitMinor + s.myFeesMinor)}</dd>{s.myFeesMinor > 0 && <span className="sub-earn-split">{ghs(s.myProfitMinor)} sales · {ghs(s.myFeesMinor)} fees</span>}</div>
      </dl>
      {view && <SubActivity s={s} onClose={() => setView(false)} />}
      {removed ? <p className="tiny muted sub-removed-note">Removed from your team. Their store is closed. Their order history stays and they can still withdraw what they earned.</p> : (
        <div className="sub-actions">
          <button className="btn btn-dark btn-sm" onClick={() => setView(true)}>View activity</button>
          {s.status === 'active' && <button className="btn btn-light btn-sm" onClick={() => onAct(s, 'pause', `${s.storeName} is suspended. Their store is paused.`)}>Suspend</button>}
          {s.status === 'paused' && <button className="btn btn-dark btn-sm" onClick={() => onAct(s, 'restore', `${s.storeName} is active again.`)}>Restore</button>}
          {s.withdrawalsBlocked
            ? <button className="btn btn-light btn-sm" onClick={() => onAct(s, 'unblock_withdrawals', `${s.storeName} can withdraw again.`)}>Allow withdrawals</button>
            : <button className="btn btn-light btn-sm" onClick={() => onConfirm('block_withdrawals')}>Hold withdrawals</button>}
          <button className="btn btn-light btn-sm" onClick={() => onConfirm('reset_password')}>Reset password</button>
          <button className="btn btn-ghost btn-sm sub-remove" onClick={() => onConfirm('remove')}>Remove</button>
        </div>
      )}
    </article>
  );
}

function SubConfirm({ c, onClose, onGo }: { c: { s: any; action: 'remove' | 'reset_password' | 'block_withdrawals' }; onClose: () => void; onGo: () => void }) {
  const t = {
    remove: { title: `Remove ${c.s.storeName}?`, body: ['Their store closes straight away and they leave your team.', 'Their order history is kept, and they can still withdraw what they have earned.', 'AIG Data Solution can see this and bring them back.'], go: 'Remove from my team', danger: true },
    reset_password: { title: 'Send a password reset?', body: [`We send a one-time reset link straight to ${c.s.name} by email or SMS.`, 'You will not see the link or their password.'], go: 'Send reset link', danger: false },
    block_withdrawals: { title: `Hold withdrawals for ${c.s.storeName}?`, body: ['They keep selling and earning, but cannot request a withdrawal until you allow it again.', 'AIG Data Solution can see this and change it.'], go: 'Hold withdrawals', danger: false },
  }[c.action];
  return (
    <Modal title={t.title} onClose={onClose}>
      <ul className="sub-confirm-list">{t.body.map((b) => <li key={b}>{b}</li>)}</ul>
      <div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
        <button className="btn btn-light" onClick={onClose}>Cancel</button>
        <button className={`btn ${t.danger ? 'btn-danger' : 'btn-dark'}`} onClick={onGo}>{t.go}</button>
      </div>
    </Modal>
  );
}

function RecruitSettings({ d, onSaved, onError }: { d: any; onSaved: (m: string) => void; onError: (m: string | null) => void }) {
  const st = d?.settings;
  const [f, setF] = useState<{ fee: string; plan: 'one_time' | 'monthly'; max: string; auto: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (st && !f) setF({ fee: (st.recruitFeeMinor / 100).toFixed(2), plan: 'one_time', max: String(st.maxSubagents), auto: st.autoApprove }); }, [st, f]);
  if (!st || !f) return <div className="card"><Loading /></div>;
  const fee = cedis(f.fee || '0');
  const out = !Number.isFinite(fee) || fee < st.feeMinMinor || fee > st.feeMaxMinor;
  const platform = Number.isFinite(fee) ? Math.round((fee * st.platformBps) / 10000) : 0;
  const mine = Number.isFinite(fee) ? fee - platform : 0;
  return (
    <form className="card fee-card" noValidate onSubmit={async (e) => {
      e.preventDefault(); onError(null); setBusy(true);
      try { await patch('/api/agent/recruitment', { recruit_fee_minor: fee, recruit_plan: 'one_time', max_subagents: Number(f.max) || 0, auto_approve: f.auto }); onSaved('Joining fee and settings saved.'); } catch (x) { onError(errMsg(x)); } finally { setBusy(false); }
    }}>
      <div className="fee-card-head"><b>Joining fee for resellers</b><span className="tiny muted">{st.feeMinMinor === 0 ? `Free (GHS 0) up to ${ghs(st.feeMaxMinor)}` : `Between ${ghs(st.feeMinMinor)} and ${ghs(st.feeMaxMinor)}`}</span></div>
      <p className="tiny muted" style={{ margin: '8px 0 10px' }}>Resellers pay this once, or join free (enter 0). There are no monthly fees.</p>
      <Field label="Fee, paid once (0 = free)" error={out ? `Set a fee from ${st.feeMinMinor === 0 ? 'GHS 0 (free)' : ghs(st.feeMinMinor)} to ${ghs(st.feeMaxMinor)}` : null}>
        <div className={`prefix-input ${out ? 'is-bad' : ''}`}><span>GHS</span><input inputMode="decimal" value={f.fee} onChange={(e) => setF({ ...f, fee: e.target.value.replace(/[^\d.]/g, '') })} aria-invalid={out || undefined} /></div>
      </Field>
      <div className="split-preview" aria-live="polite">
        <div className="split-bar" aria-hidden="true"><span style={{ width: `${100 - st.platformBps / 100}%` }} /></div>
        <div className="split-legend">
          <div className="is-you"><i aria-hidden="true" /><span>You get</span><b>{out ? '—' : ghs(mine)}</b><em>{100 - st.platformBps / 100}%</em></div>
          <div><i aria-hidden="true" /><span>AIG Data</span><b>{out ? '—' : ghs(platform)}</b><em>{st.platformBps / 100}%</em></div>
        </div>
        <p className="tiny muted">{fee === 0 ? 'Joining is free. Resellers join without paying and you approve them.' : <>Every joining fee a reseller pays is split like this. Your share is added to your profit once it is paid, and shows as "Joining fee" in your history.</>}</p>
      </div>
      <div className="grid-2" style={{ gap: 0, marginTop: 6 }}>
        <Field label="Maximum resellers"><Input inputMode="numeric" value={f.max} onChange={(e) => setF({ ...f, max: e.target.value.replace(/\D/g, '') })} /></Field>
      </div>
      <label className="check" style={{ marginBottom: 12 }}><input type="checkbox" checked={f.auto} onChange={(e) => setF({ ...f, auto: e.target.checked })} /><span>Approve new resellers automatically</span></label>
      <button className="btn btn-dark btn-sm" disabled={busy || out}>{busy ? <Spinner /> : 'Save'}</button>
    </form>
  );
}

function AddSubModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ email: '', store_name: '', slug: '' });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Modal title="Add a reseller" onClose={onClose}>
      <p className="small muted" style={{ marginTop: 0 }}>They need an AIG Data Solution account first. They are added straight away, with no fee.</p>
      <Field label="Their account email" error={fieldErr(err, 'email')}><Input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
      <Field label="Store name" error={fieldErr(err, 'store_name')}><Input value={f.store_name} onChange={(e) => setF({ ...f, store_name: e.target.value })} /></Field>
      <Field label="Store link" error={fieldErr(err, 'slug')}><div className="prefix-input slug-input"><span>/store/</span><input value={f.slug} onChange={(e) => setF({ ...f, slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') })} /></div></Field>
      {err && !fieldErr(err, 'email') && !fieldErr(err, 'slug') ? <div style={{ marginBottom: 12 }}><Alert>{errMsg(err)}</Alert></div> : null}
      <button className="btn btn-dark btn-block" disabled={busy} onClick={async () => { setBusy(true); setErr(null); try { await post('/api/agent/subagents', f); onDone(); } catch (e) { setErr(e); setBusy(false); } }}>{busy ? <Spinner /> : 'Add reseller'}</button>
    </Modal>
  );
}

// ---------- Leaderboard ----------
export function AgentLeaderboard() {
  const [d, setD] = useState<any>(null);
  useEffect(() => { get('/api/agent/leaderboard').then(setD).catch(() => {}); }, []);
  const ends = d ? new Date(new Date(d.weekStart).getTime() + 6 * 86400000) : null;
  return (
    <AgentShell title="Leaderboard">
      <h2 style={{ fontSize: '1.5rem' }}>This week's top {d?.kind === 'sub' ? 'resellers' : 'agents'}</h2>
      <p className="small muted" style={{ marginTop: -6 }}>Ranked by delivered sales, Sunday to Saturday.{ends ? ` Ends ${ends.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}.` : ''}</p>
      {d && d.enabled === false && <div className="card-soft">The leaderboard is switched off at the moment.</div>}
      {d?.you && <div className="your-rank"><IcTrophy /><span>{d.you.rank ? <>You are <b>number {d.you.rank}</b> with {ghs(d.you.salesMinor)} in sales</> : <>No delivered sales yet this week</>}</span></div>}
      {d?.enabled !== false && <div className="card lb" style={{ paddingTop: 4, paddingBottom: 4 }}>
        {!d ? <Loading /> : d.enabled === false ? null : d.top.length === 0 ? <Empty icon={<IcTrophy />} title="No sales yet this week">The first delivered sale takes the top spot.</Empty> : d.top.map((t: any) => (
          <div key={`${t.rank}-${t.storeName}`} className={`lb-row ${t.isYou ? 'is-you' : ''}`}>
            <span className={`lb-rank r${t.rank}`}>{t.rank}</span>
            <span className="lb-name">{t.storeName}{t.isYou && <em>You</em>}</span>
            <span className="lb-val"><b>{ghs(t.salesMinor)}</b><span className="tiny muted">{t.orders} order{t.orders === 1 ? '' : 's'}</span></span>
          </div>
        ))}
      </div>}
    </AgentShell>
  );
}

// ---------- Promo codes ----------
export function AgentPromos() {
  const { agent } = useApp();
  const [list, setList] = useState<any[] | null>(null);
  const [f, setF] = useState({ code: '', kind: 'percent' as 'percent' | 'fixed', value: '', max_uses: '', expires: '', audience: 'customers' as 'customers' | 'subagents' });
  const [err, setErr] = useState<unknown>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => get('/api/agent/promos').then((r) => setList(r.promos)).catch(() => setList([]));
  useEffect(() => { load(); }, []);
  return (
    <AgentShell title="Promo codes">
      <h2 style={{ fontSize: '1.5rem' }}>Promo codes</h2>
      <p className="small muted" style={{ marginTop: -6 }}>{agent?.isSubAgent ? 'Give your customers a discount on your store. It comes out of your profit, so your price never goes below your cost.' : 'Give your customers or your resellers a discount. It comes out of your own profit, so no price ever goes below cost.'}</p>
      <form className="card" noValidate onSubmit={async (e) => {
        e.preventDefault(); setErr(null); setMsg(null); setBusy(true);
        try {
          await post('/api/agent/promos', { code: f.code, kind: f.kind, value: Number(f.value), max_uses: f.max_uses ? Number(f.max_uses) : null, expires_at: f.expires ? new Date(f.expires + 'T23:59:59Z').toISOString() : null, audience: f.audience });
          setMsg(`Code ${f.code.toUpperCase()} is ready to share${f.audience === 'subagents' ? ' with your resellers' : ''}.`); setF({ code: '', kind: f.kind, value: '', max_uses: '', expires: '', audience: f.audience }); load();
        } catch (e2) { setErr(e2); } finally { setBusy(false); }
      }}>
        <b>New promo code</b>
        {!agent?.isSubAgent && <div className="seg" role="group" aria-label="Who the code is for" style={{ margin: '10px 0 2px' }}>
          <button type="button" className={f.audience === 'customers' ? 'active' : ''} onClick={() => setF({ ...f, audience: 'customers' })}>For my customers</button>
          <button type="button" className={f.audience === 'subagents' ? 'active' : ''} onClick={() => setF({ ...f, audience: 'subagents' })}>For my resellers</button>
        </div>}
        {f.audience === 'subagents' && <p className="tiny muted" style={{ margin: '6px 0 0' }}>Your resellers use it when they buy bundles at their cost on their own store. The discount comes out of what you earn on that bundle.</p>}
        <div className="grid-2" style={{ gap: 0, marginTop: 10 }}>
          <Field label="Code" error={fieldErr(err, 'code')} hint="Letters and numbers, e.g. KOFI10"><Input value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') })} maxLength={20} autoCapitalize="characters" /></Field>
          <Field label="Discount" error={fieldErr(err, 'value')}>
            <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
              <div className="seg" style={{ flexShrink: 0 }}><button type="button" className={f.kind === 'percent' ? 'active' : ''} onClick={() => setF({ ...f, kind: 'percent' })}>%</button><button type="button" className={f.kind === 'fixed' ? 'active' : ''} onClick={() => setF({ ...f, kind: 'fixed' })}>GHS</button></div>
              <Input inputMode="decimal" value={f.value} onChange={(e) => setF({ ...f, value: e.target.value.replace(/[^\d.]/g, '') })} placeholder={f.kind === 'percent' ? 'e.g. 5' : 'e.g. 1.00'} />
            </div>
          </Field>
          <Field label="Usage limit (optional)" hint="How many orders can use it"><Input inputMode="numeric" value={f.max_uses} onChange={(e) => setF({ ...f, max_uses: e.target.value.replace(/\D/g, '') })} placeholder="No limit" /></Field>
          <Field label="Expires (optional)"><Input type="date" value={f.expires} onChange={(e) => setF({ ...f, expires: e.target.value })} /></Field>
        </div>
        {msg && <div style={{ marginBottom: 12 }}><Alert kind="success">{msg}</Alert></div>}
        {err && !fieldErr(err, 'code') && !fieldErr(err, 'value') ? <div style={{ marginBottom: 12 }}><Alert>{errMsg(err)}</Alert></div> : null}
        <button className="btn btn-dark" disabled={busy || !f.code || !f.value}>{busy ? <Spinner /> : 'Create code'}</button>
      </form>
      <h3 style={{ marginTop: 20 }}>Your codes</h3>
      <div className="card" style={{ paddingTop: 4, paddingBottom: 4 }}>
        {list === null ? <Loading /> : list.length === 0 ? <Empty icon={<IcTag />} title="No promo codes yet" /> : list.map((p) => (
          <div key={p.id} className="list-row" style={{ flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 160 }}><span className="promo-code">{p.code}</span>{p.audience === 'subagents' && <span className="pill pill-dark" style={{ marginLeft: 6 }}>Resellers</span>}<div className="tiny muted" style={{ marginTop: 4 }}>{p.kind === 'percent' ? `${p.value}% off` : `${ghs(Math.round(p.value * 100))} off`} · used {p.uses}{p.maxUses ? ` of ${p.maxUses}` : ''} times{p.expiresAt ? ` · ends ${new Date(p.expiresAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}` : ''}</div></div>
            <div className="row" style={{ gap: 8 }}><StatusPill status={p.active ? 'active' : 'paused'} label={p.active ? 'On' : 'Off'} /><button className="btn btn-light btn-sm" onClick={async () => { await patch(`/api/agent/promos/${p.id}`, { active: !p.active }); load(); }}>{p.active ? 'Turn off' : 'Turn on'}</button></div>
          </div>
        ))}
      </div>
    </AgentShell>
  );
}

/** The agent's date of birth: the app and the owners send a greeting on the day. */
function BirthdayCard() {
  const { agent, refreshAgent } = useApp();
  const [v, setV] = useState(agent?.birthDate || '');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const today = new Date().toISOString().slice(0, 10);
  return (
    <form className="card" style={{ marginBottom: 12 }} noValidate onSubmit={async (e) => {
      e.preventDefault(); setBusy(true); setErr(null); setMsg(null);
      try { await put('/api/agent/birthday', { birth_date: v }); await refreshAgent(); setMsg('Saved. We will wish you on your day.'); } catch (x) { setErr(x); } finally { setBusy(false); }
    }}>
      <b>Your birthday</b>
      <p className="tiny muted" style={{ margin: '4px 0 10px' }}>On your birthday the app sends you a greeting and the team is told to wish you well.</p>
      <Field label="Date of birth" error={fieldErr(err, 'birth_date')}><Input type="date" value={v} max={today} onChange={(e) => setV(e.target.value)} /></Field>
      {msg && <div style={{ margin: '8px 0' }}><Alert kind="success">{msg}</Alert></div>}
      {err && !fieldErr(err, 'birth_date') ? <div style={{ margin: '8px 0' }}><Alert>{errMsg(err)}</Alert></div> : null}
      <button className="btn btn-dark" disabled={busy || !v}>{busy ? <Spinner /> : agent?.birthDate ? 'Update birthday' : 'Save birthday'}</button>
    </form>
  );
}

/** A different link for each post (WhatsApp status, Facebook, TikTok...). All of them open the same store. */
function PostLinks({ base }: { base: string }) {
  const KEY = 'dd_post_links';
  const [name, setName] = useState('');
  const [list, setList] = useState<string[]>(() => { try { return JSON.parse(safeStorage().get(KEY) || '[]'); } catch { return []; } });
  const keep = (l: string[]) => { setList(l); try { safeStorage().set(KEY, JSON.stringify(l)); } catch { /* ignore */ } };
  const tag = (n: string) => n.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);
  const urlFor = (n: string) => `${base}?post=${tag(n)}`;
  const add = () => { const n = name.trim().slice(0, 40); if (!tag(n) || list.some((x) => tag(x) === tag(n))) return; keep([n, ...list].slice(0, 30)); setName(''); };
  return (
    <div className="card" style={{ marginBottom: 12 }}>
      <b>A different link for each post</b>
      <p className="small muted" style={{ margin: '4px 0 10px' }}>Give each post a name, like "Facebook Monday" or "TikTok video". You get its own link that opens your store. Use a new link for every post.</p>
      <div className="row" style={{ gap: 8, marginBottom: 10 }}>
        <input id="post-link-name" style={{ flex: 1, minWidth: 0 }} className="input" value={name} maxLength={40} placeholder="Name of the post" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} />
        <button type="button" className="btn btn-dark btn-sm" disabled={!tag(name)} onClick={add}>Make link</button>
      </div>
      {list.map((n) => (
        <div key={n} style={{ borderTop: '1px solid var(--line, #e5e5df)', padding: '10px 0' }}>
          <div className="small"><b>{n}</b></div>
          <div className="store-link-bar flat" style={{ margin: '6px 0' }}><span className="mono" style={{ overflowWrap: 'anywhere', whiteSpace: 'normal' }}>{urlFor(n).replace(/^https?:\/\//, '')}</span><CopyButton text={urlFor(n)} label="Copy" /></div>
          <div className="row" style={{ gap: 8 }}>
            <a className="btn btn-whatsapp btn-sm" href={waShare(`Buy cheap data from my store: ${urlFor(n)}`)} target="_blank" rel="noopener"><IcWhatsApp width={16} height={16} />Share</a>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => keep(list.filter((x) => x !== n))}>Remove</button>
          </div>
        </div>
      ))}
    </div>
  );
}

// ---------- Store settings ----------
export function AgentSettings() {
  const { agent, refreshAgent } = useApp();
  const [f, setF] = useState<{ store_name: string; whatsapp: string; store_open: boolean; logo: string | null; spin_enabled: boolean; invite_enabled: boolean; whatsapp_group: string; store_description: string } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);
  useEffect(() => { if (agent && !f) setF({ store_name: agent.storeName || '', whatsapp: agent.whatsapp || '', store_open: agent.storeOpen, logo: agent.logo, spin_enabled: agent.spinEnabled !== false, invite_enabled: agent.inviteEnabled !== false, whatsapp_group: agent.whatsappGroup || '', store_description: agent.description || '', app_color: agent.appColor || '' }); }, [agent, f]);
  const link = storeUrl(agent?.slug ?? '');
  const pickLogo = (file: File | undefined) => {
    if (!file) return;
    if (file.size > 100_000) { setErr(new Error('Use a picture under 100 KB')); return; }
    const r = new FileReader(); r.onload = () => setF((cur) => (cur ? { ...cur, logo: String(r.result) } : cur)); r.readAsDataURL(file);
  };
  return (
    <AgentShell title="Store settings">
      <h2 style={{ fontSize: '1.5rem' }}>Store settings</h2>
      <div className="card recruit-card" style={{ marginBottom: 12 }}>
        <b>Your store link</b>
        <div className="store-link-bar flat"><span className="mono" style={{ overflowWrap: 'anywhere', whiteSpace: 'normal' }}>{link.replace(/^https?:\/\//, '')}</span><CopyButton text={link} label="Copy" /></div>
        <a className="btn btn-whatsapp btn-block" href={waShare(`Buy cheap data from my store: ${link}`)} target="_blank" rel="noopener"><IcWhatsApp width={18} height={18} />Share on WhatsApp</a>
      </div>
      {agent && !agent.isSubAgent && agent.slug && (
        <div className="card recruit-card" style={{ marginBottom: 12 }}>
          <b>Your recruit link (for resellers)</b>
          <div className="store-link-bar flat"><span className="mono" style={{ overflowWrap: 'anywhere', whiteSpace: 'normal' }}>{`${location.host}/join/${agent.slug}`}</span><CopyButton text={`${location.origin}/join/${agent.slug}`} label="Copy" /></div>
        </div>
      )}
      <PostLinks base={link} />
      <BirthdayCard />
      {f && <form className="card" noValidate onSubmit={async (e) => { e.preventDefault(); setErr(null); setMsg(null); try { await patch('/api/agent/store', { ...f, logo: f.logo }); await refreshAgent(); setMsg('Saved'); } catch (e2) { setErr(e2); } }}>
        <label className="switch-row" style={{ marginBottom: 14 }}>
          <span className="switch-label">Store is open</span>
          <span className={`switch ${f.store_open ? 'on' : ''}`}><input type="checkbox" role="switch" checked={f.store_open} onChange={(e) => setF({ ...f, store_open: e.target.checked })} /><span className="switch-track" aria-hidden="true"><span className="switch-knob" /></span><span className="switch-state" aria-hidden="true">{f.store_open ? 'On' : 'Off'}</span></span>
        </label>
        <label className="switch-row" style={{ marginBottom: 6 }}>
          <span className="switch-label">Spin & win for my buyers</span>
          <span className={`switch ${f.spin_enabled ? 'on' : ''}`}><input type="checkbox" role="switch" checked={f.spin_enabled} onChange={(e) => setF({ ...f, spin_enabled: e.target.checked })} /><span className="switch-track" aria-hidden="true"><span className="switch-knob" /></span><span className="switch-state" aria-hidden="true">{f.spin_enabled ? 'On' : 'Off'}</span></span>
        </label>
        <p className="tiny muted" style={{ margin: '0 0 14px' }}>After paying, your customers spin the wheel. They win free data only from the budget you put in here. If you do not buy spins for them, they see "Try again" and nothing is taken from your profit.</p>
        <label className="switch-row" style={{ marginBottom: 6 }}>
          <span className="switch-label">Invite a friend discount</span>
          <span className={`switch ${f.invite_enabled ? 'on' : ''}`}><input type="checkbox" role="switch" checked={f.invite_enabled} onChange={(e) => setF({ ...f, invite_enabled: e.target.checked })} /><span className="switch-track" aria-hidden="true"><span className="switch-knob" /></span></span>
        </label>
        <p className="tiny muted" style={{ margin: '0 0 14px' }}>When your customer invites a friend who buys for the first time on your store, the customer gets a discount on their next order. It is paid from your profit on that friend's sale, never more than that profit. Turn it off to stop it.</p>
        <Field label="Store name" error={fieldErr(err, 'store_name')}><Input value={f.store_name} onChange={(e) => setF({ ...f, store_name: e.target.value })} maxLength={40} /></Field>
        <Field label="WhatsApp number" error={fieldErr(err, 'whatsapp')}><Input inputMode="tel" value={f.whatsapp} onChange={(e) => setF({ ...f, whatsapp: e.target.value })} /></Field>
        <Field label="Store description" error={fieldErr(err, 'store_description')} hint="Write what you want people to read when they see your link on WhatsApp, and at the top of your store. Up to 160 characters.">
          <Textarea rows={3} maxLength={160} value={f.store_description} onChange={(e) => setF({ ...f, store_description: e.target.value })} placeholder="Cheap MTN, Telecel and AirtelTigo data. Pay with MoMo, delivered in minutes." />
        </Field>
        <div className="link-preview" aria-label="How your link looks when shared">
          <div className="link-preview-cap">How your link looks on WhatsApp</div>
          <div className="link-preview-card">
            <img src="/images/aig-app-icon.png" alt="" />
            <div><b>{f.store_name || 'Your store'} | Cheap data bundles</b><span>{f.store_description.trim() || `Buy MTN, Telecel and AirtelTigo data from ${f.store_name || 'your store'}. Pay with Mobile Money and get it in minutes.`}</span><em>{location.host}</em></div>
          </div>
        </div>
        <Field label="Your WhatsApp group or channel link (optional)" error={fieldErr(err, 'whatsapp_group')} hint="Customers see a Join button on your store, instead of the AIG Data group. Paste the invite link from WhatsApp."><Input inputMode="url" value={f.whatsapp_group} onChange={(e) => setF({ ...f, whatsapp_group: e.target.value })} placeholder="https://chat.whatsapp.com/..." /></Field>
        <div className="field"><span className="label">App colour</span>
          <div className="row" style={{ flexWrap: 'wrap', gap: 10 }}>
            {['', '#303F9F', '#512DA8', '#C2185B', '#D32F2F', '#E64A19', '#00796B', '#455A64'].map((c) => (
              <button key={c || 'default'} type="button" aria-label={c ? `Colour ${c}` : 'Default colour'} aria-pressed={f.app_color === c} onClick={() => setF({ ...f, app_color: c })} style={{ width: 36, height: 36, borderRadius: '50%', border: f.app_color === c ? '3px solid var(--ink)' : '2px solid var(--line)', background: c || '#303F9F', cursor: 'pointer' }} />
            ))}
          </div>
          <span className="hint">The colour of the phone app your customers install from your link. Save, and the app follows.</span>
        </div>
        <div className="field"><span className="label">Logo (optional)</span>
          <div className="row"><StoreAvatar name={f.store_name} logo={f.logo} size={56} /><label className="btn btn-light btn-sm">Choose picture<input type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => pickLogo(e.target.files?.[0])} /></label>{f.logo && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setF({ ...f, logo: null })}>Remove</button>}</div>
          <span className="hint">Square PNG or JPG, under 100 KB</span>
        </div>
        {msg && <div style={{ marginBottom: 12 }}><Alert kind="success">{msg}</Alert></div>}
        {err && !fieldErr(err, 'store_name') && !fieldErr(err, 'whatsapp') ? <div style={{ marginBottom: 12 }}><Alert>{errMsg(err)}</Alert></div> : null}
        <button className="btn btn-dark">Save store settings</button>
      </form>}
      <p className="tiny muted" style={{ marginTop: 14 }}>Your store link cannot be changed, so links you already shared keep working.{agent?.plan === 'monthly' && agent.paidUntil ? ` Your plan is paid until ${dateTime(agent.paidUntil)}.` : ''}</p>
    </AgentShell>
  );
}

// ---------- Public store ----------
interface StoreProduct { id: number; network: string; name: string; dataMb: number | null; validity: string | null; category?: string | null; priceMinor: number }

export function StorePage({ slug }: { slug: string }) {
  useStoreManifest(slug);
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [net, setNet] = useState<string | null>('MTN');
  useChannelOverride(d ? d.store?.whatsappGroup || '' : undefined);
  const [phone, setPhone] = useState('');
  const [pick, setPick] = useState<number | null>(null);
  const flyers = useStoreFlyers(slug);
  const closePick = useCallback(() => setPick(null), []);
  useEffect(() => { get(`/api/store/${encodeURIComponent(slug)}`).then((r) => { setStoreJoin(r.store?.joinSlug || null); if (r.store) rememberStoreBrand(r.store); setD(r); }).catch((e) => setErr(errMsg(e))); return () => setStoreJoin(null); }, [slug]);
  usePageTitle(d?.store?.storeName || 'Store');
  const { config } = useApp();
  const extras = useStoreExtras(slug, !!d && !d.store?.closedReason);
  const all: StoreProduct[] = useMemo(() => d?.products || [], [d]);
  const netCodes: string[] = useMemo(() => { const c = (config?.networks || []).map((n) => n.code); return (c.length ? c : ['MTN', 'TELECEL', 'AT']).filter((code) => all.some((p) => p.network === code)); }, [config, all]);
  // The network tabs follow the scrolling: MTN, then Telecel, then AirtelTigo, all on one page.
  useEffect(() => {
    if (!d || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((es) => { const v = es.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0]; if (v) setNet((v.target as HTMLElement).dataset.net || null); }, { rootMargin: '-130px 0px -60% 0px' });
    document.querySelectorAll('.store-net').forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [d, netCodes, extras]);
  const jump = (code: string) => { setNet(code); document.getElementById(`store-net-${code}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
  if (err) return <SiteLayout><div className="container section"><Empty icon={<IcStore />} title="Store not found">{err}</Empty><div className="row" style={{ justifyContent: 'center' }}><Link to="/" className="btn btn-dark">Go to AIG Data Solution</Link></div></div></SiteLayout>;
  if (!d) return <SiteLayout><Loading /></SiteLayout>;
  const s = d.store; const asLogo = !s.logo && !s.closedReason ? flyers[0] : undefined;
  const wa = s.whatsapp ? `https://wa.me/233${String(s.whatsapp).replace(/\D/g, '').replace(/^0/, '')}` : null;
  return (
    <SiteLayout>
            {s.joinSlug && !s.ownStore && <Link to={`/join/${s.joinSlug}`} className="store-join"><IcTeam width={18} height={18} /><span><b>Become a reseller</b> and earn on every sale</span><em>Join</em></Link>}
      <section className="store-hero">
        <div className="container store-hero-inner">
          {asLogo ? <FlyerLogo flyer={asLogo} name={s.storeName} /> : <StoreAvatar name={s.storeName} logo={s.logo} size={64} />}
          <div style={{ minWidth: 0 }}><h1>{s.storeName}</h1><p><NetText tone="dark">Data bundles for MTN, Telecel and AirtelTigo</NetText></p>{s.whatsappGroup && <a className="store-wa" href={s.whatsappGroup} target="_blank" rel="noopener noreferrer"><IcWhatsApp width={15} height={15} />Join our WhatsApp group</a>}</div>
        </div>
        {!s.closedReason && <div className="container"><StoreActions slug={s.slug} mashup={!!extras && extras.mashup.length > 0} /><FreeDataButton storeSlug={s.slug} /></div>}
      </section>
      <div className="container store-body">
        {s.closedReason ? (
          <div className="card-elev status-hero">
            <div className="status-icon wait"><IcStore /></div>
            <h2>This store is closed for now</h2>
            <p className="muted" style={{ maxWidth: '38ch', margin: '0 auto 16px' }}>{s.storeName} is not taking orders at the moment. You can still buy data on the main AIG Data Solution website.</p>
            <div className="row" style={{ justifyContent: 'center' }}><Link to="/data-bundles" className="btn btn-yellow">Buy on AIG Data</Link>{wa && <a href={wa} className="btn btn-light" target="_blank" rel="noopener"><IcWhatsApp width={18} height={18} />Message the store</a>}</div>
          </div>
        ) : (
          <>
          <StoreFlyers list={asLogo ? flyers.slice(1) : flyers} />
            {all.some((p) => p.category === 'express') && <div className="lcs in-store">{(['instant', 'express'] as const).map((l) => { const ex = all.filter((p) => p.category === 'express' && lineName(p) === (l === 'instant' ? 'MTN Instant' : 'MTN Express')); return ex.length > 0 && <LineCard key={l} line={l} from={Math.min(...ex.map((p) => p.priceMinor))} onOpen={() => document.getElementById(`store-${l}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })} />; })}</div>}
          <StoreSpeed network={[net ?? 'MTN', ...netCodes].find((c) => netCodes.includes(c) && !onBreak(all as any, c)) ?? net ?? 'MTN'} />
          <StorePopular list={all} onPick={setPick} />
          <div className="store-shop" id="store-buy">
            <h2 className="store-shop-h">Buy data</h2>
            {s.description && <p className="store-desc">{s.description}</p>}
            <p className="muted store-shop-sub">Pick a bundle, type the number and pay.</p>
            <Link to={`/store/${s.slug}/bulk`} className="store-many"><IcList width={20} height={20} /><span><b>Buying for many numbers?</b><small>Paste your list and pay once</small></span><em aria-hidden="true">›</em></Link>
            <div className="store-tabs"><NetworkPicker value={net} onChange={jump} /></div>
            <p className="store-facts"><span>{all.length} bundle{all.length === 1 ? '' : 's'}</span><span>Fast delivery</span><span>Pay with MoMo</span></p>
            {all.length === 0 ? <div className="card-soft small">No bundles in this store yet.</div> : netCodes.map((code) => {
              const items = all.filter((p) => p.network === code && p.category !== 'express');
              const extras2 = code === 'MTN' ? ([['store-express', 'MTN Express'], ['store-instant', 'MTN Instant']] as const).map(([id, label]) => ({ id, label, ex: all.filter((p) => p.category === 'express' && lineName(p) === label) })).filter((x) => x.ex.length > 0) : [];
              return (
                <Fragment key={code}>{items.length > 0 && <section id={`store-net-${code}`} data-net={code} className="store-net">
                  <div className="store-net-head"><NetworkBadge code={code} /><h3>{NET_NAME(code)}</h3><span>{items.length} bundle{items.length === 1 ? '' : 's'}</span></div>
                  <NetworkBreak code={code} list={all as any} onPick={jump} url={s.whatsappGroup} store />
                  <div className="bcard-grid store-grid">
                    {items.map((p) => <BundleCard key={p.id} p={{ ...p, feeMinor: 0 } as any} onBuy={() => setPick(p.id)} />)}
                  </div>
                </section>}
                {extras2.map(({ id, label, ex }) => <section key={id} id={id} data-net="MTN" className="store-net">
                  <div className="store-net-head"><NetworkBadge code="MTN" /><h3>{label}</h3><span>{ex.length} bundle{ex.length === 1 ? '' : 's'}</span></div>
                  <p className="small muted" style={{ margin: '-4px 0 10px' }}>A separate MTN package with its own prices.</p>
                  <div className="bcard-grid store-grid">
                    {ex.map((p) => <BundleCard key={p.id} p={{ ...p, feeMinor: 0 } as any} onBuy={() => setPick(p.id)} />)}
                  </div>
                </section>)}
                {code === 'MTN' && extras && <StoreExtras slug={s.slug} x={extras} />}</Fragment>
              );
            })}
            <Link to={`/store/${s.slug}/numbers`} className="store-many"><IcCheckCircle width={20} height={20} /><span><b>Verify many numbers</b><small>We keep checking until they are ready</small></span><em aria-hidden="true">›</em></Link>
            <div style={{ marginTop: 12 }}><NumberCheckLink network={net} /></div>
            <p className="tiny muted" style={{ textAlign: 'center', margin: '14px 0 0' }}>Pay with Mobile Money or card.</p>
            {pick && (() => { const sel = all.find((p) => p.id === pick); return sel ? <QuickPay key={sel.id} slug={s.slug} phone={phone} setPhone={setPhone} onClose={closePick} item={{ id: sel.id, network: sel.network, priceMinor: sel.priceMinor, validity: (sel as any).validity ?? null, express: sel.category === 'express', title: sel.category === 'express' || !sel.dataMb ? sel.name : `${NET_NAME(sel.network)} ${dataSize(sel.dataMb)}` }} /> : null; })()}
          </div>
          </>
        )}
        {wa && !s.closedReason && <a className="btn btn-whatsapp btn-block" style={{ marginTop: 14 }} href={wa} target="_blank" rel="noopener"><IcWhatsApp width={18} height={18} />Chat with {s.storeName} on WhatsApp</a>}
        <div className="row" style={{ justifyContent: 'center', marginTop: 16 }}><Link to={`/track?store=${encodeURIComponent(s.slug)}`} className="link small">Track an order</Link></div>
      </div>
      {!s.closedReason && <div className="store-mq"><Marquee lead={`Welcome to ${s.storeName}`} /></div>}
    </SiteLayout>
  );
}

// ---------- Recruitment page ----------
export function JoinPage({ slug }: { slug: string }) {
  const { agent } = useApp();
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { get(`/api/join/${encodeURIComponent(slug)}`).then((r) => setD(r.team)).catch((e) => setErr(errMsg(e))); }, [slug]);
  usePageTitle(d ? `Join ${d.storeName}` : 'Join a team');
  return (
    <SiteLayout>
      <section className="agent-hero">
        <div className="container">
          <p className="home-kicker">Reseller invitation</p>
          <h1>{d ? `Join ${d.storeName} and sell data as a reseller` : 'Join a data team'}</h1>
          <p className="home-lead">Get your own store link, set your own prices and earn on every bundle you sell.</p>
        </div>
      </section>
      <div className="container agent-apply-wrap">
        {err ? <Empty icon={<IcTeam />} title="This link is not active">{err}</Empty> : !d ? <Loading /> : d.full ? <div className="card-soft">This team is full right now. Ask {d.storeName} to make room.</div>
          : agent ? <div className="card apply-card"><h2>You already have a store</h2><p className="muted">You are already an agent on AIG Data Solution.</p><Link to="/agent" className="btn btn-dark">Go to my store</Link></div>
            : <ApplyForm prog={null} parentSlug={slug} fee={d.feeMinor} />}
        {d && <div className="join-facts">
          <div><IcCheckCircle /><span>{d.feeMinor ? `Registration fee ${ghs(d.feeMinor)}${', paid once'}` : 'Free to join'}</span></div>
          <div><IcCheckCircle /><span>{d.autoApprove ? 'You can start selling straight away' : `${d.storeName} approves new members`}</span></div>
          <div><IcCheckCircle /><span>Withdraw your profit to Mobile Money</span></div>
        </div>}
      </div>
    </SiteLayout>
  );
}

/** Pages of an offer the owner closed for everybody. */
function useOfferPath() { const { config } = useApp(); const o = config?.offers; return (p: string) => (p === '/agent/spin' && o?.spin === false) || (p === '/agent/promos' && o?.promo === false) || (p === '/agent/free' && o?.free === false); }
const OfferClosed = () => <AgentShell title="Closed for now"><Empty icon={<IcTag />} title="This is closed for now">AIG Data has closed it for everyone for a while. Your codes, budget and settings are kept, and they work again when it opens.</Empty></AgentShell>;

export function AgentRoute({ path }: { path: string }) {
  const offerPath = useOfferPath();
  if (path === '/agent/products') return <AgentProducts />;
  if (path === '/agent/orders') return <AgentOrders />;
  if (path === '/agent/holds') return <AgentHolds />;
  if (path === '/agent/customers') return <AgentCustomers />;
  if (path === '/agent/withdraw') return <WithdrawPage />;
  if (path === '/agent/withdrawals') return <PastWithdrawalsPage />;
  if (path === '/agent/profit') return <AgentProfit />;
  if (path === '/agent/subagents') return <AgentSubagents />;
  if (path === '/agent/leaderboard') return <AgentLeaderboard />;
  if (path === '/agent/settings') return <AgentSettings />;
  if (path === '/agent/sms-reply') return <AgentSmsReply />;
  if (path === '/agent/app') return <AgentShell title="Get app"><GetStoreApp /></AgentShell>;
  if (path === '/agent/flyers') return <AgentShell title="My flyers"><h2 style={{ fontSize: '1.5rem' }}>My flyers</h2><FlyerManager /></AgentShell>;
  if (path === '/agent/messages') return <AgentMessages />;
  if (path === '/agent/community') return <AgentShell title="Community"><CommunityFeed base="/agent/community" /></AgentShell>;
  if (path.startsWith('/agent/community/')) return <AgentShell title="Community"><CommunityPost base="/agent/community" id={path.slice(17)} /></AgentShell>;
  if (path === '/agent/spin' && offerPath(path)) return <OfferClosed />;
  if (path === '/agent/spin') return <AgentShell title="My spin wheel"><h2 style={{ fontSize: '1.5rem' }}>My spin wheel</h2><SpinPromoManager /></AgentShell>;
  if (path === '/agent/free' && offerPath(path)) return <OfferClosed />;
  if (path === '/agent/free') return <AgentShell title="Free data codes"><h2 style={{ fontSize: '1.5rem' }}>Free data codes</h2><FreeCodesManager /></AgentShell>;
  if (path === '/agent/promos' && offerPath(path)) return <OfferClosed />;
  if (path === '/agent/promos') return <AgentPromos />;
  return <AgentHome />;
}

export function AgentMessages() {
  const { agent } = useApp();
  const [aud, setAud] = useState<'subagents' | 'subagent' | 'customers' | 'customer'>('customers');
  const [target, setTarget] = useState('');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [subs, setSubs] = useState<any[]>([]);
  const [custs, setCusts] = useState<any[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    get('/api/agent/customers').then((r) => setCusts(r.customers)).catch(() => {});
    if (agent && !agent.isSubAgent) get('/api/agent/subagents').then((r) => setSubs(r.subagents.filter((x: any) => x.status === 'active'))).catch(() => {});
  }, [agent?.id]);
  const canTeam = !!agent && !agent.isSubAgent;
  const opts: [typeof aud, string][] = [['customers', 'All customers'], ['customer', 'One customer'], ...(canTeam ? [['subagents', 'All resellers'] as [typeof aud, string], ['subagent', 'One reseller'] as [typeof aud, string]] : [])];
  const one = aud === 'customer' ? custs.find((c) => c.email === target) : aud === 'subagent' ? subs.find((x) => String(x.id) === target) : null;
  const waNum = aud === 'customer' ? one?.lastNumber : aud === 'subagent' ? one?.phone : null;
  const wa = waNum ? `https://wa.me/233${String(waNum).replace(/\D/g, '').replace(/^0/, '')}?text=${encodeURIComponent(body)}` : null;
  const send = async (e: FormEvent) => {
    e.preventDefault(); setErr(null); setMsg(null); setBusy(true);
    try { const r = await post('/api/agent/message', { audience: aud, target: target || undefined, title, body }); setMsg(`Sent to ${r.sent} ${r.sent === 1 ? 'person' : 'people'}. They see it in their notifications.`); setBody(''); setTitle(''); } catch (e2) { setErr(e2); } finally { setBusy(false); }
  };
  return (
    <AgentShell title="Messages">
      <h2 style={{ fontSize: '1.5rem' }}>Messages</h2>
      <p className="small muted" style={{ marginTop: -6 }}>Send a notice to your customers or your team. People with an account see it in their notifications. For anyone else, use the WhatsApp button.</p>
      <form className="card" noValidate onSubmit={send}>
        <Field label="Send to"><Select value={aud} onChange={(e) => { setAud(e.target.value as typeof aud); setTarget(''); }}>{opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
        {aud === 'customer' && <Field label="Customer"><Select value={target} onChange={(e) => setTarget(e.target.value)}><option value="">Choose a customer</option>{custs.map((c) => <option key={c.email} value={c.email}>{c.name || c.email} · {c.lastNumber}</option>)}</Select></Field>}
        {aud === 'subagent' && <Field label="Reseller"><Select value={target} onChange={(e) => setTarget(e.target.value)}><option value="">Choose a reseller</option>{subs.map((x) => <option key={x.id} value={x.id}>{x.storeName}</option>)}</Select></Field>}
        <Field label="Title" error={fieldErr(err, 'title')}><Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} placeholder="e.g. New prices today" /></Field>
        <Field label="Message" error={fieldErr(err, 'body')}><Textarea value={body} onChange={(e) => setBody(e.target.value)} maxLength={500} rows={4} /></Field>
        {msg && <div style={{ marginBottom: 12 }}><Alert kind="success">{msg}</Alert></div>}
        {err && !fieldErr(err, 'title') && !fieldErr(err, 'body') ? <div style={{ marginBottom: 12 }}><Alert>{errMsg(err)}</Alert></div> : null}
        <div className="row"><button className="btn btn-dark" disabled={busy || ((aud === 'customer' || aud === 'subagent') && !target)}>{busy ? <Spinner /> : 'Send notification'}</button>{wa && body.trim() && <a className="btn btn-whatsapp" href={wa} target="_blank" rel="noopener"><IcWhatsApp width={18} height={18} />Send on WhatsApp</a>}</div>
      </form>
    </AgentShell>
  );
}
