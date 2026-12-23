import { useState } from 'react';
import { useDelivery } from '../lib/delivery';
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
