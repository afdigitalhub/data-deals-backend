// Stage 4 admin screens: suppliers & routing, hold list, cancelled & refunds, messages, contacts,
// site & brand (edit everything without code) and two-step verification.
import { copyToClipboard } from '../components/OrderCard';
import { RepeatMark } from './marks';
import { welcomeStyle } from '../components/layout';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import qrcode from 'qrcode-generator';
import { del, patch, post, put } from '../lib/api';
import { useApp } from '../lib/app-state';
import { dateOnly, dateTime, ghs, timeAgo } from '../lib/format';
import { Link, navigate, usePageTitle } from '../lib/router';
import { Alert, CopyButton, Field, Input, Loading, Modal, NetworkBadge, Select, Spinner, StatusPill, Textarea, errMsg, fieldErr } from '../components/ui';
import { IcCheck, IcCheckCircle, IcSearch, IcWhatsApp } from '../components/icons';
import { ReasonAction } from './orders';
import { PayModeSwitch } from './payouts';
import { Panel, useLoad } from './common';
import { RichText } from '../components/RichText';

const NETS: [string, string][] = [['MTN', 'MTN'], ['AT', 'AirtelTigo'], ['TELECEL', 'Telecel']];
const useCan = () => { const { user } = useApp(); return (p: string) => !!user?.permissions.includes(p); };

function Switch({ on, set, label, disabled }: { on: boolean; set: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <label className="switch-row" style={{ marginBottom: 12 }}>
      <span className="switch-label">{label}</span>
      <span className={`switch ${on ? 'on' : ''}`}><input type="checkbox" role="switch" disabled={disabled} checked={on} onChange={(e) => set(e.target.checked)} /><span className="switch-track" aria-hidden="true"><span className="switch-knob" /></span><span className="switch-state" aria-hidden="true">{on ? 'On' : 'Off'}</span></span>
    </label>
  );
}
function Seg<T extends string>({ value, set, options }: { value: T; set: (v: T) => void; options: [T, ReactNode][] }) {
  return <div className="seg" role="tablist">{options.map(([v, l]) => <button key={v} type="button" role="tab" aria-selected={value === v} className={value === v ? 'active' : ''} onClick={() => set(v)}>{l}</button>)}</div>;
}
function Msg({ m }: { m: { ok: boolean; text: string } | null }) { return m ? <div style={{ margin: '0 0 12px' }}><Alert kind={m.ok ? 'success' : 'error'}>{m.text}</Alert></div> : null; }

// =====================================================================================
// Suppliers & routing
// =====================================================================================
const SUP_STATUS: Record<string, [string, string]> = {
  connected: ['success', 'Connected'], untested: ['warn', 'Not tested yet'], check_failed: ['danger', 'Check failed'], not_connected: ['neutral', 'Not connected'], waiting: ['info', 'Waiting for API details'], manual: ['dark', 'Manual'],
};
export function SuppliersRoutingPage() {
  usePageTitle('Suppliers & routing');
  const can = useCan();
  const manage = can('suppliers.manage');
  const { data, error, reload } = useLoad<any>('/api/admin/routing');
  const [route, setRoute] = useState<any>(null);
  const [bundles, setBundles] = useState<Record<number, number | null>>({});
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [add, setAdd] = useState({ name: '', type: 'datamart', env_prefix: '' });
  const [hist, setHist] = useState<any>(null);
  const [prices, setPrices] = useState<{ s: any } | null>(null);
  useEffect(() => { if (data) { setRoute(data.routing); setBundles(Object.fromEntries(data.products.map((p: any) => [p.id, p.supplierId]))); } }, [data]);
  if (error) return <Alert>{error}</Alert>;
  if (!data || !route) return <Loading />;
  const sups: any[] = data.suppliers;
  const apiCount = sups.filter((s) => s.api).length;
  const name = (id: number | null) => (id ? sups.find((s) => s.id === id)?.name ?? `#${id}` : null);
  const opt = (s: any) => <option key={s.id} value={s.id}>{s.name}{s.status === 'manual' ? '' : s.isEnabled && s.ready ? '' : ' (not live)'}</option>;
  const routable = sups.filter((s) => s.type !== 'sandbox');
  const changed = data.products.filter((p: any) => (bundles[p.id] ?? null) !== (p.supplierId ?? null));
  const run = async (key: string, fn: () => Promise<string>) => { setBusy(key); setMsg(null); try { setMsg({ ok: true, text: await fn() }); reload(); } catch (e) { setMsg({ ok: false, text: errMsg(e) }); } finally { setBusy(null); } };

  return (
    <>
      <div className="admin-head"><h1>Suppliers & routing</h1></div>
      <p className="muted small" style={{ marginTop: -6 }}>Choose which supplier API delivers each order. Changes apply to the next order straight away. API keys are kept in Render, never here.</p>
      <Msg m={msg} />
      <Panel title="Who delivers an order">
        <ol className="route-steps">
          <li><b>Bundle rule</b><span>A bundle set to a supplier below always goes there.</span></li>
          <li><b>Network rule</b><span>Otherwise the supplier chosen for its network.</span></li>
          <li><b>Default supplier</b><span>Otherwise the default. With none, orders wait for manual delivery.</span></li>
        </ol>
        <div className="route-grid">
          <Field label="Default supplier"><Select disabled={!manage} value={route.default_supplier_id ?? ''} onChange={(e) => setRoute({ ...route, default_supplier_id: e.target.value ? Number(e.target.value) : null })}><option value="">None (manual delivery)</option>{routable.map(opt)}</Select></Field>
          {NETS.map(([code, label]) => (
            <Field key={code} label={`${label} orders`}><Select disabled={!manage} value={route.networks[code] ?? ''} onChange={(e) => setRoute({ ...route, networks: { ...route.networks, [code]: e.target.value ? Number(e.target.value) : null } })}><option value="">Use the default</option>{routable.map(opt)}</Select></Field>
          ))}
        </div>
        <h3 style={{ fontSize: '1rem', margin: '16px 0 6px' }}>Who delivers each service</h3>
        <p className="tiny muted" style={{ margin: '0 0 8px' }}>Pick one supplier for a whole service, for example Airtime to DataSika and AFA to DataBoss. A bundle rule still wins over this.</p>
        <div className="route-grid">
          {([['AIRTIME', 'Airtime'], ['EXPRESS', 'MTN Express'], ['AFA', 'AFA registration'], ['CHECKER', 'Results checkers'], ['BILLS', 'Bills (ECG, water, TV)'], ['MASHUP', 'MTN MashUp packages']] as const).map(([k, label]) => [
            <Field key={k} label={label}><Select disabled={!manage} value={route.services?.[k] ?? ''} onChange={(e) => setRoute({ ...route, services: { AIRTIME: null, EXPRESS: null, AFA: null, CHECKER: null, BILLS: null, MASHUP: null, ...route.services, [k]: e.target.value ? Number(e.target.value) : null } })}><option value="">Use the network rule</option>{routable.map(opt)}</Select></Field>,
            k === 'EXPRESS' && <InstantSupplier key="INSTANT" />,
          ])}
        </div>
        {manage && <button className="btn btn-dark" disabled={busy === 'route'} onClick={() => run('route', async () => { await put('/api/admin/routing', route); return 'Routing saved. New orders follow it now.'; })}>{busy === 'route' ? <Spinner /> : 'Save routing'}</button>}
      </Panel>

      <div className="panel-head" style={{ marginTop: 8 }}><h2 style={{ fontSize: 'var(--fs-h4)', margin: 0 }}>Supplier connections</h2><span className="small muted">{apiCount} of {data.maxApi} supplier APIs</span></div>
      <div className="sup-grid">
        {sups.filter((s) => s.type !== 'sandbox').map((s) => {
          const [tone, label] = SUP_STATUS[s.status] ?? ['neutral', s.status];
          return (
            <div key={s.id} className="sup-card">
              <div className="sup-top"><div><b>{s.name}</b><div className="tiny muted mono">{s.adapter}</div></div><span className={`pill pill-${tone}`}>{label}</span></div>
              <div className="sup-facts">
                <div><span>Switched on</span><b>{s.isEnabled ? 'Yes' : 'No'}</b></div>
                <div><span>Orders handled</span><b>{s.ordersHandled}</b></div>
                <div><span>Balance</span><b>{s.balanceMinor !== null ? ghs(s.balanceMinor) : '—'}</b></div>
              </div>
              <div className="tiny muted">{s.lastCheckAt ? `Checked ${timeAgo(s.lastCheckAt)}: ${s.lastCheckMessage}` : s.status === 'manual' ? 'Admins deliver these orders by hand and confirm them here.' : 'Never checked'}</div>
              {s.api && s.missingConfig.length > 0 && <ul className="sup-missing">{s.missingConfig.map((m: string) => <li key={m}>{m}</li>)}</ul>}
              <div className="row" style={{ marginTop: 'auto' }}>
                {manage && s.api && s.status !== 'waiting' && <button className="btn btn-light btn-sm" disabled={busy === `t${s.id}`} onClick={() => run(`t${s.id}`, async () => { const r = await post(`/api/admin/suppliers/${s.id}/test`); return `${s.name}: ${r.result.message}`; })}>{busy === `t${s.id}` ? <Spinner /> : 'Check connection'}</button>}
                {manage && s.api && (s.isEnabled || s.ready) && <button className="btn btn-light btn-sm" onClick={() => run(`e${s.id}`, async () => { await patch(`/api/admin/suppliers/${s.id}`, { is_enabled: !s.isEnabled, notes: s.notes }); return `${s.name} switched ${s.isEnabled ? 'off' : 'on'}.`; })}>{s.isEnabled ? 'Switch off' : 'Switch on'}</button>}
                {manage && s.api && s.status !== 'waiting' && <button className="btn btn-light btn-sm" onClick={() => setPrices({ s, data: null })}>Price list</button>}
                <button className="btn btn-ghost btn-sm" onClick={() => setHist(s)}>History</button>
                {manage && s.api && !s.isEnabled && s.ordersHandled === 0 && <button className="btn btn-ghost btn-sm" disabled={busy === `x${s.id}`} onClick={() => { if (!window.confirm(`Remove ${s.name}? This cannot be undone.`)) return; run(`x${s.id}`, async () => { await del(`/api/admin/suppliers/${s.id}`); return `${s.name} removed.`; }); }}>Remove</button>}
              </div>
            </div>
          );
        })}
        {manage && apiCount < data.maxApi && (
          <form className="sup-card sup-add" onSubmit={(e) => { e.preventDefault(); run('add', async () => { await post('/api/admin/suppliers', { name: add.name, type: add.type, env_prefix: add.env_prefix.trim() || null }); setAdd({ name: '', type: 'datamart', env_prefix: '' }); return 'Supplier added. Put its key in Render, then check the connection.'; }); }}>
            <b>Add a supplier API</b>
            <Field label="Name"><Input value={add.name} onChange={(e) => setAdd({ ...add, name: e.target.value })} placeholder="e.g. DataMart (second account)" /></Field>
            <Field label="Supplier"><Select value={add.type} onChange={(e) => { const nt = e.target.value; const nm = data.adapterTypes.find((t: any) => t.type === nt)?.name || ''; const old = data.adapterTypes.find((t: any) => t.type === add.type)?.name || ''; setAdd({ ...add, type: nt, name: !add.name.trim() || add.name === old ? nm : add.name }); }}>{data.adapterTypes.map((t: any) => <option key={t.type} value={t.type}>{t.name}</option>)}</Select></Field>
            <Field label="Key prefix (for a second account)" hint="Leave this empty for a new supplier. Only fill it for a second account of the same supplier (DATAMART2 reads DATAMART2_API_KEY from Render)."><Input value={add.env_prefix} onChange={(e) => setAdd({ ...add, env_prefix: e.target.value.toUpperCase() })} placeholder="DATAMART2" /></Field>
            <button className="btn btn-dark btn-sm" disabled={busy === 'add' || add.name.trim().length < 2}>{busy === 'add' ? <Spinner /> : 'Add supplier'}</button>
          </form>
        )}
      </div>

      <Panel title="Bundle rules" action={manage && changed.length > 0 ? <button className="btn btn-dark btn-sm" disabled={busy === 'b'} onClick={() => run('b', async () => { await put('/api/admin/routing/products', { items: changed.map((p: any) => ({ product_id: p.id, supplier_id: bundles[p.id] ?? null })) }); return `${changed.length} bundle rule${changed.length > 1 ? 's' : ''} saved.`; })}>Save {changed.length} change{changed.length > 1 ? 's' : ''}</button> : undefined}>
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Bundle</th><th>Network</th><th>Goes to</th><th>Result</th></tr></thead>
          <tbody>{data.products.map((p: any) => {
            const v = bundles[p.id] ?? null;
            const eff = v ? name(v) : name(route.networks[p.network]) ? `${name(route.networks[p.network])} (network)` : name(route.default_supplier_id) ? `${name(route.default_supplier_id)} (default)` : 'Manual delivery';
            return (
              <tr key={p.id}>
                <td><b>{p.name}</b>{p.status !== 'live' && <span className="tiny muted"> · {p.status}</span>}</td>
                <td><NetworkBadge code={p.network} size="sm" /></td>
                <td><select className="select select-sm" disabled={!manage} value={v ?? ''} onChange={(e) => setBundles({ ...bundles, [p.id]: e.target.value ? Number(e.target.value) : null })} aria-label={`Supplier for ${p.name}`}><option value="">Follow network rule</option>{routable.map(opt)}</select></td>
                <td className="small">{eff}</td>
              </tr>
            );
          })}</tbody>
        </table></div>
      </Panel>
      {hist && <HistoryModal s={hist} onClose={() => setHist(null)} />}
      {prices && <PriceListModal s={prices.s} onClose={() => setPrices(null)} />}
    </>
  );
}
function HistoryModal({ s, onClose }: { s: any; onClose: () => void }) {
  const { data } = useLoad<any>(`/api/admin/suppliers/${s.id}/attempts`);
  return (
    <Modal title={`${s.name}: recent requests`} onClose={onClose}>
      {!data ? <Loading /> : data.attempts.length === 0 ? <p className="muted">No requests yet.</p> : (
        <ul className="event-list">{data.attempts.map((a: any) => <li key={a.id}><div className="row between"><span className="mono small">{a.request_id}</span><StatusPill status={a.status} /></div><div className="tiny muted">{a.order_reference} · {dateTime(a.started_at)}{a.error_message ? ` · ${a.error_message}` : ''}</div></li>)}</ul>
      )}
    </Modal>
  );
}

// =====================================================================================
// Order control (shared by the hold list, the orders list and the order page)
// =====================================================================================
export type BulkAction = 'send_to' | 'sending' | 'registering' | 'delivered' | 'failed' | 'cancel';
export const ACTION_LABEL: Record<BulkAction, string> = {
  send_to: 'Send to a supplier', sending: 'Sending (send again)', registering: 'Reviewing', delivered: 'Delivered', failed: 'Failed', cancel: 'Cancel and refund',
};
const ACTION_HELP: Record<BulkAction, string> = {
  send_to: 'The orders go back on their way through the supplier you pick (even a different one). Works for failed orders too, and the customer pays nothing more. Customers see "Sending".',
  sending: 'The orders go back on their way through their normal route. Customers see "Sending".',
  registering: 'Use for new or unverified numbers. Customers see "Reviewing".',
  delivered: 'Only if the number really received the bundle. Customers see "Delivered".',
  failed: 'The bundle was not delivered. Customers see "Failed" and can be refunded.',
  cancel: 'The orders are cancelled. Wallet orders go back to the wallet now. For the others, Paystack sends the money back, or, if you send refunds yourself (Settings), the customer is asked for a MoMo number. The customer sees your note.',
};
export function OrderActionModal({ refs, action, suppliers, onClose, onDone }: { refs: string[]; action: BulkAction; suppliers?: any[]; onClose: () => void; onDone: (r: any) => void }) {
  const [sup, setSup] = useState<string>(suppliers?.[0]?.id ? String(suppliers[0].id) : '');
  // A ready-made note, so nothing has to be typed. Edit it if you like; it follows the chosen supplier until you do.
  const supName = suppliers?.find((x) => String(x.id) === sup)?.name;
  const autoNote = action === 'send_to' ? `Paid but not delivered, sent again${supName ? ` through ${supName}` : ''}`
    : action === 'sending' ? 'Sent again through the normal route'
    : action === 'registering' ? 'Number is new or unverified, held while it registers'
    : action === 'delivered' ? 'Delivery confirmed, marked as delivered'
    : action === 'failed' ? 'Checked with the supplier, not delivered'
    : 'Cancelled by admin';
  const [edited, setEdited] = useState<string | null>(null);
  const note = edited ?? autoNote;
  const setNote = (v: string) => setEdited(v);
  const [checked, setChecked] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await post('/api/admin/orders/bulk', { references: refs, action, note, supplier_id: action === 'send_to' ? Number(sup) : null, supplier_checked: checked });
      if (refs.length === 1 && !r.ok) setErr(new Error(r.results[0]?.error || 'Not changed')); else onDone(r);
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <Modal title={`${ACTION_LABEL[action]}: ${refs.length} order${refs.length > 1 ? 's' : ''}`} onClose={onClose}>
      <p className="small muted" style={{ marginTop: 0 }}>{ACTION_HELP[action]}</p>
      {action === 'send_to' && (suppliers?.length ? <Field label="Supplier"><Select value={sup} onChange={(e) => setSup(e.target.value)}>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}{s.isEnabled === false ? ' (not switched on for customers)' : ''}</option>)}</Select></Field>
        : <Alert kind="warn">No supplier API is connected and switched on yet. Connect one in Suppliers & routing.</Alert>)}
      <Field label="Note for the record" hint="Already filled in for you. Change it if you want. Saved on each order's history."><Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} /></Field>
      {(action === 'send_to' || action === 'sending') && <label className="check small" style={{ marginBottom: 12 }}><input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />Only if an earlier request has no answer: I checked with the supplier and it was NOT delivered</label>}
      {action === 'failed' && <label className="check small" style={{ marginBottom: 12 }}><input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />I checked with the supplier that these were not delivered</label>}
      {err ? <div style={{ marginBottom: 10 }}><Alert>{errMsg(err)}</Alert></div> : null}
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button className="btn btn-ghost" onClick={onClose}>Back</button>
        <button className={`btn ${action === 'cancel' || action === 'failed' ? 'btn-danger' : 'btn-dark'}`} disabled={busy || note.trim().length < 3 || (action === 'send_to' && !sup)} onClick={go}>{busy ? <Spinner /> : `Confirm for ${refs.length}`}</button>
      </div>
    </Modal>
  );
}
export function BulkResult({ r, onClose }: { r: any; onClose: () => void }) {
  if (!r) return null;
  const bad = r.results.filter((x: any) => !x.ok);
  return (
    <div style={{ marginBottom: 12 }}>
      <Alert kind={bad.length ? 'warn' : 'success'}>
        <div className="row between"><b>{r.ok} done{bad.length ? `, ${bad.length} not changed` : ''}</b><button className="btn btn-ghost btn-sm" onClick={onClose}>Close</button></div>
        {bad.length > 0 && <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>{bad.map((x: any) => <li key={x.reference}><span className="mono">{x.reference}</span>: {x.error}</li>)}</ul>}
      </Alert>
    </div>
  );
}
export function BulkBar({ count, onAction, onClear, actions, extra }: { count: number; onAction: (a: BulkAction) => void; onClear: () => void; actions: BulkAction[]; extra?: import('react').ReactNode }) {
  if (!count) return null;
  return (
    <div className="bulk-bar" role="region" aria-label="Selected orders">
      <b>{count} selected</b>
      <div className="bulk-actions">{actions.map((a) => <button key={a} className={`btn btn-sm ${a === 'cancel' || a === 'failed' ? 'btn-light danger-text' : 'btn-light'}`} onClick={() => onAction(a)}>{ACTION_LABEL[a]}</button>)}{extra}</div>
      <button className="btn btn-ghost btn-sm" onClick={onClear}>Clear</button>
    </div>
  );
}

// =====================================================================================
// Hold list
// =====================================================================================
const REASONS: [string, string][] = [['', 'All'], ['registering', 'Reviewing'], ['wallet_empty', 'Supplier wallet empty'], ['waiting_manual', 'Manual delivery'], ['supplier_check', 'Supplier result unknown'], ['waiting', 'Waiting to send']];
export function HoldsPage() {
  usePageTitle('Hold list');
  const can = useCan();
  const [test, setTest] = useState(false);
  const { data, error, reload, loading } = useLoad<any>(`/api/admin/holds${test ? '?test=1' : ''}`);
  const [reason, setReason] = useState('');
  const [copied, setCopied] = useState('');
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [act, setAct] = useState<BulkAction | null>(null);
  const [res, setRes] = useState<any>(null);
  const groups = useMemo(() => (data?.groups || []).map((g: any) => ({ ...g, orders: g.orders.filter((o: any) => !reason || o.reason === reason) })).filter((g: any) => g.orders.length), [data, reason]);
  // An order leaves this list by itself the moment it is being sent, so the page keeps itself up to date.
  useEffect(() => { const id = setInterval(() => { if (!document.hidden) reload(); }, res ? 5000 : 15000); return () => clearInterval(id); }, [reload, res]);
  useEffect(() => { if (!data || act) return; const here = new Set<string>(data.groups.flatMap((g: any) => g.orders.map((o: any) => o.reference))); setSel((s) => ([...s].every((x) => here.has(x)) ? s : new Set([...s].filter((x) => here.has(x))))); }, [data, act]);
  const toggle = (refs: string[], on: boolean) => { const n = new Set(sel); refs.forEach((r) => (on ? n.add(r) : n.delete(r))); setSel(n); };
  if (error && !data) return <Alert>{error}</Alert>;
  return (
    <>
      <div className="admin-head"><h1>Hold list</h1><button className="btn btn-light btn-sm" onClick={reload}>{loading ? <Spinner /> : 'Refresh'}</button></div>
      <p className="muted small" style={{ marginTop: -6 }}>Every paid order that is not on its way yet, grouped by number. Once an order is being sent it leaves this list and moves to <Link to="/admin/orders?status=processing" className="link">Sending{data ? ` (${data.sending})` : ''}</Link>.</p>
      {!data ? <Loading /> : (
        <>
          <div className="hold-stats">
            <div><span>On hold</span><b>{data.total}</b></div>
            <div><span>Reviewing</span><b>{data.counts.registering ?? 0}</b></div>
            <div><span>Wallet empty</span><b>{data.counts.wallet_empty ?? 0}</b></div>
            <div><span>First-time numbers</span><b>{data.firstTime}</b></div>
          </div>
          <div className="toolbar" style={{ alignItems: 'center' }}>
            <div className="chip-row" style={{ margin: 0, flex: 1 }}>{REASONS.map(([k, l]) => <button key={k} className={`chip ${reason === k ? 'active' : ''}`} onClick={() => setReason(k)}>{l}{k && data.counts[k] ? ` · ${data.counts[k]}` : ''}</button>)}</div>
            <button type="button" className="btn btn-light btn-sm" disabled={!groups.length} onClick={async () => { const ok = await copyToClipboard([...new Set<string>(groups.map((g: any) => g.phone))].join('\n')); setCopied(ok ? `Copied ${groups.length} number${groups.length === 1 ? '' : 's'}` : 'Could not copy'); setTimeout(() => setCopied(''), 2500); }}>Copy numbers</button>
            {copied && <span className="small" style={{ color: 'var(--success)', fontWeight: 700 }}>{copied}</span>}
            <label className="check small"><input type="checkbox" checked={test} onChange={(e) => setTest(e.target.checked)} />Show test orders</label>
          </div>
          <BulkResult r={res} onClose={() => setRes(null)} />
          {groups.length === 0 ? <div className="panel empty">Nothing is on hold. Every paid order is on its way or done.</div> : groups.map((g: any) => {
            const refs = g.orders.map((o: any) => o.reference);
            const all = refs.every((r: string) => sel.has(r));
            return (
              <div key={`${g.phone}${g.network}`} className="hold-group">
                <div className="hold-head">
                  {can('orders.fulfil') && <input type="checkbox" aria-label={`Select all for ${g.phone}`} checked={all} onChange={(e) => toggle(refs, e.target.checked)} />}
                  <NetworkBadge code={g.network} size="sm" />
                  <b className="mono">{g.phone}</b>
                  {g.firstTime && <span className="pill pill-info">First-time number</span>}
                  <span className="tiny muted" style={{ marginLeft: 'auto' }}>{g.orders.length} order{g.orders.length > 1 ? 's' : ''}</span>
                </div>
                {g.orders.map((o: any) => (
                  <label key={o.reference} className="hold-row">
                    {can('orders.fulfil') && <input type="checkbox" checked={sel.has(o.reference)} onChange={(e) => toggle([o.reference], e.target.checked)} />}
                    <div className="hold-main">
                      <div className="row" style={{ gap: 8 }}><b>{o.product}</b><StatusPill status={o.word === 'Reviewing' ? 'registering' : 'sending'} label={o.word} />{o.isTest && <span className="tag-test">TEST</span>}</div>
                      <div className="tiny" style={{ marginTop: 2 }}>{o.gb ? `${o.gb}GB · ` : ''}placed {o.placedAt ? dateTime(o.placedAt) : '—'} · paid {o.paidAt ? dateTime(o.paidAt) : '—'}{o.payRef ? <> · Paystack <span className="mono">{o.payRef}</span></> : ''}</div>
                      <div className="tiny muted">{o.reasonLabel} · paid {o.paidAt ? timeAgo(o.paidAt) : '—'} · {o.store ? `${o.store} store` : o.customer || 'Guest'}{o.routedTo ? ` · sent to ${o.routedTo}` : ''}</div>
                    </div>
                    <div className="hold-side"><b className="num">{ghs(o.totalMinor)}</b><Link to={`/admin/orders/${o.reference}`} className="mono tiny link" onClick={(e) => e.stopPropagation()}>{o.reference}</Link></div>
                    {o.repeat && <div style={{ flex: '1 0 100%' }}><RepeatMark r={o.repeat} /></div>}
                  </label>
                ))}
              </div>
            );
          })}
          <BulkBar count={sel.size} onClear={() => setSel(new Set())} onAction={setAct} actions={['send_to', 'sending', 'registering', 'delivered', 'failed', 'cancel']} />
          {act && <OrderActionModal refs={[...sel]} action={act} suppliers={data.suppliers} onClose={() => setAct(null)} onDone={(r) => { setRes(r); setAct(null); setSel(new Set()); reload(); }} />}
        </>
      )}
    </>
  );
}

// =====================================================================================
// Cancelled orders and refunds
// =====================================================================================
const ROLE_LABEL: Record<string, string> = { customer: 'Customer', agent: 'Agent', sub_agent: 'Sub-Agent', admin: 'Admin' };
function DateRange({ from, to, set }: { from: string; to: string; set: (f: string, t: string) => void }) {
  return <><input className="input" type="date" aria-label="From" value={from} onChange={(e) => set(e.target.value, to)} /><input className="input" type="date" aria-label="To" value={to} onChange={(e) => set(from, e.target.value)} /></>;
}
/** The search box on this page. The list follows a moment after the last letter. */
function FindBox({ q, set, label }: { q: string; set: (v: string) => void; label: string }) {
  return <label className="cc-search find-box"><IcSearch width={18} height={18} aria-hidden="true" /><input type="search" value={q} maxLength={80} enterKeyHint="search" onChange={(e) => set(e.target.value)} placeholder="Order number, phone or name" aria-label={label} /></label>;
}
const useLater = (v: string) => { const [t, setT] = useState(v); useEffect(() => { const id = setTimeout(() => setT(v.trim()), 350); return () => clearTimeout(id); }, [v]); return t; };
/** Refund requests to review: what the customer says, what we recorded, and one button that sends the money. */
function RefundRequests({ items, byHand, canRefund, onDone, title = 'To review' }: { items: any[]; byHand: boolean; canRefund: boolean; onDone: (m: string) => void; title?: string }) {
  const [ask, setAsk] = useState<number | null>(null); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null); const [no, setNo] = useState<any>(null);
  const send = async (x: any) => { setBusy(true); setErr(null); try { await post(`/api/admin/orders/${x.reference}/refund`, { reason: 'Refund approved after review', refund_id: x.id }); setAsk(null); onDone(`${ghs(x.amountMinor)} is on its way back for ${x.reference}.`); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); } };
  const close = async (x: any) => { setBusy(true); setErr(null); try { await post(`/api/admin/refunds/${x.id}/reject`, { note: 'The order was already delivered' }); onDone(`Closed. ${x.reference} was delivered, so no money was sent.`); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); } };
  if (!items.length) return null;
  return (
    <Panel title={`${title} (${items.length})`}>
      {items.map((x) => {
        const wallet = x.method === 'wallet'; const hand = byHand && !wallet; const waitId = !wallet && !x.txnId && !x.reason.startsWith('Duplicate');
        return (
          <div key={x.id} className="rfq">
            <div className="row between" style={{ gap: 10 }}><b>{x.product} · {x.recipient}</b><b className="nowrap">{ghs(x.amountMinor)}</b></div>
            <div className="small muted">{x.requestedBy} · {dateTime(x.createdAt)}</div>
            <div className="small" style={{ margin: '4px 0 8px', overflowWrap: 'anywhere' }}>{x.reason}</div>
            {!x.delivered && <RepeatMark r={x.repeat} />}
            <dl className="kv">
              <dt>Order</dt><dd><Link to={`/admin/orders/${x.reference}`} className="link mono">{x.reference}</Link></dd>
              <dt>We got the money</dt><dd>{x.paidAt ? dateTime(x.paidAt) : 'Not recorded'}</dd>
              {!wallet && <><dt>Transaction ID</dt><dd>{x.txnId ? <span className="row" style={{ gap: 6 }}><b className="mono">{x.txnId}</b><CopyButton text={x.txnId} /></span> : 'Not sent by the customer yet'}</dd></>}
              {x.paidTime && <><dt>Customer says paid</dt><dd>{x.paidTime}</dd></>}
              {!wallet && !hand && x.payer && <><dt>Goes back to</dt><dd>{x.payer}</dd></>}
              {hand && x.momo && <><dt>Send to</dt><dd><b className="mono">{x.momo}</b> {x.momoName}</dd></>}
            </dl>
            {x.delivered ? <p className="small" style={{ margin: '8px 0' }}>The data arrived{x.deliveredAt ? ` on ${dateTime(x.deliveredAt)}` : ''}, so there is nothing to refund. Close the request.</p>
              : !x.canSend ? <p className="small" style={{ margin: '8px 0' }}>This order is not marked failed yet. Open it first.</p>
              : waitId ? <p className="small" style={{ margin: '8px 0' }}>The button opens when the customer sends the transaction ID. To refund without it, open the order.</p> : null}
            {err && (ask === x.id || x.delivered) && <div style={{ marginBottom: 8 }}><Alert>{err}</Alert></div>}
            {canRefund && <div className="row" style={{ gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
              {x.delivered ? <><span className="rf-done"><IcCheckCircle width={18} height={18} aria-hidden="true" />Already delivered</span><button className="btn btn-light btn-sm" disabled={busy} onClick={() => close(x)}>Close request</button></> : hand ? <Link to={`/admin/orders/${x.reference}`} className="btn btn-dark btn-sm">Open and pay by MoMo</Link>
                : ask === x.id ? <><button className="btn btn-dark btn-sm" disabled={busy} onClick={() => send(x)}>{busy ? <Spinner /> : `Yes, send ${ghs(x.amountMinor)} now`}</button><button className="btn btn-light btn-sm" disabled={busy} onClick={() => setAsk(null)}>No</button></>
                : <button className="btn btn-dark btn-sm" disabled={!x.canSend || waitId} onClick={() => { setErr(null); setAsk(x.id); }}>Approve and send</button>}
              {ask !== x.id && !x.delivered && <button className="btn btn-light btn-sm" onClick={() => setNo(x)}>Reject</button>}
            </div>}
          </div>
        );
      })}
      {no && <ReasonAction title="Reject refund request" label="Reason (shown in history)" confirmLabel="Reject request" onClose={() => setNo(null)} run={(note) => post(`/api/admin/refunds/${no.id}/reject`, { note })} onDone={() => { setNo(null); onDone('Request rejected. No money was sent.'); }} />}
    </Panel>
  );
}
/** The same requests on the dashboard, only while somebody is waiting. */
export function RefundInbox() {
  const { data, reload } = useLoad<any>('/api/admin/refunds/all?open=1'); const [ok, setOk] = useState('');
  useEffect(() => { const t = window.setInterval(() => { if (document.visibilityState === 'visible') reload(); }, 60_000); return () => window.clearInterval(t); }, [reload]);
  const waiting: any[] = (data?.refunds || []).slice().reverse();
  if (!waiting.length && !ok) return null;
  return <div className="rf-inbox">{ok && <div style={{ marginBottom: 12 }}><Alert kind="success">{ok}</Alert></div>}<RefundRequests title="Refund requests" items={waiting} byHand={!!data?.byHand} canRefund={!!data?.canRefund} onDone={(m) => { setOk(m); reload(); }} /></div>;
}

export function CancelledRefundsPage() {
  usePageTitle('Cancelled & refunds');
  const [tab, setTab] = useState<'cancelled' | 'refunds'>(() => new URLSearchParams(location.search).get('tab') === 'cancelled' ? 'cancelled' : 'refunds');
  return (
    <>
      <div className="admin-head"><h1>Cancelled & refunds</h1><Seg value={tab} set={setTab} options={[['refunds', 'Refunds'], ['cancelled', 'Cancelled orders']]} /></div>
      {tab === 'cancelled' ? <CancelledTab /> : <RefundsTab />}
    </>
  );
}
function CancelledTab() {
  const [role, setRole] = useState('');
  const [r, setR] = useState({ from: '', to: '' });
  const [q, setQ] = useState(''); const term = useLater(q);
  const qs = new URLSearchParams(Object.entries({ role, ...r, q: term }).filter(([, v]) => v) as [string, string][]);
  const { data, error } = useLoad<any>(`/api/admin/cancelled?${qs}`);
  return (
    <>
      <FindBox q={q} set={setQ} label="Search cancelled orders" />
      <div className="toolbar">
        <select className="select" value={role} onChange={(e) => setRole(e.target.value)} aria-label="Cancelled by"><option value="">Cancelled by anyone</option>{Object.entries(ROLE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <DateRange from={r.from} to={r.to} set={(from, to) => setR({ from, to })} />
        <a className="btn btn-light" href={`/api/admin/cancelled?${qs}&format=csv`} download>Download CSV</a>
      </div>
      {error && <Alert>{error}</Alert>}
      {!data ? <Loading /> : data.cancelled.length === 0 ? <div className="panel empty">{term ? `No cancelled order matches “${term}”.` : 'No cancelled orders in this period.'}</div> : (
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Order</th><th>Cancelled by</th><th>When</th><th>Bundle</th><th className="num">Amount</th><th>Reason</th><th>Refund</th></tr></thead>
          <tbody>{data.cancelled.map((o: any) => (
            <tr key={o.reference} className="clickable" onClick={() => navigate(`/admin/orders/${o.reference}`)}>
              <td className="mono nowrap">{o.reference}</td>
              <td><b>{o.by || '—'}</b><div className="tiny muted">{ROLE_LABEL[o.role] || o.role}{o.store && o.role !== 'customer' && o.role !== 'admin' ? ` · ${o.store}` : ''}</div></td>
              <td className="small nowrap">{dateTime(o.cancelledAt)}</td>
              <td className="small"><NetworkBadge code={o.network} size="sm" /> {o.product}<div className="tiny muted mono">{o.recipient}</div></td>
              <td className="num">{ghs(o.totalMinor)}</td>
              <td className="small" style={{ maxWidth: 260 }}>{o.reason}</td>
              <td>{o.refundStatus ? <StatusPill status={o.refundStatus === 'processed' ? 'success' : o.refundStatus === 'requested' ? 'pending' : o.refundStatus} label={o.refundStatus === 'processed' ? 'Refunded' : o.refundStatus === 'requested' ? 'To review' : undefined} /> : '—'}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
    </>
  );
}
function RefundsTab() {
  const [f, setF] = useState({ status: '', method: '', supplier: '', from: '', to: '' });
  const [q, setQ] = useState(''); const term = useLater(q);
  const qs = new URLSearchParams(Object.entries({ ...f, q: term }).filter(([, v]) => v) as [string, string][]);
  const { data, error, reload } = useLoad<any>(`/api/admin/refunds/all?${qs}`);
  const [ok, setOk] = useState('');
  const waiting: any[] = (data?.refunds || []).filter((x: any) => ['requested', 'approved'].includes(x.status)).reverse();
  const set = (k: keyof typeof f) => (e: any) => setF({ ...f, [k]: e.target.value });
  return (
    <>
      {ok && <div style={{ marginBottom: 12 }}><Alert kind="success">{ok}</Alert></div>}
      {data && <PayModeSwitch what="refunds" paystack={!data.byHand} onChanged={reload} />}
      <FindBox q={q} set={setQ} label="Search refunds" />
      {data && <RefundRequests items={waiting} byHand={!!data.byHand} canRefund={!!data.canRefund} onDone={(m) => { setOk(m); reload(); }} />}
      <div className="toolbar">
        <select className="select" value={f.status} onChange={set('status')} aria-label="Status"><option value="">All statuses</option>{['requested', 'processing', 'processed', 'rejected', 'failed'].map((s) => <option key={s} value={s}>{s[0].toUpperCase() + s.slice(1)}</option>)}</select>
        <select className="select" value={f.method} onChange={set('method')} aria-label="Method"><option value="">Paystack and wallet</option><option value="paystack">Paystack (MoMo or card)</option><option value="wallet">Wallet</option></select>
        <select className="select" value={f.supplier} onChange={set('supplier')} aria-label="Supplier"><option value="">All suppliers</option>{(data?.suppliers || []).map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
        <DateRange from={f.from} to={f.to} set={(from, to) => setF({ ...f, from, to })} />
        <a className="btn btn-light" href={`/api/admin/refunds/all?${qs}&format=csv`} download>Download CSV</a>
      </div>
      {error && <Alert>{error}</Alert>}
      {!data ? <Loading /> : (
        <>
          <div className="hold-stats"><div><span>Refunds</span><b>{data.totals.count}</b></div><div><span>Total asked</span><b>{ghs(data.totals.amountMinor)}</b></div><div><span>Paid back</span><b>{ghs(data.totals.processedMinor)}</b></div></div>
          {data.refunds.length === 0 ? <div className="panel empty">{term ? `No refund matches “${term}”. Check the number and try again.` : 'No refunds match.'}</div> : (<>
            <div className="only-narrow ocard-list">{data.refunds.map((x: any) => (
              <article key={x.id} className="ocard" onClick={() => navigate(`/admin/orders/${x.reference}`)}>
                <header className="ocard-head"><NetworkBadge code={x.network} size="sm" /><div className="ocard-title"><b>{x.product} · {x.recipient}</b><StatusPill status={x.status === 'processed' ? 'success' : x.status === 'requested' ? 'pending' : x.status} label={x.status === 'processed' ? 'Paid back' : x.status === 'requested' ? 'To review' : undefined} /></div><b className="ocard-price">{ghs(x.amountMinor)}</b></header>
                <div className="ocard-line"><span className="ocard-label">Order</span><span className="mono">{x.reference}</span></div>
                <div className="ocard-line"><span className="ocard-label">Sent</span><span>{x.processedAt ? <b>{dateTime(x.processedAt)}</b> : x.status === 'processing' ? 'Paystack is sending it' : 'Not sent'}</span></div>
                {x.sentTo && <div className="ocard-line"><span className="ocard-label">Sent to</span><span style={{ minWidth: 0, overflowWrap: 'anywhere' }}><b>{x.sentTo}</b></span></div>}
                {x.sentRef && <div className="ocard-line"><span className="ocard-label">Paystack ref</span><span className="mono">{x.sentRef}</span></div>}
                <div className="ocard-line"><span className="ocard-label">Reason</span><span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{x.reason}</span></div>
              </article>
            ))}</div>
            <div className="table-wrap only-wide"><table className="table">
              <thead><tr><th>Order</th><th>Status</th><th>Method</th><th className="num">Amount</th><th>Reason</th><th>Supplier</th><th>Asked by</th><th>Asked</th><th>Sent</th><th>Sent to</th></tr></thead>
              <tbody>{data.refunds.map((x: any) => (
                <tr key={x.id} className="clickable" onClick={() => navigate(`/admin/orders/${x.reference}`)}>
                  <td className="mono nowrap">{x.reference}</td>
                  <td><StatusPill status={x.status === 'processed' ? 'success' : x.status === 'requested' ? 'pending' : x.status} label={x.status === 'processed' ? 'Paid back' : x.status === 'requested' ? 'To review' : undefined} /></td>
                  <td className="small">{x.method === 'wallet' ? 'Wallet' : 'Paystack'}</td>
                  <td className="num">{ghs(x.amountMinor)}</td>
                  <td className="small" style={{ maxWidth: 260 }}>{x.reason}</td>
                  <td className="small">{x.supplier || '—'}</td>
                  <td className="small">{x.requestedBy}</td>
                  <td className="small nowrap">{dateTime(x.createdAt)}</td>
                  <td className="small nowrap">{x.processedAt ? <><b>{dateTime(x.processedAt)}</b>{x.sentRef && <div className="tiny muted">Paystack ref {x.sentRef}</div>}</> : x.status === 'processing' ? 'Paystack is sending it' : '—'}</td>
                  <td className="small" style={{ maxWidth: 220 }}>{x.sentTo || '—'}</td>
                </tr>
              ))}</tbody>
            </table></div>
          </>)}
        </>
      )}
    </>
  );
}

// =====================================================================================
// Messages
// =====================================================================================
type Aud = { type: string; agent_id?: number; phone?: string; days?: number; phones?: string[] };
const AUD_LABEL: Record<string, string> = { all_customers: 'All customers', all_agents: 'All agents', all_subagents: 'All sub-agents', idle_agents: 'Agents who are not selling', agent_customers: "One agent's customers", recent_buyers: 'Recent buyers', problem_orders: 'Orders under review, failed or on hold', unverified_numbers: 'Unverified and blocked numbers', single: 'One number' };
/** Ready texts. {n} is the contact number, which the owner can change on the page. Each fits one SMS. */
const READY_TEXT: Record<string, [string, string]> = {
  verify: ['Number under verification', 'Your number is under verification, so your data is delayed. For a refund, open your order on aigdatasolution.com or WhatsApp {n} only.'],
  late: ['Order not delivered yet', 'Your data order is not delivered yet. Your money is safe. For a refund, open your order on aigdatasolution.com or WhatsApp {n} only.'],
  unpaid: ['Number not verified', 'Your number is not yet verified for data bundles, so we could not take your order. For help, WhatsApp {n} only.'],
  idle: ['Agent not selling', 'Your AIG store is open but you have no sales lately. Share your link on your status today and keep the profit. Need help? WhatsApp {n}.'],
  ready: ['Number now verified', 'Good news. Your number is now verified for data bundles. You can order at aigdatasolution.com. For help, WhatsApp {n} only.'],
};
export function MessagesPage() {
  usePageTitle('Messages');
  const can = useCan();
  const { data, reload } = useLoad<any>('/api/admin/messages');
  // Coming from the Reviewing numbers page: ?aud=unverified (all of them) or ?aud=phones (the ticked ones, kept in sessionStorage).
  const pre = (() => { try { const a = new URLSearchParams(location.search).get('aud'); if (a === 'unverified') return { type: 'unverified_numbers' } as Aud; if (a === 'phones') { const p = JSON.parse(sessionStorage.getItem('dd_msg_phones') || '[]'); if (p.length) return { type: 'phones', phones: p } as Aud; } } catch { /* ignore */ } return null; })();
  const [aud, setAud] = useState<Aud>(pre ?? { type: 'all_customers' });
  const [kind, setKind] = useState<'promo' | 'service'>(pre ? 'service' : 'promo');
  const [ch, setCh] = useState<string[]>(pre ? ['sms'] : ['in_app']);
  const [title, setTitle] = useState(pre ? 'AIG Data' : '');
  const first = pre ? (new URLSearchParams(location.search).get('msg') === 'verified' ? 'ready' : new URLSearchParams(location.search).get('msg') === 'orders' ? 'late' : 'unpaid') : null;
  const [body, setBody] = useState(first ? READY_TEXT[first]![1] : ''); const [num, setNum] = useState(''); const [numMsg, setNumMsg] = useState(''); const [skip, setSkip] = useState(!!pre);
  const [who, setWho] = useState<any>(null);
  const [whoBusy, setWhoBusy] = useState(false);
  const [pv, setPv] = useState<any>(null);
  const [pvErr, setPvErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [result, setResult] = useState<any>(null);
  const [confirm, setConfirm] = useState(false);
  const audience = useMemo(() => {
    if (aud.type === 'agent_customers') return aud.agent_id ? { type: aud.type, agent_id: aud.agent_id } : null;
    if (aud.type === 'single') return /^0[2-5]\d{8}$/.test(aud.phone || '') ? { type: aud.type, phone: aud.phone } : null;
    if (aud.type === 'recent_buyers') return { type: aud.type, days: aud.days || 30 };
    if (aud.type === 'idle_agents') return { type: aud.type, days: aud.days ?? 7 };
    if (aud.type === 'phones') return aud.phones?.length ? { type: aud.type, phones: aud.phones } : null;
    return { type: aud.type };
  }, [aud]);
  useEffect(() => {
    if (!audience) { setPv(null); return; }
    const t = setTimeout(() => { post('/api/admin/messages/preview', { audience, kind, body, skip_told: skip }).then((r) => { setPv(r.preview); setPvErr(null); }).catch((e) => setPvErr(errMsg(e))); }, 300);
    return () => clearTimeout(t);
  }, [audience, kind, body, skip]);
  const sms = data?.sms; const saved = sms?.supportPhone || '';
  // The contact number goes into the text when it is known, and follows when the owner changes it.
  useEffect(() => { if (!saved) return; setNum((x) => x || saved); setBody((b) => b.replace(/\{n\}/g, saved)); }, [saved, body]);
  const ready1 = (k: string) => { setKind(k === 'idle' ? 'promo' : 'service'); if (!title.trim()) setTitle('AIG Data'); setBody(READY_TEXT[k]![1].replace(/\{n\}/g, saved || '{n}')); setCh((c) => (sms?.connected && !c.includes('sms') ? ['sms'] : c)); setSkip(true); };
  const saveNum = async () => { setNumMsg(''); try { const r = await post('/api/admin/messages/support-number', { phone: num }); const old = saved; setBody((b) => (old ? b.split(old).join(r.supportPhone) : b)); setNumMsg('Saved. New messages use this number.'); reload(); } catch (e) { setNumMsg(errMsg(e)); } };
  const togg = (c: string) => setCh(ch.includes(c) ? ch.filter((x) => x !== c) : [...ch, c]);
  const send = async () => {
    setBusy(true); setErr(null);
    try { const r = await post('/api/admin/messages/send', { audience, kind, channels: ch, title, body, skip_told: skip }); setResult(r.result); setConfirm(false); setTitle(''); setBody(''); reload(); } catch (e) { setErr(e); setConfirm(false); } finally { setBusy(false); }
  };
  const ready = !!audience && ch.length > 0 && !/\{n\}/.test(body) && title.trim().length >= 3 && body.trim().length >= 3 && (pv?.recipients ?? 0) > 0 && !(ch.includes('whatsapp') && pv?.whatsapp.tooMany);
  return (
    <>
      <div className="admin-head"><h1>Messages</h1><Link to="/admin/contacts" className="btn btn-light btn-sm">Saved contacts</Link></div>
      <p className="muted small" style={{ marginTop: -6 }}>Send news, offers and delivery updates to customers, agents and sub-agents. Promotions skip people who turned them off.</p>
      {result && <ResultCard r={result} onClose={() => setResult(null)} />}
      <div className="msg-layout">
        <div className="panel">
          <h2>New message</h2>
          <Field label="Send to"><Select value={aud.type} onChange={(e) => { setWho(null); setAud({ type: e.target.value, days: e.target.value === 'idle_agents' ? 7 : 30 }); if (e.target.value === 'idle_agents') ready1('idle'); if (e.target.value === 'problem_orders') ready1('verify'); if (e.target.value === 'unverified_numbers') ready1('unpaid'); }}>{aud.type === 'phones' && <option value="phones">{aud.phones?.length} numbers you chose</option>}{Object.entries(AUD_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
          {aud.type === 'agent_customers' && <Field label="Agent"><Select value={aud.agent_id ?? ''} onChange={(e) => setAud({ ...aud, agent_id: Number(e.target.value) || undefined })}><option value="">Choose an agent</option>{(data?.agents || []).map((a: any) => <option key={a.id} value={a.id}>{a.name}{a.is_sub ? ' (sub-agent)' : ''}</option>)}</Select></Field>}
          {aud.type === 'single' && <Field label="Phone number"><Input inputMode="tel" value={aud.phone ?? ''} onChange={(e) => setAud({ ...aud, phone: e.target.value.replace(/\D/g, '').slice(0, 10) })} placeholder="0244123456" /></Field>}
          {aud.type === 'recent_buyers' && <Field label="Bought in the last"><Select value={aud.days} onChange={(e) => setAud({ ...aud, days: Number(e.target.value) })}>{[1, 7, 14, 30, 60, 90].map((d) => <option key={d} value={d}>{d} day{d > 1 ? 's' : ''}</option>)}</Select></Field>}
          {aud.type === 'idle_agents' && <Field label="Which agents" hint="Tap “See who will get it” to see their names and numbers."><Select value={aud.days} onChange={(e) => { setWho(null); setAud({ ...aud, days: Number(e.target.value) }); }}>{[[0, 'Never sold anything'], [3, 'No sale in the last 3 days'], [7, 'No sale in the last 7 days'], [14, 'No sale in the last 14 days'], [30, 'No sale in the last 30 days']].map(([d, l]) => <option key={d} value={d}>{l}</option>)}</Select></Field>}
          <Field label="Type of message"><Seg value={kind} set={setKind} options={[['promo', 'Promotion'], ['service', 'Order or service update']]} /></Field>
          <div className="field"><span className="step-label" style={{ display: 'block', fontWeight: 700, marginBottom: 8 }}>Ready messages</span><div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>{Object.entries(READY_TEXT).map(([k, [l]]) => <button key={k} type="button" className="btn btn-light btn-sm" onClick={() => ready1(k)}>{l}</button>)}</div></div>
          {can('settings.manage') && <Field label="Contact number in the messages" hint={numMsg || 'Change it when somebody else is taking the messages.'}><div style={{ display: 'flex', gap: 8 }}><Input inputMode="tel" value={num} onChange={(e) => { setNumMsg(''); setNum(e.target.value.replace(/\D/g, '').slice(0, 10)); }} placeholder="0594361266" style={{ flex: 1, minWidth: 0 }} /><button type="button" className="btn btn-dark btn-sm" disabled={!/^0[2-5]\d{8}$/.test(num) || num === saved} onClick={saveNum}>Save</button></div></Field>}
          <Field label="Title"><Input value={title} maxLength={70} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Weekend deal on MTN" /></Field>
          <Field label="Message" hint={`${body.length}/640 characters${pv ? ` · ${pv.sms.parts || 0} SMS part${pv.sms.parts === 1 ? '' : 's'}` : ''}`}><Textarea value={body} maxLength={640} onChange={(e) => setBody(e.target.value)} placeholder="Keep it short and clear." style={{ minHeight: 120 }} /></Field>
          <div className="field"><span className="step-label" style={{ display: 'block', fontWeight: 700, marginBottom: 8 }}>Channels</span>
            <label className="channel-opt"><input type="checkbox" checked={ch.includes('in_app')} onChange={() => togg('in_app')} /><div><b>In-site and phone notification</b><span>Inbox on the website plus a push notification on phones that allowed it.</span></div></label>
            <label className={`channel-opt ${sms?.connected ? '' : 'off'}`}><input type="checkbox" disabled={!sms?.connected} checked={ch.includes('sms')} onChange={() => togg('sms')} /><div><b>SMS via {sms?.name || 'Arkesel'}</b><span>{sms?.connected ? `Sender ID ${sms.senderId}` : `Not connected. Add ${sms?.envKey || 'ARKESEL_API_KEY'} in Render to send texts.`}</span></div>{!sms?.connected && <span className="pill pill-neutral">Not connected</span>}</label>
            <label className="channel-opt"><input type="checkbox" checked={ch.includes('whatsapp')} onChange={() => togg('whatsapp')} /><div><b>WhatsApp links</b><span>Opens a ready message for each person, one tap each. For up to {pv?.whatsapp.limit ?? 100} people.</span></div></label>
          </div>
          {err ? <div style={{ marginBottom: 10 }}><Alert>{errMsg(err)}</Alert></div> : null}
          {can('settings.manage') ? <button className="btn btn-dark btn-block btn-lg" disabled={!ready} onClick={() => setConfirm(true)}>Review and send</button> : <Alert kind="info">Only admins can send messages.</Alert>}
        </div>
        <div className="panel msg-preview">
          <h2>Before you send</h2>
          {pvErr ? <Alert>{pvErr}</Alert> : !pv ? <p className="muted small">Choose who to send to.</p> : (
            <>
              <div className="pv-big"><b>{pv.recipients}</b><span>{pv.label}</span></div>
              <dl className="kv">
                <dt>In the audience</dt><dd>{pv.total}</dd>
                <dt>Promotions off</dt><dd>{kind === 'promo' ? `${pv.optedOut} skipped` : 'Not skipped for service messages'}</dd>
                <dt>Inbox and push</dt><dd>{pv.inApp} with an account</dd>
                <dt>SMS</dt><dd>{pv.sms.connected ? `${pv.sms.reachable} numbers · about ${ghs(pv.sms.estCostMinor)}` : 'Not connected'}</dd>
                <dt>WhatsApp</dt><dd>{pv.whatsapp.tooMany ? `${pv.whatsapp.reachable} numbers, too many for links` : `${pv.whatsapp.reachable} numbers`}</dd>
              </dl>
              {pv.told > 0 && <label className="channel-opt"><input type="checkbox" checked={skip} onChange={(e) => { setSkip(e.target.checked); }} /><div><b>Leave out the {pv.told} who already got a text</b><span>{pv.told === 1 ? 'This person' : 'These people'} got an SMS from you in the last {pv.toldDays} days. Tap “See who will get it” to see them.</span></div></label>}
              <button type="button" className="btn btn-light btn-sm" disabled={whoBusy} onClick={async () => { setWhoBusy(true); try { setWho(await post('/api/admin/messages/audience', { audience })); } catch { setWho(null); } finally { setWhoBusy(false); } }}>{whoBusy ? 'Loading…' : 'See who will get it'}</button>
              {who && <div className="pv-sample" style={{ maxHeight: 320, overflow: 'auto' }}>{([['customer', 'Customers'], ['agent', 'Agents'], ['reseller', 'Sub-Agents'], ['other', 'Other numbers (no account)']] as const).map(([k, l]) => who.groups[k]?.length ? <div key={k} style={{ marginTop: 8 }}><b className="small">{l} ({who.groups[k].length})</b>{who.groups[k].map((x: any, i: number) => <div key={i} className="small" style={{ padding: '3px 0' }}>{x.name || 'No name'} <span className="muted mono">{x.phone || 'no phone'}</span>{x.told && <span className="tiny" style={{ display: 'block', color: 'var(--warning, #8A5A00)' }}>{skip ? 'Left out. ' : ''}Already got a text {dateTime(x.told.at)}: “{x.told.title}…”</span>}</div>)}</div> : null)}</div>}
              {pv.sample.length > 0 && !who && <div className="pv-sample"><span className="tiny muted">For example</span>{pv.sample.map((s: any, i: number) => <div key={i} className="small">{s.name || 'Guest'} <span className="muted mono">{s.phone || ''}</span></div>)}</div>}
              {(title || body) && <div className="pv-msg"><b>{title || 'Title'}</b><p>{body || 'Your message'}</p></div>}
            </>
          )}
        </div>
      </div>
      <Panel title="Sent messages">
        {!data ? <Loading /> : data.campaigns.length === 0 ? <p className="muted small">Nothing sent yet.</p> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Sent</th><th>Title</th><th>To</th><th>Type</th><th className="num">People</th><th>Channels</th><th>By</th></tr></thead>
            <tbody>{data.campaigns.map((c: any) => (
              <tr key={c.id}><td className="small nowrap">{dateTime(c.created_at)}</td><td><b>{c.title}</b><div className="tiny muted" style={{ maxWidth: 280 }}>{c.body.slice(0, 90)}{c.body.length > 90 ? '…' : ''}</div></td><td className="small">{c.audience_label}</td><td className="small">{c.kind === 'promo' ? 'Promotion' : 'Service'}</td><td className="num">{c.recipients}{c.opted_out ? <div className="tiny muted">{c.opted_out} opted out</div> : null}</td>
                <td className="small">{[c.in_app_sent ? `Inbox ${c.in_app_sent}` : null, c.sms_sent || c.sms_failed ? `SMS ${c.sms_sent}${c.sms_failed ? ` (${c.sms_failed} failed)` : ''}` : null, c.whatsapp_links ? `WhatsApp ${c.whatsapp_links}` : null].filter(Boolean).join(' · ')}</td><td className="small">{c.sent_by}</td></tr>
            ))}</tbody>
          </table></div>
        )}
      </Panel>
      {confirm && pv && (
        <Modal title="Send this message?" onClose={() => setConfirm(false)}>
          <p style={{ marginTop: 0 }}><b>{pv.recipients}</b> {pv.recipients === 1 ? 'person' : 'people'} · {pv.label}{kind === 'promo' && pv.optedOut ? ` · ${pv.optedOut} skipped (promotions off)` : ''}</p>
          <div className="pv-msg"><b>{title}</b><p>{body}</p></div>
          <div className="row" style={{ justifyContent: 'flex-end', marginTop: 14 }}><button className="btn btn-ghost" onClick={() => setConfirm(false)}>Back</button><button className="btn btn-dark" disabled={busy} onClick={send}>{busy ? <Spinner /> : 'Send now'}</button></div>
        </Modal>
      )}
    </>
  );
}
function ResultCard({ r, onClose }: { r: any; onClose: () => void }) {
  const [opened, setOpened] = useState<Set<string>>(new Set());
  return (
    <div className="panel" style={{ borderColor: 'var(--success)' }}>
      <div className="panel-head"><h2>Sent to {r.recipients} {r.recipients === 1 ? 'person' : 'people'}</h2><button className="btn btn-ghost btn-sm" onClick={onClose}>Close</button></div>
      <p className="small muted" style={{ marginTop: 0 }}>{[r.inApp ? `${r.inApp} inbox and push` : null, r.sms.sent ? `${r.sms.sent} SMS sent` : null, r.sms.failed ? `${r.sms.failed} SMS failed` : null, r.optedOut ? `${r.optedOut} skipped (promotions off)` : null].filter(Boolean).join(' · ') || 'Logged.'}</p>
      {r.whatsapp.length > 0 && (
        <div className="wa-list">{r.whatsapp.map((w: any) => (
          <div key={w.phone} className="wa-item"><div><b>{w.name || 'Guest'}</b><span className="mono tiny muted"> {w.phone}</span></div>
            <a className={`btn btn-sm ${opened.has(w.phone) ? 'btn-light' : 'btn-whatsapp'}`} href={w.link} target="_blank" rel="noopener noreferrer" onClick={() => setOpened(new Set(opened).add(w.phone))}>{opened.has(w.phone) ? <><IcCheck width={16} height={16} /> Opened</> : <><IcWhatsApp width={16} height={16} /> Open WhatsApp</>}</a></div>
        ))}</div>
      )}
    </div>
  );
}

// =====================================================================================
// Saved contacts
// =====================================================================================
export function ContactsPage() {
  usePageTitle('Saved contacts');
  const [role, setRole] = useState('all');
  const { data, error } = useLoad<any>(`/api/admin/contacts?role=${role}`);
  const c = data?.counts;
  return (
    <>
      <div className="admin-head"><h1>Saved contacts</h1><a className="btn btn-dark btn-sm" href={`/api/admin/contacts?role=${role}&format=csv`} download>Download CSV</a></div>
      <p className="muted small" style={{ marginTop: -6 }}>Every customer, agent and sub-agent number, with their store and last order. The download opens in Excel or Google Sheets.</p>
      <div style={{ marginBottom: 14 }}><Seg value={role} set={setRole} options={[['all', `Everyone${c ? ` · ${c.all}` : ''}`], ['customers', `Customers${c ? ` · ${c.customers}` : ''}`], ['agents', `Agents${c ? ` · ${c.agents}` : ''}`], ['subagents', `Sub-Agents${c ? ` · ${c.subagents}` : ''}`]]} /></div>
      {error && <Alert>{error}</Alert>}
      {!data ? <Loading /> : (
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Name</th><th>Phone</th><th>Role</th><th>Store</th><th>Last order</th><th className="num">Delivered</th><th>Promotions</th></tr></thead>
          <tbody>{data.contacts.map((x: any) => (
            <tr key={x.id} className="clickable" onClick={() => navigate(`/admin/customers/${x.id}`)}>
              <td><b>{x.name}</b><div className="tiny muted">{x.email}</div></td><td className="mono small">{x.phone || '—'}</td>
              <td className="small">{x.role === 'sub_agent' ? 'Sub-Agent' : x.role === 'agent' ? 'Agent' : 'Customer'}</td>
              <td className="small">{x.store || '—'}{x.parentStore ? <div className="tiny muted">under {x.parentStore}</div> : null}</td>
              <td className="small nowrap">{x.lastOrderAt ? dateOnly(x.lastOrderAt) : '—'}</td><td className="num">{x.delivered}</td><td className="small">{x.promoOptOut ? 'Off' : 'On'}</td>
            </tr>
          ))}</tbody>
        </table>{data.total > data.contacts.length && <p className="tiny muted" style={{ padding: '8px 12px' }}>Showing {data.contacts.length} of {data.total}. Download the CSV for everyone.</p>}</div>
      )}
    </>
  );
}

// =====================================================================================
// Site & brand: edit everything without code
// =====================================================================================
function contrast(a: string, b: string) {
  const lum = (h: string) => { const c = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}
const isHex = (v: string) => /^#[0-9a-fA-F]{6}$/.test(v);
async function upload(file: File, kind: 'logo' | 'banner'): Promise<{ id: number; url: string }> {
  const raw = await new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(new Error('Could not read the file')); r.readAsDataURL(file); });
  // Shrink big phone photos in the browser so any picture works.
  const data = await new Promise<string>((res) => {
    const img = new Image();
    img.onload = () => {
      const max = kind === 'logo' ? 512 : 1600;
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      const g = c.getContext('2d'); if (!g) return res(raw);
      g.drawImage(img, 0, 0, c.width, c.height);
      const out = kind === 'logo' ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', 0.85);
      res(out.length < raw.length || file.size > 700 * 1024 ? out : raw);
    };
    img.onerror = () => res(raw);
    img.src = raw;
  });
  if (data.length > 1_000_000) throw new Error('Image is too large. Try a smaller picture.');
  return post('/api/admin/assets', { kind, data });
}
const PAGES: [string, string, string][] = [['about', 'About us', '/about'], ['faq', 'Support & FAQs', '/support'], ['terms', 'Terms of service', '/terms'], ['privacy', 'Privacy policy', '/privacy'], ['refund_policy', 'Refund policy', '/refund-policy']];

export function SiteBrandPage() {
  usePageTitle('Site & brand');
  const can = useCan();
  const edit = can('settings.manage');
  const { data, error, reload } = useLoad<any>('/api/admin/settings');
  const [tab, setTab] = useState<'brand' | 'text' | 'home' | 'pages' | 'contact'>('brand');
  if (error) return <Alert>{error}</Alert>;
  if (!data) return <Loading />;
  const s = data.settings;
  return (
    <>
      <div className="admin-head"><h1>Site & brand</h1><Link to="/" className="btn btn-light btn-sm">View website</Link></div>
      <p className="muted small" style={{ marginTop: -6 }}>Change the logo, colours, home page, pages and contact numbers. Changes show on the website within a minute, with no redeploy.</p>
      <div style={{ marginBottom: 14 }}><Seg value={tab} set={setTab} options={[['brand', 'Logo & colours'], ['text', 'Text size'], ['home', 'Home page'], ['pages', 'Pages'], ['contact', 'Contacts & payment numbers']]} /></div>
      {!edit && <div style={{ marginBottom: 12 }}><Alert kind="info">You can look, but only admins can change these.</Alert></div>}
      {tab === 'brand' && <BrandEditor initial={s.brand} edit={edit} onSaved={reload} />}
      {tab === 'text' && <TextEditor brand={s.brand} edit={edit} onSaved={reload} go={setTab} />}
      {tab === 'home' && <HomeEditor initial={s.homepage} edit={edit} onSaved={reload} />}
      {tab === 'home' && s.marquee && <MarqueeEditor initial={s.marquee} edit={edit} onSaved={reload} />}
      {tab === 'pages' && <PagesEditor initial={s.pages} edit={edit} onSaved={reload} />}
      {tab === 'contact' && <ContactEditor initial={s.business} edit={edit} onSaved={reload} />}
    </>
  );
}
function useSaver(key: string, onSaved: () => void) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [ok, setOk] = useState(false);
  const save = async (v: unknown) => { setBusy(true); setErr(null); setOk(false); try { await put(`/api/admin/settings/${key}`, v); setOk(true); onSaved(); } catch (e) { setErr(e); } finally { setBusy(false); } };
  const note = <>{err ? <div style={{ margin: '10px 0' }}><Alert>{errMsg(err)}</Alert></div> : null}{ok ? <div style={{ margin: '10px 0' }}><Alert kind="success">Saved. The website shows it now.</Alert></div> : null}</>;
  return { busy, err, save, note };
}
function BrandEditor({ initial, edit, onSaved }: { initial: any; edit: boolean; onSaved: () => void }) {
  const [v, setV] = useState(initial);
  const [up, setUp] = useState<string | null>(null);
  const sv = useSaver('brand', onSaved);
  const pOk = isHex(v.primary) ? contrast(v.primary, '#FFFFFF') : 0;
  const aOk = isHex(v.accent) ? contrast(v.accent, '#0D4F38') : 0;
  const logo = v.logo_asset_id ? `/api/public/media/${v.logo_asset_id}` : null;
  const [first, ...rest] = (v.short_name || 'AIG Data').split(' ');
  const preview = { '--pv-p': isHex(v.primary) ? v.primary : '#0D4F38', '--pv-a': isHex(v.accent) ? v.accent : '#FFC800' } as React.CSSProperties;
  return (
    <div className="brand-layout">
      <div className="panel">
        <h2>Logo and name</h2>
        <div className="logo-row">
          <div className="logo-box">{logo ? <img src={logo} alt="Current logo" /> : <span className="tiny muted">Shield logo</span>}</div>
          <div>
            <label className={`btn btn-light btn-sm ${!edit ? 'disabled' : ''}`}><input type="file" accept="image/png,image/jpeg,image/webp" hidden disabled={!edit} onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; setUp('Uploading…'); try { const r = await upload(f, 'logo'); const nv = { ...v, logo_asset_id: r.id }; setV(nv); setUp(null); await sv.save(nv); } catch (x) { setUp(errMsg(x)); } }} />Upload logo</label>
            {v.logo_asset_id && edit && <button className="btn btn-ghost btn-sm" onClick={() => { const nv = { ...v, logo_asset_id: null }; setV(nv); sv.save(nv); }}>Use the shield</button>}
            <div className="tiny muted" style={{ marginTop: 6 }}>{up || 'Square PNG, JPG or WebP, under 800 KB. Shown next to the name.'}</div>
          </div>
        </div>
        <Field label="Name in the header" hint="Short is best. The last word is shown in the accent colour." error={fieldErr(sv.err, 'short_name')}><Input disabled={!edit} value={v.short_name} maxLength={24} onChange={(e) => setV({ ...v, short_name: e.target.value })} /></Field>
        <h2 style={{ marginTop: 18 }}>Colours</h2>
        <div className="colour-grid">
          {([['primary', 'Main colour', 'Header, dark sections. White text goes on it.', pOk], ['accent', 'Accent colour', 'Buttons and highlights. Dark text goes on it.', aOk]] as const).map(([k, label, hint, ratio]) => (
            <div key={k} className="colour-field">
              <span className="step-label" style={{ fontWeight: 700 }}>{label}</span>
              <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
                <input type="color" disabled={!edit} aria-label={label} value={isHex(v[k]) ? v[k] : '#000000'} onChange={(e) => setV({ ...v, [k]: e.target.value.toUpperCase() })} />
                <input className="input mono" disabled={!edit} value={v[k]} maxLength={7} onChange={(e) => setV({ ...v, [k]: e.target.value })} aria-label={`${label} hex`} />
              </div>
              <span className="tiny muted">{hint}</span>
              <span className={`contrast ${ratio >= 4.5 ? 'ok' : 'bad'}`}>{ratio ? `${ratio.toFixed(1)}:1 ${ratio >= 4.5 ? 'easy to read' : 'too hard to read (needs 4.5:1)'}` : 'Use a colour like #0D4F38'}</span>
              {fieldErr(sv.err, k) && <span className="tiny" style={{ color: 'var(--danger)' }}>{fieldErr(sv.err, k)}</span>}
            </div>
          ))}
        </div>
        <div className="row" style={{ marginTop: 6 }}><button className="btn btn-ghost btn-sm" disabled={!edit} onClick={() => setV({ ...v, primary: '#0D4F38', accent: '#FFC800' })}>Back to AIG green and yellow</button></div>
        {sv.note}
        {edit && <button className="btn btn-dark" disabled={sv.busy || pOk < 4.5 || aOk < 4.5} onClick={() => sv.save(v)}>{sv.busy ? <Spinner /> : 'Save logo and colours'}</button>}
      </div>
      <div className="panel brand-preview" style={preview}>
        <h2>Live preview</h2>
        <div className="pv-header">{logo ? <img src={logo} alt="" /> : <span className="pv-shield" />}<b>{first} <span>{rest.join(' ')}</span></b><span className="pv-login">Log in</span></div>
        <div className="pv-hero"><span className="pv-kicker">MTN · AirtelTigo · Telecel</span><b>Buy cheap data in seconds</b><span className="pv-btn">Buy data bundle</span></div>
        <div className="pv-card"><span>Wallet balance</span><b>GHS 185.33</b><span className="pv-chip">Deposit</span></div>
      </div>
    </div>
  );
}
/** How big the words and the headings are on the whole website. The words themselves are changed under Home page and Pages. */
function TextEditor({ brand, edit, onSaved, go }: { brand: any; edit: boolean; onSaved: () => void; go: (t: 'home' | 'pages') => void }) {
  const was = { words: brand.text?.words ?? 100, headings: brand.text?.headings ?? 100 }; const [v, setV] = useState(was); const sv = useSaver('brand', onSaved);
  const same = v.words === was.words && v.headings === was.headings; const pick = (k: 'words' | 'headings', l: [number, string][]) => <Seg value={String(v[k])} set={(x) => edit && setV({ ...v, [k]: Number(x) })} options={l.map(([n, t]) => [String(n), t] as [string, ReactNode])} />;
  return (
    <div className="brand-layout">
      <div className="panel">
        <h2>Text size</h2>
        <p className="small muted" style={{ marginTop: -6 }}>For the whole website and every agent store. This dashboard keeps its own size.</p>
        <div className="tx-row"><b>All text</b>{pick('words', [[90, 'Small'], [100, 'Normal'], [110, 'Big'], [120, 'Very big']])}</div>
        <div className="tx-row"><b>Headings</b>{pick('headings', [[85, 'Small'], [100, 'Normal'], [115, 'Big'], [130, 'Very big']])}</div>
        <p className="small muted">A visitor who chose a size on his own phone keeps the one he chose.</p>
        {sv.note}
        {edit && <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}><button className="btn btn-dark" disabled={sv.busy || same} onClick={() => sv.save({ ...brand, text: v })}>{sv.busy ? <Spinner /> : 'Save text size'}</button>{(v.words !== 100 || v.headings !== 100) && <button className="btn btn-light" onClick={() => setV({ words: 100, headings: 100 })}>Back to normal</button>}</div>}
        <h2 style={{ marginTop: 22 }}>Change the words</h2>
        <p className="small muted" style={{ marginTop: -6 }}>Write your own headline, welcome line, banner and moving words, or edit About, FAQs, Terms and the other pages.</p>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}><button className="btn btn-light btn-sm" onClick={() => go('home')}>Home page words</button><button className="btn btn-light btn-sm" onClick={() => go('pages')}>Page words</button></div>
      </div>
      <div className="panel brand-preview"><h2>Preview</h2>
        <div style={{ overflow: 'hidden' }}><div className="tx-demo" style={{ zoom: v.words / 100 }}><h1 style={{ zoom: v.headings / 100 }}>Buy cheap data</h1><p>Choose your network, enter the number and pay with Mobile Money.</p><h3 style={{ zoom: v.headings / 100 }}>My orders</h3><p className="small">MTN 1GB to 024 000 0000. Delivered.</p><span className="btn btn-yellow">Buy data bundle</span></div></div>
      </div>
    </div>
  );
}
function HomeEditor({ initial, edit, onSaved }: { initial: any; edit: boolean; onSaved: () => void }) {
  const [v, setV] = useState(initial);
  const [up, setUp] = useState<string | null>(null);
  const sv = useSaver('homepage', onSaved);
  const b = v.banner;
  const setB = (p: any) => setV({ ...v, banner: { ...b, ...p } });
  return (
    <div className="brand-layout">
      <div className="panel">
        <h2>Top of the home page</h2>
        <Field label="Small line above the headline" error={fieldErr(sv.err, 'kicker')}><Input disabled={!edit} value={v.kicker} maxLength={60} onChange={(e) => setV({ ...v, kicker: e.target.value })} /></Field>
        <Field label="Headline" hint="Up to 80 characters. Sentence case reads best." error={fieldErr(sv.err, 'headline')}><Input disabled={!edit} value={v.headline} maxLength={80} onChange={(e) => setV({ ...v, headline: e.target.value })} /></Field>
        <Field label="Text under the headline" error={fieldErr(sv.err, 'lead')}><Textarea disabled={!edit} value={v.lead} maxLength={240} onChange={(e) => setV({ ...v, lead: e.target.value })} /></Field>
        <h2 style={{ marginTop: 18 }}>Banner</h2>
        <Switch label="Show a banner under the buy box" on={b.enabled} set={(x) => setB({ enabled: x })} disabled={!edit} />
        {b.enabled && (
          <>
            <Field label="Banner title" error={fieldErr(sv.err, 'banner.title')}><Input disabled={!edit} value={b.title} maxLength={70} onChange={(e) => setB({ title: e.target.value })} placeholder="e.g. Free 1GB this weekend" /></Field>
            <Field label="Banner text"><Textarea disabled={!edit} value={b.text} maxLength={200} onChange={(e) => setB({ text: e.target.value })} /></Field>
            <div className="grid-2" style={{ gap: 12 }}>
              <Field label="Button text"><Input disabled={!edit} value={b.cta_label} maxLength={30} onChange={(e) => setB({ cta_label: e.target.value })} placeholder="Buy now" /></Field>
              <Field label="Button goes to" hint="/data-bundles or https://…" error={fieldErr(sv.err, 'banner.cta_url')}><Input disabled={!edit} value={b.cta_url} maxLength={200} onChange={(e) => setB({ cta_url: e.target.value })} placeholder="/data-bundles" /></Field>
            </div>
            <div className="logo-row">
              <div className="logo-box wide">{b.image_asset_id ? <img src={`/api/public/media/${b.image_asset_id}`} alt="Banner" /> : <span className="tiny muted">No image</span>}</div>
              <div><label className="btn btn-light btn-sm"><input type="file" accept="image/png,image/jpeg,image/webp" hidden disabled={!edit} onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; setUp('Uploading…'); try { const r = await upload(f, 'banner'); setB({ image_asset_id: r.id }); setUp(null); } catch (x) { setUp(errMsg(x)); } }} />Upload image</label>
                {b.image_asset_id && edit && <button className="btn btn-ghost btn-sm" onClick={() => setB({ image_asset_id: null })}>Remove</button>}
                <div className="tiny muted" style={{ marginTop: 6 }}>{up || 'Optional. A real photo or flyer works best.'}</div></div>
            </div>
          </>
        )}
        <h2 style={{ marginTop: 18 }}>Welcome line</h2>
        <p className="small muted" style={{ marginTop: -6 }}>A line at the top of the site. Write anything, and pick your own colours and style.</p>
        {(() => { const w = v.welcome ?? { enabled: false, text: '', bg: '#FFC800', color: '#101114', font: 'bold' }; const setW = (p: any) => setV({ ...v, welcome: { ...w, ...p } }); return (<>
          <Switch label="Show the welcome line" on={w.enabled} set={(x) => setW({ enabled: x })} disabled={!edit} />
          {w.enabled && (<>
            <Field label="Your words" error={fieldErr(sv.err, 'welcome.text')}><Input disabled={!edit} value={w.text} maxLength={120} onChange={(e) => setW({ text: e.target.value })} placeholder="Welcome to Allah Is Great Data Solution" /></Field>
            <div className="grid-2" style={{ gap: 12 }}>
              <Field label="Background colour"><input type="color" disabled={!edit} value={w.bg} onChange={(e) => setW({ bg: e.target.value })} style={{ width: '100%', height: 40 }} /></Field>
              <Field label="Writing colour"><input type="color" disabled={!edit} value={w.color} onChange={(e) => setW({ color: e.target.value })} style={{ width: '100%', height: 40 }} /></Field>
            </div>
            <Field label="Writing style"><select className="input" disabled={!edit} value={w.font} onChange={(e) => setW({ font: e.target.value })}>
              <option value="normal">Normal</option><option value="bold">Bold</option><option value="serif">Elegant</option><option value="script">Handwriting</option><option value="round">Round and bold</option></select></Field>
            <div className="welcome-strip" style={{ ...welcomeStyle(w), borderRadius: 10, marginBottom: 10 }}>{w.text || 'Your words show here'}</div>
          </>)}
        </>); })()}
        <h2 style={{ marginTop: 18 }}>Welcome photos</h2>
        <p className="small muted" style={{ marginTop: -6 }}>The photos that change on the welcome card of the dashboard and on every store. Add your own (up to 12). Remove them all to go back to the standard photos. Then press Save home page.</p>
        <Switch label="Show the welcome photos" on={!v.hero_photos_off} set={(x) => setV({ ...v, hero_photos_off: !x })} disabled={!edit} />
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginBottom: 10 }}>
          {(v.hero_photos ?? []).map((f: any, i: number) => (
            <div key={i} style={{ width: 110 }}>
              <img src={`/api/public/media/${f.image_asset_id}`} alt={`Welcome photo ${i + 1}`} style={{ width: 110, height: 110, objectFit: 'cover', borderRadius: 12, display: 'block' }} />
              {edit && <button className="btn btn-ghost btn-sm" style={{ width: '100%', marginTop: 4 }} onClick={() => setV({ ...v, hero_photos: v.hero_photos.filter((_: any, j: number) => j !== i) })}>Delete</button>}
            </div>
          ))}
        </div>
        {edit && (v.hero_photos ?? []).length < 12 && (
          <label className="btn btn-light btn-sm"><input type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (!f) return; setUp('Uploading…'); try { const r = await upload(f, 'banner'); setV((cur: any) => ({ ...cur, hero_photos: [...(cur.hero_photos ?? []), { image_asset_id: r.id }] })); setUp(null); } catch (x) { setUp(errMsg(x)); } }} />Add a photo</label>
        )}
        <div className="tiny muted" style={{ margin: '6px 0 12px' }}>Photos with a person on the left or in the middle look best.</div>
        <h2 style={{ marginTop: 18 }}>Pictures and flyers</h2>
        <p className="small muted" style={{ marginTop: -6 }}>Add as many pictures as you like (up to 12). They slide on the home page and on every dashboard. Remove any time, then press Save home page.</p>
        {(v.flyers ?? []).map((f: any, i: number) => (
          <div key={i} className="logo-row" style={{ alignItems: 'center' }}>
            <div className="logo-box wide"><img src={`/api/public/media/${f.image_asset_id}`} alt={`Flyer ${i + 1}`} /></div>
            <div style={{ flex: 1 }}>
              <Field label="When tapped, go to (optional)" hint="/data-bundles or https://…"><Input disabled={!edit} value={f.link} maxLength={200} onChange={(e) => setV({ ...v, flyers: v.flyers.map((x: any, j: number) => (j === i ? { ...x, link: e.target.value } : x)) })} placeholder="/data-bundles" /></Field>
              {edit && <button className="btn btn-ghost btn-sm" onClick={() => setV({ ...v, flyers: v.flyers.filter((_: any, j: number) => j !== i) })}>Delete picture</button>}
            </div>
          </div>
        ))}
        {edit && (v.flyers ?? []).length < 12 && (
          <label className="btn btn-light btn-sm"><input type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (!f) return; setUp('Uploading…'); try { const r = await upload(f, 'banner'); setV((cur: any) => ({ ...cur, flyers: [...(cur.flyers ?? []), { image_asset_id: r.id, link: '' }] })); setUp(null); } catch (x) { setUp(errMsg(x)); } }} />Add a picture</label>
        )}
        <div className="tiny muted" style={{ margin: '6px 0 12px' }}>{up || 'Wide pictures (about 1200 x 500) look best.'}</div>
        {sv.note}
        {edit && <button className="btn btn-dark" disabled={sv.busy} onClick={() => sv.save({ ...v, flyers: v.flyers ?? [], hero_photos: v.hero_photos ?? [], hero_photos_off: !!v.hero_photos_off, welcome: v.welcome?.enabled || v.welcome?.text ? v.welcome : undefined })}>{sv.busy ? <Spinner /> : 'Save home page'}</button>}
      </div>
      <div className="panel brand-preview">
        <h2>Preview</h2>
        <div className="pv-hero real"><span className="pv-kicker">{v.kicker}</span><b>{v.headline}</b><span className="pv-lead">{v.lead}</span></div>
        {b.enabled && <div className="home-banner pv"><div className="home-banner-text"><b>{b.title || 'Banner title'}</b>{b.text && <span>{b.text}</span>}</div>{b.cta_label && <span className="btn btn-yellow btn-sm">{b.cta_label}</span>}</div>}
      </div>
    </div>
  );
}
function MarqueeEditor({ initial, edit, onSaved }: { initial: any; edit: boolean; onSaved: () => void }) {
  const [v, setV] = useState<{ enabled: boolean; live_facts: boolean; items: string[] }>(initial);
  const sv = useSaver('marquee', onSaved);
  const setItem = (i: number, t: string) => setV({ ...v, items: v.items.map((x, j) => (j === i ? t : x)) });
  const move = (i: number, d: number) => { const it = [...v.items]; const j = i + d; if (j < 0 || j >= it.length) return; [it[i], it[j]] = [it[j], it[i]]; setV({ ...v, items: it }); };
  const tooLong = v.items.some((t) => t.trim().length > 60 || t.trim().length < 2);
  return (
    <div className="panel" style={{ marginTop: 16, maxWidth: 760 }}>
      <h2>Moving words</h2>
      <p className="small muted" style={{ marginTop: -6 }}>The strip that scrolls under the buy box on the home page, under the wallet on the dashboard, and on every agent and sub-agent store.</p>
      <Switch label="Show the moving words" on={v.enabled} set={(x) => setV({ ...v, enabled: x })} disabled={!edit} />
      <Switch label="Add live delivery times when there are real recent deliveries" on={v.live_facts} set={(x) => setV({ ...v, live_facts: x })} disabled={!edit} />
      <div className="mq-edit">
        {v.items.map((t, i) => (
          <div key={i} className="mq-edit-row">
            <span className="mq-edit-n">{i + 1}</span>
            <Input disabled={!edit} value={t} maxLength={60} onChange={(e) => setItem(i, e.target.value)} aria-label={`Line ${i + 1}`} />
            <span className={`tiny ${t.trim().length > 60 ? 'danger-text' : 'muted'} nowrap`}>{t.trim().length}/60</span>
            {edit && <div className="mq-edit-btns">
              <button type="button" className="btn btn-ghost btn-sm" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move line ${i + 1} up`}>Up</button>
              <button type="button" className="btn btn-ghost btn-sm" disabled={i === v.items.length - 1} onClick={() => move(i, 1)} aria-label={`Move line ${i + 1} down`}>Down</button>
              <button type="button" className="btn btn-ghost btn-sm danger-text" disabled={v.items.length <= 1} onClick={() => setV({ ...v, items: v.items.filter((_, j) => j !== i) })}>Remove</button>
            </div>}
          </div>
        ))}
      </div>
      {edit && v.items.length < 10 && <button type="button" className="btn btn-light btn-sm" onClick={() => setV({ ...v, items: [...v.items, ''] })}>Add a line</button>}
      <p className="tiny muted">Up to 10 lines, 60 characters each. Short, plain sentences read best while moving.</p>
      {sv.note}
      {edit && <button className="btn btn-dark" disabled={sv.busy || tooLong} onClick={() => sv.save({ ...v, items: v.items.map((t) => t.trim()) })}>{sv.busy ? <Spinner /> : 'Save moving words'}</button>}
    </div>
  );
}

function PagesEditor({ initial, edit, onSaved }: { initial: any; edit: boolean; onSaved: () => void }) {
  const [v, setV] = useState(initial);
  const [key, setKey] = useState('about');
  const sv = useSaver('pages', onSaved);
  const cur = v[key] ?? '';
  const meta = PAGES.find((p) => p[0] === key)!;
  return (
    <div className="brand-layout">
      <div className="panel">
        <h2>Pages</h2>
        <Field label="Page"><Select value={key} onChange={(e) => setKey(e.target.value)}>{PAGES.map(([k, l]) => <option key={k} value={k}>{l}{v[k] ? ' (your text)' : ' (standard text)'}</option>)}</Select></Field>
        <Field label="Text" hint="Leave empty to keep the standard page. Start a line with ## for a heading and - for a list. **bold** works too."><Textarea disabled={!edit} value={cur} maxLength={20000} onChange={(e) => setV({ ...v, [key]: e.target.value || null })} style={{ minHeight: 320, fontFamily: 'var(--font)' }} placeholder={'## Who we are\nAIG Data Solution sells MTN, AirtelTigo and Telecel bundles…'} /></Field>
        <div className="row between"><span className="tiny muted">{cur.length.toLocaleString()} / 20,000</span><Link to={meta[2]} className="link small">Open {meta[1].toLowerCase()}</Link></div>
        {sv.note}
        {edit && <button className="btn btn-dark" style={{ marginTop: 10 }} disabled={sv.busy} onClick={() => sv.save(v)}>{sv.busy ? <Spinner /> : 'Save pages'}</button>}
      </div>
      <div className="panel brand-preview"><h2>Preview</h2>{cur ? <div className="prose"><RichText text={cur} /></div> : <p className="muted small">This page shows the standard text.</p>}</div>
    </div>
  );
}
function ContactEditor({ initial, edit, onSaved }: { initial: any; edit: boolean; onSaved: () => void }) {
  const [v, setV] = useState({ ...initial, payment_numbers: initial.payment_numbers ?? [] });
  const sv = useSaver('business', onSaved);
  const nums: any[] = v.payment_numbers;
  const setN = (i: number, p: any) => setV({ ...v, payment_numbers: nums.map((n, j) => (j === i ? { ...n, ...p } : n)) });
  return (
    <div className="panel" style={{ maxWidth: 760 }}>
      <h2>Business details</h2>
      <div className="grid-2" style={{ gap: 12 }}>
        <Field label="Business name" error={fieldErr(sv.err, 'name')}><Input disabled={!edit} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></Field>
        <Field label="Tagline" error={fieldErr(sv.err, 'tagline')}><Input disabled={!edit} value={v.tagline} onChange={(e) => setV({ ...v, tagline: e.target.value })} /></Field>
        <Field label="Support phone" error={fieldErr(sv.err, 'support_phone')}><Input disabled={!edit} value={v.support_phone ?? ''} onChange={(e) => setV({ ...v, support_phone: e.target.value || null })} /></Field>
        <Field label="WhatsApp number" hint="Digits, e.g. 233241234567" error={fieldErr(sv.err, 'whatsapp_number')}><Input disabled={!edit} value={v.whatsapp_number ?? ''} onChange={(e) => setV({ ...v, whatsapp_number: e.target.value || null })} /></Field>
        <Field label="Support email" error={fieldErr(sv.err, 'support_email')}><Input disabled={!edit} value={v.support_email ?? ''} onChange={(e) => setV({ ...v, support_email: e.target.value || null })} /></Field>
        <Field label="Address"><Input disabled={!edit} value={v.address ?? ''} onChange={(e) => setV({ ...v, address: e.target.value || null })} /></Field>
      </div>
      <h2 style={{ marginTop: 14 }}>Payment numbers</h2>
      <p className="small muted" style={{ marginTop: -6 }}>Mobile Money numbers shown on the contact page, e.g. for agents paying in. Up to 4.</p>
      {nums.map((n, i) => (
        <div key={i} className="paynum-row">
          <Input disabled={!edit} aria-label="Label" placeholder="MTN MoMo" value={n.label} onChange={(e) => setN(i, { label: e.target.value })} />
          <Input disabled={!edit} aria-label="Number" placeholder="0244123456" inputMode="tel" value={n.number} onChange={(e) => setN(i, { number: e.target.value })} />
          <Input disabled={!edit} aria-label="Account name" placeholder="Account name" value={n.name} onChange={(e) => setN(i, { name: e.target.value })} />
          {edit && <button className="btn btn-ghost btn-sm" onClick={() => setV({ ...v, payment_numbers: nums.filter((_, j) => j !== i) })}>Remove</button>}
        </div>
      ))}
      {edit && nums.length < 4 && <button className="btn btn-light btn-sm" onClick={() => setV({ ...v, payment_numbers: [...nums, { label: '', number: '', name: '' }] })}>Add a payment number</button>}
      {sv.note}
      {edit && <div style={{ marginTop: 14 }}><button className="btn btn-dark" disabled={sv.busy} onClick={() => sv.save(v)}>{sv.busy ? <Spinner /> : 'Save contacts'}</button></div>}
    </div>
  );
}

// =====================================================================================
// Two-step verification
// =====================================================================================
export { TwoStepSetup, BackupCodes } from '../components/TwoStep';
import { TwoStepSetup, BackupCodes } from '../components/TwoStep';
function GuardPanel() {
  const { data } = useLoad<any>('/api/admin/security/events');
  if (!data) return null;
  return (
    <Panel title="Website guard" action={<StatusPill status={data.attackersNow ? 'warn' : 'success'} label={data.attackersNow ? `${data.attackersNow} blocked now` : 'All quiet'} />}>
      <p className="small" style={{ marginTop: 0 }}>The website watches every visit. Hacking tools, scans for hidden pages, injection tries and password guessing are blocked automatically, and the person sees a strong warning. You get a phone alert each time. Blocks last a few hours up to a day and then lift by themselves.</p>
      <div className="grid-3" style={{ marginBottom: 12 }}>
        <div className="stat"><div className="stat-v">{data.blockedNow}</div><div className="stat-l">Blocked right now</div></div>
        <div className="stat"><div className="stat-v">{data.attackersNow}</div><div className="stat-l">Of them, attackers</div></div>
        <div className="stat"><div className="stat-v">{data.weekCount}</div><div className="stat-l">Blocks this week</div></div>
      </div>
      {data.events.length === 0 ? <p className="small muted" style={{ margin: 0 }}>Nothing suspicious so far.</p> : (
        <div className="table-wrap"><table className="table"><thead><tr><th>When</th><th>Type</th><th>What happened</th><th>Address</th></tr></thead>
          <tbody>{data.events.map((e: any) => <tr key={e.id}><td className="nowrap small">{dateTime(e.created_at)}</td><td>{e.kind === 'attack' ? <StatusPill status="failed" label="Attack" /> : <StatusPill status="warn" label="Too fast" />}</td><td className="small">{e.reason} · blocked {e.hours}h</td><td className="mono tiny">{e.ip}</td></tr>)}</tbody></table></div>
      )}
    </Panel>
  );
}

export function SecurityPage() {
  usePageTitle('Security');
  const { user } = useApp();
  const { data, error, reload } = useLoad<any>('/api/admin/security');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [form, setForm] = useState<'none' | 'regen' | 'off'>('none');
  const [code, setCode] = useState(''); const [pw, setPw] = useState('');
  const [err, setErr] = useState<unknown>(null); const [busy, setBusy] = useState(false);
  if (error) return <Alert>{error}</Alert>;
  if (!data) return <Loading />;
  const act = async (fn: () => Promise<void>) => { setBusy(true); setErr(null); try { await fn(); setForm('none'); setCode(''); setPw(''); reload(); } catch (e) { setErr(e); } finally { setBusy(false); } };
  return (
    <>
      <div className="admin-head"><h1>Security</h1></div>
      <GuardPanel />
      <Panel title="Two-step verification" action={<StatusPill status={data.me.enabled ? 'success' : 'warn'} label={data.me.enabled ? 'On' : 'Off'} />}>
        {data.me.enabled ? (
          <>
            <p className="small" style={{ marginTop: 0 }}>Signing in needs your password and a code from your authenticator app. Turned on {dateOnly(data.me.enabledAt)}. Backup codes left: <b>{data.me.backupCodesLeft}</b>.</p>
            {codes && <BackupCodes codes={codes} />}
            {form === 'none' && <div className="row"><button className="btn btn-light btn-sm" onClick={() => setForm('regen')}>New backup codes</button>{!data.me.enforced && <button className="btn btn-ghost btn-sm danger-text" onClick={() => setForm('off')}>Turn off</button>}</div>}
            {form !== 'none' && (
              <div className="inline-form">
                {form === 'off' && <Field label="Password"><Input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" /></Field>}
                <Field label="Code from your app"><Input inputMode="numeric" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="one-time-code" /></Field>
                {err ? <div style={{ marginBottom: 10 }}><Alert>{errMsg(err)}</Alert></div> : null}
                <div className="row"><button className="btn btn-ghost btn-sm" onClick={() => setForm('none')}>Back</button>
                  <button className={`btn btn-sm ${form === 'off' ? 'btn-danger' : 'btn-dark'}`} disabled={busy || code.length < 6} onClick={() => act(async () => { if (form === 'regen') { const r = await post('/api/admin/security/2fa/backup-codes', { code }); setCodes(r.backupCodes); } else await post('/api/admin/security/2fa/disable', { password: pw, code }); })}>{busy ? <Spinner /> : form === 'regen' ? 'Make new codes' : 'Turn off two-step'}</button></div>
              </div>
            )}
          </>
        ) : <TwoStepSetup onDone={reload} />}
      </Panel>
      {user?.role === 'owner' && (
        <Panel title="Team rule">
          <Switch label="Require two-step verification for owners and admins" on={data.requireStaff2fa} set={(on) => act(async () => { await put('/api/admin/security/require', { require_staff_2fa: on }); })} />
          <p className="small muted" style={{ marginTop: -4 }}>When on, an owner or admin without it can only open the setup screen until they turn it on. Turn yours on first.</p>
          {err && form === 'none' ? <div style={{ marginBottom: 10 }}><Alert>{errMsg(err)}</Alert></div> : null}
          <div className="table-wrap"><table className="table"><thead><tr><th>Team member</th><th>Role</th><th>Two-step</th></tr></thead>
            <tbody>{data.team.map((t: any) => <tr key={t.id}><td>{t.full_name}</td><td className="small" style={{ textTransform: 'capitalize' }}>{t.role}</td><td><StatusPill status={t.two_step ? 'success' : 'neutral'} label={t.two_step ? 'On' : 'Off'} /></td></tr>)}</tbody></table></div>
        </Panel>
      )}
      <Panel title="Dashboard address">
        <p className="small" style={{ margin: 0 }}>The dashboard is not linked from the public website. Bookmark this page's address. Visitors who try /admin see "page not found"; signed-in team members are sent here.</p>
      </Panel>
    </>
  );
}

function PriceListModal({ s, onClose }: { s: any; onClose: () => void }) {
  const { data, error } = useLoad<any>(`/api/admin/suppliers/${s.id}/prices`);
  const net: Record<string, string> = { MTN: 'MTN', AT: 'AirtelTigo', TELECEL: 'Telecel' };
  return (
    <Modal title={`${s.name}: price list`} onClose={onClose}>
      {error && <Alert>{error}</Alert>}
      {!data && !error ? <Loading /> : data && (
        <>
          {!data.ok && <Alert kind="warn">{data.message}</Alert>}
          {data.items.length > 0 && <div className="table-wrap"><table className="table">
            <thead><tr><th>Bundle</th><th className="num">Cost</th><th className="num">Retail</th><th className="num">Margin</th></tr></thead>
            <tbody>{data.items.map((i: any, k: number) => (
              <tr key={k}><td><b>{i.label}</b><div className="tiny muted">{net[i.network] || i.network}</div></td><td className="num">{ghs(i.costMinor)}</td><td className="num">{i.retailMinor !== null ? ghs(i.retailMinor) : '—'}</td><td className="num" style={{ color: i.marginMinor !== null && i.marginMinor < 0 ? 'var(--danger)' : undefined }}>{i.marginMinor !== null ? ghs(i.marginMinor) : '—'}</td></tr>
            ))}</tbody>
          </table></div>}
          <p className="tiny muted" style={{ marginBottom: 0 }}>Cost is what they charge you. To change a retail price, go to <Link to="/admin/products" className="link" onClick={onClose}>Products</Link>. Nothing here orders or spends anything. A red margin means you would lose money on that bundle at the current retail price.</p>
        </>
      )}
    </Modal>
  );
}

// =====================================================================================
// Send from a supplier (the owner orders by hand; the cost comes out of the supplier's own wallet)
// =====================================================================================
export function SendFromSupplierPage() {
  usePageTitle('Send from a supplier');
  const { data, error } = useLoad<any>('/api/admin/send-options');
  const [from] = useState<any>(() => { try { const x = JSON.parse(sessionStorage.getItem('aig_send') || 'null'); sessionStorage.removeItem('aig_send'); return x; } catch { return null; } });
  const [supplier, setSupplier] = useState(from?.supplier ? String(from.supplier) : '');
  const [net, setNet] = useState('MTN');
  const [product, setProduct] = useState('');
  const [phones, setPhones] = useState(() => (from?.phones ?? []).join('\n'));
  const [note, setNote] = useState('');
  const [key, setKey] = useState(() => `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`);
  const [busy, setBusy] = useState(false);
  const [prev, setPrev] = useState<any>(null);
  const [res, setRes] = useState<any>(null);
  const [err, setErr] = useState('');
  useEffect(() => { if (data && !supplier && data.suppliers[0]) setSupplier(String(data.suppliers[0].id)); }, [data, supplier]);
  if (error) return <Alert>{error}</Alert>;
  if (!data) return <Loading />;
  // MTN Express has its own line in the network list, so it is easy to find and never mixed up with the normal bundles.
  const prods = data.products.filter((p: any) => (net === 'EXPRESS' ? p.express : net === 'INSTANT' ? p.instant : p.network === net && !p.express && !p.instant));
  const hub = data.suppliers.find((s: any) => s.express); const inst = data.suppliers.find((s: any) => s.instant);
  const list = phones.split(/[\s,;]+/).filter(Boolean) as string[];
  const body = (confirm: boolean) => ({ supplier_id: Number(supplier), product_id: Number(product), phones: list, batch_key: key, note: note || null, confirm });
  const check = async () => { setBusy(true); setErr(''); setRes(null); try { setPrev(await post<any>('/api/admin/send-from-supplier', body(false))); } catch (e) { setErr(errMsg(e)); setPrev(null); } finally { setBusy(false); } };
  const send = async () => { setBusy(true); setErr(''); try { setRes(await post<any>('/api/admin/send-from-supplier', body(true))); setPrev(null); setPhones(''); setNote(''); setKey(`b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); } };
  const sup = data.suppliers.find((s: any) => String(s.id) === supplier);
  return (
    <>
      <div className="admin-head"><h1>Send from a supplier</h1></div>
      <p className="muted small" style={{ marginTop: -6 }}>Place an order yourself through any connected supplier, like ordering for someone. The cost comes out of the money you already deposited with that supplier. No customer payment is taken, and these do not count as sales in your reports.</p>
      {!data.suppliers.length ? <Alert>No supplier API is connected yet. Connect one under Suppliers & routing first.</Alert> : (
        <Panel title="New order">
          <div className="route-grid">
            <Field label="Send through"><Select value={supplier} onChange={(e) => { setSupplier(e.target.value); setPrev(null); }}>{data.suppliers.map((s: any) => <option key={s.id} value={s.id}>{s.name}{s.isEnabled ? '' : ' (not switched on for customers)'}{s.balanceMinor !== null ? ` · balance ${ghs(s.balanceMinor)}` : ''}</option>)}</Select></Field>
            <Field label="Network"><Select value={net} onChange={(e) => { setNet(e.target.value); setProduct(''); setPrev(null); if (e.target.value === 'EXPRESS' && hub) setSupplier(String(hub.id)); if (e.target.value === 'INSTANT' && inst) setSupplier(String(inst.id)); }}>{NETS.map(([c, l]) => <option key={c} value={c}>{l}</option>)}{hub && data.products.some((p: any) => p.express) && <option value="EXPRESS">MTN Express</option>}{inst && data.products.some((p: any) => p.instant) && <option value="INSTANT">MTN Instant</option>}</Select></Field>
            <Field label="Bundle"><Select value={product} onChange={(e) => { setProduct(e.target.value); setPrev(null); }}><option value="">Choose a bundle</option>{prods.map((p: any) => <option key={p.id} value={p.id}>{p.name}{p.costMinor !== null ? ` · cost ${ghs(p.costMinor)}` : ''}</option>)}</Select></Field>
          </div>
          <Field label="Phone numbers" hint="One or many. Put each on a new line, or separate with spaces or commas. Up to 30."><Textarea value={phones} onChange={(e) => { setPhones(e.target.value); setPrev(null); }} style={{ minHeight: 120 }} placeholder={'0241234567\n0551234567'} /></Field>
          <Field label="Note (optional)"><Input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} placeholder="Optional, for your own record" /></Field>
          {err && <div style={{ margin: '8px 0' }}><Alert>{err}</Alert></div>}
          {!prev && <button className="btn btn-dark" disabled={busy || !supplier || !product || !list.length} onClick={check}>{busy ? <Spinner /> : 'Check and review'}</button>}
          {prev && (
            <div style={{ marginTop: 12 }}>
              <Alert kind={prev.lowBalance ? 'error' : 'info'}>
                Send <b>{prev.product}</b> to <b>{prev.phones.length}</b> number{prev.phones.length === 1 ? '' : 's'} through <b>{prev.supplier}</b>.
                {prev.totalCostMinor !== null ? <> Cost about <b>{ghs(prev.totalCostMinor)}</b> from its wallet{prev.balanceMinor !== null ? <> (balance {ghs(prev.balanceMinor)})</> : null}.</> : <> Cost price is not set for this bundle.</>}
                {prev.lowBalance ? <> The balance is too low. Top up at {prev.supplier} first.</> : null}
                {sup && !sup.isEnabled ? <> This supplier is not switched on for customers; this works only for orders you place here.</> : null}
              </Alert>
              <p className="muted small" style={{ margin: '8px 0' }}>{prev.phones.join(', ')}</p>
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="btn btn-dark" disabled={busy || prev.lowBalance} onClick={send}>{busy ? <Spinner /> : `Yes, send ${prev.phones.length}`}</button>
                <button className="btn btn-light" disabled={busy} onClick={() => setPrev(null)}>Change</button>
              </div>
            </div>
          )}
        </Panel>
      )}
      {data.recent?.length > 0 && (
        <Panel title="Recent tests: sent time and delivered time">
          <div style={{ overflowX: 'auto' }}>
            <table className="table">
              <thead><tr><th>Supplier</th><th>Bundle</th><th>Number</th><th>Sent</th><th>Delivered</th><th>Took</th></tr></thead>
              <tbody>{data.recent.map((o: any) => {
                const t = (d: string | null) => d ? new Date(d).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : null;
                return (
                  <tr key={o.reference}>
                    <td>{o.supplier || '-'}</td><td>{o.product || '-'}</td><td>{o.phone}</td><td>{t(o.sentAt)}</td>
                    <td>{t(o.deliveredAt) || <span className="muted">{o.status === 'successful' ? '-' : 'Waiting'}</span>}</td>
                    <td><b>{o.minutes !== null ? `${o.minutes} min` : '-'}</b></td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
          <p className="muted small" style={{ marginBottom: 0 }}>Your own tests only. They do not show on the public Delivery tracker, which counts real customer orders.</p>
        </Panel>
      )}
      {res && (
        <Panel title={`Result: ${res.ok} sent${res.failed ? `, ${res.failed} not sent` : ''}`}>
          <div style={{ display: 'grid', gap: 10 }}>{res.results.map((r: any) => (
            <div key={r.phone} className="card-soft" style={{ margin: 0 }}><div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 8 }}><b className="mono">{r.phone}</b>{r.reference ? <Link to={`/admin/orders/${r.reference}`}>{r.reference}</Link> : null}</div><p className="small" style={{ margin: '6px 0 0', overflowWrap: 'anywhere' }}>{r.ok ? 'OK' : 'Failed'}: {/not eligible to buy MTN Instant/i.test(r.message) ? 'MTN does not allow this number to buy MTN Instant. Nothing was charged. Use a normal MTN bundle for this number.' : r.message}</p></div>
          ))}</div>
          <p className="muted small">Pending ones update by themselves. Open an order to see its progress.</p>
        </Panel>
      )}
    </>
  );
}

/** MTN Instant in the supplier list. Only one supplier sells it, so it is always that one and cannot be sent wrongly to another. */
function InstantSupplier() {
  const { data } = useLoad<any>('/api/admin/express?line=instant'); const s = data?.supplier; if (!data?.products?.length || !s) return null;
  return <Field label="MTN Instant" hint={!s.isOn ? `${s.name} is switched off, so MTN Instant is hidden from customers. Switch it on below.` : data.on ? `Every MTN Instant order goes to ${s.name}. No other supplier has it.` : `Ready. Switch MTN Instant on in Products to sell it. Every order goes to ${s.name}.`}><Select disabled value="1" onChange={() => {}}><option value="1">{s.name}</option></Select></Field>;
}
