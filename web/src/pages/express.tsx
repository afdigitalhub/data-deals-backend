// MTN Express and MTN Instant: each its own package with its own prices, separate from the normal MTN bundles.
import { useEffect, useState } from 'react';
import { get } from '../lib/api';
import { useApp, type Product } from '../lib/app-state';
import { Link, navigate, useLocation, usePageTitle } from '../lib/router';
import { SiteLayout } from '../components/layout';
import { Alert, Empty } from '../components/ui';
import { NumberCheckLink } from '../components/delivery';
import { IcArrow, IcWifi } from '../components/icons';
import { BundleCard, QuickBuy } from './shop';

export function ExpressPage({ line = 'express' }: { line?: 'express' | 'instant' }) {
  const name = line === 'instant' ? 'MTN Instant' : 'MTN Express'; const path = `/${line}`;
  usePageTitle(name);
  const { config } = useApp();
  const { search } = useLocation();
  const [items, setItems] = useState<Product[] | null>(null);
  const [err, setErr] = useState(false);
  const [buying, setBuying] = useState<Product | null>(null);
  useEffect(() => { get<{ products: Product[] }>(`/api/public/${line}`).then((r) => setItems(r.products)).catch(() => setErr(true)); }, [line, config?.expressOn, config?.instantOn]);
  useEffect(() => { const id = Number(search.get('buy')); const p = id && items ? items.find((x) => x.id === id && !x.soldOut) : null; if (p) setBuying(p); }, [search, items]);
  const close = () => { setBuying(null); if (search.get('buy')) navigate(path, { replace: true }); };
  return (
    <SiteLayout>
      <div className="container page-head"><h1>{name}</h1><p className="muted" style={{ maxWidth: '56ch', marginBottom: 0 }}>A separate MTN package with its own prices. {line === 'instant' ? 'Not every MTN number can receive it. We check the number before you pay.' : 'For MTN numbers only.'}</p></div>
      <div className="container" style={{ paddingBottom: 40 }}>
        {err && <Alert>We couldn't load {name}. Check your connection and refresh.</Alert>}
        {!err && items === null && <div className="bcard-grid">{[0, 1, 2, 3].map((i) => <div key={i} className="skeleton" style={{ height: 118 }} />)}</div>}
        {items && items.length > 0 && <>
          <div className="exp-check"><NumberCheckLink network="MTN" /></div>
          <div className="bcard-grid one-net">{items.map((p) => <BundleCard key={p.id} p={p} onBuy={() => setBuying(p)} />)}</div>
          <Link to="/data-bundles?network=MTN" className="exp-other"><span>See normal MTN bundles</span><IcArrow aria-hidden="true" width={16} height={16} /></Link>
        </>}
        {items && !items.length && <div className="card-soft"><Empty icon={<IcWifi />} title={`${name} is not on sale right now`}>You can still buy our normal MTN bundles.<div style={{ marginTop: 14 }}><Link to="/data-bundles?network=MTN" className="btn btn-yellow">See MTN bundles</Link></div></Empty></div>}
      </div>
      {buying && <QuickBuy product={buying} onClose={close} />}
    </SiteLayout>
  );
}
