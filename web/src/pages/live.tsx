// Live deliveries: real orders as they arrive, and how long each network takes now.
import { useEffect, useState } from 'react';
import { get } from '../lib/api';
import { useApp } from '../lib/app-state';
import { NETWORK_META, dataSize, dateTime } from '../lib/format';
import { Link, usePageTitle } from '../lib/router';
import { SiteLayout } from '../components/layout';
import { Alert, Loading, NetworkBadge } from '../components/ui';

export const took = (s: number) => (s < 60 ? `${s} second${s === 1 ? '' : 's'}` : s < 3600 ? `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} sec` : ''}` : `${Math.floor(s / 3600)} hr${Math.floor((s % 3600) / 60) ? ` ${Math.floor((s % 3600) / 60)} min` : ''}`);
const ago = (at: string, now: number) => { const m = Math.max(0, Math.floor((now - new Date(at).getTime()) / 60_000)); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.floor(m / 60)} hr ago` : dateTime(at); };

export function LivePage() {
  usePageTitle('Live deliveries');
  const { config } = useApp();
  const [d, setD] = useState<any>(null); const [eta, setEta] = useState<any>(null); const [err, setErr] = useState(false); const [now, setNow] = useState(Date.now());
  useEffect(() => {
    let stop = false;
    const load = () => { if (document.visibilityState !== 'visible') return; get('/api/public/live').then((r) => { if (!stop) { setD(r); setErr(false); setNow(Date.now()); } }).catch(() => { if (!stop) setErr(true); }); get('/api/public/delivery').then((r) => { if (!stop) setEta(r); }).catch(() => {}); };
    load(); const t = setInterval(load, 30_000); document.addEventListener('visibilitychange', load);
    return () => { stop = true; clearInterval(t); document.removeEventListener('visibilitychange', load); };
  }, []);
  const nets = (config?.networks || []).filter((n) => eta?.enabled && eta.networks?.[n.code]);
  return (
    <SiteLayout>
      <div className="container page-head"><h1>Live deliveries</h1><p className="muted">Real orders, newest first, with the time from payment to delivery. Part of each number is hidden.</p></div>
      <div className={`container live-grid${nets.length ? ' two' : ''}`} style={{ paddingBottom: 40 }}>
        {nets.length > 0 && (
          <section className="card" aria-label="Delivery time now"><h2 className="live-h">Delivery time now</h2>
            <ul className="live-eta">{nets.map((n) => { const e = eta.networks[n.code]; return <li key={n.code}><NetworkBadge code={n.code} size="sm" /><b>{NETWORK_META[n.code]?.name}</b><span className={e.state === 'slow' ? 'is-slow' : ''}>{e.state === 'slow' ? `Slow now, about ${e.minutes} min` : `Under ${e.minutes} min`}</span></li>; })}</ul>
            <Link to="/data-bundles" className="btn btn-yellow btn-block" style={{ marginTop: 14 }}>Buy data</Link>
          </section>
        )}
        <section className="card" aria-label="Latest deliveries">
          <div className="row between"><h2 className="live-h">Latest deliveries</h2>{d?.today > 0 && <span className="small muted">{d.today} today</span>}</div>
          {err && !d ? <Alert>We could not load the deliveries. Check your internet and try again.</Alert> : !d ? <Loading /> : !d.enabled ? <p className="muted">This list is switched off right now.</p> : d.items.length === 0 ? (
            <p className="muted" style={{ marginBottom: 0 }}>No delivery in the last 7 days. Each one shows here as soon as it arrives.</p>
          ) : <ul className="live-list">{d.items.map((x: any, i: number) => <li key={`${x.at}${i}`}><NetworkBadge code={x.network} size="sm" /><span><b>{x.phone}</b> received <b>{x.dataMb ? dataSize(x.dataMb) : 'data'}</b><span className="small muted">in {took(x.seconds)}</span></span><time className="small muted" dateTime={x.at}>{ago(x.at, now)}</time></li>)}</ul>}
        </section>
      </div>
    </SiteLayout>
  );
}
