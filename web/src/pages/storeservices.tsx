// AFA, Result checkers and MashUp on a store link: the visitor pays with Mobile Money or card. No login, no wallet.
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { get, post, put } from '../lib/api';
import { ghs } from '../lib/format';
import { Link, usePageTitle } from '../lib/router';
import { SiteLayout } from '../components/layout';
import { Alert, Field, Input, Loading, NetworkBadge, Select, Spinner, errMsg, fieldErr } from '../components/ui';
import { SizeText } from '../components/delivery';

const mbText = (mb: number) => (mb >= 1024 ? `${(mb / 1024).toFixed(2).replace(/\.?0+$/, '')} GB` : `${mb} MB`);

function useStoreCatalog(slug: string) {
  const [cat, setCat] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  useEffect(() => { get(`/api/store/${encodeURIComponent(slug)}/services`).then(setCat).catch(setErr); }, [slug]);
  return { cat, err };
}

/** Starts the order on the server (it works out the price) and sends the visitor to the secure payment page. */
function usePayFlow(slug: string, kind: 'afa' | 'checker' | 'mashup') {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const go = async (body: Record<string, unknown>) => {
    setErr(null); setBusy(true);
    try {
      const r = await post(`/api/store/${encodeURIComponent(slug)}/services/${kind}`, body);
      window.location.href = r.authorizationUrl;
    } catch (x) { setErr(x); setBusy(false); }
  };
  return { busy, err, go };
}

function Shell({ kicker, title, text, children, max = 560 }: { kicker: string; title: string; text: string; children: ReactNode; max?: number }) {
  usePageTitle(title);
  return (
    <SiteLayout>
      <div className="container page-head"><div className="eyebrow">{kicker}</div><h1>{title}</h1><p className="muted">{text}</p></div>
      <div className="container" style={{ maxWidth: max, paddingBottom: 40 }}>{children}</div>
    </SiteLayout>
  );
}
const PayNote = () => <p className="tiny muted" style={{ marginTop: 8 }}>You pay with Mobile Money or card on a secure page. If it does not go through, your payment is returned to you automatically.</p>;

export function StoreAfa({ slug }: { slug: string }) {
  const { cat: all, err: loadErr } = useStoreCatalog(slug);
  const cat = all?.afa;
  const [f, setF] = useState({ full_name: '', phone: '', id_number: 'GHA-', dob: '', region: '', town: '', occupation: '' });
  const { busy, err, go } = usePayFlow(slug, 'afa');
  useEffect(() => { if (cat?.regions?.length) setF((x) => (x.region ? x : { ...x, region: cat.regions[0] })); }, [cat]);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const submit = (e: FormEvent) => { e.preventDefault(); go(f); };
  return (
    <Shell kicker="MTN" title="AFA registration" text="Register an MTN number for AFA. Use the details exactly as on the Ghana Card.">
      {loadErr ? <Alert>{errMsg(loadErr)}</Alert> : !cat ? <Loading /> : !cat.available ? <Alert kind="info">{cat.reason || 'Not available right now.'}</Alert> : (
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
          {err && !['full_name', 'phone', 'id_number', 'dob', 'town', 'occupation'].some((k) => fieldErr(err, k)) ? <div style={{ marginBottom: 12 }}><Alert>{errMsg(err)}</Alert></div> : null}
          <button className="btn btn-dark btn-block" disabled={busy}>{busy ? <Spinner /> : `Pay ${ghs(cat.priceMinor)} and register`}</button>
          <PayNote />
        </form>
      )}
    </Shell>
  );
}

export function StoreChecker({ slug }: { slug: string }) {
  const { cat: all, err: loadErr } = useStoreCatalog(slug);
  const cat = all?.checker;
  const [pick, setPick] = useState('');
  const [qty, setQty] = useState('1');
  const [phone, setPhone] = useState('');
  const { busy, err, go } = usePayFlow(slug, 'checker');
  useEffect(() => { if (cat?.items?.length) setPick((p) => p || cat.items[0].id); }, [cat]);
  const item = cat?.items?.find((i: any) => i.id === pick);
  const n = Math.max(1, Math.min(25, Number(qty) || 1));
  const submit = (e: FormEvent) => { e.preventDefault(); go({ checker_id: pick, quantity: n, phone: phone.trim() || null }); };
  return (
    <Shell kicker="Exam results" title="Result checkers" text="Buy a WAEC or BECE results checker. The serial and PIN show here the moment it is ready.">
      {loadErr ? <Alert>{errMsg(loadErr)}</Alert> : !cat ? <Loading /> : !cat.available ? <Alert kind="info">{cat.reason || 'Not available right now.'}</Alert> : (
        <form className="card" noValidate onSubmit={submit}>
          <Field label="Which checker"><Select value={pick} onChange={(e) => setPick(e.target.value)}>{cat.items.map((i: any) => <option key={i.id} value={i.id}>{i.name} · {ghs(i.priceMinor)}</option>)}</Select></Field>
          <Field label="How many (1 to 25)"><Input inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, ''))} /></Field>
          <Field label="Text the PIN to this number (optional)" error={fieldErr(err, 'phone')}><Input inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="0241234567" /></Field>
          {err && !fieldErr(err, 'phone') ? <div style={{ marginBottom: 12 }}><Alert>{errMsg(err)}</Alert></div> : null}
          <button className="btn btn-dark btn-block" disabled={busy || !item}>{busy ? <Spinner /> : `Pay ${item ? ghs(item.priceMinor * n) : ''}`}</button>
          <PayNote />
        </form>
      )}
    </Shell>
  );
}

/** What the store sells besides bundles, for the store page. Null until known; only services that are on sale right now. */
export function useStoreExtras(slug: string, on: boolean): { mashup: any[]; afaMinor: number | null } | null {
  const [x, setX] = useState<{ mashup: any[]; afaMinor: number | null } | null>(null);
  useEffect(() => {
    if (!on) return;
    let off = false;
    get(`/api/store/${encodeURIComponent(slug)}/services`).then((r) => { if (!off) setX({ mashup: r.mashup?.available ? r.mashup.items : [], afaMinor: r.afa?.available ? r.afa.priceMinor : null }); }).catch(() => {});
    return () => { off = true; };
  }, [slug, on]);
  return x;
}

/** MTN MashUp packages and AFA registration, shown as cards next to the MTN bundles on a store link. */
export function StoreExtras({ slug, x }: { slug: string; x: { mashup: any[]; afaMinor: number | null } }) {
  const q = `?store=${encodeURIComponent(slug)}`;
  return (
    <>
      {x.mashup.length > 0 && <section id="store-mashup" data-net="MTN" className="store-net">
        <div className="store-net-head"><NetworkBadge code="MTN" /><h3>MTN MashUp</h3><span>{x.mashup.length} package{x.mashup.length === 1 ? '' : 's'}</span></div>
        <p className="small muted" style={{ margin: '-4px 0 10px' }}>Data, calls and SMS in one package.</p>
        <div className="bcard-grid store-grid">
          {x.mashup.map((i) => (
            <div key={i.comboCost} className="bcard" data-net="MTN">
              <SizeText mb={i.mb} />
              <span className="sx-in">{i.onnetMins} MTN mins, {i.offnetMins} other mins, {i.sms} SMS</span>
              <span className="bcard-chip">{i.validityDays} days</span>
              <div className="bcard-bottom"><b className="bcard-price">{ghs(i.priceMinor)}</b><Link to={`/mashup${q}&pick=${encodeURIComponent(i.comboCost)}`} className="btn btn-yellow btn-sm" aria-label={`Buy MTN MashUp for ${ghs(i.priceMinor)}`}>Buy</Link></div>
            </div>
          ))}
        </div>
      </section>}
      {x.afaMinor !== null && <section id="store-afa" data-net="MTN" className="store-net">
        <div className="store-net-head"><NetworkBadge code="MTN" /><h3>AFA registration</h3></div>
        <div className="bcard-grid store-grid sx-one">
          <div className="bcard" data-net="MTN">
            <div className="size-text"><b>MTN AFA</b></div>
            <span className="sx-in">Register your MTN number for AFA with your Ghana Card</span>
            <div className="bcard-bottom"><b className="bcard-price">{ghs(x.afaMinor)}</b><Link to={`/afa${q}`} className="btn btn-yellow btn-sm" aria-label={`Register for AFA for ${ghs(x.afaMinor)}`}>Register</Link></div>
          </div>
        </div>
      </section>}
    </>
  );
}

export function StoreMashup({ slug }: { slug: string }) {
  const { cat: all, err: loadErr } = useStoreCatalog(slug);
  const cat = all?.mashup;
  // Coming from a card on the store page: that package is already chosen.
  const [pick, setPick] = useState<number | null>(() => Number(new URLSearchParams(location.search).get('pick')) || null);
  const [phone, setPhone] = useState('');
  const { busy, err, go } = usePayFlow(slug, 'mashup');
  const item = cat?.items?.find((i: any) => i.comboCost === pick);
  const submit = (e: FormEvent) => { e.preventDefault(); go({ combo_cost: pick, phone: phone.trim() }); };
  return (
    <Shell kicker="MTN" title="MTN MashUp" text="One 30-day package with data, MTN calls, calls to other networks and SMS. Check what is inside before you pay." max={620}>
      {loadErr ? <Alert>{errMsg(loadErr)}</Alert> : !cat ? <Loading /> : !cat.available ? <Alert kind="info">{cat.reason || 'Not available right now.'}</Alert> : (
        <>
          <div className="stack" style={{ gap: 10 }}>
            {cat.items.map((i: any) => (
              <button type="button" key={i.comboCost} aria-pressed={pick === i.comboCost} ref={(el) => { if (el && pick === i.comboCost && !el.dataset.seen) { el.dataset.seen = '1'; el.scrollIntoView({ block: 'center' }); } }} onClick={() => setPick(i.comboCost)} className="card" style={{ textAlign: 'left', cursor: 'pointer', borderColor: pick === i.comboCost ? '#0D4F38' : undefined, borderWidth: pick === i.comboCost ? 2 : 1 }}>
                <div className="row" style={{ justifyContent: 'space-between' }}><b style={{ fontSize: '1.15rem' }}>{ghs(i.priceMinor)}</b><span className="tiny muted">{i.validityDays} days</span></div>
                <div className="small" style={{ marginTop: 6 }}>{mbText(i.mb)} data · {i.onnetMins} MTN mins · {i.offnetMins} other-network mins · {i.sms} SMS</div>
              </button>
            ))}
          </div>
          {item && (
            <form className="card" noValidate onSubmit={submit} style={{ marginTop: 12 }}>
              <Field label="MTN number to receive it" error={fieldErr(err, 'phone')}><Input inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="0241234567" /></Field>
              {err && !fieldErr(err, 'phone') ? <div style={{ marginBottom: 12 }}><Alert>{errMsg(err)}</Alert></div> : null}
              <button className="btn btn-dark btn-block" disabled={busy || phone.trim().length < 9}>{busy ? <Spinner /> : `Pay ${ghs(item.priceMinor)}`}</button>
              <PayNote />
            </form>
          )}
        </>
      )}
    </Shell>
  );
}

/** The store owner's own prices for AFA, Result checkers and MashUp on their store link (agents and resellers). */
export function ServicePrices() {
  const [d, setD] = useState<any>(null);
  const [v, setV] = useState<Record<string, string>>({ afa: '', checker: '', mashup: '' });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const load = () => get('/api/agent/service-prices').then((r) => { setD(r); setV({ afa: String(r.markups.afa / 100), checker: String(r.markups.checker / 100), mashup: String(r.markups.mashup / 100) }); }).catch(setErr);
  useEffect(() => { load(); }, []);
  const save = async () => {
    setBusy(true); setErr(null); setMsg(null);
    try {
      const n = (x: string) => Math.round((Number(x) || 0) * 100);
      await put('/api/agent/service-prices', { afa_minor: n(v.afa), checker_minor: n(v.checker), mashup_minor: n(v.mashup) });
      setMsg('Saved. Your store link now shows these prices.'); await load();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  if (!d) return err ? <Alert>{errMsg(err)}</Alert> : null;
  const rows: [string, string, number | null][] = [['afa', 'AFA registration', d.base.afa], ['checker', 'Result checker (each)', d.base.checker], ['mashup', 'MTN MashUp (each)', d.base.mashup]];
  return (
    <div className="card" style={{ marginTop: 18 }}>
      <h3 style={{ margin: '0 0 4px' }}>Your prices for AFA, Result checkers and MashUp</h3>
      <p className="small muted" style={{ marginTop: 0 }}>Customers on your store link pay with Mobile Money. Add your own amount on top of our price. It is yours when the order is delivered.</p>
      {rows.map(([k, label, base]) => (
        <Field key={k} label={label} hint={base === null ? 'Not on sale right now' : `Our price ${ghs(base)}. Customer pays ${ghs(base + Math.round((Number(v[k]) || 0) * 100))}`}>
          <div className="prefix-input"><span>GHS</span><input inputMode="decimal" aria-label={`Your add-on for ${label}`} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value.replace(/[^\d.]/g, '') })} /></div>
        </Field>
      ))}
      {msg ? <Alert kind="success">{msg}</Alert> : null}
      {err ? <Alert>{errMsg(err)}</Alert> : null}
      <button className="btn btn-dark btn-block" disabled={busy} onClick={save}>{busy ? <Spinner /> : 'Save my prices'}</button>
    </div>
  );
}
