// MTN Express and MTN Instant on the Products page: one switch for customers, and a price box for each size.
import { useState } from 'react';
import { post, put } from '../lib/api';
import { cedisToMinor, ghs, minorToCedis } from '../lib/format';
import { Link } from '../lib/router';
import { Alert, Spinner, errMsg } from '../components/ui';
import { useLoad } from './common';

const feeOf = (minor: number) => Math.ceil((minor * 195) / 10_000); // what Paystack keeps
export function ExpressBox({ canManage, line = 'express' }: { canManage: boolean; line?: 'express' | 'instant' }) {
  const instant = line === 'instant'; const name = instant ? 'MTN Instant' : 'MTN Express';
  const { data, error, setData } = useLoad<any>(`/api/admin/express?line=${line}`);
  const [costs, setCosts] = useState<Record<number, string>>({}); // only MTN Instant: its supplier gives no price list to read
  const [typed, setTyped] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(''); const [err, setErr] = useState(''); const [msg, setMsg] = useState('');
  if (error) return <Alert>{error}</Alert>;
  if (!data || !data.products.length) return null;
  const s = data.supplier;
  const run = async (what: string, f: () => Promise<any>, done: (r: any) => string) => { setBusy(what); setErr(''); setMsg(''); try { const r = await f(); setData(r); if (what === 'save') { setTyped({}); setCosts({}); } setMsg(done(r)); } catch (e) { setErr(errMsg(e)); } finally { setBusy(''); } };
  const read = (t: string | undefined, was: number | null): number | null => { if (t === undefined) return was; const n = Number(t); return t.trim() && Number.isFinite(n) && n > 0 ? cedisToMinor(t) : null; };
  const minorOf = (p: any) => read(typed[p.id], p.priceMinor); const costOf = (p: any) => read(costs[p.id], p.costMinor);
  const changed = data.products.filter((p: any) => minorOf(p) !== p.priceMinor || costOf(p) !== p.costMinor);
  const bad = changed.some((p: any) => { const m = minorOf(p); const c = costOf(p); return m === null || (c === null ? costs[p.id] !== undefined : m - feeOf(m) - c <= 0); });
  const state = data.on ? (s?.isOn ? 'On sale on your website and on every agent and sub-agent store.' : `Hidden, because ${s?.name ?? 'the supplier'} is switched off.`) : 'Customers and agents cannot see it yet.';
  return (
    <section className="exb" aria-label={name}>
      <div className="exb-head"><div><h2>{name}</h2><p>{state} It is separate from your normal MTN bundles.</p></div>
        <label className="exb-sw"><span>{data.on ? 'On' : 'Off'}</span><button type="button" role="switch" aria-checked={data.on} aria-label={`Show ${name} to customers`} className={`cc-switch ofs-sw ${data.on ? 'on' : ''}`} disabled={!canManage || !!busy} onClick={() => run('switch', () => post('/api/admin/express/switch', { on: !data.on, line }), (r) => (r.on ? `${name} is now on sale.` : `${name} is hidden from customers.`))}><i /></button></label></div>
      {s && !s.isOn && <p className="exb-tip">Test it first: open <Link to="/admin/send" className="link">Send from a supplier</Link>, choose {s.name} and a small {name} size. When it arrives well, switch {s.name} on in <Link to="/admin/suppliers" className="link">Suppliers</Link>, then switch this on.</p>}
      {instant && data.numberCheck === false && <div style={{ marginBottom: 12 }}><Alert kind="warn"><b>Datahub's number check is not answering right now.</b> To protect your customers' money, only numbers that already received MTN Instant can pay for it. Every other number is asked to try again or buy the normal MTN bundle. If this stays long, tell Datahub.</Alert></div>}
      {instant && data.numberCheck === true && <p className="exb-tip">The number check is working. A number that cannot receive MTN Instant is sent to the normal MTN bundle before paying.</p>}
      <div className="exb-grid">
        <div className="exb-row exb-cap" aria-hidden="true"><span>Size</span><span>Your cost</span><span>Normal MTN</span><span>You keep</span><span>{instant ? 'Instant price' : 'Express price'}</span></div>
        {data.products.map((p: any) => {
          const m = minorOf(p); const c = costOf(p); const keep = m !== null && c !== null ? m - feeOf(m) - c : null;
          return (
            <div key={p.id} className={`exb-row${changed.includes(p) ? ' is-new' : ''}`}>
              <b>{p.gb}GB</b><span data-l="Cost">{instant ? <span className="exb-in is-cost"><input inputMode="decimal" aria-label={`What ${p.gb}GB costs you in cedis`} disabled={!canManage} value={costs[p.id] ?? (p.costMinor === null ? '' : minorToCedis(p.costMinor))} onChange={(e) => { setMsg(''); setCosts({ ...costs, [p.id]: e.target.value.replace(/[^\d.]/g, '') }); }} /></span> : p.costMinor === null ? 'Not set' : ghs(p.costMinor)}</span><span data-l="Normal">{p.normalMinor === null ? 'None' : ghs(p.normalMinor)}</span>
              <span data-l="You keep" className={keep !== null && keep <= 0 ? 'exb-loss' : ''}>{keep === null ? 'Unknown' : keep <= 0 ? `Loss ${ghs(-keep)}` : ghs(keep)}</span>
              <span className="exb-in"><em aria-hidden="true">GHS</em><input inputMode="decimal" aria-label={`${name} ${p.gb}GB price in cedis`} disabled={!canManage} value={typed[p.id] ?? minorToCedis(p.priceMinor)} onChange={(e) => { setMsg(''); setTyped({ ...typed, [p.id]: e.target.value.replace(/[^\d.]/g, '') }); }} /></span>
            </div>
          );
        })}
      </div>
      {err && <div style={{ marginTop: 12 }}><Alert>{err}</Alert></div>}
      {msg && <p className="exb-ok" role="status">{msg}</p>}
      {canManage && <div className="exb-acts">
        <button type="button" className="btn btn-dark" disabled={!changed.length || bad || !!busy} onClick={() => run('save', () => put('/api/admin/express/prices', { items: changed.map((p: any) => ({ id: p.id, price_minor: minorOf(p), ...(instant && costOf(p) !== null ? { cost_minor: costOf(p) } : {}) })), line }), () => 'New prices saved.')}>{busy === 'save' ? <Spinner /> : changed.length ? `Save ${changed.length} new price${changed.length === 1 ? '' : 's'}` : 'Save prices'}</button>
        {changed.length > 0 && <button type="button" className="btn btn-light" disabled={!!busy} onClick={() => { setTyped({}); setCosts({}); }}>Undo</button>}
        {!instant && <button type="button" className="btn btn-light" disabled={!!busy} onClick={() => run('costs', () => post('/api/admin/express/costs', {}), (r) => (r.changed ? `${r.changed} cost${r.changed === 1 ? '' : 's'} updated. Check that you still make a profit.` : 'Your costs are up to date.'))}>{busy === 'costs' ? <Spinner /> : 'Check my costs again'}</button>}
      </div>}
      {bad && <p className="exb-loss" style={{ margin: '10px 0 0' }}>One of the new prices is empty or makes a loss. Fix it, then save.</p>}
      <p className="exb-note">"You keep" is after the supplier's cost and the Paystack fee. Agents and sub-agents pay this price and add their own profit on their stores. Your promo codes and spin prizes do not work on {name}.{instant ? ' If Datahub changes its price, change your cost here too.' : ''}</p>
    </section>
  );
}
