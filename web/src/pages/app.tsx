import { useState } from 'react';
import { usePageTitle } from '../lib/router';
import { SiteLayout } from '../components/layout';
import { Alert } from '../components/ui';
import { useInstall } from '../components/InstallBanner';
import { NotifyCard } from '../components/NotifyCard';
import { useStoreBrand, useStoreManifest } from '../lib/storebrand';

export function InstallPage() {
  usePageTitle('Get the app');
  const { standalone, ios, canPrompt, install } = useInstall();
  const [done, setDone] = useState(false);
  const store = useStoreBrand();
  useStoreManifest(store?.slug);
  return (
    <SiteLayout>
      <div className={`container${store ? ` storeapp ${store.joinSlug ? 'is-agent' : 'is-reseller'}` : ''}`} style={{ maxWidth: 520, padding: '24px 16px 48px' }}>
        <div className="eyebrow">{store ? (store.joinSlug ? 'Agent store app' : 'Sub agent store app') : 'Free'}</div>
        <h1>{store ? `Get the ${store.name} app` : 'Get the AIG Data app'}</h1>
        {store ? <NotifyCard variant="settings" /> : <NotifyCard variant="dashboard" />}
        <p className="muted">It is the same website, saved on your home screen like an app. Open it in one tap, with no download from a store.</p>
        {standalone || done ? <Alert kind="success">The app is already on this phone. Open it from your home screen.</Alert> : (
          <>
            {canPrompt && <button className="btn btn-yellow btn-block btn-lg" onClick={async () => { if (await install()) setDone(true); }}>Install the app now</button>}
            <div className="card" style={{ marginTop: 14 }}>
              <h3 style={{ marginTop: 0 }}>{ios ? 'On iPhone (Safari)' : 'On Android (Chrome)'}</h3>
              {ios ? (
                <ol className="small" style={{ paddingLeft: 18, lineHeight: 1.7 }}><li>Tap the <b>Share</b> button at the bottom of Safari.</li><li>Scroll and tap <b>Add to Home Screen</b>.</li><li>Tap <b>Add</b>. The icon appears on your home screen.</li></ol>
              ) : (
                <ol className="small" style={{ paddingLeft: 18, lineHeight: 1.7 }}><li>Open this website in <b>Chrome</b>.</li><li>Tap the <b>three dots</b> at the top right.</li><li>Tap <b>Install app</b> (or <b>Add to Home screen</b>).</li><li>Tap <b>Install</b>. The icon appears on your home screen.</li></ol>
              )}
              <p className="tiny muted" style={{ marginBottom: 0 }}>{ios ? 'On Android, open the website in Chrome.' : 'On iPhone, open the website in Safari.'} If you do not see the option, update Chrome and try again.</p>
            </div>
          </>
        )}
      </div>
    </SiteLayout>
  );
}
