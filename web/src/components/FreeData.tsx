// Customer side: the FREE DATA button and the claim sheet (type the code, enter the number, tap Claim now).
import { useEffect, useState, type FormEvent } from 'react';
import { get, post } from '../lib/api';
import { normalizePhone } from '../lib/format';
import { navigate } from '../lib/router';
import { Spinner, errMsg, fieldErr } from './ui';
import { IcGift, IcX } from './icons';

export function FreeDataButton({ storeSlug, floating = false }: { storeSlug?: string; floating?: boolean }) {
  const [on, setOn] = useState(false);
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState('');
  const [phone, setPhone] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [won, setWon] = useState<{ gb: number; network: string; to: string } | null>(null);
  // The floating gift button comes and goes by itself so it never nags: visible 30 seconds, hidden 3 minutes, again and again.
  const [peek, setPeek] = useState(true);
  useEffect(() => {
    if (!floating) return;
    let t: number;
    const cycle = (show: boolean) => { setPeek(show); t = window.setTimeout(() => cycle(!show), show ? 30_000 : 180_000); };
    cycle(true);
    return () => window.clearTimeout(t);
  }, [floating]);
  const close = () => { setOpen(false); setWon(null); setErr(null); };
  useEffect(() => { get(`/api/free/available${storeSlug ? `?store=${encodeURIComponent(storeSlug)}` : ''}`).then((r) => setOn(!!r.available?.enabled)).catch(() => {}); }, [storeSlug]);
  if (!on) return null;
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(null);
    const n = normalizePhone(phone);
    if (!n) { setErr(new Error('Enter a valid Ghana mobile number, e.g. 0241234567')); return; }
    setBusy(true);
    try { const r = await post('/api/free/claim', { code, phone: n, store_slug: storeSlug }); setWon({ gb: r.claim.gb, network: r.claim.network, to: `/order/${r.claim.reference}?t=${r.claim.accessToken}&paid=1` }); } catch (e2) { setErr(e2); } finally { setBusy(false); }
  };
  return (
    <>
      <button type="button" className="free-data-btn" onClick={() => setOpen(true)}><IcGift width={20} height={20} /><span>FREE DATA</span><i className="free-live" aria-hidden="true">LIVE</i></button>
      {floating && (peek || open) && <button type="button" className="free-fab" aria-label="Claim free data" onClick={() => setOpen(true)}><IcGift width={22} height={22} /><span>FREE</span></button>}
      {open && (
        <div className="fc-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
          <div className="fc-card" role="dialog" aria-modal="true" aria-label="Claim free data">
            <div className="fc-head"><div><h3>Claim Free Data</h3><p>Type the code. Pasting is off.</p></div><button type="button" className="fc-x" onClick={close} aria-label="Close"><IcX /></button></div>
            {won ? (
              <div className="fc-win" role="status">
                <div className="fc-party" aria-hidden="true">🎉</div>
                <h4>Congratulations! You won {won.gb}GB {won.network} data!</h4>
                <p>It is on its way to {phone}.</p>
                <button type="button" className="btn btn-yellow btn-block" onClick={() => navigate(won.to)}>See my free data</button>
              </div>
            ) : (
              <form noValidate onSubmit={submit}>
                <label className="fc-label" htmlFor="fc-code">Your code</label>
                <input id="fc-code" className="fc-input" value={code} onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} onPaste={(e) => e.preventDefault()} onDrop={(e) => e.preventDefault()} autoCapitalize="characters" autoComplete="off" maxLength={20} placeholder="e.g. K7M2QX9A" />
                {fieldErr(err, 'code') ? <div className="fc-err">{fieldErr(err, 'code')}</div> : null}
                <label className="fc-label" htmlFor="fc-phone">Number to receive the data</label>
                <input id="fc-phone" className="fc-input" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="0241234567" />
                {err ? <div className="fc-err">{errMsg(err)}</div> : null}
                <button className="btn btn-yellow btn-block" disabled={busy || code.length < 4 || !phone}>{busy ? <Spinner /> : 'Claim now'}</button>
              </form>
            )}
          </div>
        </div>
      )}
    </>
  );
}
