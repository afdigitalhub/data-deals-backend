import { useEffect, useState } from 'react';
import { disablePush, enablePush, pushState, setMarketing, type PushState } from '../lib/push';
import { Spinner } from './ui';
import { IcBell } from './icons';

type Variant = 'dashboard' | 'order' | 'settings';

/** Friendly opt-in for phone notifications. Renders nothing where notifications can't work. */
export function NotifyCard({ variant = 'dashboard', orderReference, orderToken }: { variant?: Variant; orderReference?: string; orderToken?: string }) {
  const [st, setSt] = useState<{ state: PushState; marketing: boolean; endpoint: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [daily, setDaily] = useState(variant !== 'order');
  const refresh = () => pushState().then(setSt).catch(() => setSt({ state: 'unsupported', marketing: false, endpoint: null }));
  useEffect(() => { refresh(); }, []);
  if (!st) return null;
  if (st.state === 'disabled-by-site') return variant === 'settings' ? <div className="notify-card"><span className="notify-ic"><IcBell /></span><div className="notify-body"><b>Notifications are not switched on for the site yet</b><div className="small muted">Please try again in a few minutes.</div></div></div> : null;
  if (st.state === 'unsupported') {
    if (variant === 'order') return null;
    return <div className="notify-card"><span className="notify-ic"><IcBell /></span><div className="notify-body"><b>Turn on phone notifications</b><div className="small muted" style={{ marginTop: 4 }}>This browser cannot show them (links opened inside WhatsApp or Facebook usually cannot). Open the site in Chrome, or install the app from the Get the app page, then come back here.</div></div></div>;
  }

  const turnOn = async () => {
    setBusy(true); setErr(null);
    try { await enablePush({ marketing: daily, orderReference, orderToken }); await refresh(); } catch (e) { setErr(e instanceof Error ? e.message : 'Could not turn on notifications'); } finally { setBusy(false); }
  };


  if (variant === 'settings' && (st.state === 'on' || st.state === 'off' || st.state === 'blocked')) {
    const on = st.state === 'on';
    const flip = async () => {
      setErr(null);
      if (st.state === 'blocked') { setErr('steps'); return; }
      if (on) { setBusy(true); try { await disablePush(st.endpoint!); await refresh(); } finally { setBusy(false); } }
      else await turnOn();
    };
    return (
      <div className={`notify-card${on ? ' notify-on' : ''}`}>
        <span className="notify-ic"><IcBell /></span>
        <div className="notify-body">
          <div className="notify-row">
            <div><b>Notifications on this phone</b><div className="small muted">{on ? 'On. Order updates will reach this phone.' : 'Off. Switch on to get an alert when your order is delivered.'}</div></div>
            <button type="button" role="switch" aria-checked={on} aria-label="Notifications on this phone" className={`switch${on ? ' on' : ''}`} onClick={flip} disabled={busy}><i /></button>
          </div>
          {on && (
            <label className="check" style={{ margin: '12px 0 4px' }}>
              <input type="checkbox" checked={st.marketing} disabled={busy} onChange={async (e) => { const v = e.target.checked; setBusy(true); try { await setMarketing(st.endpoint!, v); await refresh(); } finally { setBusy(false); } }} />
              <span>Daily data deals and "running low" reminders</span>
            </label>
          )}
          {err && err !== 'steps' && <div className="small" style={{ color: 'var(--danger)', marginTop: 8 }}>{err}</div>}
          {(err === 'steps' || (st.state === 'blocked' && !err)) && (
            <div className="small" style={{ marginTop: 10 }}>
              <b>Your phone is blocking notifications for this site.</b> Allow them like this:
              <ol style={{ paddingLeft: 18, margin: '6px 0 0', lineHeight: 1.7 }}>
                <li>Tap the small icon next to the web address at the top.</li>
                <li>Tap <b>Permissions</b> or <b>Site settings</b>, then <b>Notifications</b>.</li>
                <li>Choose <b>Allow</b>, come back here and switch this on.</li>
              </ol>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (st.state === 'on') {
    if (variant === 'order') return <div className="notify-card notify-on"><span className="notify-ic"><IcBell /></span><div className="notify-body"><b>Notifications are on.</b> We'll alert this phone when the order is delivered.</div></div>;
    if (variant === 'dashboard') return null; // keep the dashboard clean once enabled; manage it under Profile & security or /notifications
    return (
      <div className="notify-card notify-on">
        <span className="notify-ic"><IcBell /></span>
        <div className="notify-body">
          <b>Notifications are on for this phone</b>
          <label className="check" style={{ margin: '10px 0 6px' }}>
            <input type="checkbox" checked={st.marketing} disabled={busy} onChange={async (e) => { const v = e.target.checked; setBusy(true); try { await setMarketing(st.endpoint!, v); await refresh(); } finally { setBusy(false); } }} />
            <span>Daily data deals and "running low" reminders</span>
          </label>
          <div className="tiny muted">Order updates (delivered, failed, refunded) always come through while notifications are on.</div>
          <button className="btn btn-ghost btn-sm" style={{ marginTop: 8, paddingLeft: 0 }} disabled={busy} onClick={async () => { setBusy(true); try { await disablePush(st.endpoint!); await refresh(); } finally { setBusy(false); } }}>Turn off all notifications</button>
        </div>
      </div>
    );
  }

  if (st.state === 'ios-needs-install') {
    return (
      <div className="notify-card">
        <span className="notify-ic"><IcBell /></span>
        <div className="notify-body">
          <b>{variant === 'order' ? 'Want a delivery alert?' : 'Get notifications on your iPhone'}</b>
          <div className="small">iPhone only allows notifications from an app on the home screen. Do this:<ol style={{ paddingLeft: 18, margin: '6px 0 0', lineHeight: 1.7 }}><li>Open this page in <b>Safari</b>.</li><li>Tap the <b>Share</b> button, then <b>Add to Home Screen</b>, then <b>Add</b>.</li><li>Open the app from your <b>home screen</b> (not Safari).</li><li>Come back to this page and tap <b>Turn on notifications</b>, then <b>Allow</b>.</li></ol></div>
        </div>
      </div>
    );
  }

  if (st.state === 'blocked') {
    if (variant === 'order') return null;
    return <div className="notify-card"><span className="notify-ic"><IcBell /></span><div className="notify-body"><b>Notifications are blocked for this site</b><div className="small">Open your browser's site settings for RICHIE’S DATA CENTER, allow notifications, then come back to this page.</div></div></div>;
  }

  const copy = variant === 'order'
    ? { title: 'Get an alert when it\'s delivered', text: 'We\'ll notify this phone the moment your bundle lands.', cta: 'Notify me' }
    : { title: 'Get data deals on your phone', text: 'One short message a day with deals, a reminder when your data may be running low, and an alert the moment an order is delivered. Turn it off anytime.', cta: 'Turn on notifications' };
  return (
    <div className="notify-card">
      <span className="notify-ic"><IcBell /></span>
      <div className="notify-body">
        <b>{copy.title}</b>
        <div className="small">{copy.text}</div>
        {variant === 'order' && (
          <label className="check" style={{ margin: '8px 0 0' }}><input type="checkbox" checked={daily} onChange={(e) => setDaily(e.target.checked)} /><span className="small">Also send me daily data deals</span></label>
        )}
        {err && <div className="small" style={{ color: 'var(--danger)', marginTop: 6 }}>{err}</div>}
        <button className="btn btn-dark btn-sm" style={{ marginTop: 10 }} onClick={turnOn} disabled={busy}>{busy ? <Spinner /> : copy.cta}</button>
      </div>
    </div>
  );
}
