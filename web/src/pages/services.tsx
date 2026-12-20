// Result checkers and MTN AFA registration. Paid from the wallet; the order page follows delivery live.
import { useEffect, useState, type FormEvent } from 'react';
import { get, post } from '../lib/api';
import { useApp } from '../lib/app-state';
import { dateTime, ghs } from '../lib/format';
import { Link, navigate, usePageTitle } from '../lib/router';
import { SiteLayout } from '../components/layout';
import { Alert, CopyButton, Field, Input, Loading, Select, Spinner, StatusPill, errMsg, fieldErr } from '../components/ui';

function useGate(next: string) {
  const { user, userLoaded } = useApp();
  useEffect(() => { if (userLoaded && !user) navigate(`/login?next=${encodeURIComponent(next)}`, { replace: true }); }, [user, userLoaded, next]);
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

export function ResultCheckersPage() {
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

export function AfaPage() {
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

export function ServiceOrderPage({ reference }: { reference: string }) {
  usePageTitle(`Order ${reference}`);
  const user = useGate(`/service/${reference}`);
  const [o, setO] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  useEffect(() => {
    if (!user) return;
    let off = false; let t: number | undefined;
    const load = async () => {
      try { const r = await get(`/api/services/orders/${reference}`); if (off) return; setO(r.order); if (['sending', 'unverified'].includes(r.order.status)) t = window.setTimeout(load, 4000); } catch (e) { if (!off) setErr(e); }
    };
    load();
    return () => { off = true; if (t) clearTimeout(t); };
  }, [user, reference]);
  const steps = ['Paid', o?.status === 'unverified' ? 'Unverified' : 'Sending', o?.status === 'failed' ? 'Failed' : 'Delivered'];
  const at = !o ? 0 : o.status === 'delivered' ? 3 : o.status === 'failed' ? 3 : 2;
  return (
    <SiteLayout>
      <div className="container" style={{ maxWidth: 560, padding: '24px 16px 48px' }}>
        {err ? <Alert>{errMsg(err)}</Alert> : !o ? <Loading /> : (
          <>
            <div className="row" style={{ justifyContent: 'space-between' }}><div><div className="eyebrow">{o.kind === 'afa' ? 'AFA registration' : 'Result checker'}</div><h1 style={{ fontSize: '1.5rem', margin: 0 }}>{o.title}</h1></div><ServicePill o={o} /></div>
            <div className="tiny muted mono" style={{ margin: '6px 0 14px' }}>{o.reference} · {ghs(o.priceMinor)} · {dateTime(o.createdAt)}</div>
            <div className="row" style={{ gap: 6, margin: '8px 0 16px' }}>{steps.map((s, i) => <div key={s} style={{ flex: 1, textAlign: 'center', padding: '8px 4px', borderRadius: 10, fontWeight: 700, fontSize: '.8rem', background: i < at ? (o.status === 'failed' && i === 2 ? '#FDE8E8' : '#E5F3EC') : '#F1F3F5', color: i < at ? (o.status === 'failed' && i === 2 ? '#C92A2A' : '#0D4F38') : '#868E96' }}>{s}</div>)}</div>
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
            {o.kind === 'afa' && o.status === 'delivered' && <Alert kind="success">MTN confirmed the registration for {o.detail?.phone}.</Alert>}
            <div className="row" style={{ marginTop: 16 }}><Link to={o.kind === 'afa' ? '/afa' : '/result-checkers'} className="btn btn-light btn-sm">Back</Link><Link to="/account/transactions" className="btn btn-ghost btn-sm">Wallet history</Link></div>
          </>
        )}
      </div>
    </SiteLayout>
  );
}
