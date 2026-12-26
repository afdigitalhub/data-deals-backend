// Two-step verification setup (authenticator app), shared by the admin and customer security pages.
import { useState } from 'react';
import Qr from './Qr';
import { post } from '../lib/api';
import { Alert, CopyButton, Field, Input, Spinner, errMsg } from './ui';

export function BackupCodes({ codes }: { codes: string[] }) {
  const text = codes.join('\n');
  return (
    <div className="backup">
      <p className="small" style={{ marginTop: 0 }}><b>Save these backup codes now.</b> Each works once if you lose your phone. They will not be shown again.</p>
      <div className="backup-grid">{codes.map((c) => <span key={c} className="mono">{c}</span>)}</div>
      <div className="row"><CopyButton text={text} label="Copy codes" /><a className="btn btn-light btn-sm" download="richies-backup-codes.txt" href={`data:text/plain;charset=utf-8,${encodeURIComponent(`RICHIE’S DATA CENTER backup codes\n\n${text}\n`)}`}>Download</a></div>
    </div>
  );
}
export function TwoStepSetup({ onDone, base = '/api/admin/security' }: { onDone?: () => void; base?: string }) {
  const [s, setS] = useState<{ secret: string; uri: string } | null>(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const begin = async () => { setBusy(true); setErr(null); try { setS(await post(`${base}/2fa/start`)); } catch (e) { setErr(e); } finally { setBusy(false); } };
  const confirm = async () => { setBusy(true); setErr(null); try { const r = await post(`${base}/2fa/confirm`, { code: code.replace(/\s/g, '') }); setCodes(r.backupCodes); } catch (e) { setErr(e); } finally { setBusy(false); } };
  if (codes) return <><Alert kind="success">Two-step verification is on. Next time you sign in, enter the code from your app.</Alert><div style={{ marginTop: 12 }}><BackupCodes codes={codes} /></div>{onDone && <button className="btn btn-dark" style={{ marginTop: 12 }} onClick={onDone}>I saved my codes</button>}</>;
  if (!s) return (
    <>
      <ol className="setup-steps"><li>Install Google Authenticator, Microsoft Authenticator or Authy on your phone.</li><li>Scan the code we show you.</li><li>Type the 6-digit code to finish.</li></ol>
      {err ? <div style={{ marginBottom: 10 }}><Alert>{errMsg(err)}</Alert></div> : null}
      <button className="btn btn-dark" disabled={busy} onClick={begin}>{busy ? <Spinner /> : 'Set up two-step verification'}</button>
    </>
  );
  return (
    <div className="setup-qr">
      <Qr text={s.uri} label="QR code for your authenticator app" />
      <div>
        <p className="small" style={{ marginTop: 0 }}>On another phone or a computer? Scan this with your authenticator app. On this same phone? Copy the key, then in the app choose “Enter a setup key” and paste it.</p>
        <div className="secret mono">{s.secret.match(/.{1,4}/g)!.join(' ')}</div>
        <div style={{ margin: '0 0 14px' }}><CopyButton text={s.secret} label="Copy key" /></div>
        <Field label="6-digit code from the app"><Input inputMode="numeric" autoComplete="one-time-code" value={code} maxLength={7} onChange={(e) => setCode(e.target.value)} style={{ letterSpacing: '.18em', fontSize: '1.25rem', fontWeight: 700 }} placeholder="123456" /></Field>
        {err ? <div style={{ marginBottom: 10 }}><Alert>{errMsg(err)}</Alert></div> : null}
        <button className="btn btn-dark" disabled={busy || code.replace(/\s/g, '').length !== 6} onClick={confirm}>{busy ? <Spinner /> : 'Turn on'}</button>
      </div>
    </div>
  );
}
