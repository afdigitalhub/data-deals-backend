// Admin → Services: switch Result checkers and AFA on or off, set the markup, and handle every service order.
import { useState } from 'react';
import { post, put } from '../lib/api';
import { cedisToMinor, dateTime, ghs, minorToCedis } from '../lib/format';
import { usePageTitle } from '../lib/router';
import { Alert, Field, Input, Loading, Spinner, StatusPill, errMsg, MoneyInput } from '../components/ui';
import { Panel, useLoad } from './common';
import { ServicePill } from '../pages/services';

function Switch({ checked, onChange, label }: { checked: boolean; onChange: (on: boolean) => void; label: string }) {
  return (
    <label className="switch-row">
      <span className="switch-label">{label}</span>
      <span className={`switch ${checked ? 'on' : ''}`}>
        <input type="checkbox" role="switch" checked={checked} aria-checked={checked} onChange={(e) => onChange(e.target.checked)} />
        <span className="switch-track" aria-hidden="true"><span className="switch-knob" /></span>
        <span className="switch-state" aria-hidden="true">{checked ? 'On' : 'Off'}</span>
      </span>
    </label>
  );
}
export function ServicesAdminPage() {
  usePageTitle('Services');
  const { data, error, reload } = useLoad<any>('/api/admin/services');
  const [v, setV] = useState<any>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  if (error) return <Alert>{error}</Alert>;
  if (!data) return <Loading />;
  const s = v ?? data.settings;
  const run = async (key: string, fn: () => Promise<unknown>, ok: string) => { setBusy(key); setMsg(null); try { await fn(); setMsg({ ok: true, text: ok }); reload(); } catch (e) { setMsg({ ok: false, text: errMsg(e) }); } finally { setBusy(null); } };
  const cat = data.catalog;
  return (
    <>
      <div className="admin-head"><h1>Services</h1></div>
      <p className="muted small" style={{ marginTop: -6 }}>Result checkers, AFA registration and bill payments. Customers pay from their wallet. Pick the supplier for each in Suppliers & routing.</p>
      {msg && <div style={{ margin: '0 0 12px' }}><Alert kind={msg.ok ? 'success' : 'error'}>{msg.text}</Alert></div>}
      <Panel title="Switches and prices">
        <div className="grid-2">
          <div>
            <Switch checked={s.checker_enabled} onChange={(on) => setV({ ...s, checker_enabled: on })} label="Result checkers are on" />
            <Field label="Your profit on each checker (GHS)" hint="Added on top of the supplier price"><MoneyInput inputMode="decimal" minor={s.checker_markup_minor} onMinor={(m) => setV({ ...s, checker_markup_minor: m })} /></Field>
            <div className="tiny muted">{cat.checker.available ? `On sale: ${cat.checker.items.map((i: any) => `${i.name} ${ghs(i.priceMinor)} (cost ${ghs(i.costMinor)})`).join(', ')}` : `Not on sale: ${cat.checker.reason}`}</div>
          </div>
          <div>
            <Switch checked={s.afa_enabled} onChange={(on) => setV({ ...s, afa_enabled: on })} label="AFA registration is on" />
            <Field label="Your profit on each registration (GHS)" hint="Added on top of the supplier price"><MoneyInput inputMode="decimal" minor={s.afa_markup_minor} onMinor={(m) => setV({ ...s, afa_markup_minor: m })} /></Field>
            <div className="tiny muted">{cat.afa.available ? `On sale at ${ghs(cat.afa.priceMinor)} (cost ${ghs(cat.afa.costMinor)})` : `Not on sale: ${cat.afa.reason}`}</div>
          </div>
        </div>
        <div style={{ marginTop: 12 }}>
          <Switch checked={s.bills_enabled !== false} onChange={(on) => setV({ ...s, bills_enabled: on })} label="Bill payments (ECG electricity, Ghana Water) are on" />
          <Field label="Your fee on each bill (GHS)" hint="Added on top of the amount the customer pays in"><MoneyInput inputMode="decimal" minor={s.bills_fee_minor ?? 100} onMinor={(m) => setV({ ...s, bills_fee_minor: m })} /></Field>
          <div className="tiny muted">{cat.bills?.electricity || cat.bills?.water ? `On sale: ${[cat.bills.electricity && 'ECG electricity', cat.bills.water && 'Ghana Water'].filter(Boolean).join(', ')}` : `Not on sale: ${cat.bills?.reason || ''}${cat.bills?.seen ? ` Data Sika's answer lists only: ${cat.bills.seen.join(', ') || 'nothing'}. ECG and Water are not switched on for this Data Sika account, so ask Data Sika support to enable them.` : ''}`}</div>
        </div>
        <div style={{ marginTop: 12 }}>
          <Switch checked={s.mashup_enabled !== false} onChange={(on) => setV({ ...s, mashup_enabled: on })} label="MTN MashUp is on" />
          <Field label="Your profit on each MashUp package (GHS)" hint="Added on top of the DataMart price. Needs DataMart switched on and MashUp enabled on your DataMart account."><MoneyInput inputMode="decimal" minor={s.mashup_markup_minor ?? 100} onMinor={(m) => setV({ ...s, mashup_markup_minor: m })} /></Field>
          <div className="tiny muted">{cat.mashup?.available ? `On sale: ${cat.mashup.items.length} packages` : `Not on sale: ${cat.mashup?.reason || ''}`}</div>
        </div>
        <button className="btn btn-dark" style={{ marginTop: 12 }} disabled={busy === 'save' || !v} onClick={() => run('save', () => put('/api/admin/services/settings', v), 'Saved. Customers see it now.')}>{busy === 'save' ? <Spinner /> : 'Save'}</button>
      </Panel>
      <Panel title="Orders">
        <p className="muted small" style={{ marginTop: 0 }}>AFA forms that were not paid stay here with the name and phone number. The Ghana Card number and date of birth are removed after 24 hours.</p>
        {data.orders.length === 0 ? <div className="small muted">No orders yet.</div> : data.orders.map((o: any) => (
          <div key={o.id} className="list-row" style={{ flexWrap: 'wrap', alignItems: 'flex-start' }}>
            <div style={{ flex: 1, minWidth: 220 }}>
              <div className="row" style={{ gap: 8 }}><b>{o.title}{o.quantity > 1 ? ` × ${o.quantity}` : ''}</b><ServicePill o={o} />{o.refunded && <StatusPill status="neutral" label="Refunded" />}</div>
              <div className="tiny muted">{o.reference} · {o.customer} · {ghs(o.priceMinor)}{o.costMinor !== null ? ` (cost ${ghs(o.costMinor)})` : ''} · {dateTime(o.createdAt)}</div>
              {o.kind === 'afa' && <div className="tiny">For {o.input?.phone} · {o.input?.full_name}</div>}
              {o.kind === 'mashup' && <div className="tiny">For {o.input?.phone} · package {o.input?.combo_cost}</div>}
              {(o.kind === 'electricity' || o.kind === 'water') && <div className="tiny">Meter {o.input?.meter} · {ghs(o.input?.amount_minor || 0)} + fee {ghs(o.input?.fee_minor || 0)} · {o.input?.phone}</div>}
              <div className="tiny muted">{o.supplier || '—'}{o.supplierReference ? ` · ref ${o.supplierReference}` : ''}{o.note ? ` · ${o.note}` : ''}</div>
            </div>
            {['sending', 'unverified'].includes(o.status) && (
              <div className="row" style={{ gap: 8 }}>
                <button className="btn btn-light btn-sm" disabled={!!busy} onClick={() => run(`c${o.id}`, () => post(`/api/admin/services/orders/${o.id}`, { action: 'check' }), 'Checked with the supplier.')}>Check with supplier</button>
                <button className="btn btn-light btn-sm" disabled={!!busy} onClick={() => { if (confirm('Refund this customer to their wallet?')) run(`r${o.id}`, () => post(`/api/admin/services/orders/${o.id}`, { action: 'refund' }), 'Refunded to the wallet.'); }}>Refund</button>
                {o.kind !== 'checker' && <button className="btn btn-light btn-sm" disabled={!!busy} onClick={() => { if (confirm('Mark as delivered?')) run(`d${o.id}`, () => post(`/api/admin/services/orders/${o.id}`, { action: 'delivered' }), 'Marked delivered.'); }}>Mark delivered</button>}
              </div>
            )}
          </div>
        ))}
      </Panel>
    </>
  );
}
