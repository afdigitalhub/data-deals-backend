import { useState } from 'react';
import { useDelivery } from '../lib/delivery';
import { DeliveryCard } from './delivery';
import { TrackLookup } from './TrackLookup';
import { NetworkBadge } from './ui';

const TRACK_NETS: { code: string; name: string }[] = [{ code: 'MTN', name: 'MTN' }, { code: 'AT', name: 'AirtelTigo' }, { code: 'TELECEL', name: 'Telecel' }];

/** Live delivery times for each network (real numbers from recent orders) and an order lookup that answers right here. */
export function HeroTracker({ inApp = false }: { inApp?: boolean }) {
  const delivery = useDelivery();
  const [sel, setSel] = useState('MTN');
  const live = delivery?.enabled ? delivery : null;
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
      {live ? <DeliveryCard network={sel} info={live} /> : <TrackLookup />}
    </section>
  );
}
