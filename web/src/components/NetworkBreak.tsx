// A whole network out of stock: said clearly, with the channel to join. It comes and goes by itself with the stock.
import { useApp } from '../lib/app-state';
import { NetworkBadge } from './ui';
import { IcCheckCircle, IcWhatsApp } from './icons';

const NAME: Record<string, string> = { MTN: 'MTN', TELECEL: 'Telecel', AT: 'AirtelTigo' };
type Item = { network: string; kind?: string; category?: string | null; soldOut?: boolean };
const data = (list: Item[], code: string) => list.filter((p) => p.network === code && (p.kind ?? 'data') === 'data' && p.category !== 'express');
/** True only when the network has bundles and every one of them is out of stock. */
export const onBreak = (list: Item[] | null | undefined, code: string) => { const l = data(list ?? [], code); return l.length > 0 && l.every((p) => p.soldOut); };

export function NetworkBreak({ code, list, onPick, url: own, store }: { code: string; list: Item[] | null | undefined; onPick?: (code: string) => void; url?: string | null; store?: boolean }) {
  const { config, agent } = useApp(); if (!onBreak(list, code)) return null;
  // On an agent's store only the agent's own group is offered, never ours.
  const url = store ? own : agent?.isSubAgent ? null : config?.business.whatsappChannel; const name = NAME[code] ?? code;
  const others = Object.keys(NAME).filter((c) => c !== code && data(list ?? [], c).some((p) => !p.soldOut));
  return (
    <section className="nbreak" role="status">
      <div className="nbreak-top"><NetworkBadge code={code} /><div><b>{name} data is taking a short break</b><p>You cannot buy it for now. It comes back here as soon as our supplier is ready.</p></div></div>
      <p className="nbreak-safe"><IcCheckCircle width={18} height={18} aria-hidden="true" />Already paid? Your money is safe. You get your data or a refund.</p>
      {url && <a className="nbreak-join" href={url} target="_blank" rel="noopener"><IcWhatsApp width={20} height={20} aria-hidden="true" />{store ? 'Join our WhatsApp group' : 'Join our WhatsApp channel'}</a>}
      {url && <p className="nbreak-note">We tell you there first when {name} is back.</p>}
      {onPick && others.length > 0 && <div className="nbreak-else"><span>Available now</span>{others.map((c) => <button key={c} type="button" onClick={() => onPick(c)}><NetworkBadge code={c} size="sm" />{NAME[c]}</button>)}</div>}
    </section>
  );
}
