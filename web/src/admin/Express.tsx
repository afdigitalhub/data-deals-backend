// MTN Express on the Products page: one switch for customers, and a price box for each size.
import { useState } from 'react';
import { post, put } from '../lib/api';
import { cedisToMinor, ghs, minorToCedis } from '../lib/format';
import { Link } from '../lib/router';
import { Alert, Spinner, errMsg } from '../components/ui';
import { useLoad } from './common';

const feeOf = (minor: number) => Math.ceil((minor * 195) / 10_000); // what Paystack keeps
export function ExpressBox({ canManage }: { canManage: boolean }) {
  const { data, error, setData } = useLoad<any>('/api/admin/express');
  const [typed, setTyped] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(''); const [err, setErr] = useState(''); const [msg, setMsg] = useState('');
  if (error) return <Alert>{error}</Alert>;
  if (!data || !data.products.length) return null;
  const s = data.supplier;
  const run = async (what: string, f: () => Promise<any>, done: (r: any) => string) => { setBusy(what); setErr(''); setMsg(''); try { const r = await f(); setData(r); if (what === 'save') setTyped({}); setMsg(done(r)); } catch (e) { setErr(errMsg(e)); } finally { setBusy(''); } };
  const minorOf = (p: any): number | null => { const t = typed[p.id]; if (t === undefined) return p.priceMinor; const n = Number(t); return t.trim() && Number.isFinite(n) && n > 0 ? cedisToMinor(t) : null; };
  const changed = data.products.filter((p: any) => minorOf(p) !== p.priceMinor);
  const bad = changed.some((p: any) => { const m = minorOf(p); return m === null || (p.costMinor !== null && m - feeOf(m) - p.costMinor <= 0); });
  const state = data.on ? (s?.isOn ? 'On sale on your website and on every agent and sub agent store.' : `Hidden, because ${s?.name ?? 'the supplier'} is switched off.`) : 'Customers and agents cannot see it yet.';
  return (
    <section className="exb" aria-label="MTN Express">
      <div className="exb-head"><div><h2>MTN Express</h2><p>{state} It is separate from your normal MTN bundles.</p></div>
        <label className="exb-sw"><span>{data.on ? 'On' : 'Off'}</span><button type="button" role="switch" aria-checked={data.on} aria-label="Show MTN Express to customers" className={`cc-switch ofs-sw ${data.on ? 'on' : ''}`} disabled={!canManage || !!busy} onClick={() => run('switch', () => post('/api/admin/express/switch', { on: !data.on }), (r) => (r.on ? 'MTN Express is now on sale.' : 'MTN Express is hidden from customers.'))}><i /></button></label></div>
      {s && !s.isOn && <p className="exb-tip">Test it first: open <Link to="/admin/send" className="link">Send from a supplier</Link>, choose {s.name} and a small MTN Express size. When it arrives well, switch {s.name} on in <Link to="/admin/suppliers" className="link">Suppliers</Link>, then switch this on.</p>}
      <div className="exb-grid">
        <div className="exb-row exb-cap" aria-hidden="true"><span>Size</span><span>Your cost</span><span>Normal MTN</span><span>You keep</span><span>Express price</span></div>
        {data.products.map((p: any) => {
          const m = minorOf(p); const keep = m !== null && p.costMinor !== null ? m - feeOf(m) - p.costMinor : null;
          return (
            <div key={p.id} className={`exb-row${changed.includes(p) ? ' is-new' : ''}`}>
              <b>{p.gb}GB</b><span data-l="Cost">{p.costMinor === null ? 'Not set' : ghs(p.costMinor)}</span><span data-l="Normal">{p.normalMinor === null ? 'None' : ghs(p.normalMinor)}</span>
              <span data-l="You keep" className={keep !== null && keep <= 0 ? 'exb-loss' : ''}>{keep === null ? 'Unknown' : keep <= 0 ? `Loss ${ghs(-keep)}` : ghs(keep)}</span>
              <span className="exb-in"><em aria-hidden="true">GHS</em><input inputMode="decimal" aria-label={`MTN Express ${p.gb}GB price in cedis`} disabled={!canManage} value={typed[p.id] ?? minorToCedis(p.priceMinor)} onChange={(e) => { setMsg(''); setTyped({ ...typed, [p.id]: e.target.value.replace(/[^\d.]/g, '') }); }} /></span>
            </div>
          );
        })}
      </div>
      {err && <div style={{ marginTop: 12 }}><Alert>{err}</Alert></div>}
      {msg && <p className="exb-ok" role="status">{msg}</p>}
      {canManage && <div className="exb-acts">
        <button type="button" className="btn btn-dark" disabled={!changed.length || bad || !!busy} onClick={() => run('save', () => put('/api/admin/express/prices', { items: changed.map((p: any) => ({ id: p.id, price_minor: minorOf(p) })) }), () => 'New prices saved.')}>{busy === 'save' ? <Spinner /> : changed.length ? `Save ${changed.length} new price${changed.length === 1 ? '' : 's'}` : 'Save prices'}</button>
        {changed.length > 0 && <button type="button" className="btn btn-light" disabled={!!busy} onClick={() => setTyped({})}>Undo</button>}
        <button type="button" className="btn btn-light" disabled={!!busy} onClick={() => run('costs', () => post('/api/admin/express/costs', {}), (r) => (r.changed ? `${r.changed} cost${r.changed === 1 ? '' : 's'} updated. Check that you still make a profit.` : 'Your costs are up to date.'))}>{busy === 'costs' ? <Spinner /> : 'Check my costs again'}</button>
      </div>}
      {bad && <p className="exb-loss" style={{ margin: '10px 0 0' }}>One of the new prices is empty or makes a loss. Fix it, then save.</p>}
      <p className="exb-note">"You keep" is after the supplier's cost and the Paystack fee. Agents and sub agents pay this price and add their own profit on their stores. Your promo codes and spin prizes do not work on MTN Express.</p>
    </section>
  );
}
