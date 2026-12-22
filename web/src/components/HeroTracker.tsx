import { useState, type FormEvent } from 'react';
import { post } from '../lib/api';
import { useDelivery } from '../lib/delivery';
import { dateTime } from '../lib/format';
import { Link } from '../lib/router';
import { NetworkBadge, StatusPill, errMsg } from './ui';

const TRACK_NETS: { code: string; name: string }[] = [{ code: 'MTN', name: 'MTN' }, { code: 'AT', name: 'AirtelTigo' }, { code: 'TELECEL', name: 'Telecel' }];

const took = (from: string, to: string) => {
  const s = Math.max(0, Math.round((new Date(to).getTime() - new Date(from).getTime()) / 1000));
  return s < 90 ? `${s} seconds` : s < 5400 ? `${Math.round(s / 60)} minutes` : `${Math.round(s / 3600)} hours`;
};

/** Live delivery times for each network (real numbers from recent orders) and an order lookup that answers right here. */
export function HeroTracker({ inApp = false }: { inApp?: boolean }) {
  const delivery = useDelivery();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [found, setFound] = useState<any[] | null>(null);
  const live = delivery?.enabled ? delivery : null;
  const go = async (e: FormEvent) => {
    e.preventDefault(); setErr(null); setFound(null);
    const raw = text.trim();
    if (!raw) { setErr('Type your order number or phone number.'); return; }
    const digits = raw.replace(/\D/g, '');
    const isPhone = digits.length >= 9 && !/[A-Za-z]/.test(raw);
    setBusy(true);
    try {
      const r = await post<{ orders: any[] }>('/api/orders/lookup', isPhone ? { phone: raw } : { reference: raw });
      setFound(r.orders);
    } catch (e2) { setErr(errMsg(e2)); } finally { setBusy(false); }
  };
  return (
    <section className={`htrack${inApp ? ' in-app' : ''}`} aria-label="Delivery tracker">
      <header className="htrack-head"><b>Delivery tracker</b><span className="htrack-live"><i aria-hidden="true" />{live ? 'Live' : 'Usually minutes'}</span></header>
      <ul className="htrack-rows">
        {TRACK_NETS.map((n) => {
          const d = live?.networks[n.code];
          const slow = d?.state === 'slow';
          const pct = d ? Math.max(12, Math.min(100, 100 - d.minutes * 6)) : 82;
          return (
            <li key={n.code} className={slow ? 'slow' : ''} data-net={n.code}>
              <span className="htrack-net"><NetworkBadge code={n.code} size="sm" />{n.name}</span>
              <span className="htrack-bar" aria-hidden="true"><i style={{ width: pct + '%' }} /></span>
              <span className="htrack-time">{d ? (slow ? `about ${d.minutes} min` : `under ${d.minutes} min`) : 'minutes'}</span>
            </li>
          );
        })}
      </ul>
      <form className="htrack-form" onSubmit={go}>
        <input value={text} onChange={(e) => { setText(e.target.value); if (!e.target.value.trim()) { setFound(null); setErr(null); } }} placeholder="Order number or phone number" aria-label="Order number or phone number" autoCapitalize="characters" autoComplete="off" />
        <button type="submit" disabled={busy}>{busy ? '…' : 'Track'}</button>
      </form>
      {err && <p className="htrack-err" role="alert">{err}</p>}
      {found && (
        <ul className="htrack-res" aria-live="polite">
          {found.map((o) => (
            <li key={o.reference}>
              <div className="htrack-res-top"><NetworkBadge code={o.network} size="sm" /><b>{o.product}</b><StatusPill status={o.status} label={o.statusLabel} /></div>
              <div className="htrack-res-line">Order <span className="mono">{o.reference}</span>{o.recipient ? <> · to {o.recipient}</> : null}</div>
              <div className="htrack-res-line">Placed {dateTime(o.placedAt)}</div>
              {o.deliveredAt ? <div className="htrack-res-line ok">Delivered {dateTime(o.deliveredAt)} · took {took(o.placedAt, o.deliveredAt)}</div> : <div className="htrack-res-line">Not delivered yet. We are working on it.</div>}
              <Link to={`/track?ref=${o.reference}`} className="htrack-res-more">Full details</Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
