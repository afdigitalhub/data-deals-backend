// Cart: different bundles, networks and numbers, paid once. Every bundle becomes its own order.
import { useEffect, useMemo, useRef, useState } from 'react';
import { get, post } from '../lib/api';
import { useApp } from '../lib/app-state';
import { CART_MAX, addToCart, changeLine, clearCart, putBack, removeLine, useCart, type CartLine } from '../lib/cart';
import { NETWORK_META, dataSize, ghs, normalizePhone, randomKey } from '../lib/format';
import { Link, navigate, useLocation, usePageTitle } from '../lib/router';
import { SiteLayout } from '../components/layout';
import { useAgentCosts } from './agentbuy';
import { PhoneInput } from '../components/BuyWidget';
import { Alert, Field, Input, Loading, NetworkBadge, Select, Spinner, StatusPill, errMsg } from '../components/ui';
import { IcCard, IcCart, IcCheck, IcPhone, IcWallet } from '../components/icons';

const orderStatus = (s: string) => (s === 'successful' ? 'delivered' : s === 'needs_review' ? 'registering' : ['failed', 'refunded', 'refund_pending'].includes(s) ? 'failed' : 'sending');
type Pay = 'wallet' | 'mobile_money' | 'card';

export function CartPage() {
  usePageTitle('Your cart');
  const { user, userLoaded, products, loadProducts, config } = useApp(); const { search } = useLocation(); const cart = useCart();
  const [chk, setChk] = useState<any>(null); const [checking, setChecking] = useState(false); const [err, setErr] = useState<string | null>(null);
  const [gone, setGone] = useState<{ l: CartLine; at: number } | null>(null); const [ok, setOk] = useState(false); const [pay, setPay] = useState<Pay>('mobile_money'); const touched = useRef(false);
  const [bal, setBal] = useState<number | null>(null); const [busy, setBusy] = useState(false); const [done, setDone] = useState<any>(null);
  const sig = cart.map((l) => `${l.productId}:${l.phone}`).join('|'); const key = useMemo(() => randomKey(), [sig, chk?.totalMinor]);
  const batch = search.get('batch'); const dep = search.get('ref');
  useEffect(() => { loadProducts().catch(() => {}); }, [loadProducts]);
  useEffect(() => { if (user) get('/api/account/wallet?pageSize=1').then((r) => setBal(r.balanceMinor)).catch(() => {}); }, [user, done]);
  useEffect(() => { setOk(false); setErr(null); if (!cart.length) { setChk(null); return; } let off = false; setChecking(true);
    const t = setTimeout(() => { post('/api/cart/check', { items: cart.map((l) => ({ product_id: l.productId, phone: l.phone })) }).then((r) => { if (!off) setChk({ ...r, sig }); }).catch((e) => { if (!off) setErr(errMsg(e)); }).finally(() => { if (!off) setChecking(false); }); }, 500);
    return () => { off = true; clearTimeout(t); }; }, [sig]);
  // Back from Paystack: confirm the payment, then follow the orders.
  useEffect(() => {
    if (!batch || !user) return; let n = 0; let off = false; let timer: number | undefined;
    const tick = async () => {
      if (dep && n % 3 === 0) await get(`/api/account/wallet/deposits/${dep}`).catch(() => {});
      const r = await get(`/api/bulk/batches/${batch}`).catch(() => null); if (off) return;
      if (r) { setDone(r); if (r.batch.status === 'placed' && dep) clearCart(); }
      const open = !r || r.batch.status === 'awaiting_payment' || r.orders.some((o: any) => orderStatus(o.status) === 'sending');
      if (open && ++n < 120) timer = window.setTimeout(tick, n < 20 ? 3000 : 8000);
    };
    tick(); return () => { off = true; clearTimeout(timer); };
  }, [batch, user]);
  const payOn = (m: Pay) => config?.payMethods?.[m] !== false; const total = chk?.sig === sig ? chk.totalMinor : null; const errors = chk?.sig === sig ? chk.errorCount : 0;
  const enough = bal !== null && total !== null && bal >= total;
  useEffect(() => { if (!touched.current) setPay(enough && payOn('wallet') ? 'wallet' : payOn('mobile_money') ? 'mobile_money' : 'card'); }, [enough, config]);
  if (batch) return <SiteLayout><div className="container" style={{ maxWidth: 640, padding: '24px 16px 48px' }}>{userLoaded && !user ? <Alert kind="info">Please <Link to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} className="link">log in</Link> to see these orders.</Alert> : !done ? <Loading text="Checking your payment…" /> : <CartDone d={done} />}</div></SiteLayout>;

  const remove = (l: CartLine) => { setGone({ l, at: cart.findIndex((x) => x.id === l.id) }); removeLine(l.id); };
  const go = async () => {
    if (!ok) { setErr('Please tick the box to confirm that every number is right.'); return; }
    setBusy(true); setErr(null);
    try {
      const r = await post('/api/cart/orders', { items: cart.map((l) => ({ product_id: l.productId, phone: l.phone })), pay, expected_total_minor: total, idempotency_key: key });
      if (r.authorizationUrl) { location.href = r.authorizationUrl; return; }
      clearCart(); navigate(`/cart?batch=${r.reference}`, { replace: true });
    } catch (e) { setErr(errMsg(e)); setBusy(false); setChk(null); post('/api/cart/check', { items: cart.map((l) => ({ product_id: l.productId, phone: l.phone })) }).then((r) => setChk({ ...r, sig })).catch(() => {}); }
  };
  return (
    <SiteLayout>
      <div className="container page-head"><h1>Your cart</h1><p className="muted">Different bundles and numbers, one payment. Each bundle is its own order, so one problem never stops the others.</p></div>
      <div className={`container${cart.length ? ' cart-grid' : ''}`} style={{ paddingBottom: 40 }}>
        <div className="stack">
          {gone && <div className="cart-undo" role="status"><span>{dataSize(gone.l.dataMb)} removed.</span><button className="link" onClick={() => { putBack(gone.l, gone.at); setGone(null); }}>Undo</button></div>}
          {cart.map((l, i) => <Line key={l.id} l={l} n={i + 1} r={chk?.sig === sig ? chk.lines[i] : null} products={products} onRemove={() => remove(l)} />)}
          <AddLine empty={!cart.length} full={cart.length >= CART_MAX} />
        </div>
        {cart.length > 0 && (
          <div className="card cart-pay">
            <div className="price-line"><span>{cart.length} bundle{cart.length === 1 ? '' : 's'}</span><span>{total === null ? (checking ? 'Checking…' : 'Not checked') : ghs(total)}</span></div>
            <div className="price-line"><span>Service fee</span><span>None</span></div>
            <div className="price-line total"><span>Total to pay</span><span>{total === null ? '…' : ghs(total)}</span></div>
            {errors > 0 && <Alert kind="warn">{errors === 1 ? 'One bundle needs a change' : `${errors} bundles need a change`} before you can pay. Look at the red note{errors === 1 ? '' : 's'}.</Alert>}
            {userLoaded && !user ? (
              <>
                <Link to={`/login?next=${encodeURIComponent('/cart')}`} className="btn btn-yellow btn-block btn-lg">Log in to pay</Link>
                <p className="small muted" style={{ margin: 0 }}>Your cart stays here. You need an account so that if one bundle fails, its money goes straight back to your wallet. New here? <Link to={`/register?next=${encodeURIComponent('/cart')}`} className="link">Create an account</Link>. To buy one bundle without an account, use <Link to="/data-bundles" className="link">Buy</Link>.</p>
              </>
            ) : (
              <>
                <div className="stack" role="radiogroup" aria-label="Payment method">
                  {([['wallet', 'Wallet', bal === null ? 'Your wallet balance' : `Balance ${ghs(bal)}${total !== null && !enough ? '. Not enough' : ''}`, <IcWallet key="w" />], ['mobile_money', 'Mobile Money', 'MTN MoMo, Telecel Cash or AT Money', <IcPhone key="m" />], ['card', 'Card', 'Visa or Mastercard', <IcCard key="c" />]] as const).filter(([m]) => payOn(m)).map(([m, t, sub, ic]) => { const off = m === 'wallet' && total !== null && !enough; return (
                    <label key={m} className={`pay-opt ${pay === m ? 'on' : ''} ${off ? 'off' : ''}`}><span className="pay-opt-ic">{ic}</span><span className="pay-opt-text"><b>{t}</b><span className="small muted">{sub}</span></span><input type="radio" name="cart-pay" disabled={off} checked={pay === m} onChange={() => { touched.current = true; setPay(m); }} /></label>); })}
                </div>
                <label className={`number-ok${ok ? ' on' : ''}`}><input type="checkbox" checked={ok} onChange={(e) => { setOk(e.target.checked); if (e.target.checked) setErr(null); }} /><span>Yes, {cart.length === 1 ? <><b>{cart[0]!.phone}</b> is right</> : <>all <b>{cart.length} numbers</b> are right</>}</span></label>
                {config?.maintenance.enabled && <Alert kind="warn">{config.maintenance.message}</Alert>}
                {err && <Alert>{err}</Alert>}
                <button className="btn btn-yellow btn-block btn-lg" disabled={busy || total === null || errors > 0 || (pay === 'wallet' && !enough) || (pay !== 'wallet' && !config?.payments.enabled)} onClick={go}>{busy ? <Spinner /> : `Pay ${total === null ? '' : ghs(total)}`}</button>
                {config && !config.payments.enabled && pay !== 'wallet' && <p className="small muted" style={{ margin: 0 }}>Online payments are being switched on. You can pay very soon.</p>}
                <p className="tiny muted" style={{ margin: 0 }}>Data sent to a wrong number cannot be taken back.</p>
              </>
            )}
            {err && userLoaded && !user && <Alert>{err}</Alert>}
          </div>
        )}
      </div>
    </SiteLayout>
  );
}

function Line({ l, n, r, products, onRemove }: { l: CartLine; n: number; r: any; products: any[] | null; onRemove: () => void }) {
  const costs = useAgentCosts(); const [edit, setEdit] = useState(false); const [phone, setPhone] = useState(l.phone); const [bad, setBad] = useState(false);
  const same = (products || []).filter((p) => p.kind === 'data' && p.network === l.network && (!p.soldOut || p.id === l.productId)).sort((a, b) => (a.dataMb || 0) - (b.dataMb || 0));
  const save = () => { const p = normalizePhone(phone); if (!p) { setBad(true); return; } changeLine(l.id, { phone: p }); setBad(false); setEdit(false); };
  return (
    <article className={`card cart-line${r?.error ? ' bad' : ''}`} aria-label={`Bundle ${n}`}>
      <div className="cart-top"><NetworkBadge code={l.network} /><div><b>{NETWORK_META[l.network]?.name} {dataSize(l.dataMb)}</b><span className="cart-num">{l.phone}</span></div><b className="cart-price">{r?.priceMinor != null ? ghs(r.priceMinor) : '…'}</b></div>
      {r?.error && <p className="cart-err" role="alert">{r.error}</p>}
      {!r?.error && r?.warn && <p className="cart-warn">{r.warn}</p>}
      {edit && (
        <div className="cart-edit">
          <Field label="Bundle"><Select value={String(l.productId)} onChange={(e) => { const p = same.find((x) => x.id === Number(e.target.value)); if (p) changeLine(l.id, { productId: p.id, dataMb: p.dataMb }); }}>{!same.some((p) => p.id === l.productId) && <option value={String(l.productId)}>{dataSize(l.dataMb)} (not on sale)</option>}{same.map((p) => <option key={p.id} value={p.id}>{dataSize(p.dataMb)}, {ghs(costs?.get(p.id) ?? (p.priceMinor || 0) + p.feeMinor)}</option>)}</Select></Field>
          <Field label="Number" error={bad ? 'Enter a Ghana mobile number with 10 digits' : null}><Input inputMode="tel" value={phone} onChange={(e) => { setPhone(e.target.value); setBad(false); }} /></Field>
          <button className="btn btn-dark btn-sm" onClick={save}>Done</button>
        </div>
      )}
      <div className="cart-acts">{!edit && <button className="btn btn-light btn-sm" onClick={() => { setPhone(l.phone); setEdit(true); }}>Change</button>}<button className="btn btn-ghost btn-sm" onClick={onRemove}>Remove</button></div>
    </article>
  );
}

/** Pick a network, a size and a number without leaving the cart. */
function AddLine({ empty, full }: { empty: boolean; full: boolean }) {
  const costs = useAgentCosts(); const { products, config } = useApp(); const nets = config?.networks || [];
  const [open, setOpen] = useState(false); const [net, setNet] = useState('MTN'); const [pid, setPid] = useState(0); const [phone, setPhone] = useState(''); const [err, setErr] = useState<string | null>(null);
  const list = (products || []).filter((p) => p.kind === 'data' && p.network === net && !p.soldOut).sort((a, b) => (a.dataMb || 0) - (b.dataMb || 0));
  if (full) return <p className="small muted">Your cart is full ({CART_MAX} bundles). For more, use <Link to="/bulk" className="link">Bulk orders</Link>.</p>;
  if (!open && !empty) return <button className="btn btn-light btn-block" onClick={() => setOpen(true)}>Add another bundle</button>;
  const add = () => { const n = normalizePhone(phone); const p = list.find((x) => x.id === pid); if (!p) return setErr('Choose a bundle'); if (!n) return setErr('Enter a Ghana mobile number with 10 digits'); addToCart({ productId: p.id, network: p.network, dataMb: p.dataMb, phone: n }); setPhone(''); setPid(0); setErr(null); setOpen(false); };
  return (
    <div className="card cart-add">
      {empty && <div className="cart-empty"><IcCart width={34} height={34} /><b>Your cart is empty</b><span className="muted">Add the first bundle here. You can add up to {CART_MAX}.</span></div>}
      <div className="calc-nets" role="radiogroup" aria-label="Network">{nets.map((n) => <button key={n.code} type="button" role="radio" aria-checked={net === n.code} className={`chip ${net === n.code ? 'active' : ''}`} onClick={() => { setNet(n.code); setPid(0); }}>{NETWORK_META[n.code]?.name || n.name}</button>)}</div>
      <Field label="Bundle"><Select value={String(pid)} onChange={(e) => { setPid(Number(e.target.value)); setErr(null); }}><option value="0">{list.length ? 'Choose a size' : 'Nothing on sale right now'}</option>{list.map((p) => <option key={p.id} value={p.id}>{dataSize(p.dataMb)}, {ghs(costs?.get(p.id) ?? (p.priceMinor || 0) + p.feeMinor)}</option>)}</Select></Field>
      <label className="step-label" htmlFor="cart-phone" style={{ display: 'block' }}>Number that receives it</label>
      <PhoneInput id="cart-phone" value={phone} onChange={(v) => { setPhone(v); setErr(null); }} network={net} />
      {err && <div style={{ marginTop: 10 }}><Alert>{err}</Alert></div>}
      <div className="row" style={{ marginTop: 14 }}><button className="btn btn-dark" onClick={add}>Add to cart</button>{!empty && <button className="btn btn-ghost" onClick={() => setOpen(false)}>Close</button>}</div>
    </div>
  );
}

function CartDone({ d }: { d: any }) {
  const b = d.batch; const out = (b.lines || []).filter((l: any) => !l.placed); const paid = d.orders.reduce((a: number, o: any) => a + Number(o.total_minor), 0); const back = out.reduce((a: number, l: any) => a + (l.priceMinor || 0), 0);
  if (b.status === 'awaiting_payment') return <div className="card-elev status-hero"><Spinner /><h1 style={{ fontSize: '1.4rem', marginTop: 12 }}>Waiting for your payment</h1><p className="muted">We are asking Paystack. This page changes by itself when the payment is confirmed. If you did not pay, nothing was taken.</p><Link to="/cart" className="btn btn-light">Back to my cart</Link></div>;
  if (b.status === 'failed') return <div className="card"><h1 style={{ fontSize: '1.4rem' }}>Not sent</h1><Alert>{b.error}</Alert><p className="muted">{b.payMethod === 'wallet' ? 'Nothing was taken from your wallet.' : 'Your payment is safe in your wallet.'}</p><Link to="/cart" className="btn btn-dark">Back to my cart</Link></div>;
  return (
    <div className="card bulk-done">
      <div className="bulk-done-head"><span className="bulk-done-ic"><IcCheck /></span><div><b>{d.orders.length} bundle{d.orders.length === 1 ? '' : 's'} on the way</b><span>{ghs(paid)} paid. Each one has its own order number.</span></div></div>
      {d.orders.map((o: any) => <div key={o.reference} className="bulk-line ok"><NetworkBadge code={o.network_code} size="sm" /><div className="bulk-main"><b>{o.product} to {o.recipient_phone}</b><span className="mono">{o.reference}</span></div><StatusPill status={orderStatus(o.status)} /></div>)}
      {out.length > 0 && <div style={{ marginTop: 14 }}><Alert kind="warn"><b>{out.length} not sent. {ghs(back)} is safe in your wallet.</b> {out.map((l: any) => `${l.productName} to ${l.phone}: ${l.error}`).join(' ')}</Alert></div>}
      <div className="row" style={{ marginTop: 14 }}><Link to="/account/orders" className="btn btn-dark">My orders</Link><Link to="/data-bundles" className="btn btn-light">Buy more</Link></div>
    </div>
  );
}
