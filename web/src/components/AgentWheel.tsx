// The reward wheel for agents and sub agents: the admin's settings, and the card on the agent's dashboard.
import { useEffect, useRef, useState } from 'react';
import { get, post, put } from '../lib/api';
import { dateOnly, ghs } from '../lib/format';
import { Alert, Field, Loading, MoneyInput, Select, Spinner, errMsg } from './ui';
import { PrizeClaim } from './PrizeClaim';
import { Wheel } from '../pages/rewards';

const WHO: Record<string, string> = { both: 'Agents and sub agents', agents: 'Agents only', sub_agents: 'Sub agents only' };
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

export function AgentWheelAdmin() {
  const [d, setD] = useState<any>(null); const [v, setV] = useState<any>(null);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null); const [ok, setOk] = useState('');
  const take = (r: any) => { setD(r); setV(r.settings); };
  useEffect(() => { get('/api/admin/agent-wheel').then(take).catch((e) => setErr(errMsg(e))); }, []);
  if (!d || !v) return err ? <Alert>{err}</Alert> : <Loading />;
  const set = (p: object) => { setV({ ...v, ...p }); setOk(''); };
  const live = d.settings; const cost = d.prizeCostMinor[v.prize_gb];
  const save = async (enabled: boolean) => {
    setBusy(true); setErr(null); setOk('');
    try { take(await put('/api/admin/agent-wheel', { enabled, who: v.who, orders: v.orders, spins: v.spins, win_percent: v.win_percent, prize_gb: v.prize_gb, weekly_budget_minor: v.weekly_budget_minor })); setOk(enabled ? 'Saved. The agents’ wheel is on.' : 'The agents’ wheel is off. Prizes already won can still be claimed.'); }
    catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  const recount = live.enabled && (live.orders !== v.orders || live.spins !== v.spins);
  return (
    <section className="card" style={{ marginBottom: 12 }}>
      <div className="row" style={{ justifyContent: 'space-between', gap: 10 }}><h2 style={{ margin: 0 }}>Agents’ wheel</h2><span className={`pill ${live.enabled ? 'pill-success' : 'pill-neutral'}`}>{live.enabled ? 'On' : 'Off'}</span></div>
      <p className="small muted" style={{ margin: '6px 0 12px' }}>Agents and sub agents earn spins on their dashboard when orders on their store are delivered. You pay for the prizes that are won.</p>
      <div className="grid-2">
        <Field label="Who can win"><Select value={v.who} onChange={(e) => set({ who: e.target.value })}>{Object.entries(WHO).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
        <Field label="Delivered orders needed"><Select value={v.orders} onChange={(e) => set({ orders: Number(e.target.value) })}>{range(3, 8).map((n) => <option key={n} value={n}>{n} orders</option>)}</Select></Field>
        <Field label="Spins they get"><Select value={v.spins} onChange={(e) => set({ spins: Number(e.target.value) })}><option value={1}>1 spin</option><option value={2}>2 spins</option></Select></Field>
        <Field label="Chance to win"><Select value={v.win_percent} onChange={(e) => set({ win_percent: Number(e.target.value) })}>{range(5, 20).map((n) => <option key={n} value={n}>{n}%</option>)}</Select></Field>
        <Field label="Prize"><Select value={v.prize_gb} onChange={(e) => set({ prize_gb: Number(e.target.value) })}>{[1, 2].map((n) => <option key={n} value={n}>MTN {n}GB{d.prizeCostMinor[n] ? ` (${ghs(d.prizeCostMinor[n])})` : ' (not on sale)'}</option>)}</Select></Field>
        <Field label="Budget for each week (GHS)" hint="Starts again every Monday"><MoneyInput inputMode="decimal" minor={v.weekly_budget_minor} onMinor={(m) => set({ weekly_budget_minor: m })} /></Field>
      </div>
      {cost === null ? <Alert kind="warn">MTN {v.prize_gb}GB is not on sale now, so nobody can win it.</Alert> : cost > (v.weekly_budget_minor || 0) ? <Alert kind="warn">The budget is less than one prize ({ghs(cost)}), so nobody can win.</Alert>
        : <p className="small" style={{ margin: '4px 0 12px' }}>For every {v.orders} delivered orders you pay about <b>{ghs(Math.round(cost * v.spins * v.win_percent / 100))}</b> on average. It never goes above {ghs(v.weekly_budget_minor)} in a week.</p>}
      {recount && <p className="small muted" style={{ margin: '0 0 12px' }}>Changing the orders or the spins starts everybody’s count again from now.</p>}
      {err && <div style={{ marginBottom: 10 }}><Alert>{err}</Alert></div>}{ok && <div style={{ marginBottom: 10 }}><Alert kind="success">{ok}</Alert></div>}
      <div className="row" style={{ gap: 8 }}><button type="button" className="btn btn-dark" disabled={busy || !v.weekly_budget_minor} onClick={() => save(true)}>{busy ? <Spinner /> : live.enabled ? 'Save changes' : 'Switch it on'}</button>{live.enabled && <button type="button" className="btn btn-light" disabled={busy} onClick={() => save(false)}>Switch it off</button>}</div>
      {(live.enabled || d.week.spins > 0) && <p className="small muted" style={{ margin: '12px 0 0' }}>This week: {d.week.spins} spin{d.week.spins === 1 ? '' : 's'}, {d.week.wins} won, {ghs(d.week.spentMinor)} used of {ghs(live.weekly_budget_minor)}. See the names in Rewards &amp; promos, Spin log.</p>}
    </section>
  );
}

const SLICES = range(0, 7).map((i) => ({ id: i % 2 ? 'none' : 'win', label: '' }));
export function AgentRewardWheel() {
  const [w, setW] = useState<any>(null); const [rot, setRot] = useState(0); const [spinning, setSpinning] = useState(false);
  const [res, setRes] = useState<any>(null); const [err, setErr] = useState<string | null>(null); const timer = useRef<number | undefined>(undefined);
  useEffect(() => { get('/api/agent/reward-wheel').then((r) => setW(r.wheel)).catch(() => {}); return () => clearTimeout(timer.current); }, []);
  if (!w) return null;
  const reduced = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const go = async () => {
    setErr(null); setRes(null); setSpinning(true);
    try {
      const r = await post('/api/agent/reward-wheel/spin'); const i = r.result.won ? 2 : 3;
      setRot((c) => c - (c % 360) + 360 * (reduced ? 1 : 6) + 360 - (i * 45 + 22.5));
      timer.current = window.setTimeout(() => { setSpinning(false); setRes(r.result); setW(r.wheel); }, reduced ? 50 : 4300);
    } catch (e) { setErr(errMsg(e)); setSpinning(false); }
  };
  const wins = w.recent.filter((x: any) => x.won && x.id !== res?.id);
  return (
    <section className="card agw" aria-label="Reward wheel">
      <h2>Your reward wheel</h2>
      {w.on && <>
        <p className="small muted" style={{ margin: '4px 0 12px' }}>Every {w.orders} delivered orders on your store give you {w.spins === 1 ? 'a spin' : `${w.spins} spins`}. You can win {w.prize}. Chance to win: {w.winPercent}%.</p>
        {(w.available > 0 || spinning || res) && <Wheel prizes={SLICES} rotation={rot} spinning={spinning && !reduced} />}
        {res && <div className={`spin-result ${res.won ? '' : 'is-none'}`} role="status"><b>{res.won ? `You won ${res.label}` : 'Not this time'}</b>{res.won ? <PrizeClaim key={res.id} prize={res.claim} url={`/api/rewards/spins/${res.id}/claim`} label={res.label} /> : <span>{w.available > 0 ? 'You can try again.' : `Sell ${w.need} more order${w.need === 1 ? '' : 's'} for your next spin.`}</span>}</div>}
        {w.available > 0 ? (w.open ? <button type="button" className="btn btn-yellow btn-block btn-lg" disabled={spinning} onClick={go}>{spinning ? <><Spinner /> Spinning…</> : `Spin (${w.available} left)`}</button>
          : <p className="small" style={{ margin: 0 }}>This week’s prizes are finished. Your {w.available} spin{w.available === 1 ? ' is' : 's are'} kept for you. New prizes come on Monday.</p>)
          : !spinning && <div><div className="agw-bar" role="img" aria-label={`${w.have} of ${w.orders} orders`}><i style={{ width: `${(w.have / w.orders) * 100}%` }} /></div><p className="small" style={{ margin: '8px 0 0' }}><b>{w.have} of {w.orders}</b> delivered orders. {w.need} more for your next spin.</p></div>}
      </>}
      {err && <div style={{ marginTop: 10 }}><Alert>{err}</Alert></div>}
      {wins.map((x: any) => <div key={x.id} className="agw-win"><b>You won {x.label}</b> <span className="tiny muted">{dateOnly(x.at)}</span>{x.claim && <PrizeClaim prize={x.claim} url={`/api/rewards/spins/${x.id}/claim`} label={x.label} />}</div>)}
    </section>
  );
}
