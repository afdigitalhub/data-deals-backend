// The referral bonus wallet: money set aside for referral rewards, what waits, and every movement.
import { useState } from 'react';
import { post, put } from '../lib/api';
import { cedisToMinor, dateTime, ghs, minorToCedis, randomKey } from '../lib/format';
import { Link, usePageTitle } from '../lib/router';
import { Alert, Field, Input, Loading, Spinner, StatusPill, errMsg } from '../components/ui';
import { Panel, useLoad } from './common';
import { Flip } from './emergency';

const TYPE: Record<string, string> = { add: 'Money added', take: 'Money taken out', reward: 'Bonus given', give_back: 'Bonus came back' };
export function BonusPage() {
  usePageTitle('Referral bonus wallet');
  const [page, setPage] = useState(1);
  const { data, error, reload } = useLoad<any>(`/api/admin/bonus?page=${page}`, [page]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null); const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<'add' | 'take'>('add'); const [amt, setAmt] = useState(''); const [note, setNote] = useState(''); const [low, setLow] = useState<string | null>(null); const [key, setKey] = useState(randomKey);
  if (error) return <Alert>{error}</Alert>;
  if (!data) return <Loading />;
  const s = data.setting; const may = data.owner && !busy; const m = cedisToMinor(amt); const good = m >= 100;
  const run = async (fn: () => Promise<any>, text: (r: any) => string) => { setBusy(true); setMsg(null); try { const r = await fn(); setMsg({ ok: true, text: text(r) }); setAmt(''); setNote(''); setLow(null); setKey(randomKey()); reload(); } catch (e) { setMsg({ ok: false, text: errMsg(e) }); } finally { setBusy(false); window.scrollTo({ top: 0, behavior: 'smooth' }); } };
  const gave = (r: any) => (r.given ? ` ${r.given} waiting ${r.given === 1 ? 'bonus was' : 'bonuses were'} given.` : '');
  return (
    <>
      <div className="admin-head"><h1>Referral bonus wallet</h1></div>
      {msg && <div style={{ margin: '0 0 12px' }}><Alert kind={msg.ok ? 'success' : 'error'}>{msg.text}</Alert></div>}
      <Panel title="Money for bonuses" action={<StatusPill status={!s.enabled ? 'neutral' : data.balanceMinor < s.low_minor ? 'warn' : 'success'} label={!s.enabled ? 'Not used' : data.balanceMinor <= 0 ? 'Empty' : data.balanceMinor < s.low_minor ? 'Low' : 'Ready'} />}>
        <div className="bw-big">{ghs(data.balanceMinor)}</div>
        {s.enabled && data.waiting > 0 && <div style={{ margin: '10px 0' }}><Alert kind="warn"><b>{data.waiting} {data.waiting === 1 ? 'bonus is' : 'bonuses are'} waiting for {ghs(data.waitingMinor)}.</b> Add money and they are given by themselves, oldest first.</Alert></div>}
        <dl className="mg-facts"><div><dt>Added in all</dt><dd>{ghs(data.addedMinor)}</dd></div><div><dt>Given this month</dt><dd>{ghs(data.givenMonthMinor)}</dd></div><div><dt>Given in all</dt><dd>{ghs(data.givenMinor)}</dd></div>{data.takenMinor > 0 && <div><dt>Taken out</dt><dd>{ghs(data.takenMinor)}</dd></div>}</dl>
        {data.owner && (
          <form className="mg-act" onSubmit={(e) => { e.preventDefault(); if (good) run(() => post('/api/admin/bonus/move', { kind: mode, amount_minor: m, note: note.trim() || null, key }), (r) => `${mode === 'add' ? `${ghs(m)} added.` : `${ghs(m)} taken out.`} ${gave(r).trim()}${r.given ? ' ' : ''}The wallet has ${ghs(r.balanceMinor)} now.`); }}>
            <div className="seg" role="radiogroup" aria-label="Add or take out" style={{ marginBottom: 12 }}>{([['add', 'Add money'], ['take', 'Take out']] as const).map(([v, l]) => <button key={v} type="button" role="radio" aria-checked={mode === v} className={mode === v ? 'active' : ''} onClick={() => setMode(v)}>{l}</button>)}</div>
            <Field label="Amount (GHS)"><Input inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value.replace(/[^\d.]/g, ''))} placeholder="50.00" /></Field>
            <Field label="Note (optional)"><Input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} placeholder="Example: January bonuses" /></Field>
            <button className="btn btn-dark" disabled={!may || !good}>{busy ? <Spinner /> : mode === 'add' ? 'Add money' : 'Take out'}</button>
            <p className="small muted" style={{ margin: '12px 0 0' }}>You are setting aside money you already have. Nothing is charged by Paystack. Keep the same amount in your Mobile Money or bank, so it is there when bonuses are used.</p>
          </form>
        )}
      </Panel>
      <Panel title="How it works">
        <Flip label="Pay referral bonuses from this wallet" note={s.enabled ? 'Bonuses never touch your profit. Without money here, they wait.' : 'Bonuses are paid at once, and they reduce your profit.'} on={s.enabled} disabled={!may} set={(on) => run(() => put('/api/admin/bonus', { ...s, enabled: on }), (r) => `${on ? 'Bonuses now come from this wallet.' : 'Bonuses now come from your profit.'}${gave(r)}`)} />
        <form className="em-amt" onSubmit={(e) => { e.preventDefault(); const v = cedisToMinor(low || '0'); run(() => put('/api/admin/bonus', { ...s, low_minor: v }), () => `You get an alert below ${ghs(v)}.`); }}>
          <Field label="Tell me when it is below (GHS)"><Input inputMode="decimal" disabled={!data.owner} value={low ?? minorToCedis(s.low_minor)} onChange={(e) => setLow(e.target.value.replace(/[^\d.]/g, ''))} /></Field>
          <button className="btn btn-dark" disabled={!may || low === null}>Save</button>
        </form>
        <p className="small muted" style={{ margin: 0 }}>It pays for commission, the prize for a new customer, invite credits and referral discounts. You set how much each one is in <Link to="/admin/rewards" className="link">Rewards & promos</Link>.</p>
      </Panel>
      <Panel title="Every movement">
        {data.rows.length === 0 ? <p className="small muted" style={{ margin: 0 }}>Nothing yet. The first money you add shows here.</p> : data.rows.map((r: any) => (
          <div key={r.id} className="em-price"><span><b>{TYPE[r.type]}</b><span className="small muted">{r.for ? `${r.for}. ` : ''}{r.note}</span><span className="small muted">{dateTime(r.at)}{r.by ? `, by ${r.by}` : ''}</span></span><span><b style={{ color: r.amountMinor > 0 ? 'var(--success)' : undefined }}>{r.amountMinor > 0 ? '+' : '-'}{ghs(Math.abs(r.amountMinor))}</b><span className="small muted">Left {ghs(r.leftMinor)}</span></span></div>
        ))}
        {(page > 1 || data.more) && <div className="row between" style={{ marginTop: 12 }}><button className="btn btn-light btn-sm" disabled={page === 1} onClick={() => setPage(page - 1)}>Newer</button><button className="btn btn-light btn-sm" disabled={!data.more} onClick={() => setPage(page + 1)}>Older</button></div>}
      </Panel>
    </>
  );
}
