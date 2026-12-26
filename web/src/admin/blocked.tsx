// Every number we could not take payment for because the supplier says it is not verified for data bundles.
import { useMemo, useState } from 'react';
import { dateTime, ghs } from '../lib/format';
import { Link, navigate, usePageTitle } from '../lib/router';
import { Alert, Loading, NetworkBadge, Spinner, StatusPill } from '../components/ui';
import { CopyAll, CopyRow, copyToClipboard } from '../components/OrderCard';
import { useLoad } from './common';

/** Numbers that paid, could not receive data and got their money back (or are waiting for it). Kept for good. */
function RefundedNumbers() {
  const [q, setQ] = useState(''); const [term, setTerm] = useState(''); const [note, setNote] = useState('');
  const { data, error } = useLoad<any>(`/api/admin/blocked-numbers/refunded${term ? `?q=${encodeURIComponent(term)}` : ''}`);
  const items: any[] = data?.items || []; const waiting = items.filter((i) => !i.okNow);
  const intl = (p: string) => '233' + p.replace(/\D/g, '').replace(/^0/, '');
  const text = (i: any) => `Hello${i.name ? ' ' + i.name.split(' ')[0] : ''}, this is RICHIE’S DATA CENTER. Your number ${i.phone} can now receive data. You can order again here: ${location.origin}`;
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

export function BlockedNumbersPage() {
  const [tab, setTab] = useState<'all' | 'refunded'>('all');
  return (
    <>
      <div className="row" role="tablist" aria-label="Which numbers" style={{ gap: 8, marginBottom: 14, flexWrap: 'wrap' }}>
        <button type="button" role="tab" aria-selected={tab === 'all'} className={`btn btn-sm ${tab === 'all' ? 'btn-dark' : 'btn-light'}`} onClick={() => setTab('all')}>All unverified</button>
        <button type="button" role="tab" aria-selected={tab === 'refunded'} className={`btn btn-sm ${tab === 'refunded' ? 'btn-dark' : 'btn-light'}`} onClick={() => setTab('refunded')}>Paid, then refunded</button>
      </div>
      {tab === 'all' ? <AllUnverified /> : <><div className="admin-head"><h1>Refunded numbers</h1></div><RefundedNumbers /></>}
    </>
  );
}
function AllUnverified() {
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
      <p className="muted small" style={{ marginTop: -6 }}>Numbers the supplier says are not verified for data bundles, saved here every time, whether we stopped the sale or let it through. Tap a card to select it. Newest first.</p>
      <form className="search-row" onSubmit={(e) => { e.preventDefault(); setTerm(q.trim()); setSel(new Set()); }}><input className="input" placeholder="Search a phone number" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search a phone number" /><button className="btn btn-dark">Search</button></form>
      {error && <Alert>{error}</Alert>}
      {!data ? <Loading /> : items.length === 0 ? <div className="panel empty">No blocked numbers yet. They are recorded here when a customer tries to buy for a number the supplier has not verified.</div> : (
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
                <div className="ocard-title"><b>{i.state === 'checking' ? 'Checking' : 'Unverified'}</b>{!i.blocked && <span className="pill pill-warn">Let through</span>}{i.verifiedSince && <span className="pill pill-success">Verified since</span>}</div>
                <b className="ocard-price">{i.attempts}×</b>
              </header>
              <CopyRow label="Phone" value={i.phone} />
              <div className="ocard-line"><span className="ocard-label">First tried</span><span>{dateTime(i.firstSeen)}</span></div>
              <div className="ocard-line"><span className="ocard-label">Last tried</span><span>{dateTime(i.lastSeen)}</span></div>
              {i.store && <div className="ocard-line"><span className="ocard-label">Store</span><span>{i.store}</span></div>}
              <CopyAll text={detail(i)} />
            </article>
          ))}</div>
        </>
      )}
    </>
  );
}
