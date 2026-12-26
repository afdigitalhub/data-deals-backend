// Price lock (fixed prices for some days) and pay later (approved customers only).
import { useEffect, useMemo, useState } from 'react';
import { get, post } from '../lib/api';
import { useApp } from '../lib/app-state';
import { cedisToMinor, dataSize, ghs, minorToCedis, randomKey } from '../lib/format';
import { Link, useLocation, usePageTitle } from '../lib/router';
import { SiteLayout } from '../components/layout';
import { Alert, Field, Input, Loading, NetworkBadge, Spinner, StatusPill, errMsg } from '../components/ui';
import { IcCard, IcPhone, IcWallet } from '../components/icons';
import { AccountShell } from './account';

export const day = (d: string) => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const short = (d: string) => new Date(d).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
type Pay = 'wallet' | 'mobile_money' | 'card';
/** The same three ways to pay as everywhere else. The wallet is offered only when it covers the amount. */
export function PayChoice({ name, value, set, balance, needMinor }: { name: string; value: Pay; set: (p: Pay) => void; balance: number | null; needMinor: number }) {
  const { config } = useApp(); const on = (m: Pay) => config?.payMethods?.[m] !== false;
  return <div className="stack" role="radiogroup" aria-label="Payment method">{([['wallet', 'Wallet', balance === null ? 'Your wallet balance' : `Balance ${ghs(balance)}${balance < needMinor ? '. Not enough' : ''}`, <IcWallet key="w" />], ['mobile_money', 'Mobile Money', 'MTN MoMo, Telecel Cash or AT Money', <IcPhone key="m" />], ['card', 'Card', 'Visa or Mastercard', <IcCard key="c" />]] as const).filter(([m]) => on(m)).map(([m, t, sub, ic]) => { const off = (m === 'wallet' && (balance === null || balance < needMinor)) || (m !== 'wallet' && !config?.payments.enabled); return (
    <label key={m} className={`pay-opt ${value === m ? 'on' : ''} ${off ? 'off' : ''}`}><span className="pay-opt-ic">{ic}</span><span className="pay-opt-text"><b>{t}</b><span className="small muted">{m !== 'wallet' && off ? 'Being switched on. Please check back soon' : sub}</span></span><input type="radio" name={name} disabled={off} checked={value === m && !off} onChange={() => set(m)} /></label>); })}</div>;
}
/** Back from Paystack: asks for the result until it is known, then loads the page again. */
function useReturn(reload: () => void) {
  const { search } = useLocation(); const ref = search.get('ref'); const [st, setSt] = useState<'none' | 'wait' | 'ok' | 'failed'>(ref ? 'wait' : 'none');
  useEffect(() => { if (!ref) return; let off = false; let n = 0; let t: number | undefined;
    const go = async () => { const r = await get(`/api/account/wallet/deposits/${encodeURIComponent(ref)}`).catch(() => null); if (off) return; const s = r?.deposit?.status;
      if (s === 'credited') { setSt('ok'); reload(); t = window.setTimeout(reload, 3000); window.setTimeout(reload, 9000); return; } if (s === 'failed') { setSt('failed'); return; } if (++n < 100) t = window.setTimeout(go, 3000); };
    go(); return () => { off = true; clearTimeout(t); }; }, [ref]);
  return st;
}
const Bundles = ({ list, mine }: { list: any[]; mine?: boolean }) => (
  <ul className="pl-list">{list.map((b) => <li key={b.productId}><NetworkBadge code={b.network} /><span><b>{dataSize(b.dataMb)}</b>{mine && b.paused ? <span className="small muted">Normal price for now</span> : mine && !b.onSale ? <span className="small muted">Not on sale now</span> : null}</span><span className="pl-price">{!(mine && b.paused) && b.normalMinor > b.priceMinor && <s>{ghs(b.normalMinor)}</s>}<b>{ghs(mine && b.paused ? b.normalMinor : b.priceMinor)}</b></span></li>)}</ul>
);

export function PriceLockPage() {
  usePageTitle('Price lock'); const { user, userLoaded } = useApp(); const [d, setD] = useState<any>(null); const [err, setErr] = useState<string | null>(null); const [open, setOpen] = useState<number | null>(null); const [pay, setPay] = useState<Pay>('mobile_money'); const [ok, setOk] = useState(false); const [busy, setBusy] = useState(false); const [msg, setMsg] = useState<string | null>(null);
  const load = () => { get('/api/price-lock').then(setD).catch((e) => setErr(errMsg(e))); }; useEffect(load, [user?.id]); const back = useReturn(load); const key = useMemo(() => randomKey(), [open]);
  const plan = d?.plans.find((p: any) => p.id === open); useEffect(() => { if (plan) setPay((d.balanceMinor ?? 0) >= plan.feeMinor ? 'wallet' : 'mobile_money'); }, [open]);
  const mine = (d?.mine || []).filter((m: any) => m.state !== 'ended'); const last = mine[0]; const renewAt = last ? new Date(last.endsAt).getTime() - 7 * 86_400_000 : 0; const canBuy = !last || (mine.length === 1 && Date.now() >= renewAt); const ended = (d?.mine || []).find((m: any) => m.state === 'ended');
  const buy = async () => {
    if (!ok) { setErr('Please tick the box first.'); return; } setBusy(true); setErr(null);
    try { const r = await post('/api/price-lock', { plan_id: plan.id, pay, fee_minor: plan.feeMinor, key }); if (r.authorizationUrl) { location.href = r.authorizationUrl; return; } setMsg(`Your price lock is on until ${day(r.endsAt)}.`); setOpen(null); load(); window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (e) { setErr(errMsg(e)); load(); } finally { setBusy(false); }
  };
  const start = (id: number) => { setOpen(id); setOk(false); setErr(null); setMsg(null); };
  return (
    <SiteLayout>
      <div className="container page-head"><h1>Price lock</h1><p className="muted">Pay once and buy your bundles at a fixed price. If prices go up, yours stay the same.</p></div>
      <div className="container stack" style={{ paddingBottom: 40 }}>
        {back === 'wait' && <Alert kind="info"><Spinner /> Checking your payment. This page updates by itself.</Alert>}
        {back === 'failed' && <Alert>The payment was not completed. No money was taken for a price lock.</Alert>}
        {back === 'ok' && !mine.length && <Alert kind="info">Your payment is in. Your price lock is starting.</Alert>}
        {(msg || (back === 'ok' && mine.length > 0)) && <Alert kind="success">{msg || 'Payment received. Your price lock is on.'}</Alert>}
        {err && !plan && <Alert>{err}</Alert>}
        {mine.map((m: any) => (
          <div key={m.id} className="card pl-one"><div className="row between"><b style={{ fontSize: '1.15rem' }}>{m.name}</b><StatusPill status={m.state === 'active' ? 'success' : 'info'} label={m.state === 'active' ? 'On' : 'Starts next'} /></div>
            <dl className="mg-facts"><div><dt>{m.state === 'active' ? 'Ends' : 'Starts'}</dt><dd>{day(m.state === 'active' ? m.endsAt : m.startsAt)}</dd></div><div><dt>Orders left</dt><dd>{Math.max(0, m.maxOrders - m.used)} of {m.maxOrders}</dd></div></dl>
            <Bundles list={m.bundles} mine /><p className="small muted" style={{ margin: '12px 0' }}>{m.bundles.some((b: any) => b.paused) ? 'The network raised its price a lot for some bundles. Until it comes down, those are at the normal price. ' : ''}Buy as usual while you are logged in. The locked price is used by itself.</p>
            {m.state === 'active' && <Link to="/data-bundles" className="btn btn-yellow">Buy data</Link>}</div>))}
        {!mine.length && ended && <Alert kind="info">Your price lock ended on {day(ended.endsAt)}.</Alert>}
        {d && !canBuy && mine.length === 1 && <p className="muted" style={{ margin: 0 }}>You can renew from {day(new Date(renewAt).toISOString())}.</p>}
        {d && canBuy && last && d.plans.length > 0 && <h2 style={{ margin: '8px 0 0' }}>Renew</h2>}
        {!d ? (!err && <Loading />) : !canBuy ? null : !d.plans.length ? <div className="card"><b>No price lock is on offer right now.</b><p className="muted" style={{ margin: '6px 0 0' }}>You can still buy every bundle at today's price. <Link to="/data-bundles" className="link">See the bundles</Link></p></div> : (
          <div className="pl-grid">{d.plans.map((p: any) => (
            <div key={p.id} className={`card pl-card${open === p.id ? ' on' : ''}`}>
              <h2>{p.name}</h2><div className="pl-fee"><b>{ghs(p.feeMinor)}</b><span className="muted">once, for {p.days} days</span></div><Bundles list={p.bundles} />
              {open !== p.id ? (userLoaded && !user ? <Link to={`/login?next=${encodeURIComponent('/price-lock')}`} className="btn btn-yellow btn-block">Log in to choose</Link> : <button className="btn btn-yellow btn-block" onClick={() => start(p.id)}>Choose this plan</button>) : (
                <div className="stack">
                  <div className="card-soft"><b>What you get</b><ul className="pl-terms"><li>The prices above for {p.days} days, for up to {p.maxOrders} orders. One bundle is one order.</li><li>Only the bundles on this list, only on your own account.</li><li>After {p.maxOrders} orders or {p.days} days, normal prices are back. It does not renew by itself.</li><li>Promo codes and referral discounts do not add to a locked price.</li><li>If a network raises its price too much, that bundle goes back to the normal price. You see it before you pay.</li><li>If we end your price lock early, you get the money for the unused days in your wallet.</li><li>If a bundle fails, you get your money back and the order does not count.</li></ul></div>
                  <PayChoice name={`pl-${p.id}`} value={pay} set={setPay} balance={d.balanceMinor} needMinor={p.feeMinor} />
                  <label className={`number-ok${ok ? ' on' : ''}`}><input type="checkbox" checked={ok} onChange={(e) => { setOk(e.target.checked); setErr(null); }} /><span>I have read what I get</span></label>
                  {err && <Alert>{err}</Alert>}
                  <button className="btn btn-yellow btn-block btn-lg" disabled={busy} onClick={buy}>{busy ? <Spinner /> : `Pay ${ghs(p.feeMinor)}`}</button><button className="btn btn-light btn-block" onClick={() => setOpen(null)}>Close</button>
                </div>)}
            </div>))}</div>)}
      </div>
    </SiteLayout>
  );
}

export const CREDIT_WORD: Record<string, string> = { use: 'Bought', repay: 'Paid back', back: 'Refunded order', lost: 'Cleared' };
export const CreditRows = ({ rows, admin }: { rows: any[]; admin?: boolean }) => <>{rows.map((r, i) => <div key={i} className="em-price"><span><b>{CREDIT_WORD[r.type]}</b><span className="small muted">{r.orderRef ? <Link to={admin ? `/admin/orders/${r.orderRef}` : `/order/${r.orderRef}`} className="link">{r.orderRef}</Link> : r.note}</span><span className="small muted">{short(r.at)}{r.dueAt ? `, due ${short(r.dueAt)}` : ''}</span></span><b>{r.amountMinor > 0 ? '+' : '-'}{ghs(Math.abs(r.amountMinor))}</b></div>)}</>;
export function PayLaterPage() {
  const [d, setD] = useState<any>(null); const [err, setErr] = useState<string | null>(null); const [msg, setMsg] = useState<string | null>(null); const [amt, setAmt] = useState<string | null>(null); const [pay, setPay] = useState<Pay>('mobile_money'); const [busy, setBusy] = useState(false); const [key, setKey] = useState(randomKey);
  const load = () => { get('/api/account/pay-later').then(setD).catch((e) => setErr(errMsg(e))); }; useEffect(load, []); const back = useReturn(load); const c = d?.credit; const m = amt === null ? c?.owedMinor ?? 0 : cedisToMinor(amt); const good = m > 0 && m <= (c?.owedMinor ?? 0);
  useEffect(() => { if (d) setPay(c && d.balanceMinor >= c.owedMinor ? 'wallet' : 'mobile_money'); }, [d]);
  const send = async () => { setBusy(true); setErr(null); setMsg(null); try { const r = await post('/api/account/pay-later/repay', { amount_minor: m, pay, key }); if (r.authorizationUrl) { location.href = r.authorizationUrl; return; } setMsg(`Thank you. ${ghs(m)} received.`); setAmt(null); setKey(randomKey()); load(); window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); } };
  return (
    <AccountShell title="Pay later">
      <h2>Pay later</h2>
      <div className="stack pl-one">
        {back === 'wait' && <Alert kind="info"><Spinner /> Checking your payment. This page updates by itself.</Alert>}{back === 'ok' && <Alert kind="success">Payment received. Thank you.</Alert>}{back === 'failed' && <Alert>The payment was not completed.</Alert>}
        {msg && <Alert kind="success">{msg}</Alert>}
        {!d ? (err ? <Alert>{err}</Alert> : <Loading />) : !c ? <div className="card"><b>Pay later is not open on your account.</b><p className="muted" style={{ margin: '6px 0 0' }}>You can pay from your wallet, with Mobile Money or by card.</p></div> : (<>
          <div className="card"><div className="small muted">You owe</div><div className="bw-big">{ghs(c.owedMinor)}</div>
            {c.lateMinor > 0 ? <div style={{ margin: '10px 0' }}><Alert><b>{ghs(c.lateMinor)} was due on {short(c.lateSince)}.</b> Pay later opens again as soon as you pay it.</Alert></div> : c.dueAt ? <p style={{ margin: '4px 0 0' }}>Next payment is due on <b>{short(c.dueAt)}</b></p> : <p className="muted" style={{ margin: '4px 0 0' }}>Nothing to pay.</p>}
            <dl className="mg-facts"><div><dt>You can still use</dt><dd>{ghs(c.availableMinor)}</dd></div><div><dt>Your limit</dt><dd>{ghs(c.limitMinor)}</dd></div><div><dt>Pay within</dt><dd>{c.days} day{c.days === 1 ? '' : 's'}</dd></div></dl>{c.stopped && <p className="small muted" style={{ margin: '10px 0 0' }}>New pay later orders are stopped on your account.</p>}</div>
          {c.owedMinor > 0 && <div className="card stack"><b>Pay now</b><Field label="Amount (GHS)" error={amt !== null && !good ? `Enter up to ${ghs(c.owedMinor)}` : null}><Input inputMode="decimal" value={amt ?? minorToCedis(c.owedMinor)} onChange={(e) => setAmt(e.target.value.replace(/[^\d.]/g, ''))} /></Field><PayChoice name="repay" value={pay} set={setPay} balance={d.balanceMinor} needMinor={good ? m : c.owedMinor} />{err && <Alert>{err}</Alert>}<button className="btn btn-yellow btn-block btn-lg" disabled={busy || !good} onClick={send}>{busy ? <Spinner /> : `Pay ${good ? ghs(m) : ''}`}</button></div>}
          {c.canUse && <div className="card"><b>How to use it</b><p className="muted" style={{ margin: '6px 0 12px' }}>At checkout, choose Pay later. It costs nothing extra. Each order must be paid within {c.days} day{c.days === 1 ? '' : 's'}.</p><Link to="/data-bundles" className="btn btn-dark">Buy data</Link></div>}
          {c.rows.length > 0 && <div className="card"><b>History</b><div style={{ marginTop: 10 }}><CreditRows rows={c.rows} /></div></div>}
        </>)}
      </div>
    </AccountShell>
  );
}
