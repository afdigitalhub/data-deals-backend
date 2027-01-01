// MTN Instant and MTN Express on the Buy page and on every store: a clear card for each, so nobody has to search for them.
import { useEffect, useState } from 'react';
import { get } from '../lib/api';
import { useApp } from '../lib/app-state';
import { ghs } from '../lib/format';
import { Link } from '../lib/router';
import { IcArrow, IcBolt, IcTruck } from './icons';

type Line = 'instant' | 'express';
const TEXT: Record<Line, { name: string; sub: string }> = {
  instant: { name: 'MTN Instant', sub: 'Number checked before you pay' },
  express: { name: 'MTN Express', sub: 'A separate MTN package' },
};
export function LineCard({ line, from, to, onOpen }: { line: Line; from: number | null; to?: string; onOpen?: () => void }) {
  const t = TEXT[line]; const Ic = line === 'instant' ? IcBolt : IcTruck;
  const inside = <><span className="lc-ic" aria-hidden="true"><Ic width={22} height={22} /></span><span className="lc-text"><b>{t.name}</b><small>{t.sub}</small></span><span className="lc-go">{from !== null && <small>From <b>{ghs(from)}</b></small>}<em>See bundles<IcArrow aria-hidden="true" width={14} height={14} /></em></span></>;
  return to ? <Link to={to} className={`lc is-${line}`}>{inside}</Link> : <button type="button" className={`lc is-${line}`} onClick={onOpen}>{inside}</button>;
}

/** On the website's own Buy page. */
export function LineCards() {
  const { config } = useApp(); const [from, setFrom] = useState<Partial<Record<Line, number>>>({}); const on = (['instant', 'express'] as Line[]).filter((l) => (l === 'instant' ? config?.instantOn : config?.expressOn));
  useEffect(() => { for (const l of on) get(`/api/public/${l}`).then((r) => { const p = r.products.map((x: any) => (x.priceMinor || 0) + (x.feeMinor || 0)).filter((n: number) => n > 0); if (p.length) setFrom((f) => ({ ...f, [l]: Math.min(...p) })); }).catch(() => {}); }, [on.join()]);
  return on.length ? <div className="lcs">{on.map((l) => <LineCard key={l} line={l} from={from[l] ?? null} to={`/${l}`} />)}</div> : null;
}
