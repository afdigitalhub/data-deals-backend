// Data calculator: apps and hours in, an honest estimate and a bundle to buy out.
import { useEffect, useMemo, useState } from 'react';
import { useApp } from '../lib/app-state';
import { ACTIVITIES, dailyMb, suggest, type Quality } from '../lib/datause';
import { NETWORK_META, dataSize, ghs } from '../lib/format';
import { Link, usePageTitle } from '../lib/router';
import { SiteLayout } from '../components/layout';
import { NetworkBadge } from '../components/ui';

const TIMES: [number, string][] = [[0, 'Not used'], [0.25, '15 min'], [0.5, '30 min'], [1, '1 hour'], [2, '2 hours'], [3, '3 hours'], [4, '4 hours'], [6, '6 hours'], [8, '8 hours']];
const size = (mb: number) => (mb < 1024 ? `${mb} MB` : `${(mb / 1024).toFixed(mb < 10240 ? 1 : 0).replace(/\.0$/, '')} GB`);

export function CalculatorPage() {
  usePageTitle('Data calculator');
  const { products, loadProducts, config } = useApp();
  const [h, setH] = useState<Record<string, number>>({ whatsapp: 2, facebook: 0.5, youtube: 0.5 });
  const [q, setQ] = useState<Quality>(1); const [net, setNet] = useState('MTN'); const [span, setSpan] = useState<1 | 7 | 30>(30);
  useEffect(() => { loadProducts().catch(() => {}); }, [loadProducts]);
  const day = dailyMb(h, q);
  const nets = config?.networks || []; const chosen = nets.some((n) => n.code === net) ? net : nets[0]?.code ?? 'MTN';
  const best = useMemo(() => suggest((products || []).filter((p) => p.kind === 'data' && p.network === chosen && !p.soldOut), day * span), [products, chosen, day, span]);
  return (
    <SiteLayout>
      <div className="container page-head"><h1>Data calculator</h1><p className="muted">Choose how long you use each app in a day. We work out the data you need.</p></div>
      <div className="container calc-grid" style={{ paddingBottom: 40 }}>
        <section className="card" aria-label="Your apps">
          <h2 className="live-h">Your day</h2>
          <ul className="calc-list">{ACTIVITIES.map((a) => (
            <li key={a.id} className={h[a.id] ? 'on' : ''}><label htmlFor={`c-${a.id}`}><b>{a.name}</b><span className="small muted">about {size(a.mb[q])} an hour</span></label>
              <select id={`c-${a.id}`} className="select" value={h[a.id] || 0} onChange={(e) => setH({ ...h, [a.id]: Number(e.target.value) })}>{TIMES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></li>
          ))}</ul>
          <h2 className="live-h" style={{ marginTop: 18 }}>Picture and sound quality</h2>
          <div className="seg" role="radiogroup" aria-label="Quality">{(['Data saver', 'Normal', 'High'] as const).map((l, i) => <button key={l} type="button" role="radio" aria-checked={q === i} className={q === i ? 'active' : ''} onClick={() => setQ(i as Quality)}>{l}</button>)}</div>
        </section>
        <section className="card calc-out" aria-live="polite" aria-label="Your result">
          <h2 className="live-h">You need about</h2>
          <dl className="calc-sum"><div><dt>A day</dt><dd>{size(day)}</dd></div><div><dt>A week</dt><dd>{size(day * 7)}</dd></div><div><dt>A month</dt><dd>{size(day * 30)}</dd></div></dl>
          <h2 className="live-h" style={{ marginTop: 18 }}>Bundle for you</h2>
          <div className="seg" role="radiogroup" aria-label="Buy for">{([[1, 'One day'], [7, 'One week'], [30, 'One month']] as const).map(([v, l]) => <button key={v} type="button" role="radio" aria-checked={span === v} className={span === v ? 'active' : ''} onClick={() => setSpan(v)}>{l}</button>)}</div>
          <div className="calc-nets" role="radiogroup" aria-label="Network">{nets.map((n) => <button key={n.code} type="button" role="radio" aria-checked={chosen === n.code} className={`chip ${chosen === n.code ? 'active' : ''}`} onClick={() => setNet(n.code)}>{NETWORK_META[n.code]?.name || n.name}</button>)}</div>
          {day === 0 ? <p className="muted">Choose at least one app to see a bundle.</p> : !products ? <div className="skeleton" style={{ height: 90 }} /> : !best ? <p className="muted">No {NETWORK_META[chosen]?.name} bundle is on sale right now. Try another network.</p> : (
            <>
              <div className="calc-best"><NetworkBadge code={chosen} /><div><b>{dataSize(best.p.dataMb)}{best.times > 1 ? `, bought ${best.times} times` : ''}</b><span className="small muted">{ghs(best.p.priceMinor! + best.p.feeMinor)}{best.times > 1 ? ` each, ${ghs((best.p.priceMinor! + best.p.feeMinor) * best.times)} in all` : ''}{best.p.validity ? `, valid for ${best.p.validity}` : ''}</span></div></div>
              <Link to={`/data-bundles?network=${chosen}&buy=${best.p.id}`} className="btn btn-yellow btn-block btn-lg">Buy {dataSize(best.p.dataMb)}</Link>
              <Link to={`/data-bundles?network=${chosen}`} className="btn btn-ghost btn-block" style={{ marginTop: 8 }}>See all {NETWORK_META[chosen]?.name} bundles</Link>
            </>
          )}
          <p className="tiny muted" style={{ margin: '14px 0 0' }}>This is an estimate. Your real use depends on video quality, your phone settings and what you watch. Updates and downloads also use data.</p>
        </section>
      </div>
    </SiteLayout>
  );
}
