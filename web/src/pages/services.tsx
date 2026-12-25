// Result checkers and MTN AFA registration. Paid from the wallet; the order page follows delivery live.
import { useEffect, useState, type FormEvent } from 'react';
import { get, post } from '../lib/api';
import { useApp } from '../lib/app-state';
import { cedisToMinor, dateTime, ghs } from '../lib/format';
import { Link, navigate, useLocation, usePageTitle } from '../lib/router';
import { useStoreBrand } from '../lib/storebrand';
import { StoreAfa, StoreChecker, StoreMashup } from './storeservices';
import { SiteLayout } from '../components/layout';
import { Alert, CopyButton, Field, Input, Loading, Select, Spinner, StatusPill, errMsg, fieldErr } from '../components/ui';

function useGate(next: string) {
  const { user, userLoaded } = useApp();
  useEffect(() => { if (next && userLoaded && !user) navigate(`/login?next=${encodeURIComponent(next)}`, { replace: true }); }, [user, userLoaded, next]);
  return user;
}
function useWallet(dep: unknown) {
  const { user } = useApp();
  const [bal, setBal] = useState<number | null>(null);
  useEffect(() => { if (user) get('/api/account/wallet').then((r) => setBal(r.balanceMinor)).catch(() => {}); }, [user, dep]);
  return bal;
}
const PILL: Record<string, string> = { sending: 'sending', delivered: 'delivered', failed: 'failed', unverified: 'registering' };
export const ServicePill = ({ o }: { o: any }) => <StatusPill status={PILL[o.status] || 'sending'} label={o.statusLabel} />;

function Head({ kicker, title, text }: { kicker: string; title: string; text: string }) {
  return <div className="container page-head"><div className="eyebrow">{kicker}</div><h1>{title}</h1><p className="muted">{text}</p></div>;
}
function WalletBar({ bal }: { bal: number | null }) {
  return <div className="bal-strip" style={{ marginBottom: 14 }}><span className="small muted">Wallet balance</span><b>{bal === null ? '—' : ghs(bal)}</b><Link to="/account/deposit" className="link small">Top up</Link></div>;
}

export function ResultCheckersPage() { const b = useStoreBrand(); return b ? <StoreChecker slug={b.slug} /> : <ResultCheckersOwn />; }
function ResultCheckersOwn() {
  usePageTitle('Result checkers');
  const user = useGate('/result-checkers');
  const [cat, setCat] = useState<any>(null);
  const [pick, setPick] = useState('');
  const [qty, setQty] = useState('1');
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [orders, setOrders] = useState<any[]>([]);
  const bal = useWallet(orders.length);
  useEffect(() => { get('/api/services').then((r) => { setCat(r.checker); setPick(r.checker.items?.[0]?.id || ''); }).catch((e) => setErr(e)); }, []);
  useEffect(() => { if (user) get('/api/services/orders').then((r) => setOrders(r.orders.filter((o: any) => o.kind === 'checker'))).catch(() => {}); }, [user]);
  const item = cat?.items?.find((i: any) => i.id === pick);
  const n = Math.max(1, Math.min(25, Number(qty) || 1));
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(null); setBusy(true);
    try { const r = await post('/api/services/checker', { checker_id: pick, quantity: n, phone: phone.trim() || null }); navigate(`/service/${r.order.reference}`); } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return (
    <SiteLayout>
      <Head kicker="Exam results" title="Result checkers" text="Buy a WAEC or BECE results checker. The serial and PIN show here the moment it is ready." />
      <div className="container" style={{ maxWidth: 560, paddingBottom: 40 }}>
        <WalletBar bal={bal} />
        {!cat ? <Loading /> : !cat.available ? <Alert kind="info">{cat.reason || 'Not available right now.'}</Alert> : (
          <form className="card" noValidate onSubmit={submit}>
            <Field label="Which checker"><Select value={pick} onChange={(e) => setPick(e.target.value)}>{cat.items.map((i: any) => <option key={i.id} value={i.id}>{i.name} · {ghs(i.priceMinor)}</option>)}</Select></Field>
            <Field label="How many (1 to 25)"><Input inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, ''))} /></Field>
            <Field label="Text the PIN to this number (optional)" error={fieldErr(err, 'phone')}><Input inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="0241234567" /></Field>
            {err ? <div style={{ marginBottom: 12 }}><Alert>{errMsg(err)}</Alert></div> : null}
            <button className="btn btn-dark btn-block" disabled={busy || !item}>{busy ? <Spinner /> : `Pay ${item ? ghs(item.priceMinor * n) : ''} from wallet`}</button>
          </form>
        )}
        {orders.length > 0 && <>
          <h2 style={{ fontSize: '1.1rem', margin: '22px 0 8px' }}>Your checkers</h2>
          {orders.map((o) => <Link key={o.reference} to={`/service/${o.reference}`} className="list-row" style={{ textDecoration: 'none', color: 'inherit' }}><div style={{ flex: 1 }}><b>{o.title}{o.quantity > 1 ? ` × ${o.quantity}` : ''}</b><div className="tiny muted">{o.reference} · {dateTime(o.createdAt)}</div></div><ServicePill o={o} /></Link>)}
        </>}
      </div>
    </SiteLayout>
  );
}

export function AfaPage() { const b = useStoreBrand(); return b ? <StoreAfa slug={b.slug} /> : <AfaOwn />; }
function AfaOwn() {
  usePageTitle('AFA registration');
  const user = useGate('/afa');
  const [cat, setCat] = useState<any>(null);
  const [f, setF] = useState({ full_name: '', phone: '', id_number: 'GHA-', dob: '', region: '', town: '', occupation: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [orders, setOrders] = useState<any[]>([]);
  const bal = useWallet(orders.length);
  useEffect(() => { get('/api/services').then((r) => { setCat(r.afa); setF((x) => ({ ...x, region: r.afa.regions?.[0] || '' })); }).catch((e) => setErr(e)); }, []);
  useEffect(() => { if (user) get('/api/services/orders').then((r) => setOrders(r.orders.filter((o: any) => o.kind === 'afa'))).catch(() => {}); }, [user]);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(null); setBusy(true);
    try { const r = await post('/api/services/afa', f); navigate(`/service/${r.order.reference}`); } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return (
    <SiteLayout>
      <Head kicker="MTN" title="AFA registration" text="Register an MTN number for AFA. Use the details exactly as on the Ghana Card." />
      <div className="container" style={{ maxWidth: 560, paddingBottom: 40 }}>
        <WalletBar bal={bal} />
        {!cat ? <Loading /> : !cat.available ? <Alert kind="info">{cat.reason || 'Not available right now.'}</Alert> : (
          <form className="card" noValidate onSubmit={submit}>
            <Field label="Full name as on the Ghana Card" error={fieldErr(err, 'full_name')}><Input value={f.full_name} onChange={set('full_name')} autoComplete="name" /></Field>
            <Field label="MTN number to register" error={fieldErr(err, 'phone')}><Input inputMode="tel" value={f.phone} onChange={set('phone')} placeholder="0241234567" /></Field>
            <Field label="Ghana Card number" error={fieldErr(err, 'id_number')} hint="Looks like GHA-123456789-0"><Input value={f.id_number} onChange={(e) => setF({ ...f, id_number: e.target.value.toUpperCase() })} /></Field>
            <Field label="Date of birth" error={fieldErr(err, 'dob')}><Input type="date" value={f.dob} onChange={set('dob')} /></Field>
            <Field label="Region"><Select value={f.region} onChange={set('region')}>{cat.regions.map((r: string) => <option key={r}>{r}</option>)}</Select></Field>
            <div className="grid-2" style={{ gap: 0 }}>
              <Field label="Town" error={fieldErr(err, 'town')}><Input value={f.town} onChange={set('town')} /></Field>
              <Field label="Occupation" error={fieldErr(err, 'occupation')}><Input value={f.occupation} onChange={set('occupation')} /></Field>
            </div>
            {err && !fieldErr(err, 'full_name') ? <div style={{ marginBottom: 12 }}><Alert>{errMsg(err)}</Alert></div> : null}
            <button className="btn btn-dark btn-block" disabled={busy}>{busy ? <Spinner /> : `Register for ${ghs(cat.priceMinor)} from wallet`}</button>
            <p className="tiny muted" style={{ marginTop: 8 }}>If MTN rejects it, the full amount goes back to your wallet automatically.</p>
          </form>
        )}
        {orders.length > 0 && <>
          <h2 style={{ fontSize: '1.1rem', margin: '22px 0 8px' }}>Your registrations</h2>
          {orders.map((o) => <Link key={o.reference} to={`/service/${o.reference}`} className="list-row" style={{ textDecoration: 'none', color: 'inherit' }}><div style={{ flex: 1 }}><b>{o.detail?.phone}</b><div className="tiny muted">{o.reference} · {dateTime(o.createdAt)}</div></div><ServicePill o={o} /></Link>)}
        </>}
      </div>
    </SiteLayout>
  );
}

// Flip to true when the supplier opens ECG and Ghana Water orders. The rest is already built.
const BILLS_LIVE = false;
export function BillsPage({ kind }: { kind: 'electricity' | 'water' }) {
  const ecg = kind === 'electricity';
  usePageTitle(ecg ? 'ECG electricity' : 'Ghana Water');
  if (!BILLS_LIVE) return (
    <SiteLayout>
      <Head kicker="Coming soon" title={ecg ? 'ECG electricity' : 'Ghana Water'} text={ecg ? 'Buying ECG prepaid units here is coming soon.' : 'Paying Ghana Water bills here is coming soon.'} />
      <div className="container" style={{ maxWidth: 560, paddingBottom: 40 }}><Alert kind="info">We are getting this ready. You will see it in the menu as soon as it is open.</Alert><div className="row" style={{ marginTop: 16 }}><Link to="/" className="btn btn-light btn-sm">Back home</Link></div></div>
    </SiteLayout>
  );
  return <BillsLive kind={kind} />;
}
function BillsLive({ kind }: { kind: 'electricity' | 'water' }) {
  const ecg = kind === 'electricity';
  usePageTitle(ecg ? 'ECG electricity' : 'Ghana Water');
  const user = useGate(ecg ? '/electricity' : '/water');
  const [cat, setCat] = useState<any>(null);
  const [phone, setPhone] = useState('');
  const [meter, setMeter] = useState('');
  const [meters, setMeters] = useState<any[] | null>(null);
  const [acct, setAcct] = useState<any>(null);
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [orders, setOrders] = useState<any[]>([]);
  const bal = useWallet(orders.length);
  useEffect(() => { get('/api/services').then((r) => setCat(r.bills)).catch((e) => setErr(e)); }, []);
  useEffect(() => { if (user) get('/api/services/orders').then((r) => setOrders(r.orders.filter((o: any) => o.kind === kind))).catch(() => {}); }, [user, kind]);
  const fee = cat?.feeMinor ?? 0;
  const amt = cedisToMinor(amount) || 0;
  const ready = ecg ? !!meters && !!meter : !!acct;
  const lookup = async (e: FormEvent) => {
    e.preventDefault(); setErr(null); setBusy(true); setMeters(null); setAcct(null);
    try {
      if (ecg) { const r = await get(`/api/services/ecg/meters?phone=${encodeURIComponent(phone.trim())}`); if (!r.ok) throw new Error(r.message); setMeters(r.meters); setMeter(r.meters[0]?.meter || ''); }
      else { const r = await get(`/api/services/water/verify?phone=${encodeURIComponent(phone.trim())}&meter=${encodeURIComponent(meter.trim())}`); if (!r.ok) throw new Error(r.message); setAcct(r); if (r.amountDueMinor) setAmount(String(r.amountDueMinor / 100)); }
    } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  const pay = async (e: FormEvent) => {
    e.preventDefault(); setErr(null); setBusy(true);
    try {
      const r = ecg ? await post('/api/services/ecg', { phone: phone.trim(), meter, amount_minor: amt }) : await post('/api/services/water', { phone: phone.trim(), meter: meter.trim(), session_id: acct.sessionId, amount_minor: amt, account_name: acct.accountName });
      navigate(`/service/${r.order.reference}`);
    } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  const on = cat?.[kind];
  return (
    <SiteLayout>
      <Head kicker="Pay bills" title={ecg ? 'ECG electricity' : 'Ghana Water'} text={ecg ? 'Buy ECG prepaid units. The token shows here the moment it is ready.' : 'Pay a Ghana Water bill. We check the account name first so you never pay the wrong one.'} />
      <div className="container" style={{ maxWidth: 560, paddingBottom: 40 }}>
        <WalletBar bal={bal} />
        {!cat ? <Loading /> : !on ? <Alert kind="info">{cat.reason || 'Not available right now.'}</Alert> : (
          <>
            <form className="card" noValidate onSubmit={lookup} style={{ marginBottom: 12 }}>
              <Field label={ecg ? 'Phone number the meter is registered with' : 'Your phone number'}><Input inputMode="tel" value={phone} onChange={(e) => { setPhone(e.target.value); setMeters(null); setAcct(null); }} placeholder="0241234567" /></Field>
              {!ecg && <Field label="Water account / meter number"><Input value={meter} onChange={(e) => { setMeter(e.target.value); setAcct(null); }} /></Field>}
              {!ready && err ? <div style={{ marginBottom: 12 }}><Alert>{errMsg(err)}</Alert></div> : null}
              <button className="btn btn-dark btn-block" disabled={busy || phone.trim().length < 9 || (!ecg && !meter.trim())}>{busy && !ready ? <Spinner /> : ecg ? 'Find my meter' : 'Check the account'}</button>
            </form>
            {ready && (
              <form className="card" noValidate onSubmit={pay}>
                {ecg ? <Field label="Meter">{meters!.length > 1 ? <Select value={meter} onChange={(e) => setMeter(e.target.value)}>{meters!.map((m) => <option key={m.meter} value={m.meter}>{m.label}</option>)}</Select> : <div style={{ fontWeight: 700 }}>{meters![0].label}</div>}</Field>
                  : <div style={{ marginBottom: 12 }}><div className="tiny muted">Account name</div><div style={{ fontWeight: 700 }}>{acct.accountName || meter}</div>{acct.amountDueMinor ? <div className="tiny muted">Amount due {ghs(acct.amountDueMinor)}</div> : null}</div>}
                <Field label="Amount (GHS)" hint={fee ? `Service fee ${ghs(fee)} is added` : undefined}><Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ''))} placeholder="50" /></Field>
                {err ? <div style={{ marginBottom: 12 }}><Alert>{errMsg(err)}</Alert></div> : null}
                <button className="btn btn-dark btn-block" disabled={busy || amt < 100}>{busy ? <Spinner /> : `Pay ${amt >= 100 ? ghs(amt + fee) : ''} from wallet`}</button>
                <p className="tiny muted" style={{ marginTop: 8 }}>If it does not go through, the full amount goes back to your wallet automatically.</p>
              </form>
            )}
          </>
        )}
        {orders.length > 0 && <>
          <h2 style={{ fontSize: '1.1rem', margin: '22px 0 8px' }}>Your payments</h2>
          {orders.map((o) => <Link key={o.reference} to={`/service/${o.reference}`} className="list-row" style={{ textDecoration: 'none', color: 'inherit' }}><div style={{ flex: 1 }}><b>{ghs(o.detail?.amountMinor ?? o.priceMinor)}</b><div className="tiny muted">{o.detail?.meter} · {dateTime(o.createdAt)}</div></div><ServicePill o={o} /></Link>)}
        </>}
      </div>
    </SiteLayout>
  );
}

const mbText = (mb: number) => (mb >= 1024 ? `${(mb / 1024).toFixed(2).replace(/\.?0+$/, '')} GB` : `${mb} MB`);
export function MashupPage() { const b = useStoreBrand(); return b ? <StoreMashup slug={b.slug} /> : <MashupOwn />; }
function MashupOwn() {
  usePageTitle('MTN MashUp');
  const user = useGate('/mashup');
  const [cat, setCat] = useState<any>(null);
  const [pick, setPick] = useState<number | null>(null);
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [orders, setOrders] = useState<any[]>([]);
  const bal = useWallet(orders.length);
  useEffect(() => { get('/api/services').then((r) => setCat(r.mashup)).catch((e) => setErr(e)); }, []);
  useEffect(() => { if (user) get('/api/services/orders').then((r) => setOrders(r.orders.filter((o: any) => o.kind === 'mashup'))).catch(() => {}); }, [user]);
  const item = cat?.items?.find((i: any) => i.comboCost === pick);
  const pay = async (e: FormEvent) => {
    e.preventDefault(); setErr(null); setBusy(true);
    try { const r = await post('/api/services/mashup', { combo_cost: pick, phone: phone.trim() }); navigate(`/service/${r.order.reference}`); } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return (
    <SiteLayout>
      <Head kicker="MTN" title="MTN MashUp" text="One 30-day package with data, MTN calls, calls to other networks and SMS. Check what is inside before you pay." />
      <div className="container" style={{ maxWidth: 620, paddingBottom: 40 }}>
        <WalletBar bal={bal} />
        {!cat ? <Loading /> : !cat.available ? <Alert kind="info">{cat.reason || 'Not available right now.'}</Alert> : (
          <>
            <div className="stack" style={{ gap: 10 }}>
              {cat.items.map((i: any) => (
                <button type="button" key={i.comboCost} onClick={() => setPick(i.comboCost)} className="card" style={{ textAlign: 'left', cursor: 'pointer', borderColor: pick === i.comboCost ? '#1B3DD6' : undefined, borderWidth: pick === i.comboCost ? 2 : 1 }}>
                  <div className="row" style={{ justifyContent: 'space-between' }}><b style={{ fontSize: '1.15rem' }}>{ghs(i.priceMinor)}</b><span className="tiny muted">{i.validityDays} days</span></div>
                  <div className="small" style={{ marginTop: 6 }}>{mbText(i.mb)} data · {i.onnetMins} MTN mins · {i.offnetMins} other-network mins · {i.sms} SMS</div>
                </button>
              ))}
            </div>
            {item && (
              <form className="card" noValidate onSubmit={pay} style={{ marginTop: 12 }}>
                <Field label="MTN number to receive it" error={fieldErr(err, 'phone')}><Input inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="0241234567" /></Field>
                {err ? <div style={{ marginBottom: 12 }}><Alert>{errMsg(err)}</Alert></div> : null}
                <button className="btn btn-dark btn-block" disabled={busy || phone.trim().length < 9}>{busy ? <Spinner /> : `Pay ${ghs(item.priceMinor)} from wallet`}</button>
                <p className="tiny muted" style={{ marginTop: 8 }}>If it does not go through, the full amount goes back to your wallet automatically.</p>
              </form>
            )}
          </>
        )}
        {orders.length > 0 && <>
          <h2 style={{ fontSize: '1.1rem', margin: '22px 0 8px' }}>Your MashUp orders</h2>
          {orders.map((o) => <Link key={o.reference} to={`/service/${o.reference}`} className="list-row" style={{ textDecoration: 'none', color: 'inherit' }}><div style={{ flex: 1 }}><b>{o.title}</b><div className="tiny muted">{o.detail?.phone} · {dateTime(o.createdAt)}</div></div><ServicePill o={o} /></Link>)}
        </>}
      </div>
    </SiteLayout>
  );
}

export function ServiceOrderPage({ reference }: { reference: string }) {
  usePageTitle(`Order ${reference}`);
  const { search } = useLocation();
  const token = search.get('t') || '';
  const storeSlug = (search.get('store') || '').toLowerCase();
  const guest = !!token;
  const gateUser = useGate(guest ? '' : `/service/${reference}`);
  const user = guest ? true : gateUser;
  const [o, setO] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  useEffect(() => {
    if (!user) return;
    let off = false; let t: number | undefined;
    const load = async () => {
      try { const r = await get(guest ? `/api/store-services/orders/${reference}?t=${encodeURIComponent(token)}` : `/api/services/orders/${reference}`); if (off) return; setO(r.order); if (['sending', 'unverified', 'awaiting_payment'].includes(r.order.status) || (r.order.kind === 'electricity' && r.order.status === 'delivered' && !r.order.token)) t = window.setTimeout(load, 4000); } catch (e) { if (!off) setErr(e); }
    };
    load();
    return () => { off = true; if (t) clearTimeout(t); };
  }, [user, reference, guest, token]);
  const payAgain = async () => { try { const r = await post(`/api/store-services/orders/${reference}/pay?t=${encodeURIComponent(token)}`, {}); if (r.authorizationUrl) window.location.href = r.authorizationUrl; else window.location.reload(); } catch (x) { setErr(x); } };
  const steps = ['Paid', o?.status === 'unverified' ? 'Unverified' : 'Sending', o?.status === 'failed' ? 'Failed' : 'Delivered'];
  const at = !o ? 0 : o.status === 'delivered' ? 3 : o.status === 'failed' ? 3 : 2;
  return (
    <SiteLayout>
      <div className="container" style={{ maxWidth: 560, padding: '24px 16px 48px' }}>
        {err ? <Alert>{errMsg(err)}</Alert> : !o ? <Loading /> : (
          <>
            <div className="row" style={{ justifyContent: 'space-between' }}><div><div className="eyebrow">{o.kind === 'afa' ? 'AFA registration' : o.kind === 'electricity' ? 'ECG electricity' : o.kind === 'water' ? 'Ghana Water' : o.kind === 'mashup' ? 'MTN MashUp' : 'Result checker'}</div><h1 style={{ fontSize: '1.5rem', margin: 0 }}>{o.title}</h1></div><ServicePill o={o} /></div>
            <div className="tiny muted mono" style={{ margin: '6px 0 14px' }}>{o.reference} · {ghs(o.priceMinor)} · {dateTime(o.createdAt)}</div>
            <div className="row" style={{ gap: 6, margin: '8px 0 16px' }}>{steps.map((s, i) => <div key={s} style={{ flex: 1, textAlign: 'center', padding: '8px 4px', borderRadius: 10, fontWeight: 700, fontSize: '.8rem', background: i < at ? (o.status === 'failed' && i === 2 ? '#FDE8E8' : '#E5E8F3') : '#F1F3F5', color: i < at ? (o.status === 'failed' && i === 2 ? '#C92A2A' : '#1B3DD6') : '#868E96' }}>{s}</div>)}</div>
            {o.message && <Alert kind={o.status === 'failed' ? 'error' : 'info'}>{o.message}</Alert>}
            {o.items?.length ? (
              <div className="card" style={{ marginTop: 12 }}>
                <b>Your PIN{o.items.length > 1 ? 's' : ''}</b>
                {o.items.map((i: any, k: number) => (
                  <div key={k} className="list-row" style={{ alignItems: 'center' }}>
                    <div style={{ flex: 1 }}><div className="tiny muted">Serial</div><div className="mono" style={{ fontWeight: 700 }}>{i.serial}</div><div className="tiny muted" style={{ marginTop: 4 }}>PIN</div><div className="mono" style={{ fontWeight: 700 }}>{i.pin}</div></div>
                    <CopyButton text={`Serial: ${i.serial}\nPIN: ${i.pin}`} />
                  </div>
                ))}
                <p className="tiny muted" style={{ marginTop: 8 }}>Keep these private. Anyone with the PIN can use it.</p>
              </div>
            ) : null}
            {o.kind === 'mashup' && o.detail?.mb ? <div className="card" style={{ marginTop: 12 }}><b>What is in it</b><div className="small" style={{ marginTop: 6 }}>{mbText(o.detail.mb)} data · {o.detail.onnetMins} MTN mins · {o.detail.offnetMins} other-network mins · {o.detail.sms} SMS · {o.detail.validityDays} days</div><div className="small muted" style={{ marginTop: 4 }}>For {o.detail.phone}</div></div> : null}
            {o.token ? (
              <div className="card" style={{ marginTop: 12 }}>
                <b>Your ECG token</b>
                <div className="list-row" style={{ alignItems: 'center' }}><div style={{ flex: 1 }}><div className="mono" style={{ fontWeight: 700, fontSize: '1.2rem', letterSpacing: 1 }}>{o.token}</div><div className="tiny muted" style={{ marginTop: 4 }}>Meter {o.detail?.meter}</div></div><CopyButton text={o.token} /></div>
                <p className="tiny muted" style={{ marginTop: 8 }}>Enter this token on your meter.</p>
              </div>
            ) : null}
            {(o.kind === 'electricity' || o.kind === 'water') && (o.detail?.meter) && <div className="small muted" style={{ marginTop: 10 }}>Meter {o.detail.meter}{o.detail.name ? ` · ${o.detail.name}` : ''} · Phone {o.detail.phone}</div>}
            {o.kind === 'water' && o.status === 'delivered' && <Alert kind="success">Your Ghana Water payment went through.</Alert>}
            {o.kind === 'afa' && o.status === 'delivered' && <Alert kind="success">MTN confirmed the registration for {o.detail?.phone}.</Alert>}
            {guest && ['awaiting_payment', 'payment_failed'].includes(o.status) && <button type="button" className="btn btn-dark btn-block" style={{ marginTop: 12 }} onClick={payAgain}>Pay {ghs(o.priceMinor)} with Mobile Money or card</button>}
            {guest ? <div className="row" style={{ marginTop: 16 }}><Link to={storeSlug ? `/store/${storeSlug}` : '/'} className="btn btn-light btn-sm">Back to the store</Link></div> : <div className="row" style={{ marginTop: 16 }}><Link to={o.kind === 'mashup' ? '/mashup' : o.kind === 'afa' ? '/afa' : o.kind === 'electricity' ? '/electricity' : o.kind === 'water' ? '/water' : '/result-checkers'} className="btn btn-light btn-sm">Back</Link><Link to="/account/transactions" className="btn btn-ghost btn-sm">Wallet history</Link></div>}
          </>
        )}
      </div>
    </SiteLayout>
  );
}
