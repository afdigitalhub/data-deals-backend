import { useEffect, useState, type ReactNode, type InputHTMLAttributes, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { Link } from '../lib/router';
import { NETWORK_META } from '../lib/format';
import { Bolt, Shield, IcAlert, IcCheckCircle, IcX } from './icons';
import { ApiError } from '../lib/api';
import { useApp } from '../lib/app-state';

/** A hand-drawn Christmas hat. Only visible in the festive season (see theme.js), so it can stay in the page all year. */
const XMAS_HAT = (
  <svg className="xhat" viewBox="0 0 120 96" aria-hidden="true" focusable="false"><path d="M10 78C14 42 40 12 76 10c20-1 34 11 38 32-10-9-24-9-31 0-6 9-4 22 13 36z" fill="#D7262D" /><path d="M10 78C14 42 40 12 76 10c-22 12-34 36-34 68z" fill="#B3161B" opacity=".55" /><path d="M52 24c8-5 18-8 26-9-8 10-12 22-12 38-6-3-12-4-18-4 0-10 1-19 4-25z" fill="#E8474D" opacity=".5" /><rect x="2" y="68" width="116" height="24" rx="12" fill="#F8F5EE" /><path d="M6 80c20 6 70 7 108 0" fill="none" stroke="#DAD3C3" strokeWidth="3" strokeLinecap="round" /><circle cx="106" cy="40" r="12" fill="#F8F5EE" /><circle cx="102" cy="37" r="4" fill="#fff" opacity=".7" /></svg>
);

/** Header logo: the same shield as the app icon, and the short name set in Admin → Site & brand. */
export function Logo({ to = '/', light = false }: { to?: string; light?: boolean }) {
  const { config } = useApp();
  const name = config?.brand?.shortName || 'AIG Data';
  const words = name.split(' ');
  const last = words.length > 1 ? words.pop() : null;
  return (
    <Link to={to} className="logo" aria-label={`${config?.business?.name || 'AIG Data Solution'} home`} style={light ? { color: '#fff' } : undefined}>
      <span className="logo-mark-wrap"><img className="logo-mark" src="/images/aig-mark.png" alt="" width={56} height={56} />{XMAS_HAT}</span>
      <span className="logo-words"><span className="logo-name">{words.join(' ')}{last && <> <span className="deals">{last}</span></>}</span><small className="logo-tag">Data Bundle</small></span>
    </Link>
  );
}

export function NetworkBadge({ code, size }: { code: string; size?: 'sm' | 'lg' }) {
  const m = NETWORK_META[code] || { color: '#ddd', ink: '#111', short: code };
  return <span className={`net-badge ${size || ''}`} style={{ background: m.color, color: m.ink }} aria-hidden="true">{m.short}</span>;
}

export function Field({ label, hint, error, children }: { label: string; hint?: ReactNode; error?: string | null; children: ReactNode }) {
  return (
    <label className="field">
      <span className="label">{label}</span>
      {children}
      {error ? <span className="err" role="alert">{error}</span> : hint ? <span className="hint">{hint}</span> : null}
    </label>
  );
}

export function Input({ invalid, ...p }: InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean }) {
  const [show, setShow] = useState(false);
  if (p.type === 'password') {
    return (
      <span className="pw-wrap">
        <input className={`input ${invalid ? 'invalid' : ''}`} aria-invalid={invalid || undefined} {...p} type={show ? 'text' : 'password'} />
        <button type="button" className="pw-eye" onClick={() => setShow((v) => !v)} aria-label={show ? 'Hide password' : 'Show password'} aria-pressed={show}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
            <circle cx="12" cy="12" r="3" />
            {show && <path d="M3 3l18 18" />}
          </svg>
        </button>
      </span>
    );
  }
  return <input className={`input ${invalid ? 'invalid' : ''}`} aria-invalid={invalid || undefined} {...p} />;
}
export function Select(p: SelectHTMLAttributes<HTMLSelectElement>) { return <select className="select" {...p} />; }
export function Textarea(p: TextareaHTMLAttributes<HTMLTextAreaElement>) { return <textarea className="textarea" {...p} />; }

export function Alert({ kind = 'error', children }: { kind?: 'error' | 'success' | 'warn' | 'info' | 'dark'; children: ReactNode }) {
  if (!children) return null;
  return (
    <div className={`alert alert-${kind}`} role={kind === 'error' ? 'alert' : 'status'}>
      {kind === 'success' ? <IcCheckCircle width={20} height={20} style={{ flexShrink: 0 }} /> : kind === 'error' || kind === 'warn' ? <IcAlert width={20} height={20} style={{ flexShrink: 0 }} /> : null}
      <div>{children}</div>
    </div>
  );
}

export function Spinner({ label = 'Loading' }: { label?: string }) {
  return <span className="spinner" role="status" aria-label={label} />;
}

export function Loading({ text = 'Loading…' }: { text?: string }) {
  return <div className="empty"><Spinner /><div className="small" style={{ marginTop: 10 }}>{text}</div></div>;
}

export function Empty({ icon, title, children }: { icon?: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      {icon && <div className="ic">{icon}</div>}
      <div style={{ fontWeight: 800, color: 'var(--ink)', marginBottom: 4 }}>{title}</div>
      {children && <div className="small">{children}</div>}
    </div>
  );
}

const PILL: Record<string, string> = {
  successful: 'success', paid: 'info', queued: 'warn', processing: 'info', pending_payment: 'neutral', payment_failed: 'danger', expired: 'neutral',
  failed: 'danger', needs_review: 'warn', refund_pending: 'warn', refunded: 'neutral',
  success: 'success', initialized: 'neutral', abandoned: 'neutral', reversed: 'danger',
  open: 'warn', awaiting_customer: 'info', resolved: 'success', closed: 'neutral',
  requested: 'warn', approved: 'info', processed: 'success', rejected: 'neutral',
  live: 'success', draft: 'neutral', paused: 'warn', active: 'success', restricted: 'danger', suspended: 'danger',
  sending: 'info', pending: 'info', unknown: 'warn', connected: 'success', not_connected: 'neutral', check_failed: 'danger', untested: 'warn', manual: 'info',
  // Customer delivery words
  registering: 'warn', delivered: 'success', completed: 'success', credited: 'success', wallet: 'dark', needs_review_deposit: 'warn',
  verified: 'success', not_verified: 'warn',
};
const LABEL: Record<string, string> = {
  pending_payment: 'Awaiting payment', payment_failed: 'Payment failed', needs_review: 'Needs review', refund_pending: 'Refund pending', awaiting_customer: 'Awaiting customer',
  successful: 'Delivered', not_connected: 'Not connected', check_failed: 'Check failed', initialized: 'Started', queued: 'Queued',
  sending: 'Sending', registering: 'Reviewing', delivered: 'Delivered', wallet: 'Wallet', verified: 'Verified', not_verified: 'Unverified', abandoned: 'Not paid (abandoned)',
};
export function StatusPill({ status: st, label }: { status: string; label?: string }) {
  // A customer's failed-but-not-refunded order reads "Pending" and gets the calm colour, not red.
  const status = st === 'failed' && (label === 'Pending' || label === 'Refund on the way') ? 'sending' : st === 'failed' && label === 'Refunded' ? 'delivered' : st;
  return <span className={`pill pill-${PILL[status] || 'neutral'}`}>{label || LABEL[status] || status.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())}</span>;
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', k);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', k); document.body.style.overflow = prev; };
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
        <div className="row between" style={{ marginBottom: 10 }}>
          <h3 style={{ margin: 0 }}>{title}</h3>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><IcX /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function errMsg(e: unknown) { return e instanceof ApiError ? e.message : e instanceof Error ? e.message : 'Something went wrong'; }
export function fieldErr(e: unknown, key: string) { return e instanceof ApiError ? e.details?.[key] ?? null : null; }

/** Small hook for async actions with loading and error state. */
export function useAction<A extends unknown[], R>(fn: (...a: A) => Promise<R>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const run = async (...a: A): Promise<R | undefined> => {
    setBusy(true); setError(null);
    try { return await fn(...a); } catch (e) { setError(e); return undefined; } finally { setBusy(false); }
  };
  return { run, busy, error, setError };
}

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="btn btn-light btn-sm" onClick={async () => { try { await navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 1800); } catch { /* ignore */ } }}>
      {done ? 'Copied' : label}
    </button>
  );
}

/** A money box in cedis. You can type freely ("5", "5.", "12.5"); the number is saved as pesewas as you go and tidied when you leave the box. */
export function MoneyInput({ minor, onMinor, ...rest }: { minor: number | null | undefined; onMinor: (m: number) => void } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const show = (m: number | null | undefined) => (m === null || m === undefined ? '' : (m / 100).toFixed(2));
  const parse = (t: string) => { const n = Number(String(t).replace(/,/g, '')); return Number.isFinite(n) ? Math.round(n * 100) : 0; };
  const [text, setText] = useState(show(minor));
  useEffect(() => { if (parse(text) !== (minor ?? 0)) setText(show(minor)); }, [minor]); // eslint-disable-line react-hooks/exhaustive-deps
  return <Input inputMode="decimal" {...rest} value={text} onChange={(e) => { const t = e.target.value; if (!/^[0-9,]*\.?[0-9]{0,2}$/.test(t)) return; setText(t); onMinor(parse(t)); }} onBlur={() => setText(show(parse(text)))} />;
}

/** Quiet reassurance under the price: customers pay only what is shown. Hidden when the admin switches it off. */
export function NoChargeNote({ className }: { className?: string }) {
  const { config } = useApp();
  if (!config?.noCharge?.enabled) return null;
  return (
    <p className={`nocharge ${className || ''}`} role="note">
      <span className="nocharge-ic" aria-hidden="true"><svg viewBox="0 0 20 20" width="14" height="14"><path d="M4.5 10.5l3.4 3.4 7.6-8" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" /></svg></span>
      <span className="nocharge-tx">{config.noCharge.message}</span>
    </p>
  );
}

/** Writes MTN in yellow, AirtelTigo in blue and Telecel in red, wherever the words appear in a line of text. */
export function NetText({ children, tone = 'auto' }: { children: string; tone?: 'auto' | 'dark' | 'light' }) {
  const parts = String(children).split(/(MTN|AirtelTigo|Airtel Tigo|Telecel)/g);
  return (
    <>{parts.map((p, i) => {
      const k = p === 'MTN' ? 'mtn' : p === 'AirtelTigo' || p === 'Airtel Tigo' ? 'at' : p === 'Telecel' ? 'tel' : null;
      return k ? <span key={i} className={`nn nn-${k}${tone === 'dark' ? ' nn-on-dark' : tone === 'light' ? ' nn-on-light' : ''}`}>{p}</span> : p;
    })}</>
  );
}
