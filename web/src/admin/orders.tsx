import { useEffect, useState, type ReactNode } from 'react';
import { post } from '../lib/api';
import { NETWORK_META, dateTime, ghs } from '../lib/format';
import { Link, navigate, useLocation, usePageTitle } from '../lib/router';
import { Alert, CopyButton, Field, Input, Loading, Modal, NetworkBadge, StatusPill, Spinner, Textarea, errMsg } from '../components/ui';
import { RepeatMark } from './marks';
import { Pager, Panel, useLoad } from './common';
import { OrderCard, Hl, type OrderCardData } from '../components/OrderCard';
import { IcBack, IcCheckCircle, IcChat } from '../components/icons';
import { BulkBar, BulkResult, OrderActionModal, type BulkAction } from './power';
import { useApp } from '../lib/app-state';
import { ReportToSupplierModal } from './complaints';

// What the customer sees for each internal status (the four delivery words once paid).
const CUSTOMER_WORD: Record<string, [string, string]> = {
  pending_payment: ['pending_payment', 'Awaiting payment'], payment_failed: ['payment_failed', 'Payment failed'], expired: ['expired', 'Not paid'],
  paid: ['sending', 'Sending'], queued: ['sending', 'Sending'], processing: ['sending', 'Sending'], needs_review: ['registering', 'Reviewing'],
  successful: ['delivered', 'Delivered'], failed: ['sending', 'Pending'], refund_pending: ['failed', 'Refund on the way'], refunded: ['failed', 'Refunded'],
};

const STATUSES = ['pending_payment', 'paid', 'queued', 'processing', 'needs_review', 'successful', 'failed', 'refund_pending', 'refunded', 'payment_failed', 'expired'];

const UNPAID = ['pending_payment', 'payment_failed', 'expired'];
/** "I paid but it does not show": asks Paystack about this order. It is only marked paid when Paystack confirms it. */
function VerifyPayment({ reference, onDone }: { reference: string; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string; similar?: any[]; amount?: number } | null>(null);
  const check = async (e: { stopPropagation: () => void }) => {
    e.stopPropagation(); setBusy(true); setNote(null);
    try {
      const r = await post<{ result: string; similar?: any[]; amountMinor?: number }>(`/api/admin/orders/${reference}/verify-payment`, {});
      const paid = ['confirmed', 'already_paid', 'already_confirmed'].includes(r.result);
      setNote(paid ? { ok: true, text: 'Paystack confirms the payment. The order is being sent now.' }
        : r.result === 'amount_mismatch' ? { ok: false, text: 'Paystack has a payment, but the amount is different. The order was put in review.' }
          : r.result === 'no_payment_started' ? { ok: false, text: 'Not paid: the customer never started a payment for this order.' }
            : r.result === 'still_pending' ? { ok: false, text: 'Not paid yet: Paystack is still waiting for the customer to approve it.' }
              : { ok: false, text: 'NOT PAID. Paystack says the customer did not finish this payment (it shows as Abandoned or Failed there). No money reached you, so do not refund it. We keep asking Paystack for 3 days: if the money shows, the order is sent by itself.', similar: r.similar, amount: r.amountMinor });
      if (paid || r.result === 'amount_mismatch') setTimeout(onDone, 1800);
    } catch (x) { setNote({ ok: false, text: errMsg(x) }); } finally { setBusy(false); }
  };
  return (
    <div style={{ marginTop: 8 }} onClick={(e) => e.stopPropagation()}>
      <button type="button" className="btn btn-dark btn-sm" disabled={busy} onClick={check}>{busy ? <Spinner /> : 'Verify payment'}</button>
      {note && <div style={{ marginTop: 8 }}><Alert kind={note.ok ? 'success' : 'info'}>{note.text}</Alert>
        {!!note.similar?.length && <div className="card-soft" style={{ marginTop: 8 }}><b className="small">Customer shows you a MoMo message for {ghs(note.amount ?? 0)}?</b>
          <p className="small muted" style={{ margin: '4px 0 8px' }}>These orders of the same amount were paid near that time. The message may be for one of them. Compare the time, and ask the customer about the number.</p>
          {note.similar.map((x) => <div key={x.reference} className="small" style={{ padding: '6px 0', borderTop: '1px solid var(--line)' }}><Link to={`/admin/orders/${x.reference}`} className="link mono">{x.reference}</Link> · {x.product} to <b className="mono">{x.phone}</b><br />Paid {dateTime(x.paidAt)} · {x.deliveredAt ? `Delivered ${dateTime(x.deliveredAt)}` : 'Not delivered yet'}</div>)}
        </div>}</div>}
    </div>
  );
}

export function OrdersPage({ queue }: { queue?: 'manual' | 'review' | 'failed' | 'cancelled' | 'trial' }) {
  const { search } = useLocation();
  const q2 = queue || (search.get('queue') as any) || '';
  usePageTitle(q2 === 'manual' ? 'Manual delivery queue' : q2 === 'review' ? 'Needs review' : q2 === 'failed' ? 'Failed orders' : q2 === 'cancelled' ? 'Cancelled by agents' : 'Orders');
  const [status, setStatus] = useState(() => (!queue && search.get('status') === 'processing' ? 'processing' : ''));
  const [network, setNetwork] = useState('');
  const [seller, setSeller] = useState('');
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  const [page, setPage] = useState(1);
  const [hideTest, setHideTest] = useState(false);
  // Search as you type (no Enter needed): wait a moment after the last key, then filter.
  useEffect(() => { const t = setTimeout(() => { const v = q.trim(); setTerm((cur) => { if (cur !== v) setPage(1); return v; }); }, 350); return () => clearTimeout(t); }, [q]);
  const params = new URLSearchParams({ page: String(page) });
  if (status) params.set('status', status);
  if (network) params.set('network', network);
  if (seller) params.set('seller', seller);
  if (term) params.set('q', term);
  if (q2) params.set('queue', q2);
  if (hideTest) params.set('test', '0');
  const { data, error, loading, reload } = useLoad<any>(`/api/admin/orders?${params}`);
  const { user } = useApp();
  const canBulk = !!user?.permissions.includes('orders.fulfil');
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [act, setAct] = useState<BulkAction | null>(null);
  useEffect(() => { const t = window.setInterval(() => { if (document.visibilityState === 'visible') reload(); }, 12_000); return () => clearInterval(t); }, [reload]); // statuses update by themselves
  const sendOpts = useLoad<any>(canBulk ? '/api/admin/send-options' : null);
  const liveSups: any[] = canBulk ? (sendOpts.data?.suppliers || []).filter((x: any) => x.isEnabled) : [];
  const [quick, setQuick] = useState<{ ref: string; supplier: any } | null>(null);
  const [res, setRes] = useState<any>(null);
  const tog = (ref: string, on: boolean) => { const n = new Set(sel); if (on) n.add(ref); else n.delete(ref); setSel(n); };
  return (
    <>
      <div className="admin-head">
        <h1>{q2 === 'manual' ? 'Manual delivery queue' : q2 === 'review' ? 'Needs review' : q2 === 'failed' ? 'Failed orders' : q2 === 'escalated' ? 'Escalated orders' : q2 === 'cancelled' ? 'Cancelled by agents' : q2 === 'trial' ? 'Trial orders (unverified numbers)' : 'Orders'}</h1>
        <div className="row" style={{ gap: 8 }}>{q2 === 'trial' ? <Link to="/admin/orders" className="btn btn-light btn-sm">All orders</Link> : <Link to="/admin/orders?queue=trial" className="btn btn-light btn-sm">Trial orders</Link>}<button className="btn btn-light btn-sm" onClick={reload}>{loading ? <Spinner /> : 'Refresh'}</button></div>
      </div>
      {q2 === 'trial' && <Alert kind="info">Orders up to 1GB placed to unverified numbers after the customer accepted the warning. If one fails, open it, send it to another supplier, or mark it refunded after you send the money. Once one is delivered, the number becomes verified by itself.</Alert>}
      {q2 === 'manual' && <Alert kind="info">Paid orders waiting for an admin to deliver them. Newest first. Only record a delivery after the recipient actually received it.</Alert>}
      {q2 === 'cancelled' && <Alert kind="info">Held orders that an agent cancelled for a refund, newest first. Each shows who cancelled. Open the order to approve the refund request.</Alert>}
      {q2 === 'review' && <Alert kind="warn">These orders have an uncertain supplier result or a payment issue. Check with the supplier or Paystack before marking them delivered or failed. Never send them again blindly.</Alert>}
      <div className="toolbar" style={{ marginTop: 12 }}>
        <form style={{ display: 'contents' }} onSubmit={(e) => { e.preventDefault(); setTerm(q.trim()); setPage(1); }}>
          <input className="input" placeholder="Search order number, phone, email, store or supplier ref" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search orders" />
        </form>
        {!q2 && <select className="select" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} aria-label="Status"><option value="">All statuses</option><option value="unpaid">unpaid (never paid: all kinds)</option>{STATUSES.map((s) => <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>)}</select>}
        <select className="select" value={network} onChange={(e) => { setNetwork(e.target.value); setPage(1); }} aria-label="Network"><option value="">All networks</option><option value="MTN">MTN</option><option value="TELECEL">Telecel</option><option value="AT">AT</option></select>
        <select className="select" value={seller} onChange={(e) => { setSeller(e.target.value); setPage(1); }} aria-label="Sold by"><option value="">Sold by: everyone</option><option value="main">Main website only</option><option value="store">All agent and sub-agent stores</option>{(data?.sellers || []).map((x: any) => <option key={x.id} value={String(x.id)}>{x.reseller ? 'Sub-Agent' : 'Agent'}: {x.name}</option>)}</select>
        <label className="check small" style={{ alignItems: 'center' }}><input type="checkbox" checked={hideTest} onChange={(e) => setHideTest(e.target.checked)} />Hide test</label>
      </div>
      {error && <Alert>{error}</Alert>}
      <BulkResult r={res} onClose={() => setRes(null)} />
      {!data ? <Loading /> : data.orders.length === 0 ? <div className="panel empty">{q2 ? 'Nothing waiting here.' : 'No orders match.'}</div> : (
        <>
        <div className="only-narrow ocard-list">{data.orders.map((o: any) => (
          <OrderCard key={o.reference} hl={term} onOpen={() => navigate(`/admin/orders/${o.reference}`)} check={canBulk ? { checked: sel.has(o.reference), onChange: (on) => tog(o.reference, on) } : undefined}
            o={{ reference: o.reference, network: o.network, product: o.product, status: o.status, totalMinor: o.totalMinor, phone: o.recipientPhone, createdAt: o.createdAt, deliveredAt: o.deliveredAt, supplierReference: o.supplierReference, payRef: o.payRef, paidAt: o.paidAt, gb: o.gb, soldBy: o.store ? `${o.store} (${o.sellerRole || 'store'})` : 'Main site', note: o.cancelledBy ? `Cancelled by ${o.cancelledBy}` : null } as OrderCardData}>
            <RepeatMark r={o.repeat} />
            {UNPAID.includes(o.status) && <VerifyPayment reference={o.reference} onDone={reload} />}
            {(o.status === 'failed' || (['needs_review', 'queued'].includes(o.status) && o.paidAt) || (o.status === 'processing' && o.paidAt && Date.now() - new Date(o.paidAt).getTime() > 86_400_000)) && <button type="button" className="btn btn-light btn-sm" style={{ marginTop: 8 }} onClick={(e) => { e.stopPropagation(); navigate(`/admin/orders/${o.reference}?do=refund`); }}>Refund</button>}
            {canBulk && liveSups.length > 0 && ['needs_review', 'queued', 'failed', 'paid'].includes(o.status) && <QuickSend ref0={o.reference} sups={liveSups} onPick={(sp) => setQuick({ ref: o.reference, supplier: sp })} />}
          </OrderCard>
        ))}</div>
        <div className="table-wrap only-wide">
          <table className="table">
            <thead><tr>{canBulk && <th style={{ width: 36 }}><input type="checkbox" aria-label="Select all on this page" checked={data.orders.length > 0 && data.orders.every((o: any) => sel.has(o.reference))} onChange={(e) => { const n = new Set(sel); data.orders.forEach((o: any) => (e.target.checked ? n.add(o.reference) : n.delete(o.reference))); setSel(n); }} /></th>}<th>Reference</th><th>Customer</th><th>Recipient</th><th>Network</th><th>Product</th><th>Sold by</th><th className="num">Paid</th><th>Payment</th><th>Delivery</th><th>Supplier ref</th><th>Placed</th><th>Delivered</th><th>Updated</th></tr></thead>
            <tbody>{data.orders.map((o: any) => (
              <tr key={o.reference} className={`clickable ${sel.has(o.reference) ? 'selected' : ''}`} onClick={() => navigate(`/admin/orders/${o.reference}`)}>
                {canBulk && <td onClick={(e) => e.stopPropagation()}><input type="checkbox" aria-label={`Select ${o.reference}`} checked={sel.has(o.reference)} onChange={(e) => tog(o.reference, e.target.checked)} /></td>}
                <td className="mono nowrap"><Hl text={o.reference} term={term} /> {o.isTest && <span className="tag-test">TEST</span>} {o.investigating && <span className="pill pill-warn">Investigating</span>} {o.escalated && <span className="pill pill-danger">Escalated</span>}{o.cancelledBy && <div className="tiny muted" style={{ fontFamily: 'var(--font)' }}>Cancelled by {o.cancelledBy}</div>}</td>
                <td>{o.customer}<div className="tiny muted">{o.customerEmail}</div></td>
                <td className="nowrap"><Hl text={o.recipientPhone} term={term} /></td>
                <td><NetworkBadge code={o.network} size="sm" /></td>
                <td>{o.product}<RepeatMark r={o.repeat} /></td>
                <td className="small">{o.store ? <><b>{o.store}</b><div className="tiny muted">{o.sellerRole}{o.parentStore ? ` of ${o.parentStore}` : ''}</div></> : <span className="muted">Main site</span>}</td>
                <td className="num nowrap">{ghs(o.totalMinor)}</td>
                <td><StatusPill status={o.paymentStatus === 'none' ? 'initialized' : o.paymentStatus} label={o.paymentStatus === 'none' ? 'None' : o.paymentStatus === 'wallet' ? 'Wallet' : undefined} /></td>
                <td><StatusPill status={o.status} label={o.status === 'expired' ? 'Not paid' : undefined} /></td>
                <td className="mono tiny">{o.supplierReference || '—'}</td>
                <td className="nowrap small">{dateTime(o.createdAt)}</td>
                <td className="nowrap small">{o.deliveredAt ? dateTime(o.deliveredAt) : <span className="muted">—</span>}</td>
                <td className="nowrap small">{dateTime(o.updatedAt)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
        </>
      )}
      {data && <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />}
      <BulkBar count={sel.size} onClear={() => setSel(new Set())} onAction={setAct} actions={liveSups.length ? ['send_to', 'sending', 'registering', 'delivered', 'failed'] : ['sending', 'registering', 'delivered', 'failed']} extra={<button className="btn btn-sm btn-yellow" onClick={() => {
        // The ticked orders' recipient numbers go to the Messages page, which sends from the shop's SMS sender name.
        const phones = [...new Set((data?.orders || []).filter((o: any) => sel.has(o.reference)).map((o: any) => o.recipientPhone).filter(Boolean))];
        try { sessionStorage.setItem('dd_msg_phones', JSON.stringify(phones.slice(0, 300))); } catch { /* ignore */ }
        navigate('/admin/messages?aud=phones&msg=orders');
      }}>Send SMS</button>} />
      {act && <OrderActionModal refs={[...sel]} action={act} suppliers={liveSups} onClose={() => setAct(null)} onDone={(r) => { setRes(r); setAct(null); setSel(new Set()); reload(); }} />}
      {quick && <OrderActionModal refs={[quick.ref]} action="send_to" suppliers={[quick.supplier]} onClose={() => setQuick(null)} onDone={(r) => { setRes(r); setQuick(null); reload(); }} />}
    </>
  );
}

type ActionKind = 'markrefund' | 'refundneeded' | 'investigate' | 'endinvestigate' | 'verifyalways' | 'deliver' | 'fail' | 'retry' | 'refund' | 'escalate' | 'reconcile' | 'message' | 'registering' | null;

export function OrderDetailPage({ reference }: { reference: string }) {
  usePageTitle(`Order ${reference}`);
  const { data, error, reload } = useLoad<any>(`/api/admin/orders/${encodeURIComponent(reference)}`);
  const [action, setAction] = useState<ActionKind>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [ctl, setCtl] = useState<BulkAction | null>(null);
  const sups = useLoad<any>('/api/admin/holds');
  const [report, setReport] = useState(false);
  const supList = useLoad<any>('/api/admin/supplier-complaints');
  // Arriving from the orders list with the "Refund" shortcut: open the refund box straight away.
  const { search } = useLocation();
  const wantRefund = search.get('do') === 'refund';
  const [shortcutDone, setShortcutDone] = useState(false);
  const [handId, setHandId] = useState<number | null>(null);
  useEffect(() => {
    if (!wantRefund || shortcutDone || !data) return;
    setShortcutDone(true);
    if (data.actions?.refund && !data.order.free_code_id) setAction('refund'); else if (data.actions?.refundNeeded) setAction('refundneeded');
    else setFlash('A refund cannot be marked on this order right now. It may already have a refund request, or the supplier is still sending it.');
  }, [wantRefund, shortcutDone, data]);
  if (error) return <Alert>{error}</Alert>;
  if (!data) return <Loading />;
  const o = data.order; const a = data.actions;
  const openRefund = data.refunds.find((r: any) => ['requested', 'approved', 'processing'].includes(r.status));
  const done = (msg: string) => { setAction(null); setFlash(msg); reload(); };
  return (
    <>
      <button className="btn btn-ghost btn-sm" onClick={() => history.length > 1 ? history.back() : navigate('/admin/orders')} style={{ paddingLeft: 0 }}><IcBack width={18} height={18} />Back</button>
      <RepeatMark r={o.repeat} />
      <div className="admin-head">
        <div><div className="row" style={{ gap: 8 }}><h1 className="mono">{o.reference}</h1><CopyButton text={o.reference} /></div><div className="row small" style={{ marginTop: 6, gap: 8 }}><StatusPill status={o.status} label={o.statusLabel} />{o.is_test && <span className="tag-test">TEST ORDER</span>}{o.escalated && <span className="pill pill-danger">Escalated</span>}<span className="muted">Created {dateTime(o.created_at)}</span></div></div>
        <div className="row">
          {UNPAID.includes(o.status) && <VerifyPayment reference={o.reference} onDone={reload} />}
          {a.markSending && <button className="btn btn-yellow btn-sm" onClick={() => setAction('sending')}>It is sending</button>}
          {a.recordDelivery && <button className="btn btn-yellow btn-sm" onClick={() => setAction('deliver')}>{a.supplierCheckRequired ? 'Confirm delivered' : 'Record delivery'}</button>}
          {a.markFailed && <button className="btn btn-light btn-sm" onClick={() => setAction('fail')}>Mark failed</button>}
          <button className="btn btn-light btn-sm" onClick={() => setReport(true)}>Report to supplier</button>
          {a.setRegistering && <button className="btn btn-light btn-sm" onClick={() => setAction('registering')}>Set to Reviewing</button>}
          {a.sendAgain && <button className="btn btn-light btn-sm" onClick={() => setCtl('sending')}>Send again (Sending)</button>}
          {a.sendAgain && <button className="btn btn-light btn-sm" onClick={() => setCtl('send_to')}>Send to a supplier</button>}
          {a.cancel && <button className="btn btn-light btn-sm danger-text" onClick={() => setCtl('cancel')}>Cancel and refund</button>}
          {a.retry && <button className="btn btn-dark btn-sm" onClick={() => setAction('retry')}>Retry delivery</button>}
          {a.refund && !o.free_code_id && <button className="btn btn-dark btn-sm" onClick={() => setAction('refund')}>Refund (send the money)</button>}
          {o.status === 'failed' && !o.free_code_id && <button className="btn btn-light btn-sm" onClick={() => { setHandId(null); setAction('markrefund'); }}>{a.refundByHand ? 'I have sent the money' : 'Mark refunded (sent by hand)'}</button>}
          {a.refundNeeded && <button className={`btn btn-sm ${a.refundByHand ? 'btn-dark' : 'btn-light'}`} onClick={() => setAction('refundneeded')}>{o.payment_source === 'wallet' ? 'Refund needed' : a.refundByHand ? 'Refund by MoMo' : 'Ask for transaction ID'}</button>}
          {a.investigate && !o.investigating_at && <button className="btn btn-light btn-sm" onClick={() => setAction('investigate')}>Under investigation</button>}
          {a.investigate && o.investigating_at && <button className="btn btn-light btn-sm" onClick={() => setAction('endinvestigate')}>End investigation</button>}
          {o.kind === 'data' && <button className="btn btn-light btn-sm" onClick={() => setAction('verifyalways')}>Always verify this number</button>}
          {a.reconcile && <button className="btn btn-light btn-sm" onClick={() => setAction('reconcile')}>Check Paystack / supplier</button>}
          <button className="btn btn-yellow btn-sm" onClick={() => setAction('message')}><IcChat width={16} height={16} /> Message customer</button>
          {!o.escalated && <button className="btn btn-ghost btn-sm" onClick={() => setAction('escalate')}>Escalate</button>}
        </div>
      </div>
      {flash && <div style={{ marginBottom: 12 }}><Alert kind="success">{flash}</Alert></div>}
      {ctl && <OrderActionModal refs={[o.reference]} action={ctl} suppliers={sups.data?.suppliers} onClose={() => setCtl(null)} onDone={(r) => { setCtl(null); done('Done. The customer sees the change now.'); }} />}
      <div className="cust-sees small"><span className="muted">Customer sees:</span> <StatusPill status={CUSTOMER_WORD[o.status]?.[0] || 'neutral'} label={o.status === 'failed' && openRefund ? (o.payment_source !== 'wallet' && !openRefund.payout_momo && (a.refundByHand || !openRefund.proof_txn) ? 'Refund: send your details' : o.payment_source === 'wallet' ? 'Refund to wallet' : 'Refund coming') : CUSTOMER_WORD[o.status]?.[1] || o.statusLabel} /></div>
      {o.free_code_id && ['failed', 'needs_review', 'refunded'].includes(o.status) && <div style={{ marginBottom: 12 }}><Alert kind="info"><b>This was free data. No customer paid for it, so there is nothing to refund.</b>{o.status === 'refunded' ? ' It is closed.' : ' If it was won on the wheel, the winner can claim it again with another number, and this order then closes by itself.'}</Alert></div>}
      {o.status === 'needs_review' && <div style={{ marginBottom: 12 }}><Alert kind="warn">This order needs investigation. {a.supplierCheckRequired ? 'The last supplier request has an unknown result — it may have been delivered. Check the supplier portal for the request ID below before choosing “Confirm delivered” or “Mark failed”.' : 'Read the history below to see why.'}</Alert></div>}

      <div className="grid-2" style={{ gap: 16, alignItems: 'start' }}>
        <Panel title="Order">
          <dl className="kv">
            <dt>Recipient</dt><dd className="row" style={{ gap: 8 }}><b>{o.recipient_phone}</b><NetworkBadge code={o.network_code} size="sm" />{NETWORK_META[o.network_code]?.name}</dd>
            <dt>Product</dt><dd>{o.product_snapshot?.name}{o.kind === 'airtime' ? ` · ${ghs(o.face_value_minor)} airtime` : o.product_snapshot?.validity_label ? ` · ${o.product_snapshot.validity_label}` : ''}</dd>
            <dt>Customer</dt><dd>{o.customer_id ? <Link to={`/admin/customers/${o.customer_id}`} className="link">{o.customer_name}</Link> : 'Guest'} · {o.contact_email}{o.contact_phone ? ` · ${o.contact_phone}` : ''}</dd>
            <dt>Price / fee</dt><dd>{ghs(o.price_minor)} + {ghs(o.fee_minor)}</dd>
            <dt>Total paid</dt><dd><b>{ghs(o.total_minor)}</b></dd>
            <dt>Paid with</dt><dd>{o.payment_source === 'wallet' ? <StatusPill status="wallet" label="Customer wallet" /> : 'Paystack (Mobile Money / card)'}</dd>
            <dt>Supplier cost</dt><dd>{o.actual_cost_minor !== null ? ghs(o.actual_cost_minor) : o.expected_cost_minor !== null ? `${ghs(o.expected_cost_minor)} (expected)` : <span className="muted">Not recorded</span>}</dd>
            <dt>Margin</dt><dd>{(o.actual_cost_minor ?? o.expected_cost_minor) !== null ? ghs(o.total_minor - (o.actual_cost_minor ?? o.expected_cost_minor)) : '—'}</dd>
            <dt>Fulfilment</dt><dd style={{ textTransform: 'capitalize' }}>{o.fulfilment_mode}{o.supplier_reference ? ` · ref ${o.supplier_reference}` : ''}</dd>
            {o.via_store && <><dt>Store</dt><dd><Link to={`/admin/agents/${o.agent_id}`} className="link">{o.agent_store}</Link> · agent profit {ghs(o.agent_profit_minor)}{o.parent_store ? ` · ${o.parent_store} earns ${ghs(o.parent_profit_minor)}` : ''}</dd></>}
            {o.agent_code && !o.via_store && <><dt>Agent</dt><dd>{o.agent_code} · commission {ghs(o.agent_commission_minor)}</dd></>}
            {o.cancelled_at && <><dt>Cancelled</dt><dd>By {o.cancelled_by_name || 'agent'} · {dateTime(o.cancelled_at)}</dd></>}
            <dt>Paid at</dt><dd>{dateTime(o.paid_at)}</dd>
            <dt>Delivered at</dt><dd>{dateTime(o.delivered_at)}</dd>
            <dt>Client IP</dt><dd className="mono tiny">{o.client_ip || '—'}</dd>
          </dl>
        </Panel>
        <div>
          {data.record && (
            <Panel title="Record to cross-check with Paystack">
              {(() => {
                const r = data.record; const pay = r.paystack.find((p: any) => p.status === 'success') || r.paystack[r.paystack.length - 1];
                const text = [`Order ${r.reference} (${r.status})`, `Placed: ${dateTime(r.placedAt)}`, r.paymentSource === 'wallet' ? 'Paid from wallet' : `Paystack ref: ${pay?.reference || 'none'} (${pay?.status || 'no payment'})`, `Amount: ${ghs(pay?.amountMinor ?? r.amountMinor)}`, `Paid at: ${dateTime(pay?.paidAt || r.paidAt)}`, `Bundle: ${r.network} ${r.gb ?? '?'}GB to ${r.recipient}`, ...r.supplier.map((x: any) => `Supplier ${x.attemptNo}: ${x.supplier} ${x.supplierReference || x.requestId} (${x.status})`)].join('\n');
                return (<>
                  <pre className="small" style={{ whiteSpace: 'pre-wrap', margin: 0, fontFamily: 'inherit' }}>{text}</pre>
                  <div style={{ marginTop: 8 }}><CopyButton text={text} /></div>
                  <div className="tiny muted" style={{ marginTop: 6 }}>Saved automatically from Paystack and the supplier. A copy is also stored in the history when an order needs attention.</div>
                </>);
              })()}
            </Panel>
          )}
          <Panel title="Payments">
            {data.payments.length === 0 ? <div className="small muted">No payment attempts.</div> : data.payments.map((p: any) => (
              <div key={p.id} className="list-row" style={{ alignItems: 'flex-start' }}>
                <div style={{ flex: 1, minWidth: 0 }}><div className="mono small">{p.provider_reference}</div><div className="tiny muted">{p.provider}{p.is_test ? ' (test)' : ''} · {p.channel || 'channel n/a'} · {p.gateway_response || '—'} · verified {dateTime(p.verified_at)}</div></div>
                <div style={{ textAlign: 'right' }}><b>{ghs(p.amount_minor)}</b><div><StatusPill status={p.status} /></div>{p.provider_fees_minor !== null && <div className="tiny muted">fee {ghs(p.provider_fees_minor)}</div>}</div>
              </div>
            ))}
          </Panel>
          <Panel title="Supplier requests">
            {data.attempts.length === 0 ? <div className="small muted">{o.fulfilment_mode === 'manual' ? 'Manual delivery — no supplier requests.' : 'No supplier requests yet.'}</div> : data.attempts.map((x: any) => (
              <div key={x.id} className="list-row" style={{ alignItems: 'flex-start' }}>
                <div style={{ flex: 1, minWidth: 0 }}><div className="small"><b>#{x.attempt_no}</b> {x.supplier_name} · request <span className="mono">{x.request_id}</span></div><div className="tiny muted">{x.supplier_reference ? `Supplier ref ${x.supplier_reference} · ` : ''}{x.error_message || x.response_summary?.message || ''} · {dateTime(x.started_at)}</div></div>
                <StatusPill status={x.status} />
              </div>
            ))}
          </Panel>
          {data.refunds.length > 0 && (
            <Panel title="Refunds">
              {data.refunds.map((r: any) => (
                <div key={r.id} className="list-row" style={{ alignItems: 'flex-start' }}>
                  <div style={{ flex: 1 }}><div className="small">{r.reason}</div>{r.status === 'requested' && !r.payout_momo && (a.refundByHand || !r.proof_txn) && o.status === 'failed' && o.payment_source !== 'wallet' && <div className="small" style={{ marginTop: 2 }}>Waiting for the customer to send their {a.refundByHand ? 'Mobile Money number' : 'transaction ID'}.</div>}{(r.payout_momo || r.payout_name) && <div className="small" style={{ marginTop: 2 }}>Send to: <b className="mono">{r.payout_momo}</b> · {r.payout_name}</div>}{(r.proof_time || r.proof_txn) && <div className="small" style={{ marginTop: 2 }}>Customer says they paid{r.proof_time ? <> at <b>{r.proof_time}</b></> : ''}{r.proof_txn ? <> · MoMo ID <b className="mono">{r.proof_txn}</b></> : ''}. We recorded the payment at <b>{o.paid_at ? dateTime(o.paid_at) : 'unknown'}</b>. Compare with your Paystack dashboard before sending money.</div>}
                  <div className="tiny muted">{r.requested_by_type} request · {dateTime(r.created_at)}{r.reviewed_by ? ` · by ${r.reviewed_by}` : ''}{r.notes ? ` · ${r.notes}` : ''}</div>
                    {r.status === 'requested' && a.refundByHand && (r.reason.startsWith('Duplicate') || o.status === 'failed') && <div style={{ marginTop: 8 }}><button className="btn btn-dark btn-sm" onClick={() => { setHandId(r.reason.startsWith('Duplicate') ? r.id : null); setAction('markrefund'); }}>I have sent the money</button></div>}
                    {r.status === 'requested' && o.status === 'successful' && !r.reason.startsWith('Duplicate') && <div className="row" style={{ marginTop: 8, gap: 8 }}><span className="rf-done"><IcCheckCircle width={18} height={18} aria-hidden="true" />Already delivered</span><button className="btn btn-light btn-sm" onClick={async () => { try { await post(`/api/admin/refunds/${r.id}/reject`, { note: 'The order was already delivered' }); done('Request closed. No money was sent.'); } catch (e) { setFlash(errMsg(e)); } }}>Close request</button></div>}
                    {r.status === 'requested' && a.refund !== undefined && (r.reason.startsWith('Duplicate') || o.status === 'failed') && <RefundApprove reference={o.reference} refundId={r.id} wallet={o.payment_source === 'wallet'} byHand={!!a.refundByHand} onDone={done} />}
                  </div>
                  <div style={{ textAlign: 'right' }}><b>{ghs(r.amount_minor)}</b><div><StatusPill status={r.status} /></div></div>
                </div>
              ))}
            </Panel>
          )}
          {data.tickets.length > 0 && <Panel title="Support tickets">{data.tickets.map((t: any) => <Link key={t.reference} to={`/admin/support/${t.reference}`} className="list-row"><span className="mono small">{t.reference}</span><span style={{ flex: 1 }}>{t.subject}</span><StatusPill status={t.status} /></Link>)}</Panel>}
        </div>
      </div>

      <Panel title="History (permanent record)">
        <ul className="event-list">
          {data.events.map((e: any) => (
            <li key={e.id}>
              <div className="row between"><b>{e.message}</b><span className="tiny muted nowrap">{dateTime(e.created_at)}</span></div>
              <div className="tiny muted">{e.actor_type === 'admin' ? `By ${e.actor_name || 'admin'}` : e.actor_type.replace('_', ' ')}{e.from_status ? ` · ${e.from_status.replace(/_/g, ' ')} → ${e.to_status?.replace(/_/g, ' ')}` : ''}</div>
            </li>
          ))}
        </ul>
      </Panel>

      {action === 'deliver' && <DeliverModal o={o} unknown={a.supplierCheckRequired} onClose={() => setAction(null)} onDone={() => done('Delivery recorded.')} />}
      {action === 'fail' && <FailModal o={o} unknown={a.supplierCheckRequired} onClose={() => setAction(null)} onDone={() => done('Order marked as failed.')} />}
      {action === 'markrefund' && <ReasonAction title="Mark as refunded" label="How you refunded (for example: MoMo to 0551234567, ref 123)" confirmLabel="Mark refunded" onClose={() => setAction(null)} body={<Alert kind="warn">Only tap this after you have really sent <b>{ghs(handId ? data.refunds.find((x: any) => x.id === handId)?.amount_minor ?? o.total_minor : o.total_minor)}</b> back{openRefund?.payout_momo ? <> to <b className="mono">{openRefund.payout_momo}</b>{openRefund.payout_name ? ` (${openRefund.payout_name})` : ''}</> : ' to the customer'}. It will show as Refunded.</Alert>} run={(note) => post(`/api/admin/orders/${o.reference}/mark-refunded`, { note, ...(handId ? { refund_id: handId } : {}) })} onDone={() => done('Saved. The customer sees Refunded.')} />}
      {action === 'refundneeded' && <ReasonAction title={o.payment_source === 'wallet' ? 'Refund needed' : a.refundByHand ? 'Refund by MoMo' : 'Ask for transaction ID'} label="Why a refund is needed (the customer sees this)" confirmLabel="Mark refund needed" onClose={() => setAction(null)} body={<Alert kind="info">{o.status === 'failed' ? '' : <><b>Only tap this if the order was NOT delivered. Check with the supplier first.</b> The order will be marked failed. </>}{o.payment_source === 'wallet' ? 'The customer is told now. To pay, open the refund on this page and tap Approve: the money goes to their wallet.' : a.refundByHand ? 'The customer is told now and asked for their Mobile Money number. You get an alert when they send it.' : 'The customer is told now and asked for the transaction ID. When they send it, open Cancelled & refunds and tap Approve and send.'} Their agent is told too. <b>This does not send any money.</b>{o.status === 'failed' && a.refund ? ' To send it now through Paystack or to the wallet, close this and tap Refund (send the money).' : ''}{a.refundByHand && <> When you have sent the money, tap <b>I have sent the money</b>.</>}</Alert>} run={(note) => post(`/api/admin/orders/${o.reference}/refund-needed`, { note, supplierChecked: true })} onDone={() => done('Done. The customer has been told. ' + (a.refundByHand ? 'When they send their MoMo number you see it on this page. Send the money, then tap I have sent the money.' : 'No money has been sent yet: tap Refund (send the money) to pay it back now.'))} />}
      {action === 'investigate' && <ReasonAction title="Under investigation" label="What are you checking?" confirmLabel="Mark under investigation" onClose={() => setAction(null)} body={<p className="small" style={{ margin: 0 }}>The customer will see <b>Under investigation</b> on their order page.</p>} run={(note) => post(`/api/admin/orders/${o.reference}/investigate`, { on: true, note })} onDone={() => done('Order is now under investigation.')} />}
      {action === 'endinvestigate' && <ReasonAction title="End investigation" label="What did you find?" confirmLabel="End investigation" onClose={() => setAction(null)} run={(note) => post(`/api/admin/orders/${o.reference}/investigate`, { on: false, note })} onDone={() => done('Investigation ended.')} />}
      {action === 'verifyalways' && <ReasonAction title="Always verify this number" label="Note (why)" confirmLabel="Verify always" onClose={() => setAction(null)} body={<p className="small">{o.recipient_phone} will always be treated as verified and customers can buy for it without the warning.</p>} run={(note) => post('/api/admin/numbers/verified', { phone: o.recipient_phone, note })} onDone={() => done('Number is verified always.')} />}
      {action === 'message' && <MessageCustomer reference={o.reference} onClose={() => setAction(null)} />}
      {action === 'sending' && <SendingAction o={o} supplier={data.attempts[data.attempts.length - 1]?.supplier_name} known={data.attempts[data.attempts.length - 1]?.supplier_reference} onClose={() => setAction(null)} onDone={(t) => done(t ? 'Moved to Sending. It turns to Delivered by itself.' : 'Moved to Sending. When it is delivered, tap Confirm delivered.')} />}
      {action === 'retry' && <SimpleAction title="Retry delivery" onClose={() => setAction(null)} confirmLabel="Retry now" body={<p>The previous supplier request was a confirmed failure, so it is safe to try again. A new request will be created (or it goes to the manual queue if no supplier is connected).</p>} run={() => post(`/api/admin/orders/${o.reference}/retry`)} onDone={() => done('Retry queued.')} />}
      {action === 'refund' && (a.refundToWallet
        ? <ReasonAction title="Refund to the customer's wallet" label="Reason for refund (the customer sees this)" confirmLabel={`Refund ${ghs(o.total_minor)} to wallet`} onClose={() => setAction(null)} body={<Alert kind="warn">Only refund if you are sure the top-up was NOT delivered. This order was paid from the wallet, so the money goes straight back into the customer's wallet.</Alert>} run={(reason) => post(`/api/admin/orders/${o.reference}/refund`, { reason })} onDone={() => done('Refunded to the customer\'s wallet.')} />
        : <ReasonAction title="Refund this order" label="Reason for refund (the customer sees this)" confirmLabel={`Refund ${ghs(o.total_minor)} via Paystack`} onClose={() => setAction(null)} body={<Alert kind="warn">Only refund if you are sure the top-up was NOT delivered. This sends the money back to the customer through Paystack.</Alert>} run={(reason) => post(`/api/admin/orders/${o.reference}/refund`, { reason })} onDone={() => done('Refund submitted to Paystack. It will show as completed once Paystack confirms.')} />)}
      {report && supList.data && <ReportToSupplierModal suppliers={supList.data.suppliers} supplierId={[...(data.attempts || [])].reverse().find((x: any) => x.supplier_id)?.supplier_id ?? null} orderReference={o.reference} onClose={() => setReport(false)} onDone={() => { setReport(false); setFlash('Complaint saved. Open Report to supplier to send it.'); }} />}
      {action === 'registering' && <ReasonAction title="Set to Reviewing" label="Note (recorded in the history)" confirmLabel="Set to Reviewing" onClose={() => setAction(null)} body={<p className="small" style={{ margin: 0 }}>Use this when the network is registering a first-time or held number. The customer sees <b>Reviewing</b> straight away. Afterwards, record the delivery or mark it failed as usual.</p>} run={(note) => post(`/api/admin/orders/${o.reference}/set-registering`, { note })} onDone={() => done('Order set to Reviewing. The customer sees it now.')} />}
      {action === 'escalate' && <ReasonAction title="Escalate order" label="What needs attention?" confirmLabel="Escalate" onClose={() => setAction(null)} run={(note) => post(`/api/admin/orders/${o.reference}/escalate`, { note })} onDone={() => done('Order escalated.')} />}
      {action === 'reconcile' && <SimpleAction title="Check with Paystack and supplier" onClose={() => setAction(null)} confirmLabel="Run checks" body={<p>We'll ask Paystack for the latest status of any open payment, and ask the supplier about any pending request. Nothing is charged or sent.</p>} run={() => post(`/api/admin/orders/${o.reference}/reconcile`)} onDone={() => done('Checks completed. See history for results.')} />}
    </>
  );
}

function RefundApprove({ reference, refundId, wallet, byHand, onDone }: { reference: string; refundId: number; wallet: boolean; byHand: boolean; onDone: (m: string) => void }) {
  const [mode, setMode] = useState<null | 'approve' | 'reject'>(null);
  return (
    <>
      <div className="row" style={{ marginTop: 8 }}>{!byHand && <button className="btn btn-dark btn-sm" onClick={() => setMode('approve')}>Approve & refund</button>}<button className="btn btn-light btn-sm" onClick={() => setMode('reject')}>Reject</button></div>
      {mode === 'approve' && <ReasonAction title="Approve refund" label="Note" confirmLabel={wallet ? 'Refund to wallet' : 'Refund via Paystack'} onClose={() => setMode(null)} run={(reason) => post(`/api/admin/orders/${reference}/refund`, { reason, refund_id: refundId })} onDone={() => onDone(wallet ? 'Refunded to the customer’s wallet.' : 'Refund submitted to Paystack.')} />}
      {mode === 'reject' && <ReasonAction title="Reject refund request" label="Reason (shown in history)" confirmLabel="Reject request" onClose={() => setMode(null)} run={(note) => post(`/api/admin/refunds/${refundId}/reject`, { note })} onDone={() => onDone('Refund request rejected.')} />}
    </>
  );
}

function DeliverModal({ o, unknown, onClose, onDone }: { o: any; unknown: boolean; onClose: () => void; onDone: () => void }) {
  const [ref, setRef] = useState('');
  const [note, setNote] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={unknown ? 'Confirm the supplier delivered it' : 'Record manual delivery'} onClose={onClose}>
      <div className="card-soft small" style={{ marginBottom: 14 }}>Deliver <b>{o.kind === 'airtime' ? `${ghs(o.face_value_minor)} airtime` : o.product_snapshot?.name}</b> to <b className="mono">{o.recipient_phone}</b> on <b>{NETWORK_META[o.network_code]?.name}</b>.</div>
      <Field label="Network / supplier confirmation reference" hint="The transaction ID from the network or supplier, if you have one"><Input value={ref} onChange={(e) => setRef(e.target.value)} /></Field>
      <Field label="How was it delivered?"><Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Sent from the MTN reseller portal, customer confirmed receipt" /></Field>
      <label className="check" style={{ marginBottom: 14 }}><input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} /><span>I confirm the recipient has actually received this top-up. (This is recorded permanently with my name.)</span></label>
      {err && <div style={{ marginBottom: 12 }}><Alert>{err}</Alert></div>}
      <button className="btn btn-yellow btn-block" disabled={busy || !confirm || note.trim().length < 5} onClick={async () => { setBusy(true); setErr(null); try { await post(`/api/admin/orders/${o.reference}/record-delivery`, { confirmation_reference: ref || null, note, confirm: true }); onDone(); } catch (e) { setErr(errMsg(e)); setBusy(false); } }}>{busy ? <Spinner /> : 'Mark as delivered'}</button>
    </Modal>
  );
}

function FailModal({ o, unknown, onClose, onDone }: { o: any; unknown: boolean; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [checked, setChecked] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Modal title="Mark delivery as failed" onClose={onClose}>
      <Field label="Reason"><Textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Network rejected the number / supplier out of stock" /></Field>
      {unknown && <label className="check" style={{ marginBottom: 14 }}><input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} /><span>I checked with the supplier and this top-up was <b>not</b> delivered.</span></label>}
      <p className="small muted">The customer will be told. You can then retry the delivery or refund them.</p>
      {err && <div style={{ marginBottom: 12 }}><Alert>{err}</Alert></div>}
      <button className="btn btn-dark btn-block" disabled={busy || reason.trim().length < 5 || (unknown && !checked)} onClick={async () => { setBusy(true); setErr(null); try { await post(`/api/admin/orders/${o.reference}/mark-failed`, { reason, supplier_checked: unknown ? checked : undefined }); onDone(); } catch (e) { setErr(errMsg(e)); setBusy(false); } }}>{busy ? <Spinner /> : 'Mark failed'}</button>
    </Modal>
  );
}

/** The supplier shows the order as processing while we show Reviewing: one tap puts it right. */
function SendingAction({ o, supplier, known, onClose, onDone }: { o: any; supplier?: string; known?: string | null; onClose: () => void; onDone: (tracked: boolean) => void }) {
  const [sref, setSref] = useState(''); const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false); const name = supplier || 'the supplier';
  return (
    <Modal title="It is sending" onClose={onClose}>
      <p>Use this when you can see <b>{o.recipient_phone}</b> on {name}’s website and it says processing. The customer will see Sending.</p>
      {known ? <p>We already have {name}’s reference: <b className="mono">{known}</b>. You do not need to type anything. It turns to Delivered by itself.</p>
        : <Field label={`${name} order number (if you can see it)`} hint="It often starts with API-. With it, the order turns to Delivered by itself."><Input value={sref} onChange={(e) => setSref(e.target.value)} placeholder="API-…" autoCapitalize="characters" autoComplete="off" /></Field>}
      {err && <div style={{ marginBottom: 12 }}><Alert>{err}</Alert></div>}
      <button className="btn btn-dark btn-block" disabled={busy} onClick={async () => { setBusy(true); setErr(null); try { const r = await post(`/api/admin/orders/${o.reference}/sending`, { supplier_reference: sref.trim() || null }); onDone(!!r.tracked); } catch (e) { setErr(errMsg(e)); setBusy(false); } }}>{busy ? <Spinner /> : 'Move to Sending'}</button>
    </Modal>
  );
}

export function SimpleAction({ title, body, confirmLabel, run, onClose, onDone }: { title: string; body: ReactNode; confirmLabel: string; run: () => Promise<unknown>; onClose: () => void; onDone: () => void }) {
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={title} onClose={onClose}>
      {body}
      {err && <div style={{ marginBottom: 12 }}><Alert>{err}</Alert></div>}
      <button className="btn btn-dark btn-block" disabled={busy} onClick={async () => { setBusy(true); setErr(null); try { await run(); onDone(); } catch (e) { setErr(errMsg(e)); setBusy(false); } }}>{busy ? <Spinner /> : confirmLabel}</button>
    </Modal>
  );
}

export function ReasonAction({ title, label, body, confirmLabel, run, onClose, onDone }: { title: string; label: string; body?: ReactNode; confirmLabel: string; run: (reason: string) => Promise<unknown>; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={title} onClose={onClose}>
      {body && <div style={{ marginBottom: 12 }}>{body}</div>}
      <Field label={label} hint="At least 5 characters"><Textarea value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      {err && <div style={{ marginBottom: 12 }}><Alert>{err}</Alert></div>}
      <button className="btn btn-dark btn-block" disabled={busy || reason.trim().length < 5} onClick={async () => { setBusy(true); setErr(null); try { await run(reason); onDone(); } catch (e) { setErr(errMsg(e)); setBusy(false); } }}>{busy ? <Spinner /> : confirmLabel}</button>
    </Modal>
  );
}

function MessageCustomer({ reference, onClose }: { reference: string; onClose: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <Modal title="Message the customer" onClose={onClose}>
      <p className="small muted" style={{ marginTop: 0 }}>They'll see it in the chat on the website — guests see it when they open their order page (it opens automatically), customers with an account see it anywhere on the site. If they turned on notifications, their phone gets an alert too.</p>
      <Textarea value={text} onChange={(e) => setText(e.target.value)} maxLength={2000} style={{ minHeight: 110 }} placeholder="e.g. Hello, thank you for your order. Our supplier is still processing it — we'll update you shortly 🙏" />
      {err && <div style={{ marginTop: 10 }}><Alert>{err}</Alert></div>}
      <div className="row" style={{ marginTop: 14, justifyContent: 'flex-end' }}>
        <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn btn-dark" disabled={busy || !text.trim()} onClick={async () => {
          setBusy(true); setErr(null);
          try { const r = await post<{ conversationId: number }>(`/api/admin/orders/${reference}/message`, { message: text.trim() }); navigate(`/admin/chat/${r.conversationId}`); } catch (e) { setErr(errMsg(e)); setBusy(false); }
        }}>{busy ? <Spinner /> : 'Send message'}</button>
      </div>
    </Modal>
  );
}

/** On an order that needs attention: choose the supplier right on the card and send it. */
function QuickSend({ ref0, sups, onPick }: { ref0: string; sups: any[]; onPick: (s: any) => void }) {
  const [id, setId] = useState(String(sups[0].id));
  return (
    <div className="row" style={{ gap: 8, marginTop: 10, alignItems: 'center' }} onClick={(e) => e.stopPropagation()} data-ref={ref0}>
      <select className="select" style={{ flex: 1 }} value={id} onChange={(e) => setId(e.target.value)} aria-label="Choose a supplier">
        {sups.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
      </select>
      <button type="button" className="btn btn-yellow btn-sm" onClick={() => onPick(sups.find((x) => String(x.id) === id) || sups[0])}>Send</button>
    </div>
  );
}
