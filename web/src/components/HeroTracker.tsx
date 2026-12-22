import { useState, type FormEvent } from 'react';
import { useDelivery } from '../lib/delivery';
import { navigate } from '../lib/router';
import { NetworkBadge } from './ui';

const TRACK_NETS: { code: string; name: string }[] = [{ code: 'MTN', name: 'MTN' }, { code: 'AT', name: 'AirtelTigo' }, { code: 'TELECEL', name: 'Telecel' }];

/** Live delivery times for each network (real numbers from recent orders) and a quick order lookup. */
export function HeroTracker({ inApp = false }: { inApp?: boolean }) {
  const delivery = useDelivery();
  const [ref, setRef] = useState('');
  const live = delivery?.enabled ? delivery : null;
  const go = (e: FormEvent) => { e.preventDefault(); const r = ref.trim().toUpperCase().replace(/[^A-Z0-9]/g, ''); navigate(r ? `/track?ref=${r}` : '/track'); };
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
        <input value={ref} onChange={(e) => setRef(e.target.value)} placeholder="Order number, e.g. AIGK7M2Q9X" aria-label="Order number" autoCapitalize="characters" autoComplete="off" />
        <button type="submit">Track</button>
      </form>
    </section>
  );
}

