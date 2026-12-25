import { AgentAnnouncements } from '../components/Announcements';
import { Marquee } from '../components/Marquee';
import { AgentMoneyBody } from './agent';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { del, get, patch, post } from '../lib/api';
import { rememberedOrders, useApp } from '../lib/app-state';
import { NETWORK_META, dataSize, dateOnly, dateTime, ghs, timeAgo } from '../lib/format';
import { Link, navigate, useLocation, usePageTitle } from '../lib/router';
import { SiteLayout } from '../components/layout';
import { TrackForm } from './track';
import { NotifyCard } from '../components/NotifyCard';
import { ClaimNudge } from '../components/Claim';
import { DashHero, OrderTiles } from '../components/DashHero';
import { MembershipSection, SecurityLinkCard } from './membership';
import { twiGreeting } from '../lib/greeting';
import { OrderCard, copyToClipboard, orderDetailsText, type OrderCardData } from '../components/OrderCard';
import { Alert, CopyButton, Empty, Field, Input, Loading, NetworkBadge, Select, Spinner, StatusPill, errMsg, fieldErr } from '../components/ui';
import { IcGift, IcSpin, IcTag, IcTrophy, IcAlert as IcAlert2, IcArrow, IcCart, IcArrowDown, IcArrowUp, IcBookmark, IcBox, IcCard, IcChat, IcClock, IcDeposit, IcList, IcPhone, IcPlus, IcReceipt, IcTrash, IcWallet, IcWifi } from '../components/icons';

const TABS = [
  { to: '/account', label: 'Overview' },
  { to: '/account/transactions', label: 'Wallet', also: '/account/deposit' },
  { to: '/account/orders', label: 'Orders' },
  { to: '/account/inbox', label: 'Inbox' },
  { to: '/account/tickets', label: 'Support tickets' },
  { to: '/account/profile', label: 'Profile & security' },
];

export function AccountShell({ children, title }: { children: ReactNode; title: string }) {
  usePageTitle(title);
  const { user, userLoaded, agent, logout } = useApp();
  const { path } = useLocation();
  useEffect(() => { if (userLoaded && !user) navigate(`/login?next=${encodeURIComponent(path)}`, { replace: true }); }, [user, userLoaded, path]);
  if (!user) return <SiteLayout><Loading /></SiteLayout>;
  const tabs: { to: string; label: string; also?: string }[] = [...TABS.slice(0, 5), { to: '/agent', label: agent && agent.status !== 'rejected' ? 'My agent store' : 'Become a reseller' }, TABS[5], { to: '/account/profile', label: 'Profile' }, { to: '/account/security', label: 'Security' }];
  return (
    <SiteLayout>
      <div className="container account-layout">
        <aside>
          <div className="acct-hello" style={{ marginBottom: 12 }}><div style={{ fontWeight: 800, fontSize: '1.15rem' }}>{user.fullName}</div><div className="small muted">{user.email}</div></div>
          <nav className="side-nav" aria-label="Account">{tabs.map((t) => <Link key={t.to} to={t.to} className={path === t.to || path === t.also || (t.to !== '/account' && path.startsWith(t.to)) ? 'active' : ''}>{t.label}</Link>)}</nav>
          <button className="btn btn-ghost btn-sm acct-logout" style={{ marginTop: 10 }} onClick={async () => { await logout(); navigate('/'); }}>Log out</button>
        </aside>
        <section style={{ minWidth: 0 }}>{children}</section>
      </div>
    </SiteLayout>
  );
}

interface OrderRow { reference: string; productId?: number | null; status: string; statusLabel: string; refundNote?: string | null; kind: string; network: string; product: any; recipientPhone: string; totalMinor: number; faceValueMinor: number | null; createdAt: string; isTest: boolean }
const productText = (o: { kind: string; product: any; faceValueMinor: number | null }) => o.kind === 'data' ? `${o.product?.data_mb ? dataSize(o.product.data_mb) : o.product?.name} data` : `${ghs(o.faceValueMinor)} airtime`;

function OrderList({ orders }: { orders: OrderRow[] }) {
  return (
    <div>
      {orders.map((o) => {
        const again = o.kind === 'data' && o.productId && !o.isTest && o.status === 'delivered';
        return (
          <div key={o.reference}>
            <Link to={`/order/${o.reference}`} className="list-row">
              <NetworkBadge code={o.network} size="sm" />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 700 }}>{productText(o)} → {o.recipientPhone} {o.isTest && <span className="tag-test">TEST</span>}</div>
                <div className="tiny muted">{o.reference} · {dateTime(o.createdAt)}</div>
              </div>
              <div style={{ textAlign: 'right' }}><div style={{ fontWeight: 800 }}>{ghs(o.totalMinor)}</div><StatusPill status={o.status} label={o.statusLabel} />{o.refundNote && <div className="tiny muted" style={{ marginTop: 2 }}>{o.refundNote}</div>}</div>
            </Link>
            {again && <div style={{ padding: '0 0 10px', display: 'flex', justifyContent: 'flex-end' }}><Link to={`/checkout?${new URLSearchParams({ product: String(o.productId), network: o.network, phone: o.recipientPhone })}`} className="btn btn-outline btn-sm">Buy again</Link></div>}
          </div>
        );
      })}
    </div>
  );
}

interface Dashboard { balanceMinor: number; ordersToday: number; dataTodayMb: number; spentTodayMinor: number; totalDepositsMinor: number; inProgress: number; totalOrders: number; recentOrders: OrderRow[] }

/** 2048 MB -> "2 GB", 1536 -> "1.5 GB", 0 -> "0 GB" */
const gb = (mb: number) => `${+(mb / 1024).toFixed(2)} GB`;
const cedis = (minor: number) => (minor / 100).toLocaleString('en-GH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function Stat({ label, value, icon, wide = false }: { label: string; value: string | number | null; icon: ReactNode; wide?: boolean }) {
  return (
    <div className={`stat ${wide ? 'wide' : ''}`}>
      <div className="stat-top"><span className="stat-label">{label}</span><span className="stat-ic" aria-hidden="true">{icon}</span></div>
      <div className="stat-value">{value === null ? <span className="skeleton" style={{ display: 'inline-block', width: 64, height: 22 }} /> : value}</div>
    </div>
  );
}

const BUY_NETWORKS = [
  { code: 'MTN', name: 'MTN', sub: 'Data bundles' },
  { code: 'AT', name: 'AirtelTigo', sub: 'Data bundles' },
  { code: 'TELECEL', name: 'Telecel', sub: 'Data bundles' },
] as const;

export function AccountHome() {
  const { config } = useApp();
  const [d, setD] = useState<Dashboard | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => { get('/api/account/dashboard').then((r) => setD(r.dashboard)).catch(() => setFailed(true)); }, []);
  const walletOn = config?.wallet?.enabled !== false;
  return (
    <AccountShell title="My account">
      <DashHero />
      <AgentAnnouncements url="/api/public/announcements" />
      <NotifyCard variant="dashboard" />
      {failed && <div style={{ marginBottom: 16 }}><Alert kind="warn">We could not load your figures. Check your connection and refresh the page.</Alert></div>}
      {d && d.inProgress > 0 && (
        <Link to="/account/orders" className="dash-banner"><IcClock /> <span><b>{d.inProgress} order{d.inProgress > 1 ? 's' : ''} on the way.</b> Tap to follow {d.inProgress > 1 ? 'them' : 'it'} live.</span> <IcArrow /></Link>
      )}
      <OrderTiles />

      <section className="dash-section">
        <div className="dash-sec-head"><h2>Today</h2><span className="small muted">{new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}</span></div>
        <div className="stat-grid">
          <div className="stat stat-balance wide">
            <div className="stat-top"><span className="stat-label">Wallet balance</span>{walletOn && <Link to="/account/deposit" className="btn btn-dark btn-sm"><IcPlus width={16} height={16} />Deposit</Link>}</div>
            <div className="stat-value stat-money">{d ? <><span className="cur">GHS</span>{cedis(d.balanceMinor)}</> : <span className="skeleton" style={{ display: 'inline-block', width: 96, height: 26 }} />}</div>
          </div>
          <Stat label="Orders today" value={d ? d.ordersToday : null} icon={<IcBox />} />
          <Stat label="GB sold today" value={d ? gb(d.dataTodayMb) : null} icon={<IcWifi />} />
          <Stat label="Spent today" value={d ? ghs(d.spentTodayMinor) : null} icon={<IcCard />} />
          <Stat label="Total deposits" value={d ? ghs(d.totalDepositsMinor) : null} icon={<IcDeposit />} />
        </div>
      </section>
      <div className="dash-mq"><Marquee /></div>

      <ClaimNudge />
      <RewardsRow />

      <section className="dash-card">
        <div className="dash-card-head"><h3>Recent orders</h3><Link to="/account/orders" className="link small">See all orders</Link></div>
        {!d ? (failed ? <Empty icon={<IcList />} title="Orders unavailable">Refresh the page to try again.</Empty> : <Loading />) : d.recentOrders.length ? <OrderList orders={d.recentOrders} /> : <Empty icon={<IcList />} title="No orders yet">Your purchases will appear here. <Link to="/data-bundles" className="link">Buy your first bundle</Link></Empty>}
      </section>

    </AccountShell>
  );
}

// ---------- Wallet: deposit ----------
export function AccountDeposit() {
  const { config } = useApp();
  const { search } = useLocation();
  const ref = search.get('ref');
  const min = config?.wallet?.minDepositMinor ?? 100;
  const max = config?.wallet?.maxDepositMinor ?? 500000;
  const [balance, setBalance] = useState<number | null>(null);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<'mobile_money' | 'card'>('mobile_money');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [momo, setMomo] = useState<any[]>([]);
  const [momoId, setMomoId] = useState<number | null>(null);
  useEffect(() => { get('/api/account/wallet?pageSize=1').then((r) => setBalance(r.balanceMinor)).catch(() => {}); }, []);
  useEffect(() => { get('/api/account/momo').then((r) => { setMomo(r.momo); if (r.momo[0]) setMomoId(Number(r.momo[0].id)); }).catch(() => {}); }, []);
  const minor = Math.round(Number(amount.replace(/,/g, '')) * 100);
  const valid = Number.isFinite(minor) && minor >= min && minor <= max;
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(null);
    if (!valid) return setErr(`Enter an amount between ${ghs(min)} and ${ghs(max)}`);
    setBusy(true);
    try {
      const r = await post<{ authorizationUrl: string }>('/api/account/wallet/deposits', { amount_minor: minor, payment_method: method, ...(method === 'mobile_money' && momoId ? { momo_id: momoId } : {}) });
      location.href = r.authorizationUrl; // Paystack's secure page
    } catch (e2) { setErr(errMsg(e2)); setBusy(false); }
  };
  if (ref) return <AccountShell title="Wallet top-up"><DepositResult reference={ref} /></AccountShell>;
  return (
    <AccountShell title="Deposit">
      <div className="page-title-row"><h2>Deposit</h2>{balance !== null && <span className="small muted">Balance <b className="ink">{ghs(balance)}</b></span>}</div>
      <p className="muted small" style={{ marginTop: -6 }}>Add money to your wallet with Mobile Money or card, then buy bundles in one tap.</p>
      {config?.wallet && !config.wallet.enabled ? <Alert kind="info">Wallet top-ups are switched off right now. You can still buy with Mobile Money at checkout.</Alert> : (
        <form className="card" onSubmit={submit} noValidate>
          <label className="step-label" htmlFor="dep-amount" style={{ display: 'block' }}>Amount</label>
          <div className="prefix-input"><span>GHS</span><input id="dep-amount" inputMode="decimal" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} autoComplete="off" /></div>
          <div className="amount-chips" style={{ marginBottom: 6 }}>
            {[1000, 2000, 5000, 10000, 20000].filter((v) => v >= min && v <= max).map((v) => <button type="button" key={v} className={`chip ${minor === v ? 'active' : ''}`} onClick={() => setAmount(String(v / 100))}>GHS {v / 100}</button>)}
          </div>
          <p className="tiny muted" style={{ margin: '0 0 16px' }}>From {ghs(min)} up to {ghs(max)} per deposit.</p>
          <div className="step-label">Pay with</div>
          <div className="stack" role="radiogroup" aria-label="Pay with" style={{ marginBottom: 16 }}>
            {([['mobile_money', 'Mobile Money', 'MTN MoMo, Telecel Cash or AT Money', <IcPhone key="m" />], ['card', 'Card', 'Visa or Mastercard', <IcCard key="c" />]] as const).map(([val, title, sub, icon]) => (
              <label key={val} className={`pay-opt ${method === val ? 'on' : ''}`}>
                <span className="pay-opt-ic">{icon}</span>
                <span className="pay-opt-text"><b>{title}</b><span className="small muted">{sub}</span></span>
                <input type="radio" name="dep-method" checked={method === val} onChange={() => setMethod(val)} />
              </label>
            ))}
          </div>
          {method === 'mobile_money' && momo.length > 0 && (
            <div style={{ marginBottom: 16 }}>
              <div className="step-label">Pay from</div>
              <div className="amount-chips">{momo.map((m) => <button type="button" key={m.id} className={`chip ${momoId === Number(m.id) ? 'active' : ''}`} onClick={() => setMomoId(Number(m.id))}>{m.label ? `${m.label} · ` : ''}{m.number}</button>)}</div>
              <p className="tiny muted" style={{ margin: '6px 0 0' }}>Enter this number on the secure payment page. <Link to="/account/profile#momo" className="link">Manage saved numbers</Link></p>
            </div>
          )}
          {err && <div style={{ marginBottom: 12 }}><Alert>{err}</Alert></div>}
          <button className={`btn btn-yellow btn-block btn-lg${busy ? ' pay-wait' : ''}`} disabled={busy}>{busy ? <><Spinner /> Opening secure payment…</> : valid ? `Deposit ${ghs(minor)}` : 'Deposit'}</button>
          <p className="tiny muted" style={{ margin: '12px 0 0', textAlign: 'center' }}>You confirm the payment on Paystack's secure page. The money is added as soon as Paystack confirms it, usually within seconds.</p>
        </form>
      )}
      <div className="row" style={{ marginTop: 16 }}><Link to="/account/transactions" className="link small">See your wallet transactions</Link></div>
    </AccountShell>
  );
}

function DepositResult({ reference }: { reference: string }) {
  const [d, setD] = useState<{ deposit: { reference: string; amountMinor: number; status: 'credited' | 'pending' | 'failed'; isTest: boolean }; balanceMinor: number } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const started = useState(() => Date.now())[0];
  useEffect(() => {
    let timer: number | undefined; let off = false;
    const load = async () => {
      try {
        const r = await get(`/api/account/wallet/deposits/${encodeURIComponent(reference)}`);
        if (off) return;
        setD(r); setErr(null);
        if (r.deposit.status === 'pending' && Date.now() - started < 15 * 60_000) timer = window.setTimeout(load, 3000);
      } catch (e) { if (!off) setErr(errMsg(e)); }
    };
    load();
    return () => { off = true; clearTimeout(timer); };
  }, [reference, started]);
  if (err && !d) return <Empty icon={<IcWallet />} title="Top-up not found">{err}</Empty>;
  if (!d) return <Loading text="Checking your top-up…" />;
  const st = d.deposit.status;
  return (
    <div className="card-elev status-hero">
      <div className={`status-icon ${st === 'credited' ? 'ok' : st === 'failed' ? 'bad' : 'wait'}`}>{st === 'credited' ? <IcArrowDown /> : st === 'failed' ? <IcAlert2 /> : <IcClock />}</div>
      <h1 style={{ fontSize: '1.5rem', marginBottom: 6 }}>{st === 'credited' ? `${ghs(d.deposit.amountMinor)} added to your wallet` : st === 'failed' ? 'Top-up not completed' : 'Confirming your payment'}</h1>
      <p className="muted" style={{ maxWidth: '40ch', margin: '0 auto 14px' }}>{st === 'credited' ? `Your new balance is ${ghs(d.balanceMinor)}. You can now pay for bundles straight from your wallet.` : st === 'failed' ? 'No money was added. If you were charged, contact support with the reference below and we will sort it out.' : 'Approve the prompt on your phone if you have not yet. This page updates by itself.'}</p>
      <div className="small muted" style={{ marginBottom: 16 }}>Reference <span className="mono">{d.deposit.reference}</span>{d.deposit.isTest && <span className="tag-test" style={{ marginLeft: 8 }}>TEST</span>}</div>
      {st === 'pending' && <div className="row tiny muted" style={{ justifyContent: 'center', marginBottom: 12 }}><Spinner /> Checking with Paystack…</div>}
      <div className="row" style={{ justifyContent: 'center' }}>
        {st === 'credited' ? <Link to="/data-bundles" className="btn btn-yellow">Buy data</Link> : <Link to="/account/deposit" className="btn btn-yellow">Try again</Link>}
        <Link to="/account" className="btn btn-light">Back to dashboard</Link>
      </div>
    </div>
  );
}

// ---------- Wallet: transactions ----------
interface Txn { id: string; type: 'deposit' | 'purchase' | 'refund' | 'adjustment'; label: string; amountMinor: number; status: 'completed' | 'pending' | 'failed'; orderReference: string | null; depositReference: string | null; note: string | null; createdAt: string }

export function AccountTransactions() {
  const [data, setData] = useState<{ balanceMinor: number; transactions: Txn[]; total: number; pageSize: number } | null>(null);
  const [pg, setPg] = useState(1);
  const { agent } = useApp();
  const isAgent = !!agent && ['active', 'paused'].includes(agent.status);
  useEffect(() => { get(`/api/account/wallet?page=${pg}`).then(setData).catch(() => setData({ balanceMinor: 0, transactions: [], total: 0, pageSize: 20 })); }, [pg]);
  return (
    <AccountShell title="Transactions">
      {isAgent && (
        <>
          <div className="page-title-row"><h2>{agent?.isSubAgent ? 'Reseller wallet' : 'Agent wallet'}</h2><Link to="/account/deposit" className="btn btn-yellow btn-sm"><IcPlus width={16} height={16} />Deposit</Link></div>
          <AgentMoneyBody />
          <h3 style={{ margin: '22px 0 8px' }}>Wallet transactions</h3>
        </>
      )}
      {!isAgent && <div className="page-title-row"><h2>Transactions</h2><Link to="/account/deposit" className="btn btn-yellow btn-sm"><IcPlus width={16} height={16} />Deposit</Link></div>}
      {!isAgent && <div className="bal-strip"><span className="small muted">Wallet balance</span><b>{data ? ghs(data.balanceMinor) : '—'}</b></div>}
      <div className="card" style={{ paddingTop: 6, paddingBottom: 6 }}>
        {!data ? <Loading /> : data.transactions.length === 0 ? <Empty icon={<IcReceipt />} title="No transactions yet">Deposits, purchases and refunds will appear here. <Link to="/account/deposit" className="link">Make your first deposit</Link></Empty> : data.transactions.map((t) => {
          const credit = t.amountMinor > 0 && t.type !== 'purchase';
          return (
            <div key={t.id} className="txn">
              <span className={`txn-ic ${t.status === 'failed' ? 'is-failed' : credit ? 'is-in' : 'is-out'}`} aria-hidden="true">{credit ? <IcArrowDown /> : <IcArrowUp />}</span>
              <div className="txn-main">
                <div className="txn-title">{t.label}</div>
                <div className="tiny muted">{dateTime(t.createdAt)}{t.orderReference ? <> · <Link to={`/order/${t.orderReference}`} className="link">{t.orderReference}</Link></> : t.depositReference ? ` · ${t.depositReference}` : ''}</div>
                {t.note && <div className="tiny muted">{t.note}</div>}
              </div>
              <div className="txn-side">
                <div className={`txn-amt ${t.status !== 'completed' ? 'is-muted' : credit ? 'is-in' : ''}`}>{credit ? '+' : '−'}{ghs(Math.abs(t.amountMinor))}</div>
                <StatusPill status={t.status} label={t.status === 'completed' ? 'Completed' : t.status === 'pending' ? 'Pending' : 'Failed'} />
              </div>
            </div>
          );
        })}
        {data && data.total > data.pageSize && (
          <div className="row between" style={{ margin: '12px 0' }}>
            <button className="btn btn-light btn-sm" disabled={pg <= 1} onClick={() => setPg(pg - 1)}>Previous</button>
            <span className="small muted">Page {pg} of {Math.ceil(data.total / data.pageSize)}</span>
            <button className="btn btn-light btn-sm" disabled={pg * data.pageSize >= data.total} onClick={() => setPg(pg + 1)}>Next</button>
          </div>
        )}
      </div>
    </AccountShell>
  );
}

/** Rewards shortcuts on the dashboard: refer & earn, spin & win, promo codes, top buyers. */
export function RewardsRow() {
  const { config, agent } = useApp();
  const [r, setR] = useState<any>(null);
  useEffect(() => { get('/api/rewards/summary').then(setR).catch(() => {}); }, []);
  return (
    <section className="dash-section">
      <div className="dash-sec-head"><h2>Rewards</h2></div>
      <div className="rw-tiles">
        <Link to="/rewards/refer" className="rw-tile"><span className="rw-tile-ic"><IcGift /></span><span>Refer</span></Link>
        {config?.pointsOn && !agent && <Link to="/rewards/points" className="rw-tile"><span className="rw-tile-ic"><IcWallet /></span><span>My points</span></Link>}
        {config?.spinOn !== false && <Link to="/rewards/spin" className="rw-tile"><span className="rw-tile-ic"><IcSpin /></span><span>Spin & win</span>{r?.spinsAvailable > 0 && <em>{r.spinsAvailable}</em>}</Link>}
        <Link to="/rewards/promos" className="rw-tile"><span className="rw-tile-ic"><IcTag /></span><span>Promos</span>{r?.claim?.unlocked && !r.claim.claimed && <em>1</em>}</Link>
        {config?.leaderboardOn !== false && <Link to="/rewards/leaderboard" className="rw-tile"><span className="rw-tile-ic"><IcTrophy /></span><span>Top buyers</span></Link>}
      </div>
      {r?.claim?.enabled && !r.claim.claimed && (
        <Link to="/rewards/promos" className="claim-strip">
          <span><b>{r.claim.unlocked ? 'Your free promo is ready' : 'Free promo'}</b> · {r.claim.unlocked ? 'Tap to claim it' : `${r.claim.done} of ${r.claim.required} orders done`}</span>
          <span className="claim-strip-bar" aria-hidden="true"><i style={{ width: `${Math.round((r.claim.done / r.claim.required) * 100)}%` }} /></span>
        </Link>
      )}
    </section>
  );
}

/** Agents and resellers see their own purchases as cards: copy buttons, "Copy all details", select several and copy together. */
function OrderTable({ orders }: { orders: OrderRow[] }) {
  const [hideTest, setHideTest] = useState(false);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [done, setDone] = useState(false);
  const shown = hideTest ? orders.filter((o) => !o.isTest) : orders;
  const cardOf = (o: OrderRow): OrderCardData => ({ reference: o.reference, network: o.network, product: productText(o), status: o.status, statusLabel: o.statusLabel, totalMinor: o.totalMinor, phone: o.recipientPhone, createdAt: o.createdAt, deliveredAt: (o as any).deliveredAt ?? null, note: o.refundNote || (o.isTest ? 'Test order' : null) });
  const picked = shown.filter((o) => sel.has(o.reference));
  const tog = (r: string, on: boolean) => setSel((p) => { const n = new Set(p); if (on) n.add(r); else n.delete(r); return n; });
  return (
    <div>
      <div className="row between" style={{ marginBottom: 12, gap: 10, flexWrap: 'wrap' }}>
        <label className="check small" style={{ alignItems: 'center' }}><input type="checkbox" checked={hideTest} onChange={(e) => setHideTest(e.target.checked)} />Hide test</label>
        <div className="row" style={{ gap: 8 }}>
          <button type="button" className="btn btn-light btn-sm" onClick={() => setSel(picked.length === shown.length ? new Set() : new Set(shown.map((o) => o.reference)))}>{picked.length === shown.length && shown.length > 0 ? 'Clear' : 'Select all'}</button>
          <button type="button" className="btn btn-dark btn-sm" disabled={!picked.length} onClick={async () => { if (await copyToClipboard(picked.map((o) => orderDetailsText(cardOf(o))).join('\n\n'))) { setDone(true); setTimeout(() => setDone(false), 1600); } }}>{done ? 'Copied' : `Copy selected${picked.length ? ` (${picked.length})` : ''}`}</button>
        </div>
      </div>
      <div className="ocard-list">{shown.map((o) => (
        <OrderCard key={o.reference} o={cardOf(o)} onOpen={() => navigate(`/order/${o.reference}`)} check={{ checked: sel.has(o.reference), onChange: (on) => tog(o.reference, on) }} />
      ))}</div>
    </div>
  );
}

export function AccountOrders() {
  const { agent } = useApp();
  const isAgent = !!agent && !['rejected', 'pending', 'pending_payment'].includes(agent.status);
  const [data, setData] = useState<{ orders: OrderRow[]; total: number; pageSize: number } | null>(null);
  const [pg, setPg] = useState(1);
  const [qText, setQText] = useState('');
  const [term, setTerm] = useState('');
  const [status, setStatus] = useState('');
  const [network, setNetwork] = useState('');
  const qs = `page=${pg}${status ? `&status=${status}` : ''}${network ? `&network=${network}` : ''}${term ? `&q=${encodeURIComponent(term)}` : ''}`;
  // Search while typing: on a phone nobody presses Enter.
  useEffect(() => { const v = qText.trim(); if (v === term) return; const t = window.setTimeout(() => { setTerm(v); setPg(1); }, 400); return () => clearTimeout(t); }, [qText, term]);
  useEffect(() => { let on = true; get(`/api/account/orders?${qs}`).then((d) => { if (on) setData(d); }).catch(() => { if (on) setData({ orders: [], total: 0, pageSize: 20 }); }); return () => { on = false; }; }, [qs]);
  // Statuses update by themselves while the page is open (no need to refresh to see Delivered).
  useEffect(() => { const t = window.setInterval(() => { if (document.visibilityState === 'visible') get(`/api/account/orders?${qs}`).then(setData).catch(() => {}); }, 12_000); return () => clearInterval(t); }, [qs]);
  const guest = rememberedOrders();
  return (
    <AccountShell title="My orders">
      <h2>Orders</h2>
      {data && <HeldOrders orders={data.orders.filter((o) => o.status === 'registering')} onChange={() => { setData(null); get(`/api/account/orders?${qs}`).then(setData).catch(() => {}); }} />}
      {isAgent && (
        <div className="toolbar" style={{ marginBottom: 12 }}>
          <form style={{ display: 'contents' }} onSubmit={(e) => { e.preventDefault(); setTerm(qText.trim()); setPg(1); }}>
            <input className="input" placeholder="Search phone number or order number" value={qText} onChange={(e) => setQText(e.target.value)} aria-label="Search orders" />
          </form>
          <select className="select" value={status} onChange={(e) => { setStatus(e.target.value); setPg(1); }} aria-label="Status"><option value="">All statuses</option><option value="delivered">Delivered</option><option value="sending">Sending</option><option value="registering">Unverified</option><option value="failed">Failed</option></select>
          <select className="select" value={network} onChange={(e) => { setNetwork(e.target.value); setPg(1); }} aria-label="Network"><option value="">All networks</option><option value="MTN">MTN</option><option value="AT">AirtelTigo</option><option value="TELECEL">Telecel</option></select>
        </div>
      )}
      <div className={isAgent ? '' : 'card'}>
        {!data ? <Loading /> : data.orders.length ? (isAgent ? <OrderTable orders={data.orders} /> : <OrderList orders={data.orders} />) : <Empty icon={<IcList />} title={term ? `No order found for ${term}` : status || network ? 'No orders match' : 'No orders on this account yet'}>{term && isAgent ? <>This page shows what you bought on this account. Orders from your store are in <Link to="/agent/orders" className="link">Store orders</Link>.</> : null}</Empty>}
        {data && data.total > data.pageSize && (
          <div className="row between" style={{ marginTop: 12 }}>
            <button className="btn btn-light btn-sm" disabled={pg <= 1} onClick={() => setPg(pg - 1)}>Previous</button>
            <span className="small muted">Page {pg} of {Math.ceil(data.total / data.pageSize)}</span>
            <button className="btn btn-light btn-sm" disabled={pg * data.pageSize >= data.total} onClick={() => setPg(pg + 1)}>Next</button>
          </div>
        )}
      </div>
      {guest.length > 0 && (
        <div className="card" style={{ marginTop: 16 }}>
          <h3>Orders made on this device</h3>
          <p className="small muted">Orders you placed without logging in.</p>
          {guest.map((g) => <Link key={g.r} to={`/order/${g.r}?t=${g.t}`} className="list-row"><span className="mono" style={{ fontWeight: 700 }}>{g.r}</span><span className="small muted" style={{ marginLeft: 'auto' }}>{dateOnly(new Date(g.at))}</span></Link>)}
        </div>
      )}
    </AccountShell>
  );
}

export function GuestOrdersPage() {
  usePageTitle('Track an order');
  const guest = rememberedOrders();
  return (
    <SiteLayout>
      <div className="container" style={{ maxWidth: 560, padding: '24px 16px 48px' }}>
        <h1 style={{ fontSize: '1.8rem' }}>Track an order</h1>
        <p className="muted">Enter your order number and phone number, or log in to see all your orders.</p>
        <div className="card" style={{ marginBottom: 16 }}><TrackForm compact /></div>
        <div className="row" style={{ marginBottom: 16 }}><Link to="/login?next=/account/orders" className="btn btn-dark">Log in</Link><Link to="/register" className="btn btn-outline">Create account</Link></div>
        {guest.length > 0 ? (
          <div className="card"><h3>Orders on this device</h3>{guest.map((g) => <Link key={g.r} to={`/order/${g.r}?t=${g.t}`} className="list-row"><span className="mono" style={{ fontWeight: 700 }}>{g.r}</span><span className="small muted" style={{ marginLeft: 'auto' }}>{dateOnly(new Date(g.at))}</span></Link>)}</div>
        ) : <div className="card-soft small">No orders were placed on this device. Use the link in your receipt email, or <Link to="/support#contact" className="link">contact support</Link> with your order reference.</div>}
      </div>
    </SiteLayout>
  );
}

export function AccountRecipients() {
  const { config } = useApp();
  const [list, setList] = useState<any[] | null>(null);
  const [f, setF] = useState({ label: '', phone: '', network: '' });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const load = () => get('/api/account/recipients').then((r) => setList(r.recipients)).catch(() => setList([]));
  useEffect(() => { load(); }, []);
  const add = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try { await post('/api/account/recipients', { label: f.label, phone: f.phone, network: f.network || null }); setF({ label: '', phone: '', network: '' }); load(); } catch (e2) { setErr(e2); } finally { setBusy(false); }
  };
  return (
    <AccountShell title="Saved numbers">
      <h2>Saved numbers</h2>
      <p className="muted small">Save numbers you top up often. They appear as one-tap choices when you buy.</p>
      <form className="card" onSubmit={add} noValidate style={{ marginBottom: 16 }}>
        <div className="grid-3">
          <Field label="Name" error={fieldErr(err, 'label')}><Input placeholder="e.g. Mum" value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} /></Field>
          <Field label="Phone" error={fieldErr(err, 'phone')}><Input inputMode="tel" placeholder="0241234567" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
          <Field label="Network (optional)"><Select value={f.network} onChange={(e) => setF({ ...f, network: e.target.value })}><option value="">Not set</option>{config?.networks.map((n) => <option key={n.code} value={n.code}>{NETWORK_META[n.code]?.name}</option>)}</Select></Field>
        </div>
        {err && !fieldErr(err, 'phone') && !fieldErr(err, 'label') ? <div style={{ marginBottom: 12 }}><Alert>{errMsg(err)}</Alert></div> : null}
        <button className="btn btn-dark" disabled={busy}><IcPlus width={18} height={18} />Save number</button>
      </form>
      <div className="card">
        {list === null ? <Loading /> : list.length === 0 ? <Empty icon={<IcBookmark />} title="No saved numbers yet" /> : list.map((r) => (
          <div key={r.id} className="list-row">
            {r.network ? <NetworkBadge code={r.network} size="sm" /> : <span className="net-badge sm" style={{ background: 'var(--soft)' }}>?</span>}
            <div style={{ flex: 1 }}><b>{r.label}</b><div className="small muted">{r.phone}</div></div>
            <Link to={`/data-bundles${r.network ? `?network=${r.network}` : ''}`} className="btn btn-yellow btn-sm">Buy</Link>
            <button className="icon-btn" aria-label={`Delete ${r.label}`} onClick={async () => { if (confirm(`Remove ${r.label}?`)) { await del(`/api/account/recipients/${r.id}`); load(); } }}><IcTrash width={18} height={18} /></button>
          </div>
        ))}
      </div>
    </AccountShell>
  );
}

export function AccountTickets() {
  const [list, setList] = useState<any[] | null>(null);
  useEffect(() => { get('/api/account/tickets').then((r) => setList(r.tickets)).catch(() => setList([])); }, []);
  return (
    <AccountShell title="Support tickets">
      <div className="row between"><h2 style={{ margin: 0 }}>Support tickets</h2><Link to="/support#contact" className="btn btn-dark btn-sm">New request</Link></div>
      <div className="card" style={{ marginTop: 14 }}>
        {list === null ? <Loading /> : list.length === 0 ? <Empty icon={<IcChat />} title="No support requests" /> : list.map((t) => (
          <Link key={t.reference} to={`/ticket/${t.reference}`} className="list-row">
            <div style={{ flex: 1, minWidth: 0 }}><b>{t.subject}</b><div className="tiny muted">{t.reference} · updated {timeAgo(t.updated_at)}{t.last_author === 'admin' ? ' · new reply' : ''}</div></div>
            <StatusPill status={t.status} />
          </Link>
        ))}
      </div>
    </AccountShell>
  );
}

export function AccountProfile() {
  const { user, refreshUser, logout } = useApp();
  const [f, setF] = useState({ full_name: user?.fullName || '', email: user?.email || '', phone: user?.phone || '', current_password: '' });
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [pw, setPw] = useState({ current_password: '', new_password: '' });
  const [pwMsg, setPwMsg] = useState<string | null>(null);
  const [pwErr, setPwErr] = useState<unknown>(null);
  const [sessions, setSessions] = useState<any[]>([]);
  const loadSessions = () => get('/api/account/sessions').then((r) => setSessions(r.sessions)).catch(() => {});
  useEffect(() => { loadSessions(); }, []);
  // Fill the form once the account has loaded (e.g. when this page is opened directly), without overwriting edits.
  useEffect(() => { if (user) setF((cur) => (cur.full_name || cur.email || cur.phone ? cur : { ...cur, full_name: user.fullName || '', email: user.email || '', phone: user.phone || '' })); }, [user]);
  const emailChanged = f.email.trim().toLowerCase() !== (user?.email || '');
  return (
    <AccountShell title="Profile & security">
      <MembershipSection />
      <SecurityLinkCard />
      <h2>Notifications</h2>
      <NotifyCard variant="settings" />
      <h2>Profile</h2>
      <form className="card" style={{ marginBottom: 16 }} noValidate onSubmit={async (e) => {
        e.preventDefault(); setMsg(null); setErr(null);
        try { await patch('/api/account/profile', { ...f, current_password: f.current_password || undefined }); await refreshUser(); setMsg('Profile saved'); setF({ ...f, current_password: '' }); } catch (e2) { setErr(e2); }
      }}>
        <div className="grid-2">
          <Field label="Full name" error={fieldErr(err, 'full_name')}><Input value={f.full_name} onChange={(e) => setF({ ...f, full_name: e.target.value })} /></Field>
          <Field label="Phone" error={fieldErr(err, 'phone')}><Input inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
          <Field label="Email" error={fieldErr(err, 'email')}><Input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
          {emailChanged && <Field label="Current password (to change email)"><Input type="password" autoComplete="current-password" value={f.current_password} onChange={(e) => setF({ ...f, current_password: e.target.value })} /></Field>}
        </div>
        {msg && <div style={{ marginBottom: 12 }}><Alert kind="success">{msg}</Alert></div>}
        {err ? <div style={{ marginBottom: 12 }}><Alert>{errMsg(err)}</Alert></div> : null}
        <button className="btn btn-dark">Save profile</button>
      </form>

      <h2>Password</h2>
      <form className="card" style={{ marginBottom: 16 }} noValidate onSubmit={async (e) => {
        e.preventDefault(); setPwMsg(null); setPwErr(null);
        try { await post('/api/account/password', pw); setPwMsg('Password changed. Other devices were signed out.'); setPw({ current_password: '', new_password: '' }); loadSessions(); } catch (e2) { setPwErr(e2); }
      }}>
        <div className="grid-2">
          <Field label="Current password"><Input type="password" autoComplete="current-password" value={pw.current_password} onChange={(e) => setPw({ ...pw, current_password: e.target.value })} /></Field>
          <Field label="New password" error={fieldErr(pwErr, 'new_password')} hint="At least 8 characters, with letters and a number"><Input type="password" autoComplete="new-password" value={pw.new_password} onChange={(e) => setPw({ ...pw, new_password: e.target.value })} /></Field>
        </div>
        {pwMsg && <div style={{ marginBottom: 12 }}><Alert kind="success">{pwMsg}</Alert></div>}
        {pwErr && !fieldErr(pwErr, 'new_password') ? <div style={{ marginBottom: 12 }}><Alert>{errMsg(pwErr)}</Alert></div> : null}
        <button className="btn btn-dark">Change password</button>
      </form>

      <h2>Messages from us</h2>
      <PromoPrefs />

      <h2>Signed-in devices</h2>
      <div className="card">
        {sessions.map((s) => <div key={s.id} className="list-row"><div style={{ flex: 1, minWidth: 0 }}><b>{deviceName(s.user_agent)}</b> {s.current && <span className="pill pill-success">This device</span>}<div className="tiny muted">Last active {timeAgo(s.last_seen_at)}</div></div></div>)}
        {sessions.length > 1 && <button className="btn btn-light btn-sm" style={{ marginTop: 10 }} onClick={async () => { await post('/api/account/sessions/revoke-others'); loadSessions(); }}>Sign out all other devices</button>}
      </div>
      <button className="btn btn-outline btn-block" style={{ marginTop: 20 }} onClick={async () => { await logout(); navigate('/'); }}>Log out of this device</button>
    </AccountShell>
  );
}
function deviceName(ua: string | null) {
  if (!ua) return 'Unknown device';
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iPhone/iPad' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Device';
  const br = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  return `${br} on ${os}`;
}


/** Held (Unverified) orders the customer can cancel for a refund. */
function HeldOrders({ orders, onChange }: { orders: OrderRow[]; onChange: () => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  if (!orders.length) return null;
  return (
    <div className="card held-card">
      <div className="row between"><b>On hold</b><Link to="/hold-list" className="link small">What does this mean?</Link></div>
      <p className="small muted" style={{ marginTop: 4 }}>The network is registering these numbers. Wait, or cancel and get your money back.</p>
      {orders.map((o) => (
        <div key={o.reference} className="held-row">
          <div><b>{o.product?.name}</b> <span className="muted small">to {o.recipientPhone}</span><div className="tiny muted mono">{o.reference}</div></div>
          {open === o.reference ? (
            <div className="held-cancel">
              <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why cancel? e.g. needed it urgently" aria-label="Reason" />
              {err ? <Alert>{errMsg(err)}</Alert> : null}
              <div className="row"><button className="btn btn-ghost btn-sm" onClick={() => { setOpen(null); setErr(null); }}>Keep waiting</button>
                <button className="btn btn-danger btn-sm" disabled={busy || reason.trim().length < 3} onClick={async () => { setBusy(true); setErr(null); try { await post(`/api/account/orders/${o.reference}/cancel`, { reason }); setOpen(null); setReason(''); onChange(); } catch (x) { setErr(x); } finally { setBusy(false); } }}>{busy ? <Spinner /> : 'Cancel and refund'}</button></div>
            </div>
          ) : <button className="btn btn-light btn-sm" onClick={() => setOpen(o.reference)}>Cancel</button>}
        </div>
      ))}
    </div>
  );
}

function PromoPrefs() {
  const [off, setOff] = useState<boolean | null>(null);
  useEffect(() => { get('/api/account/preferences').then((r) => setOff(r.promoOptOut)).catch(() => setOff(false)); }, []);
  if (off === null) return <div className="card"><Loading /></div>;
  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <label className="switch-row" style={{ margin: 0 }}>
        <span className="switch-label"><b>Offers and promotions</b><span className="tiny muted" style={{ display: 'block', fontWeight: 400 }}>Deals by SMS, WhatsApp and in your inbox. Order and delivery updates always come.</span></span>
        <span className={`switch ${!off ? 'on' : ''}`}><input type="checkbox" role="switch" checked={!off} onChange={async (e) => { const v = !e.target.checked; setOff(v); try { await post('/api/account/preferences', { promo_opt_out: v }); } catch { setOff(!v); } }} /><span className="switch-track" aria-hidden="true"><span className="switch-knob" /></span><span className="switch-state" aria-hidden="true">{!off ? 'On' : 'Off'}</span></span>
      </label>
    </div>
  );
}

export function AccountInbox() {
  const [items, setItems] = useState<any[] | null>(null);
  useEffect(() => {
    get('/api/account/notifications').then((r) => { setItems(r.notifications); if (r.notifications.some((n: any) => !n.read_at)) post('/api/account/notifications/read').catch(() => {}); }).catch(() => setItems([]));
  }, []);
  return (
    <AccountShell title="Inbox">
      <h2>Inbox</h2>
      <div className="card">
        {!items ? <Loading /> : items.length === 0 ? <Empty icon={<IcReceipt />} title="No messages yet">Order updates and news from us will appear here.</Empty> : items.map((n) => (
          <div key={n.id} className={`inbox-row ${n.read_at ? '' : 'unread'}`}>
            <span className={`inbox-dot${n.type === 'promo' ? ' is-promo' : ''}`} aria-hidden="true" />
            <div style={{ minWidth: 0, flex: 1 }}>
              <div className="row between" style={{ gap: 8 }}><b>{n.title}</b><span className="tiny muted nowrap">{timeAgo(n.created_at)}</span></div>
              <p className="small" style={{ margin: '2px 0 0' }}>{n.body}</p>
              {n.order_reference && <Link to={`/account/orders`} className="tiny link">Order {n.order_reference}</Link>}
            </div>
          </div>
        ))}
      </div>
    </AccountShell>
  );
}
