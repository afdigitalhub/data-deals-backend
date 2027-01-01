import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { ApiError, get, post, safeStorage } from '../lib/api';
import { rememberOrder, useApp } from '../lib/app-state';
import { validityText, NETWORK_META, dataSize, dateTime, ghs, normalizePhone, orderedSize, randomKey } from '../lib/format';
import { Link, navigate, useLocation, usePageTitle } from '../lib/router';
import { SiteLayout, ChannelCard } from '../components/layout';
import { useChannelOverride } from '../components/ChannelFab';
import { NotifyCard } from '../components/NotifyCard';
import { Alert, CopyButton, Empty, Field, Input, Loading, NetworkBadge, NoChargeNote, Spinner, StatusPill, errMsg, fieldErr } from '../components/ui';
import { IcAlert, IcBack, IcCard, IcCheck, IcClock, IcLock, IcPhone, IcRefund, IcWallet } from '../components/icons';
import { liveEtaText, useDelivery, useEta, useNumberCheck } from '../lib/delivery';
import { Burst } from '../components/Burst';
import { EtaLine, NumberStatusNote } from '../components/delivery';
import { InviteCard, OrderSpinCard, ReferHowCard } from './rewards';

type Method = 'wallet' | 'mobile_money' | 'card';

interface Quote { express?: boolean; productId: number; kind: 'data' | 'airtime'; network: string; name: string; faceValueMinor: number | null; priceMinor: number; feeMinor: number; totalMinor: number; currency: string; discountMinor?: number; waiting?: { count: number; since: string; busy: string | null } | null; discounts?: { label: string; minor: number }[] }

export function CheckoutPage() {
  usePageTitle('Checkout');
  const { search } = useLocation();
  const { user, userLoaded, config, products, loadProducts } = useApp();
  const productId = Number(search.get('product'));
  const phone = normalizePhone(search.get('phone') || '');
  const network = search.get('network') || '';
  const amount = search.get('amount') ? Number(search.get('amount')) : undefined;
  const storeSlug = search.get('store') || undefined;
  const [storeName, setStoreName] = useState<string | null>(null);
  const [promoInput, setPromoInput] = useState('');
  const [promo, setPromo] = useState<string | null>(null);
  const [promoErr, setPromoErr] = useState<string | null>(null);
  const [promoBusy, setPromoBusy] = useState(false); const [won, setWon] = useState(false);
  // Invite link from a friend (/i/TOKEN): remembered on this phone until the first purchase.
  const [inviteToken] = useState(() => safeStorage().get('dd_invite') || undefined);
  useEffect(() => { if (storeSlug) get(`/api/store/${encodeURIComponent(storeSlug)}`).then((r) => setStoreName(r.store.storeName)).catch(() => {}); }, [storeSlug]);

  const [quote, setQuote] = useState<Quote | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null); const [refused, setRefused] = useState<{ text: string; normal?: string; mb: number; again: boolean } | null>(null);
  const [email, setEmail] = useState('');
  const [method, setMethod] = useState<Method>('mobile_money');
  const [payer, setPayer] = useState('');
  const methodTouched = useRef(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const submitted = useRef(false);
  // Number check before payment (verified / not verified) and the estimated delivery time for this network.
  const check = useNumberCheck(phone, network, 0);
  // Temporary 1GB trial for a number the network has not confirmed: the customer accepts a warning and gives a Mobile Money number for any refund.
  const [trialOk, setTrialOk] = useState(false);
  // An earlier paid order for this number is still on the way: the buyer must say yes before paying a second time.
  const [againOk, setAgainOk] = useState(false);
  const [refundMomo, setRefundMomo] = useState('');
  const eta = useEta();
  const delivery = useDelivery();
  // Logged-in customers can pay from their wallet balance.
  const walletOn = !!user && !!config?.wallet?.enabled;
  const [balance, setBalance] = useState<number | null>(null);
  useEffect(() => {
    if (!walletOn) return;
    get<{ balanceMinor: number }>('/api/account/wallet?pageSize=1').then((r) => setBalance(r.balanceMinor)).catch(() => setBalance(null));
  }, [walletOn]);
  const walletCovers = walletOn && balance !== null && !!quote && balance >= quote.totalMinor;
  useEffect(() => { if (walletCovers && !methodTouched.current) setMethod('wallet'); }, [walletCovers]);
  const choose = (m: Method) => { methodTouched.current = true; setMethod(m); };

  // One idempotency key per checkout: refreshing or double-tapping reuses it, so the customer can never create two orders.
  const storageKey = `dd_ck:${productId}:${phone}:${amount || ''}:${user?.id || 'guest'}:${storeSlug || ''}`;
  const [idemKey] = useState(() => {
    try { const k = sessionStorage.getItem(storageKey); if (k) return k; const n = randomKey(); sessionStorage.setItem(storageKey, n); return n; } catch { return randomKey(); }
  });

  useEffect(() => { loadProducts().catch(() => {}); }, [loadProducts]);
  useEffect(() => {
    if (!productId || !phone) { setLoadError('Some purchase details are missing. Please start again.'); return; }
    post<{ quote: Quote }>('/api/checkout/quote', { product_id: productId, amount_minor: amount, store_slug: storeSlug, payer_phone: storeSlug && payer ? normalizePhone(payer) || undefined : undefined, group_slug: storeSlug ? undefined : safeStorage().get('dd_grp') || undefined, trial_accepted: trialMode && trialOk ? true : undefined, refund_momo: trialMode && trialOk ? normalizePhone(refundMomo) || undefined : undefined, promo_code: promo || undefined, recipient_phone: phone, invite_token: inviteToken })
      .then((r) => { setQuote(r.quote); setPromoBusy(false); })
      .catch((e) => {
        setPromoBusy(false);
        // A promo code that does not apply is not a reason to stop the checkout: drop it and say why.
        if (promo && e instanceof ApiError && (e.code || '').startsWith('promo')) { setPromoErr(e.message); setPromo(null); return; }
        if (e instanceof ApiError && e.code === 'instant_not_allowed') { setRefused({ text: e.message, normal: e.details?.normal_product, mb: Number(e.details?.normal_mb) || 0, again: !!e.details?.again }); return; }
        setLoadError(errMsg(e));
      });
  }, [productId, phone, amount, storeSlug, promo, inviteToken]);

  const product = products?.find((p) => p.id === productId);
  const trialMode = !!check?.blocked && !!check?.trial && !check?.pending && Number(product?.dataMb ?? 0) > 0 && Number(product?.dataMb) <= 1024;
  const momoOk = !!normalizePhone(refundMomo);
  // Trial is on but this bundle is bigger than 1GB: say plainly that only 1GB (or less) can be bought for this number.
  const trialTooBig = !!check?.blocked && !!check?.trial && !check?.pending && !trialMode && Number(product?.dataMb ?? 0) > 1024;
  const pay = async () => {
    if (submitted.current) return;
    setError(null);
    if (method === 'wallet' && !walletCovers) { setError(new ApiError(409, 'Your wallet balance is too low for this order. Top up or choose Mobile Money.')); return; }
    submitted.current = true; setBusy(true);
    try {
      const r = await post<{ reference: string; accessToken: string; authorizationUrl: string | null; status: string }>('/api/checkout/orders', {
        idempotency_key: idemKey, product_id: productId, network_code: network, recipient_phone: phone, amount_minor: amount,
        signed_in: user ? true : undefined, email: user ? undefined : email.trim() || undefined, payment_method: method, referral_code: storeSlug ? undefined : safeStorage().get('dd_ref') || undefined, gift_code: storeSlug ? undefined : safeStorage().get('aig_gift') || undefined, store_slug: storeSlug, trial_accepted: trialMode && trialOk ? true : undefined, refund_momo: trialMode && trialOk ? normalizePhone(refundMomo) || undefined : undefined, promo_code: promo || undefined, invite_token: inviteToken,
      });
      rememberOrder(r.reference, r.accessToken);
      try { sessionStorage.removeItem(storageKey); } catch { /* the next order for this number gets a fresh key */ }
      if (inviteToken) safeStorage().remove('dd_invite');
      if (r.authorizationUrl) { location.href = r.authorizationUrl; return; } // Paystack's secure checkout
      navigate(`/order/${r.reference}?t=${r.accessToken}${method === 'wallet' ? '&paid=1' : ''}`);
    } catch (e) {
      if (user && e instanceof ApiError && e.code === 'unauthenticated') { navigate(`/login?next=${encodeURIComponent(location.pathname + location.search)}`); return; }
      if (e instanceof ApiError && e.code === 'instant_not_allowed') { setRefused({ text: e.message, normal: e.details?.normal_product, mb: Number(e.details?.normal_mb) || 0, again: !!e.details?.again }); return; }
      setError(e); submitted.current = false; setBusy(false);
    }
  };

  if (refused) {
    // A full page load, so the new bundle gets its own payment key and price. The number and the store stay the same.
    const other = storeSlug ? `/store/${encodeURIComponent(storeSlug)}` : '/data-bundles?network=MTN'; const to = refused.normal ? `/checkout?product=${refused.normal}&network=MTN&phone=${phone}${storeSlug ? `&store=${encodeURIComponent(storeSlug)}` : ''}` : other; const size = refused.mb ? dataSize(refused.mb) : '';
    return (
      <SiteLayout><div className="container" style={{ maxWidth: 520, padding: '24px 16px 48px' }}>
        <div className="card ino"><span className="ino-ic" aria-hidden="true"><IcAlert width={26} height={26} /></span><h1>{refused.again ? 'We could not check this number' : 'Use the normal MTN bundle'}</h1><p className="ino-num">{phone}</p><p role="alert">{refused.text}</p>
          {refused.again && <button type="button" className="btn btn-yellow btn-block btn-lg" onClick={() => location.reload()}>Check again</button>}
          <a className={`btn ${refused.again ? 'btn-light' : 'btn-yellow btn-lg'} btn-block`} href={to}>{refused.normal ? `Buy normal MTN${size ? ` ${size}` : ' bundle'}` : 'See normal MTN bundles'}</a>
          {refused.normal && <a className="btn btn-light btn-block" href={other}>See all MTN bundles</a>}
          <button type="button" className="btn btn-ghost btn-block" onClick={() => history.back()}>Use another number</button></div>
      </div></SiteLayout>);
  }
  if (loadError) return <SiteLayout><div className="container section"><Empty icon={<IcAlert />} title="We can't start this checkout">{loadError}</Empty><div className="row" style={{ justifyContent: 'center' }}><Link to="/" className="btn btn-dark">Back to home</Link></div></div></SiteLayout>;

  const net = NETWORK_META[network];
  return (
    <SiteLayout>
      <div className="container" style={{ maxWidth: 620, padding: '20px 16px 48px' }}>
        <button className="btn btn-ghost btn-sm" onClick={() => history.back()} style={{ marginBottom: 8, paddingLeft: 4 }}><IcBack width={18} height={18} />Back</button>
        <h1 style={{ fontSize: '1.8rem' }}>Checkout</h1>
        {!quote ? <Loading text="Getting the latest price…" /> : (
          <div className="stack">
            <div className="card row" style={{ gap: 14, flexWrap: 'nowrap' }}>
              <NetworkBadge code={network} size="lg" />
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 800, fontSize: '1.1rem' }}>{quote.kind === 'data' ? `${product?.dataMb ? dataSize(product.dataMb) : quote.name} Data Bundle` : `${ghs(quote.faceValueMinor)} Airtime`}</div>
                <div className="muted small">{net?.name}{quote.kind === 'data' && product?.validity ? ` · ${validityText(product.validity)}` : ''}</div>
                <div style={{ fontWeight: 800, marginTop: 2 }}>{ghs(quote.priceMinor)}</div>
                {storeSlug && storeName && <div className="tiny muted" style={{ marginTop: 2 }}>Sold by {storeName}</div>}
              </div>
            </div>

            <div className="card">
              <div className="row between"><span style={{ fontWeight: 800 }}>Recipient number</span><button className="link-amber" onClick={() => history.back()}>Change</button></div>
              <div style={{ fontSize: '1.15rem', fontWeight: 700, marginTop: 6 }} className="row"><IcPhone width={18} height={18} />{phone}</div>
              <div className="tiny muted" style={{ marginTop: 4 }}>Please double-check. Top-ups sent to a wrong number cannot be reversed.</div>
              {check && trialMode ? (
                <div className="trial-box" role="alert">
                  <b>We could not confirm this number yet</b>
                  <p>You can try 1GB or less. It may not arrive right away. If it cannot be delivered, you get a full refund.</p>
                  <Field label="Mobile Money number for your refund"><Input inputMode="tel" placeholder="0551234567" value={refundMomo} onChange={(e) => setRefundMomo(e.target.value)} /></Field>
                  <label className="check"><input type="checkbox" checked={trialOk} onChange={(e) => setTrialOk(e.target.checked)} /><span><b>I accept.</b> I understand it may be delayed and I will be refunded if it fails.</span></label>
                </div>
              ) : check && trialTooBig ? (
                <div className="trial-box" role="alert">
                  <b>Only 1GB can be bought for this number right now</b>
                  <p>We could not confirm this number yet. For now it can only receive 1GB or less. Please go back and choose a 1GB bundle.</p>
                  <button type="button" className="btn btn-yellow btn-block" onClick={() => history.back()}>Choose 1GB</button>
                </div>
              ) : check ? <div style={{ marginTop: 12 }}><NumberStatusNote status={check.status} state={check.state} blocked={check.blocked} pending={check.pending} network={network} /></div> : <div className="row tiny muted" style={{ marginTop: 12 }}><Spinner /> Checking this number…</div>}
              {/* The usual MTN time is measured on the normal bundles, so it is not promised for Express. */}
              {!quote.express && eta?.enabled && eta.networks[network] && <div style={{ marginTop: 10 }}><EtaLine eta={eta.networks[network]} live={liveEtaText(delivery, network)} /></div>}
            </div>

            {userLoaded && !user && (
              <div className="tiny muted" style={{ padding: '0 4px' }}>No email needed. Already have an account? <Link to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} className="link">Log in</Link></div>
            )}

            <div className="card">
              <div style={{ fontWeight: 800, marginBottom: 10 }}>Payment method</div>
              <div className="stack" role="radiogroup" aria-label="Payment method">
                {([
                  ...(!storeSlug && walletOn && walletCovers ? [['wallet', 'Pay from wallet', `Balance ${ghs(balance)}. Paid instantly`, <IcWallet key="w" />, false]] : []),
                  ['mobile_money', 'Mobile Money', 'MTN MoMo, Telecel Cash or AT Money', <IcPhone key="m" />, false],
                  ...(!storeSlug ? [['card', 'Card', 'Visa or Mastercard', <IcCard key="c" />, false]] : []),
                  ...(!storeSlug && walletOn && !walletCovers && balance !== null ? [['wallet', 'Pay from wallet', `Balance ${ghs(balance)}. Not enough for this order`, <IcWallet key="w" />, true]] : []),
                ] as [Method, string, string, ReactNode, boolean][]).map(([val, title, sub, icon, disabled]) => (
                  <label key={val} className={`pay-opt ${method === val ? 'on' : ''} ${disabled ? 'off' : ''}`}>
                    <span className="pay-opt-ic">{icon}</span>
                    <span className="pay-opt-text"><b>{title}</b><span className="small muted">{sub}</span></span>
                    {disabled ? <Link to="/account/deposit" className="btn btn-light btn-sm">Top up</Link>
                      : <input type="radio" name="method" checked={method === val} onChange={() => choose(val)} />}
                  </label>
                ))}
              </div>
              {storeSlug && <p className="small" style={{ margin: '12px 0 0' }}>{check && !quote.express && eta?.enabled && eta.networks[network] ? <>{liveEtaText(delivery, network) || eta.networks[network].text}.</> : 'Your data is sent to the number above as soon as payment is confirmed.'} You will enter your Mobile Money number once, on Paystack.</p>}
              <p className="tiny muted" style={{ margin: '10px 0 0' }}>{method === 'wallet' ? 'The amount is taken from your AIG Data Solution wallet straight away. If the order fails, it goes back into your wallet.' : "You'll confirm the payment on Paystack's secure page. AIG Data Solution never sees your Mobile Money PIN or card details."}</p>
            </div>


            {quote.express ? null : config?.offers?.promo === false && !won ? <button type="button" className="link small" style={{ justifySelf: 'start', minHeight: 44 }} onClick={() => setWon(true)}>I have a code I won</button> : (
              <div className="card">
                <label className="step-label" htmlFor="co-promo" style={{ display: 'block' }}>Promo code</label>
                {promo ? <div className="row between"><span><span className="promo-code">{promo}</span> <span className="small" style={{ color: 'var(--success)', fontWeight: 700, marginLeft: 6 }}>Applied</span></span><button className="link small" onClick={() => { setPromo(null); setPromoInput(''); }}>Remove</button></div> : (
                  <div className="search-row" style={{ marginBottom: 0 }}>
                    <input id="co-promo" className="input" value={promoInput} onChange={(e) => setPromoInput(e.target.value.toUpperCase())} placeholder={storeSlug ? 'Store or AIG Data code' : 'Enter a promo code'} maxLength={24} autoCapitalize="characters" />
                    <button className="btn btn-dark" disabled={!promoInput.trim() || promoBusy} onClick={() => {
                      setPromoBusy(true); setPromoErr(null);
                      setPromo(promoInput.trim().toUpperCase().replace(/[^A-Z0-9]/g, ''));
                    }}>{promoBusy ? <Spinner /> : 'Apply'}</button>
                  </div>
                )}
                {promoErr && <div className="small" style={{ color: 'var(--danger)', marginTop: 8, fontWeight: 600 }}>{promoErr}</div>}
              </div>
            )}

            <div className="card">
              <div className="price-line"><span>{quote.kind === 'airtime' ? 'Airtime value' : 'Bundle price'}</span><span>{ghs(quote.priceMinor)}</span></div>
              <div className="price-line"><span>Service fee</span><span>{quote.feeMinor ? ghs(quote.feeMinor) : 'None'}</span></div>
              {(quote.discounts || []).map((d) => <div key={d.label} className="price-line"><span>{d.label}</span><span style={{ color: 'var(--success)', fontWeight: 700 }}>−{ghs(d.minor)}</span></div>)}
              <div className="price-line total"><span>Total to pay</span><span>{ghs(quote.totalMinor)}</span></div>
            </div>

            {!quote.feeMinor && <NoChargeNote className="nocharge-left" />}
            {config?.maintenance.enabled && <Alert kind="warn">{user?.permissions?.includes('settings.manage') ? 'Buying is paused for customers. You can still buy as admin.' : config.maintenance.message}</Alert>}
            {config?.notice?.enabled && !config.maintenance.enabled && <Alert kind="warn">{config.notice.message}</Alert>}
            {config && !config.payments.enabled && method !== 'wallet' && <Alert kind="info">Online payments are being switched on. You'll be able to pay very soon.</Alert>}
            {config?.payments.enabled && config.payments.testMode && method !== 'wallet' && <Alert kind="info">Test mode: no real money will be taken and nothing will be delivered.</Alert>}
            {error ? <Alert>{errMsg(error)}</Alert> : null}

            {quote?.waiting && <div className="again-warn" role="alert"><b>{quote.waiting.count === 1 ? 'An order for this number is not delivered yet' : `${quote.waiting.count} orders for this number are not delivered yet`}</b>
              <p>{quote.waiting.busy ?? `It was paid on ${dateTime(quote.waiting.since)} and is still on the way. If you pay again, this number will get data twice.`}</p>
              {!quote.waiting.busy && <label className="check"><input type="checkbox" checked={againOk} onChange={(e) => setAgainOk(e.target.checked)} /><span><b>Yes, buy again.</b> I want more data for this number.</span></label>}</div>}
            <button className={`btn btn-yellow btn-block btn-lg${busy ? ' pay-wait' : ''}`} onClick={pay} disabled={busy || (!!quote?.waiting && !quote.waiting.busy && !againOk) || (trialMode ? !(trialOk && momoOk) : !!check?.blocked) || (method !== 'wallet' && !config?.payments.enabled) || (!!config?.maintenance.enabled && !user?.permissions?.includes('settings.manage'))}>
              {busy ? <><Spinner /> {method === 'wallet' ? 'Paying from your wallet…' : 'Opening secure payment…'}</> : method === 'wallet' ? `Pay ${ghs(quote.totalMinor)} from wallet` : `Pay ${ghs(quote.totalMinor)}`}
            </button>
            {busy && <p className="pay-wait-note" role="status"><i aria-hidden="true" />Please wait. Do not close or refresh this page.</p>}
            <div className="row tiny muted" style={{ justifyContent: 'center' }}><IcLock width={14} height={14} />{method === 'wallet' ? 'Paid from your wallet balance' : 'Secured by Paystack'}</div>
            <p className="tiny muted" style={{ textAlign: 'center' }}>By paying you agree to our <Link to="/terms" className="link">Terms</Link> and <Link to="/refund-policy" className="link">Refund policy</Link>.</p>
          </div>
        )}
      </div>
    </SiteLayout>
  );
}

// ---------- Order status & receipt ----------
interface Order {
  reference: string; status: string; statusLabel: string; kind: string; network: string; product: any; recipientPhone: string; faceValueMinor: number | null;
  priceMinor: number; feeMinor: number; totalMinor: number; currency: string; isTest: boolean; createdAt: string; paidAt: string | null; deliveredAt: string | null;
  paymentChannel: string | null; contactEmail: string; timeline: { status: string; label: string; at: string }[]; refund: { status: string; amountMinor: number; toWallet?: boolean; slow?: boolean } | null;
  refundNote: string | null; refundReason?: string | null; investigating?: boolean; refundState?: 'number' | 'waiting' | 'wallet' | null; refundOffer?: { canRequest: boolean; hoursLeft: number; needsMomo: boolean; needsTxn?: boolean; numberNeeded?: boolean } | null; eta: { minutes: number; text: string } | null; paymentSource?: string; store?: { name: string; slug: string; whatsappGroup?: string | null } | null; discountMinor?: number; discounts?: { label: string; minor: number }[];
}
// Customer statuses: pending_payment, payment_failed, expired, then only sending, registering, delivered, failed.
const LIVE = ['pending_payment', 'sending', 'registering'];
const IN_DELIVERY = ['sending', 'registering'];

const PAID_STATES = ['sending', 'registering', 'delivered'];

export function OrderPage({ reference }: { reference: string }) {
  usePageTitle(`Order ${reference}`);
  const { search } = useLocation();
  const token = search.get('t') || '';
  const justPaid = search.get('paid') === '1';
  const [order, setOrder] = useState<Order | null>(null);
  useChannelOverride(order && order.store ? order.store.whatsappGroup || '' : undefined);
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const started = useRef(Date.now());

  useEffect(() => {
    let timer: number | undefined;
    let cancelled = false;
    const load = async () => {
      try {
        const r = await get<{ order: Order }>(`/api/orders/${encodeURIComponent(reference)}${token ? `?t=${encodeURIComponent(token)}` : ''}`);
        if (cancelled) return;
        setOrder(r.order); setError(null);
        if (token) rememberOrder(reference, token);
        const elapsed = Date.now() - started.current;
        const keepPolling = LIVE.includes(r.order.status) && (r.order.status !== 'pending_payment' || (justPaid && elapsed < 15 * 60_000));
        if (keepPolling) timer = window.setTimeout(load, elapsed < 60_000 ? 3000 : 8000);
      } catch (e) {
        if (!cancelled) { setError(errMsg(e)); timer = window.setTimeout(load, 10000); }
      }
    };
    load();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [reference, token, justPaid]);

  // "Get my money back" opens this page at the refund box.
  const loaded = !!order;
  useEffect(() => { if (loaded && location.hash === '#refund') window.setTimeout(() => document.getElementById('refund')?.scrollIntoView({ block: 'start' }), 150); }, [loaded]);

  const payAgain = async () => {
    setRetrying(true);
    try {
      const r = await post<{ authorizationUrl: string | null }>(`/api/orders/${reference}/pay${token ? `?t=${encodeURIComponent(token)}` : ''}`, {});
      if (r.authorizationUrl) location.href = r.authorizationUrl; else location.reload();
    } catch (e) { setError(errMsg(e)); setRetrying(false); }
  };

  if (!order) return <SiteLayout><div className="container section">{error ? <Empty icon={<IcAlert />} title="Order not found">{error}</Empty> : <Loading text="Loading your order…" />}</div></SiteLayout>;

  const s = order.status;
  const view = statusView(order, justPaid);
  const supportLink = `/support?order=${order.reference}${token ? `&t=${token}` : ''}#contact`;
  return (
    <SiteLayout>
      <div className="container" style={{ maxWidth: 640, padding: '20px 16px 48px' }}>
        {PAID_STATES.includes(s) && <div style={{ marginBottom: 16 }}><InviteCard reference={order.reference} token={token || undefined} /></div>}
        <div className="card-elev status-hero">
          <StatusIcon tone={view.tone} icon={view.icon} order={order} />
          <h1 style={{ fontSize: '1.6rem', marginBottom: 6 }}>{view.title}</h1>
          <p className="muted" style={{ maxWidth: '42ch', margin: '0 auto 12px' }}>{view.body}</p>
          {order.refundReason && <p className="small" style={{ margin: '0 0 10px', overflowWrap: 'anywhere' }}><b>Reason:</b> {order.refundReason}</p>}
          <div className="row" style={{ justifyContent: 'center' }}><StatusPill status={s === 'failed' && !order.refundNote && !order.refundState ? 'sending' : s} label={order.statusLabel} />{order.refundNote && order.refundNote !== order.statusLabel && <span className="pill pill-neutral">{order.refundNote}</span>}{order.isTest && <span className="tag-test">TEST ORDER</span>}</div>
          {['sending', 'registering', 'delivered', 'failed'].includes(s) && <DeliverySteps status={s} refunded={!!(order as any).refundNote} refund={!!order.refundState} />}
          {s === 'sending' && order.eta && order.product?.category !== 'express' && <div className="row" style={{ justifyContent: 'center', marginTop: 14 }}><EtaLine eta={order.eta} /></div>}
          {s === 'sending' && order.paidAt && Date.now() - new Date(order.paidAt).getTime() > 45 * 60_000 && <p className="small" style={{ margin: '12px auto 0', maxWidth: '40ch' }}>The network is slow, so this is taking longer. Your order keeps its place and your money is safe. Please do not order again.</p>}
          {order.refundState === 'number' && <a href="#refund" className="btn btn-dark btn-block btn-lg" style={{ marginTop: 14 }}>Get my money back</a>}
          {IN_DELIVERY.includes(s) && <div className="row tiny muted" style={{ justifyContent: 'center', marginTop: 12 }}><Spinner /> This page updates automatically</div>}
          {PAID_STATES.includes(s) && (
            <>
              <dl className="ps-rows">
                <div><dt>Bundle</dt><dd>{order.kind === 'data' ? <><span className="ps-net" data-net={order.network}>{NETWORK_META[order.network]?.name}</span>{orderedSize(order.product)}</> : `${ghs(order.faceValueMinor)} airtime`}</dd></div>
                <div><dt>Sent to</dt><dd>{order.recipientPhone}</dd></div>
                <div><dt>Amount</dt><dd>{ghs(order.totalMinor)}</dd></div>
                <div><dt>Reference</dt><dd className="mono">{order.reference} <CopyButton text={order.reference} /></dd></div>
              </dl>
              <Link to={order.store ? `/store/${order.store.slug}` : '/data-bundles'} className="btn btn-yellow btn-block btn-lg">Buy more</Link>
              <p className="ps-links"><Link to="/">Home</Link><Link to={supportLink}>Need help?</Link></p>
            </>
          )}
          {(s === 'pending_payment' || s === 'payment_failed') && (
            <div className="stack" style={{ marginTop: 16 }}>
              {s === 'pending_payment' && justPaid && <div className="row tiny muted" style={{ justifyContent: 'center' }}><Spinner /> Checking with Paystack…</div>}
              <button className="btn btn-yellow btn-lg" onClick={payAgain} disabled={retrying}>{retrying ? <Spinner /> : s === 'payment_failed' ? 'Try payment again' : justPaid ? "I haven't paid yet — pay now" : 'Pay now'}</button>
            </div>
          )}
        </div>
        {error && <div style={{ marginTop: 12 }}><Alert kind="warn">{error}</Alert></div>}
        {['sending', 'registering', 'delivered'].includes(s) && <div style={{ marginTop: 16 }}><OrderSpinCard reference={order.reference} token={token || undefined} /></div>}
        {['sending', 'registering', 'delivered'].includes(s) && <div style={{ marginTop: 16 }}><ReferHowCard /></div>}
        {IN_DELIVERY.includes(s) && <div style={{ marginTop: 16 }}><NotifyCard variant="order" orderReference={order.reference} orderToken={token || undefined} /></div>}
        {s === 'delivered' && <div style={{ marginTop: 16 }}><NotifyCard variant="dashboard" /></div>}
        {s !== 'pending_payment' && <div style={{ marginTop: 16 }}><ChannelCard waiting={IN_DELIVERY.includes(s)} {...(order.store ? { url: order.store.whatsappGroup || null, name: order.store.name } : {})} /></div>}

        <div className="card receipt" style={{ marginTop: 16 }} id="receipt">
          <div className="row between" style={{ marginBottom: 12 }}><h2 style={{ fontSize: '1.15rem', margin: 0 }}>Receipt</h2><button className="btn btn-light btn-sm" onClick={() => window.print()}>Print / save</button></div>
          <dl>
            <dt>Order reference</dt><dd className="mono">{order.reference}</dd>
            <dt>Date</dt><dd>{dateTime(order.createdAt)}</dd>
            <dt>Network</dt><dd>{NETWORK_META[order.network]?.name}</dd>
            {order.store && <><dt>Sold by</dt><dd><Link to={`/store/${order.store.slug}`} className="link">{order.store.name}</Link></dd></>}
            <dt>Product</dt><dd>{order.kind === 'data' ? `${orderedSize(order.product)} data${order.product?.validity_label ? ` · ${order.product.validity_label}` : ''}` : `${ghs(order.faceValueMinor)} airtime`}</dd>
            <dt>Recipient</dt><dd>{order.recipientPhone}</dd>
            <dt>Price</dt><dd>{ghs(order.priceMinor)}</dd>
            <dt>Service fee</dt><dd>{order.feeMinor ? ghs(order.feeMinor) : 'None'}</dd>
            {(order.discounts || []).map((d) => <Fragment key={d.label}><dt>{d.label}</dt><dd>−{ghs(d.minor)}</dd></Fragment>)}
            <dt><b>Total</b></dt><dd><b>{ghs(order.totalMinor)}</b></dd>
            {order.paidAt && <><dt>Paid</dt><dd>{dateTime(order.paidAt)}{order.paymentChannel ? ` · ${order.paymentChannel === 'mobile_money' ? 'Mobile Money' : order.paymentChannel === 'card' ? 'Card' : order.paymentChannel === 'wallet' ? 'Wallet' : order.paymentChannel}` : ''}</dd></>}
            <dt>Status</dt><dd><StatusPill status={s} label={order.statusLabel} /></dd>
            {order.deliveredAt && <><dt>Delivered</dt><dd>{dateTime(order.deliveredAt)}</dd></>}
            {order.refund && ['processing', 'processed'].includes(order.refund.status) && <><dt>Refund</dt><dd>{ghs(order.refund.amountMinor)} · {order.refundNote || 'Refund on the way'}{order.refund.toWallet ? ' (to your wallet)' : ''}</dd></>}
          </dl>
        </div>

        {order.timeline.length > 0 && (
          <div className="card" style={{ marginTop: 16 }}>
            <h2 style={{ fontSize: '1.15rem' }}>Progress</h2>
            <ul className="timeline">{order.timeline.map((t, i) => <li key={i}><div><b>{t.label}</b><div className="tiny muted">{dateTime(t.at)}</div></div></li>)}</ul>
          </div>
        )}

        {order.investigating && <div style={{ marginTop: 16 }}><Alert kind="info"><b>Under investigation.</b> We are looking into this order. We will update this page as soon as we know more.</Alert></div>}
        {s === 'failed' && !order.refundNote && <RefundRequestCard order={order} token={token} onChange={setOrder} />}
        <div className="card-soft" style={{ marginTop: 16 }}>
          <b>Need help with this order?</b>
          <p className="small muted" style={{ margin: '4px 0 12px' }}>Quote your order number <span className="mono">{order.reference}</span> and we'll look into it. You can also check this order any time at <Link to="/track" className="link">Track order</Link> with that number and your phone number.</p>
          <div className="row"><Link to={supportLink} className="btn btn-dark btn-sm">Report a problem</Link></div>
        </div>
      </div>
    </SiteLayout>
  );
}

/** The round status icon. On a fresh delivery the tick draws in with a small burst, once per order on this phone. */
function StatusIcon({ tone, icon, order }: { tone: string; icon: ReactNode; order: Order }) {
  const [celebrate] = useState(() => {
    if (order.status !== 'delivered' || !order.deliveredAt || Date.now() - new Date(order.deliveredAt).getTime() > 30 * 60_000) return false;
    const k = `aig-celebrated-${order.reference}`;
    try { const st = safeStorage(); if (st.get(k)) return false; st.set(k, '1'); } catch { /* still celebrates once on this page */ }
    return true;
  });
  return <div className={`status-icon ${tone}${celebrate ? ' celebrate' : ''}`}>{icon}{celebrate && <Burst />}</div>;
}

/** Paid → Sending (or Reviewing) → Delivered, with Refund or Pending shown on the last step when it was not delivered. */
function DeliverySteps({ status, refunded = false, refund = false }: { status: string; refunded?: boolean; refund?: boolean }) {
  const middle = status === 'registering' ? 'Reviewing' : 'Sending';
  const steps = ['Paid', middle, status === 'failed' ? (refunded || refund ? 'Refund' : 'Pending') : 'Delivered'];
  const at = status === 'delivered' || status === 'failed' ? 2 : 1;
  return (
    <ol className={`dsteps ${status === 'failed' ? 'is-pending' : ''}`} aria-label="Delivery progress">
      {steps.map((label, i) => (
        <li key={label} className={i < at ? 'done' : i === at ? 'now' : ''} aria-current={i === at ? 'step' : undefined}>
          <span className="dsteps-dot">{i < at || (i === at && status === 'delivered') ? <IcCheck /> : null}</span>
          <span className="dsteps-label">{label}</span>
        </li>
      ))}
    </ol>
  );
}

function statusView(o: Order, justPaid: boolean) {
  const ok = { tone: 'ok', icon: <IcCheck /> };
  const wait = { tone: 'wait', icon: <IcClock /> };
  const bad = { tone: 'bad', icon: <IcAlert /> };
  switch (o.status) {
    case 'delivered': return { ...ok, title: 'Delivered', body: `The ${o.kind === 'airtime' ? 'airtime' : 'bundle'} has been delivered to ${o.recipientPhone}. Thank you for buying from AIG Data Solution.` };
    case 'pending_payment': return justPaid ? { ...wait, title: 'Confirming your payment', body: 'This usually takes a few seconds. If you approved the Mobile Money prompt, please wait on this page.' } : { ...wait, title: 'Waiting for payment', body: 'Your order is saved. Complete the payment to continue.' };
    case 'payment_failed': return { ...bad, title: 'Payment not completed', body: 'No money was taken for this attempt. You can try again below.' };
    case 'expired': return { ...bad, title: 'Not paid', body: 'No payment has reached us for this order, so no data was sent. If money left your phone, do not pay again yet: we keep asking Paystack for 3 days, and your data is sent by itself once the payment shows. If no money left, you can order again.' };
    case 'sending': return { ...wait, title: 'Sending your bundle', body: `Payment received. We are sending it to ${o.recipientPhone} now. Check your phone: it can arrive before this page updates.` };
    case 'registering': return { ...wait, title: 'Reviewing your order', body: 'We are checking this order before it goes out. This mostly happens with a number that is new to us. Your payment is safe: we either deliver it or refund you in full.' };
    case 'failed':
      if (o.refundNote === 'Closed') return { ...wait, title: 'Not delivered', body: 'This was free data, so no money was paid. A prize from the wheel can be claimed again with another number.' };
      if (o.refundNote === 'Refunded') return { ...ok, title: 'Refunded', body: `We could not deliver this order, so we refunded ${ghs(o.refund?.amountMinor ?? o.totalMinor)}${o.refund?.toWallet ? ' to your wallet' : o.refund?.slow ? '. It can take some working days to reach the Mobile Money or card that paid' : ''}.` };
      if (o.refundNote) return { ...wait, title: 'Your refund is on the way', body: 'We could not deliver this order. Your refund is on the way. It can take a few working days to reach your Mobile Money or card.' };
      if (o.refundState === 'number') return { ...bad, title: 'Not delivered. You get your money back', body: `We could not deliver this order, so we are refunding ${ghs(o.refund?.amountMinor ?? o.totalMinor)}. Fill the short form below and we will send it.` };
      if (o.refundState) return { ...wait, title: 'Your refund is coming', body: `We could not deliver this order, so we are refunding ${ghs(o.refund?.amountMinor ?? o.totalMinor)}${o.refund?.toWallet ? ' to your wallet, because this order was paid from your wallet. No Mobile Money number is needed' : ''}. This page changes to Refunded when it is sent.` };
      return { ...wait, title: 'Delivery pending', body: 'Your data has not gone yet. Our team will send it again or refund you in full. Your payment is safe. You can also request a refund below.' };
    default: return { ...wait, title: 'Order status', body: '' };
  }
}

/** A failed order: after 24 hours the customer can ask for the money back. It goes to the admin. */
function RefundRequestCard({ order, token, onChange }: { order: Order; token: string; onChange: (o: Order) => void }) {
  const [momo, setMomo] = useState('');
  const [name, setName] = useState('');
  const [paidTime, setPaidTime] = useState('');
  const [txnId, setTxnId] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const offer = order.refundOffer;
  const open = order.refund && ['requested', 'approved', 'processing'].includes(order.refund.status);
  if (open && !offer?.numberNeeded) return <div style={{ marginTop: 16 }}><Alert kind="info"><b>{order.refund?.toWallet ? 'Your refund goes to your wallet.' : 'We have your refund details.'}</b> We will update this page when the money is sent.</Alert></div>;
  if (!offer) return null;
  if (!offer.canRequest) {
    return offer.hoursLeft > 0 ? <div className="card-soft" style={{ marginTop: 16 }}><b>Want your money back?</b><p className="small muted" style={{ margin: '4px 0 0' }}>If this order is still not delivered after 24 hours, a refund button will appear here. About {offer.hoursLeft} hour{offer.hoursLeft === 1 ? '' : 's'} to go.</p></div> : null;
  }
  const momoOk = (!offer.needsMomo || (!!normalizePhone(momo) && name.trim().length >= 3)) && (!offer.needsTxn || txnId.trim().length >= 4);
  const send = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await post<{ order: Order }>(`/api/orders/${encodeURIComponent(order.reference)}/refund-request${token ? `?t=${encodeURIComponent(token)}` : ''}`, offer.needsMomo || offer.needsTxn ? { ...(offer.needsMomo ? { momo: normalizePhone(momo), name: name.trim() } : {}), paid_time: paidTime.trim() || undefined, txn_id: txnId.trim() || undefined } : {});
      onChange(r.order);
    } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  return (
    <div id="refund" className="card-soft" style={{ marginTop: 16, scrollMarginTop: 90 }}>
      <b>{offer.numberNeeded ? `Get your ${ghs(order.refund?.amountMinor ?? order.totalMinor)} back` : 'Want your money back?'}</b>
      <p className="small muted" style={{ margin: '4px 0 12px' }}>{offer.needsMomo ? 'Tell us where to send your refund.' : offer.needsTxn ? 'The money goes back to the same Mobile Money number or card that paid. We only need your transaction ID.' : 'Your refund goes back to your wallet.'}</p>
      {offer.needsMomo && (
        <>
          <Field label="Mobile Money number"><Input inputMode="tel" placeholder="0551234567" value={momo} onChange={(e) => setMomo(e.target.value)} /></Field>
          <Field label="Name on that Mobile Money number"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Full name" autoComplete="name" /></Field>
        </>
      )}
      {offer.needsTxn && (
        <>
          {offer.needsMomo && <p className="small muted" style={{ margin: '4px 0 8px' }}>To make sure the money goes to the person who paid:</p>}
          <Field label="Transaction ID from your Mobile Money message"><Input value={txnId} onChange={(e) => setTxnId(e.target.value)} placeholder="The number in your MoMo payment message" /></Field>
          <Field label="Time you paid (optional)"><Input value={paidTime} onChange={(e) => setPaidTime(e.target.value)} placeholder="e.g. 25 Dec, about 11:03 am" /></Field>
        </>
      )}
      {err && <div style={{ marginBottom: 10 }}><Alert>{err}</Alert></div>}
      <button className="btn btn-dark btn-block" disabled={busy || !momoOk} onClick={send}>{busy ? <Spinner /> : <><IcRefund width={16} height={16} /> {offer.numberNeeded ? 'Send my details' : 'Request refund'}</>}</button>
    </div>
  );
}
