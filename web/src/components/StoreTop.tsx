// The top of an agent's store: big name and quick buttons, how fast the network is now, and the bundles to buy first.
import { dataSize, ghs, NETWORK_META } from '../lib/format';
import { ghStamp, minutesText, useDelivery } from '../lib/delivery';
import { Link } from '../lib/router';
import { IcArrow, IcBolt, IcCheckCircle, IcClock, IcList, IcTruck, IcUser } from './icons';

const name = (c: string) => (c === 'AT' ? 'AirtelTigo' : NETWORK_META[c]?.name || c);
const go = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });

export function StoreActions({ slug, mashup }: { slug: string; mashup: boolean }) {
  const q = `?store=${encodeURIComponent(slug)}`;
  return (
    <div className="stop-acts">
      <button type="button" className="is-main" onClick={() => go('store-buy')}>Buy data<IcArrow width={18} height={18} aria-hidden="true" /></button>
      <Link to={`/result-checkers${q}`}><IcList width={18} height={18} aria-hidden="true" />Result checkers</Link>
      {mashup && <button type="button" onClick={() => go('store-mashup')}><IcBolt width={18} height={18} aria-hidden="true" />MashUp packs</button>}
      <Link to={`/afa${q}`}><IcUser width={18} height={18} aria-hidden="true" />AFA registration</Link>
      <Link to={`/track${q}`}><IcTruck width={18} height={18} aria-hidden="true" />Track order</Link>
    </div>
  );
}

/** The real time of the last delivery. Words and colour always follow that time. */
export function StoreSpeed({ network }: { network: string }) {
  const info = useDelivery(); const d = info?.enabled ? info.networks[network] : null; if (!d) return null;
  const last = info!.mode === 'fixed' ? null : d.recent?.[0] ?? (d.lastOrder ? { ref: '', ...d.lastOrder } : null);
  const mins = last ? Math.max(1, Math.round(last.tookSeconds / 60)) : d.minutes; const n = name(network);
  const [tone, title, text] = !last ? [d.state === 'slow' ? 'mid' : 'ok', `${n} delivery time`, 'This is the usual time. Yours can take longer.'] : mins <= 30 ? ['ok', 'Fast now', `${n} orders are arriving quickly.`] : mins <= 120 ? ['mid', 'A little busy', `${n} is a bit slow. Your order keeps its place.`] : ['slow', 'Slower than usual', `${n} is slow. Orders keep their place until delivered.`];
  return (
    <section className={`sspeed is-${tone}`} role="status">
      <b className="sspeed-h"><i aria-hidden="true" />{title}</b><p>{text}</p>
      <div className="sspeed-box">
        <div className="sspeed-top"><span>{tone === 'ok' ? <IcCheckCircle width={17} height={17} aria-hidden="true" /> : <IcClock width={17} height={17} aria-hidden="true" />}{last ? 'Last order' : 'Usual time'}: {minutesText(mins)}</span>{last?.ref && <b>#{last.ref.replace(/^#/, '')}</b>}</div>
        {last && <div className="sspeed-times"><div><span>Placed at</span><b>{ghStamp(new Date(new Date(last.deliveredAt).getTime() - last.tookSeconds * 1000).toISOString())}</b></div><div><span>Delivered at</span><b>{ghStamp(last.deliveredAt)}</b></div></div>}
      </div>
    </section>
  );
}

/** Four bundles, one from each network first. MTN is always there: when all of it is out of stock it says so and cannot be tapped. */
export function StorePopular({ list, onPick }: { list: { id: number; network: string; name: string; dataMb?: number | null; priceMinor: number; soldOut?: boolean; category?: string | null }[]; onPick: (id: number) => void }) {
  const real = list.filter((p) => p.dataMb && p.category !== 'express').sort((a, b) => a.priceMinor - b.priceMinor); const live = real.filter((p) => !p.soldOut);
  const by = ['MTN', 'TELECEL', 'AT'].map((n) => { const l = live.filter((p) => p.network === n); return l.length || n !== 'MTN' ? l : real.filter((p) => p.network === n); }); const top = [0, 1, 2, 3].flatMap((i) => by.flatMap((l) => (l[i] ? [l[i]!] : []))).slice(0, 4);
  if (top.length < 2) return null;
  return (
    <section className="spop">
      <div className="spop-h"><h2>Popular bundles</h2><button type="button" onClick={() => go('store-buy')}>All prices<IcArrow width={16} height={16} aria-hidden="true" /></button></div>
      <div className="spop-grid">{top.map((p) => <button key={p.id} type="button" className="spop-c" data-net={p.network} disabled={!!p.soldOut} onClick={() => onPick(p.id)}><em>{name(p.network)}</em><b>{dataSize(p.dataMb!)}</b><span>{ghs(p.priceMinor)}</span><strong>{p.soldOut ? 'Out of stock' : 'Buy'}</strong></button>)}</div>
    </section>
  );
}
