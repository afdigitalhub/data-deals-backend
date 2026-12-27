import { useState } from 'react';
import { minutesText, useDelivery, type DeliveryInfo } from '../lib/delivery';
import { DeliveryCard, tierFor } from './delivery';
import { TrackLookup } from './TrackLookup';
import { NetworkBadge } from './ui';

const TRACK_NETS: { code: string; name: string }[] = [{ code: 'MTN', name: 'MTN' }, { code: 'AT', name: 'AirtelTigo' }, { code: 'TELECEL', name: 'Telecel' }];

/** Live delivery times for each network (real numbers from recent orders) and an order lookup that answers right here. */
export function HeroTracker({ inApp = false }: { inApp?: boolean }) {
  const delivery = useDelivery();
  const [sel, setSel] = useState('MTN');
  const live = delivery?.enabled ? delivery : null;
  return (
    <section className={`htrack${inApp ? ' in-app' : ''}${live ? ` tt t${tierFor(live, sel)}` : ''}`} aria-label="Delivery tracker">
      <header className="htrack-head"><b>Delivery tracker</b><span className="htrack-live"><i aria-hidden="true" />{live ? 'Live' : 'Usually minutes'}</span></header>
      <div className="htrack-tabs" role="tablist" aria-label="Network">
        {TRACK_NETS.map((n) => (
          <button key={n.code} type="button" role="tab" aria-selected={sel === n.code} className={sel === n.code ? 'on' : ''} onClick={() => setSel(n.code)}><NetworkBadge code={n.code} size="sm" />{n.name}</button>
        ))}
      </div>
      {live ? <DeliveryCard network={sel} info={live} /> : <TrackLookup />}
    </section>
  );
}

/** "8 min", "1 hour" or "4h 50m": short enough for a small box on a phone. */
const shortTime = (m: number) => (m > 60 && m % 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : minutesText(m).replace('minutes', 'min'));
/** The same headline time the big card shows for this network: the real latest delivery, or the slow estimate. */
function headline(info: DeliveryInfo, code: string): string | null {
  const d = info.networks[code]; if (!d) return null;
  if (d.state === 'slow') return '~' + shortTime(d.minutes);
  const secs = info.mode === 'fixed' ? null : d.recent?.length ? d.recent[0].tookSeconds : d.lastOrder?.tookSeconds ?? null;
  if (secs === null) return '< ' + shortTime(d.minutes);
  const m = secs < 60 ? 0 : Math.round(secs / 60);
  return m === 0 ? 'Instant' : '~' + shortTime(m);
}

/** Small tracker for the agent dashboard: all three networks at a glance, and one box to find any order. */
export function SmallTracker() {
  const delivery = useDelivery();
  const live = delivery?.enabled ? delivery : null;
  const nets = live ? TRACK_NETS.map((n) => ({ ...n, time: headline(live, n.code) })).filter((n) => n.time) : [];
  return (
    <section className="htrack in-app is-small" aria-label="Delivery tracker">
      <header className="htrack-head"><b>Delivery tracker</b>{nets.length > 0 && <span className="htrack-live"><i aria-hidden="true" />Live</span>}</header>
      {nets.length > 0 && <div className="htrack-mini">{nets.map((n) => <div key={n.code}><NetworkBadge code={n.code} size="sm" /><span>{n.name}</span><b>{n.time}</b></div>)}</div>}
      <TrackLookup />
    </section>
  );
}
