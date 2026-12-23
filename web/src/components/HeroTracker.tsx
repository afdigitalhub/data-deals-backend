import { useState, type FormEvent } from 'react';
import { post } from '../lib/api';
import { InstantStrip } from './delivery';
import { ghClock, ghStamp, minutesText, tookText, useDelivery } from '../lib/delivery';
import { dateTime } from '../lib/format';
import { Link } from '../lib/router';
import { NetworkBadge, StatusPill, errMsg } from './ui';

const TRACK_NETS: { code: string; name: string }[] = [{ code: 'MTN', name: 'MTN' }, { code: 'AT', name: 'AirtelTigo' }, { code: 'TELECEL', name: 'Telecel' }];

const tierOf = (m: number) => (m <= 15 ? 1 : m <= 30 ? 2 : m <= 60 ? 3 : m <= 120 ? 4 : m <= 240 ? 5 : 6);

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
  const [sel, setSel] = useState('MTN');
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
          const fast = !!d && !slow && d.minutes <= 10;
          const pct = d ? Math.max(12, Math.min(100, 100 - d.minutes * 6)) : 82;
          return (
            <li key={n.code} className={`${slow ? 'slow' : ''}${sel === n.code ? ' on' : ''}`} data-net={n.code}>
              <button type="button" className="htrack-pick" aria-pressed={sel === n.code} onClick={() => setSel(n.code)}>
                <span className="htrack-net"><NetworkBadge code={n.code} size="sm" />{n.name}</span>
                <span className="htrack-bar" aria-hidden="true"><i style={{ width: pct + '%' }} /></span>
                <span className="htrack-time">{d ? (slow ? `about ${d.minutes} min` : `under ${d.minutes} min`) : 'minutes'}{fast ? ' 🔥' : ''}</span>
              </button>
            </li>
          );
        })}
      </ul>
      {(() => {
        const d = live?.networks[sel];
        if (!d) return null;
        const name = TRACK_NETS.find((n) => n.code === sel)?.name || sel;
        const slow = d.state === 'slow';
        const fast = !slow && (d.recent?.[0]?.tookSeconds ?? d.minutes * 60) <= 900;
        const rows = live?.mode === 'fixed' ? [] : (d.recent?.length ? d.recent : d.lastOrder ? [{ ref: '', tookSeconds: d.lastOrder.tookSeconds, deliveredAt: d.lastOrder.deliveredAt }] : []);
        return (
          <div className={`htrack-detail t${tierOf(d.minutes)}${slow ? ' slow' : ''}`} data-net={sel} aria-live="polite">
            {fast && <InstantStrip name={name} minutes={d.minutes} />}
            <div className="htrack-detail-head"><b>{name} delivery</b><span>{fast ? '🔥 ' : ''}{slow ? <>Slower than usual: about <b>{minutesText(d.minutes)}</b></> : fast ? <b>Fast: arriving within minutes</b> : <>Arriving in under <b>{minutesText(d.minutes)}</b></>}</span></div>
            {rows.map((o, k) => (
              <div key={k} className="htrack-detail-lane">
                <b>{k === 0 ? 'Latest order' : 'Before that'} · {tookText(o.tookSeconds)}</b>{o.ref ? <em>#{o.ref}</em> : null}
                <span>placed {ghStamp(new Date(new Date(o.deliveredAt).getTime() - o.tookSeconds * 1000).toISOString())} → delivered {ghStamp(o.deliveredAt)}</span>
              </div>
            ))}
            {live?.mode !== 'fixed' && d.inFlight && <div className="htrack-detail-flight"><b>Checking now</b> · #{d.inFlight.ref}</div>}
            {d.checkedAt && <div className="htrack-detail-checked">Last checked {ghClock(d.checkedAt)}</div>}
          </div>
        );
      })()}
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
