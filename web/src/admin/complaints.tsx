// Report to Supplier: each supplier has its own complaint channel. The admin writes it, sends it by the supplier's
// WhatsApp or email in one tap, and keeps the supplier's reply and status here.
import { useState } from 'react';
import { patch, post } from '../lib/api';
import { dateTime } from '../lib/format';
import { usePageTitle } from '../lib/router';
import { Alert, Field, Input, Loading, Modal, Select, Spinner, StatusPill, Textarea, errMsg } from '../components/ui';
import { IcWhatsApp } from '../components/icons';
import { Panel, useLoad } from './common';
import { WaitingOrders } from './WaitingOrders';

const LABEL: Record<string, string> = { open: 'Not sent yet', sent: 'Sent, waiting for reply', replied: 'Supplier replied', resolved: 'Resolved' };
const TONE: Record<string, string> = { open: 'warn', sent: 'pending', replied: 'success', resolved: 'success' };

/** The form. Also opened straight from an order (supplier and order number already filled in). */
export function ReportToSupplierModal({ suppliers, supplierId, orderReference, onClose, onDone }: { suppliers: any[]; supplierId?: number | null; orderReference?: string; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ supplier_id: String(supplierId || suppliers[0]?.id || ''), order_reference: orderReference || '', subject: '', message: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  return (
    <Modal title="Report to supplier" onClose={onClose}>
      <form noValidate onSubmit={async (e) => { e.preventDefault(); setBusy(true); setErr(null); try { await post('/api/admin/supplier-complaints', { supplier_id: Number(f.supplier_id), order_reference: f.order_reference.trim() || null, subject: f.subject, message: f.message }); onDone(); } catch (x) { setErr(x); } finally { setBusy(false); } }}>
        <Field label="Which supplier"><Select value={f.supplier_id} onChange={(e) => setF({ ...f, supplier_id: e.target.value })}>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
        <Field label="Order number (optional)" hint="Our order number, like AIG1234567. The supplier's own reference is added for you."><Input value={f.order_reference} onChange={(e) => setF({ ...f, order_reference: e.target.value.toUpperCase() })} /></Field>
        <Field label="Title"><Input value={f.subject} maxLength={120} onChange={(e) => setF({ ...f, subject: e.target.value })} placeholder="e.g. Shows delivered but customer has no data" /></Field>
        <Field label="What happened"><Textarea rows={4} value={f.message} onChange={(e) => setF({ ...f, message: e.target.value })} /></Field>
        {err ? <div style={{ marginBottom: 10 }}><Alert>{errMsg(err)}</Alert></div> : null}
        <button className="btn btn-dark btn-block" disabled={busy || f.subject.trim().length < 3 || f.message.trim().length < 3}>{busy ? <Spinner /> : 'Save complaint'}</button>
      </form>
    </Modal>
  );
}

function ContactForm({ s, onDone }: { s: any; onDone: () => void }) {
  const [wa, setWa] = useState(s.contact_whatsapp || '');
  const [em, setEm] = useState(s.contact_email || '');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <div className="row" style={{ gap: 8, alignItems: 'flex-end', flexWrap: 'wrap', marginTop: 8 }}>
      <label className="field" style={{ margin: 0, flex: '1 1 150px' }}><span className="label">WhatsApp number</span><input className="input" inputMode="tel" value={wa} onChange={(e) => setWa(e.target.value)} placeholder="0241234567" /></label>
      <label className="field" style={{ margin: 0, flex: '1 1 180px' }}><span className="label">Email (optional)</span><input className="input" value={em} onChange={(e) => setEm(e.target.value)} placeholder="support@supplier.com" /></label>
      <button className="btn btn-light btn-sm" disabled={busy} onClick={async () => { setBusy(true); setMsg(null); try { await patch(`/api/admin/suppliers/${s.id}/contact`, { contact_whatsapp: wa || null, contact_email: em || null }); setMsg('Saved'); onDone(); } catch (x) { setMsg(errMsg(x)); } finally { setBusy(false); } }}>{busy ? <Spinner /> : 'Save contact'}</button>
      {msg && <span className="tiny muted">{msg}</span>}
    </div>
  );
}

function Card({ c, reload }: { c: any; reload: () => void }) {
  const [reply, setReply] = useState(c.reply || '');
  const [busy, setBusy] = useState(false);
  const set = async (status: string, withReply = false) => { setBusy(true); try { await patch(`/api/admin/supplier-complaints/${c.id}`, { status, reply: withReply ? reply : null }); reload(); } finally { setBusy(false); } };
  return (
    <div className="panel" style={{ margin: '0 0 12px' }}>
      <div className="row" style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <div><b>{c.subject}</b><div className="tiny muted">{c.supplier_name}{c.order_reference ? ` · order ${c.order_reference}` : ''}{c.supplier_reference ? ` · their ref ${c.supplier_reference}` : ''} · {dateTime(c.created_at)}</div></div>
        <StatusPill status={TONE[c.status] === 'warn' ? 'needs_review' : TONE[c.status] === 'success' ? 'delivered' : 'sending'} label={LABEL[c.status]} />
      </div>
      <p className="small" style={{ margin: '8px 0', whiteSpace: 'pre-wrap' }}>{c.message}</p>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        {c.whatsappUrl ? <a className="btn btn-dark btn-sm" href={c.whatsappUrl} target="_blank" rel="noreferrer" onClick={() => c.status === 'open' && set('sent')}><IcWhatsApp width={16} height={16} /> Send on WhatsApp</a> : <span className="tiny muted">Add {c.supplier_name}'s WhatsApp number below to send.</span>}
        {c.emailUrl && <a className="btn btn-light btn-sm" href={c.emailUrl} onClick={() => c.status === 'open' && set('sent')}>Send by email</a>}
        {c.status !== 'resolved' && <button className="btn btn-light btn-sm" disabled={busy} onClick={() => set('resolved')}>Mark resolved</button>}
      </div>
      <Field label="Supplier's reply"><Textarea rows={2} value={reply} onChange={(e) => setReply(e.target.value)} placeholder="Paste or type what the supplier said" /></Field>
      <button className="btn btn-light btn-sm" disabled={busy || !reply.trim()} onClick={() => set('replied', true)}>Save reply</button>
    </div>
  );
}

export function SupplierComplaintsPage() {
  usePageTitle('Report to supplier');
  const [sid, setSid] = useState('');
  const { data, error, reload } = useLoad<any>(`/api/admin/supplier-complaints${sid ? `?supplier=${sid}` : ''}`);
  const [open, setOpen] = useState(false);
  if (error) return <Alert>{error}</Alert>;
  if (!data) return <Loading />;
  return (
    <>
      <div className="admin-head"><h1>Report to supplier</h1><button className="btn btn-dark btn-sm" onClick={() => setOpen(true)}>New complaint</button></div>
      <p className="muted small" style={{ marginTop: -6 }}>Each supplier has its own channel. Write the complaint, send it to that supplier in one tap, then keep their reply and status here.</p>
      <WaitingOrders page />
      <div className="sup-grid" style={{ marginBottom: 14 }}>
        {data.suppliers.map((s: any) => (
          <div key={s.id} className="sup-card">
            <div className="sup-top"><b>{s.name}</b><span className="tiny muted">{s.open_count} open</span></div>
            <ContactForm s={s} onDone={reload} />
            <div className="row" style={{ marginTop: 8 }}><button className="btn btn-ghost btn-sm" onClick={() => setSid(sid === String(s.id) ? '' : String(s.id))}>{sid === String(s.id) ? 'Show all' : 'Only this supplier'}</button></div>
          </div>
        ))}
      </div>
      <Panel title="Complaints">
        {data.complaints.length === 0 ? <div className="small muted">None yet. Use New complaint, or the Report to supplier button inside any order.</div> : data.complaints.map((c: any) => <Card key={c.id} c={c} reload={reload} />)}
      </Panel>
      {open && <ReportToSupplierModal suppliers={data.suppliers} onClose={() => setOpen(false)} onDone={() => { setOpen(false); reload(); }} />}
    </>
  );
}
