// A list of numbers on a store link: no account, one Mobile Money payment, one order for each number.
import { useEffect, useRef, useState } from 'react';
import { ApiError, get, post } from '../lib/api';
import { ghs, normalizePhone, randomKey } from '../lib/format';
import { Link, navigate, useLocation, usePageTitle } from '../lib/router';
import { SiteLayout } from '../components/layout';
import { Alert, Empty, Field, Input, Loading, NetworkBadge, Spinner, StatusPill, errMsg } from '../components/ui';
import { takeBulkDraft } from './numbers';
import { IcCheck, IcStore } from '../components/icons';

const SAMPLE = '0244123456 @ 5GB\n0201234567 @ 2GB\n0271234567 @ 1GB';
const finished = (o: any) => o.status === 'delivered' || o.statusLabel === 'Refunded';

export function StoreBulkPage({ slug }: { slug: string }) {
  usePageTitle('Buy for many numbers');
  const { search } = useLocation();
  const batch = search.get('batch'); const token = search.get('t') || '';
  const [store, setStore] = useState<any>(null);
  const [gone, setGone] = useState<string | null>(null);
  const [text, setText] = useState(takeBulkDraft);
  const [network, setNetwork] = useState('');
  const [phone, setPhone] = useState('');
  const [chk, setChk] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [phoneErr, setPhoneErr] = useState<string | null>(null);
  const key = useRef(randomKey());
  useEffect(() => { get(`/api/store/${encodeURIComponent(slug)}`).then((r) => setStore(r.store)).catch((e) => setGone(errMsg(e))); }, [slug]);
  const change = () => { setChk(null); setErr(null); key.current = randomKey(); };
  const lines = text.split(/\r?\n/).filter((l) => l.trim()).length;
  const body = () => ({ text, network: network || null });
  const check = async () => { setBusy(true); setErr(null); key.current = randomKey(); try { setChk(await post(`/api/store/${encodeURIComponent(slug)}/bulk/check`, body())); } catch (e) { setErr(e); } finally { setBusy(false); } };
  const pay = async () => {
    const contact = phone.trim() ? normalizePhone(phone) : null;
    if (phone.trim() && !contact) { setPhoneErr('Enter a Ghana number like 0244123456'); return; }
    setBusy(true); setErr(null); setPhoneErr(null);
    try {
      const r = await post(`/api/store/${encodeURIComponent(slug)}/bulk/orders`, { ...body(), contact_phone: contact, expected_total_minor: chk.totalMinor, idempotency_key: key.current });
      if (r.authorizationUrl) { location.href = r.authorizationUrl; return; }
      navigate(`/store/${slug}/bulk?batch=${r.reference}&t=${encodeURIComponent(r.token)}`);
    } catch (e) {
      // The site answered no: the next try is a new one. No answer at all (bad network): the same key, so nobody pays twice.
      if (e instanceof ApiError && e.status >= 400 && e.status < 500) { key.current = randomKey(); if (e.code === 'price_changed') setChk(null); }
      setErr(e);
    } finally { setBusy(false); }
  };
  if (gone) return <SiteLayout><div className="container section"><Empty icon={<IcStore />} title="Store not found">{gone}</Empty></div></SiteLayout>;
  if (!store) return <SiteLayout><Loading /></SiteLayout>;
  return (
    <SiteLayout>
      <div className="container" style={{ maxWidth: 680, padding: '24px 16px 48px' }}>
        {batch ? <ListResult slug={slug} reference={batch} token={token} /> : store.closedReason ? <Empty icon={<IcStore />} title="This store is closed for now">{store.storeName} is not taking orders at the moment.</Empty> : (
          <>
            <h1>Buy for many numbers</h1>
            <p className="muted">Paste your list, check it, then pay once.</p>
            <div className="card">
              <div className="row between" style={{ marginBottom: 8 }}>
                <label className="step-label" htmlFor="sb-text" style={{ margin: 0 }}>Numbers and sizes</label>
                <span className={`tiny ${lines > 50 ? 'danger-text' : 'muted'}`}>{lines} / 50</span>
              </div>
              <textarea id="sb-text" className="textarea bulk-text" value={text} onChange={(e) => { setText(e.target.value); change(); }} placeholder={SAMPLE} spellCheck={false} autoCapitalize="none" autoCorrect="off" />
              <p className="tiny muted" style={{ margin: '8px 0 12px' }}>One number on each line, then the size.</p>
              <Field label="Network"><select className="select" value={network} onChange={(e) => { setNetwork(e.target.value); change(); }}><option value="">Find it from each number</option><option value="MTN">All MTN</option><option value="TELECEL">All Telecel</option><option value="AT">All AirtelTigo</option></select></Field>
              {!chk && <button className="btn btn-yellow btn-block btn-lg" disabled={busy || !lines || lines > 50} onClick={check}>{busy ? <Spinner /> : 'Check my list'}</button>}
            </div>
            {err ? <div style={{ marginTop: 12 }}><Alert>{errMsg(err)}</Alert></div> : null}
            {chk && (
              <div className="card" style={{ marginTop: 16 }}>
                <div className="row between" style={{ marginBottom: 6 }}><h2 style={{ margin: 0, fontSize: 'var(--fs-h4)' }}>Your list</h2><div className="row" style={{ gap: 6 }}>{chk.okCount > 0 && <span className="pill pill-success">{chk.okCount} ready</span>}{chk.errorCount > 0 && <span className="pill pill-danger">{chk.errorCount} to fix</span>}</div></div>
                <div className="bulk-lines">
                  {chk.lines.map((l: any) => (
                    <div key={l.line} className={`bulk-line ${l.status}`}>
                      <span className="bulk-n">{l.line}</span>
                      {l.status === 'ok' ? <><NetworkBadge code={l.network} size="sm" /><div className="bulk-main"><b className="mono">{l.phone}</b><span>{l.productName}{l.numberState === 'checking' ? ' · may take longer' : ''}</span></div><b className="num">{ghs(l.priceMinor)}</b></>
                        : <div className="bulk-main"><b className="mono">{l.raw}</b><span className="danger-text">{l.error}</span></div>}
                    </div>
                  ))}
                </div>
                {chk.errorCount > 0 ? <div style={{ marginTop: 12 }}><Alert kind="warn">Correct the red lines in your list above, then check again.</Alert></div> : (
                  <>
                    <div className="bulk-total"><span>Total for {chk.okCount} bundle{chk.okCount > 1 ? 's' : ''}</span><b>{ghs(chk.totalMinor)}</b></div>
                    <Field label="Your own number (optional)" error={phoneErr || undefined}><Input inputMode="tel" autoComplete="tel" value={phone} onChange={(e) => { setPhone(e.target.value); setPhoneErr(null); key.current = randomKey(); }} placeholder="0244123456" /></Field>
                    <button className="btn btn-yellow btn-block btn-lg" disabled={busy} onClick={pay}>{busy ? <Spinner /> : `Pay ${ghs(chk.totalMinor)}`}</button>
                    <p className="tiny muted" style={{ textAlign: 'center', margin: '8px 0 0' }}>One Mobile Money payment for all of them.</p>
                  </>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </SiteLayout>
  );
}

function ListResult({ slug, reference, token }: { slug: string; reference: string; token: string }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let off = false; let t: ReturnType<typeof setTimeout>; let n = 0;
    const tick = async () => {
      try {
        const r = await get(`/api/store/${encodeURIComponent(slug)}/bulk/${encodeURIComponent(reference)}?t=${encodeURIComponent(token)}`);
        if (off) return; setD(r); setErr(null);
        if (r.list.status === 'success' && r.orders.every(finished)) return;
      } catch (e) { if (off) return; setErr(errMsg(e)); if (e instanceof ApiError && e.status === 404) return; }
      n++; t = setTimeout(tick, n < 10 ? 4000 : 15000);
    };
    tick();
    return () => { off = true; clearTimeout(t); };
  }, [slug, reference, token]);
  if (!d) return err ? <Alert>{err}</Alert> : <Loading />;
  const { list, orders } = d; const paid = list.status === 'success';
  const again = <Link to={`/store/${slug}/bulk`} className="btn btn-light">New list</Link>;
  if (!paid) return (
    <div className="card">
      <h1 style={{ fontSize: 'var(--fs-h3)' }}>{list.status === 'initialized' ? 'Waiting for your payment' : 'Payment not completed'}</h1>
      <p className="muted">{list.status === 'initialized' ? `${ghs(list.totalMinor)} for ${orders.length} bundles. This page changes by itself when the payment is confirmed.` : 'Nothing was sent. If money left your wallet, wait a little: we check again by ourselves.'}</p>
      <div className="row">{list.authorizationUrl && <a href={list.authorizationUrl} className="btn btn-yellow">Pay {ghs(list.totalMinor)}</a>}{again}</div>
    </div>
  );
  const done = orders.filter((o: any) => o.status === 'delivered').length;
  return (
    <div className="card bulk-done">
      <div className="bulk-done-head"><span className="bulk-done-ic"><IcCheck /></span><div><b>{done === orders.length ? 'All delivered' : done ? `${done} of ${orders.length} delivered` : `Sending ${orders.length} bundle${orders.length > 1 ? 's' : ''}`}</b><span>{ghs(list.totalMinor)} paid · <span className="mono">{list.reference}</span></span></div></div>
      {orders.map((o: any) => (
        <Link key={o.reference} to={`/order/${o.reference}?t=${encodeURIComponent(o.token)}`} className="bulk-line ok"><NetworkBadge code={o.network} size="sm" /><div className="bulk-main"><b className="mono">{o.phone}</b><span>{o.product} · <span className="mono">{o.reference}</span></span></div><StatusPill status={o.status} label={o.statusLabel} /></Link>
      ))}
      <div className="row" style={{ marginTop: 12 }}>{again}</div>
    </div>
  );
}
