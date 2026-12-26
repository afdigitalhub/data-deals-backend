// Minimum profit: the rule, the bundles that break it, and the price to approve.
import { useState } from 'react';
import { post, put } from '../lib/api';
import { cedisToMinor, dataSize, ghs, minorToCedis } from '../lib/format';
import { useApp } from '../lib/app-state';
import { Link, usePageTitle } from '../lib/router';
import { Alert, Field, Input, Loading, NetworkBadge, Spinner, StatusPill, errMsg } from '../components/ui';
import { Panel, useLoad } from './common';
import { Flip } from './emergency';

const money = (m: number) => (m < 0 ? `-${ghs(-m)}` : ghs(m));
function Row({ m, may, owner, run }: { m: any; may: boolean; owner: boolean; run: (fn: () => Promise<any>, t: string) => void }) {
  const [price, setPrice] = useState<string | null>(null); const [min, setMin] = useState<string | null>(null); const [open, setOpen] = useState(false);
  const bad = (m.low || m.agentLoss) && !m.allowed; const p = price === null ? m.needMinor : cedisToMinor(price);
  const name = `${m.dataMb ? dataSize(m.dataMb) : m.name}`;
  return (
    <div className={`mg-row${bad ? ' bad' : ''}`}>
      <div className="mg-top"><NetworkBadge code={m.network} size="sm" /><b>{name}</b>{m.held ? <StatusPill status="failed" label="Stopped" /> : bad ? <StatusPill status="warn" label={m.low ? 'Too low' : 'Agent price low'} /> : m.allowed && (m.low || m.agentLoss) ? <StatusPill status="warn" label="You allowed it" /> : m.costMinor === null ? <StatusPill status="neutral" label="No cost yet" /> : <StatusPill status="success" label="Good" />}
        {may && <button className="btn btn-ghost btn-sm" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Close' : 'Change'}</button>}</div>
      <dl className="mg-facts"><div><dt>You sell</dt><dd>{ghs(m.priceMinor)}</dd></div><div><dt>Costs you</dt><dd>{m.costMinor === null ? 'Not known' : ghs(m.costMinor)}</dd></div><div><dt>Paystack</dt><dd>{ghs(m.feeMinor)}</dd></div><div><dt>Profit</dt><dd style={{ color: m.profitMinor === null ? undefined : m.profitMinor < 0 ? 'var(--danger)' : undefined }}>{m.profitMinor === null ? 'Not known' : money(m.profitMinor)}</dd></div></dl>
      {m.costFrom && <p className="tiny muted" style={{ margin: '4px 0 0' }}>Cost from: {m.costFrom}. Your minimum: {ghs(m.minMinor)}{m.ownMinMinor !== null ? ' (set for this bundle)' : ''}.</p>}
      {m.agentLoss && !m.allowed && <p className="small" style={{ margin: '6px 0 0', color: 'var(--danger)' }}>Agents buy it at {ghs(m.agentPriceMinor)}, which is below your cost with the Paystack charge.{m.low ? '' : ' Customers can still buy it.'} Raise the agent price in the <Link to="/admin/agents/pricing" className="link">price list</Link>.</p>}
      {bad && may && !open && (
        <div className="mg-quick">
          {m.low && m.needMinor !== null && <button className="btn btn-dark btn-sm" onClick={() => run(() => post(`/api/admin/margin/${m.id}/price`, { price_minor: m.needMinor }), `${name} now sells at ${ghs(m.needMinor)}.`)}>Set price to {ghs(m.needMinor)}</button>}
          {owner && <button className="btn btn-light btn-sm" onClick={() => run(() => post(`/api/admin/margin/${m.id}/allow`, {}), `${name} is on sale at the same price. You are asked again if the cost goes up.`)}>Sell it anyway</button>}
        </div>
      )}
      {open && may && (
        <div className="mg-act">
          <form className="em-amt" onSubmit={(e) => { e.preventDefault(); if (p > 0) run(() => post(`/api/admin/margin/${m.id}/price`, { price_minor: p }), `${name} now sells at ${ghs(p)}.`); }}>
            <Field label="New price (GHS)" hint={m.needMinor !== null ? `Lowest price that keeps your minimum: ${ghs(m.needMinor)}` : undefined}><Input inputMode="decimal" value={price ?? minorToCedis(m.needMinor !== null && bad ? m.needMinor : m.priceMinor)} onChange={(e) => setPrice(e.target.value.replace(/[^\d.]/g, ''))} /></Field>
            <button className="btn btn-dark" disabled={!(p > 0) || (!bad && price === null)}>Save price</button>
          </form>
          <form className="em-amt" onSubmit={(e) => { e.preventDefault(); const v = min === null || min === '' ? null : cedisToMinor(min); run(() => put(`/api/admin/margin/${m.id}`, { min_profit_minor: v }), v === null ? `${name} uses your general minimum.` : `The minimum profit for ${name} is ${ghs(v)}.`); }}>
            <Field label="Minimum for this bundle only (GHS)" hint="Leave it empty to use your general minimum."><Input inputMode="decimal" value={min ?? (m.ownMinMinor === null ? '' : minorToCedis(m.ownMinMinor))} onChange={(e) => setMin(e.target.value.replace(/[^\d.]/g, ''))} /></Field>
            <button className="btn btn-light" disabled={min === null}>Save</button>
          </form>
        </div>
      )}
    </div>
  );
}

export function MarginPage() {
  usePageTitle('Minimum profit');
  const { user } = useApp(); const owner = user?.role === 'owner'; const may = !!user?.permissions.includes('products.manage');
  const { data, error, reload } = useLoad<any>('/api/admin/margin');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null); const [busy, setBusy] = useState(false);
  const [f, setF] = useState<any>(null); const [all, setAll] = useState(false); const [more, setMore] = useState(false);
  if (error) return <Alert>{error}</Alert>;
  if (!data) return <Loading />;
  const r = data.rule; const v = f ?? { min: minorToCedis(r.min_minor), pct: String(r.min_bps / 100), fee: String(r.fee_bps / 100), max: minorToCedis(r.auto_max_minor) };
  const run = async (fn: () => Promise<any>, text: string) => { setBusy(true); setMsg(null); try { await fn(); setMsg({ ok: true, text }); setF(null); reload(); } catch (e) { setMsg({ ok: false, text: errMsg(e) }); } finally { setBusy(false); window.scrollTo({ top: 0, behavior: 'smooth' }); } };
  const save = (x: any, t: string) => run(() => put('/api/admin/margin', { ...r, ...x }), t);
  const bad = data.items.filter((m: any) => (m.low || m.agentLoss) && !m.allowed); const rest = data.items.filter((m: any) => !bad.includes(m));
  return (
    <>
      <div className="admin-head"><h1>Minimum profit</h1></div>
      {msg && <div style={{ margin: '0 0 12px' }}><Alert kind={msg.ok ? 'success' : 'error'}>{msg.text}</Alert></div>}
      <Panel title="Needs your decision" action={<StatusPill status={bad.length ? 'warn' : 'success'} label={bad.length ? `${bad.length}` : 'All good'} />}>
        {!r.enabled ? <p className="small muted" style={{ margin: 0 }}>The protection is off. Switch it on below.</p> : bad.length === 0 ? <p className="small muted" style={{ margin: 0 }}>Every bundle on sale keeps your minimum profit{rest.some((m: any) => m.costMinor === null) ? ', except those with no known cost yet' : ''}.</p> : (more ? bad : bad.slice(0, 6)).map((m: any) => <Row key={`${m.id}-${m.priceMinor}-${m.ownMinMinor}`} m={m} may={may && !busy} owner={owner} run={run} />)}
      </Panel>
      {bad.length > 6 && <button className="btn btn-light btn-block" style={{ marginBottom: 16 }} onClick={() => setMore(!more)}>{more ? 'Show less' : `Show all ${bad.length} bundles that need you`}</button>}
      <Panel title="Your rule">
        <Flip label="Protect my profit" note="Profit is the selling price, minus the supplier's price, minus the Paystack charge." on={r.enabled} disabled={!owner || busy} set={(on) => save({ enabled: on }, on ? 'The protection is on.' : 'The protection is off.')} />
        <form className="mg-form" onSubmit={(e) => { e.preventDefault(); save({ min_minor: cedisToMinor(v.min || '0'), min_bps: Math.round(Number(v.pct || 0) * 100), fee_bps: Math.round(Number(v.fee || 0) * 100), auto_max_minor: cedisToMinor(v.max || '0') }, 'Your rule is saved.'); }}>
          <Field label="Least profit on each sale (GHS)"><Input inputMode="decimal" disabled={!owner} value={v.min} onChange={(e) => setF({ ...v, min: e.target.value.replace(/[^\d.]/g, '') })} /></Field>
          <Field label="Or least profit in percent (%)" hint="The bigger of the two is used."><Input inputMode="decimal" disabled={!owner} value={v.pct} onChange={(e) => setF({ ...v, pct: e.target.value.replace(/[^\d.]/g, '') })} /></Field>
          <Field label="Paystack charge (%)" hint="Paystack Ghana takes 1.95%."><Input inputMode="decimal" disabled={!owner} value={v.fee} onChange={(e) => setF({ ...v, fee: e.target.value.replace(/[^\d.]/g, '') })} /></Field>
          <Field label="Most a price may rise by itself (GHS)" hint="Used only when the last switch below is on."><Input inputMode="decimal" disabled={!owner} value={v.max} onChange={(e) => setF({ ...v, max: e.target.value.replace(/[^\d.]/g, '') })} /></Field>
          <button className="btn btn-dark" disabled={!owner || busy || !f}>{busy ? <Spinner /> : 'Save my rule'}</button>
        </form>
        <Flip label="Stop selling a bundle below my minimum" note="Customers see it as out of stock until you decide. You get an alert." on={r.stop_sales} disabled={!owner || busy} set={(on) => save({ stop_sales: on }, on ? 'Bundles below your minimum are stopped.' : 'You get an alert only. Nothing is stopped.')} />
        <Flip label="Raise prices by themselves" note={r.auto_raise ? `Only up to ${ghs(r.auto_max_minor)} each time. Bigger changes wait for you.` : 'Off means no price changes without you.'} on={r.auto_raise} disabled={!owner || busy} set={(on) => save({ auto_raise: on }, on ? 'Small price rises happen by themselves.' : 'Prices only change when you change them.')} />
      </Panel>
      <Panel title="Bundles on sale" action={rest.length > 6 ? <button className="btn btn-light btn-sm" onClick={() => setAll(!all)}>{all ? 'Show less' : `Show all ${rest.length}`}</button> : undefined}>
        {rest.length === 0 ? <p className="small muted" style={{ margin: 0 }}>Nothing else is on sale.</p> : (all ? rest : rest.slice(0, 6)).map((m: any) => <Row key={`${m.id}-${m.priceMinor}-${m.ownMinMinor}`} m={m} may={may && !busy} owner={owner} run={run} />)}
      </Panel>
    </>
  );
}
