// Public page behind the picture code on every receipt: it says whether the receipt is really ours.
import { useEffect, useState } from 'react';
import { ApiError, get } from '../lib/api';
import { NETWORK_META, dateTime, ghs } from '../lib/format';
import { Link, usePageTitle } from '../lib/router';
import { SiteLayout } from '../components/layout';
import { Alert, Loading, StatusPill, errMsg } from '../components/ui';
import { IcAlert, IcCheck } from '../components/icons';

export function ReceiptPage({ reference, code }: { reference: string; code: string }) {
  usePageTitle('Check a receipt');
  const [r, setR] = useState<any>(null); const [bad, setBad] = useState(false); const [err, setErr] = useState<string | null>(null);
  useEffect(() => { get<{ receipt: any }>(`/api/public/receipt/${encodeURIComponent(reference)}/${encodeURIComponent(code)}`).then((x) => setR(x.receipt)).catch((e) => { if (e instanceof ApiError && e.status === 404) setBad(true); else setErr(errMsg(e)); }); }, [reference, code]);
  return (
    <SiteLayout>
      <div className="container" style={{ maxWidth: 560, padding: '20px 16px 48px' }}>
        {err ? <Alert>{err}</Alert> : bad ? (
          <div className="card-elev status-hero">
            <div className="status-icon bad"><IcAlert /></div>
            <h1 style={{ fontSize: '1.5rem' }}>This receipt is not from us</h1>
            <p className="muted">We have no paid order with this receipt code. Do not trust it. Ask the person for the real receipt link.</p>
            <Link to="/support" className="btn btn-dark btn-block">Contact support</Link>
          </div>
        ) : !r ? <Loading text="Checking this receipt…" /> : (
          <div className="card-elev status-hero">
            <div className="status-icon ok"><IcCheck /></div>
            <h1 style={{ fontSize: '1.5rem' }}>This receipt is real</h1>
            <p className="muted">It was made by RICHIE’S DATA CENTER. Check that these details match what you were shown.</p>
            <dl className="ps-rows">
              <div><dt>Order</dt><dd className="mono">{r.reference}</dd></div>
              <div><dt>Bundle</dt><dd>{NETWORK_META[r.network]?.name} {r.product}</dd></div>
              <div><dt>Sent to</dt><dd>{r.phone}</dd></div>
              <div><dt>Amount paid</dt><dd>{ghs(r.totalMinor)}</dd></div>
              <div><dt>Paid</dt><dd>{dateTime(r.paidAt)}</dd></div>
              <div><dt>Status now</dt><dd><StatusPill status={r.status} label={r.statusLabel} /></dd></div>
              {r.deliveredAt && <div><dt>Delivered</dt><dd>{dateTime(r.deliveredAt)}</dd></div>}
            </dl>
            {r.isTest && <span className="tag-test">TEST ORDER</span>}
            <Link to="/data-bundles" className="btn btn-yellow btn-block btn-lg">Buy data</Link>
          </div>
        )}
      </div>
    </SiteLayout>
  );
}
