import { useEffect, useRef, useState } from 'react';
import { ghs } from '../lib/format';
import { Link } from '../lib/router';
import type { Product } from '../lib/app-state';
import { IcArrow } from './icons';

const CARDS = [
  { code: 'MTN', name: 'MTN', body: '#ffcb05', ink: '#14161c' },
  { code: 'TELECEL', name: 'Telecel', body: '#d90714', ink: '#ffffff' },
  { code: 'AT', name: 'AirtelTigo', body: '#1557c0', ink: '#ffffff' },
];
/** Three SIM cards you can turn with a finger or the mouse. Pick a network and its card comes to the front. */
export function Networks3D({ products }: { products: Product[] | null | undefined }) {
  const host = useRef<HTMLDivElement>(null); const api = useRef<{ show: (c: string) => void; stop: () => void } | null>(null);
  const [front, setFront] = useState('MTN'); const [ready, setReady] = useState(false); const frontRef = useRef('MTN');
  useEffect(() => {
    const el = host.current; if (!el) return;
    const net = (navigator as any).connection; if (net?.saveData || /2g/.test(net?.effectiveType || '')) return;
    let gone = false;
    const load = async () => {
      try {
        await Promise.all([document.fonts?.load('700 60px "Bricolage Grotesque"'), document.fonts?.load('500 40px "Instrument Sans"')]).catch(() => {});
        const m = await import('../three/sims'); if (gone) return;
        api.current = m.startSims(el, CARDS, { still: matchMedia('(prefers-reduced-motion: reduce)').matches, onFront: (c) => { frontRef.current = c; setFront(c); }, onReady: () => setReady(true) });
        if (frontRef.current !== 'MTN') api.current.show(frontRef.current);
      } catch { /* no 3D on this device: the drawn cards stay */ }
    };
    const io = new IntersectionObserver(([e]) => { if (e?.isIntersecting) { io.disconnect(); load(); } }, { rootMargin: '300px' });
    io.observe(el);
    return () => { gone = true; io.disconnect(); api.current?.stop(); api.current = null; };
  }, []);
  const pick = (c: string) => { frontRef.current = c; setFront(c); api.current?.show(c); };
  const from = (code: string) => (products || []).filter((p) => p.kind === 'data' && p.network === code && !p.soldOut && p.priceMinor).sort((a, b) => a.priceMinor! - b.priceMinor!)[0];
  const f = from(front); const card = CARDS.find((c) => c.code === front)!;
  return (
    <section className="n3 home-sec" aria-labelledby="n3-h">
      <div className="container n3-in">
        <div className="n3-copy">
          <h2 id="n3-h">Whatever SIM they use, we send to it</h2>
          <p>One account for MTN, Telecel and AirtelTigo. Buy for yourself, your family or your customers.</p>
          <div className="n3-pick" role="group" aria-label="Pick a network">{CARDS.map((c) => <button key={c.code} type="button" aria-pressed={front === c.code} onClick={() => pick(c.code)}><i style={{ background: c.body }} />{c.name}</button>)}</div>
          <div className="n3-go" aria-live="polite">{f && <p><b>{card.name}</b> from <b>{ghs(f.priceMinor! + f.feeMinor)}</b></p>}<Link to={`/data-bundles?network=${front}`} className="btn btn-dark">See {card.name} bundles <IcArrow width={18} height={18} /></Link></div>
        </div>
        <div className={`n3-stage${ready ? ' is-3d' : ''}`} ref={host}>
          <div className="n3-flat" aria-hidden="true">{CARDS.map((c, i) => <span key={c.code} className={`n3-sim s${(i - CARDS.findIndex((x) => x.code === front) + 3) % 3}`} style={{ background: c.body, color: c.ink }}><em /><b>{c.name}</b></span>)}</div>
        </div>
      </div>
    </section>
  );
}
