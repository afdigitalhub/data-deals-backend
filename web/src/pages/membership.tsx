// Membership card (profile): tier, wallet, payment code, standing, ranking, saved MoMo numbers; and the security page.
import { useEffect, useState, type FormEvent } from 'react';
import { del, get, post } from '../lib/api';
import { useApp } from '../lib/app-state';
import { ghs } from '../lib/format';
import { Link } from '../lib/router';
import { Alert, CopyButton, Field, Input, Loading, NetworkBadge, Select, Spinner, errMsg, fieldErr } from '../components/ui';
import { IcShield, IcTrash, IcTrophy } from '../components/icons';
import { TwoStepSetup, BackupCodes } from '../components/TwoStep';
import { AccountShell } from './account';
import { PasskeySetup } from '../components/Passkeys';

const money = (m: number) => (m / 100).toLocaleString('en-GH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const NET_NAME: Record<string, string> = { MTN: 'MTN MoMo', TELECEL: 'Telecel Cash', AT: 'AT Money' };

export function MembershipSection() {
  const [d, setD] = useState<any>(null);
  const [momo, setMomo] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => get('/api/account/membership').then((r) => { setD(r.membership); setMomo(r.momo); }).catch((e) => setErr(errMsg(e)));
  useEffect(() => { load(); }, []);
  if (err) return <Alert>{err}</Alert>;
  if (!d) return <Loading />;
  const t = d.tier;
  const getCode = async () => { setBusy(true); try { const r = await post('/api/account/payment-code'); setD({ ...d, paymentCode: r.paymentCode }); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); } };
  return (
    <>
      <section className={`mcard tier-${t.tier}`} aria-label="Membership card">
        <div className="mcard-top">
          <span className="mcard-brand">RICHIE’S DATA CENTER <em>Member</em></span>
          <span className="mcard-tier">{t.label}</span>
        </div>
        <div className="mcard-id"><b>{d.name}</b><span>{d.email}</span></div>
        <div className="mcard-bal"><span>Wallet balance</span><b><em>GHS</em>{money(d.balanceMinor)}</b></div>
        <div className="mcard-code">
          <div><span>Payment code</span>{d.paymentCode ? <b className="mono">{d.paymentCode}</b> : <i>Quote it to support or use it as your MoMo reference</i>}</div>
          {d.paymentCode ? <CopyButton text={d.paymentCode} label="Copy" /> : <button type="button" className="btn btn-sm mcard-btn" disabled={busy} onClick={getCode}>{busy ? <Spinner /> : 'Get my code'}</button>}
        </div>
      </section>

      <div className="mstats">
        <div><span>Rank</span><b>{d.rank ? `#${d.rank.toLocaleString()}` : '—'}</b><em>{d.rank ? `of ${d.rankOf.toLocaleString()} buyers` : 'after your first delivery'}</em></div>
        <div><span>Orders</span><b>{d.orders.toLocaleString()}</b><em>{d.successPct === null ? 'none settled yet' : `${d.successPct}% delivered`}</em></div>
        <div><span>Deposits</span><b>{ghs(d.depositsMinor)}</b><em>all time</em></div>
        <div><span>Member for</span><b>{d.memberDays.toLocaleString()} day{d.memberDays === 1 ? '' : 's'}</b><em>since {new Date(d.memberSince).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' })}</em></div>
        <div className="wide"><span>Spent</span><b>{ghs(d.spentMinor)}</b><em>on delivered orders</em></div>
      </div>

      <section className="card mrank" aria-labelledby="mrank-h">
        <div className="mrank-head"><span className="mrank-ic" aria-hidden="true"><IcTrophy /></span><div><h3 id="mrank-h">Your ranking</h3><p className="small muted">Tiers follow what you spent on delivered orders in the last {t.windowDays} days: {ghs(t.recentSpendMinor)} so far.</p></div></div>
        <div className="mrank-tiers" aria-hidden="true">{['bronze', 'silver', 'gold', 'platinum'].map((x) => <span key={x} className={x === t.tier ? 'on' : ''}>{x[0].toUpperCase() + x.slice(1)}</span>)}</div>
        <div className="mrank-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(t.progress * 100)} aria-label={`Progress to ${t.nextLabel || 'the top tier'}`}><i style={{ width: `${Math.round(t.progress * 100)}%` }} /></div>
        <p className="mrank-next">{t.next ? <><b>{ghs(t.toNextMinor)}</b> more (about {t.ordersToNext} order{t.ordersToNext === 1 ? '' : 's'}) to reach <b>{t.nextLabel}</b>.</> : <>You are at <b>Platinum</b>, our top tier. Thank you.</>}</p>
      </section>

      <SavedMomo momo={momo} onChange={setMomo} />
    </>
  );
}

function SavedMomo({ momo, onChange }: { momo: any[]; onChange: (m: any[]) => void }) {
  const { user } = useApp();
  const [f, setF] = useState({ network: 'MTN', number: '', label: '' });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const add = async (e: FormEvent) => {
    e.preventDefault(); setErr(null); setBusy(true);
    try { const r = await post('/api/account/momo', { network: f.network, number: f.number, label: f.label || null }); onChange([...momo, r.momo]); setF({ ...f, number: '', label: '' }); } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return (
    <section className="card" id="momo" aria-labelledby="momo-h" style={{ marginBottom: 16 }}>
      <h3 id="momo-h" style={{ marginBottom: 4 }}>Saved Mobile Money numbers</h3>
      <p className="small muted" style={{ marginTop: 0 }}>Pick one when you deposit. Up to 5.</p>
      {momo.length > 0 && (
        <ul className="momo-list">
          {momo.map((m) => (
            <li key={m.id}>
              <NetworkBadge code={m.network} size="sm" />
              <span className="momo-main"><b className="mono">{m.number}</b><span>{[NET_NAME[m.network], m.label].filter(Boolean).join(' · ')}</span></span>
              <button type="button" className="icon-btn" aria-label={`Remove ${m.number}`} onClick={async () => { await del(`/api/account/momo/${m.id}`); onChange(momo.filter((x) => x.id !== m.id)); }}><IcTrash width={18} height={18} /></button>
            </li>
          ))}
        </ul>
      )}
      {momo.length < 5 && (
        <form className="momo-form" onSubmit={add} noValidate>
          <Field label="Network"><Select value={f.network} onChange={(e) => setF({ ...f, network: e.target.value })}><option value="MTN">MTN MoMo</option><option value="TELECEL">Telecel Cash</option><option value="AT">AT Money</option></Select></Field>
          <Field label="Number" error={fieldErr(err, 'number')}><Input inputMode="tel" value={f.number} placeholder={user?.phone || '024 000 0000'} onChange={(e) => setF({ ...f, number: e.target.value })} /></Field>
          <Field label="Name (optional)"><Input value={f.label} maxLength={40} placeholder="e.g. My MoMo" onChange={(e) => setF({ ...f, label: e.target.value })} /></Field>
          <button className="btn btn-light" disabled={busy || f.number.replace(/\D/g, '').length < 10}>{busy ? <Spinner /> : 'Save number'}</button>
        </form>
      )}
      {err && !fieldErr(err, 'number') ? <div style={{ marginTop: 10 }}><Alert>{errMsg(err)}</Alert></div> : null}
    </section>
  );
}

export function SecurityLinkCard() {
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => { get('/api/account/security').then((r) => setOn(r.me.enabled)).catch(() => {}); }, []);
  return (
    <Link to="/account/security" className="card sec-link" style={{ marginBottom: 16 }}>
      <span className="mrank-ic" aria-hidden="true"><IcShield /></span>
      <span style={{ flex: 1 }}><b>Security and two-step verification</b><span className="small muted" style={{ display: 'block' }}>{on === null ? 'Password, devices and sign-in codes' : on ? 'Two-step verification is on' : 'Add a sign-in code from an app on your phone (optional)'}</span></span>
      <span className={`pill ${on ? 'pill-success' : 'pill-neutral'}`}>{on ? 'On' : 'Off'}</span>
    </Link>
  );
}

export function AccountSecurity() {
  const [d, setD] = useState<any>(null);
  const [form, setForm] = useState<null | 'off' | 'regen'>(null);
  const [pw, setPw] = useState(''); const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => get('/api/account/security').then(setD).catch((e) => setErr(errMsg(e)));
  useEffect(() => { load(); }, []);
  const act = async (fn: () => Promise<void>) => { setBusy(true); setErr(null); try { await fn(); setForm(null); setPw(''); setCode(''); load(); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); } };
  return (
    <AccountShell title="Security">
      <PasskeySetup />
      <h2>Two-step verification</h2>
      <div className="card" style={{ marginBottom: 16 }}>
        {!d ? <Loading /> : d.me.enabled ? (
          <>
            <Alert kind="success">Two-step verification is on. Signing in asks for a code from your authenticator app. {d.me.backupCodesLeft} backup code{d.me.backupCodesLeft === 1 ? '' : 's'} left.</Alert>
            {codes && <div style={{ marginTop: 12 }}><BackupCodes codes={codes} /></div>}
            {!form && <div className="row" style={{ marginTop: 12 }}><button className="btn btn-light btn-sm" onClick={() => setForm('regen')}>New backup codes</button><button className="btn btn-ghost btn-sm" onClick={() => setForm('off')}>Turn off</button></div>}
            {form && (
              <div style={{ marginTop: 12 }}>
                {form === 'off' && <Field label="Your password"><Input type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} /></Field>}
                <Field label="Code from your app (or a backup code)"><Input inputMode="numeric" value={code} onChange={(e) => setCode(e.target.value.trim())} /></Field>
                <div className="row"><button className="btn btn-light btn-sm" onClick={() => setForm(null)}>Cancel</button>
                  <button className={`btn btn-sm ${form === 'off' ? 'btn-danger' : 'btn-dark'}`} disabled={busy || code.length < 6} onClick={() => act(async () => { if (form === 'regen') { const r = await post('/api/account/security/2fa/backup-codes', { code }); setCodes(r.backupCodes); } else await post('/api/account/security/2fa/disable', { password: pw, code }); })}>{busy ? <Spinner /> : form === 'regen' ? 'Make new codes' : 'Turn off two-step'}</button></div>
              </div>
            )}
          </>
        ) : (
          <>
            <p className="small muted" style={{ marginTop: 0 }}>Optional, and recommended if you keep money in your wallet. After this, signing in needs your password and a 6-digit code from your phone.</p>
            <TwoStepSetup base="/api/account/security" onDone={load} />
          </>
        )}
        {err && <div style={{ marginTop: 10 }}><Alert>{err}</Alert></div>}
      </div>
      <p className="small"><Link to="/account/profile" className="link">Change your password or see signed-in devices</Link></p>
    </AccountShell>
  );
}
