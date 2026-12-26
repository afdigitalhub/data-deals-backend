import { useEffect, useState, type ReactNode } from 'react';
import { del, post, put } from '../lib/api';
import { useApp } from '../lib/app-state';
import { cedisToMinor, dateTime, ghs, minorToCedis } from '../lib/format';
import { navigate, usePageTitle } from '../lib/router';
import { Alert, CopyButton, Field, Input, Loading, Select, Spinner, StatusPill, Textarea, errMsg, MoneyInput } from '../components/ui';
import { Pager, Panel, isoDay, useLoad } from './common';

export function PaymentsPage() {
  usePageTitle('Payments & refunds');
  const [tab, setTab] = useState<'payments' | 'deposits' | 'refunds' | 'webhooks' | 'reconciliation'>('payments');
  return (
    <>
      <div className="admin-head"><h1>Payments & refunds</h1>
        <div className="seg">{([['payments', 'Payments'], ['deposits', 'Wallet top-ups'], ['refunds', 'Refunds'], ['reconciliation', 'Reconciliation'], ['webhooks', 'Webhook log']] as const).map(([v, l]) => <button key={v} className={tab === v ? 'active' : ''} onClick={() => setTab(v)}>{l}</button>)}</div>
      </div>
      {tab === 'payments' && <PaymentsTab />}
      {tab === 'deposits' && <DepositsTab />}
      {tab === 'refunds' && <RefundsTab />}
      {tab === 'webhooks' && <WebhooksTab />}
      {tab === 'reconciliation' && <ReconTab />}
    </>
  );
}

function PaymentsTab() {
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  const [page, setPage] = useState(1);
  const { data, error } = useLoad<any>(`/api/admin/payments?page=${page}${status ? `&status=${status}` : ''}${term ? `&q=${encodeURIComponent(term)}` : ''}`);
  return (
    <>
      {data && <div className="kpis"><div className="kpi"><div className="k-label">Live payments received</div><div className="k-value">{ghs(data.summary.live_received)}</div><div className="k-sub muted">{data.summary.live_success} successful</div></div><div className="kpi"><div className="k-label">Paystack fees (live)</div><div className="k-value">{ghs(data.summary.live_fees)}</div></div><div className="kpi"><div className="k-label">Failed attempts</div><div className="k-value">{data.summary.failed}</div></div><div className="kpi"><div className="k-label">Open (awaiting customer)</div><div className="k-value">{data.summary.open}</div></div></div>}
      <form className="toolbar" onSubmit={(e) => { e.preventDefault(); setTerm(q.trim()); setPage(1); }}>
        <input className="input" placeholder="Search payment or order reference" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search payments" />
        <select className="select" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} aria-label="Status"><option value="">All</option><option value="success">Success</option><option value="initialized">Started</option><option value="failed">Failed</option><option value="abandoned">Abandoned</option><option value="reversed">Reversed</option></select>
      </form>
      {error && <Alert>{error}</Alert>}
      {!data ? <Loading /> : data.payments.length === 0 ? <div className="panel empty">No payments yet.</div> : (
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Paystack reference</th><th>Order</th><th className="num">Amount</th><th>Status</th><th>Channel</th><th>Gateway message</th><th className="num">Fee</th><th>Verified</th><th>Created</th></tr></thead>
          <tbody>{data.payments.map((p: any) => <tr key={p.id} className="clickable" onClick={() => navigate(`/admin/orders/${p.order_reference}`)}><td className="mono small">{p.provider_reference} {p.is_test && <span className="tag-test">TEST</span>}</td><td className="mono small">{p.order_reference}<div><StatusPill status={p.order_status} /></div></td><td className="num">{ghs(p.amount_minor)}</td><td><StatusPill status={p.status} /></td><td className="small">{p.channel || '—'}</td><td className="small">{p.gateway_response || '—'}</td><td className="num small">{p.provider_fees_minor !== null ? ghs(p.provider_fees_minor) : '—'}</td><td className="small">{dateTime(p.verified_at)}</td><td className="small">{dateTime(p.created_at)}</td></tr>)}</tbody>
        </table></div>
      )}
      {data && <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />}
      <p className="tiny muted" style={{ marginTop: 10 }}>A payment only counts as successful after our server verifies it with Paystack's API. Browser redirects and screenshots are never accepted as proof.</p>
    </>
  );
}

function DepositsTab() {
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [msg, setMsg] = useState<string | null>(null);
  const { data, error, reload } = useLoad<any>(`/api/admin/wallet/deposits?page=${page}${status ? `&status=${status}` : ''}`);
  return (
    <>
      {data && <div className="row" style={{ gap: 10, marginBottom: 12 }}>
        <div className="panel" style={{ margin: 0, flex: '1 1 180px' }}><div className="small muted">Live top-ups received</div><div style={{ fontWeight: 800, fontSize: '1.3rem' }}>{ghs(data.summary.live_received)}</div></div>
        <div className="panel" style={{ margin: 0, flex: '1 1 180px' }}><div className="small muted">All customer balances (money you owe in bundles)</div><div style={{ fontWeight: 800, fontSize: '1.3rem' }}>{ghs(data.summary.total_balances)}</div></div>
        <div className="panel" style={{ margin: 0, flex: '1 1 180px' }}><div className="small muted">Top-ups to check (wrong amount)</div><div style={{ fontWeight: 800, fontSize: '1.3rem' }}>{data.summary.needs_review}</div></div>
      </div>}
      <div className="toolbar"><select className="select" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} aria-label="Status"><option value="">All top-ups</option><option value="success">Credited</option><option value="initialized">Waiting</option><option value="needs_review">Needs review</option><option value="failed">Failed</option><option value="abandoned">Abandoned</option></select></div>
      {msg && <div style={{ marginBottom: 10 }}><Alert kind="info">{msg}</Alert></div>}
      {error && <Alert>{error}</Alert>}
      {!data ? <Loading /> : data.deposits.length === 0 ? <div className="panel empty">No wallet top-ups yet.</div> : (
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Reference</th><th>Customer</th><th className="num">Amount</th><th>Status</th><th>Channel</th><th>Created</th><th></th></tr></thead>
          <tbody>{data.deposits.map((d: any) => (
            <tr key={d.id}>
              <td className="mono nowrap">{d.reference} {d.is_test && <span className="tag-test">TEST</span>}</td>
              <td><a className="link" href={`/admin/customers/${d.user_id}`} onClick={(e) => { e.preventDefault(); navigate(`/admin/customers/${d.user_id}`); }}>{d.full_name}</a></td>
              <td className="num nowrap">{ghs(d.amount_minor)}</td>
              <td><StatusPill status={d.status === 'success' ? 'credited' : d.status} label={d.status === 'success' ? 'Credited' : d.status === 'initialized' ? 'Waiting' : undefined} />{d.status === 'needs_review' && <div className="tiny muted">{d.gateway_response}</div>}</td>
              <td className="small">{d.channel || '—'}</td>
              <td className="small nowrap">{dateTime(d.created_at)}</td>
              <td>{d.status === 'initialized' && <button className="btn btn-light btn-sm" onClick={async () => { try { const r = await post(`/api/admin/wallet/deposits/${d.reference}/check`); setMsg(`${d.reference}: ${r.result.replace(/_/g, ' ')}`); reload(); } catch (e) { setMsg(errMsg(e)); } }}>Check Paystack</button>}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {data && <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />}
    </>
  );
}

function RefundsTab() {
  const [status, setStatus] = useState('');
  const { data, error } = useLoad<any>(`/api/admin/refunds${status ? `?status=${status}` : ''}`);
  return (
    <>
      <div className="toolbar"><select className="select" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status"><option value="">All refunds</option><option value="requested">Requested (needs decision)</option><option value="processing">Processing</option><option value="processed">Completed</option><option value="rejected">Rejected</option><option value="failed">Failed</option></select></div>
      {error && <Alert>{error}</Alert>}
      {!data ? <Loading /> : data.refunds.length === 0 ? <div className="panel empty">No refunds.</div> : (
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Order</th><th className="num">Amount</th><th>Reason</th><th>Requested by</th><th>Status</th><th>Reviewed</th><th>Created</th></tr></thead>
          <tbody>{data.refunds.map((r: any) => <tr key={r.id} className="clickable" onClick={() => navigate(`/admin/orders/${r.order_reference}`)}><td className="mono small">{r.order_reference}<div><StatusPill status={r.order_status} /></div></td><td className="num">{ghs(r.amount_minor)}</td><td className="small">{r.reason}{(r.payout_momo || r.payout_name) && <div><b>Send to {r.payout_momo}</b> · {r.payout_name}</div>}</td><td className="small" style={{ textTransform: 'capitalize' }}>{r.requested_by_type}</td><td><StatusPill status={r.status} /></td><td className="small">{r.reviewed_by || '—'}</td><td className="small">{dateTime(r.created_at)}</td></tr>)}</tbody>
        </table></div>
      )}
      <p className="tiny muted" style={{ marginTop: 10 }}>Open an order to approve or reject its refund. Refunds are blocked while a delivery might have succeeded.</p>
    </>
  );
}

function WebhooksTab() {
  const { data, error, reload, loading } = useLoad<any>('/api/admin/payment-events');
  return (
    <>
      <div className="row" style={{ marginBottom: 12 }}><button className="btn btn-light btn-sm" onClick={reload}>{loading ? <Spinner /> : 'Refresh'}</button></div>
      {error && <Alert>{error}</Alert>}
      {!data ? <Loading /> : data.events.length === 0 ? <div className="panel empty">No webhook events received yet.</div> : (
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Received</th><th>Event</th><th>Reference</th><th>Signature</th><th>Result</th></tr></thead>
          <tbody>{data.events.map((e: any) => <tr key={e.id}><td className="small">{dateTime(e.received_at)}</td><td className="mono small">{e.event_type || '—'}</td><td className="mono small">{e.provider_reference || '—'}</td><td>{e.signature_valid ? <span className="pill pill-success">Valid</span> : <span className="pill pill-danger">Rejected</span>}</td><td className="small">{e.processing_result || '—'}</td></tr>)}</tbody>
        </table></div>
      )}
    </>
  );
}

function ReconTab() {
  const [days, setDays] = useState(7);
  const from = isoDay(new Date(Date.now() - (days - 1) * 86400000));
  const { data, error } = useLoad<any>(`/api/admin/reconciliation?from=${from}`);
  return (
    <>
      <div className="seg" style={{ marginBottom: 12 }}>{[7, 30, 90].map((d) => <button key={d} className={days === d ? 'active' : ''} onClick={() => setDays(d)}>{d} days</button>)}</div>
      {error && <Alert>{error}</Alert>}
      {!data ? <Loading /> : (
        <>
          <Panel title="Live payments by day">
            {data.days.length === 0 ? <div className="small muted">No live payments in this period.</div> : (
              <div className="table-wrap" style={{ border: 0 }}><table className="table"><thead><tr><th>Day</th><th className="num">Payments</th><th className="num">Received</th><th className="num">Paystack fees</th><th className="num">Delivered</th><th className="num">Unresolved</th><th className="num">Refunded</th></tr></thead>
                <tbody>{data.days.map((d: any) => <tr key={d.day}><td>{d.day}</td><td className="num">{d.payments}</td><td className="num">{ghs(d.received)}</td><td className="num">{ghs(d.fees)}</td><td className="num">{d.delivered}</td><td className="num" style={{ color: d.unresolved ? 'var(--warn)' : undefined }}>{d.unresolved}</td><td className="num">{d.refunded}</td></tr>)}</tbody></table></div>
            )}
            <p className="tiny muted">Compare "Received" with your Paystack settlement report for the same day.</p>
          </Panel>
          <Panel title="Paid orders needing attention">
            {data.issues.length === 0 ? <div className="small muted">Nothing unresolved.</div> : <ul className="event-list">{data.issues.map((i: any) => <li key={i.reference} className="row between" style={{ cursor: 'pointer' }} onClick={() => navigate(`/admin/orders/${i.reference}`)}><span className="mono">{i.reference}</span><span>{ghs(i.total_minor)}</span><StatusPill status={i.status} /><span className="tiny muted">{dateTime(i.updated_at)}</span></li>)}</ul>}
          </Panel>
        </>
      )}
    </>
  );
}

/** Quick links at the top of Settings: tap one and the page scrolls to that box. */
function JumpBar({ items }: { items: [string, string][] }) {
  return (
    <nav className="jump-bar" aria-label="Jump to a setting">
      {items.map(([id, label]) => <button key={id} type="button" className="chip" onClick={() => document.getElementById(`jump-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>{label}</button>)}
    </nav>
  );
}

export function SettingsPage() {
  usePageTitle('Settings');
  const { user } = useApp();
  const canEdit = !!user?.permissions.includes('settings.manage');
  const { data, error, reload } = useLoad<any>('/api/admin/settings');
  if (error) return <Alert>{error}</Alert>;
  if (!data) return <Loading />;
  const s = data.settings; const i = data.integrations;
  return (
    <>
      <div className="admin-head"><h1>Settings</h1></div>
      {!canEdit && <div style={{ marginBottom: 12 }}><Alert kind="info">You can view settings but only admins and owners can change them.</Alert></div>}
      <JumpBar items={[['s-limits', 'Purchase limit'], ['s-verified', 'Always verified'], ['alert', 'Delivery alert'], ['s-business', 'Business'], ['s-eta', 'Delivery time & tracker colour'], ['s-wallet', 'Wallet'], ['s-nocharge', 'No extra charges'], ['s-notice', 'Notice bar'], ['s-maintenance', 'Maintenance'], ['s-messaging', 'SMS'], ['s-policies', 'Refund policy'], ['s-notifications', 'Notifications'], ['s-push', 'Daily phone messages'], ['s-agents', 'Agents & fees']]} />
      <SettingForm k="limits" title="Purchase limits" value={s.limits} canEdit={canEdit} onSaved={reload} render={(v, set) => (
        <div className="grid-3">
          <Field label="Maximum order (GHS)"><MoneyInput inputMode="decimal" minor={v.max_order_minor} onMinor={(m) => set({ ...v, max_order_minor: m })} /></Field>
          <Field label="Max paid orders per number per day"><Input inputMode="numeric" value={String(v.max_orders_per_recipient_per_day)} onChange={(e) => set({ ...v, max_orders_per_recipient_per_day: Number(e.target.value) || 0 })} /></Field>
          <Field label="Unpaid orders expire after (minutes)"><Input inputMode="numeric" value={String(v.order_expiry_minutes)} onChange={(e) => set({ ...v, order_expiry_minutes: Number(e.target.value) || 0 })} /></Field>
          <Field label="Same number: always wait this long between two orders, even after delivery (minutes, 0 = off)"><Input inputMode="numeric" value={String(v.same_number_gap_minutes ?? 0)} onChange={(e) => set({ ...v, same_number_gap_minutes: Number(e.target.value) || 0 })} /></Field>
          <Field label="Same number: wait while the last order is not delivered, other suppliers (minutes, 0 = off)"><Input inputMode="numeric" value={String(v.same_number_minutes ?? 0)} onChange={(e) => set({ ...v, same_number_minutes: Number(e.target.value) || 0 })} /></Field>
          <Field label="Same number: no new order until the last is delivered. Only for DataSika orders (max minutes, 1440 = a full day, 0 = off)"><Input inputMode="numeric" value={String(v.same_number_datasika_minutes ?? 1440)} onChange={(e) => set({ ...v, same_number_datasika_minutes: Number(e.target.value) || 0 })} /></Field>
          <Field label="Same number: no new order until the last is delivered. DataMart orders (minutes, 0 = off)"><Input inputMode="numeric" value={String(v.same_number_datamart_minutes ?? 15)} onChange={(e) => set({ ...v, same_number_datamart_minutes: Number(e.target.value) || 0 })} /></Field>
          <Field label="Failed deliveries: send again by itself this many times (0 = off)"><Input inputMode="numeric" value={String(v.auto_retry_failed ?? 0)} onChange={(e) => set({ ...v, auto_retry_failed: Math.min(5, Number(e.target.value) || 0) })} /></Field>
          <label className="check" style={{ gridColumn: '1 / -1' }}><input type="checkbox" checked={v.auto_refund_number === true} onChange={(e) => set({ ...v, auto_refund_number: e.target.checked })} /><span><b>Refund by itself when a number still needs verification.</b> Wallet orders go back to the wallet. Mobile Money and card orders go back through Paystack. The customer is told when the number is ready.</span></label>
          <label className="check" style={{ gridColumn: '1 / -1' }}><input type="checkbox" checked={v.block_unverified !== false} onChange={(e) => set({ ...v, block_unverified: e.target.checked })} /><span><b>Do not take payment for unverified numbers</b> (numbers the supplier says are not verified for data bundles yet)</span></label>
          <label className="check" style={{ gridColumn: '1 / -1' }}><input type="checkbox" checked={v.block_checking === true} disabled={v.block_unverified === false} onChange={(e) => set({ ...v, block_checking: e.target.checked })} /><span><b>Also stop payment while a number shows "Checking"</b> (the supplier is still checking it). Off: a Checking number can pay. On: the customer waits and tries again in a few minutes.</span></label>
          <label className="check" style={{ gridColumn: '1 / -1' }}><input type="checkbox" checked={v.trial_unverified === true} disabled={v.block_unverified === false} onChange={(e) => set({ ...v, trial_unverified: e.target.checked })} /><span><b>Temporary: allow a 1GB trial for unverified numbers.</b> The customer must accept a warning and give a Mobile Money number for a refund. Switch this off to go back to strict blocking.</span></label>
        </div>
      )} />
      <AlwaysVerified canEdit={canEdit} />
      {canEdit && <div id="jump-alert" className="jump-target"><DeliveryAlert live={s.notice} onDone={reload} /></div>}
      <Panel title="Integrations status">
        <dl className="kv">
          <dt>Payments (Paystack)</dt><dd>{i.payments.mode === 'live' ? <StatusPill status="connected" label="Live mode" /> : i.payments.mode === 'test' ? <StatusPill status="untested" label="Test mode" /> : i.payments.mode === 'fake' ? <StatusPill status="untested" label="Local simulator" /> : <StatusPill status="not_connected" label="Not configured" />}</dd>
          <dt>Paystack webhook URL</dt><dd className="row" style={{ gap: 8 }}><span className="mono tiny" style={{ wordBreak: 'break-all' }}>{i.payments.webhookUrl}</span><CopyButton text={i.payments.webhookUrl} /></dd>
          <dt>Email</dt><dd>{i.email.configured ? <StatusPill status="connected" label="Configured (Resend)" /> : <StatusPill status="not_connected" label="Not configured" />}</dd>
          <dt>SMS</dt><dd><StatusPill status="not_connected" label="Not connected" /> <span className="tiny muted">{i.sms.note}</span></dd>
          <dt>Suppliers</dt><dd>{i.suppliers.map((x: any) => <div key={x.code}>{x.name}: {x.connected === null ? 'manual' : x.connected ? 'connected' : 'not connected'}</div>)}</dd>
          <dt>Site address</dt><dd className="mono tiny">{i.publicBaseUrl}</dd>
        </dl>
        <p className="tiny muted" style={{ marginTop: 10 }}>Your secret keys are kept safe. They are never shown here.</p>
      </Panel>
      <SettingForm k="business" title="Business details" value={s.business} canEdit={canEdit} onSaved={reload} render={(v, set) => (
        <>
          <div className="grid-2">
            <Field label="Business name"><Input value={v.name} onChange={(e) => set({ ...v, name: e.target.value })} /></Field>
            <Field label="Tagline"><Input value={v.tagline} onChange={(e) => set({ ...v, tagline: e.target.value })} /></Field>
            <Field label="Support email" hint="Shown on the website"><Input type="email" value={v.support_email || ''} onChange={(e) => set({ ...v, support_email: e.target.value })} /></Field>
            <Field label="Support phone"><Input value={v.support_phone || ''} onChange={(e) => set({ ...v, support_phone: e.target.value })} /></Field>
            <Field label="WhatsApp business number" hint="International format, digits only, e.g. 233241234567"><Input value={v.whatsapp_number || ''} onChange={(e) => set({ ...v, whatsapp_number: e.target.value })} /></Field>
            <Field label="WhatsApp channel link" hint="The channel customers can join. Clear it to hide the link."><Input value={v.whatsapp_channel || ''} onChange={(e) => set({ ...v, whatsapp_channel: e.target.value })} /></Field>
            <Field label="Address (optional)"><Input value={v.address || ''} onChange={(e) => set({ ...v, address: e.target.value })} /></Field>
          </div>
          <label className="check" style={{ marginBottom: 12 }}><input type="checkbox" checked={v.show_founders} onChange={(e) => set({ ...v, show_founders: e.target.checked })} /><span>Show the founders and their titles on the About page and to Google (owners only)</span></label>
          {v.show_founders && (
            <div className="grid-2" style={{ marginBottom: 8 }}>
              {(v.founders?.length ? v.founders : [{ name: 'Richard Tetteh', title: 'Founder & CEO' }]).map((f: any, i: number, arr: any[]) => (
                <div key={i} className="stack" style={{ gap: 6 }}>
                  <Field label={`Founder ${i + 1} name`}><Input value={f.name} onChange={(e) => { const n = arr.map((x: any) => ({ ...x })); n[i].name = e.target.value; set({ ...v, founders: n }); }} /></Field>
                  <Field label="Title"><Input value={f.title} onChange={(e) => { const n = arr.map((x: any) => ({ ...x })); n[i].title = e.target.value; set({ ...v, founders: n }); }} /></Field>
                </div>
              ))}
            </div>
          )}
        </>
      )} />
      {s.eta && <SettingForm k="eta" title="Estimated delivery time" value={s.eta} canEdit={canEdit} onSaved={reload} render={(v: any, set) => (
        <>
          <p className="small muted" style={{ marginTop: 0 }}>Shows customers how long delivery usually takes: when choosing a bundle, at checkout, and on the order and tracking pages. Switch it off and nothing is shown.</p>
          <Switch checked={v.enabled} onChange={(on) => set({ ...v, enabled: on })} label="Show estimated delivery time to customers" />
          <Field label="What customers see" hint="One at a time, never both"><Select value={v.mode || 'live'} disabled={!v.enabled} onChange={(e) => set({ ...v, mode: e.target.value })}><option value="live">Live tracker (placed time to delivered time of the latest order)</option><option value="fixed">My own time (the minutes typed below)</option></Select></Field>
          <Field label="Tracker colour" hint="Automatic follows the real delivery speed. Or pin one colour."><Select value={v.look || 'auto'} disabled={!v.enabled} onChange={(e) => set({ ...v, look: e.target.value })}><option value="auto">Automatic (changes with speed)</option><option value="1">Green: fast (up to 15 min)</option><option value="2">Teal: steady (up to 30 min)</option><option value="3">Gold: busy (up to 1 hour)</option><option value="4">Clay: slower (1 to 2 hours)</option><option value="5">Indigo: in line (2 to 4 hours)</option><option value="6">Slate: delayed (4 hours or more)</option></Select></Field>
          <div className="grid-3" style={{ marginTop: 14, opacity: v.enabled ? 1 : .55 }}>
            {(['MTN', 'AT', 'TELECEL'] as const).map((n) => (
              <Field key={n} label={`${n === 'AT' ? 'AirtelTigo (AT)' : n === 'TELECEL' ? 'Telecel' : 'MTN'}: typical minutes`}>
                <Input inputMode="numeric" value={String(v.minutes?.[n] ?? '')} onChange={(e) => set({ ...v, minutes: { ...v.minutes, [n]: Number(e.target.value.replace(/\D/g, '')) || 0 } })} disabled={!v.enabled} />
              </Field>
            ))}
          </div>
          <label className="check" style={{ marginBottom: 12, opacity: v.enabled ? 1 : .55 }}><input type="checkbox" checked={v.use_recent} disabled={!v.enabled} onChange={(e) => set({ ...v, use_recent: e.target.checked })} /><span><b>Use real recent times</b>: show the middle time of the last 20 delivered orders on each network. Until a network has 5 delivered orders, the typical minutes above are used.</span></label>
          {v.enabled && <p className="tiny muted" style={{ margin: 0 }}>Customers see, for example: "Estimated delivery: about {v.minutes?.MTN || 5} minutes" or "Recent orders arrived in under a minute".</p>}
        </>
      )} />}
      {s.wallet && <SettingForm k="wallet" title="Customer wallet" value={s.wallet} canEdit={canEdit} onSaved={reload} render={(v: any, set) => (
        <>
          <p className="small muted" style={{ marginTop: 0 }}>Customers with an account can top up a wallet with Mobile Money or card and pay for bundles from it. Guests still pay at checkout.</p>
          <Switch checked={v.enabled} onChange={(on) => set({ ...v, enabled: on })} label="Allow wallet top-ups and wallet payments" />
          <div className="grid-2" style={{ marginTop: 14 }}>
            <Field label="Smallest top-up (GHS)"><MoneyInput inputMode="decimal" minor={v.min_deposit_minor} onMinor={(m) => set({ ...v, min_deposit_minor: m })} /></Field>
            <Field label="Largest top-up (GHS)"><MoneyInput inputMode="decimal" minor={v.max_deposit_minor} onMinor={(m) => set({ ...v, max_deposit_minor: m })} /></Field>
          </div>
        </>
      )} />}
      {s.nocharge && <SettingForm k="nocharge" title="No extra charges notice" value={s.nocharge} canEdit={canEdit} onSaved={reload} render={(v, set) => (
        <>
          <p className="small muted" style={{ marginTop: 0 }}>A small line under the price at checkout, on the website and on store pages, telling customers they pay only the price shown. It does not appear on agent or sub agent dashboards.</p>
          <label className="check" style={{ marginBottom: 12 }}><input type="checkbox" checked={v.enabled} onChange={(e) => set({ ...v, enabled: e.target.checked })} /><span><b>Show the no extra charges line</b></span></label>
          <Field label="Wording"><Input value={v.message} maxLength={160} onChange={(e) => set({ ...v, message: e.target.value })} /></Field>
        </>
      )} />}
      <div id="jump-notice" className="jump-target" />
      {s.notice && <SettingForm k="notice" title="Notice bar for customers" value={s.notice} canEdit={canEdit} onSaved={reload} render={(v, set) => (
        <>
          <p className="small muted" style={{ marginTop: 0 }}>Shows a message at the top of every page and at checkout. Customers can still buy. Use it when a network is slow.</p>
          <label className="check" style={{ marginBottom: 12 }}><input type="checkbox" checked={v.enabled} onChange={(e) => set({ ...v, enabled: e.target.checked })} /><span><b>Show the notice bar</b></span></label>
          <div className="amount-chips" style={{ marginBottom: 10 }}>
            <button type="button" className="chip" onClick={() => set({ enabled: true, message: 'MTN is having delays today. Your bundle will arrive, but it may take a few hours. Thank you for your patience! 🙏🏾' })}>MTN delay</button>
            <button type="button" className="chip" onClick={() => set({ enabled: true, message: 'Networks are slow right now. Your bundle will still arrive, it may just take a little longer. Thank you! 🙏🏾' })}>All networks slow</button>
            <button type="button" className="chip" onClick={() => set({ enabled: true, message: 'Deliveries are back to normal speed. Buy now! ⚡' })}>Back to normal</button>
          </div>
          <Field label="Message"><Textarea value={v.message} maxLength={240} onChange={(e) => set({ ...v, message: e.target.value })} style={{ minHeight: 70 }} /></Field>
          <p className="tiny muted">Tap a button to fill the message, then press Save. Untick the box and Save to hide it.</p>
        </>
      )} />}
      <div id="jump-maint" className="jump-target" />
      <SettingForm k="maintenance" title="Maintenance mode" value={s.maintenance} canEdit={canEdit} onSaved={reload} render={(v, set) => (
        <>
          <label className="check" style={{ marginBottom: 12 }}><input type="checkbox" checked={v.enabled} onChange={(e) => set({ ...v, enabled: e.target.checked })} /><span><b>Pause all new purchases</b> (the website stays visible and existing orders keep processing)</span></label>
          <Field label="Message shown to customers"><Textarea value={v.message} onChange={(e) => set({ ...v, message: e.target.value })} style={{ minHeight: 70 }} /></Field>
        </>
      )} />
      <div id="jump-limits" className="jump-target" />
      {s.messaging && <SettingForm k="messaging" title="Text messages (SMS)" value={s.messaging} canEdit={canEdit} onSaved={reload} render={(v: any, set) => (
        <>
          <p className="small muted" style={{ marginTop: 0 }}>Used for payout receipts, password links and promotions. The Sender ID must be approved in your SMS provider account first, with exactly the same spelling (3 to 11 letters or numbers).</p>
          <div className="grid-2">
            <Field label="SMS provider"><Select value={v.sms_provider} onChange={(e) => set({ ...v, sms_provider: e.target.value })}><option value="sailup">Sailup</option><option value="arkesel">Arkesel</option><option value="mnotify">mNotify</option></Select></Field>
            <Field label="Sender ID" hint="Must match the approved Sender ID in your provider account"><Input value={v.sender_id || ''} maxLength={11} onChange={(e) => set({ ...v, sender_id: e.target.value })} /></Field>
          </div>
        </>
      )} />}
      <SettingForm k="policies" title="Refund policy" value={s.policies} canEdit={canEdit} onSaved={reload} render={(v, set) => (
        <>
          <Field label="Customers can request a refund within (days)" hint="Shown on the Refund Policy page"><Input inputMode="numeric" value={String(v.refund_window_days)} onChange={(e) => set({ ...v, refund_window_days: Number(e.target.value) || 0 })} /></Field>
          <label className="check"><input type="checkbox" checked={v.refund_by_hand === true} onChange={(e) => set({ ...v, refund_by_hand: e.target.checked })} /><span><b>I send refunds myself by Mobile Money.</b> Paystack never sends any. The customer is asked for a MoMo number, you send the money, then tap I have sent the money. Orders paid from the wallet still go back to the wallet.</span></label>
        </>
      )} />
      <div id="jump-notify" className="jump-target" />
      <SettingForm k="notifications" title="Notifications" value={s.notifications} canEdit={canEdit} onSaved={reload} render={(v, set) => (
        <>
          <label className="check" style={{ marginBottom: 10 }}><input type="checkbox" checked={v.email_enabled} onChange={(e) => set({ ...v, email_enabled: e.target.checked })} disabled={!i.email.configured} /><span>Email customers about delivered, failed and refunded orders {!i.email.configured && <span className="muted">(needs email set up first)</span>}</span></label>
          <Field label="Send admin alerts to (email)" hint="Failed deliveries, reviews, security and money alerts. You can add up to 5 emails, separated by commas."><Input type="text" value={v.admin_alert_email || ''} onChange={(e) => set({ ...v, admin_alert_email: e.target.value })} /></Field>
        </>
      )} />
      <PushPanel canEdit={canEdit} />
      {s.push && <SettingForm k="push" title="Daily phone messages" value={s.push} canEdit={canEdit} onSaved={reload} render={(v: any, set) => (
        <>
          <label className="check" style={{ marginBottom: 10 }}><input type="checkbox" checked={v.daily_enabled} onChange={(e) => set({ ...v, daily_enabled: e.target.checked })} /><span><b>Send one message a day</b> to customers who turned on notifications and didn't switch daily deals off</span></label>
          <label className="check" style={{ marginBottom: 12 }}><input type="checkbox" checked={v.reminders_enabled} onChange={(e) => set({ ...v, reminders_enabled: e.target.checked })} /><span><b>Smart reminders</b>: when a customer's last bundle is probably finishing, send "your data may be running low, buy again in one tap" instead of that day's message</span></label>
          <div className="grid-2">
            <Field label="Send time (Ghana time)" hint="Messages go out at this hour when the website is awake">
              <Select value={String(v.send_hour)} onChange={(e) => set({ ...v, send_hour: Number(e.target.value) })}>{Array.from({ length: 16 }, (_, i) => i + 6).map((h) => <option key={h} value={h}>{h < 12 ? `${h}:00 am` : h === 12 ? '12:00 pm' : `${h - 12}:00 pm`}</option>)}</Select>
            </Field>
            <Field label="Custom title (optional)" hint="Leave empty to use the rotating Twi messages"><Input value={v.custom_title || ''} maxLength={60} onChange={(e) => set({ ...v, custom_title: e.target.value || null })} placeholder="e.g. Weekend deal 🎉" /></Field>
          </div>
          <Field label="Custom message (optional)" hint="If set, everyone gets this instead of the rotating messages. Keep it short and honest; never promise prices that aren't on the site."><Textarea value={v.custom_message || ''} maxLength={180} onChange={(e) => set({ ...v, custom_message: e.target.value || null })} style={{ minHeight: 64 }} /></Field>
        </>
      )} />}
      <div id="jump-agents" className="jump-target" />
      <SettingForm k="agents" title="Agents and subscriptions" value={s.agents} canEdit={canEdit} onSaved={reload} render={(v: any, set) => (
        <>
          <Switch checked={v.enabled} onChange={(on) => set({ ...v, enabled: on })} label="Agent programme is open" />
          <div style={{ marginTop: 10 }}><Switch checked={!!v.hold_unverified_numbers} onChange={(on) => set({ ...v, hold_unverified_numbers: on })} label="Hold orders for unverified numbers (they wait in Needs review). Numbers still being checked are not held." /></div>
          <div className="grid-2" style={{ marginTop: 14 }}>
            <Field label="Agent subscription">
              <Select value={v.plan || 'free'} onChange={(e) => set({ ...v, plan: e.target.value })}><option value="free">Free</option><option value="one_time">One-time payment</option><option value="monthly">Monthly payment</option></Select>
            </Field>
            {v.plan && v.plan !== 'free' && <Field label={v.plan === 'monthly' ? 'Monthly fee (GHS)' : 'One-time fee (GHS)'}><MoneyInput inputMode="decimal" minor={v.fee_minor || 0} onMinor={(m) => set({ ...v, fee_minor: m })} /></Field>}
            <Field label="Agent price: default discount off retail (%)" hint="Used for bundles without their own agent price (Agents → Agent prices)"><Input inputMode="decimal" value={String((v.default_discount_bps ?? 0) / 100)} onChange={(e) => set({ ...v, default_discount_bps: Math.round(Number(e.target.value) * 100) || 0 })} /></Field>
            <Field label="Agents: minimum withdrawal (GHS)"><MoneyInput inputMode="decimal" minor={v.min_withdrawal_minor} onMinor={(m) => set({ ...v, min_withdrawal_minor: m })} /></Field>
            <Field label="Agents: maximum withdrawal (GHS)" hint="Most one request can be. 0 means no limit."><MoneyInput inputMode="decimal" minor={v.max_withdrawal_minor || 0} onMinor={(m) => set({ ...v, max_withdrawal_minor: m })} /></Field>
            <Field label="Withdrawal service charge (%)" hint="Kept on every agent and sub agent withdrawal. They see what they will receive before they tap Withdraw. 0 = no charge."><Input inputMode="decimal" value={String((v.withdraw_fee_bps ?? 300) / 100)} onChange={(e) => set({ ...v, withdraw_fee_bps: Math.min(2000, Math.max(0, Math.round(Number(e.target.value) * 100) || 0)) })} /></Field>
            <Field label="Sub agents: minimum withdrawal (GHS)" hint="0 = same as agents"><MoneyInput inputMode="decimal" minor={v.sub_min_withdrawal_minor || 0} onMinor={(m) => set({ ...v, sub_min_withdrawal_minor: m })} /></Field>
            <Field label="Sub agents: maximum withdrawal (GHS)" hint="0 = same as agents"><MoneyInput inputMode="decimal" minor={v.sub_max_withdrawal_minor || 0} onMinor={(m) => set({ ...v, sub_max_withdrawal_minor: m })} /></Field>
          </div>
          <div style={{ marginTop: 10 }}><Switch checked={v.withdraw_email_code !== false} onChange={(on) => set({ ...v, withdraw_email_code: on })} label="Send a code to the email before a withdrawal (off = PIN only)" /></div>
          <div className="sub-fee-admin">
            <b>Sub agent joining fee</b>
            <p className="tiny muted" style={{ margin: '2px 0 10px' }}>Agents choose a fee inside this range, one-time or monthly. Every fee paid is split between RICHIE’S DATA CENTER and the agent, once.</p>
            <div className="grid-3">
              <Field label="Lowest fee (GHS)" hint="0 allows free joining"><MoneyInput inputMode="decimal" minor={v.sub_fee_min_minor ?? 1000} onMinor={(m) => set({ ...v, sub_fee_min_minor: m })} /></Field>
              <Field label="Highest fee (GHS)"><MoneyInput inputMode="decimal" minor={v.sub_fee_max_minor ?? 8000} onMinor={(m) => set({ ...v, sub_fee_max_minor: m })} /></Field>
              <Field label="RICHIE’S DATA CENTER share (%)" hint={`The agent gets ${100 - (v.sub_fee_platform_bps ?? 3000) / 100}%`}><Input inputMode="decimal" value={String((v.sub_fee_platform_bps ?? 3000) / 100)} onChange={(e) => set({ ...v, sub_fee_platform_bps: Math.min(10000, Math.round(Number(e.target.value) * 100) || 0) })} /></Field>
            </div>
          </div>
          <div className="sub-fee-admin">
            <b>Agent levels</b>
            <p className="tiny muted" style={{ margin: '2px 0 10px' }}>Extra percent off the agent price. A price never goes below the supplier cost you saved for that bundle. Set each agent's level on their page in Agents.</p>
            <div className="grid-2">
              <Field label="VIP Agent: extra off (%)"><Input inputMode="decimal" type="number" min={0} max={30} step={0.1} value={String((v.level_vip_bps ?? 0) / 100)} onChange={(e) => set({ ...v, level_vip_bps: Math.min(3000, Math.max(0, Math.round(Number(e.target.value) * 100) || 0)) })} /></Field>
              <Field label="Super Agent: extra off (%)"><Input inputMode="decimal" type="number" min={0} max={30} step={0.1} value={String((v.level_super_bps ?? 0) / 100)} onChange={(e) => set({ ...v, level_super_bps: Math.min(3000, Math.max(0, Math.round(Number(e.target.value) * 100) || 0)) })} /></Field>
            </div>
          </div>
          <label className="check" style={{ marginBottom: 10 }}><input type="checkbox" checked={v.leaderboard_enabled !== false} onChange={(e) => set({ ...v, leaderboard_enabled: e.target.checked })} /><span><b>Show the weekly leaderboard</b> to agents (ranked by delivered sales, store names only)</span></label>
          <label className="check" style={{ marginBottom: 12 }}><input type="checkbox" checked={!!v.auto_approve} onChange={(e) => set({ ...v, auto_approve: e.target.checked })} /><span><b>Approve new agents automatically</b> (after any fee is paid). Untick to approve each one yourself in Agents.</span></label>
          <label className="check" style={{ marginBottom: 12 }}><input type="checkbox" checked={v.free_code_enabled !== false} onChange={(e) => set({ ...v, free_code_enabled: e.target.checked })} /><span><b>Show "I have a free registration code"</b> on the agent sign-up form. Untick to turn it off.</span></label>
          <p className="tiny muted" style={{ margin: 0 }}>Changes apply to new agents. To change one agent's plan or fee, open the agent in Agents.</p>
        </>
      )} />
    </>
  );
}

/** Numbers treated as verified from now on. Add one by typing it, or remove it. */
function AlwaysVerified({ canEdit }: { canEdit: boolean }) {
  const { data, reload } = useLoad<any>('/api/admin/numbers/verified');
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const items: any[] = data?.items ?? [];
  const add = async () => {
    setBusy(true); setMsg(null);
    try { await post('/api/admin/numbers/verified', { phone: phone.trim(), note: 'Added in Settings' }); setPhone(''); setMsg('Added. This number is verified from now on.'); reload(); }
    catch (e) { setMsg(errMsg(e)); } finally { setBusy(false); }
  };
  return (
    <div id="jump-s-verified" className="jump-target">
      <Panel title="Always verified numbers">
        <p className="small muted" style={{ marginTop: 0 }}>A number you add here is always treated as verified, so the customer can buy for it without any check. You can also tap "Always verify this number" on a delivered data order in Orders.</p>
        {canEdit && (
          <div className="row" style={{ gap: 8, marginBottom: 10 }}>
            <input id="verified-phone" className="input" style={{ flex: 1, minWidth: 0 }} inputMode="tel" value={phone} placeholder="e.g. 0551234567" onChange={(e) => setPhone(e.target.value)} />
            <button className="btn btn-dark btn-sm" disabled={busy || phone.replace(/\D/g, '').length < 9} onClick={add}>{busy ? <Spinner /> : 'Add number'}</button>
          </div>
        )}
        {msg && <div style={{ marginBottom: 10 }}><Alert kind="info">{msg}</Alert></div>}
        {items.length === 0 ? <div className="small muted">No numbers added yet.</div> : items.map((x) => (
          <div key={x.phone} className="row" style={{ justifyContent: 'space-between', borderTop: '1px solid var(--line, #e5e5df)', padding: '8px 0' }}>
            <span className="mono">{x.phone}</span>
            {canEdit && <button className="btn btn-ghost btn-sm" onClick={async () => { if (!confirm(`Remove ${x.phone}?`)) return; try { await del(`/api/admin/numbers/verified/${x.phone}`); reload(); } catch (e) { setMsg(errMsg(e)); } }}>Remove</button>}
          </div>
        ))}
      </Panel>
    </div>
  );
}

function SettingForm<T>({ k, title, value, canEdit, onSaved, render }: { k: string; title: string; value: T; canEdit: boolean; onSaved: () => void; render: (v: T, set: (v: T) => void) => ReactNode }) {
  const [v, setV] = useState<T>(value);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setV(value), [value]);
  const dirty = JSON.stringify(v) !== JSON.stringify(value);
  return (
    <div id={`jump-s-${k}`} className="jump-target"><Panel title={title}>
      <fieldset disabled={!canEdit} style={{ border: 0, padding: 0, margin: 0 }}>{render(v, (nv) => { setV(nv); setMsg(null); })}</fieldset>
      {msg && <div style={{ marginBottom: 10 }}><Alert kind="success">{msg}</Alert></div>}
      {err && <div style={{ marginBottom: 10 }}><Alert>{err}</Alert></div>}
      {canEdit && <button className="btn btn-dark btn-sm" disabled={!dirty || busy} onClick={async () => { setBusy(true); setErr(null); try { await put(`/api/admin/settings/${k}`, v); setMsg('Saved'); onSaved(); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); } }}>{busy ? <Spinner /> : 'Save'}</button>}
      {canEdit && !dirty && !msg && !busy && <span className="tiny muted" style={{ marginLeft: 10 }}>Change a value to turn Save on</span>}
    </Panel></div>
  );
}

export function AuditPage() {
  usePageTitle('Audit log');
  const [entity, setEntity] = useState('');
  const [page, setPage] = useState(1);
  const { data, error } = useLoad<any>(`/api/admin/audit?page=${page}${entity ? `&entity=${entity}` : ''}`);
  return (
    <>
      <div className="admin-head"><h1>Audit log</h1><Select value={entity} onChange={(e) => { setEntity(e.target.value); setPage(1); }} style={{ width: 'auto', minHeight: 40 }}><option value="">Everything</option><option value="order">Orders</option><option value="product">Products</option><option value="refund">Refunds</option><option value="user">Users</option><option value="setting">Settings</option><option value="supplier">Suppliers</option><option value="ticket">Tickets</option></Select></div>
      <Alert kind="info">Every admin action is recorded here permanently. Entries cannot be edited or deleted — not even by owners.</Alert>
      {error && <Alert>{error}</Alert>}
      {!data ? <Loading /> : (
        <div className="table-wrap" style={{ marginTop: 12 }}><table className="table">
          <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Item</th><th>Details</th></tr></thead>
          <tbody>{data.entries.map((e: any) => <tr key={e.id}><td className="small nowrap">{dateTime(e.created_at)}</td><td>{e.actor || 'System'}</td><td className="mono small">{e.action}</td><td className="small">{e.entity_type} {e.entity_id}</td><td className="tiny muted" style={{ maxWidth: 380, wordBreak: 'break-word' }}>{summarize(e.after_data)}</td></tr>)}</tbody>
        </table></div>
      )}
      {data && <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />}
    </>
  );
}
function summarize(d: any) {
  if (!d || typeof d !== 'object') return '';
  return Object.entries(d).filter(([k]) => !['created_at', 'updated_at', 'id', 'created_by', 'updated_by'].includes(k)).slice(0, 6).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`).join(' · ').slice(0, 300);
}

function DeliveryAlert({ live, onDone }: { live: any; onDone: () => void }) {
  const [text, setText] = useState('');
  const [push, setPush] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const presets = [
    ['Slow delivery', 'Deliveries are slow right now. Your bundle will still arrive, it may just take a little longer. Thank you for your patience! 🙏🏾'],
    ['Fast delivery', 'Deliveries are fast again. Buy now! ⚡'],
    ['Back to normal', 'Deliveries are back to normal speed. Thank you for waiting! 🙏🏾'],
  ];
  const send = async () => {
    setBusy(true); setMsg(null);
    try {
      const r = await post('/api/admin/delivery-alert', { message: text.trim(), push });
      setMsg({ kind: 'success', text: push ? `Sent. It is on every page now and went to ${r.sent ?? 0} people's phones and inboxes.` : 'Done. It is on every page now.' });
      setText(''); onDone();
    } catch (e) { setMsg({ kind: 'error', text: errMsg(e) }); } finally { setBusy(false); }
  };
  const remove = async () => {
    setBusy(true); setMsg(null);
    try { await del('/api/admin/delivery-alert'); setMsg({ kind: 'success', text: 'Message removed from the pages.' }); onDone(); } catch (e) { setMsg({ kind: 'error', text: errMsg(e) }); } finally { setBusy(false); }
  };
  return (
    <Panel title="Delivery alert">
      <p className="small muted" style={{ marginTop: 0 }}>Type a message, for example "slow delivery" or "fast delivery". It shows at the top of every page for customers, agents and resellers. You can also send it to their phones.</p>
      <div className="amount-chips" style={{ marginBottom: 10 }}>{presets.map(([l, t]) => <button key={l} type="button" className="chip" onClick={() => setText(t)}>{l}</button>)}</div>
      <Field label="Your message"><Textarea value={text} maxLength={240} onChange={(e) => setText(e.target.value)} placeholder="Type anything, for example: MTN is slow today" style={{ minHeight: 70 }} /></Field>
      <label className="check" style={{ margin: '10px 0' }}><input type="checkbox" checked={push} onChange={(e) => setPush(e.target.checked)} /><span><b>Also send it to everyone's phone and inbox</b> (customers, agents and sub agents who turned on notifications)</span></label>
      {msg && <div style={{ margin: '10px 0' }}><Alert kind={msg.kind}>{msg.text}</Alert></div>}
      <div className="row" style={{ gap: 8 }}>
        <button className="btn btn-dark btn-sm" disabled={busy || text.trim().length < 3} onClick={send}>{busy ? <Spinner /> : 'Send to everyone'}</button>
        {live?.enabled && <button className="btn btn-light btn-sm" disabled={busy} onClick={remove}>Remove message from pages</button>}
      </div>
      {live?.enabled && <p className="tiny muted" style={{ marginBottom: 0 }}>Showing now: "{live.message}"</p>}
    </Panel>
  );
}

function PushPanel({ canEdit }: { canEdit: boolean }) {
  const { data, reload } = useLoad<any>('/api/admin/push');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [ct, setCt] = useState('');
  const [cb, setCb] = useState('');
  const [cu, setCu] = useState('');
  if (!data) return null;
  const st = data.stats; const t = data.today;
  const act = async (kind: 'test' | 'today') => {
    setBusy(kind); setMsg(null);
    try {
      const r = await post(kind === 'test' ? '/api/admin/push/test' : '/api/admin/push/send-today');
      setMsg(kind === 'test' ? (r.devices ? `Test sent to ${r.delivered} of ${r.devices} of your devices.` : 'None of your devices has notifications on. Open your dashboard on your phone and tap "Turn on notifications" first.') : `Sent today's message to ${r.sent} device${r.sent === 1 ? '' : 's'}. Devices already messaged today were skipped.`);
      reload();
    } catch (e) { setMsg(errMsg(e)); } finally { setBusy(null); }
  };
  return (
    <Panel title="Phone notifications">
      {!data.configured ? <Alert kind="info">Phone notifications are not switched on for this server yet.</Alert> : (
        <>
          <div className="grid-3" style={{ marginBottom: 12 }}>
            <div className="stat"><div className="stat-v">{st.active}</div><div className="stat-l">Phones with notifications on</div></div>
            <div className="stat"><div className="stat-v">{st.marketing}</div><div className="stat-l">Accepting daily messages</div></div>
            <div className="stat"><div className="stat-v">{t.daily + t.reminders}</div><div className="stat-l">Sent today ({t.reminders} smart reminders)</div></div>
          </div>
          <p className="tiny muted">Customers turn this on themselves from their dashboard or order page, and can switch daily messages off at any time. Order updates (delivered, failed, refunded) are sent automatically.</p>
          {msg && <div style={{ margin: '10px 0' }}><Alert kind="info">{msg}</Alert></div>}
          {canEdit && <div className="row" style={{ gap: 8 }}>
            <button className="btn btn-light btn-sm" disabled={!!busy} onClick={() => act('test')}>{busy === 'test' ? <Spinner /> : 'Send a test to my phone'}</button>
            <button className="btn btn-dark btn-sm" disabled={!!busy || !st.marketing} onClick={() => act('today')}>{busy === 'today' ? <Spinner /> : "Send today's message now"}</button>
          </div>}
          {canEdit && (
            <div style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--line, #e5e5df)' }}>
              <h4 style={{ margin: '0 0 6px' }}>Write your own message</h4>
              <p className="tiny muted" style={{ marginTop: 0 }}>Type any message and send it now to every phone that accepts messages. Keep it short and true.</p>
              <Field label="Title"><Input id="push-title" value={ct} maxLength={60} onChange={(e) => setCt(e.target.value)} placeholder="e.g. Weekend deal 🎉" /></Field>
              <Field label="Message" hint={`${cb.length}/180`}><Textarea id="push-body" value={cb} maxLength={180} onChange={(e) => setCb(e.target.value)} style={{ minHeight: 70 }} placeholder="Write what you want customers to read" /></Field>
              <Field label="Link when tapped (optional)" hint="Starts with /, e.g. /data-bundles. Empty opens the home page."><Input id="push-url" value={cu} maxLength={200} onChange={(e) => setCu(e.target.value)} placeholder="/data-bundles" /></Field>
              <button className="btn btn-dark btn-sm" disabled={!!busy || !ct.trim() || !cb.trim() || !st.marketing} onClick={async () => {
                if (!confirm(`Send this to ${st.marketing} phone${st.marketing === 1 ? '' : 's'} now?`)) return;
                setBusy('custom'); setMsg(null);
                try { const r = await post('/api/admin/push/send-custom', { title: ct, body: cb, ...(cu.trim() ? { url: cu.trim() } : {}) }); setMsg(`Sent to ${r.sent} of ${r.devices} phones.`); setCt(''); setCb(''); setCu(''); reload(); }
                catch (e) { setMsg(errMsg(e)); } finally { setBusy(null); }
              }}>{busy === 'custom' ? <Spinner /> : 'Send my message now'}</button>
            </div>
          )}
        </>
      )}
    </Panel>
  );
}

/** Accessible on/off switch (a real checkbox underneath). */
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
