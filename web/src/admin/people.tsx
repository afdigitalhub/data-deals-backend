import { useState } from 'react';
import { post } from '../lib/api';
import { useApp } from '../lib/app-state';
import { dateTime, ghs, timeAgo } from '../lib/format';
import { Link, navigate, usePageTitle } from '../lib/router';
import { Alert, CopyButton, Field, Input, Loading, Modal, Select, Spinner, StatusPill, Textarea, errMsg } from '../components/ui';
import { IcBack } from '../components/icons';
import { Pager, Panel, useLoad } from './common';
import { ReasonAction } from './orders';

export function CustomersPage() {
  usePageTitle('All accounts');
  const [kind, setKind] = useState('');
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  const [page, setPage] = useState(1);
  const { data, error } = useLoad<any>(`/api/admin/customers?page=${page}${kind ? `&kind=${kind}` : ''}${term ? `&q=${encodeURIComponent(term)}` : ''}`);
  return (
    <>
      <div className="admin-head"><h1>All accounts</h1></div>
      <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>{[['', 'Everyone'], ['customer', 'Customers'], ['agent', 'Agents'], ['subagent', 'Sub-Agents'], ['suspended', 'Suspended']].map(([k, l]) => <button key={k} type="button" className={`btn btn-sm ${kind === k ? 'btn-dark' : 'btn-light'}`} onClick={() => { setKind(k); setPage(1); }}>{l}</button>)}</div>
      <form className="toolbar" onSubmit={(e) => { e.preventDefault(); setTerm(q.trim()); setPage(1); }}><input className="input" placeholder="Search name, email, phone or store" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search customers" /><button className="btn btn-dark btn-sm">Search</button></form>
      {error && <Alert>{error}</Alert>}
      {!data ? <Loading /> : data.customers.length === 0 ? <div className="panel empty">No accounts here.</div> : (
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Name</th><th>Type</th><th>Email</th><th>Phone</th><th className="num">Paid orders</th><th className="num">Delivered spend</th><th className="num">Wallet</th><th>Status</th><th>Joined</th></tr></thead>
          <tbody>{data.customers.map((c: any) => <tr key={c.id} className="clickable" onClick={() => navigate(`/admin/customers/${c.id}`)}><td><b>{c.full_name}</b>{c.store_name && <div className="tiny muted">{c.store_name}</div>}</td><td><span className="small">{c.kind}</span></td><td>{c.email}</td><td>{c.phone}</td><td className="num">{c.paid_orders}</td><td className="num">{ghs(c.spent)}</td><td className="num">{ghs(Number(c.wallet_minor || 0))}</td><td><StatusPill status={c.status} /></td><td className="small">{dateTime(c.created_at)}</td></tr>)}</tbody>
        </table></div>
      )}
      {data && <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />}
    </>
  );
}

export function CustomerDetailPage({ id }: { id: string }) {
  usePageTitle('Customer');
  const { user } = useApp();
  const canRestrict = !!user?.permissions.includes('customers.restrict');
  const { data, error, reload } = useLoad<any>(`/api/admin/customers/${id}`);
  const [act, setAct] = useState<null | 'restrict' | 'wallet' | 'delete' | 'agent'>(null);
  const canAgents = !!user?.permissions.includes('agents.manage');
  const [link, setLink] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  if (error) return <Alert>{error}</Alert>;
  if (!data) return <Loading />;
  const c = data.customer;
  return (
    <>
      <button className="btn btn-ghost btn-sm" onClick={() => navigate('/admin/customers')} style={{ paddingLeft: 0 }}><IcBack width={18} height={18} />All accounts</button>
      <div className="admin-head"><div><h1>{c.full_name}</h1><div className="row small" style={{ gap: 8, marginTop: 4 }}><StatusPill status={c.status} />{data.agent && <span className="small"><b>{data.agent.parent_agent_id ? 'Sub-Agent' : 'Agent'}</b> · {data.agent.store_name} ({data.agent.status})</span>}<span className="muted">Joined {dateTime(c.created_at)} · last login {c.last_login_at ? timeAgo(c.last_login_at) : 'never'}</span></div></div>
        {canAgents && <div className="row">{data.agent ? <Link to={`/admin/agents/${data.agent.id}`} className="btn btn-light btn-sm">Open the store page</Link> : c.status === 'active' && <button className="btn btn-yellow btn-sm" onClick={() => setAct('agent')}>Make an agent</button>}</div>}
        {canRestrict && <div className="row">
          {c.status === 'active' ? <button className="btn btn-light btn-sm" onClick={() => setAct('restrict')}>Suspend account</button> : <button className="btn btn-dark btn-sm" onClick={async () => { try { await post(`/api/admin/customers/${id}/restore`); setMsg('Account reactivated'); reload(); } catch (e) { setMsg(errMsg(e)); } }}>Reactivate account</button>}
          <button className="btn btn-light btn-sm" onClick={async () => { try { const r = await post(`/api/admin/customers/${id}/reset-link`); setLink(r.link); } catch (e) { setMsg(errMsg(e)); } }}>Create password reset link</button>
          {data.canDelete && c.role === 'customer' && <button className="btn btn-light btn-sm" style={{ color: '#b42318' }} onClick={() => setAct('delete')}>Delete account</button>}
        </div>}
      </div>
      {msg && <div style={{ marginBottom: 12 }}><Alert kind="info">{msg}</Alert></div>}
      {c.status === 'restricted' && <div style={{ marginBottom: 12 }}><Alert kind="warn">Suspended: {c.restricted_reason}</Alert></div>}
      {link && <div style={{ marginBottom: 12 }}><Alert kind="info"><b>One-time reset link (valid 24 hours).</b> Send it only to the customer, privately — it lets whoever opens it set a new password.<div className="row" style={{ marginTop: 8 }}><span className="mono tiny" style={{ wordBreak: 'break-all' }}>{link}</span><CopyButton text={link} /></div></Alert></div>}
      <div className="grid-2" style={{ gap: 16, alignItems: 'start' }}>
        <Panel title="Details"><dl className="kv"><dt>Email</dt><dd>{c.email}</dd><dt>Phone</dt><dd>{c.phone || '—'}</dd><dt>Role</dt><dd style={{ textTransform: 'capitalize' }}>{c.role}</dd></dl></Panel>
        <Panel title="Admin actions on this account">{data.actions.length === 0 ? <div className="small muted">None.</div> : <ul className="event-list">{data.actions.map((a: any, i: number) => <li key={i}><b>{a.action}</b> by {a.actor || 'system'} <span className="tiny muted">· {dateTime(a.created_at)}</span>{a.after_data?.reason && <div className="tiny muted">{a.after_data.reason}</div>}</li>)}</ul>}</Panel>
      </div>
      <WalletPanel wallet={data.wallet} onAdjust={() => setAct('wallet')} />
      <Panel title="Orders">
        {data.orders.length === 0 ? <div className="small muted">No orders.</div> : (
          <div className="table-wrap" style={{ border: 0 }}><table className="table"><thead><tr><th>Reference</th><th>Recipient</th><th>Product</th><th className="num">Amount</th><th>Status</th><th>Date</th></tr></thead>
            <tbody>{data.orders.map((o: any) => <tr key={o.reference} className="clickable" onClick={() => navigate(`/admin/orders/${o.reference}`)}><td className="mono">{o.reference}</td><td>{o.recipientPhone}</td><td>{o.product}</td><td className="num">{ghs(o.totalMinor)}</td><td><StatusPill status={o.status} /></td><td className="small">{dateTime(o.createdAt)}</td></tr>)}</tbody></table></div>
        )}
      </Panel>
      <Panel title="Support tickets">{data.tickets.length === 0 ? <div className="small muted">None.</div> : data.tickets.map((t: any) => <Link key={t.reference} to={`/admin/support/${t.reference}`} className="list-row"><span className="mono small">{t.reference}</span><span style={{ flex: 1 }}>{t.subject}</span><StatusPill status={t.status} /></Link>)}</Panel>
      {act === 'agent' && <MakeAgent id={id} c={c} onClose={() => setAct(null)} onDone={(m) => { setAct(null); setMsg(m); reload(); }} />}
      {act === 'wallet' && <AdjustWallet id={id} balance={data.wallet.balanceMinor} name={c.full_name} onClose={() => setAct(null)} onDone={(m) => { setAct(null); setMsg(m); reload(); }} />}
      {act === 'restrict' && <ReasonAction title="Suspend this account" label="Reason (recorded permanently)" confirmLabel="Suspend and sign out" onClose={() => setAct(null)} body={<p className="small">The person will be signed out and cannot log in or buy until you reactivate the account. If it is an agent, the store also stops.</p>} run={(reason) => post(`/api/admin/customers/${id}/restrict`, { reason })} onDone={() => { setAct(null); setMsg('Account suspended'); reload(); }} />}
      {act === 'delete' && <ReasonAction title="Delete this account" label="Reason (recorded permanently)" confirmLabel="Delete for good" onClose={() => setAct(null)} body={<p className="small"><b>This cannot be undone.</b> The person's name, email and phone are wiped and they can never log in again. Their order and money history stays in your records as "Deleted account". If you only want to stop them for now, use Suspend instead. Deleting is refused while there is wallet money, profit balance, a waiting order or withdrawal, or sub-agents.</p>} run={(reason) => post(`/api/admin/customers/${id}/delete`, { reason, confirm: 'DELETE' })} onDone={() => { navigate('/admin/customers'); }} />}
    </>
  );
}

/** A customer becomes an agent: same login, orders and wallet. The store opens at once and nothing is charged. */
function MakeAgent({ id, c, onClose, onDone }: { id: string; c: any; onClose: () => void; onDone: (m: string) => void }) {
  const link = (v: string) => v.toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);
  const first = String(c.full_name || '').trim().split(/\s+/)[0] || ''; const start = first ? `${first} Data` : '';
  const [name, setName] = useState(start); const [slug, setSlug] = useState(link(start)); const [own, setOwn] = useState(false);
  const [wa, setWa] = useState(/^[\d\s+]+$/.test(c.phone || '') ? c.phone : ''); const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true); setErr(null);
    try { const r = await post<{ slug: string }>(`/api/admin/customers/${id}/make-agent`, { store_name: name.trim(), slug, whatsapp: wa }); onDone(`${c.full_name} is now an agent. Store link: ${window.location.origin}/store/${r.slug}`); } catch (e) { setErr(errMsg(e)); setBusy(false); }
  };
  return (
    <Modal title="Make an agent" onClose={onClose}>
      <p className="small muted" style={{ marginTop: 0 }}>{c.full_name} keeps the same login, orders and wallet. The store opens now and there is nothing to pay.</p>
      <Field label="Store name"><Input value={name} maxLength={40} onChange={(e) => { setName(e.target.value); if (!own) setSlug(link(e.target.value)); }} /></Field>
      <Field label="Store link" hint={`${window.location.host}/store/${slug || '...'}`}><Input value={slug} maxLength={30} autoCapitalize="none" onChange={(e) => { setOwn(true); setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '')); }} /></Field>
      <Field label="WhatsApp number"><Input inputMode="tel" value={wa} onChange={(e) => setWa(e.target.value)} placeholder="024 000 0000" /></Field>
      {err && <div style={{ marginBottom: 12 }}><Alert>{err}</Alert></div>}
      <button className="btn btn-dark btn-block" disabled={busy || name.trim().length < 3 || slug.length < 3 || !wa} onClick={save}>{busy ? <Spinner /> : 'Make an agent and open the store'}</button>
    </Modal>
  );
}

export function TicketsPage() {
  usePageTitle('Support');
  const [status, setStatus] = useState('open');
  const { data, error } = useLoad<any>(`/api/admin/tickets${status ? `?status=${status}` : ''}`);
  return (
    <>
      <div className="admin-head"><h1>Support</h1><div className="seg">{[['open', 'Open'], ['awaiting_customer', 'Awaiting customer'], ['resolved', 'Resolved'], ['', 'All']].map(([v, l]) => <button key={v} className={status === v ? 'active' : ''} onClick={() => setStatus(v)}>{l}</button>)}</div></div>
      {error && <Alert>{error}</Alert>}
      {!data ? <Loading /> : data.tickets.length === 0 ? <div className="panel empty">No tickets here.</div> : (
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Ticket</th><th>Subject</th><th>Category</th><th>From</th><th>Order</th><th>Status</th><th>Updated</th></tr></thead>
          <tbody>{data.tickets.map((t: any) => <tr key={t.reference} className="clickable" onClick={() => navigate(`/admin/support/${t.reference}`)}><td className="mono">{t.reference}</td><td><b>{t.subject}</b>{t.last_author === 'customer' && t.status !== 'closed' && <span className="pill pill-warn" style={{ marginLeft: 6 }}>Needs reply</span>}</td><td className="small">{t.category.replace('_', ' ')}</td><td className="small">{t.name || ''} {t.email}</td><td className="mono small">{t.order_reference || '—'}</td><td><StatusPill status={t.status} /></td><td className="small">{timeAgo(t.updated_at)}</td></tr>)}</tbody>
        </table></div>
      )}
    </>
  );
}

export function TicketDetailPage({ reference }: { reference: string }) {
  usePageTitle(`Ticket ${reference}`);
  const { data, error, reload } = useLoad<any>(`/api/admin/tickets/${reference}`);
  const [msg, setMsg] = useState('');
  const [next, setNext] = useState('awaiting_customer');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (error) return <Alert>{error}</Alert>;
  if (!data) return <Loading />;
  const t = data.ticket;
  return (
    <>
      <button className="btn btn-ghost btn-sm" onClick={() => navigate('/admin/support')} style={{ paddingLeft: 0 }}><IcBack width={18} height={18} />Support</button>
      <div className="admin-head"><div><div className="mono small muted">{t.reference}</div><h1>{t.subject}</h1><div className="row small" style={{ gap: 8, marginTop: 4 }}><StatusPill status={t.status} /><span className="muted">{t.category.replace('_', ' ')} · {t.name || ''} {t.email}{t.phone ? ` · ${t.phone}` : ''}</span></div></div>
        <div className="row">{t.order_reference && <Link to={`/admin/orders/${t.order_reference}`} className="btn btn-light btn-sm">Order {t.order_reference} ({t.order_status?.replace(/_/g, ' ')})</Link>}
          <select className="select" style={{ minHeight: 36, width: 'auto' }} value={t.status} onChange={async (e) => { await post(`/api/admin/tickets/${reference}/status`, { status: e.target.value }); reload(); }} aria-label="Change status"><option value="open">Open</option><option value="awaiting_customer">Awaiting customer</option><option value="resolved">Resolved</option><option value="closed">Closed</option></select></div>
      </div>
      <div className="stack">
        {data.messages.map((m: any, i: number) => (
          <div key={i} className="panel" style={{ margin: 0, borderLeft: m.author_type === 'admin' ? '4px solid var(--yellow)' : undefined, background: m.author_type === 'system' ? 'transparent' : undefined, border: m.author_type === 'system' ? 0 : undefined, padding: m.author_type === 'system' ? 4 : undefined }}>
            <div className="tiny muted" style={{ marginBottom: 4 }}><b>{m.author_type === 'admin' ? m.author_name || 'Admin' : m.author_type === 'customer' ? 'Customer' : 'System'}</b> · {dateTime(m.created_at)}</div>
            <div style={{ whiteSpace: 'pre-wrap' }} className={m.author_type === 'system' ? 'small muted' : ''}>{m.body}</div>
          </div>
        ))}
      </div>
      <Panel title="Reply">
        <Field label="Message to customer"><Textarea value={msg} onChange={(e) => setMsg(e.target.value)} /></Field>
        <div className="row">
          <Select value={next} onChange={(e) => setNext(e.target.value)} style={{ width: 'auto' }}><option value="awaiting_customer">Then: awaiting customer</option><option value="resolved">Then: resolved</option><option value="open">Then: keep open</option><option value="closed">Then: close</option></Select>
          <button className="btn btn-dark" disabled={busy || msg.trim().length < 2} onClick={async () => { setBusy(true); setErr(null); try { await post(`/api/admin/tickets/${reference}/reply`, { message: msg, status: next }); setMsg(''); reload(); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); } }}>{busy ? <Spinner /> : 'Send reply'}</button>
        </div>
        {err && <div style={{ marginTop: 10 }}><Alert>{err}</Alert></div>}
        <p className="tiny muted" style={{ marginTop: 8 }}>{t.user_id ? 'The customer sees replies in their account.' : 'Guest ticket: the customer sees replies through the link they got when they opened it.'} Email notifications are sent only if email is configured in Settings.</p>
      </Panel>
    </>
  );
}

export function TeamPage() {
  usePageTitle('Team');
  const { user } = useApp();
  const { data, error, reload } = useLoad<any>('/api/admin/team');
  const [inv, setInv] = useState({ label: '', role: 'admin' });
  const [link, setLink] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  if (error) return <Alert>{error}</Alert>;
  if (!data) return <Loading />;
  return (
    <>
      <div className="admin-head"><h1>Team</h1></div>
      <Panel title="Members">
        <div className="table-wrap" style={{ border: 0 }}><table className="table"><thead><tr><th>Name</th><th>Type</th><th>Email</th><th>Role</th><th>Status</th><th>Last login</th><th></th></tr></thead>
          <tbody>{data.members.map((m: any) => <tr key={m.id}><td><b>{m.full_name}</b></td><td>{m.email}</td><td style={{ textTransform: 'capitalize' }}>{m.role}</td><td><StatusPill status={m.status} /></td><td className="small">{m.last_login_at ? timeAgo(m.last_login_at) : 'Never'}</td>
            <td>{m.id !== user?.id && <select className="select" style={{ minHeight: 34, width: 'auto', fontSize: '.85rem' }} value={m.role} onChange={async (e) => { if (!confirm(`Change ${m.full_name}'s role to ${e.target.value}? They will be signed out.`)) return; try { await post(`/api/admin/team/${m.id}/role`, { role: e.target.value }); reload(); } catch (e2) { alert(errMsg(e2)); } }} aria-label="Role"><option value="support">Support</option><option value="admin">Admin</option><option value="owner">Owner</option><option value="customer">Remove access</option></select>}</td></tr>)}</tbody></table></div>
        <p className="tiny muted">Owners can do everything, including managing the team. Admins run daily operations (orders, products, refunds, settings). Support can view orders and answer tickets, with customer contact details partly hidden.</p>
      </Panel>
      <Panel title="Invite someone">
        <div className="grid-2">
          <Field label="Who is this for?"><Input value={inv.label} onChange={(e) => setInv({ ...inv, label: e.target.value })} placeholder="e.g. Kofi Mensah" /></Field>
          <Field label="Role"><Select value={inv.role} onChange={(e) => setInv({ ...inv, role: e.target.value })}><option value="support">Support</option><option value="admin">Admin</option><option value="owner">Owner</option></Select></Field>
        </div>
        {err && <div style={{ marginBottom: 12 }}><Alert>{err}</Alert></div>}
        <button className="btn btn-dark" disabled={inv.label.trim().length < 2} onClick={async () => { setErr(null); try { const r = await post('/api/admin/team/invites', inv); setLink(r.link); setInv({ label: '', role: 'admin' }); reload(); } catch (e) { setErr(errMsg(e)); } }}>Create invite link</button>
        {link && <div style={{ marginTop: 12 }}><Alert kind="info"><b>Send this link privately.</b> It works once and expires in 72 hours. The person chooses their own password.<div className="row" style={{ marginTop: 8 }}><span className="mono tiny" style={{ wordBreak: 'break-all' }}>{link}</span><CopyButton text={link} /></div></Alert></div>}
        {data.invites.length > 0 && <ul className="event-list" style={{ marginTop: 12 }}>{data.invites.map((i: any) => <li key={i.id} className="row between"><span>{i.label} · <span style={{ textTransform: 'capitalize' }}>{i.role}</span></span><span className="tiny muted">{i.used_at ? `Used by ${i.used_by} ${timeAgo(i.used_at)}` : new Date(i.expires_at) < new Date() ? 'Expired' : `Expires ${dateTime(i.expires_at)}`}</span></li>)}</ul>}
      </Panel>
    </>
  );
}

const LEDGER_LABEL: Record<string, string> = { deposit: 'Top-up (Paystack)', purchase: 'Bundle purchase', refund: 'Refund to wallet', adjustment: 'Added or taken by admin' };

function WalletPanel({ wallet, onAdjust }: { wallet: any; onAdjust: () => void }) {
  if (!wallet) return null;
  return (
    <Panel title={<>Wallet <span className="muted" style={{ fontWeight: 600 }}>· balance</span> {ghs(wallet.balanceMinor)}</>} action={wallet.canAdjust && <button className="btn btn-dark btn-sm" onClick={onAdjust}>Top up or adjust wallet</button>}>
      {wallet.openDeposits?.length > 0 && <div style={{ marginBottom: 10 }}><Alert kind="info">Top-ups not completed: {wallet.openDeposits.map((d: any) => `${d.reference} ${ghs(d.amount_minor)} (${d.status === 'initialized' ? 'waiting' : d.status.replace('_', ' ')})`).join(', ')}</Alert></div>}
      {wallet.ledger.length === 0 ? <div className="small muted">No wallet activity yet.</div> : (
        <div>{wallet.ledger.map((l: any) => (
          <div key={l.id} className="list-row" style={{ alignItems: 'flex-start' }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 700 }}>{LEDGER_LABEL[l.type] || l.type}</div>
              <div className="tiny muted">{dateTime(l.created_at)}{l.order_reference ? <> · <Link to={`/admin/orders/${l.order_reference}`} className="link mono">{l.order_reference}</Link></> : l.deposit_reference ? <> · <span className="mono">{l.deposit_reference}</span></> : null}</div>
              {l.type === 'adjustment' && <div className="small" style={{ marginTop: 2 }}>{l.note}{l.created_by_name ? <span className="muted"> · by {l.created_by_name}</span> : null}</div>}
            </div>
            <div className="nowrap" style={{ fontWeight: 800, color: l.amount_minor > 0 ? 'var(--success)' : undefined }}>{l.amount_minor > 0 ? '+' : '−'}{ghs(Math.abs(l.amount_minor))}</div>
          </div>
        ))}</div>
      )}
    </Panel>
  );
}

export function AdjustWallet({ id, name, balance, onClose, onDone }: { id: string; name: string; balance: number; onClose: () => void; onDone: (msg: string) => void }) {
  const [dir, setDir] = useState<'credit' | 'debit'>('credit');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('Top up by admin');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const minor = Math.round(Number(amount) * 100);
  const ok = Number.isFinite(minor) && minor > 0 && reason.trim().length >= 5 && (dir === 'credit' || minor <= balance);
  return (
    <Modal title={`Top up wallet: ${name}`} onClose={onClose}>
      <p className="small muted" style={{ marginTop: 0 }}>Current balance <b className="ink">{ghs(balance)}</b>. Every adjustment is recorded permanently with your name and reason, and the customer is told.</p>
      <div className="seg" style={{ marginBottom: 14 }}>{(['credit', 'debit'] as const).map((d) => <button key={d} type="button" className={dir === d ? 'active' : ''} onClick={() => setDir(d)}>{d === 'credit' ? 'Add money' : 'Take money out'}</button>)}</div>
      <Field label="Amount (GHS)" hint={dir === 'debit' ? `At most ${ghs(balance)}` : 'No Paystack needed. The money goes straight into their wallet.'}><Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} placeholder="0.00" /></Field>
      <Field label="Reason (required)" hint="At least 5 characters"><Textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. MoMo transfer received, transaction ID 123456789" /></Field>
      {err && <div style={{ marginBottom: 12 }}><Alert>{err}</Alert></div>}
      <button className="btn btn-dark btn-block" disabled={busy || !ok} onClick={async () => {
        setBusy(true); setErr(null);
        try { const r = await post<{ balanceMinor: number }>(`/api/admin/customers/${id}/wallet`, { amount_minor: dir === 'credit' ? minor : -minor, reason: reason.trim() }); onDone(`Wallet ${dir === 'credit' ? 'credited' : 'debited'}. New balance ${ghs(r.balanceMinor)}.`); } catch (e) { setErr(errMsg(e)); setBusy(false); }
      }}>{busy ? <Spinner /> : `${dir === 'credit' ? 'Add' : 'Take out'} ${Number.isFinite(minor) && minor > 0 ? ghs(minor) : ''}`}</button>
    </Modal>
  );
}