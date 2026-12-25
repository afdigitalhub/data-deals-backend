// "Claim a code": campaign codes the admin shares outside the site (WhatsApp etc.). People TYPE the code with
// their phone number; there is no copy button and the code is never shown on the site. The server checks every rule.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, get, post } from '../lib/api';
import { useApp } from '../lib/app-state';
import { dateOnly } from '../lib/format';
import { Link, useLocation } from '../lib/router';
import { Modal, Spinner } from './ui';
import { IcAlert, IcX } from './icons';

export type ClaimAvailability = { show: boolean; active: boolean; qualifies: boolean; close: boolean };

/** Shared, small cache: one request per page view and sign-in state. */
let cache: { key: string; at: number; p: Promise<ClaimAvailability> } | null = null;
export function useClaimAvailability(): ClaimAvailability | null {
  const { user, userLoaded } = useApp();
  const [a, setA] = useState<ClaimAvailability | null>(null);
  const key = user ? `u${user.id}` : 'guest';
  useEffect(() => {
    if (!userLoaded) return;
    if (!cache || cache.key !== key || Date.now() - cache.at > 60_000) {
      cache = { key, at: Date.now(), p: get('/api/claim/available').then((r) => r.available as ClaimAvailability).catch(() => ({ show: false, active: false, qualifies: false, close: false })) };
    }
    let live = true;
    cache.p.then((x) => { if (live) setA(x); });
    return () => { live = false; };
  }, [key, userLoaded]);
  return a;
}
export const forgetClaimAvailability = () => { cache = null; };

/** The gift mark used on the pill and the cards: a small gold ribbon box. */
export function GiftMark({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <rect x="3.5" y="9" width="17" height="11" rx="2" />
      <path d="M3.5 13h17M12 9v11" />
      <path d="M12 9c-2-4-6.5-3.6-6 -1.2C6.3 9.2 9 9 12 9Zm0 0c2-4 6.5-3.6 6-1.2C17.7 9.2 15 9 12 9Z" />
    </svg>
  );
}

type Success = { reward: string; expiresAt: string | null; phone: string; code: string };

export function ClaimForm({ onDone, compact = false }: { onDone?: () => void; compact?: boolean }) {
  const { user } = useApp();
  const [code, setCode] = useState('');
  const [phone, setPhone] = useState(user?.phone || '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<{ message: string; field: 'code' | 'phone' | null; locked: boolean } | null>(null);
  const [ok, setOk] = useState<Success | null>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (!compact) codeRef.current?.focus(); }, [compact]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    const digits = phone.replace(/\D/g, '');
    if (!code.trim()) { setErr({ message: 'Type the code you were sent.', field: 'code', locked: false }); return; }
    if (digits.length < 10) { setErr({ message: 'Enter the 10-digit number that buys the bundles.', field: 'phone', locked: false }); return; }
    setBusy(true);
    try {
      const r = await post('/api/claim', { code, phone: digits });
      setOk(r.claim); forgetClaimAvailability();
    } catch (x) {
      const c = x instanceof ApiError ? x.code : undefined;
      const field = c === 'claim_bad_code' || c === 'claim_expired' || c === 'claim_full' ? 'code' : c === 'claim_unknown_number' || c === 'claim_needs_orders' || c === 'claim_audience' || x instanceof ApiError && x.details?.phone ? 'phone' : null;
      setErr({ message: x instanceof Error ? x.message : 'Something went wrong', field, locked: c === 'claim_locked' || (x instanceof ApiError && x.status === 429) });
    } finally { setBusy(false); }
  };

  if (ok) {
    return (
      <div className="claim-ok" role="status" aria-live="polite">
        <span className="claim-ok-seal" aria-hidden="true"><svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round"><path d="m5 12.5 4.2 4.2L19 7" /></svg></span>
        <p className="claim-ok-kicker">Code claimed</p>
        <h3 className="claim-ok-title">You get {ok.reward}</h3>
        <dl className="claim-ok-facts">
          <div><dt>Number</dt><dd className="mono">{ok.phone}</dd></div>
          <div><dt>Use by</dt><dd>{ok.expiresAt ? dateOnly(ok.expiresAt) : 'No end date'}</dd></div>
        </dl>
        <p className="small claim-ok-note">It comes off automatically when you buy a bundle for this number, on RICHIE’S DATA CENTER and on every RICHIE’S DATA CENTER store. Nothing to type at checkout.</p>
        <div className="claim-ok-actions">
          <Link to="/data-bundles" className="btn btn-yellow" onClick={onDone}>Buy a bundle now</Link>
          {onDone && <button type="button" className="btn btn-light" onClick={onDone}>Done</button>}
        </div>
      </div>
    );
  }

  return (
    <form className="claim-form" onSubmit={submit} noValidate>
      <label className="field">
        <span className="label">Code</span>
        <input ref={codeRef} className={`input claim-code-input ${err?.field === 'code' ? 'invalid' : ''}`} value={code} maxLength={30}
          onChange={(e) => { setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9-\s]/g, '')); setErr(null); }}
          autoComplete="off" autoCorrect="off" autoCapitalize="characters" spellCheck={false} inputMode="text" placeholder="Type the code you were sent" aria-invalid={err?.field === 'code' || undefined} />
      </label>
      <label className="field">
        <span className="label">Phone number</span>
        <input className={`input ${err?.field === 'phone' ? 'invalid' : ''}`} value={phone} type="tel" inputMode="tel" maxLength={13} autoComplete="tel-national"
          onChange={(e) => { setPhone(e.target.value.replace(/[^\d\s]/g, '')); setErr(null); }} placeholder="024 000 0000" aria-invalid={err?.field === 'phone' || undefined} />
        <span className="hint">The number you buy bundles for. The reward is saved on it.</span>
      </label>
      {err && (
        <div className={`claim-err ${err.locked ? 'is-locked' : ''}`} role="alert">
          <IcAlert width={18} height={18} style={{ flexShrink: 0, marginTop: 1 }} />
          <span>{err.message}{err.field === 'phone' && /not received a bundle/.test(err.message) && <> <Link to="/data-bundles" className="link" onClick={onDone}>Buy a bundle</Link></>}</span>
        </div>
      )}
      <button className="btn btn-dark btn-block btn-lg" disabled={busy || !!err?.locked}>{busy ? <Spinner label="Checking" /> : 'Claim code'}</button>
      <p className="tiny muted claim-fine">One claim per number for each code. Codes are shared by RICHIE’S DATA CENTER on WhatsApp and social media.</p>
    </form>
  );
}

export function ClaimSheet({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="Claim a code" onClose={onClose}>
      <ClaimForm onDone={onClose} />
    </Modal>
  );
}

const DISMISS_KEY = 'aig-claim-pill-dismissed';
const dismissed = () => { try { return sessionStorage.getItem(DISMISS_KEY) === '1'; } catch { return false; } };

/** The floating gold "Claim code" pill. Only while a campaign is open (and, signed in, only if you qualify or are close). */
export function ClaimFab() {
  const a = useClaimAvailability();
  const { path } = useLocation();
  const [hidden, setHidden] = useState(dismissed);
  const [open, setOpen] = useState(false);
  // Not on forms where it would get in the way, nor on portal work pages (their dashboards show the inline card).
  const hideOn = /^\/(checkout|login|register|rewards\/claim)/.test(path) || /^\/(agent|account)\/./.test(path);
  if (!a?.show || hidden || hideOn) return open ? <ClaimSheet onClose={() => setOpen(false)} /> : null;
  return (
    <>
      <div className="claim-fab" data-ready={a.qualifies || undefined}>
        <button type="button" className="claim-fab-btn" onClick={() => setOpen(true)} aria-haspopup="dialog">
          <span className="claim-fab-mark"><GiftMark size={17} /></span>
          <span className="claim-fab-text">Claim code</span>
        </button>
        <button type="button" className="claim-fab-x" aria-label="Hide the Claim code button" onClick={() => { try { sessionStorage.setItem(DISMISS_KEY, '1'); } catch { /* private mode */ } setHidden(true); }}><IcX width={14} height={14} /></button>
      </div>
      {open && <ClaimSheet onClose={() => setOpen(false)} />}
    </>
  );
}

/** Inline dashboard card: "You have a code to claim". */
export function ClaimNudge() {
  const a = useClaimAvailability();
  const [open, setOpen] = useState(false);
  if (!a?.qualifies) return open ? <ClaimSheet onClose={() => setOpen(false)} /> : null;
  return (
    <>
      <section className="claim-nudge" aria-label="Code to claim">
        <span className="claim-nudge-mark" aria-hidden="true"><GiftMark size={22} /></span>
        <div className="claim-nudge-copy">
          <b>You have a code to claim</b>
          <span>Got a code from us on WhatsApp? Type it with your number to save the reward for your next bundle.</span>
        </div>
        <button type="button" className="btn btn-yellow claim-nudge-btn" onClick={() => setOpen(true)}>Claim</button>
      </section>
      {open && <ClaimSheet onClose={() => setOpen(false)} />}
    </>
  );
}
