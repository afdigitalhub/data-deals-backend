import { useEffect, useState } from 'react';
import { SpinPromoManager } from '../components/SpinPromoManager';
import { AgentWheelAdmin } from '../components/AgentWheel';
import { FreeCodesManager } from '../components/FreeCodesManager';
import { CopyButton } from '../components/ui';
import { get, post, put } from '../lib/api';
import { AnnouncementCard, PopupCard } from '../components/Announcements';
import { NETWORK_META, cedisToMinor, dataSize, dateTime, ghs, minorToCedis } from '../lib/format';
import { Link, navigate, useLocation, usePageTitle } from '../lib/router';
import { Alert, Field, Input, Loading, Modal, NetworkBadge, Select, Spinner, StatusPill, Textarea, errMsg } from '../components/ui';
import { IcBack } from '../components/icons';
import { AdjustWallet } from './people';
import { BirthdaysPanel } from './birthdays';
import { Panel, useLoad } from './common';
import { ReasonAction } from './orders';
import { TopAgents } from './TopAgents';
import { PayModeSwitch, PayoutSummary, SendByPaystack, WithdrawLimits } from './payouts';
import { AgentRevenueCard } from './report';

const STATUS_LABEL: Record<string, string> = { pending_payment: 'Not paid yet', pending: 'Waiting for approval', active: 'Active', paused: 'Paused', rejected: 'Rejected', suspended: 'Suspended' };
const PLAN_LABEL: Record<string, string> = { free: 'Free', one_time: 'One-time', monthly: 'Monthly', sub: 'Sub-Agent (one-time fee)', sub_monthly: 'Sub-Agent (monthly fee)' };
const FEE_LABEL: Record<string, string> = { signup: 'Sign-up fee', renewal: 'Monthly renewal', sub_registration: 'Sub-Agent joining fee', sub_renewal: 'Sub-Agent monthly fee' };
const pill = (s: string) => (s === 'pending_payment' || s === 'pending' ? 'pending' : s);

export function AgentsPage() {
  usePageTitle('Agents');
  const { search } = useLocation();
  const [tab, setTab] = useState<'pending' | 'active' | 'all' | 'withdrawals' | 'leaderboard' | 'fees' | 'groups' | 'free' | 'spin' | 'announce' | 'vouchers' | 'resellers' | 'birthdays'>(() => (['withdrawals', 'fees', 'groups', 'free', 'spin', 'announce', 'vouchers', 'active', 'all', 'leaderboard', 'resellers', 'birthdays'].includes(search.get('tab') || '') ? search.get('tab') as any : 'pending'));
  const list = useLoad<any>(`/api/admin/agents${tab === 'pending' || tab === 'active' ? `?status=${tab}` : ''}`);
  const fees = useLoad<any>(tab === 'fees' ? '/api/admin/sub-fees' : null);
  const [pay, setPay] = useState<any | null>(null);
  const [reject, setReject] = useState<any | null>(null);
  const wo = useLoad<any>(tab === 'withdrawals' ? '/api/admin/withdrawals/overview' : null);
  const [sent, setSent] = useState('');
  const refreshW = () => { list.reload(); wo.reload(); };
  const d = list.data;
  const open = d?.withdrawals.filter((w: any) => ['requested', 'processing'].includes(w.status)) ?? [];
  return (
    <>
      <div className="admin-head"><h1>Agents</h1><div className="row"><Link to="/admin/agents/pricing" className="btn btn-light btn-sm">Agent prices</Link><Link to="/admin/settings" className="btn btn-light btn-sm">Subscription settings</Link></div></div>
      <div className="seg" style={{ marginBottom: 14 }}>
        {([['pending', `Approvals${d?.counts?.pending ? ` (${d.counts.pending})` : ''}`], ['active', 'Active'], ['resellers', 'Sub-Agents'], ['all', 'All agents'], ['withdrawals', `Withdrawals${d?.counts?.open_withdrawals ? ` (${d.counts.open_withdrawals})` : ''}`], ['leaderboard', 'Leaderboard'], ['fees', 'Sub-Agent fees'], ['groups', 'Groups'], ['free', 'Free data'], ['spin', 'Spin wheel'], ['vouchers', 'Month codes'], ['announce', 'Announcements'], ['birthdays', 'Birthdays']] as const).map(([v, l]) => <button key={v} className={tab === v ? 'active' : ''} onClick={() => setTab(v)}>{l}</button>)}
      </div>
      {list.error && <Alert>{list.error}</Alert>}
      {tab !== 'withdrawals' && tab !== 'birthdays' && <AgentRevenueCard />}
      {d?.profitTotals && (tab === 'active' || tab === 'all' || tab === 'pending' || tab === 'withdrawals') && (
        <div className="row" style={{ gap: 10, marginBottom: 12 }}>
          {([['Agents\' own profit', d.profitTotals.agents_minor], ['Sub-Agents\' own profit', d.profitTotals.subagents_minor], ['Agents\' profit from their sub-agents', d.profitTotals.from_team_minor], ['Paid out so far', d.profitTotals.withdrawn_minor]] as [string, number][]).map(([l, v]) => (
            <div key={l} className="panel" style={{ margin: 0, flex: '1 1 150px' }}><div className="small muted">{l}</div><div style={{ fontWeight: 800, fontSize: '1.2rem' }}>{ghs(v)}</div></div>
          ))}
        </div>
      )}
      {tab === 'birthdays' ? <BirthdaysPanel /> : tab === 'resellers' ? <ResellersPanel /> : tab === 'vouchers' ? <VouchersPanel /> : tab === 'announce' ? <AnnouncementsAdmin /> : tab === 'spin' ? <><AgentWheelAdmin /><h2 style={{ margin: '20px 0 4px' }}>Customers’ wheel</h2><p className="small muted" style={{ margin: '0 0 10px' }}>For people who buy on the main website. Agents and sub-agents do not win from this one.</p><SpinPromoManager admin /></> : tab === 'free' ? <FreeCodesManager admin /> : tab === 'groups' ? <GroupsPanel /> : tab === 'withdrawals' ? (
        <Panel title="Withdrawal requests">
          {wo.data && <><PayModeSwitch what="withdrawals" paystack={wo.data.byPaystack} onChanged={refreshW} /><PayoutSummary o={wo.data} /><WithdrawLimits o={wo.data} onSaved={refreshW} /><a className="btn btn-light btn-sm" href="/api/admin/withdrawals/records" download style={{ marginBottom: 14 }}>Download all records</a></>}
          {sent && <div style={{ margin: '12px 0' }}><Alert kind={sent.startsWith('Not sent') ? 'warn' : 'success'}>{sent}</Alert></div>}
          {!d ? <Loading /> : d.withdrawals.length === 0 ? <div className="small muted">None yet.</div> : d.withdrawals.map((w: any) => (
            <div key={w.id} className="list-row" style={{ flexWrap: 'wrap' }}>
              <div style={{ flex: 1, minWidth: 200 }}><b>{ghs(w.amount_minor - (w.fee_minor || 0))}</b>{w.fee_minor > 0 && <span className="tiny muted"> (asked {ghs(w.amount_minor)}, service charge {ghs(w.fee_minor)} kept)</span>} to {w.momo_network ? `${w.momo_network} ` : ''}{w.momo_number}{w.momo_name ? ` (${w.momo_name})` : ''}<div className="tiny muted">{w.store_name || w.agent_name} · {dateTime(w.created_at)} · earned so far {ghs(w.earned_minor)} · balance left {ghs(w.balance_minor)}{w.payout_reference ? ` · paid${w.processed_at ? ` ${dateTime(w.processed_at)}` : ''}${w.transfer_state === 'success' ? ' by Paystack' : ''}, ref ${w.payout_reference}` : ''}</div></div>
              {(wo.data?.byPaystack && w.status === 'requested') || (['requested', 'processing'].includes(w.status) && ['sending', 'pending', 'otp', 'unknown'].includes(w.transfer_state)) ? wo.data && <SendByPaystack w={w} o={wo.data} onDone={(m) => { setSent(m); refreshW(); }} onHand={async () => { try { await post(`/api/admin/withdrawals/${w.id}`, { action: 'processing' }); refreshW(); } catch (e) { setSent('Not sent. ' + errMsg(e)); } }} onReject={() => setReject(w)} />
                : w.status === 'requested' ? <div className="row" style={{ gap: 8 }}><button className="btn btn-dark btn-sm" onClick={async () => { try { await post(`/api/admin/withdrawals/${w.id}`, { action: 'processing' }); list.reload(); } catch { /* shown on reload */ } }}>Start payment</button><button className="btn btn-light btn-sm" onClick={() => setReject(w)}>Reject</button></div> : w.status === 'processing' ? <div className="row" style={{ gap: 8 }}><StatusPill status="pending" label="Processing" /><button className="btn btn-dark btn-sm" onClick={() => setPay(w)}>Mark paid</button><button className="btn btn-light btn-sm" onClick={() => setReject(w)}>Reject</button></div> : w.status === 'paid' ? <div className="row" style={{ gap: 8 }}><StatusPill status="paid" />{w.receipt_sent_at ? <><span className="tiny muted">Agent told{w.receipt_sms === 'sent' ? ' (app + SMS)' : w.receipt_sms === 'failed' ? ' (app; SMS failed)' : ' (app; SMS not connected)'}</span>{w.receipt_sms !== 'sent' && <button className="btn btn-light btn-sm" onClick={async () => { try { const r = await post(`/api/admin/withdrawals/${w.id}/receipt`, { smsOnly: true }); alert(r.sms === 'sent' ? 'SMS sent.' : 'SMS not sent: ' + (r.smsWhy || 'SMS is not connected yet')); list.reload(); } catch (e) { alert(errMsg(e)); } }}>Resend SMS</button>}</> : <button className="btn btn-dark btn-sm" onClick={async () => { try { const r = await post(`/api/admin/withdrawals/${w.id}/receipt`, {}); alert(r.sms === 'sent' ? 'Agent notified in the app and by SMS.' : 'Agent notified in the app. SMS was not sent (' + (r.sms === 'failed' ? (r.smsWhy || 'the SMS service refused it') : 'SMS is not connected yet') + ').'); list.reload(); } catch (e) { alert(errMsg(e)); } }}>Send receipt</button>}</div> : <StatusPill status={w.status} />}
            </div>
          ))}
          <p className="tiny muted" style={{ marginTop: 10 }}>Every agent and sub-agent withdraws from their own Profit & withdrawals page. By Paystack: tap Approve and send, and the agent is told when the money is sent. By hand: tap Start payment, send the money by Mobile Money, then tap Mark paid and enter the transaction ID. Then tap Send receipt: the agent gets a notification in the app and an SMS with the business name, amount earned, amount paid and the payment ID. Rejecting returns the amount to their profit.</p>
        </Panel>
      ) : tab === 'fees' ? (
        <>
          <div className="row" style={{ gap: 10, marginBottom: 12 }}>
            <div className="panel" style={{ margin: 0, flex: '1 1 180px' }}><div className="small muted">AIG Data share received</div><div style={{ fontWeight: 800, fontSize: '1.3rem' }}>{fees.data ? ghs(fees.data.totals.platform_minor) : '—'}</div></div>
            <div className="panel" style={{ margin: 0, flex: '1 1 180px' }}><div className="small muted">Fees paid</div><div style={{ fontWeight: 800, fontSize: '1.3rem' }}>{fees.data ? fees.data.totals.n : '—'}</div></div>
          </div>
          {!fees.data ? <Loading /> : fees.data.fees.length === 0 ? <div className="panel empty">No sub-agent fees paid yet.</div> : (
            <div className="table-wrap"><table className="table">
              <thead><tr><th>Paid</th><th>Sub-Agent</th><th>Agent</th><th>Type</th><th className="num">Fee</th><th className="num">AIG Data</th><th className="num">Agent</th></tr></thead>
              <tbody>{fees.data.fees.map((f: any) => <tr key={f.reference}><td className="small nowrap">{dateTime(f.paid_at)}</td><td><b>{f.subagent}</b><div className="tiny muted mono">{f.reference}</div></td><td>{f.agent}</td><td className="small">{f.kind === 'sub_renewal' ? 'Monthly' : 'Joining'}</td><td className="num">{ghs(f.amount_minor)}</td><td className="num"><b>{ghs(f.platform_share_minor)}</b></td><td className="num">{ghs(f.agent_share_minor)}</td></tr>)}</tbody>
            </table></div>
          )}
        </>
      ) : tab === 'leaderboard' ? (
        <TopAgents page />
      ) : !d ? <Loading /> : d.agents.length === 0 ? <div className="panel empty">{tab === 'pending' ? 'No applications waiting.' : 'No agents yet.'}</div> : (
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Store</th><th>Owner</th><th>Plan</th><th>Status</th><th className="num">Delivered sales</th><th className="num">Own profit</th><th className="num">From sub-agents</th><th className="num">Earnings</th><th className="num">Sub-Agents</th><th>Joined</th><th>Buying wallet</th></tr></thead>
          <tbody>{d.agents.map((a: any) => (
            <tr key={a.id} className="clickable" onClick={() => navigate(`/admin/agents/${a.id}`)}>
              <td><b>{a.store_name || a.name}</b><div className="tiny muted mono">/store/{a.slug || '—'}</div>{a.parent_store && <div className="tiny muted">Under {a.parent_store}</div>}</td>
              <td className="small">{a.name}<div className="tiny muted">{a.email}</div></td>
              <td className="small">{PLAN_LABEL[a.plan] || a.plan}{a.plan !== 'free' && a.plan !== 'sub' ? ` · ${ghs(a.fee_minor)}` : ''}</td>
              <td><StatusPill status={pill(a.status)} label={STATUS_LABEL[a.status]} /></td>
              <td className="num">{ghs(a.sales_minor)}<div className="tiny muted">{a.sales} orders</div></td>
              <td className="num">{ghs(a.own_profit_minor)}</td>
              <td className="num">{a.parent_agent_id ? <span className="muted">—</span> : ghs(a.team_profit_minor)}</td>
              <td className="num">{ghs(a.balance_minor)}</td>
              <td className="num">{a.subagents}</td>
              <td className="small nowrap">{dateTime(a.created_at)}</td>
              <td><button type="button" className="btn btn-dark btn-sm nowrap" onClick={(e) => { e.stopPropagation(); navigate(`/admin/agents/${a.id}?topup=1`); }}>Top up</button></td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {pay && <PayModal w={pay} onClose={() => setPay(null)} onDone={() => { setPay(null); list.reload(); }} />}
      {reject && <ReasonAction title="Reject withdrawal" label="Reason (the agent sees it)" confirmLabel="Reject and return the money" onClose={() => setReject(null)} run={(note) => post(`/api/admin/withdrawals/${reject.id}`, { action: 'rejected', note })} onDone={() => { setReject(null); list.reload(); }} />}
    </>
  );
}

/** What changes and what stays, before sub-agents become agents of their own. */
function LiftModal({ list, onClose, onDone }: { list: { id: number; name: string; under?: string }[]; onClose: () => void; onDone: (m: string) => void }) {
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null); const one = list.length === 1;
  const go = async () => {
    setBusy(true); setErr(null);
    try { const r = await post<{ done: string[]; failed: { message: string }[] }>('/api/admin/make-full-agents', { ids: list.map((x) => Number(x.id)) }); if (!r.done.length) { setErr(r.failed[0]?.message || 'Nothing was changed'); setBusy(false); return; } onDone(`${r.done.join(', ')} ${r.done.length === 1 ? 'is an agent' : 'are agents'} now.${r.failed.length ? ` Not changed: ${r.failed.map((f) => f.message).join('. ')}` : ''}`); } catch (e) { setErr(errMsg(e)); setBusy(false); }
  };
  return (
    <Modal title={one ? 'Make an agent' : `Make ${list.length} agents`} onClose={onClose}>
      <p style={{ marginTop: 0 }}><b>{list.map((x) => x.name).join(', ')}</b></p>
      <ul className="lift-list">
        <li>{one ? `Leaves ${list[0]!.under || 'the agent above'} and sells on their own.` : 'They leave the agents above them and sell on their own.'}</li>
        <li>From now on they buy at your agent price.</li>
        <li>Login, store link, customers and profit stay the same.</li>
        <li>The agent above keeps the profit already earned, and earns nothing on new sales.</li>
      </ul>
      <p className="small muted">Everyone gets a message about it.</p>
      {err && <div style={{ marginBottom: 12 }}><Alert>{err}</Alert></div>}
      <button className="btn btn-dark btn-block" disabled={busy} onClick={go}>{busy ? <Spinner /> : one ? 'Make an agent' : `Make ${list.length} agents`}</button>
    </Modal>
  );
}

/** Every sub-agent and the agent he is under. Tick one or many to make them agents of their own. */
function ResellersPanel() {
  const { data, error, reload } = useLoad<any>('/api/admin/agents'); const [pick, setPick] = useState<number[]>([]); const [ask, setAsk] = useState(false); const [msg, setMsg] = useState('');
  if (error) return <Alert>{error}</Alert>; if (!data) return <Loading />;
  const rows: any[] = data.agents.filter((a: any) => a.parent_agent_id && a.status !== 'rejected' && !a.removed_at).sort((a: any, b: any) => String(a.parent_store).localeCompare(String(b.parent_store)) || a.id - b.id);
  const on = rows.filter((r) => pick.includes(Number(r.id))); const all = on.length === rows.length && rows.length > 0;
  return (
    <Panel title={`Sub-Agents (${rows.length})`}>
      <p className="small muted" style={{ marginTop: 0 }}>These people sell under an agent. Tick the ones who should be agents of their own.</p>
      {msg && <div style={{ marginBottom: 12 }}><Alert kind="success">{msg}</Alert></div>}
      {rows.length === 0 ? <div className="small muted">No sub-agents now.</div> : <>
        <div className="pick-bar"><label><input type="checkbox" checked={all} onChange={() => setPick(all ? [] : rows.map((r) => Number(r.id)))} />Select all</label><button className="btn btn-dark btn-sm" disabled={!on.length} onClick={() => { setMsg(''); setAsk(true); }}>{on.length > 1 ? `Make ${on.length} agents` : 'Make an agent'}</button></div>
        <ul className="pick-list">{rows.map((r) => { const id = Number(r.id); const x = pick.includes(id); return (
          <li key={id} className={x ? 'on' : ''}><label><input type="checkbox" checked={x} onChange={() => setPick(x ? pick.filter((v) => v !== id) : [...pick, id])} /><span><b>{r.store_name || r.name}</b><small>Under {r.parent_store} · {r.status === 'active' ? `${r.sales} order${r.sales === 1 ? '' : 's'} sold` : STATUS_LABEL[r.status]}</small></span></label><Link to={`/admin/agents/${id}`} className="link small">Open</Link></li>); })}</ul>
      </>}
      {ask && <LiftModal list={on.map((r) => ({ id: Number(r.id), name: r.store_name || r.name, under: r.parent_store }))} onClose={() => setAsk(false)} onDone={(m) => { setAsk(false); setPick([]); setMsg(m); reload(); }} />}
    </Panel>
  );
}

function PayModal({ w, onClose, onDone }: { w: any; onClose: () => void; onDone: () => void }) {
  const [ref, setRef] = useState('');
  const [err, setErr] = useState<string | null>(null);
  return (
    <Modal title="Record withdrawal payment" onClose={onClose}>
      <p style={{ marginTop: 0 }}>Send <b>{ghs(w.amount_minor - (w.fee_minor || 0))}</b>{w.fee_minor > 0 && <> (they asked for {ghs(w.amount_minor)}; the {ghs(w.fee_minor)} service charge stays with you)</>} to <b>{w.momo_network} {w.momo_number}</b>{w.momo_name ? ` (${w.momo_name})` : ''} by Mobile Money first, then enter the transaction ID here.</p>
      <Field label="Mobile Money transaction ID"><Input value={ref} onChange={(e) => setRef(e.target.value)} /></Field>
      {err && <div style={{ marginBottom: 12 }}><Alert>{err}</Alert></div>}
      <button className="btn btn-dark btn-block" disabled={ref.trim().length < 3} onClick={async () => { try { await post(`/api/admin/withdrawals/${w.id}`, { action: 'paid', payout_reference: ref }); onDone(); } catch (e) { setErr(errMsg(e)); } }}>Mark as paid</button>
    </Modal>
  );
}

const LEDGER_LABEL: Record<string, string> = { sale_profit: 'Store profit', sub_profit: 'Profit from sub-agent', profit_reversal: 'Profit reversed (refund)', sub_fee: 'Sub-Agent registration fee', withdrawal: 'Withdrawal', reversal: 'Withdrawal returned', commission: 'Referral commission', adjustment: 'Adjustment' };

export function AgentDetailPage({ id }: { id: string }) {
  usePageTitle('Agent');
  const { data, error, reload } = useLoad<any>(`/api/admin/agents/${id}`);
  const [act, setAct] = useState<null | 'approve' | 'reject' | 'pause' | 'restore' | 'plan'>(null);
  const [ctl, setCtl] = useState<null | 'block_withdrawals' | 'unblock_withdrawals' | 'reinstate'>(null);
  const [lift, setLift] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [topup, setTopup] = useState<number | null>(null);
  const openTopup = async (uid: number) => { try { const r = await get<any>(`/api/admin/customers/${uid}`); setTopup(r.wallet?.balanceMinor ?? 0); } catch (e) { setMsg(errMsg(e)); } };
  useEffect(() => { if (data?.agent?.user_id && /[?&]topup=1/.test(window.location.search)) openTopup(data.agent.user_id); }, [data?.agent?.user_id]);
  if (error) return <Alert>{error}</Alert>;
  if (!data) return <Loading />;
  const a = data.agent;
  const done = (m: string) => { setAct(null); setMsg(m); reload(); };
  return (
    <>
      <button className="btn btn-ghost btn-sm" onClick={() => navigate('/admin/agents')} style={{ paddingLeft: 0 }}><IcBack width={18} height={18} />Agents</button>
      <div className="admin-head">
        <div><h1>{a.store_name || a.name}</h1><div className="row small" style={{ gap: 8, marginTop: 4 }}><StatusPill status={pill(a.status)} label={STATUS_LABEL[a.status]} /><span className="muted">{a.parent_agent_id ? `Sub-Agent of ${data.parent?.store_name}` : `${PLAN_LABEL[a.plan]} plan`} · /store/{a.slug}</span></div></div>
        <div className="row">
          {a.status === 'pending' && <button className="btn btn-yellow btn-sm" onClick={() => setAct('approve')}>Approve</button>}
          {a.status === 'pending_payment' && !a.parent_agent_id && <button className="btn btn-yellow btn-sm" onClick={() => setAct('approve')}>Open store now</button>}
          {['pending', 'pending_payment'].includes(a.status) && <button className="btn btn-light btn-sm" onClick={() => setAct('reject')}>Reject</button>}
          {a.status === 'active' && <button className="btn btn-light btn-sm" onClick={() => setAct('pause')}>Pause store</button>}
          {['paused', 'suspended'].includes(a.status) && <button className="btn btn-dark btn-sm" onClick={() => setAct('restore')}>Restore</button>}
          {a.parent_agent_id && !a.removed_at && a.status !== 'rejected' && <button className="btn btn-yellow btn-sm" onClick={() => setLift(true)}>Make an agent</button>}
          {!a.parent_agent_id && <button className="btn btn-light btn-sm" onClick={() => setAct('plan')}>Change plan or fee</button>}
          {a.removed_at ? <button className="btn btn-dark btn-sm" onClick={() => setCtl('reinstate')}>Bring back</button>
            : a.withdrawals_blocked ? <button className="btn btn-light btn-sm" onClick={() => setCtl('unblock_withdrawals')}>Allow withdrawals</button>
              : <button className="btn btn-light btn-sm" onClick={() => setCtl('block_withdrawals')}>Hold withdrawals</button>}
          <button className="btn btn-dark btn-sm" onClick={() => openTopup(a.user_id)}>Top up wallet</button>
          <button className="btn btn-light btn-sm" onClick={async () => { try { const r = await post(`/api/admin/customers/${a.user_id}/reset-link`); setLink(r.link); } catch (e) { setMsg(errMsg(e)); } }}>Password reset link</button>
          {a.slug && <a className="btn btn-ghost btn-sm" href={`/store/${a.slug}`} target="_blank" rel="noopener">Open store</a>}
        </div>
      </div>
      {msg && <div style={{ marginBottom: 12 }}><Alert kind="success">{msg}</Alert></div>}
      {link && <div style={{ marginBottom: 12 }}><Alert kind="info"><b>One-time reset link (valid 24 hours).</b> Send it privately to the owner. They choose their own password.<div className="row" style={{ marginTop: 8 }}><span className="mono tiny" style={{ wordBreak: 'break-all' }}>{link}</span><CopyButton text={link} /></div></Alert></div>}
      {(a.removed_at || a.withdrawals_blocked) && <div style={{ marginBottom: 12 }}><Alert kind="warn">{a.removed_at ? `Removed from ${data.parent?.store_name || 'their agent'}'s team on ${dateTime(a.removed_at)}. Their store is closed; their history and earnings remain.` : 'Withdrawals are on hold for this account.'}{a.removed_at && a.withdrawals_blocked ? ' Withdrawals are also on hold.' : ''}</Alert></div>}
      <div className="grid-2" style={{ gap: 16, alignItems: 'start' }}>
        <Panel title="Details">
          <dl className="kv">
            <dt>Owner</dt><dd>{a.full_name} · {a.email}</dd>
            <dt>Phone / WhatsApp</dt><dd>{a.user_phone || a.phone} · {a.whatsapp || '—'}</dd>
            <dt>Birthday</dt><dd>{a.birth_date ? new Date(a.birth_date + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }) : "Not given yet"}</dd>
            <dt>Plan</dt><dd>{PLAN_LABEL[a.plan]}{a.plan !== 'free' && a.plan !== 'sub' ? ` · ${ghs(a.fee_minor)}` : ''}{a.plan === 'monthly' ? ` · paid until ${a.paid_until ? dateTime(a.paid_until) : 'not paid'}` : ''}</dd>
            <dt>Store</dt><dd>{a.store_open ? 'Open' : 'Closed by the agent'}</dd>
            <dt>Earnings balance</dt><dd><b>{ghs(data.balanceMinor)}</b></dd>
            {!a.parent_agent_id && <><dt>Recruiting</dt><dd>Fee {ghs(a.recruit_fee_minor)} {a.recruit_plan === 'monthly' ? 'a month' : 'once'} · up to {a.max_subagents} · {a.auto_approve_subagents ? 'auto-approve' : 'approves each one'}</dd></>}
            <dt>Withdrawals</dt><dd>{a.withdrawals_blocked ? 'On hold' : 'Allowed'}</dd>
            <dt>Joined</dt><dd>{dateTime(a.created_at)}</dd>
          </dl>
        </Panel>
        <EditDetails a={a} onDone={(m) => { setMsg(m); reload(); }} />
        <Panel title={a.parent_agent_id ? 'Team' : `Sub-Agents (${data.subagents.length})`}>
          {a.parent_agent_id ? <div className="small">Belongs to <Link to={`/admin/agents/${data.parent?.id}`} className="link">{data.parent?.store_name}</Link>. Sub-Agents cannot recruit.</div>
            : data.subagents.length === 0 ? <div className="small muted">No resellers.</div>
              : <ul className="tree">{data.subagents.map((s: any) => <li key={s.id}><Link to={`/admin/agents/${s.id}`} className="link">{s.store_name}</Link> <span className="tiny muted">/store/{s.slug} · {ghs(s.sales_minor)} delivered</span> <StatusPill status={pill(s.status)} label={STATUS_LABEL[s.status]} /></li>)}</ul>}
        </Panel>
      </div>
      <Panel title="Earnings ledger">
        {data.ledger.length === 0 ? <div className="small muted">No earnings yet.</div> : data.ledger.map((l: any) => (
          <div key={l.id} className="list-row"><div style={{ flex: 1, minWidth: 0 }}><b>{LEDGER_LABEL[l.type] || l.type}</b><div className="tiny muted">{dateTime(l.created_at)}{l.order_reference ? <> · <Link to={`/admin/orders/${l.order_reference}`} className="link mono">{l.order_reference}</Link></> : ''}{l.note && !l.order_reference ? ` · ${l.note}` : ''}</div></div><b style={{ color: l.amount_minor > 0 ? 'var(--success)' : undefined }}>{l.amount_minor > 0 ? '+' : '−'}{ghs(Math.abs(l.amount_minor))}</b></div>
        ))}
      </Panel>
      <div className="grid-2" style={{ gap: 16, alignItems: 'start' }}>
        <Panel title="Recent store orders">{data.orders.length === 0 ? <div className="small muted">None.</div> : data.orders.map((o: any) => <Link key={o.reference} to={`/admin/orders/${o.reference}`} className="list-row"><span className="mono small" style={{ flex: 1 }}>{o.reference}</span><span className="small">{ghs(o.total_minor)}</span><StatusPill status={o.status} /></Link>)}</Panel>
        <Panel title="Fees paid">{data.fees.length === 0 ? <div className="small muted">None.</div> : data.fees.map((f: any) => <div key={f.reference} className="list-row"><span className="small" style={{ flex: 1 }}>{FEE_LABEL[f.kind] || f.kind} · {f.method} · {dateTime(f.created_at)}{f.platform_share_minor ? <span className="tiny muted"> · AIG Data {ghs(f.platform_share_minor)}, agent {ghs(f.agent_share_minor)}</span> : null}</span><b className="small">{ghs(f.amount_minor)}</b><StatusPill status={f.status} /></div>)}</Panel>
      </div>
      <Panel title="History">{data.history.length === 0 ? <div className="small muted">No admin actions yet.</div> : <ul className="event-list">{data.history.map((h: any, i: number) => <li key={i}><b>{h.action}</b> by {h.actor || 'system'} <span className="tiny muted">· {dateTime(h.created_at)}</span>{h.after_data?.note && <div className="tiny muted">{h.after_data.note}</div>}</li>)}</ul>}</Panel>
      {lift && <LiftModal list={[{ id: a.id, name: a.store_name || a.name, under: data.parent?.store_name }]} onClose={() => setLift(false)} onDone={(m) => { setLift(false); done(m); }} />}
      {act && act !== 'plan' && <ReasonAction title={act === 'approve' ? (a.status === 'pending_payment' ? 'Open without payment' : 'Approve this agent') : act === 'reject' ? 'Reject this application' : act === 'pause' ? 'Pause this store' : 'Restore this store'} label="Note (recorded permanently; the agent sees it)" confirmLabel={act === 'approve' ? (a.status === 'pending_payment' ? 'Open store now' : 'Approve') : act === 'reject' ? 'Reject' : act === 'pause' ? 'Pause store' : 'Restore'} onClose={() => setAct(null)} run={(note) => post(`/api/admin/agents/${id}/status`, { action: act, note })} onDone={() => done(act === 'approve' ? 'Agent approved. Their store is live.' : 'Saved.')} />}
      {topup !== null && <AdjustWallet id={String(a.user_id)} name={a.store_name || a.name} balance={topup} onClose={() => setTopup(null)} onDone={(m) => { setTopup(null); setMsg(m); reload(); }} />}
      {act === 'plan' && <PlanModal a={a} onClose={() => setAct(null)} onDone={(opened) => done(opened ? 'Plan updated. Nothing is left to pay, so the store is open now.' : 'Plan updated.')} />}
      {ctl && <ReasonAction title={ctl === 'reinstate' ? 'Bring this sub-agent back' : ctl === 'block_withdrawals' ? 'Hold withdrawals' : 'Allow withdrawals'} label="Note (recorded permanently)" confirmLabel={ctl === 'reinstate' ? 'Bring back and reopen the store' : ctl === 'block_withdrawals' ? 'Hold withdrawals' : 'Allow withdrawals'} onClose={() => setCtl(null)} run={(note) => post(`/api/admin/agents/${id}/controls`, { action: ctl, note })} onDone={() => { setCtl(null); setMsg('Saved.'); reload(); }} />}
    </>
  );
}

function PlanModal({ a, onClose, onDone }: { a: any; onClose: () => void; onDone: (opened: boolean) => void }) {
  const [plan, setPlan] = useState(a.plan === 'sub' ? 'free' : a.plan);
  const [fee, setFee] = useState(minorToCedis(a.fee_minor));
  const [until, setUntil] = useState(a.paid_until ? String(a.paid_until).slice(0, 10) : '');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Modal title="Change plan or fee" onClose={onClose}>
      <Field label="Plan"><Select value={plan} onChange={(e) => setPlan(e.target.value)}><option value="free">Free</option><option value="one_time">One-time payment</option><option value="monthly">Monthly payment</option></Select></Field>
      {plan !== 'free' && <Field label={plan === 'monthly' ? 'Monthly fee (GHS)' : 'Fee (GHS)'}><Input inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value)} /></Field>}
      {plan === 'monthly' && <Field label="Paid until" hint="Leave as it is unless you are giving free time or correcting a payment"><Input type="date" value={until} onChange={(e) => setUntil(e.target.value)} /></Field>}
      {err && <div style={{ marginBottom: 12 }}><Alert>{err}</Alert></div>}
      <button className="btn btn-dark btn-block" disabled={busy} onClick={async () => {
        setBusy(true); setErr(null);
        try { const r = await post(`/api/admin/agents/${a.id}/plan`, { plan, fee_minor: plan === 'free' ? 0 : cedisToMinor(fee) || 0, ...(plan === 'monthly' ? { paid_until: until ? new Date(until + 'T23:59:59Z').toISOString() : null } : {}) }); onDone(!!r.opened); } catch (e) { setErr(errMsg(e)); setBusy(false); }
      }}>{busy ? <Spinner /> : 'Save plan'}</button>
    </Modal>
  );
}

export function AgentPricingPage() {
  usePageTitle('Price list');
  const { data, error, reload } = useLoad<any>('/api/admin/agent-pricing');
  const [edit, setEdit] = useState<Record<number, string>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (error) return <Alert>{error}</Alert>;
  if (!data) return <Loading />;
  return (
    <>
      <button className="btn btn-ghost btn-sm" onClick={() => navigate('/admin/agents')} style={{ paddingLeft: 0 }}><IcBack width={18} height={18} />Agents</button>
      <div className="admin-head"><h1>Price list: customers and agents</h1><button className="btn btn-dark btn-sm" disabled={!Object.keys(edit).length || busy} onClick={async () => {
        setBusy(true); setErr(null); setMsg(null);
        try { await put('/api/admin/agent-pricing', { items: Object.entries(edit).map(([pid, v]) => ({ product_id: Number(pid), price_minor: v.trim() === '' ? null : cedisToMinor(v) })) }); setEdit({}); setMsg('Agent prices saved.'); reload(); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
      }}>{busy ? <Spinner /> : 'Save changes'}</button></div>
      <Alert kind="info">What agents pay per bundle. Leave a price empty to use the default: retail minus {(data.defaultDiscountBps / 100).toFixed(2)}% (change it in Settings). Keep agent prices above your supplier cost. Customer prices are set in Products. Each agent then sets their own sub-agent price above the price you set here.</Alert>
      {msg && <div style={{ marginTop: 10 }}><Alert kind="success">{msg}</Alert></div>}
      {err && <div style={{ marginTop: 10 }}><Alert>{err}</Alert></div>}
      <div className="table-wrap" style={{ marginTop: 12 }}><table className="table">
        <thead><tr><th>Bundle</th><th className="num">Customer price</th><th className="num">Your supplier cost</th><th>Agent price (you set)</th><th className="num">Agents pay now</th><th className="num">Your profit per agent sale</th><th></th></tr></thead>
        <tbody>{data.products.map((p: any) => {
          const v = edit[p.id] ?? (p.agentCostMinor !== null ? minorToCedis(p.agentCostMinor) : '');
          const below = p.supplierCostMinor !== null && v && cedisToMinor(v) < p.supplierCostMinor;
          return (
            <tr key={p.id}>
              <td className="nowrap"><NetworkBadge code={p.network} size="sm" /> <b style={{ marginLeft: 6 }}>{p.dataMb ? dataSize(p.dataMb) : p.name}</b> <span className="tiny muted">{NETWORK_META[p.network]?.name}</span></td>
              <td className="num">{ghs(p.retailMinor)}</td>
              <td className="num">{p.supplierCostMinor !== null ? ghs(p.supplierCostMinor) : '—'}</td>
              <td><input className="input" style={{ minHeight: 40, maxWidth: 120, borderColor: below ? 'var(--danger)' : undefined }} inputMode="decimal" placeholder="Default" value={v} onChange={(e) => setEdit({ ...edit, [p.id]: e.target.value.replace(/[^\d.]/g, '') })} aria-label={`Agent price for ${p.name}`} />{below && <div className="tiny" style={{ color: 'var(--danger)' }}>Below your cost</div>}</td>
              <td className="num">{ghs(p.effectiveCostMinor)}</td>
              <td className="num">{p.supplierCostMinor !== null ? ghs(p.effectiveCostMinor - p.supplierCostMinor) : '—'}</td>
              <td><Link to="/admin/products" className="link tiny">Change customer price</Link></td>
            </tr>
          );
        })}</tbody>
      </table></div>
    </>
  );
}

function GroupsPanel() {
  const { data, error, reload } = useLoad<any>('/api/admin/groups');
  const [name, setName] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const det = useLoad<any>(open ? `/api/admin/groups/${open}` : null, [open]);
  const origin = typeof location !== 'undefined' ? location.origin : '';
  const add = async () => { setErr(null); try { await post('/api/admin/groups', { name }); setName(''); reload(); } catch (e) { setErr(errMsg(e)); } };
  const t = data?.totals;
  return (
    <>
      {error && <Alert>{error}</Alert>}
      <Panel title="Where all sales come from">
        {!t ? <Loading /> : (
          <>
            <div className="small" style={{ display: 'grid', gap: 6 }}>
              <div className="row between"><span>Main link (direct)</span><b>{ghs(t.mainMinor)} · {t.mainOrders} orders</b></div>
              <div className="row between"><span>Agent stores</span><b>{ghs(t.agentMinor)} · {t.agentOrders} orders</b></div>
              <div className="row between"><span>Group links (direct)</span><b>{ghs(t.groupMinor)} · {t.groupOrders} orders</b></div>
              <div className="row between" style={{ borderTop: '1px solid var(--line, #ddd)', paddingTop: 6 }}><span><b>Main sales total</b></span><b>{ghs(t.totalMinor)} · {t.orders} orders</b></div>
            </div>
            <p className="tiny muted" style={{ marginTop: 8 }}>{t.adds ? 'Every sale is counted once. Nothing is lost or hidden.' : 'The parts do not add up. Please contact support.'} Group totals below also include the sales of agents who joined through that group.</p>
          </>
        )}
      </Panel>
      <Panel title="Group links">
        <div className="row" style={{ gap: 8, marginBottom: 12 }}><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Group name, e.g. Kumasi Group" maxLength={40} /><button className="btn btn-dark btn-sm" onClick={add} disabled={name.trim().length < 3}>Create link</button></div>
        {err && <Alert>{err}</Alert>}
        {data?.best && <p className="small" style={{ margin: '0 0 8px' }}>Best group: <b>{data.best}</b></p>}
        {!data ? <Loading /> : data.groups.length === 0 ? <div className="small muted">No groups yet. Create one and share its link.</div> : data.groups.map((g: any) => (
          <div key={g.id} className="list-row" style={{ flexWrap: 'wrap' }}>
            <span className="store-av" style={{ width: 34, height: 34, fontSize: 14 }}>#{g.rank}</span>
            <div style={{ flex: 1, minWidth: 180 }}><b>{g.name}</b>{!g.active && ' (off)'}<div className="tiny muted mono">{origin}/g/{g.slug}</div><div className="tiny muted">{g.agents} agent{g.agents === 1 ? '' : 's'} · {g.orders} orders · {g.dataGb} GB</div></div>
            <div style={{ textAlign: 'right' }}><b>{ghs(g.salesMinor)}</b><div className="row" style={{ gap: 6, marginTop: 4 }}><CopyButton text={`${origin}/g/${g.slug}`} label="Copy" /><button className="btn btn-light btn-sm" onClick={() => setOpen(open === g.id ? null : g.id)}>Members</button><button className="btn btn-ghost btn-sm" onClick={async () => { await post(`/api/admin/groups/${g.id}/active`, { active: !g.active }); reload(); }}>{g.active ? 'Turn off' : 'Turn on'}</button></div></div>
            {open === g.id && <div style={{ flexBasis: '100%', paddingTop: 8 }}>{!det.data ? <Loading /> : det.data.members.length === 0 ? <div className="tiny muted">No agents joined through this link yet.</div> : det.data.members.map((m: any) => <div key={m.id} className="row between tiny" style={{ padding: '3px 0' }}><span>{m.storeName} ({m.name})</span><b>{ghs(m.salesMinor)} · {m.orders} orders</b></div>)}</div>}
          </div>
        ))}
      </Panel>
    </>
  );
}

function EditDetails({ a, onDone }: { a: any; onDone: (m: string) => void }) {
  const [email, setEmail] = useState(a.email || '');
  const [store, setStore] = useState(a.store_name || '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const save = async (body: any, ok: string) => { setBusy(true); setErr(''); try { await post(`/api/admin/agents/${a.id}/profile`, body); onDone(ok); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); } };
  return (
    <Panel title="Change details">
      <Field label="Login email"><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
      <Field label="Store name"><Input value={store} maxLength={40} onChange={(e) => setStore(e.target.value)} /></Field>
      {err && <div style={{ marginBottom: 10 }}><Alert>{err}</Alert></div>}
      <div className="row" style={{ gap: 8 }}>
        <button className="btn btn-dark btn-sm" disabled={busy || (email === a.email && store === a.store_name)} onClick={() => { if (confirm('Save these changes? The change is recorded and the team is alerted.')) save({ email: email !== a.email ? email : undefined, store_name: store !== a.store_name ? store : undefined }, 'Saved.'); }}>{busy ? <Spinner /> : 'Save changes'}</button>
        <button className="btn btn-light btn-sm" disabled={busy} onClick={() => { if (confirm('Clear their withdrawal PIN so they can set a new one?')) save({ clear_pin: true }, 'Withdrawal PIN cleared. They can set a new one.'); }}>Reset withdrawal PIN</button>
      </div>
      <p className="tiny muted" style={{ marginTop: 8 }}>The store link (slug) never changes, so links already shared keep working.</p>
    </Panel>
  );
}


// ---------- Announcement banners for agents and sub-agents ----------
const TONES: [string, string][] = [['green', 'Green'], ['gold', 'Gold'], ['blue', 'Blue'], ['red', 'Red (urgent)']];
const newId = () => Math.random().toString(36).slice(2, 10);
function AnnouncementsAdmin() {
  const [items, setItems] = useState<any[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => { get('/api/admin/agent-announcements').then((r) => setItems(r.items || [])).catch((e) => setErr(errMsg(e))); }, []);
  if (err && !items) return <Alert>{err}</Alert>;
  if (!items) return <Loading />;
  const patch = (i: number, p: any) => { setItems(items.map((x, k) => (k === i ? { ...x, ...p } : x))); setMsg(''); };
  const save = async () => {
    setBusy(true); setErr(''); setMsg('');
    try {
      const clean = items.map((x) => ({ id: x.id, title: x.title || '', text: x.text || '', audience: x.audience || 'all', tone: x.tone || 'green', show: x.show === 'popup' ? 'popup' : 'bar', active: x.active !== false, link_label: x.link_label || undefined, link_url: x.link_url || undefined, ends_at: x.ends_at || undefined }));
      await put('/api/admin/agent-announcements', { items: clean }); setMsg('Saved. The people you chose see it now.');
    } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  return (
    <Panel title="Announcements">
      <p className="small muted" style={{ marginTop: 0 }}>Write anything you want people to know. Choose how it shows: a pop-up in the middle of the screen, or a line at the top of the dashboard. Choose who sees it and the colour. Turn it off whenever you want. Up to 10.</p>
      {items.length === 0 && <div className="small muted" style={{ marginBottom: 10 }}>No announcements yet.</div>}
      {items.map((a, i) => (
        <div key={a.id} className="ann-edit">
          {(() => { const pv = { id: a.id, title: a.title, text: a.text || 'Your message shows here', tone: a.tone || 'green', linkLabel: a.link_label, linkUrl: a.link_url }; return a.show === 'popup' ? <div className="annp-pre"><PopupCard a={pv} preview /></div> : <AnnouncementCard a={pv} />; })()}
          <Field label="Heading (optional)"><Input value={a.title || ''} maxLength={80} onChange={(e) => patch(i, { title: e.target.value })} placeholder="e.g. New prices from Monday" /></Field>
          <Field label="Message"><Textarea value={a.text || ''} maxLength={600} onChange={(e) => patch(i, { text: e.target.value })} placeholder="Write what you want your agents and sub-agents to know" /></Field>
          <div className="grid-2" style={{ gap: 8 }}>
            <Field label="How it shows"><Select value={a.show || 'bar'} onChange={(e) => patch(i, { show: e.target.value })}><option value="popup">Pop-up in the middle of the screen</option><option value="bar">Line at the top of the dashboard</option></Select></Field>
            <Field label="Who sees it"><Select value={a.audience || 'all'} onChange={(e) => patch(i, { audience: e.target.value })}><option value="everyone">Everyone (customers, agents and sub-agents)</option><option value="customers">Customers only</option><option value="all">Agents and sub-agents</option><option value="agents">Agents only</option><option value="resellers">Sub-Agents only</option></Select></Field>
            <Field label="Colour"><Select value={a.tone || 'green'} onChange={(e) => patch(i, { tone: e.target.value })}>{TONES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
            <Field label="Button text (optional)"><Input value={a.link_label || ''} maxLength={30} onChange={(e) => patch(i, { link_label: e.target.value })} placeholder="e.g. Read more" /></Field>
            <Field label="Button link (optional)" hint="Starts with / or https://"><Input value={a.link_url || ''} maxLength={300} onChange={(e) => patch(i, { link_url: e.target.value })} placeholder="https://..." /></Field>
          </div>
          <Field label="Hide automatically after (optional)"><Input type="date" value={(a.ends_at || '').slice(0, 10)} onChange={(e) => patch(i, { ends_at: e.target.value ? `${e.target.value}T23:59:59Z` : '' })} /></Field>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <label className="switch-row"><span className="switch-label">Show it</span><span className={`switch ${a.active !== false ? 'on' : ''}`}><input type="checkbox" role="switch" aria-label="Show this announcement" checked={a.active !== false} onChange={(e) => patch(i, { active: e.target.checked })} /><span className="switch-track" aria-hidden="true"><span className="switch-knob" /></span><span className="switch-state" aria-hidden="true">{a.active !== false ? 'On' : 'Off'}</span></span></label>
            <button className="btn btn-ghost btn-sm" onClick={() => { if (confirm('Remove this announcement?')) { setItems(items.filter((_, k) => k !== i)); setMsg(''); } }}>Remove</button>
          </div>
        </div>
      ))}
      {err && <div style={{ marginBottom: 10 }}><Alert>{err}</Alert></div>}
      {msg && <div style={{ marginBottom: 10 }}><Alert kind="success">{msg}</Alert></div>}
      <div className="row" style={{ gap: 8 }}>
        <button className="btn btn-light" disabled={items.length >= 10} onClick={() => setItems([...items, { id: newId(), title: '', text: '', audience: 'everyone', tone: 'green', show: 'popup', active: true }])}>Add announcement</button>
        <button className="btn btn-dark" disabled={busy} onClick={save}>{busy ? <Spinner /> : 'Save'}</button>
      </div>
    </Panel>
  );
}

/** Month codes: free, made by the admin. One code opens a new agent store or renews a monthly one for 30 days. */
function VouchersPanel() {
  const list = useLoad<any>('/api/admin/agent-vouchers');
  useEffect(() => { const id = setInterval(() => list.reload(), 20000); const f = () => { if (document.visibilityState === 'visible') list.reload(); }; document.addEventListener('visibilitychange', f); return () => { clearInterval(id); document.removeEventListener('visibilitychange', f); }; }, []); // eslint-disable-line
  const [count, setCount] = useState('1');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [fresh, setFresh] = useState<string[]>([]);
  const vs: any[] = list.data?.vouchers ?? [];
  return (
    <>
      <Panel title="Make month codes">
        <p className="small muted" style={{ marginTop: 0 }}>Each code is free and works once. An agent enters it instead of paying: it opens a new store or renews a monthly store for 30 days. Codes cost you nothing to make.</p>
        <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <Field label="How many"><Input inputMode="numeric" value={count} onChange={(e) => setCount(e.target.value.replace(/\D/g, '').slice(0, 2))} style={{ width: 90 }} /></Field>
          <Field label="Note (optional)"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="For Kofi" maxLength={80} /></Field>
          <button className="btn btn-dark" disabled={busy || !Number(count)} onClick={async () => {
            setBusy(true); setErr(null);
            try { const r = await post('/api/admin/agent-vouchers', { count: Number(count), note: note || undefined }); setFresh(r.codes); setNote(''); list.reload(); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
          }}>{busy ? <Spinner /> : 'Make codes'}</button>
        </div>
        {err && <Alert>{err}</Alert>}
        {fresh.length > 0 && (
          <div style={{ marginTop: 12 }}>
            <div className="small muted">New codes. Copy and send them.</div>
            {fresh.map((c) => <div key={c} className="list-row"><span className="mono" style={{ fontWeight: 700, flex: 1 }}>{c}</span><CopyButton text={c} /></div>)}
          </div>
        )}
      </Panel>
      <Panel title="All codes" action={<button className="btn btn-light btn-sm" onClick={() => list.reload()}>Refresh</button>}>
        {list.error && <Alert>{list.error}</Alert>}
        {!list.data ? <Loading /> : vs.length === 0 ? <div className="small muted">No codes yet.</div> : vs.map((v) => (
          <div key={v.id} className="list-row" style={{ flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 180 }}><span className="mono" style={{ fontWeight: 700 }}>{v.code}</span>{v.note && <span className="tiny muted"> · {v.note}</span>}<div className="tiny muted">Made {dateTime(v.created_at)}</div></div>
            {v.redeemed_at ? <span className="small"><b style={{ color: '#b42318' }}>USED</b> by <b>{v.store_name || 'an agent'}</b> · {dateTime(v.redeemed_at)}</span>
              : v.void_at ? <span className="small muted">Cancelled</span>
              : <div className="row" style={{ gap: 6 }}><CopyButton text={v.code} /><button className="btn btn-light btn-sm" onClick={async () => { try { await post(`/api/admin/agent-vouchers/${v.id}/void`); list.reload(); } catch { /* shown on reload */ } }}>Cancel</button></div>}
          </div>
        ))}
      </Panel>
    </>
  );
}
