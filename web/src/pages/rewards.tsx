import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { get, post, safeStorage } from '../lib/api';
import { useApp } from '../lib/app-state';
import { dataSize, dateOnly, ghs, guessNetwork, normalizePhone } from '../lib/format';
import { Link, navigate, useLocation, usePageTitle } from '../lib/router';
import { SiteLayout } from '../components/layout';
import { Alert, CopyButton, Empty, Loading, Spinner, StatusPill, errMsg } from '../components/ui';
import { IcGift, IcLock, IcTag, IcTrophy, IcUsers, IcWallet, IcWhatsApp } from '../components/icons';
import { ClaimForm, GiftMark } from '../components/Claim';
import { PrizeClaim } from '../components/PrizeClaim';

const wa = (text: string) => `https://wa.me/?text=${encodeURIComponent(text)}`;

function RewardsShell({ title, icon, lead, children }: { title: string; icon: ReactNode; lead: string; children: ReactNode }) {
  usePageTitle(title);
  const { user, userLoaded, agent, config } = useApp();
  const { path } = useLocation();
  const open = path === '/rewards/leaderboard' || path === '/rewards/claim';
  useEffect(() => { if (userLoaded && !user && !open) navigate(`/login?next=${encodeURIComponent(path)}`, { replace: true }); }, [user, userLoaded, path]);
  return (
    <SiteLayout>
      <section className="rw-hero">
        <div className="container rw-hero-inner">
          <span className="rw-hero-ic" aria-hidden="true">{icon}</span>
          <div><h1>{title}</h1><p>{lead}</p></div>
        </div>
      </section>
      <div className="container rw-body">
        <nav className="chip-row rw-tabs" aria-label="Rewards">
          {[['/rewards/refer', 'Refer & earn'], ['/rewards/points', 'My points'], ['/rewards/spin', 'Spin & win'], ['/rewards/claim', 'Claim a code'], ['/rewards/promos', 'Promo codes'], ['/rewards/leaderboard', 'Leaderboard']].filter(([to]) => !(to === '/rewards/points' && (!config?.pointsOn || !!agent)) && !(to === '/rewards/spin' && config?.spinOn === false) && !(to === '/rewards/leaderboard' && config?.leaderboardOn === false)).map(([to, l]) => <Link key={to} to={to} className={`chip ${path === to ? 'active' : ''}`}>{l}</Link>)}
        </nav>
        {user || open ? children : <Loading />}
      </div>
    </SiteLayout>
  );
}

function Progress({ label, value, max, text }: { label: string; value: number; max: number; text: string }) {
  const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
  return (
    <div className="rw-prog">
      <div className="rw-prog-top"><span>{label}</span><b>{text}</b></div>
      <div className="rw-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={label}><span style={{ width: `${pct}%` }} /></div>
    </div>
  );
}

/** "2 more orders to your next spin" with a slim bar: N delivered orders earn one spin (set by the admin). */
export function SpinProgress({ p, minOrderMinor }: { p: { every: number; have: number; need: number; role: string }; minOrderMinor?: number }) {
  const ticks = Array.from({ length: Math.min(p.every, 12) }, (_, i) => i < Math.round((p.have / p.every) * Math.min(p.every, 12)));
  return (
    <div className="spin-prog">
      <div className="spin-prog-top">
        <b>{p.need} more {p.role === 'agent' ? 'store ' : ''}order{p.need === 1 ? '' : 's'} to your next spin</b>
        <span>{p.have} of {p.every}</span>
      </div>
      {p.every <= 12
        ? <div className="spin-ticks" role="progressbar" aria-valuemin={0} aria-valuemax={p.every} aria-valuenow={p.have} aria-label="Orders toward your next spin">{ticks.map((on, i) => <span key={i} className={on ? 'on' : ''} />)}</div>
        : <div className="rw-bar" role="progressbar" aria-valuemin={0} aria-valuemax={p.every} aria-valuenow={p.have} aria-label="Orders toward your next spin"><span style={{ width: `${Math.round((p.have / p.every) * 100)}%` }} /></div>}
      <p className="tiny muted">One spin for every {p.every} delivered {p.role === 'agent' ? 'store ' : ''}order{p.every === 1 ? '' : 's'}{minOrderMinor ? ` of ${ghs(minOrderMinor)} or more` : ''}.</p>
    </div>
  );
}

// ---------- Refer & earn ----------
/** The free data a person has won by bringing new customers: choose a number and it is sent. */
function FreeWon({ list, phone, onDone }: { list: { code: string; gb: number; network: string; expiresAt: string; state: 'ready' | 'used' | 'expired'; reference: string | null }[]; phone: string; onDone: () => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const [num, setNum] = useState(phone);
  const { config } = useApp();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const claim = async (code: string) => {
    const n = normalizePhone(num);
    if (!n) { setErr('Enter a valid Ghana mobile number, e.g. 0241234567'); return; }
    setBusy(true); setErr(null);
    try { const x = await post('/api/free/claim', { code, phone: n }); navigate(`/order/${x.claim.reference}?t=${x.claim.accessToken}&paid=1`); } catch (e) { setErr(errMsg(e)); onDone(); } finally { setBusy(false); }
  };
  return (
    <div className="card fw">
      <h2 className="rw-h2" style={{ marginTop: 0 }}>Your free data</h2>
      {list.map((f) => (
        <div key={f.code} className="fw-row">
          <div className="fw-top"><div><b>{f.gb}GB {f.network} free</b><span>{f.state === 'ready' ? `Use it before ${dateOnly(f.expiresAt)}` : f.state === 'used' ? 'Used' : 'Expired'}</span></div>
            {f.state === 'ready' && open !== f.code && <button type="button" className="btn btn-yellow btn-sm" onClick={() => { setOpen(f.code); setErr(null); }}>Get it now</button>}</div>
          {open === f.code && f.state === 'ready' && (
            <form noValidate onSubmit={(e) => { e.preventDefault(); void claim(f.code); }}>
              <label className="small" htmlFor={`fw-${f.code}`}>{f.network} number that gets the data</label>
              <div className="fw-go"><input id={`fw-${f.code}`} className="input" inputMode="tel" autoComplete="tel" value={num} onChange={(e) => setNum(e.target.value)} placeholder="0241234567" /><button className="btn btn-yellow" disabled={busy}>{busy ? <Spinner /> : 'Send it'}</button></div>
              {(() => { const g = normalizePhone(num) ? guessNetwork(normalizePhone(num)!, config?.networks ?? []) : null; return g && g !== (config?.networks ?? []).find((x) => x.name === f.network || x.code === f.network)?.code ? <p className="small" role="status" style={{ margin: '0 0 8px' }}>This does not look like an {f.network} number. The free data is for {f.network} only.</p> : null; })()}
              {err && <Alert>{err}</Alert>}
            </form>
          )}
        </div>
      ))}
    </div>
  );
}

export function ReferPage() {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { user } = useApp();
  const load = () => { get('/api/rewards/referral').then(setD).catch((e) => setErr(errMsg(e))); };
  useEffect(load, []);
  const r = d?.referral;
  const link = r ? `${location.origin}/register?ref=${r.code}` : '';
  const choose = async (choice: 'commission' | 'discount') => {
    if (r?.choice === choice) return;
    setBusy(true); try { const x = await post('/api/rewards/referral/choice', { choice }); setD({ ...d, referral: x.referral }); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  return (
    <RewardsShell title="Refer & earn" icon={<IcGift />} lead="Invite people and earn on what they buy.">
      {err && <Alert>{err}</Alert>}
      {!r ? <Loading /> : !r.enabled ? <div className="card-soft">Refer & earn is switched off at the moment.</div> : (
        <>
          <div className="card rw-code-card">
            <span className="small muted">Your referral code</span>
            <div className="rw-code">{r.code}</div>
            <div className="store-link-bar flat"><span className="mono">{link.replace(/^https?:\/\//, '')}</span><CopyButton text={link} label="Copy link" /></div>
            <a className="btn btn-whatsapp btn-block" href={wa(`Buy cheap data on RICHIE’S DATA CENTER. Sign up with my link: ${link}`)} target="_blank" rel="noopener"><IcWhatsApp width={18} height={18} />Share on WhatsApp</a>
          </div>
          {r.joinBonus && (
            <div className="card-soft" style={{ margin: '12px 0' }}>
              <b>{r.joinBonus.kind === 'free_bundle' ? `Get ${r.joinBonus.dataMb / 1024}GB free for every new customer` : r.joinBonus.when === 'first_order' ? 'Win for every new customer you bring' : 'Win when someone joins with your code'}</b>
              <div className="small muted">{r.joinBonus.when === 'first_order' ? `When a friend signs up with your link and their first order${r.joinBonus.minOrderMinor > 0 ? ` of ${ghs(r.joinBonus.minOrderMinor)} or more` : ''} is delivered, you win ` : 'Every new person who signs up with your code or link wins you '}{r.joinBonus.kind === 'wallet' ? `GHS ${(r.joinBonus.amountMinor / 100).toFixed(2)} in your wallet` : r.joinBonus.kind === 'free_bundle' ? `a free ${r.joinBonus.dataMb / 1024}GB ${r.joinBonus.network} bundle` : `${r.joinBonus.discountPercent}% off your next order`}.{r.joinBonus.kind === 'percent_off' ? ` You get a code in your notifications. Use it within ${r.joinBonus.validDays} days.` : r.joinBonus.kind === 'free_bundle' ? ` It shows here, and you choose the number that gets it within ${r.joinBonus.validDays} days.` : ''}</div>
              {r.joinBonus.kind === 'free_bundle' && <>
                <ul className="ref-gb" aria-label="Free data for new customers">{[1, 2, 5, 10].map((k) => <li key={k} className={r.joinBonus.won >= k ? 'on' : ''}><b>{k * r.joinBonus.dataMb / 1024}GB</b><span>{k} new customer{k === 1 ? '' : 's'}</span></li>)}</ul>
                <div className="small"><b>You have won {r.joinBonus.won * r.joinBonus.dataMb / 1024}GB so far.</b></div>
              </>}
            </div>
          )}
          {r.freeData?.length > 0 && <FreeWon list={r.freeData} phone={user?.phone ?? ''} onDone={load} />}
          <div className="rw-counters">
            <div><b>{r.joined}</b><span>Joined</span></div>
            <div><b>{r.verified}</b><span>Verified</span></div>
            <div><b>{ghs(r.earnedMinor)}</b><span>Earned</span></div>
          </div>
          <p className="tiny muted" style={{ marginTop: -4 }}>A friend counts as verified after their first delivered order.</p>

          <h2 className="rw-h2">Choose your reward</h2>
          <p className="small muted" style={{ marginTop: -6 }}>Pick one. You can switch at any time.</p>
          <div className="rw-choices" role="radiogroup" aria-label="Your reward">
            <button type="button" role="radio" aria-checked={r.choice === 'commission'} disabled={busy} className={`rw-choice ${r.choice === 'commission' ? 'on' : ''}`} onClick={() => choose('commission')}>
              <span className="rw-choice-ic"><IcWallet /></span>
              <span className="rw-choice-t">Commission</span>
              <span className="rw-choice-d">{r.rules.commissionPercent}% of everything your verified friends buy for {r.rules.commissionDays} days, paid to your wallet when each order is delivered.</span>
            </button>
            <button type="button" role="radio" aria-checked={r.choice === 'discount'} disabled={busy} className={`rw-choice ${r.choice === 'discount' ? 'on' : ''}`} onClick={() => choose('discount')}>
              <span className="rw-choice-ic"><IcTag /></span>
              <span className="rw-choice-t">Cheaper prices</span>
              <span className="rw-choice-d">{r.rules.discountPercent}% off your own bundles once {r.rules.discountMinReferrals} friends are verified.{r.choice === 'discount' ? (r.discountActive ? ' Active now.' : ` ${r.verified} of ${r.rules.discountMinReferrals} so far.`) : ''}</span>
            </button>
          </div>
          {r.choice === 'commission' && (
            <div className="rw-money">
              <div><span>Pending</span><b>{ghs(r.pendingMinor)}</b><em>Orders still being sent</em></div>
              <div><span>On hold</span><b>{ghs(r.heldMinor)}</b><em>Not paid yet</em></div>
              <div><span>Paid to wallet</span><b>{ghs(r.earnedMinor)}</b><em>Ready to spend</em></div>
            </div>
          )}

          <h2 className="rw-h2">Open a store for free</h2>
          <div className="card">
            <p className="small" style={{ marginTop: 0 }}>When your friends buy {ghs(r.freeStore.targetMinor)} in total, from at least {r.freeStore.targetBuyers} different people, you can open your own agent store without paying the joining fee.</p>
            <Progress label="Friends' purchases" value={r.freeStore.totalMinor} max={r.freeStore.targetMinor} text={`${ghs(Math.min(r.freeStore.totalMinor, r.freeStore.targetMinor))} / ${(r.freeStore.targetMinor / 100).toFixed(2)}`} />
            <Progress label="Different buyers" value={r.freeStore.buyers} max={r.freeStore.targetBuyers} text={`${Math.min(r.freeStore.buyers, r.freeStore.targetBuyers)} of ${r.freeStore.targetBuyers}`} />
            {r.freeStore.used ? <Alert kind="success">You have used your free store activation.</Alert> : r.freeStore.eligible ? <Link to="/agent" className="btn btn-yellow btn-block">Open my store for free</Link> : null}
          </div>

          <h2 className="rw-h2">Your friends</h2>
          <div className="card" style={{ paddingTop: 4, paddingBottom: 4 }}>
            {r.referrals.length === 0 ? <Empty icon={<IcUsers />} title="No one yet">Share your link. Friends who sign up with it appear here.</Empty> : r.referrals.map((x: any, i: number) => (
              <div key={i} className="list-row">
                <span className="store-av" style={{ width: 36, height: 36, fontSize: 14 }} aria-hidden="true">{x.name.charAt(0)}</span>
                <div style={{ flex: 1, minWidth: 0 }}><b>{x.name}</b><div className="tiny muted">Joined {dateOnly(x.joinedAt)}</div></div>
                <div style={{ textAlign: 'right' }}><StatusPill status={x.status === 'verified' ? 'success' : x.status === 'blocked' ? 'rejected' : 'pending'} label={x.status === 'verified' ? 'Verified' : x.status === 'blocked' ? 'Not counted' : x.status === 'on_hold' ? 'On hold' : 'Joined'} />{x.earnedMinor > 0 && <div className="tiny" style={{ color: 'var(--success)', fontWeight: 700, marginTop: 2 }}>+{ghs(x.earnedMinor)}</div>}</div>
              </div>
            ))}
          </div>
          <p className="tiny muted" style={{ marginTop: 12 }}>Referring yourself, or sending a friend's first bundle to your own number, does not count. Some referrals are checked by our team before commission is paid.</p>
        </>
      )}
    </RewardsShell>
  );
}

// ---------- Points and the reward for regular buyers ----------
const POINT_LABEL: Record<string, string> = { earn: 'Earned', convert: 'Changed into wallet money', reversal: 'Taken back (order refunded)' };
export function PointsPage() {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { get('/api/rewards/points').then(setD).catch((e) => setErr(errMsg(e))); }, []);
  const convert = async () => {
    setBusy(true); setErr(null); setOk(null);
    try { const r = await post('/api/rewards/points/convert'); setD(r.summary); setOk(`${ghs(r.amountMinor)} is now in your wallet.`); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  const p = d?.points; const m = d?.milestone;
  const next = p ? p.blockPoints - (((p.balance % p.blockPoints) + p.blockPoints) % p.blockPoints) : 0;
  return (
    <RewardsShell title="My points" icon={<IcGift />} lead="Every bundle you buy here earns something back.">
      {!d ? (err ? <Alert>{err}</Alert> : <Loading />) : !d.forCustomers ? <div className="card-soft">Points are for customers. As an agent you already buy at agent prices.</div> : !p.enabled && !m.enabled ? <div className="card-soft">Points are switched off at the moment.</div> : (
        <>
          {ok && <div style={{ marginBottom: 12 }}><Alert kind="success">{ok}</Alert></div>}
          {err && <div style={{ marginBottom: 12 }}><Alert>{err}</Alert></div>}
          {p.enabled && (
            <div className="card">
              <div className="small muted">Your points</div>
              <div style={{ fontSize: '2.2rem', fontWeight: 800, lineHeight: 1.15 }}>{p.balance}</div>
              <p className="small muted" style={{ margin: '6px 0 14px' }}>You get {p.perCedi} point{p.perCedi === 1 ? '' : 's'} for every GHS 1 you spend, once the bundle is delivered. {p.blockPoints} points = {ghs(p.blockMinor)}.</p>
              {p.convertPoints > 0
                ? <button className="btn btn-dark btn-block" disabled={busy} onClick={convert}>{busy ? <Spinner /> : `Change ${p.convertPoints} points into ${ghs(p.convertMinor)}`}</button>
                : <div className="card-soft small">{next} more point{next === 1 ? '' : 's'} and you can change them into wallet money.</div>}
            </div>
          )}
          {m.enabled && (
            <div className="card" style={{ marginTop: 14 }}>
              <h3 style={{ marginTop: 0 }}>{ghs(m.amountMinor)} for every {m.every} orders</h3>
              <Progress label="Delivered orders" value={m.have} max={m.every} text={`${m.have} of ${m.every}`} />
              <p className="small muted" style={{ margin: '10px 0 0' }}>We add it to your wallet by ourselves when you reach {m.every}. Then the count starts again.</p>
            </div>
          )}
          {d.history.length > 0 && (
            <div className="card" style={{ marginTop: 14 }}>
              <h3 style={{ marginTop: 0 }}>History</h3>
              {d.history.map((h: any, i: number) => (
                <div key={i} className="list-row">
                  <div style={{ flex: 1, minWidth: 0 }}><b>{POINT_LABEL[h.type]}</b><div className="tiny muted">{dateOnly(h.created_at)}{h.reference ? ` · ${h.reference}` : ''}</div></div>
                  <b style={{ color: h.points > 0 ? 'var(--success)' : undefined }}>{h.points > 0 ? `+${h.points}` : h.points}</b>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </RewardsShell>
  );
}

// ---------- Spin & win ----------
// Premium palette: deep green, warm gold, ink-green, ivory, in turn (labels chosen for contrast on each).
const SLICE_FILLS = ['#1C3B8C', '#F5B800', '#0E1B5C', '#FFF4C2'];
const SLICE_INK = ['#FFD04D', '#0E1B5C', '#FFF4C2', '#1C3B8C'];
/** Slice colour index, never repeating the first colour on the last slice. */
const sliceIdx = (i: number, n: number) => (i === n - 1 && n > 1 && i % 4 === 0 ? 1 : i % 4);

/** A wheel with named prizes shows the names. One without names (the agents' reward wheel) shows real wildlife photographs (Unsplash). */
const ANIMAL_PHOTOS = [
  { id: 'photo-1793233665943-c37adbc62784', name: 'Lion' },
  { id: 'photo-1587372653831-820c40aa336d', name: 'Elephant' },
  { id: 'photo-1561746983-6280bf03f412', name: 'Giraffe' },
  { id: 'photo-1631300691885-dcaa088736d9', name: 'Sea turtle' },
  { id: 'photo-1690037704521-f614da226dac', name: 'Butterfly' },
];
const animalUrl = (id: string) => `https://images.unsplash.com/${id}?fit=crop&fm=jpg&q=70&w=340&h=340`;

export function Wheel({ prizes, rotation, spinning }: { prizes: { id: string; label: string; kind?: string }[]; rotation: number; spinning: boolean }) {
  const n = prizes.length; const R = 150; const C = 160; const step = 360 / n;
  const named = prizes.some((p) => p.label);
  const pt = (deg: number, r = R) => { const a = ((deg - 90) * Math.PI) / 180; return [C + r * Math.cos(a), C + r * Math.sin(a)]; };
  return (
    <div className="wheel-wrap">
      <svg className="wheel-pointer" viewBox="0 0 40 40" aria-hidden="true"><path d="M20 38 6 8a16 16 0 0 1 28 0Z" fill="#F5B800" stroke="#0E1B5C" strokeWidth="2.5" /><circle cx="20" cy="13" r="3.2" fill="#0E1B5C" /></svg>
      <svg viewBox="0 0 320 320" className={`wheel ${spinning ? 'is-spinning' : ''}`} style={{ transform: `rotate(${rotation}deg)` }} role="img" aria-label="Prize wheel">
        <circle cx={C} cy={C} r={R + 9} fill="#0E1B5C" />
        <circle cx={C} cy={C} r={R + 5} fill="none" stroke="#F5B800" strokeWidth="2.5" />
        {prizes.map((p, i) => {
          const [x1, y1] = pt(i * step); const [x2, y2] = pt((i + 1) * step);
          const mid = i * step + step / 2; const [tx, ty] = pt(mid, R * 0.56);
          const a = ANIMAL_PHOTOS[i % ANIMAL_PHOTOS.length]; const sz = 168;
          return (
            <g key={p.id}>
              <clipPath id={`wc-${i}`}><path d={`M${C},${C} L${x1},${y1} A${R},${R} 0 ${step > 180 ? 1 : 0} 1 ${x2},${y2} Z`} /></clipPath>
              <path d={`M${C},${C} L${x1},${y1} A${R},${R} 0 ${step > 180 ? 1 : 0} 1 ${x2},${y2} Z`} fill={SLICE_FILLS[sliceIdx(i, n)]} />
              {named && (() => { const w = p.label.split(' '); const big = w.length === 1 && p.label.length <= 4; const [lx, ly] = pt(mid, R * 0.64); return <text x={lx} y={ly} fill={SLICE_INK[sliceIdx(i, n)]} fontSize={big ? 34 : n > 8 ? 13 : 18} fontWeight={800} textAnchor="middle" transform={`rotate(${mid} ${lx} ${ly})`}>{big ? <tspan x={lx} dy="12">{p.label}</tspan> : (w.length === 2 ? w : [p.label]).map((x, k, all) => <tspan key={k} x={lx} dy={k ? '1.15em' : all.length > 1 ? '-0.2em' : '0.35em'}>{x}</tspan>)}</text>; })()}
              {!named && <g clipPath={`url(#wc-${i})`}>
                <image href={animalUrl(a.id)} x={tx - sz / 2} y={ty - sz / 2} width={sz} height={sz} preserveAspectRatio="xMidYMid slice" transform={`rotate(${mid} ${tx} ${ty})`} />
              </g>}
              <path d={`M${C},${C} L${x1},${y1} A${R},${R} 0 ${step > 180 ? 1 : 0} 1 ${x2},${y2} Z`} fill="none" stroke="#F4EEDF" strokeWidth="2.5" strokeLinejoin="round" />
            </g>
          );
        })}
        <circle cx={C} cy={C} r={R} fill="none" stroke="#0E1B5C" strokeWidth="1.5" />
        <circle cx={C} cy={C} r={29} fill="#0E1B5C" stroke="#F5B800" strokeWidth="2.5" />
        <circle cx={C} cy={C} r={23} fill="none" stroke="rgba(203,160,74,.35)" strokeWidth="1" />
        <text x={C} y={C + 1} fill="#FFE14D" fontSize="11" fontWeight={700} textAnchor="middle" dominantBaseline="middle" letterSpacing="1.6">SPIN</text>
      </svg>
    </div>
  );
}

export function SpinPage() {
  const [d, setD] = useState<any>(null);
  const [rotation, setRotation] = useState(0);
  const [spinning, setSpinning] = useState(false);
  const [result, setResult] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const load = () => get('/api/rewards/spin').then(setD).catch((e) => setErr(errMsg(e)));
  useEffect(() => { load(); return () => clearTimeout(timer.current); }, []);
  const st = d?.spin;
  const reduced = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const go = async () => {
    setErr(null); setResult(null); setSpinning(true);
    try {
      const r = await post('/api/rewards/spin');
      const i = st.prizes.findIndex((p: any) => p.id === r.spin.prizeId);
      const step = 360 / st.prizes.length;
      const target = 360 - (i * step + step / 2);
      setRotation((cur) => cur - (cur % 360) + 360 * (reduced ? 1 : 6) + target);
      timer.current = window.setTimeout(() => { setSpinning(false); setResult(r.spin); setD((x: any) => ({ ...x, spin: r.status })); load(); }, reduced ? 50 : 4300);
    } catch (e) { setErr(errMsg(e)); setSpinning(false); }
  };
  return (
    <RewardsShell title="Spin & win" icon={<IcGift />} lead={st?.progress && st.progress.every > 1 ? `Every ${st.progress.every} delivered orders give you a free spin.` : 'Every qualifying order gives you a free spin.'}>
      {!st ? (err ? <Alert>{err}</Alert> : <Loading />) : !st.enabled ? <div className="card-soft">Spin & win is switched off at the moment.</div> : (
        <>
          <div className="card spin-card">
            <Wheel prizes={st.prizes} rotation={rotation} spinning={spinning && !reduced} />
            {st.winPercent > 0 && <p className="tiny muted" style={{ textAlign: 'center', margin: '8px 0 0' }}>Chance to win: {st.winPercent}%. Data prizes are for MTN.</p>}
            <div className="spin-meta"><b>{st.available}</b> spin{st.available === 1 ? '' : 's'} available</div>
            {st.mode === 'per_order' && st.available <= 0 && st.progress && st.progress.need > 0 && <SpinProgress p={st.progress} minOrderMinor={st.minOrderMinor} />}
            <button className="btn btn-yellow btn-block btn-lg" disabled={spinning || st.available <= 0} onClick={go}>{spinning ? <><Spinner /> Spinning…</> : st.available > 0 ? 'Spin the wheel' : 'No spins right now'}</button>
            <p className="tiny muted" style={{ textAlign: 'center', margin: '10px 0 0' }}>{st.mode === 'per_order' ? `One spin for every ${st.progress?.every > 1 ? `${st.progress.every} delivered orders` : 'delivered order'} of ${ghs(st.minOrderMinor)} or more, up to ${st.maxPerDay} a day.` : `One free spin every day.`} Prizes are decided by our system, not by your phone.</p>
          </div>
          {err && <div style={{ marginTop: 12 }}><Alert>{err}</Alert></div>}
          {result && (
            <div className={`spin-result ${result.kind === 'none' ? 'is-none' : ''}`} role="status">
              <b>{result.kind === 'none' ? 'Not this time' : 'You won'}</b>
              <span>{result.kind === 'none' ? 'Better luck on your next spin.' : result.kind === 'wallet' ? `${ghs(result.walletMinor)} has been added to your wallet.` : `${result.label}. Use code ${result.code} at checkout within 30 days.`}</span>
              {result.code && <CopyButton text={result.code} label="Copy code" />}
            </div>
          )}
          {st.available <= 0 && st.mode === 'per_order' && <Link to="/data-bundles" className="btn btn-dark btn-block" style={{ marginTop: 12 }}>Buy a bundle to earn a spin</Link>}
          <h2 className="rw-h2">Your recent spins</h2>
          <div className="card" style={{ paddingTop: 4, paddingBottom: 4 }}>
            {d.recent.length === 0 ? <Empty icon={<IcGift />} title="No spins yet" /> : d.recent.map((s: any, i: number) => (
              <div key={s.id ?? i} className="list-row" style={s.claim ? { alignItems: 'flex-start' } : undefined}><div style={{ flex: 1, minWidth: 0 }}><b>{s.prize_label}</b><div className="tiny muted">{dateOnly(s.created_at)}{s.code ? ` · code ${s.code}` : ''}</div>{s.claim && <PrizeClaim prize={s.claim} url={`/api/rewards/spins/${s.id}/claim`} label={s.prize_label} />}</div>{s.prize_kind !== 'none' && <StatusPill status="success" label="Won" />}</div>
            ))}
          </div>
        </>
      )}
    </RewardsShell>
  );
}

// ---------- Claim a code (campaign codes shared on WhatsApp; typed, never shown) ----------
export function ClaimPage() {
  return (
    <RewardsShell title="Claim a code" icon={<GiftMark size={26} />} lead="Type the code we shared on WhatsApp with your phone number.">
      <div className="card claim-page-card"><ClaimForm compact /></div>
      <div className="claim-how">
        <div><b>1</b><span>We share a code on our WhatsApp channel, status or social media.</span></div>
        <div><b>2</b><span>Type it here with the number you buy bundles for.</span></div>
        <div><b>3</b><span>The reward comes off that number's next bundle, on any RICHIE’S DATA CENTER store.</span></div>
      </div>
    </RewardsShell>
  );
}

// ---------- Promo codes & claim ----------
export function ClaimCard({ compact = false }: { compact?: boolean }) {
  const [c, setC] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { get('/api/rewards/promos').then((r) => setC(r.claim)).catch(() => {}); }, []);
  if (!c || !c.enabled) return null;
  const value = c.reward.kind === 'percent' ? `${c.reward.value}% off` : `${ghs(Math.round(c.reward.value * 100))} off`;
  return (
    <div className={`card claim-card ${compact ? 'compact' : ''}`}>
      <div className="claim-top"><span className="claim-ic" aria-hidden="true">{c.unlocked ? <IcGift /> : <IcLock />}</span><div><b>Free promo: {value}</b><div className="small muted">{c.claimed ? 'Your code is ready.' : c.unlocked ? 'Unlocked. Claim your one-time code.' : `Complete ${c.required} delivered orders to unlock it.`}</div></div></div>
      {!c.claimed && <Progress label="Delivered orders" value={c.done} max={c.required} text={`${c.done} of ${c.required} orders done`} />}
      {c.claimed ? <div className="row between" style={{ marginTop: 6 }}><span className="promo-code">{c.claimed.code}</span>{c.claimed.used ? <StatusPill status="neutral" label="Used" /> : <CopyButton text={c.claimed.code} label="Copy code" />}</div>
        : <button className="btn btn-yellow btn-block" style={{ marginTop: 6 }} disabled={!c.unlocked || busy} onClick={async () => { setBusy(true); setErr(null); try { setC((await post('/api/rewards/claim')).claim); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); } }}>{busy ? <Spinner /> : c.unlocked ? 'Claim free promo' : 'Locked'}</button>}
      {err && <div className="small" style={{ color: 'var(--danger)', marginTop: 8 }}>{err}</div>}
    </div>
  );
}

export function PromosPage() {
  const [d, setD] = useState<any>(null);
  useEffect(() => { get('/api/rewards/promos').then(setD).catch(() => setD({ codes: [] })); }, []);
  return (
    <RewardsShell title="Promo codes" icon={<IcTag />} lead="Claim free promos and keep your codes in one place.">
      <ClaimCard />
      <h2 className="rw-h2">Your codes</h2>
      <div className="card" style={{ paddingTop: 4, paddingBottom: 4 }}>
        {!d ? <Loading /> : d.codes.length === 0 ? <Empty icon={<IcTag />} title="No codes yet">Codes you claim or win on the wheel appear here. Enter them at checkout.</Empty> : d.codes.map((p: any) => (
          <div key={p.code} className="list-row">
            <div style={{ flex: 1, minWidth: 0 }}><span className="promo-code">{p.code}</span><div className="tiny muted" style={{ marginTop: 4 }}>{p.kind === 'percent' ? (p.value >= 10000 ? 'Free bundle' : `${p.value / 100}% off`) : `${ghs(p.value)} off`}{p.expires_at ? ` · ends ${dateOnly(p.expires_at)}` : ''} · {p.source === 'spin' ? 'won on the wheel' : p.source === 'claim' ? 'claimed' : 'for you'}</div></div>
            {p.used >= (p.max_uses ?? Infinity) ? <StatusPill status="neutral" label="Used" /> : <CopyButton text={p.code} label="Copy" />}
          </div>
        ))}
      </div>
      <p className="tiny muted" style={{ marginTop: 12 }}>One promo code per order. Store codes from an agent and RICHIE’S DATA CENTER codes cannot be combined.</p>
    </RewardsShell>
  );
}

// ---------- Customer leaderboard ----------
const LB_TABS: [string, string][] = [['top', 'Top buyers'], ['improved', 'Most improved'], ['both', 'Both']];
function agoText(d: string) {
  const s = Math.max(0, Math.round((Date.now() - new Date(d).getTime()) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60); if (m < 60) return `${m} minute${m === 1 ? '' : 's'} ago`;
  const h = Math.round(m / 60); return `${h} hour${h === 1 ? '' : 's'} ago`;
}
export function CustomerLeaderboardPage() {
  const [mode, setMode] = useState('top');
  const [d, setD] = useState<any>(null);
  useEffect(() => { setD(null); get(`/api/rewards/leaderboard?mode=${mode}`).then(setD).catch(() => setD({ enabled: false })); }, [mode]);
  const fmtDay = (x: string) => new Date(x).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
  const val = (t: any) => (d.metric === 'gb' ? dataSize(t.dataMb) || '0GB' : ghs(t.amountMinor));
  const gain = (t: any) => { const g = d.metric === 'gb' ? t.gainMb : t.gainMinor; if (!g) return 'no change'; return d.metric === 'gb' ? `${g > 0 ? '+' : '−'}${dataSize(Math.abs(g))}` : `${g > 0 ? '+' : '−'}${ghs(Math.abs(g))}`; };
  return (
    <RewardsShell title="Leaderboard" icon={<IcTrophy />} lead="This week's top buyers, Sunday to Saturday.">
      <div className="lb-tabs seg" role="tablist" aria-label="Leaderboard">
        {LB_TABS.map(([k, l]) => <button key={k} role="tab" aria-selected={mode === k} className={mode === k ? 'active' : ''} onClick={() => setMode(k)}>{l}</button>)}
      </div>
      {!d ? <Loading /> : !d.enabled ? <div className="card-soft">The leaderboard is switched off at the moment.</div> : (
        <>
          <div className="lb-meta">
            <span><b>{fmtDay(d.weekStart)} to {fmtDay(d.weekEnd)}</b></span>
            <span className="muted">Updated {agoText(d.generatedAt)}</span>
            {d.minQualifyMinor > 0 && <span className="lb-rule">Minimum {ghs(d.minQualifyMinor)} this week to qualify</span>}
          </div>
          <p className="tiny muted" style={{ margin: '0 0 12px' }}>{mode === 'top' ? 'Ranked by what each buyer received this week.' : mode === 'improved' ? 'Ranked by the biggest increase on last week.' : 'Ranked by this week plus the increase on last week.'}</p>
          {d.rewardNote && <div className="your-rank lb-reward"><IcGift /><span>{d.rewardNote}</span></div>}
          {d.you && (
            <div className="lb-you">
              <span className="lb-you-rank">{d.you.rank ? `#${d.you.rank}` : '—'}</span>
              <div><b>{d.you.rank ? 'Your rank this week' : d.you.qualifies === false && d.you.needMinor > 0 ? `Spend ${ghs(d.you.needMinor)} more this week to qualify` : mode === 'top' ? 'Not on the board yet this week' : 'No increase on last week yet'}</b>
                <span className="small muted">{val(d.you)} this week{mode !== 'top' && d.you.gainMinor !== undefined ? ` · ${gain(d.you)}${gain(d.you) === 'no change' ? '' : ' on last week'}` : ''}</span></div>
            </div>
          )}
          <div className="card lb" style={{ paddingTop: 4, paddingBottom: 4 }}>
            {d.top.length === 0 ? <Empty icon={<IcTrophy />} title="No one on the board yet this week" /> : d.top.map((t: any) => (
              <div key={`${t.rank}-${t.name}-${t.phone}`} className={`lb-row ${t.isYou ? 'is-you' : ''}`}>
                <span className={`lb-rank r${t.rank}`}>{t.rank}</span>
                <span className="lb-name">{t.name}<span className="tiny muted" style={{ marginLeft: 6, fontWeight: 600 }}>{t.phone}</span>{t.isYou && <em>You</em>}</span>
                <span className="lb-val"><b>{mode === 'improved' ? gain(t) : val(t)}</b><span className="tiny muted">{mode === 'top' ? `${t.orders} order${t.orders === 1 ? '' : 's'}` : mode === 'improved' ? `${val(t)} this week` : `${gain(t)} on last week`}</span></span>
              </div>
            ))}
          </div>
          <p className="tiny muted" style={{ marginTop: 12 }}>Names and numbers are shortened for privacy. Agents have their own leaderboard in the agent portal.</p>
        </>
      )}
    </RewardsShell>
  );
}

// ---------- Invite links (/i/TOKEN) ----------
export function InviteLanding({ token }: { token: string }) {
  const { search } = useLocation();
  useEffect(() => {
    safeStorage().set('dd_invite', token.toUpperCase());
    const store = search.get('store');
    navigate(store ? `/store/${encodeURIComponent(store)}` : '/data-bundles', { replace: true });
  }, [token, search]);
  return <SiteLayout><Loading text="Opening your friend's invite…" /></SiteLayout>;
}

/** A small friendly picture for the invite card: two friends, a gift and a coin. */
function InviteArt() {
  return (
    <svg viewBox="0 0 320 150" className="invite-art" role="img" aria-label="Two friends sharing a gift">
      <defs>
        <linearGradient id="ia-bg" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stopColor="#1C3B8C" /><stop offset="1" stopColor="#142878" /></linearGradient>
        <radialGradient id="ia-glow" cx=".5" cy=".4" r=".6"><stop offset="0" stopColor="#FFE14D" stopOpacity=".55" /><stop offset="1" stopColor="#FFE14D" stopOpacity="0" /></radialGradient>
      </defs>
      <rect width="320" height="150" rx="16" fill="url(#ia-bg)" />
      <circle cx="160" cy="70" r="70" fill="url(#ia-glow)" />
      <g fill="#F5B800"><circle cx="38" cy="28" r="4" /><circle cx="286" cy="38" r="3" /><circle cx="262" cy="118" r="4" /><circle cx="52" cy="112" r="3" /></g>
      <g transform="translate(70 40)"><circle cx="26" cy="22" r="16" fill="#FFD9B0" /><path d="M6 78c0-20 9-32 20-32s20 12 20 32z" fill="#F5B800" /><path d="M10 18c2-12 12-16 18-14 8 2 12 10 10 16-6-6-18-8-28-2z" fill="#3b2415" /></g>
      <g transform="translate(204 40)"><circle cx="26" cy="22" r="16" fill="#C98B5B" /><path d="M6 78c0-20 9-32 20-32s20 12 20 32z" fill="#fff" /><path d="M10 20c0-12 8-18 17-18s15 6 15 16c-6-6-20-8-32 2z" fill="#1d1208" /></g>
      <g transform="translate(130 52)"><rect x="0" y="22" width="60" height="42" rx="6" fill="#F5B800" /><rect x="0" y="22" width="60" height="12" rx="4" fill="#FFE14D" /><rect x="26" y="22" width="8" height="42" fill="#d99a00" /><path d="M30 22c-14-18-28-8-18 0zM30 22c14-18 28-8 18 0z" fill="#fff" stroke="#d99a00" strokeWidth="2" /></g>
      <g transform="translate(238 18)"><circle r="18" fill="#FFE14D" stroke="#d99a00" strokeWidth="3" /><text y="6" textAnchor="middle" fontSize="16" fontWeight="800" fill="#7a5600" fontFamily="system-ui, sans-serif">GH₵</text></g>
    </svg>
  );
}

/** After a paid order: share an invite link and earn a discount when a first-time buyer uses it. */
export function InviteCard({ reference, token }: { reference: string; token?: string }) {
  const [inv, setInv] = useState<{ link: string; amountMinor: number; paidByStore?: boolean } | null>(null);
  useEffect(() => { get(`/api/orders/${encodeURIComponent(reference)}/invite${token ? `?t=${encodeURIComponent(token)}` : ''}`).then((r) => setInv(r.invite)).catch(() => {}); }, [reference, token]);
  const text = useMemo(() => (inv ? `I buy my data here. It's quick and cheap. Try it with my link: ${inv.link}` : ''), [inv]);
  if (!inv) return null;
  return (
    <div className="card invite-card" style={{ padding: 0, overflow: 'hidden' }}>
      <InviteArt />
      <div style={{ padding: 16 }}>
        <b style={{ fontSize: '1.1rem' }}>Invite a friend, get {inv.paidByStore ? 'up to ' : ''}{ghs(inv.amountMinor)} off</b>
        <div className="small muted" style={{ marginTop: 4 }}>When your friend buys data for the first time with your link, your next order is cheaper by {inv.paidByStore ? 'up to ' : ''}{ghs(inv.amountMinor)}. The discount is applied for you automatically.</div>
        <div className="row" style={{ marginTop: 12 }}>
          <a className="btn btn-whatsapp" style={{ flex: '1 1 auto' }} href={wa(text)} target="_blank" rel="noopener"><IcWhatsApp width={18} height={18} />Share on WhatsApp</a>
          <CopyButton text={inv.link} label="Copy link" />
        </div>
      </div>
    </div>
  );
}


/**
 * "Spin and see your luck" on the order page after payment. Works for guests: the spin belongs to the order and
 * needs the receipt link's token (or the logged-in buyer). One spin per order; the prize is decided on the server.
 */
export function OrderSpinCard({ reference, token }: { reference: string; token?: string }) {
  const qs = token ? `?t=${encodeURIComponent(token)}` : '';
  const [st, setSt] = useState<any>(null);
  const [rotation, setRotation] = useState(0);
  const [spinning, setSpinning] = useState(false);
  const [result, setResult] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    get(`/api/orders/${encodeURIComponent(reference)}/spin${qs}`).then((r) => { setSt(r.spin); if (r.spin.state === 'spun') setResult(r.spin.result); }).catch(() => setSt(null));
    return () => clearTimeout(timer.current);
  }, [reference, qs]);
  if (!st) return null;
  // Tell the customer why there is no spin on this order (minimum, daily limit, store off) instead of hiding the card.
  if (st.state === 'unavailable' && !result) {
    const text = st.reason === 'below_minimum' ? `Spin & win: spend ${ghs(st.minOrderMinor)} or more on one order to earn a free spin.` : ['daily_limit', 'store_off', 'agent_buyer', 'off', 'bulk'].includes(st.reason) && st.reasonText ? `Spin & win: ${st.reasonText}` : null;
    return text ? <div className="card-soft tiny" id="spin" style={{ textAlign: 'center' }}>{text}</div> : null;
  }
  const reduced = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const land = (prizeId: string) => {
    const i = Math.max(0, st.prizes.findIndex((p: any) => p.id === prizeId));
    const step = 360 / st.prizes.length;
    return 360 - (i * step + step / 2);
  };
  const go = async () => {
    setErr(null); setSpinning(true);
    try {
      const r = await post(`/api/orders/${encodeURIComponent(reference)}/spin${qs}`);
      setRotation((cur) => cur - (cur % 360) + 360 * (reduced ? 1 : 6) + land(r.result.prizeId));
      timer.current = window.setTimeout(() => { setSpinning(false); setResult(r.result); }, reduced ? 50 : 4300);
    } catch (e) { setErr(errMsg(e)); setSpinning(false); }
  };
  const until = (d: string | null) => (d ? dateOnly(d) : '');
  if (st.state === 'progress' && !result) {
    return (
      <div className="card ospin is-progress" id="spin">
        <div className="ospin-head">
          <span className="ospin-ic"><IcGift /></span>
          <div><h2>Spin & win</h2><p>This order counts toward your next free spin.</p></div>
        </div>
        <SpinProgress p={st.progress} minOrderMinor={st.minOrderMinor} />
        <Link to="/data-bundles" className="btn btn-light btn-block" style={{ marginTop: 12 }}>Buy another bundle</Link>
      </div>
    );
  }
  const share = result?.code && !result.claim ? `I won ${result.label} on RICHIE’S DATA CENTER. My code: ${result.code}` : '';
  return (
    <div className="card ospin" id="spin">
      <div className="ospin-head">
        <span className="ospin-ic"><IcGift /></span>
        <div><h2>Spin and see your luck</h2><p>{result ? 'Your spin for this order' : 'Your payment is confirmed. This order comes with one free spin.'}</p></div>
      </div>
      {!result && (
        <>
          <Wheel prizes={st.prizes} rotation={rotation} spinning={spinning && !reduced} />
          <button className="btn btn-yellow btn-block btn-lg" disabled={spinning} onClick={go}>{spinning ? <><Spinner /> Spinning…</> : 'Spin the wheel'}</button>
          <p className="tiny muted" style={{ textAlign: 'center', margin: '10px 0 0' }}>One spin per order. {st.winPercent ? `Chance to win: ${st.winPercent}%. ` : ''}The prize is decided by our system, not by your phone. Data prizes are for MTN.</p>
        </>
      )}
      {err && <div style={{ marginTop: 12 }}><Alert>{err}</Alert></div>}
      {result && (
        <div className={`spin-result ospin-result ${result.kind === 'none' ? 'is-none' : ''}`} role="status">
          <b>{result.kind === 'none' ? 'Not this time' : result.kind === 'wallet' && result.guest ? `You won ${ghs(result.creditMinor)} off your next bundle` : `You won: ${result.label}`}</b>
          {result.kind === 'none' && <span>Better luck on your next order. Every qualifying order comes with a spin.</span>}
          {result.kind === 'wallet' && (result.guest
            ? <span>{ghs(result.creditMinor)} comes off your next bundle for {result.phone}, automatically, on RICHIE’S DATA CENTER and every RICHIE’S DATA CENTER store{result.creditExpiresAt ? `, until ${until(result.creditExpiresAt)}` : ''}.{result.creditStatus === 'used' ? ' Already used.' : result.creditStatus === 'void' ? ' This prize was cancelled because the order was refunded.' : ''}</span>
            : <span>{ghs(result.creditMinor)} has been added to your wallet.</span>)}
          {result.claim && <PrizeClaim prize={result.claim} url={`/api/orders/${encodeURIComponent(reference)}/spin/claim${qs}`} label={result.label} />}
          {result.code && !result.claim && (
            <>
              <span>{result.kind === 'free_bundle' ? 'Use this code at checkout to get the bundle free' : 'Use this code at checkout'}{result.phone ? ` with ${result.phone}` : ''}{result.codeExpiresAt ? `, until ${until(result.codeExpiresAt)}` : ''}. It works once.</span>
              <div className="ospin-code"><span className="mono">{result.code}</span><CopyButton text={result.code} label="Copy" /><a className="btn btn-whatsapp btn-sm" href={wa(share)} target="_blank" rel="noopener noreferrer"><IcWhatsApp width={16} height={16} />Share</a></div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** Shown after a successful payment: a few-second looping explainer of Refer & earn, with the button to start. */
export function ReferHowCard() {
  const { config } = useApp();
  const [i, setI] = useState(0);
  useEffect(() => { const t = window.setInterval(() => setI((x) => (x + 1) % 3), 2400); return () => clearInterval(t); }, []);
  const steps = [
    { n: '1', t: 'Share your link', d: 'Send your invite link to a friend on WhatsApp.' },
    { n: '2', t: 'They buy data', d: 'Your friend buys their first bundle with your link.' },
    { n: '3', t: 'You both win', d: 'You each get money off your next bundle.' },
  ];
  return (
    <div className="card how-card">
      <div className="eyebrow">Refer &amp; earn</div>
      <div className="how-stage" aria-live="off">
        {steps.map((st, k) => <div key={st.n} className={`how-frame ${k === i ? 'on' : ''}`}><span className="how-big">{st.n}</span><b>{st.t}</b><span>{st.d}</span></div>)}
      </div>
      <div className="how-dots" aria-hidden="true">{steps.map((st, k) => <i key={st.n} className={k === i ? 'on' : ''} />)}</div>
      <Link to="/rewards/refer" className="btn btn-yellow btn-block" style={{ marginTop: 10 }}>Refer &amp; earn</Link>
      {config?.spinOn !== false && <Link to="/rewards/spin" className="btn btn-light btn-block" style={{ marginTop: 8 }}>Spin &amp; win</Link>}
    </div>
  );
}
