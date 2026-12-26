// Free data won on the spin wheel: one tap sends it to the winner's number, or to another number they type.
import { useState } from 'react';
import { post } from '../lib/api';
import { dateOnly, normalizePhone } from '../lib/format';
import { Link } from '../lib/router';
import { Input, Spinner, errMsg } from './ui';

export interface Prize { state: 'ready' | 'claimed' | 'expired'; retry?: boolean; network: string; expiresAt: string | null; phone: string | null; order: { reference: string; accessToken: string } | null }

export function PrizeClaim({ prize, url, label }: { prize: Prize; url: string; label: string }) {
  const [p, setP] = useState(prize);
  const [other, setOther] = useState(!prize.phone || !!prize.retry);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const claim = async () => {
    setErr(null);
    const n = other ? normalizePhone(typed) : null;
    if (other && !n) { setErr('Enter a valid Ghana mobile number, for example 0241234567.'); return; }
    setBusy(true);
    try {
      const r = await post<{ claim: { reference: string; accessToken: string } }>(url, n ? { phone: n } : {});
      setP({ ...p, state: 'claimed', phone: n ? `${n.slice(0, 3)}••••${n.slice(-3)}` : p.phone, order: { reference: r.claim.reference, accessToken: r.claim.accessToken } });
    } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  if (p.state === 'expired') return <p className="small muted pz-line">This prize was not claimed in time, so it has expired.</p>;
  if (p.state === 'claimed') return <p className="small pz-line" role="status"><b>Claimed.</b> Your {label} goes to {p.phone}. {p.order && <Link to={`/order/${p.order.reference}?t=${p.order.accessToken}`} className="link">See the delivery</Link>}</p>;
  return (
    <div className="pz">
      <p className="small pz-line">{p.retry && <><b>It could not be delivered to {p.phone}.</b> Your prize is safe. </>}{other ? `Which number should get the ${label}?` : <>It will be sent to <b className="nowrap">{p.phone}</b>.</>}{p.expiresAt ? ` Claim it before ${dateOnly(p.expiresAt)}.` : ''}</p>
      {other && <Input inputMode="tel" autoComplete="tel" aria-label="Number to receive the data" placeholder="0241234567" value={typed} onChange={(e) => setTyped(e.target.value)} />}
      {err && <p className="pz-err" role="alert">{err}</p>}
      <div className="row" style={{ gap: 8 }}>
        <button type="button" className="btn btn-yellow" disabled={busy} onClick={claim}>{busy ? <Spinner /> : `Claim my ${label}`}</button>
        {p.phone && !p.retry && <button type="button" className="btn btn-light btn-sm" disabled={busy} onClick={() => { setOther(!other); setErr(null); }}>{other ? `Use ${p.phone}` : 'Send to another number'}</button>}
      </div>
    </div>
  );
}
