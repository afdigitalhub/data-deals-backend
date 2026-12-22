// Generate free data codes and track batches. Used by agents (pay from account or profit) and by the admin (platform pays).
import { useEffect, useState } from 'react';
import { get, patch, post, put } from '../lib/api';
import { ghs, dateTime } from '../lib/format';
import { Alert, CopyButton, Field, Input, Loading, Select, Spinner, errMsg } from './ui';

const EXP: Record<number, string> = { 30: '30 minutes', 60: '1 hour', 360: '6 hours', 720: '12 hours', 1440: '1 day', 2880: '2 days', 4320: '3 days', 10080: '7 days' };

export function FreeCodesManager({ admin }: { admin?: boolean }) {
  const base = admin ? '/api/admin/free-codes' : '/api/agent/free-codes';
  const [d, setD] = useState<any>(null);
  const [net, setNet] = useState('MTN');
  const [pid, setPid] = useState('');
  const [qty, setQty] = useState('5');
  const [exp, setExp] = useState('1440');
  const [from, setFrom] = useState<'wallet' | 'profit'>('wallet');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [made, setMade] = useState<string[] | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [codes, setCodes] = useState<any[] | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const load = () => get(base).then(setD).catch((e) => setErr(errMsg(e)));
  useEffect(() => { load(); }, []);
  if (!d) return err ? <Alert>{err}</Alert> : <Loading />;
  const prods = d.products.filter((p: any) => p.network === net);
  const sel = prods.find((p: any) => String(p.id) === pid);
  const unit = admin ? null : sel?.costMinor;
  const total = unit ? unit * (Number(qty) || 0) : null;
  const gen = async () => {
    setErr(null); setMade(null); setBusy(true);
    try { const r = await post(base, { product_id: Number(pid), qty: Number(qty), expires_minutes: Number(exp), ...(admin ? {} : { pay_from: from }) }); setMade(r.codes); load(); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  const show = async (id: number) => { if (open === id) { setOpen(null); return; } setOpen(id); setCodes(null); get(`${base}/${id}`).then((r) => setCodes(r.codes)); };
  return (
    <>
      {!admin && (
        <div className="card" style={{ marginBottom: 12 }}>
          <label className="switch-row">
            <span className="switch-label">FREE DATA button on my store</span>
            <span className={`switch ${d.claimEnabled ? 'on' : ''}`}><input type="checkbox" role="switch" checked={d.claimEnabled} onChange={async (e) => { await post('/api/agent/free-claim', { enabled: e.target.checked }); load(); }} /><span className="switch-track" aria-hidden="true"><span className="switch-knob" /></span><span className="switch-state" aria-hidden="true">{d.claimEnabled ? 'On' : 'Off'}</span></span>
          </label>
          <p className="tiny muted" style={{ margin: '8px 0 0' }}>Your codes only work for your own customers, on your store.</p>
        </div>
      )}
      {admin && <AdminFreeSettings s={d.settings} onSaved={load} />}
      <div className="card" style={{ marginBottom: 12 }}>
        <b>Generate codes</b>
        <div style={{ height: 8 }} />
        <Field label="Network"><Select value={net} onChange={(e) => { setNet(e.target.value); setPid(''); }}><option value="MTN">MTN</option><option value="TELECEL">Telecel</option><option value="AIRTELTIGO">AirtelTigo</option></Select></Field>
        <Field label="Data package"><Select value={pid} onChange={(e) => setPid(e.target.value)}><option value="">Choose a package</option>{prods.map((p: any) => <option key={p.id} value={p.id}>{p.gb}GB{admin ? '' : ` · costs ${ghs(p.costMinor)}`}</option>)}</Select></Field>
        <Field label="Number of codes"><Input inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, '').slice(0, 3))} /></Field>
        <Field label="Expires after"><Select value={exp} onChange={(e) => setExp(e.target.value)}>{d.expiries.map((m: number) => <option key={m} value={m}>{EXP[m] || `${m} min`}</option>)}</Select></Field>
        {!admin && <Field label="Pay from"><Select value={from} onChange={(e) => setFrom(e.target.value as any)}><option value="wallet">Account balance ({ghs(d.balances.walletMinor)})</option><option value="profit">Profit balance ({ghs(d.balances.profitMinor)})</option></Select></Field>}
        {total ? <p className="small" style={{ margin: '0 0 10px' }}>Total cost: <b>{ghs(total)}</b>, taken when you tap Generate.</p> : admin ? <p className="tiny muted">Platform codes cost you the supplier price when claimed.</p> : null}
        {err && <div style={{ marginBottom: 10 }}><Alert>{err}</Alert></div>}
        <button className="btn btn-dark" onClick={gen} disabled={busy || !pid || !Number(qty)}>{busy ? <Spinner /> : 'Generate'}</button>
        {made && <div style={{ marginTop: 12 }}><Alert kind="success">{made.length} code{made.length === 1 ? '' : 's'} ready.</Alert><div className="mono small" style={{ margin: '8px 0', display: 'grid', gap: 4 }}>{made.map((c) => <span key={c}>{c}</span>)}</div><CopyButton text={made.join('\n')} label="Copy all" /></div>}
      </div>
      <div className="card" style={{ paddingTop: 4, paddingBottom: 4 }}>
        <b style={{ display: 'block', padding: '10px 0 0' }}>Batches</b>
        {d.batches.length === 0 ? <p className="small muted">No batches yet.</p> : d.batches.map((b: any) => (
          <div key={b.id} className="list-row" style={{ flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 180 }}><b>{b.qty} × {b.gb}GB {b.network}</b><div className="tiny muted">{dateTime(b.createdAt)} · expires {dateTime(b.expiresAt)}</div><div className="tiny"><span className="muted">Claimed</span> <b>{b.claimed}</b> · <span className="muted">Active</span> <b>{b.active}</b> · <span className="muted">Expired</span> <b>{b.expired}</b></div></div>
            <button className="btn btn-light btn-sm" onClick={() => show(b.id)}>{open === b.id ? 'Hide' : 'Codes'}</button>
            {open === b.id && <div style={{ flexBasis: '100%', padding: '6px 0' }}>{!codes ? <Loading /> : codes.map((c) => <div key={c.code} className="row between tiny mono" style={{ padding: '2px 0' }}><span>{c.code}</span><span className="muted">{c.claimedPhone ? `used by ${c.claimedPhone}` : 'not used'}</span></div>)}</div>}
          </div>
        ))}
      </div>
      {msg}
    </>
  );
}

function AdminFreeSettings({ s, onSaved }: { s: any; onSaved: () => void }) {
  const [on, setOn] = useState<boolean>(s.claimEnabled);
  const [c, setC] = useState(String(s.minOrdersCustomer));
  const [a, setA] = useState(String(s.minOrdersAgent));
  const [h, setH] = useState<boolean>(!!s.holdUnverified);
  const [w, setW] = useState(String(s.windowDays || 0));
  const [m, setM] = useState<string | null>(null);
  return (
    <div className="card" style={{ marginBottom: 12 }}>
      <b>Claim rules</b>
      <label className="switch-row" style={{ margin: '10px 0' }}>
        <span className="switch-label">FREE DATA button on the main site</span>
        <span className={`switch ${on ? 'on' : ''}`}><input type="checkbox" role="switch" checked={on} onChange={(e) => setOn(e.target.checked)} /><span className="switch-track" aria-hidden="true"><span className="switch-knob" /></span><span className="switch-state" aria-hidden="true">{on ? 'On' : 'Off'}</span></span>
      </label>
      <label className="switch-row" style={{ margin: '0 0 10px' }}>
        <span className="switch-label">Hold unverified numbers for the admin</span>
        <span className={`switch ${h ? 'on' : ''}`}><input type="checkbox" role="switch" checked={h} onChange={(e) => setH(e.target.checked)} /><span className="switch-track" aria-hidden="true"><span className="switch-knob" /></span><span className="switch-state" aria-hidden="true">{h ? 'On' : 'Off'}</span></span>
      </label>
      <Field label="Delivered orders a customer needs before claiming" hint="0 means anyone can claim"><Input inputMode="numeric" value={c} onChange={(e) => setC(e.target.value.replace(/\D/g, ''))} /></Field>
      <Field label="Who can claim, by when they last ordered" hint="Customers who did not order in this time are told they did not qualify, and the code stays unused"><Select value={w} onChange={(e) => setW(e.target.value)}><option value="0">Anyone</option><option value="7">Ordered in the last week</option><option value="14">Ordered in the last 2 weeks</option><option value="30">Ordered in the last month</option></Select></Field>
      <Field label="Delivered orders an agent needs before making codes" hint="0 means no minimum"><Input inputMode="numeric" value={a} onChange={(e) => setA(e.target.value.replace(/\D/g, ''))} /></Field>
      {m && <div style={{ marginBottom: 8 }}><Alert kind="success">{m}</Alert></div>}
      <button className="btn btn-dark btn-sm" onClick={async () => { await put('/api/admin/free-codes/settings', { claim_enabled: on, min_orders_customer: Number(c) || 0, min_orders_agent: Number(a) || 0, window_days: Number(w) || 0, hold_unverified: h }); setM('Saved'); onSaved(); }}>Save rules</button>
    </div>
  );
}
