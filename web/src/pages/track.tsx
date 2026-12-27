import { NotifyCard } from '../components/NotifyCard';
import { useEffect, useState, type FormEvent } from 'react';
import { get, post } from '../lib/api';
import { rememberOrder, rememberedOrders, useApp } from '../lib/app-state';
import { dateOnly, dateTime, ghs, normalizePhone } from '../lib/format';
import { Link, navigate, useLocation, usePageTitle } from '../lib/router';
import { OpenOrder } from '../components/OpenOrder';
import { SiteLayout } from '../components/layout';
import { Alert, Field, Input, NetworkBadge, Spinner, StatusPill, errMsg } from '../components/ui';
import { IcArrow } from '../components/icons';
import { useEta } from '../lib/delivery';
import { NETWORK_META } from '../lib/format';

/** Find an order with its order number + the phone number used on it. No account needed. */
export function TrackForm({ compact = false }: { compact?: boolean }) {
  const { search } = useLocation();
  const [reference, setReference] = useState(search.get('ref') || '');
  const [phone, setPhone] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<any[] | null>(null);
  const [byPhone, setByPhone] = useState('');
  // A link with an order number (from a message or another page) shows that order at once.
  const linked = search.get('ref') || '';
  useEffect(() => { if (!linked) return; let gone = false; setReference(linked); post<{ orders: any[] }>('/api/orders/lookup', { reference: linked, phone: null }).then((r) => { if (!gone) { setByPhone(''); setFound(r.orders); } }).catch(() => {}); return () => { gone = true; }; }, [linked]);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(null); setFound(null);
    const ref = reference.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    const hasPhone = phone.replace(/\D/g, '').length >= 9;
    if (!ref && !phone.trim()) return setErr('Enter the number that gets the data, or the order number.');
    if (ref && ref.length < 6) return setErr('That order number looks too short. It starts with AIG and is on your receipt.');
    if (phone.trim() && !hasPhone) return setErr('Enter a valid phone number, for example 0551234567.');
    setBusy(true);
    try {
      // MashUp, AFA and result checker orders start with SV. Their status shows right here.
      if (ref && hasPhone && !ref.startsWith('SV')) {
        const r = await post<{ reference: string; accessToken: string }>('/api/orders/track', { reference: ref, phone });
        rememberOrder(r.reference, r.accessToken);
        setBusy(false);
        navigate(`/order/${r.reference}?t=${r.accessToken}`);
      } else {
        const r = await post<{ orders: any[] }>('/api/orders/lookup', { reference: ref || null, phone: ref ? null : phone });
        setByPhone(ref ? '' : phone); setFound(r.orders); setBusy(false);
      }
    } catch (e2) { setErr(errMsg(e2)); setBusy(false); }
  };
  return (
    <form className={compact ? '' : 'card-elev'} onSubmit={submit} noValidate>
      {!compact && <h2 style={{ fontSize: '1.3rem' }}>Find your order</h2>}
      <Field label="Number that gets the data" hint="The phone number the data was bought for.">
        <Input inputMode="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="e.g. 0551234567" />
      </Field>
      <Field label="Order number" hint="Starts with AIG, for example AIGK7M2Q9X. Use this if you do not have the number above.">
        <Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="AIG…" autoCapitalize="characters" autoComplete="off" style={{ textTransform: 'uppercase' }} />
      </Field>
      {err && <div style={{ marginBottom: 12 }}><Alert>{err}</Alert></div>}
      <button className="btn btn-yellow btn-block btn-lg" disabled={busy}>{busy ? <Spinner /> : 'Track order'}</button>
      {found && (
        <div style={{ marginTop: 14 }}>
          {found.map((o) => (
            <div key={o.reference} className="list-row" style={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
              {o.network && <NetworkBadge code={o.network} size="sm" />}
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 700 }}>{o.product}</div>
                <div className="tiny muted mono">{o.reference}{o.recipient ? ` · to ${o.recipient}` : ''}</div>
                {o.paidMinor ? <div className="small">Price paid <b>{ghs(o.paidMinor)}</b></div> : null}
                <div className="tiny muted">Placed {dateTime(o.placedAt)}{o.deliveredAt ? <> · <b style={{ color: 'var(--success)' }}>Delivered {dateTime(o.deliveredAt)}</b></> : ''}</div>
              </div>
              <StatusPill status={o.status} label={o.statusLabel} />
                {o.refundNote && <div className="small" style={{ flexBasis: '100%', marginTop: 4 }}><b>Not delivered.</b> {o.refundNote === 'Closed' ? 'This was free data, so no money was paid.' : o.refundNote === 'Refunded' ? `The money was refunded.${o.refundSlow ? ' It can take some working days to reach the Mobile Money or card.' : ''}` : 'The money is going back to the person who paid.'}</div>}
                {o.refundReason && <div className="small" style={{ flexBasis: '100%', marginTop: 4, overflowWrap: 'anywhere' }}><b>Reason:</b> {o.refundReason}</div>}
                {o.refundState === 'number' && <div className="small" style={{ flexBasis: '100%', marginTop: 4 }}><b>Not delivered. You get your money back.</b> Tap below and send us your details.</div>}
                {o.refundState === 'waiting' && <div className="small" style={{ flexBasis: '100%', marginTop: 4 }}><b>Not delivered.</b> We have your details and will send your money.</div>}
                {o.refundState === 'wallet' && <div className="small" style={{ flexBasis: '100%', marginTop: 4 }}><b>Not delivered. {ghs(o.refundMinor)} goes back to your wallet.</b> This order was paid from the wallet on this site, so we do not need a Mobile Money number. Log in and open Wallet to see it.</div>}
                {!o.service && <div style={{ flexBasis: '100%', marginTop: 6 }}><OpenOrder reference={o.reference} phone={byPhone} refund={o.refundState === 'number'} linkClass={`btn ${o.refundState === 'number' ? 'btn-yellow' : 'btn-light'} btn-sm`} /></div>}
            </div>
          ))}
        </div>
      )}
    </form>
  );
}

/** Current delivery times per network (only when the owner has estimates switched on). */
export function DeliveryTimes() {
  const eta = useEta();
  if (!eta?.enabled || !Object.keys(eta.networks).length) return null;
  return (
    <div className="card eta-card">
      <div className="eta-card-head"><h3>Delivery times right now</h3></div>
      {(['MTN', 'AT', 'TELECEL'] as const).filter((n) => eta.networks[n]).map((n) => (
        <div key={n} className="eta-row">
          <NetworkBadge code={n} size="sm" />
          <span className="eta-row-name">{n === 'AT' ? 'AirtelTigo' : NETWORK_META[n].name}</span>
          <span className="eta-row-val">{eta.networks[n].text.replace(/^Estimated delivery: |^Recent orders arrived in /, '')}</span>
        </div>
      ))}
    </div>
  );
}

export function TrackPage() {
  usePageTitle('Track your order');
  const recent = rememberedOrders();
  return (
    <SiteLayout>
      <div className="container" style={{ maxWidth: 560, padding: '24px 16px 48px' }}>
        <div className="eyebrow">Track order</div>
        <h1>Where is my bundle?</h1>
        <p className="muted">Type the number that gets the data to see where your order is: Sending, Reviewing, Delivered or Failed.</p>
        <TrackForm />
        <Link to="/hold-list" className="hold-link"><span><b>Is my number on hold?</b><span>Check if a bundle to your number is waiting or registering.</span></span><IcArrow width={18} height={18} /></Link>
        <div style={{ marginTop: 16 }}><DeliveryTimes /></div>
        {recent.length > 0 && (
          <div className="card" style={{ marginTop: 16 }}>
            <h3>Orders on this phone</h3>
            {recent.map((g) => <Link key={g.r} to={`/order/${g.r}?t=${g.t}`} className="list-row"><span className="mono" style={{ fontWeight: 700 }}>{g.r}</span><span className="small muted" style={{ marginLeft: 'auto' }}>{dateOnly(new Date(g.at))}</span></Link>)}
          </div>
        )}
        <p className="small muted" style={{ marginTop: 16 }}>Can't find your order number? <Link to="/support#contact" className="link">Contact support</Link> with the phone number and the time you paid. Have an account? <Link to="/login?next=/account/orders" className="link">Log in</Link> to see all your orders.</p>
      </div>
    </SiteLayout>
  );
}

export function NotificationsPage() {
  usePageTitle('Notification settings');
  return (
    <SiteLayout>
      <div className="container" style={{ maxWidth: 620, padding: '24px 16px 48px' }}>
        <h1>Notification settings</h1>
        <p className="muted">Choose what AIG Data Solution sends to this phone. Changes apply to this device only.</p>
        <NotifyCard variant="settings" />
        <p className="tiny muted">If you don't see any options here, notifications aren't turned on for this browser.</p>
      </div>
    </SiteLayout>
  );
}

/** Hold list for customers: type your own number and see only that number's held bundles. */
export function HoldListPage() {
  usePageTitle('Hold list');
  const { user } = useApp();
  const [phone, setPhone] = useState(user?.phone || '');
  const [res, setRes] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const check = async (e?: FormEvent) => {
    e?.preventDefault(); setErr(null); setRes(null);
    const n = normalizePhone(phone);
    if (!n) { setErr(new Error('Enter a Ghana number like 0244123456')); return; }
    setBusy(true);
    try { setRes(await get(`/api/public/hold-status?phone=${n}`)); } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return (
    <SiteLayout>
      <div className="container" style={{ maxWidth: 560, padding: '24px 16px 48px' }}>
        <div className="eyebrow">Hold list</div>
        <h1>Is my number on hold?</h1>
        <p className="muted">A first bundle to a new number can wait while the network registers it. Enter the number that should receive the data. We only show that number, never anyone else's.</p>
        <form className="card" onSubmit={check} noValidate>
          <Field label="Phone number that receives the data"><Input inputMode="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="0244123456" /></Field>
          {err ? <div style={{ marginBottom: 12 }}><Alert>{errMsg(err)}</Alert></div> : null}
          <button className="btn btn-dark btn-block btn-lg" disabled={busy}>{busy ? <Spinner /> : 'Check my number'}</button>
        </form>
        {res && (
          <div className="card" style={{ marginTop: 16 }}>
            {res.onHold ? (
              <>
                <div className="hold-answer warn"><b>{res.phone} has {res.orders.length} bundle{res.orders.length > 1 ? 's' : ''} on hold</b><span>Your payment is safe. It will be sent as soon as the network is ready.</span></div>
                {res.orders.map((o: any, i: number) => (
                  <div key={i} className="list-row"><NetworkBadge code={o.network} size="sm" /><div><b>{o.product}</b><div className="tiny muted">Since {dateOnly(o.since)}</div></div><span style={{ marginLeft: 'auto' }}><StatusPill status={o.status} label={o.label} /></span></div>
                ))}
              </>
            ) : <div className="hold-answer ok"><b>{res.phone} has nothing on hold</b><span>No bundle to this number is waiting. Track a specific order with its order number.</span></div>}
            <div className="row" style={{ marginTop: 12 }}><Link to="/track" className="btn btn-light btn-sm">Track an order</Link><Link to="/support#contact" className="btn btn-ghost btn-sm">Contact support</Link></div>
          </div>
        )}
      </div>
    </SiteLayout>
  );
}
