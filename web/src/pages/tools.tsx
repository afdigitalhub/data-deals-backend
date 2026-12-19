// Number check and bulk orders.
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { get, post } from '../lib/api';
import { useApp } from '../lib/app-state';
import { dateOnly, ghs, randomKey } from '../lib/format';
import { Link, navigate, useLocation, usePageTitle } from '../lib/router';
import { SiteLayout } from '../components/layout';
import { Alert, Field, Input, Loading, NetworkBadge, Spinner, StatusPill, errMsg } from '../components/ui';
import { DelayExplainer, NumberStatusNote } from '../components/delivery';
import { IcAlert, IcBadgeCheck, IcCheck, IcList, IcWallet } from '../components/icons';

const NET: Record<string, string> = { MTN: 'MTN', AT: 'AirtelTigo', TELECEL: 'Telecel' };

export function NumberCheckPage() {
  usePageTitle('Check a number');
  const { search } = useLocation();
  const [phone, setPhone] = useState('');
  const [network, setNetwork] = useState<string>(search.get('network') || '');
  const [res, setRes] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [why, setWhy] = useState(false);
  const check = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null); setRes(null);
    try { setRes(await post('/api/public/number-check', { phone, network: network || null })); } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return (
    <SiteLayout>
      <div className="container" style={{ maxWidth: 580, padding: '24px 16px 48px' }}>
        <div className="eyebrow">Number check</div>
        <h1>Check a number before you buy</h1>
        <p className="muted">See which network a number is on, whether it has received bundles from us before, and if anything to it is on hold. We only show that one number.</p>
        <form className="card" onSubmit={check} noValidate>
          <Field label="Phone number"><Input inputMode="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="0244123456" /></Field>
          <Field label="Network you plan to buy for (optional)">
            <div className="seg-net" role="radiogroup" aria-label="Network">
              {[['', 'Any'], ['MTN', 'MTN'], ['AT', 'AirtelTigo'], ['TELECEL', 'Telecel']].map(([k, l]) => <button key={k} type="button" role="radio" aria-checked={network === k} className={network === k ? 'on' : ''} onClick={() => setNetwork(k)}>{l}</button>)}
            </div>
          </Field>
          {err ? <div style={{ marginBottom: 12 }}><Alert>{errMsg(err)}</Alert></div> : null}
          <button className="btn btn-dark btn-block btn-lg" disabled={busy || phone.replace(/\D/g, '').length < 9}>{busy ? <Spinner /> : 'Check number'}</button>
        </form>
        {res && (
          <div className="card ncheck-result" style={{ marginTop: 16 }}>
            <div className="ncheck-head"><b className="mono">{res.phone}</b>{res.detectedNetwork && <span className="row" style={{ gap: 6 }}><NetworkBadge code={res.detectedNetwork} size="sm" />{NET[res.detectedNetwork]}</span>}</div>
            <div className="ncheck-rows">
              <div className={`ncheck-row ${res.networkMatches === false ? 'warn' : res.detectedNetwork ? 'ok' : 'warn'}`}>
                {res.networkMatches === false || !res.detectedNetwork ? <IcAlert aria-hidden="true" /> : <IcCheck aria-hidden="true" />}
                <div><b>Network</b><span>{!res.detectedNetwork ? 'We could not tell the network from the number. Check it with the owner.' : res.networkMatches === false ? `This looks like a ${NET[res.detectedNetwork]} number, not ${NET[res.chosenNetwork]}. Numbers can be moved between networks, so confirm before buying.` : `Looks like a ${NET[res.detectedNetwork]} number.`}</span></div>
              </div>
              <NumberStatusNote status={res.status} phone={res.phone} />
              <div className={`ncheck-row ${res.onHold ? 'warn' : 'ok'}`}>
                {res.onHold ? <IcAlert aria-hidden="true" /> : <IcCheck aria-hidden="true" />}
                <div><b>Hold list</b><span>{res.onHold ? `${res.held.length} bundle${res.held.length > 1 ? 's are' : ' is'} waiting for this number. Payments are safe.` : 'Nothing on hold for this number.'}</span></div>
              </div>
              {res.held?.map((h: any, i: number) => <div key={i} className="list-row"><NetworkBadge code={h.network} size="sm" /><div><b>{h.product}</b><div className="tiny muted">Since {dateOnly(h.since)}</div></div><span style={{ marginLeft: 'auto' }}><StatusPill status={h.status} label={h.label} /></span></div>)}
            </div>
            <div className="row" style={{ marginTop: 12 }}>
              <Link to={`/data-bundles${res.detectedNetwork ? `?network=${res.detectedNetwork}` : ''}`} className="btn btn-yellow">Buy data for this number</Link>
              <button className="btn btn-ghost btn-sm" onClick={() => setWhy(true)}>Why can data take longer?</button>
            </div>
          </div>
        )}
        {why && <DelayExplainer onClose={() => setWhy(false)} />}
      </div>
    </SiteLayout>
  );
}

// ---------- Bulk orders ----------
const SAMPLE = '0244123456, 2\n0201234567, 5\n0271234567 1GB';
export function BulkPage() {
  usePageTitle('Bulk orders');
  const { user, userLoaded, agent } = useApp();
  const { search } = useLocation();
  const [text, setText] = useState('');
  const [network, setNetwork] = useState('');
  const [chk, setChk] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [pay, setPay] = useState<'wallet' | 'mobile_money'>('wallet');
  const [done, setDone] = useState<any>(null);
  const [bal, setBal] = useState<number | null>(null);
  const key = useMemo(() => randomKey(), [chk?.totalMinor, text]); // a new key whenever the list changes
  useEffect(() => { if (userLoaded && !user) navigate(`/login?next=${encodeURIComponent('/bulk')}`, { replace: true }); }, [user, userLoaded]);
  useEffect(() => { if (user) get('/api/account/wallet').then((r) => setBal(r.balanceMinor)).catch(() => {}); }, [user, done]);
  // Back from Mobile Money: confirm the top-up, then follow the batch until it is placed.
  useEffect(() => {
    const b = search.get('batch'); const dep = search.get('ref');
    if (!b || !user) return;
    let n = 0; let off = false;
    const tick = async () => {
      if (dep && n === 0) await get(`/api/account/wallet/deposits/${dep}`).catch(() => {});
      const r = await get(`/api/bulk/batches/${b}`).catch(() => null);
      if (off) return;
      if (r) setDone(r);
      if ((!r || r.batch.status === 'awaiting_payment') && ++n < 20) setTimeout(tick, 3000);
    };
    tick();
    return () => { off = true; };
  }, [search, user]);
  const lines = text.split(/\r?\n/).filter((l) => l.trim()).length;
  const check = async () => { setBusy(true); setErr(null); try { setChk(await post('/api/bulk/check', { text, network: network || null })); } catch (e) { setErr(e); } finally { setBusy(false); } };
  const order = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await post('/api/bulk/orders', { text, network: network || null, pay, expected_total_minor: chk.totalMinor, idempotency_key: key });
      if (r.authorizationUrl) { location.href = r.authorizationUrl; return; }
      setDone(await get(`/api/bulk/batches/${r.reference}`)); setChk(null); setText('');
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  if (!user) return <SiteLayout><Loading /></SiteLayout>;
  const short = bal !== null && chk && pay === 'wallet' && bal < chk.totalMinor;
  return (
    <SiteLayout>
      <div className="container" style={{ maxWidth: 760, padding: '24px 16px 48px' }}>
        <div className="eyebrow">Bulk orders</div>
        <h1>Send bundles to many numbers</h1>
        <p className="muted">Paste up to 50 lines: the number, then the size. We check every line, show the total, and you pay once.</p>
        {done && <BulkDone d={done} onNew={() => { setDone(null); navigate('/bulk', { replace: true }); }} />}
        {!done && (
          <div className="card">
            <div className="row between" style={{ marginBottom: 8 }}>
              <label className="step-label" htmlFor="bulk-text" style={{ margin: 0 }}>Numbers and sizes</label>
              <span className={`tiny ${lines > 50 ? 'danger-text' : 'muted'}`}>{lines} / 50 lines</span>
            </div>
            <textarea id="bulk-text" className="textarea bulk-text" value={text} onChange={(e) => { setText(e.target.value); setChk(null); }} placeholder={SAMPLE} spellCheck={false} />
            <div className="row between" style={{ marginTop: 10, gap: 10 }}>
              <div className="seg-net" role="radiogroup" aria-label="Network">
                {[['', 'Detect from number'], ['MTN', 'All MTN'], ['AT', 'All AirtelTigo'], ['TELECEL', 'All Telecel']].map(([k, l]) => <button key={k} type="button" role="radio" aria-checked={network === k} className={network === k ? 'on' : ''} onClick={() => { setNetwork(k); setChk(null); }}>{l}</button>)}
              </div>
              <button className="btn btn-dark" disabled={busy || !lines || lines > 50} onClick={check}>{busy && !chk ? <Spinner /> : 'Check lines'}</button>
            </div>
            <p className="tiny muted" style={{ margin: '8px 0 0' }}>Sizes: 1, 2, 5 or 1GB, 500MB. One line per number. Separate with a comma or a space.</p>
          </div>
        )}
        {err ? <div style={{ marginTop: 12 }}><Alert>{errMsg(err)}</Alert></div> : null}
        {chk && !done && (
          <div className="card" style={{ marginTop: 16 }}>
            <div className="row between" style={{ marginBottom: 6 }}>
              <h2 style={{ margin: 0, fontSize: 'var(--fs-h4)' }}>Check results</h2>
              <div className="row" style={{ gap: 6 }}>{chk.agentPrices && <span className="agent-chip">Agent prices applied</span>}<span className="pill pill-success">{chk.okCount} ready</span>{chk.errorCount > 0 && <span className="pill pill-danger">{chk.errorCount} to fix</span>}</div>
            </div>
            <div className="bulk-lines">
              {chk.lines.map((l: any) => (
                <div key={l.line} className={`bulk-line ${l.status}`}>
                  <span className="bulk-n">{l.line}</span>
                  {l.status === 'ok' ? <>
                    <NetworkBadge code={l.network} size="sm" />
                    <div className="bulk-main"><b className="mono">{l.phone}</b><span>{l.productName} · {l.verified ? <span className="ok-text"><IcBadgeCheck width={14} height={14} /> Verified</span> : <span className="warn-text">Not verified, first delivery can take longer</span>}</span></div>
                    <b className="num">{ghs(l.priceMinor)}</b>
                  </> : <div className="bulk-main"><b className="mono">{l.raw}</b><span className="danger-text">{l.error}</span></div>}
                </div>
              ))}
            </div>
            {chk.errorCount > 0 ? <div style={{ marginTop: 12 }}><Alert kind="warn">Fix or remove the lines marked in red, then check again.</Alert></div> : (
              <>
                <div className="bulk-total"><span>Total for {chk.okCount} bundle{chk.okCount > 1 ? 's' : ''}</span><b>{ghs(chk.totalMinor)}</b></div>
                <div className="pay-choice">
                  <label className={`pay-opt ${pay === 'wallet' ? 'on' : ''}`}><input type="radio" name="bulkpay" checked={pay === 'wallet'} onChange={() => setPay('wallet')} /><IcWallet /><div><b>Wallet</b><span>{bal !== null ? `Balance ${ghs(bal)}` : ''}{short ? ' · not enough' : ''}</span></div></label>
                  <label className={`pay-opt ${pay === 'mobile_money' ? 'on' : ''}`}><input type="radio" name="bulkpay" checked={pay === 'mobile_money'} onChange={() => setPay('mobile_money')} /><IcList /><div><b>Mobile Money</b><span>One payment, then all orders are placed</span></div></label>
                </div>
                {short && <p className="small warn-text" style={{ margin: '8px 0 0' }}>Your wallet is short by {ghs(chk.totalMinor - bal!)}. <Link to="/account/deposit" className="link">Top up</Link> or pay with Mobile Money.</p>}
                <button className="btn btn-yellow btn-block btn-lg" style={{ marginTop: 14 }} disabled={busy || !!short} onClick={order}>{busy ? <Spinner /> : `Pay ${ghs(chk.totalMinor)} and send ${chk.okCount} bundles`}</button>
                <p className="tiny muted" style={{ textAlign: 'center', margin: '8px 0 0' }}>{pay === 'wallet' ? 'All or nothing: if any line cannot be placed, nothing is charged.' : 'Your payment goes to your wallet first, then every order is placed at once.'}</p>
              </>
            )}
          </div>
        )}
        {agent && agent.status === 'active' && !chk && !done && <p className="small muted" style={{ marginTop: 12 }}>As an agent you pay your cost prices on bulk orders.</p>}
      </div>
    </SiteLayout>
  );
}

function BulkDone({ d, onNew }: { d: any; onNew: () => void }) {
  const b = d.batch;
  if (b.status === 'awaiting_payment') return <div className="card"><Alert kind="info">We are waiting for your Mobile Money payment for batch {b.reference}. This page updates when it is confirmed.</Alert><button className="btn btn-light btn-sm" style={{ marginTop: 10 }} onClick={() => location.reload()}>Refresh</button></div>;
  if (b.status === 'failed') return <div className="card"><Alert>Batch {b.reference} was not placed: {b.error}. Any payment is safe in your wallet.</Alert><button className="btn btn-dark btn-sm" style={{ marginTop: 10 }} onClick={onNew}>Start again</button></div>;
  return (
    <div className="card bulk-done">
      <div className="bulk-done-head"><span className="bulk-done-ic"><IcCheck /></span><div><b>{d.orders.length} bundles are on their way</b><span>Batch {b.reference} · {ghs(b.totalMinor)} paid</span></div></div>
      {d.orders.map((o: any) => (
        <div key={o.reference} className="bulk-line ok"><NetworkBadge code={o.network_code} size="sm" /><div className="bulk-main"><b className="mono">{o.recipient_phone}</b><span>{o.product} · <span className="mono">{o.reference}</span></span></div><StatusPill status={o.status === 'successful' ? 'delivered' : o.status === 'needs_review' ? 'registering' : ['failed', 'refunded', 'refund_pending'].includes(o.status) ? 'failed' : 'sending'} /></div>
      ))}
      <div className="row" style={{ marginTop: 12 }}><Link to="/account/orders" className="btn btn-dark btn-sm">My orders</Link><button className="btn btn-ghost btn-sm" onClick={onNew}>New bulk order</button></div>
    </div>
  );
}
