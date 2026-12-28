// Buying in an agent's store: type the number, tap Pay, approve on Paystack. No page in between.
// Every rule (price, number check, limits) is decided by the server again. Anything unusual goes to the full checkout page, which explains it.
import { useEffect, useRef, useState } from 'react';
import { ApiError, post, safeStorage } from '../lib/api';
import { rememberOrder, useApp } from '../lib/app-state';
import { minutesText, useDelivery } from '../lib/delivery';
import { ghs, normalizePhone, randomKey, validityText } from '../lib/format';
import { Link, navigate } from '../lib/router';
import { PhoneInput, checkoutUrl } from './BuyWidget';
import { Alert, Modal, Spinner, errMsg } from './ui';

export interface QuickItem { id: number; network: string; title: string; validity?: string | null; priceMinor: number; express: boolean }

export function QuickPay({ item, slug, phone, setPhone, onClose }: { item: QuickItem; slug: string; phone: string; setPhone: (v: string) => void; onClose: () => void }) {
  const { user, config } = useApp(); const info = useDelivery();
  const [price, setPrice] = useState(item.priceMinor); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null); const sent = useRef(false);
  const stop = () => { sent.current = false; setBusy(false); };
  // Coming back from Paystack with the phone's back button: the popup must work again.
  useEffect(() => { const f = (e: PageTransitionEvent) => { if (e.persisted) stop(); }; window.addEventListener('pageshow', f); return () => window.removeEventListener('pageshow', f); }, []);
  const d = info?.enabled && info.mode !== 'fixed' && !item.express ? info.networks[item.network] : null; const secs = d?.recent?.[0]?.tookSeconds ?? d?.lastOrder?.tookSeconds ?? null;
  const full = (n: string) => checkoutUrl({ productId: item.id, network: item.network, phone: n }) + `&store=${encodeURIComponent(slug)}`;
  const closed = !!config?.maintenance.enabled && !user?.permissions?.includes('settings.manage'); const off = !!config && !config.payments.enabled;
  const more = () => { const n = normalizePhone(phone); if (!n) return setErr('Type the number to receive the data first'); navigate(full(n)); };
  const pay = async () => {
    if (sent.current) return; setErr(null); const n = normalizePhone(phone);
    if (!n) return setErr('Type a valid Ghana mobile number, for example 0241234567');
    sent.current = true; setBusy(true); const invite = safeStorage().get('dd_invite') || undefined;
    // One key for this bundle and number, shared with the checkout page: a double tap can never make two orders.
    const k = `dd_ck:${item.id}:${n}::${user?.id || 'guest'}:${slug}`; let key = randomKey(); try { const old = sessionStorage.getItem(k); if (old) key = old; else sessionStorage.setItem(k, key); } catch { /* private window */ }
    try {
      const { quote: q } = await post<{ quote: any }>('/api/checkout/quote', { product_id: item.id, store_slug: slug, recipient_phone: n, invite_token: invite });
      if (q.waiting) return navigate(full(n));
      if (q.totalMinor > price) { setPrice(q.totalMinor); setErr(`The price is now ${ghs(q.totalMinor)}. Tap Pay again if you agree.`); return stop(); }
      const r = await post<{ reference: string; accessToken: string; authorizationUrl: string | null }>('/api/checkout/orders', { idempotency_key: key, product_id: item.id, network_code: item.network, recipient_phone: n, signed_in: user ? true : undefined, payment_method: 'mobile_money', store_slug: slug, invite_token: invite });
      rememberOrder(r.reference, r.accessToken); try { sessionStorage.removeItem(k); } catch { /* the next order gets a fresh key */ } if (invite) safeStorage().remove('dd_invite');
      if (r.authorizationUrl) { location.href = r.authorizationUrl; return; }
      navigate(`/order/${r.reference}?t=${r.accessToken}`);
    } catch (e) {
      if (user && e instanceof ApiError && e.code === 'unauthenticated') return navigate(`/login?next=${encodeURIComponent(full(n))}`);
      if (e instanceof ApiError && e.code === 'number_unverified_trial') return navigate(full(n));
      setErr(errMsg(e)); stop();
    }
  };
  return (
    <Modal title={item.title} onClose={onClose}>
      <form className="store-modal qpay" data-net={item.network} onSubmit={(e) => { e.preventDefault(); void pay(); }}>
        <p className="qpay-price"><b>{ghs(price)}</b>{item.validity && <span>{validityText(item.validity)}</span>}</p>
        <label className="step-label" htmlFor="store-phone">Number to receive the data</label>
        <PhoneInput id="store-phone" value={phone} onChange={(v) => { setPhone(v); setErr(null); }} network={item.network} />
        {secs !== null && <p className="qpay-eta">Last order took <b>{minutesText(Math.max(1, Math.round(secs / 60)))}</b>. Yours can take longer.</p>}
        {closed && <Alert kind="warn">{config!.maintenance.message}</Alert>}{off && <Alert kind="info">Online payments are being switched on. Please try again soon.</Alert>}
        {err && <Alert>{err}</Alert>}
        <button type="submit" className="btn btn-yellow btn-block btn-lg" disabled={busy || closed || off}>{busy ? <><Spinner /> Opening payment…</> : `Pay ${ghs(price)}`}</button>
        <p className="qpay-note">Next, type your MoMo number on Paystack and approve. Check the number well. Data cannot be taken back once sent.</p>
        <button type="button" className="qpay-more" onClick={more} disabled={busy}>I have a promo code</button>
        <p className="qpay-terms">By paying you agree to our <Link to="/terms" className="link">Terms</Link> and <Link to="/refund-policy" className="link">Refund policy</Link>.</p>
      </form>
    </Modal>
  );
}
