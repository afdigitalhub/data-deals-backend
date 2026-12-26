// Opens one order from the tracking results. When we already know the buyer (this phone made the order, they are logged in,
// or they searched with their phone number) it opens at once. If not, it asks for the phone number right here.
import { useState } from 'react';
import { get, post } from '../lib/api';
import { rememberOrder, rememberedOrders, useApp } from '../lib/app-state';
import { normalizePhone } from '../lib/format';
import { navigate } from '../lib/router';
import { Spinner, errMsg } from './ui';

export function OpenOrder({ reference, phone, refund, linkClass }: { reference: string; phone?: string; refund: boolean; linkClass: string }) {
  const { user } = useApp();
  const [ask, setAsk] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const go = (token?: string) => navigate(`/order/${reference}${token ? `?t=${token}` : ''}${refund ? '#refund' : ''}`);
  const withPhone = async (p: string) => {
    const r = await post<{ reference: string; accessToken: string }>('/api/orders/track', { reference, phone: p });
    rememberOrder(r.reference, r.accessToken); go(r.accessToken);
  };
  const open = async () => {
    setErr(null); setBusy(true);
    try {
      const known = rememberedOrders().find((x) => x.r === reference);
      if (known) { go(known.t); return; }
      if (user) { try { await get(`/api/orders/${reference}`); go(); return; } catch { /* not this account's order */ } }
      const p = normalizePhone(phone || '');
      if (p) { await withPhone(p); return; }
      setAsk(true);
    } catch (e) { setErr(errMsg(e)); setAsk(true); } finally { setBusy(false); }
  };
  const send = async () => {
    const p = normalizePhone(typed);
    if (!p) { setErr('Enter a valid phone number, for example 0551234567.'); return; }
    setErr(null); setBusy(true);
    try { await withPhone(p); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  if (!ask) return <button type="button" className={linkClass} disabled={busy} onClick={open}>{busy ? <Spinner /> : refund ? 'Get my money back' : 'Full details'}</button>;
  return (
    <div className="oo-form">
      <label htmlFor={`oo-${reference}`}>Phone number on this order</label>
      <input id={`oo-${reference}`} inputMode="tel" autoComplete="tel" autoFocus placeholder="0551234567" value={typed} onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void send(); } }} />
      {err && <p className="oo-err" role="alert">{err}</p>}
      <button type="button" className="btn btn-yellow btn-sm" disabled={busy} onClick={send}>{busy ? <Spinner /> : refund ? 'Continue to my refund' : 'Open my order'}</button>
    </div>
  );
}
