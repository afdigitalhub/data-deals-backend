// Refer friends, get free data: the card on the home page and in a customer's account, and the page behind it. No account is needed. Never shown to agents.
import { useCallback, useEffect, useState } from 'react';
import { ApiError, post, safeStorage } from '../lib/api';
import { useApp } from '../lib/app-state';
import { dateOnly, ghs, normalizePhone } from '../lib/format';
import { Link } from '../lib/router';
import { IcArrow, IcCheck, IcGift, IcUser, IcWhatsApp } from './icons';
import { Alert, CopyButton, Field, Input, Loading, Spinner, StatusPill, errMsg } from './ui';

const NAME: Record<string, string> = { MTN: 'MTN', TELECEL: 'Telecel', AT: 'AirtelTigo' };
const size = (mb: number) => (mb >= 1024 ? `${mb / 1024}GB` : `${mb}MB`);

export function ReferCard() {
  const { config, agent, agentKnown, user, userLoaded } = useApp(); const g = config?.referGift;
  // Agents and resellers never see it. The owner and the team do, even with a store of their own, so they can check it.
  const staff = !!user && user.role !== 'customer'; if (!g || !userLoaded || (user && !staff && (!agentKnown || agent))) return null;
  return (
    <section className="rgift" aria-label="Refer friends">
      <span className="rgift-ic" aria-hidden="true"><IcGift width={26} height={26} /></span>
      <div className="rgift-t"><em>{size(g.dataMb)} reward</em><b>Refer {g.friends} friends, get {size(g.dataMb)} free</b><p>When {g.friends} new friends buy with your link{g.minOrderMinor > 0 ? `, ${ghs(g.minOrderMinor)} or more each` : ''}, you win {size(g.dataMb)} {NAME[g.network] ?? g.network} data.</p></div>
      <Link to="/rewards/refer" className="rgift-btn">Get my link<IcArrow width={18} height={18} aria-hidden="true" /></Link>
    </section>
  );
}


const KEY = 'aig_gift_mine'; type Mine = { code: string; key?: string; phone: string };
const mine = (): Mine | null => { try { const m = JSON.parse(safeStorage().get(KEY) || 'null'); return m?.code ? m : null; } catch { return null; } };
const STATE: Record<string, [string, string]> = { counted: ['success', 'Counted'], coming: ['sending', 'On the way'], check: ['sending', 'Being checked'], small: ['rejected', 'Too small'], refunded: ['rejected', 'Refunded'] };

/** The whole page: type your number, get your link, see who bought, claim. */
export function GiftHome() {
  const { user, config } = useApp(); const offer = config?.referGift; const [g, setG] = useState<any>(undefined); const [err, setErr] = useState(''); const [busy, setBusy] = useState(''); const [phone, setPhone] = useState(''); const [edit, setEdit] = useState(false); const uid = user?.id ?? null;
  const keep = (x: any) => { if (x && !uid) { const old = mine(); safeStorage().set(KEY, JSON.stringify({ code: x.code, phone: x.phone, key: x.key ?? (old?.code === x.code ? old?.key : undefined) })); } setG(x ?? null); };
  const who = () => { const m = mine(); return uid || !m ? {} : { code: m.code, key: m.key, phone: m.phone }; };
  const load = useCallback(async (quiet = false) => { try { if (!uid && !mine()) return setG(null); const r = await post<any>('/api/gift-link/see', who()); keep(r.gift); } catch (e) { if (!uid && e instanceof ApiError && e.status === 404) { safeStorage().remove(KEY); setG(null); } else if (!quiet) { setErr(errMsg(e)); setG(null); } } }, [uid]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); const t = setInterval(() => { if (!document.hidden) load(true); }, 30_000); return () => clearInterval(t); }, [load]);
  const run = async (k: string, fn: () => Promise<any>) => { setBusy(k); setErr(''); try { const r = await fn(); keep(r.gift); setEdit(false); } catch (e) { setErr(errMsg(e)); } finally { setBusy(''); } };
  const save = (e: React.FormEvent) => { e.preventDefault(); const p = normalizePhone(phone); if (!p) { setErr('Type a correct phone number, like 024 123 4567.'); return; } const m = mine(); run('save', () => (edit && !uid && m?.key ? post('/api/gift-link/number', { code: m.code, key: m.key, phone: p }) : post('/api/gift-link', { phone: p }))); };
  if (g === undefined) return <Loading />;
  const o = g ?? offer; if (!o) return <div className="card-soft">This offer is closed right now. Please check again later.</div>;
  const net = NAME[o.network] ?? o.network; const prize = `${size(o.dataMb)} ${net}`; const ready = !!g?.phone && !edit; const have = g?.have ?? 0; const min = o.minOrderMinor > 0 ? ` of ${ghs(o.minOrderMinor)} or more` : '';
  const link = g ? `${location.origin}/data-bundles?gift=${g.code}` : ''; const text = `I buy my data on AIG Data. Open my link and buy yours. No account needed: ${link}`;
  return (
    <>
      {(g?.gifts ?? []).map((x: any) => (
        <div key={x.id} className="card rgift-won">
          <b className="rgift-won-h"><IcGift width={20} height={20} aria-hidden="true" />{x.state === 'delivered' ? `You got ${x.label} free` : `You won ${x.label} free`}</b>
          {x.state === 'ready' ? <><p className="small muted" style={{ margin: '0 0 12px' }}>The data goes to <b>{g.phone ?? 'the number you type below'}</b>. Claim before {dateOnly(x.expiresAt)}.</p><button type="button" className="btn btn-yellow btn-block btn-lg" disabled={!!busy || !g.phone} onClick={() => run(`c${x.id}`, () => post(`/api/gift-link/gifts/${x.id}/claim`, who()))}>{busy === `c${x.id}` ? <Spinner /> : 'Claim my free data'}</button></>
            : x.state === 'asked' ? <p className="small muted" style={{ margin: 0 }}>Claimed. Our team checks it and sends the data to <b>{x.phone}</b>.</p>
              : x.state === 'sending' ? <p className="small muted" style={{ margin: 0 }}>The data is on its way to <b>{x.phone}</b>.{x.order && <> <Link to={`/order/${x.order.reference}?t=${x.order.accessToken}`} className="link">Follow it</Link></>}</p>
                : x.state === 'delivered' ? <p className="small muted" style={{ margin: 0 }}>It arrived on <b>{x.phone}</b>.</p>
                  : x.state === 'refused' ? <p className="small muted" style={{ margin: 0 }}>This prize was not approved. Message us if you think this is wrong.</p> : <p className="small muted" style={{ margin: 0 }}>It was not claimed in time, so it has expired.</p>}
        </div>
      ))}
      {err && <div style={{ marginBottom: 14 }}><Alert>{err}</Alert></div>}
      <section className="rgp" aria-label={`Refer ${o.friends} friends, get ${prize} free`}>
        <div className="rgp-top">
          <div className="rgp-head">
            <h2>Refer {o.friends} friends, get {prize} free</h2>
            <span className="rgp-ticket" aria-hidden="true"><b>{size(o.dataMb)}</b><i>{net}</i></span>
          </div>
          {o.friends <= 6 ? (
            <div className="rgp-track" role="progressbar" aria-valuemin={0} aria-valuemax={o.friends} aria-valuenow={have} aria-label="Friends who bought">
              {Array.from({ length: o.friends }, (_, i) => <span key={i} className={i < have ? 'on' : i === have ? 'next' : ''}><i>{i < have ? <IcCheck width={20} height={20} /> : <IcUser width={20} height={20} />}</i><small>Friend {i + 1}</small></span>)}
              <span className="end"><i><IcGift width={22} height={22} /></i><small>{size(o.dataMb)} free</small></span>
            </div>
          ) : <div className="rgp-bar" role="progressbar" aria-valuemin={0} aria-valuemax={o.friends} aria-valuenow={have} aria-label="Friends who bought"><i style={{ width: `${Math.round((have / o.friends) * 100)}%` }} /></div>}
          <p className="rgp-count">{ready ? <><b>{have} of {o.friends} friends bought.</b> {o.friends - have} more to win.</> : <>Type your number, get your link and share it. <b>No account needed.</b></>}</p>
        </div>
        <div className="rgp-body">
          {ready ? <>
            <a className="btn btn-whatsapp btn-block btn-lg" href={`https://wa.me/?text=${encodeURIComponent(text)}`} target="_blank" rel="noopener noreferrer"><IcWhatsApp width={20} height={20} aria-hidden="true" />Share on WhatsApp</a>
            <dl className="rgp-share">
              <div><dt>Your link</dt><dd className="is-link">{link.replace(/^https?:\/\//, '')}</dd><CopyButton text={link} label="Copy link" /></div>
              <div><dt>Your free data goes to</dt><dd className="is-num">{g.phone}</dd>{g.mine && <button type="button" className="btn btn-light btn-sm" onClick={() => { setPhone(g.phone); setEdit(true); setErr(''); }}>Change</button>}</div>
            </dl>
          </> : (
            <form onSubmit={save} noValidate>
              <Field label={`${net} number to receive your ${size(o.dataMb)}`} hint={`Only ${net} numbers. The free data is sent here.`}><Input type="tel" inputMode="tel" autoComplete="tel-national" placeholder="024 123 4567" value={phone} maxLength={16} onChange={(e) => setPhone(e.target.value)} /></Field>
              <button className="btn btn-yellow btn-block btn-lg" disabled={!!busy}>{busy === 'save' ? <Spinner /> : edit ? 'Save number' : 'Get my link'}</button>
              {edit ? <button type="button" className="btn btn-ghost btn-block" style={{ marginTop: 6 }} onClick={() => setEdit(false)}>Cancel</button> : !uid && <p className="tiny muted" style={{ margin: '12px 0 0' }}>Made a link before? Type the same number to see it again.</p>}
            </form>
          )}
        </div>
      </section>
      {ready && g.buyers.length > 0 && <>
        <h2 className="rw-h2">Friends who used your link</h2>
        <div className="card" style={{ paddingTop: 4, paddingBottom: 4 }}>{g.buyers.map((b: any, i: number) => <div key={i} className="list-row"><div style={{ flex: 1, minWidth: 0 }}><b className="mono">{b.phone}</b>{b.at && <div className="tiny muted">{dateOnly(b.at)}</div>}</div><StatusPill status={(STATE[b.status] ?? STATE.check)[0]} label={(STATE[b.status] ?? STATE.check)[1]} /></div>)}</div>
      </>}
      <h2 className="rw-h2">How it works</h2>
      <ol className="rgift-how">
        <li><b>Get your link</b><span>Type the {net} number that should receive the free data.</span></li>
        <li><b>Friends open it and buy</b><span>They buy straight away, without an account. A friend counts when their bundle{min} is delivered, if their number never bought here before.</span></li>
        <li><b>Tap Claim</b><span>After {o.friends} friends, we check and send {prize} to your number. Then you can start again.</span></li>
      </ol>
      <p className="tiny muted" style={{ marginTop: 12 }}>Buying for your own number does not count.</p>
    </>
  );
}

/** A friend opened somebody's link: one line above the bundles, so they know what counts. */
export function GiftWelcome() {
  const { config } = useApp(); const g = config?.referGift; const [show] = useState(() => new URLSearchParams(location.search).has('gift'));
  return show && g ? <p className="rgift-hi"><IcGift width={20} height={20} aria-hidden="true" /><span>A friend sent you here. Buy {g.minOrderMinor > 0 ? <>a bundle of <b>{ghs(g.minOrderMinor)}</b> or more</> : 'any bundle'} and it counts for their free data.</span></p> : null;
}
