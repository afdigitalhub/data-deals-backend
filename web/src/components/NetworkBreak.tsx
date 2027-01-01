// A whole network out of stock: said clearly, with the channel to join. It comes and goes by itself with the stock.
import { useEffect } from 'react';
import { useApp } from '../lib/app-state';
import { Link } from '../lib/router';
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

/** The same news on the home page and the dashboard, for everybody who opens the site. One card, whatever the number of networks. */
export function BreakNews() {
  const { products, loadProducts, config, agent } = useApp(); useEffect(() => { loadProducts().catch(() => {}); }, [loadProducts]);
  const off = Object.keys(NAME).filter((c) => onBreak(products, c)); if (!off.length || config?.netBreak?.off) return null;
  const on = Object.keys(NAME).filter((c) => data(products ?? [], c).some((p) => !p.soldOut)); const url = agent?.isSubAgent ? null : config?.business.whatsappChannel;
  const names = off.map((c) => NAME[c]); const who = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0]; const many = names.length > 1;
  return (
    <section className="nbreak nbreak-news" role="status">
      <div className="nbreak-top"><span className="nbreak-nets">{off.map((c) => <NetworkBadge key={c} code={c} />)}</span><div><b>{config?.netBreak?.title || `${who} data ${many ? 'are' : 'is'} taking a short break`}</b><p className="nbreak-words">{config?.netBreak?.text || `${many ? 'They come' : 'It comes'} back as soon as our supplier is ready. Already paid? Your money is safe.`}</p></div></div>
      <div className="nbreak-acts">
        {url && <a className="nbreak-join" href={url} target="_blank" rel="noopener"><IcWhatsApp width={20} height={20} aria-hidden="true" />Join our WhatsApp channel</a>}
        {on.length > 0 && <Link className="nbreak-buy" to={`/data-bundles?network=${on[0]}`}>Buy {NAME[on[0]!]} now</Link>}
      </div>
    </section>
  );
}
