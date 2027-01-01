// Every number we could not take payment for because the supplier says it is not verified for data bundles.
import { useMemo, useState } from 'react';
import { post } from '../lib/api';
import { dateTime, ghs } from '../lib/format';
import { Link, navigate, usePageTitle } from '../lib/router';
import { Alert, Loading, Modal, NetworkBadge, Spinner, StatusPill, errMsg } from '../components/ui';
import { CopyAll, CopyRow, copyToClipboard } from '../components/OrderCard';
import { Panel, useLoad } from './common';
import { SupplierChips, orderFor } from './marks';

/** Numbers that paid, could not receive data and got their money back (or are waiting for it). Kept for good. */
function RefundedNumbers() {
  const [q, setQ] = useState(''); const [term, setTerm] = useState(''); const [note, setNote] = useState('');
  const { data, error } = useLoad<any>(`/api/admin/blocked-numbers/refunded${term ? `?q=${encodeURIComponent(term)}` : ''}`);
  const items: any[] = data?.items || []; const waiting = items.filter((i) => !i.okNow);
  const intl = (p: string) => '233' + p.replace(/\D/g, '').replace(/^0/, '');
  const text = (i: any) => `Hello${i.name ? ' ' + i.name.split(' ')[0] : ''}, this is AIG Data Solution. Your number ${i.phone} can now receive data. You can order again here: ${location.origin}`;
  return (
    <>
      <p className="muted small" style={{ marginTop: -6 }}>People who paid but whose number was not verified. They stay here for good, so you can call them back when the number is verified.</p>
      <form className="search-row" onSubmit={(e) => { e.preventDefault(); setTerm(q.trim()); }}><input className="input" placeholder="Search a phone number" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search a refunded number" /><button className="btn btn-dark">Search</button></form>
      {error && <Alert>{error}</Alert>}
      {!data ? <Loading /> : items.length === 0 ? <div className="panel empty">{term ? 'No number matches.' : 'No refunded numbers yet.'}</div> : (
        <>
          <div className="toolbar" style={{ alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <button className="btn btn-yellow btn-sm" disabled={!waiting.length} onClick={async () => { setNote((await copyToClipboard(waiting.map((i) => i.phone).join('\n'))) ? 'Copied.' : 'Could not copy. Try again.'); setTimeout(() => setNote(''), 2500); }}>Copy waiting numbers ({waiting.length})</button>
            {note && <span className="small" role="status" style={{ color: 'var(--success)', fontWeight: 700 }}>{note}</span>}
          </div>
          <div className="ocard-list">{items.map((i) => (
            <article key={i.phone} className="ocard">
              <header className="ocard-head"><NetworkBadge code={i.network} size="sm" /><div className="ocard-title"><b>{i.product}</b><StatusPill status={i.status === 'refunded' ? 'delivered' : i.status} label={i.status === 'refunded' ? 'Refunded' : i.status === 'refund_pending' ? 'Refund on the way' : 'Not refunded yet'} />{i.okNow && <span className="pill pill-success">Works now</span>}</div><b className="ocard-price">{ghs(i.amountMinor)}</b></header>
              <CopyRow label="Phone" value={i.phone} />
              {i.contactPhone && i.contactPhone !== i.phone && <CopyRow label="Contact" value={i.contactPhone} />}
              {(i.name || i.store) && <div className="ocard-line"><span className="ocard-label">Customer</span><span>{[i.name, i.store].filter(Boolean).join(' · ')}</span></div>}
              <div className="ocard-line"><span className="ocard-label">Order</span><span><Link to={`/admin/orders/${i.reference}`} className="link">{i.reference}</Link> · {dateTime(i.date)}</span></div>
              <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                <a className="btn btn-dark btn-sm" target="_blank" rel="noopener" href={`https://wa.me/${intl(i.contactPhone || i.phone)}?text=${encodeURIComponent(text(i))}`}>Tell them on WhatsApp</a>
                <a className="btn btn-light btn-sm" href={`sms:+${intl(i.contactPhone || i.phone)}?body=${encodeURIComponent(text(i))}`}>SMS from my phone</a>
              </div>
            </article>
          ))}</div>
        </>
      )}
    </>
  );
}

type Num = { phone: string; name: string | null; bought: boolean; told: boolean; texted?: boolean; suppliers?: any[]; checkedAt: string | null };
/** Refused before, verified now. Customers of the main website first, then each agent with his own numbers. */
function VerifiedNow() {
  usePageTitle('Verified numbers');
  const { data, error, reload } = useLoad<any>('/api/admin/blocked-numbers/verified'); const [who, setWho] = useState<'customers' | 'agents'>('customers'); const [old, setOld] = useState(false);
  const [pick, setPick] = useState<Set<string>>(new Set()); const [pickA, setPickA] = useState<Set<number>>(new Set()); const [busy, setBusy] = useState(''); const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  const show = (l: Num[]) => l.filter((x) => x.bought === old); const customers: Num[] = show(data?.customers ?? []);
  const agents: any[] = (data?.agents ?? []).map((g: any) => ({ ...g, list: show(g.numbers) })).filter((g: any) => g.list.length); const total = agents.reduce((n, g) => n + g.list.length, 0);
  const run = async (k: string, fn: () => Promise<string>) => { setBusy(k); setErr(''); setMsg(''); try { setMsg(await fn()); reload(); } catch (e) { setErr(errMsg(e)); } finally { setBusy(''); } };
  const copy = async (l: string[]) => { setErr(''); setMsg((await copyToClipboard(l.join('\n'))) ? `Copied ${l.length} number${l.length === 1 ? '' : 's'}.` : 'Could not copy. Try again.'); };
  const sms = (l: string[]) => { try { sessionStorage.setItem('dd_msg_phones', JSON.stringify(l.slice(0, 300))); } catch { /* ignore */ } navigate('/admin/messages?aud=phones&msg=verified'); };
  const tell = (ids: number[]) => run('tell', async () => { const r = await post<any>('/api/admin/blocked-numbers/tell-agents', { ids }); setPickA(new Set()); return `${r.agents} agent${r.agents === 1 ? ' was' : 's were'} told about ${r.numbers} number${r.numbers === 1 ? '' : 's'}.`; });
  const flip = <T,>(s: Set<T>, v: T) => { const n = new Set(s); if (n.has(v)) n.delete(v); else n.add(v); return n; };
  const chosen = customers.filter((c) => pick.has(c.phone)).map((c) => c.phone); const allC = customers.length > 0 && chosen.length === customers.length; const canTell = (g: any) => g.canTell && g.list.some((x: Num) => !x.told); const canSms = (g: any) => !!data?.smsOn && !!g.sms;
  const fresh = agents.filter((g) => canTell(g) || canSms(g)); const ticked = fresh.filter((g) => pickA.has(g.id)); const chosenA = ticked.filter(canTell).map((g) => g.id as number); const smsA = ticked.filter(canSms); const allA = fresh.length > 0 && ticked.length === fresh.length;
  const [text, setText] = useState<any[] | null>(null); const parts = (text ?? []).reduce((n, g) => n + g.sms.parts, 0);
  const sendSms = (l: any[]) => run('sms', async () => { try { const r = await post<any>('/api/admin/blocked-numbers/sms-agents', { ids: l.map((g) => g.id) }); setPickA(new Set()); return `SMS sent to ${r.agents} agent${r.agents === 1 ? '' : 's'} about ${r.numbers} number${r.numbers === 1 ? '' : 's'}.${r.failed.length ? ` It did not go to ${r.failed.join(', ')}. ${r.why}` : ''}`; } finally { setText(null); } });
  const intl = (p: string) => '233' + p.replace(/\D/g, '').replace(/^0/, ''); const words = (g: any) => `Hello ${g.store}, these numbers are verified now and can receive MTN data:\n${g.list.map((x: Num) => x.phone).join('\n')}\nYou can sell to them. AIG Data Solution`;
  return (
    <>
      <div className="admin-head"><h1>Verified numbers</h1><button className="btn btn-light btn-sm" disabled={!!busy} onClick={() => run('check', async () => { const r = await post<any>('/api/admin/blocked-numbers/recheck'); return r.count ? `Checking ${r.count} number${r.count === 1 ? '' : 's'} with the network, a few every minute. You can leave this page and come back.` : 'Every number was checked a moment ago.'; })}>{busy === 'check' ? <Spinner /> : 'Check all again'}</button></div>
      <p className="muted small" style={{ marginTop: -6 }}>These numbers were refused before and are verified now. They left the unverified list by themselves.{data ? ` Still not verified: ${data.waiting}${data.checking ? ` (${data.checking} being checked)` : ''}.` : ''}{data?.lastChecked ? ` Last check: ${dateTime(data.lastChecked)}.` : ''}</p>
      {error && <Alert>{error}</Alert>}{err && <div style={{ marginBottom: 12 }}><Alert>{err}</Alert></div>}{msg && <div style={{ marginBottom: 12 }}><Alert kind="success">{msg}</Alert></div>}
      <div className="vn-bar"><div className="seg" role="tablist" aria-label="Whose numbers">{([['customers', `Customers (${customers.length})`], ['agents', `Agents & sub-agents (${total})`]] as const).map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={who === k} className={who === k ? 'active' : ''} onClick={() => setWho(k)}>{l}</button>)}</div>
        <label className="check small"><input type="checkbox" checked={old} onChange={(e) => { setOld(e.target.checked); setPick(new Set()); setPickA(new Set()); }} />Show the ones that already got data{data ? ` (${[...data.customers, ...data.agents.flatMap((g: any) => g.numbers)].filter((x: Num) => x.bought).length})` : ''}</label></div>
      {!data ? <Loading /> : who === 'customers' ? <Panel title="Customers of the main website">
        {customers.length === 0 ? <div className="small muted">{old ? 'None yet.' : 'None right now. Tap Check all again to ask the network.'}</div> : <>
          <div className="pick-bar can-wrap"><label><input type="checkbox" checked={allC} onChange={() => setPick(allC ? new Set() : new Set(customers.map((c) => c.phone)))} />Select all</label><span className="row" style={{ gap: 8 }}><button className="btn btn-light btn-sm" disabled={!chosen.length} onClick={() => copy(chosen)}>Copy{chosen.length ? ` (${chosen.length})` : ''}</button>{!old && <button className="btn btn-light btn-sm" disabled={!chosen.length || chosen.length > 30} onClick={() => orderFor(chosen, customers.find((c) => c.phone === chosen[0])?.suppliers)}>Order</button>}{!old && <button className="btn btn-dark btn-sm" disabled={!chosen.length} onClick={() => sms(chosen)}>Send SMS</button>}</span></div>
          <ul className="pick-list">{customers.map((c) => <li key={c.phone} className={pick.has(c.phone) ? 'on' : ''}><label><input type="checkbox" checked={pick.has(c.phone)} onChange={() => setPick(flip(pick, c.phone))} /><span><b>{c.phone}</b><small>{[c.name, c.bought ? 'Already got data' : c.checkedAt ? `Verified ${dateTime(c.checkedAt)}` : 'Verified'].filter(Boolean).join(' · ')}</small></span></label>{!old && <SupplierChips list={c.suppliers} />}</li>)}</ul></>}
      </Panel> : <Panel title="Agents and sub-agents">
        {agents.length === 0 ? <div className="small muted">{old ? 'None yet.' : 'None right now. Tap Check all again to ask the network.'}</div> : <>
          {!old && <div className="pick-bar can-wrap"><label><input type="checkbox" checked={allA} disabled={!fresh.length} onChange={() => setPickA(allA ? new Set() : new Set(fresh.map((g) => g.id)))} />Select all</label><span className="row" style={{ gap: 8 }}>{data.smsOn && <button className="btn btn-light btn-sm" disabled={!smsA.length || !!busy} onClick={() => setText(smsA)}>SMS{smsA.length ? ` (${smsA.length})` : ''}</button>}<button className="btn btn-dark btn-sm" disabled={!chosenA.length || busy === 'tell'} onClick={() => tell(chosenA)}>{busy === 'tell' ? <Spinner /> : `Tell them${chosenA.length ? ` (${chosenA.length})` : ''}`}</button></span></div>}
          <ul className="pick-list vn-agents">{agents.map((g) => { const can = !old && fresh.includes(g); return <li key={g.id}><label>{can && <input type="checkbox" checked={pickA.has(g.id)} onChange={() => setPickA(flip(pickA, g.id))} />}<span><b>{g.store}</b><small>{g.reseller ? 'Sub-Agent' : 'Agent'} · {g.list.length} number{g.list.length === 1 ? '' : 's'}{old ? '' : `${g.canTell ? (canTell(g) ? '' : ' · Told already') : ' · No login'}${g.list.every((x: Num) => x.texted) ? ' · SMS sent' : ''}`}</small></span></label>
            <p className="vn-nums">{g.list.map((x: Num) => <span key={x.phone}>{x.phone}</span>)}</p>{!old && <SupplierChips list={g.list[0]?.suppliers} />}<div className="row" style={{ gap: 8 }}><button type="button" className="btn btn-light btn-sm" onClick={() => copy(g.list.map((x: Num) => x.phone))}>Copy</button>{!old && <button type="button" className="btn btn-light btn-sm" onClick={() => orderFor(g.list.map((x: Num) => x.phone), g.list[0]?.suppliers)}>Order</button>}{!old && canSms(g) && <button type="button" className="btn btn-light btn-sm" disabled={!!busy} onClick={() => setText([g])}>SMS</button>}{!old && g.phone && <a className="btn btn-light btn-sm" target="_blank" rel="noopener" href={`https://wa.me/${intl(g.phone)}?text=${encodeURIComponent(words(g))}`}>WhatsApp</a>}</div></li>; })}</ul>
          {!old && <p className="tiny muted">Tell them sends each one only their own numbers, in their inbox and on their phone. It is free. SMS goes to the phone number they registered with and uses your SMS credit.</p>}</>}
      </Panel>}
      {text && <Modal title={text.length === 1 ? `SMS to ${text[0].store}` : `SMS to ${text.length} agents`} onClose={() => setText(null)}>
        <p className="small muted" style={{ marginTop: 0 }}>{text.length === 1 ? <>To <b>{text[0].sms.to}</b>, the phone number they registered with.</> : 'Each one gets only their own numbers, on the phone number they registered with.'} This uses {parts} SMS.</p>
        <div className="vn-sms">{text.map((g) => <p key={g.id}>{text.length > 1 && <b>{g.store} · {g.sms.to}</b>}{g.sms.text}</p>)}</div>
        <div className="row" style={{ gap: 8, marginTop: 14 }}><button className="btn btn-dark" disabled={!!busy} onClick={() => sendSms(text)}>{busy === 'sms' ? <Spinner /> : 'Send SMS'}</button><button className="btn btn-light" onClick={() => setText(null)}>Cancel</button></div>
      </Modal>}
    </>
  );
}

export function BlockedNumbersPage() {
  const [tab, setTab] = useState<'all' | 'verified' | 'refunded'>(() => new URLSearchParams(location.search).get('tab') === 'verified' ? 'verified' : 'all');
  return (
    <>
      <div className="row" role="tablist" aria-label="Which numbers" style={{ gap: 8, marginBottom: 14, flexWrap: 'wrap' }}>
        <button type="button" role="tab" aria-selected={tab === 'all'} className={`btn btn-sm ${tab === 'all' ? 'btn-dark' : 'btn-light'}`} onClick={() => setTab('all')}>All unverified</button>
        <button type="button" role="tab" aria-selected={tab === 'verified'} className={`btn btn-sm ${tab === 'verified' ? 'btn-dark' : 'btn-light'}`} onClick={() => setTab('verified')}>Verified</button>
        <button type="button" role="tab" aria-selected={tab === 'refunded'} className={`btn btn-sm ${tab === 'refunded' ? 'btn-dark' : 'btn-light'}`} onClick={() => setTab('refunded')}>Paid, then refunded</button>
      </div>
      {tab === 'all' ? <AllUnverified onVerified={() => setTab('verified')} /> : tab === 'verified' ? <VerifiedNow /> : <><div className="admin-head"><h1>Refunded numbers</h1></div><RefundedNumbers /></>}
    </>
  );
}
function AllUnverified({ onVerified }: { onVerified: () => void }) {
  usePageTitle('Unverified numbers');
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  const { data, error, reload, loading } = useLoad<any>(`/api/admin/blocked-numbers${term ? `?q=${encodeURIComponent(term)}` : ''}`);
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [note, setNote] = useState('');
  const items: any[] = useMemo(() => data?.items || [], [data]);
  const picked = items.filter((i) => sel.has(i.id));
  const allOn = items.length > 0 && items.every((i) => sel.has(i.id));
  const detail = (i: any) => `${i.phone} (${i.network})\nTried ${i.attempts} time${i.attempts === 1 ? '' : 's'}\nFirst: ${dateTime(i.firstSeen)}\nLast: ${dateTime(i.lastSeen)}${i.store ? `\nStore: ${i.store}` : ''}`;
  const copy = async (text: string, what: string) => { setNote((await copyToClipboard(text)) ? `Copied ${what}.` : 'Could not copy. Try again.'); setTimeout(() => setNote(''), 2500); };
  return (
    <>
      <div className="admin-head"><h1>Unverified numbers</h1><button className="btn btn-light btn-sm" onClick={reload}>{loading ? <Spinner /> : 'Refresh'}</button></div>
      <p className="muted small" style={{ marginTop: -6 }}>Numbers the supplier says are not verified for data bundles, saved here every time, whether we stopped the sale or let it through. The website asks about them again by itself. Newest first.{data?.moved ? <> <button type="button" className="link" onClick={onVerified}>{data.moved} verified number{data.moved === 1 ? '' : 's'} moved to Verified</button>.</> : ''}</p>
      <form className="search-row" onSubmit={(e) => { e.preventDefault(); setTerm(q.trim()); setSel(new Set()); }}><input className="input" placeholder="Search a phone number" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search a phone number" /><button className="btn btn-dark">Search</button></form>
      {error && <Alert>{error}</Alert>}
      {!data ? <Loading /> : items.length === 0 ? <div className="panel empty">{data.moved ? (term ? 'This number is verified now. Open Verified to see it.' : 'No unverified number right now.') : 'No unverified numbers yet.'} They are recorded here when a customer tries to buy for a number the supplier has not verified.</div> : (
        <>
          <div className="toolbar" style={{ alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <label className="check small"><input type="checkbox" checked={allOn} onChange={(e) => setSel(e.target.checked ? new Set(items.map((i) => i.id)) : new Set())} />Select all ({items.length})</label>
            <button className="btn btn-yellow btn-sm" onClick={() => { const all = [...new Set(items.map((i) => i.phone))]; copy(all.join('\n'), `all ${all.length} number${all.length === 1 ? '' : 's'}`); }}>Copy all numbers ({new Set(items.map((i) => i.phone)).size})</button>
            <button className="btn btn-dark btn-sm" disabled={!picked.length} onClick={() => copy(picked.map((i) => i.phone).join('\n'), `${picked.length} number${picked.length === 1 ? '' : 's'}`)}>Copy numbers{picked.length ? ` (${picked.length})` : ''}</button>
            <button className="btn btn-yellow btn-sm" onClick={() => navigate('/admin/messages?aud=unverified')}>Send SMS to all ({new Set(items.map((i) => i.phone)).size})</button>
            <button className="btn btn-dark btn-sm" disabled={!picked.length} onClick={() => { try { sessionStorage.setItem('dd_msg_phones', JSON.stringify([...new Set(picked.map((i) => i.phone))].slice(0, 300))); } catch { /* ignore */ } navigate('/admin/messages?aud=phones'); }}>Send SMS to chosen{picked.length ? ` (${new Set(picked.map((i) => i.phone)).size})` : ''}</button>
            <button className="btn btn-light btn-sm" disabled={!picked.length} onClick={() => copy(picked.map(detail).join('\n\n'), 'all details')}>Copy all details</button>
            {note && <span className="small" style={{ color: 'var(--success)', fontWeight: 700 }}>{note}</span>}
          </div>
          <div className="ocard-list">{items.map((i) => (
            <article key={i.id} className={`ocard ${sel.has(i.id) ? 'selected' : ''}`} onClick={() => { const n = new Set(sel); if (n.has(i.id)) n.delete(i.id); else n.add(i.id); setSel(n); }} style={{ cursor: 'pointer' }}>
              <header className="ocard-head">
                <input type="checkbox" aria-label={`Select ${i.phone}`} checked={sel.has(i.id)} onClick={(e) => e.stopPropagation()} onChange={(e) => { const n = new Set(sel); if (e.target.checked) n.add(i.id); else n.delete(i.id); setSel(n); }} />
                <NetworkBadge code={i.network} size="sm" />
                <div className="ocard-title"><b>{i.state === 'checking' ? 'Checking' : 'Unverified'}</b>{!i.blocked && <span className="pill pill-warn">Let through</span>}</div>
                <b className="ocard-price">{i.attempts}×</b>
              </header>
              <CopyRow label="Phone" value={i.phone} />
              <div className="ocard-line"><span className="ocard-label">First tried</span><span>{dateTime(i.firstSeen)}</span></div>
              <div className="ocard-line"><span className="ocard-label">Last tried</span><span>{dateTime(i.lastSeen)}</span></div>
              {i.store && <div className="ocard-line"><span className="ocard-label">Store</span><span>{i.store}</span></div>}
              <SupplierChips list={i.suppliers} />
              <CopyAll text={detail(i)} />
            </article>
          ))}</div>
        </>
      )}
    </>
  );
}
