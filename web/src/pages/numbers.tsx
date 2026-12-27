// "Many numbers": paste a list of MTN numbers, leave the page, and the site keeps checking until the network accepts them.
import { useEffect, useMemo, useState } from 'react';
import { ApiError, get, post, safeStorage } from '../lib/api';
import { useApp } from '../lib/app-state';
import { navigate, usePageTitle } from '../lib/router';
import { SiteLayout } from '../components/layout';
import { Alert, Select, Spinner, errMsg } from '../components/ui';
import { IcAlert, IcCheckCircle, IcClock, IcCopy } from '../components/icons';

interface Num { phone: string; status: 'checking' | 'ready' | 'refused'; stopped: boolean }
interface List { reference: string; token: string; numbers: Num[]; ready: number; checking: number; refused: number; skipped?: { raw: string; why: string }[] }
const WORD = { ready: 'Ready', checking: 'Checking', refused: 'Not accepted yet' } as const;
const NOTE = { ready: 'Can receive MTN data now.', checking: 'The network has not answered yet. We keep asking.', refused: 'MTN does not accept it now. We ask again every 3 hours.' } as const;
/** The bulk pages read this once and fill their box with it. */
export const BULK_DRAFT = 'bulk-draft';
export const takeBulkDraft = () => { try { const t = sessionStorage.getItem(BULK_DRAFT) || ''; sessionStorage.removeItem(BULK_DRAFT); return t; } catch { return ''; } };

export function ManyNumbers({ store }: { store?: string }) {
  const { user, userLoaded, products, loadProducts } = useApp();
  const saved = `num-list:${store || 'site'}`;
  const [text, setText] = useState('');
  const [list, setList] = useState<List | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [size, setSize] = useState('');
  const [copied, setCopied] = useState('');
  useEffect(() => { loadProducts().catch(() => {}); }, [loadProducts]);
  // Back on the page: the last list of this phone (or this account) is opened again.
  useEffect(() => {
    if (!userLoaded || list) return;
    const [r, t] = (safeStorage().get(saved) || '').split('|');
    if (r && t) get(`/api/numbers/lists/${r}?t=${encodeURIComponent(t)}`).then(setList).catch(() => safeStorage().remove(saved));
    else if (user && !store) get('/api/numbers/mine').then((x) => x.list && setList(x.list)).catch(() => {});
  }, [userLoaded, user]); // eslint-disable-line react-hooks/exhaustive-deps
  const ref = list?.reference; const waiting = !!list && list.checking + list.refused > 0;
  useEffect(() => {
    if (!ref || !waiting) return; let n = 0; let t = 0; let off = false;
    const tick = () => { t = window.setTimeout(async () => { if (document.visibilityState === 'visible') await get(`/api/numbers/lists/${ref}?t=${encodeURIComponent(list!.token)}`).then((r) => { if (!off) setList((o) => (o ? { ...r, skipped: o.skipped } : r)); }).catch(() => {}); n++; if (!off) tick(); }, n < 8 ? 3000 : 20_000); };
    tick(); return () => { off = true; clearTimeout(t); };
  }, [ref, waiting]); // eslint-disable-line react-hooks/exhaustive-deps
  const typed = text.split(/[\r\n,;]+/).filter((l) => l.trim()).length;
  const send = async (value: string) => {
    setBusy(true); setErr(null);
    try { const r = await post('/api/numbers/lists', { text: value, store: store ?? null }); setList(r); setText(''); safeStorage().set(saved, `${r.reference}|${r.token}`); }
    catch (e) { setErr(e instanceof ApiError && e.status === 429 ? 'You sent many lists. Please wait some minutes. Your last list is still being checked.' : errMsg(e)); } finally { setBusy(false); }
  };
  const sizes = useMemo(() => [...new Set((products || []).filter((p) => p.network === 'MTN' && p.kind === 'data' && p.dataMb && !p.soldOut).map((p) => p.dataMb as number))].sort((a, b) => a - b), [products]);
  const ready = list?.numbers.filter((n) => n.status === 'ready').map((n) => n.phone) ?? [];
  const order = () => {
    const mb = Number(size || sizes[0]); const s = mb % 1024 === 0 ? `${mb / 1024}GB` : `${mb}MB`;
    try { sessionStorage.setItem(BULK_DRAFT, ready.slice(0, 50).map((p) => `${p} @ ${s}`).join('\n')); } catch { /* the box stays empty */ }
    navigate(store ? `/store/${store}/bulk` : '/bulk');
  };
  const copy = async (what: string, value: string) => { try { await navigator.clipboard.writeText(value); setCopied(what); setTimeout(() => setCopied(''), 1800); } catch { setErr('Your browser did not allow copying. Press and hold a number to copy it.'); } };
  return (
    <>
      <form className="card" onSubmit={(e) => { e.preventDefault(); void send(text); }}>
        <div className="row between" style={{ marginBottom: 8 }}><label className="step-label" htmlFor="many-text" style={{ margin: 0 }}>Numbers to check</label><span className={`tiny ${typed > 100 ? 'danger-text' : 'muted'}`}>{typed} / 100</span></div>
        <textarea id="many-text" className="textarea bulk-text" style={{ minHeight: 140 }} value={text} onChange={(e) => setText(e.target.value)} placeholder={'0244123456\n0551234567\n0591234567'} spellCheck={false} inputMode="tel" />
        <p className="tiny muted" style={{ margin: '8px 0 12px' }}>One MTN number on each line. Nothing is charged.</p>
        {err && <div style={{ marginBottom: 12 }}><Alert>{err}</Alert></div>}
        <button className="btn btn-yellow btn-block btn-lg" disabled={busy || !typed || typed > 100}>{busy ? <Spinner /> : 'Check numbers'}</button>
      </form>
      {list && (
        <section className="card nl" aria-label="Results">
          <div className="row between"><h2>Results</h2><span className="row" style={{ gap: 6 }}><span className="pill pill-success">{list.ready} ready</span>{list.checking > 0 && <span className="pill pill-warn">{list.checking} checking</span>}</span></div>
          {waiting && <div className="nl-wait"><IcClock aria-hidden="true" /><div><b>{list.checking > 0 ? `Still checking ${list.checking} number${list.checking > 1 ? 's' : ''}` : 'Waiting for MTN'}</b><span>You can leave this page. We keep checking for 7 days{user ? ' and send you a message when a number is ready.' : '. Come back here to see which ones are ready.'}</span></div></div>}
          {ready.length > 0 && sizes.length > 0 && <div className="nl-order"><Select aria-label="Bundle size for each number" value={size || String(sizes[0])} onChange={(e) => setSize(e.target.value)}>{sizes.map((s) => <option key={s} value={s}>{s % 1024 === 0 ? `${s / 1024}GB` : `${s}MB`}</option>)}</Select><button type="button" className="btn btn-dark" onClick={order}>Order ready ({Math.min(50, ready.length)})</button></div>}
          <div className="nl-copy">{ready.length > 0 && <button type="button" className="btn btn-light btn-sm" onClick={() => copy('r', ready.join('\n'))}><IcCopy width={16} height={16} />{copied === 'r' ? 'Copied' : 'Copy ready'}</button>}<button type="button" className="btn btn-light btn-sm" onClick={() => copy('a', list.numbers.map((n) => `${n.phone} ${WORD[n.status]}`).join('\n'))}><IcCopy width={16} height={16} />{copied === 'a' ? 'Copied' : 'Copy all'}</button></div>
          <ul className="nl-list">{[...list.numbers].sort((a, b) => 'rcx'.indexOf(a.status[0] === 'r' && a.status !== 'ready' ? 'x' : a.status[0]) - 'rcx'.indexOf(b.status[0] === 'r' && b.status !== 'ready' ? 'x' : b.status[0])).map((n) => <li key={n.phone} className={`is-${n.status}`}>{n.status === 'ready' ? <IcCheckCircle aria-hidden="true" /> : n.status === 'checking' ? <IcClock aria-hidden="true" /> : <IcAlert aria-hidden="true" />}<div><b className="mono">{n.phone}</b><span>{n.stopped ? 'We stopped after 7 days. Send it again to continue.' : NOTE[n.status]}</span></div><em>{WORD[n.status]}</em></li>)}</ul>
          {!!list.skipped?.length && <p className="small muted" style={{ margin: '12px 0 0' }}>Left out: {list.skipped.map((s) => `${s.raw} (${s.why})`).join('; ')}</p>}
        </section>
      )}
    </>
  );
}

export function StoreNumbersPage({ slug }: { slug: string }) {
  usePageTitle('Verify numbers');
  return <SiteLayout><div className="container" style={{ maxWidth: 640, padding: '24px 16px 48px' }}><h1>Verify numbers</h1><p className="muted">See which MTN numbers can receive data before you order.</p><ManyNumbers store={slug} /></div></SiteLayout>;
}
