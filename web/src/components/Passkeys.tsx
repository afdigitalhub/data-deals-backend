import { useEffect, useState } from 'react';
import { browserSupportsWebAuthn, startAuthentication, startRegistration } from '@simplewebauthn/browser';
import { Fingerprint } from 'lucide-react';
import { get, post } from '../lib/api';
import { dateTime } from '../lib/format';
import { Alert, Spinner, errMsg } from './ui';
import type { User } from '../lib/app-state';

const cancelled = (e: any) => e?.name === 'NotAllowedError' || e?.name === 'AbortError';

/** Log in with the phone's fingerprint, face or screen lock. Shows nothing on phones that cannot do it. */
export function PasskeyLogin({ onUser }: { onUser: (u: User) => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (!browserSupportsWebAuthn()) return null;
  return (
    <div style={{ marginTop: 12 }}>
      <button type="button" className="btn btn-light btn-block btn-lg passkey-btn" disabled={busy} onClick={async () => {
        setBusy(true); setErr(null);
        try {
          const o = await post<any>('/api/auth/passkey/login/options', {});
          const response = await startAuthentication({ optionsJSON: o.options });
          const r = await post<{ user: User }>('/api/auth/passkey/login', { challenge_id: o.challengeId, response });
          onUser(r.user);
        } catch (e) { if (!cancelled(e)) setErr(errMsg(e)); } finally { setBusy(false); }
      }}>{busy ? <Spinner /> : <><Fingerprint size={20} aria-hidden="true" /> Log in with fingerprint</>}</button>
      {err && <div style={{ marginTop: 8 }}><Alert>{err}</Alert></div>}
    </div>
  );
}

/** Account → Security: turn fingerprint login on for this phone, or remove it. */
export function PasskeySetup() {
  const [d, setD] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState(false);
  const load = () => get('/api/account/passkeys').then(setD).catch(() => setD({ passkeys: [], allowed: false }));
  useEffect(() => { load(); }, []);
  if (!d || !d.allowed) return null;
  const supported = browserSupportsWebAuthn();
  return (
    <>
      <h2>Fingerprint login</h2>
      <div className="card" style={{ marginBottom: 16 }}>
        <p className="small muted" style={{ marginTop: 0 }}>Log in with your fingerprint, face or phone lock instead of typing your email and password. Your fingerprint never leaves your phone.</p>
        {d.passkeys.map((p: any) => (
          <div key={p.id} className="list-row">
            <div style={{ flex: 1 }}><b>{p.name || 'This phone'}</b><div className="tiny muted">Added {dateTime(p.created_at)}{p.last_used_at ? ` · last used ${dateTime(p.last_used_at)}` : ''}</div></div>
            <button className="btn btn-light btn-sm" onClick={async () => { try { await post(`/api/account/passkeys/${p.id}/delete`); load(); } catch (e) { setErr(errMsg(e)); } }}>Remove</button>
          </div>
        ))}
        {ok && <Alert kind="success">Done. Next time, tap "Log in with fingerprint".</Alert>}
        {err && <Alert>{err}</Alert>}
        {supported ? (
          <button className="btn btn-dark" style={{ marginTop: 10 }} disabled={busy} onClick={async () => {
            setBusy(true); setErr(null); setOk(false);
            try {
              const o = await post<any>('/api/account/passkeys/options', {});
              const response = await startRegistration({ optionsJSON: o.options });
              const ua = navigator.userAgent;
              const name = /Android/i.test(ua) ? 'Android phone' : /iPhone|iPad/i.test(ua) ? 'iPhone' : 'This device';
              await post('/api/account/passkeys', { challenge_id: o.challengeId, response, name });
              setOk(true); load();
            } catch (e) { if (!cancelled(e)) setErr(errMsg(e)); } finally { setBusy(false); }
          }}>{busy ? <Spinner /> : d.passkeys.length ? 'Add another phone' : 'Turn on fingerprint login'}</button>
        ) : <p className="small muted">This browser does not support fingerprint login.</p>}
      </div>
    </>
  );
}
