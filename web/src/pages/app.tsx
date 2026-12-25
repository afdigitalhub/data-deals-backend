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
  const [help, setHelp] = useState(false);
  const store = useStoreBrand();
  useStoreManifest(store?.slug);
  return (
    <SiteLayout>
      <div className={`container${store ? ` storeapp ${store.joinSlug ? 'is-agent' : 'is-reseller'}` : ''}`} style={{ maxWidth: 520, padding: '24px 16px 48px' }}>
        <div className="eyebrow">{store ? (store.joinSlug ? 'Agent store app' : 'Sub agent store app') : 'Free'}</div>
        <h1>{store ? `Get the ${store.name} app` : 'Get the RICHIE’S DATA CENTER app'}</h1>
        {store ? null : <NotifyCard variant="dashboard" />}
        <p className="muted">{store ? `Save ${store.name || 'this store'} on your home screen like an app. Open it in one tap and buy data straight away. No account and no login.` : 'It is the same website, saved on your home screen like an app. Open it in one tap, with no download from a store.'}</p>
        {standalone || done ? <Alert kind="success">The app is already on this phone. Open it from your home screen.</Alert> : (
          <>
            {!ios && <button className="btn btn-yellow btn-block btn-lg" onClick={async () => { if (canPrompt) { if (await install()) setDone(true); } else { setHelp(true); setTimeout(() => document.getElementById('android-steps')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50); } }}>Install the app now</button>}
            {!ios && !canPrompt && help && <Alert kind="info">Your browser did not offer the one-tap install. Follow the Android steps below. If you opened this link inside WhatsApp or Telegram, open it in Chrome first.</Alert>}
            <div className="card" style={{ marginTop: 14, borderColor: ios ? 'var(--brand, #1A275C)' : undefined }}>
              <h3 style={{ marginTop: 0 }}>iPhone: how to set it up</h3>
              {!store && <p className="small" style={{ marginTop: 0 }}>iPhone only shows alerts, such as "your data was delivered", for an app saved on the home screen. It takes one minute.</p>}
              <ol className="small" style={{ paddingLeft: 18, lineHeight: 1.8, margin: 0 }}>
                <li>Open this website in <b>Safari</b> (the blue compass). It does not work from Chrome or from inside WhatsApp.</li>
                <li>Tap the <b>Share</b> button: the square with an arrow, at the bottom of the screen.</li>
                <li>Scroll down and tap <b>Add to Home Screen</b>.</li>
                <li>Tap <b>Add</b> at the top right. The icon is now on your home screen.</li>
                {store ? <li>Open the app from the <b>home screen icon</b> and buy your data. No login needed.</li> : <><li>Open the app from the <b>home screen icon</b> and log in.</li>
                <li>Go to <b>Notifications</b> (or Profile), tap <b>Turn on notifications</b>, then tap <b>Allow</b>.</li></>}
              </ol>
              <p className="tiny muted" style={{ marginBottom: 0 }}>Your iPhone must be on iOS 16.4 or newer. Seeing a link inside WhatsApp? Tap the three dots or the compass icon and choose <b>Open in Safari</b> first.</p>
            </div>
            <div id="android-steps" className="card" style={{ marginTop: 14, borderColor: !ios ? 'var(--brand, #1A275C)' : undefined }}>
              <h3 style={{ marginTop: 0 }}>Android: how to set it up</h3>
              <ol className="small" style={{ paddingLeft: 18, lineHeight: 1.8, margin: 0 }}>
                <li>Open this website in <b>Chrome</b>.</li>
                <li>Tap the <b>three dots</b> at the top right.</li>
                <li>Tap <b>Install app</b> (or <b>Add to Home screen</b>), then <b>Install</b>.</li>
                {store ? <li>Open the app from your home screen and buy your data. No login needed.</li> : <li>Open the app, go to <b>Notifications</b> and tap <b>Turn on notifications</b>, then <b>Allow</b>.</li>}
              </ol>
              <p className="tiny muted" style={{ marginBottom: 0 }}>If you do not see the option, update Chrome and try again.</p>
            </div>
          </>
        )}
      </div>
    </SiteLayout>
  );
}
