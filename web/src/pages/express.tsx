// MTN Express: its own package with its own prices, separate from the normal MTN bundles.
import { useEffect, useState } from 'react';
import { get } from '../lib/api';
import { useApp, type Product } from '../lib/app-state';
import { Link, navigate, useLocation, usePageTitle } from '../lib/router';
import { SiteLayout } from '../components/layout';
import { Alert, Empty } from '../components/ui';
import { NumberCheckLink } from '../components/delivery';
import { IcArrow, IcWifi } from '../components/icons';
import { BundleCard, QuickBuy } from './shop';

export function ExpressPage() {
  usePageTitle('MTN Express');
  const { config } = useApp();
  const { search } = useLocation();
  const [items, setItems] = useState<Product[] | null>(null);
  const [err, setErr] = useState(false);
  const [buying, setBuying] = useState<Product | null>(null);
  useEffect(() => { get<{ products: Product[] }>('/api/public/express').then((r) => setItems(r.products)).catch(() => setErr(true)); }, [config?.expressOn]);
  useEffect(() => { const id = Number(search.get('buy')); const p = id && items ? items.find((x) => x.id === id && !x.soldOut) : null; if (p) setBuying(p); }, [search, items]);
  const close = () => { setBuying(null); if (search.get('buy')) navigate('/express', { replace: true }); };
  return (
    <SiteLayout>
      <div className="container page-head"><h1>MTN Express</h1><p className="muted" style={{ maxWidth: '56ch', marginBottom: 0 }}>A separate MTN package with its own prices. For MTN numbers only.</p></div>
      <div className="container" style={{ paddingBottom: 40 }}>
        {err && <Alert>We couldn't load MTN Express. Check your connection and refresh.</Alert>}
        {!err && items === null && <div className="bcard-grid">{[0, 1, 2, 3].map((i) => <div key={i} className="skeleton" style={{ height: 118 }} />)}</div>}
        {items && items.length > 0 && <>
          <div className="exp-check"><NumberCheckLink network="MTN" /></div>
          <div className="bcard-grid one-net">{items.map((p) => <BundleCard key={p.id} p={p} onBuy={() => setBuying(p)} />)}</div>
          <Link to="/data-bundles?network=MTN" className="exp-other"><span>See normal MTN bundles</span><IcArrow aria-hidden="true" width={16} height={16} /></Link>
        </>}
        {items && !items.length && <div className="card-soft"><Empty icon={<IcWifi />} title="MTN Express is not on sale right now">You can still buy our normal MTN bundles.<div style={{ marginTop: 14 }}><Link to="/data-bundles?network=MTN" className="btn btn-yellow">See MTN bundles</Link></div></Empty></div>}
      </div>
      {buying && <QuickBuy product={buying} onClose={close} />}
    </SiteLayout>
  );
}
