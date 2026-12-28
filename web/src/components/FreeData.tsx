// Customer side: the FREE DATA button and the claim sheet (type the code, enter the number, tap Claim now).
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { get, post, safeStorage } from '../lib/api';
import { normalizePhone } from '../lib/format';
import { navigate } from '../lib/router';
import { Spinner, errMsg, fieldErr } from './ui';
import { IcGift, IcX } from './icons';

/** The floating FREE DATA pill. Drag it anywhere; a tap opens the claim sheet. It remembers where you left it. */
function DragPill({ onOpen }: { onOpen: () => void }) {
  const KEY = 'dd_free_pill';
  const ref = useRef<HTMLButtonElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(() => { try { const j = JSON.parse(safeStorage().get(KEY) || 'null'); return j && typeof j.x === 'number' && typeof j.y === 'number' ? j : null; } catch { return null; } });
  const drag = useRef<{ sx: number; sy: number; ox: number; oy: number; moved: boolean } | null>(null);
  const clamp = (x: number, y: number) => {
    const el = ref.current; const w = el?.offsetWidth ?? 150; const h = el?.offsetHeight ?? 46;
    const low = (document.querySelector('.bottom-nav') as HTMLElement | null)?.offsetHeight ?? 0; // never under the bottom menu bar
    return { x: Math.min(Math.max(8, x), window.innerWidth - w - 8), y: Math.min(Math.max(64, y), window.innerHeight - h - (low ? low + 10 : 8)) };
  };
  useEffect(() => {
    const fix = () => setPos((p) => (p ? clamp(p.x, p.y) : p));
    fix(); const t = window.setTimeout(fix, 1500);
    window.addEventListener('resize', fix); return () => { window.clearTimeout(t); window.removeEventListener('resize', fix); };
  }, []);
  const style = pos ? { left: pos.x, top: pos.y, right: 'auto', bottom: 'auto' } : undefined;
  return (
    <button ref={ref} type="button" className="free-pill" style={style} aria-label="Free data. Drag to move, tap to claim"
      onPointerDown={(e) => { const r = e.currentTarget.getBoundingClientRect(); drag.current = { sx: e.clientX, sy: e.clientY, ox: r.left, oy: r.top, moved: false }; e.currentTarget.setPointerCapture(e.pointerId); }}
      onPointerMove={(e) => { const d = drag.current; if (!d) return; const dx = e.clientX - d.sx; const dy = e.clientY - d.sy; if (!d.moved && Math.hypot(dx, dy) < 6) return; d.moved = true; setPos(clamp(d.ox + dx, d.oy + dy)); }}
      onPointerUp={() => { const d = drag.current; drag.current = null; if (!d) return; if (d.moved) { try { if (pos) safeStorage().set(KEY, JSON.stringify(pos)); } catch { /* ignore */ } } else onOpen(); }}
      onPointerCancel={() => { drag.current = null; }}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(); } }}>
      <IcGift width={20} height={20} /><span>FREE DATA</span><i className="free-live" aria-hidden="true">LIVE</i>
    </button>
  );
}

export function FreeDataButton({ storeSlug, floating = false }: { storeSlug?: string; floating?: boolean }) {
  const [on, setOn] = useState(false);
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState('');
  const [phone, setPhone] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [won, setWon] = useState<{ gb: number; network: string; to: string } | null>(null);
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
      {floating ? <DragPill onOpen={() => setOpen(true)} /> : <button type="button" className="free-data-btn" onClick={() => setOpen(true)}><IcGift width={22} height={22} /><span>FREE DATA</span></button>}
      {open && createPortal(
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
        </div>, document.body)}
    </>
  );
}
