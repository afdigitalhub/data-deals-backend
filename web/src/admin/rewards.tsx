import { useEffect, useState, type ReactNode } from 'react';
import { post, put } from '../lib/api';
import { useApp } from '../lib/app-state';
import { cedisToMinor, dateTime, ghs, minorToCedis } from '../lib/format';
import { usePageTitle } from '../lib/router';
import { Alert, Field, Input, Loading, Modal, Select, Spinner, StatusPill, Textarea, errMsg, MoneyInput } from '../components/ui';
import { Panel, useLoad } from './common';
import { ReasonAction } from './orders';

type Tab = 'settings' | 'referrals' | 'promos' | 'spins' | 'invites';

const cap = (x: string) => (x ? x[0].toUpperCase() + x.slice(1) : x);

export function RewardsAdminPage() {
  usePageTitle('Rewards');
  const [tab, setTab] = useState<Tab>('settings');
  return (
    <>
      <div className="admin-head"><h1>Rewards</h1></div>
      <div className="seg" style={{ marginBottom: 14 }}>{([['settings', 'Settings'], ['referrals', 'Referrals'], ['promos', 'Promo codes'], ['spins', 'Spin log'], ['invites', 'Invite rewards']] as const).map(([v, l]) => <button key={v} className={tab === v ? 'active' : ''} onClick={() => setTab(v)}>{l}</button>)}</div>
      {tab === 'settings' && <RewardSettings />}
      {tab === 'referrals' && <Referrals />}
      {tab === 'promos' && <Promos />}
      {tab === 'spins' && <Spins />}
      {tab === 'invites' && <Invites />}
    </>
  );
}

function Toggle({ on, set, label }: { on: boolean; set: (v: boolean) => void; label: string }) {
  return (
    <label className="switch-row" style={{ marginBottom: 12 }}>
      <span className="switch-label">{label}</span>
      <span className={`switch ${on ? 'on' : ''}`}><input type="checkbox" role="switch" checked={on} onChange={(e) => set(e.target.checked)} /><span className="switch-track" aria-hidden="true"><span className="switch-knob" /></span><span className="switch-state" aria-hidden="true">{on ? 'On' : 'Off'}</span></span>
    </label>
  );
}
const pct = (bps: number) => String(bps / 100);
const toBps = (v: string) => Math.round(Number(v) * 100) || 0;
const int = (v: string) => Number(v.replace(/\D/g, '')) || 0;

function RewardSettings() {
  const { user } = useApp();
  const canEdit = !!user?.permissions.includes('settings.manage');
  const { data, reload } = useLoad<any>('/api/admin/settings');
  const [minText, setMinText] = useState<string | null>(null);
  const [v, setV] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (data?.settings?.rewards) setV(JSON.parse(JSON.stringify(data.settings.rewards))); }, [data]);
  if (!v) return <Loading />;
  const set = (k: string, patch: any) => { setV({ ...v, [k]: { ...v[k], ...patch } }); setMsg(null); };
  const r = v.referral; const sp = v.spin;
  const totalWeight = sp.prizes.reduce((a: number, p: any) => a + (Number(p.weight) || 0), 0);
  const save = async () => { setBusy(true); setErr(null); try { await put('/api/admin/settings/rewards', v); setMsg('Rewards settings saved.'); reload(); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); } };
  const Box = ({ title, children }: { title: string; children: ReactNode }) => <Panel title={title}>{children}</Panel>;
  return (
    <fieldset disabled={!canEdit} style={{ border: 0, padding: 0, margin: 0 }}>
      {Box({ title: 'Refer & earn', children: <>
        <Toggle on={r.enabled} set={(x) => set('referral', { enabled: x })} label="Refer & earn is on" />
        <div className="grid-3">
          <Field label="Commission (%)" hint="Of what verified referrals buy"><Input inputMode="decimal" value={pct(r.commission_bps)} onChange={(e) => set('referral', { commission_bps: toBps(e.target.value) })} /></Field>
          <Field label="For how many days" hint="From the referral's first purchase"><Input inputMode="numeric" value={String(r.commission_days)} onChange={(e) => set('referral', { commission_days: int(e.target.value) })} /></Field>
          <Field label="Cheaper prices: discount (%)"><Input inputMode="decimal" value={pct(r.discount_bps)} onChange={(e) => set('referral', { discount_bps: toBps(e.target.value) })} /></Field>
          <Field label="Cheaper prices: after how many referrals"><Input inputMode="numeric" value={String(r.discount_min_referrals)} onChange={(e) => set('referral', { discount_min_referrals: int(e.target.value) })} /></Field>
          <Field label="Free store: referral sales (GHS)"><MoneyInput inputMode="decimal" minor={r.free_store_total_minor} onMinor={(m) => set('referral', { free_store_total_minor: m })} /></Field>
          <Field label="Free store: from at least (people)"><Input inputMode="numeric" value={String(r.free_store_min_buyers)} onChange={(e) => set('referral', { free_store_min_buyers: int(e.target.value) })} /></Field>
        </div>
      </> })}
      {Box({ title: 'Prize for bringing a new customer', children: (() => {
        const jb = r.join_bonus ?? { enabled: false, kind: 'wallet', amount_minor: 100, discount_bps: 2000, network: 'MTN', data_mb: 1024, valid_days: 30, max_per_day: 10, when: 'join', min_order_minor: 0 };
        const upd = (patch: any) => set('referral', { join_bonus: { ...jb, ...patch } });
        const preset = jb.kind === 'wallet' ? (jb.amount_minor === 50 ? 'w50' : 'w100') : jb.kind === 'free_bundle' ? 'b1' : `p${Math.round(jb.discount_bps / 100)}`;
        const pick = (k: string) => {
          if (k === 'w100') upd({ kind: 'wallet', amount_minor: 100 });
          else if (k === 'w50') upd({ kind: 'wallet', amount_minor: 50 });
          else if (k === 'b1') upd({ kind: 'free_bundle', data_mb: 1024 });
          else upd({ kind: 'percent_off', discount_bps: Number(k.slice(1)) * 100 });
        };
        return <>
          <Toggle on={jb.enabled} set={(x) => upd({ enabled: x })} label="Give a prize to the person who shared the link" />
          <div className="grid-3">
            <Field label="Prize"><Select value={preset} onChange={(e) => pick(e.target.value)}>
              <option value="w100">GHS 1.00 in their wallet</option><option value="w50">GHS 0.50 in their wallet</option><option value="b1">1GB free data</option>
              <option value="p20">20% discount</option><option value="p25">25% discount</option><option value="p30">30% discount</option>
            </Select></Field>
            {jb.kind === 'free_bundle' && <Field label="Network for the free data"><Select value={jb.network} onChange={(e) => upd({ network: e.target.value })}><option value="MTN">MTN</option><option value="AT">AirtelTigo</option><option value="TELECEL">Telecel</option></Select></Field>}
            {jb.kind !== 'wallet' && <Field label="Code valid for (days)"><Input inputMode="numeric" value={String(jb.valid_days)} onChange={(e) => upd({ valid_days: int(e.target.value) || 1 })} /></Field>}
            <Field label="Give the prize" hint="After the first order is safer: nobody wins with fake sign-ups"><Select value={jb.when ?? 'join'} onChange={(e) => upd({ when: e.target.value })}><option value="first_order">When the friend's first order is delivered</option><option value="join">As soon as the friend signs up</option></Select></Field>
            {jb.when === 'first_order' && <Field label="The friend's order must be at least (GHS)" hint="0 means any order"><Input inputMode="decimal" value={minText ?? String((jb.min_order_minor ?? 0) / 100)} onChange={(e) => { setMinText(e.target.value); const m = Math.round(Number(e.target.value) * 100); if (Number.isFinite(m) && m >= 0) upd({ min_order_minor: m }); }} /></Field>}
            <Field label="Most prizes per person per day" hint="Stops fake sign-ups"><Input inputMode="numeric" value={String(jb.max_per_day)} onChange={(e) => upd({ max_per_day: int(e.target.value) || 1 })} /></Field>
          </div>
          <p className="muted small" style={{ marginBottom: 0 }}>Cash goes straight to the wallet. Free data and discounts come as a one-time code that the person gets in their notifications.</p>
        </>;
      })() })}
      {(() => {
        const pt = v.points ?? { enabled: false, per_cedi: 1, block_points: 100, block_minor: 50 };
        const ms = v.milestone ?? { enabled: false, every: 50, amount_minor: 500 };
        const back = pt.block_points > 0 ? (pt.per_cedi * pt.block_minor) / pt.block_points : 0;
        return Box({ title: 'Points and regular buyers', children: <>
          <Toggle on={pt.enabled} set={(x) => set('points', { ...pt, enabled: x })} label="Points are on" />
          <div className="grid-3">
            <Field label="Points for every GHS 1 spent"><Input inputMode="numeric" value={String(pt.per_cedi)} onChange={(e) => set('points', { ...pt, per_cedi: int(e.target.value) })} /></Field>
            <Field label="Points needed to change into money"><Input inputMode="numeric" value={String(pt.block_points)} onChange={(e) => set('points', { ...pt, block_points: int(e.target.value) })} /></Field>
            <Field label="Money they get (GHS)"><MoneyInput inputMode="decimal" minor={pt.block_minor} onMinor={(m) => set('points', { ...pt, block_minor: m })} /></Field>
          </div>
          <p className="small muted" style={{ margin: '-4px 0 14px' }}>This gives back GHS {back.toFixed(2)} for every GHS 100 a customer spends. Keep it below your profit.</p>
          <Toggle on={ms.enabled} set={(x) => set('milestone', { ...ms, enabled: x })} label="Reward after a number of orders is on" />
          <div className="grid-2">
            <Field label="Delivered orders needed"><Input inputMode="numeric" value={String(ms.every)} onChange={(e) => set('milestone', { ...ms, every: int(e.target.value) })} /></Field>
            <Field label="Reward to the wallet (GHS)"><MoneyInput inputMode="decimal" minor={ms.amount_minor} onMinor={(m) => set('milestone', { ...ms, amount_minor: m })} /></Field>
          </div>
          <p className="small muted" style={{ margin: 0 }}>Both are for customers with an account who buy on your main site. Agents and store sales do not count. A refunded order loses its points.</p>
        </> });
      })()}
      {Box({ title: 'Invite a friend', children: <>
        <Toggle on={v.invite.enabled} set={(x) => set('invite', { enabled: x })} label="Invite a friend is on" />
        <Field label="Credit for each first-time buyer (GHS)" hint="On an agent store the agent pays it from his profit on that sale. On the main site you pay it. Keep it small."><MoneyInput inputMode="decimal" minor={v.invite.amount_minor} onMinor={(m) => set('invite', { amount_minor: m })} /></Field>
        <Field label="Smallest order the credit can be used on (GHS)" hint="An order below this amount cannot use an invite credit, so small bundles like 1GB are safe. Put 0 for no limit."><MoneyInput inputMode="decimal" minor={v.invite.min_order_minor ?? 0} onMinor={(m) => set('invite', { min_order_minor: m })} /></Field>
      </> })}
      {Box({ title: 'Promo codes and the free promo', children: <>
        <label className="check" style={{ marginBottom: 12 }}><input type="checkbox" checked={v.promos.allow_stacking} onChange={(e) => set('promos', { allow_stacking: e.target.checked })} /><span>Allow an RICHIE’S DATA CENTER promo code and an agent store code on the same order</span></label>
        <Toggle on={v.claim_button?.enabled !== false} set={(x) => set('claim_button', { enabled: x })} label="Floating Claim code button is on" />
        <p className="small muted" style={{ margin: '-4px 0 14px' }}>Shows a gold Claim code button while a campaign code is open. Signed-in people only see it when they qualify or are 2 orders away. Make campaign codes in Promo codes.</p>
        <Toggle on={v.claim.enabled} set={(x) => set('claim', { enabled: x })} label="Claim free promo button is on" />
        <div className="grid-3">
          <Field label="Unlock after delivered orders"><Input inputMode="numeric" value={String(v.claim.min_delivered_orders)} onChange={(e) => set('claim', { min_delivered_orders: int(e.target.value) })} /></Field>
          <Field label="Reward type"><Select value={v.claim.kind} onChange={(e) => set('claim', { kind: e.target.value })}><option value="fixed">Amount off (GHS)</option><option value="percent">Percent off</option></Select></Field>
          <Field label={v.claim.kind === 'fixed' ? 'Amount off (GHS)' : 'Percent off'}><Input inputMode="decimal" value={v.claim.kind === 'fixed' ? minorToCedis(v.claim.value) : pct(v.claim.value)} onChange={(e) => set('claim', { value: v.claim.kind === 'fixed' ? cedisToMinor(e.target.value) || 0 : toBps(e.target.value) })} /></Field>
        </div>
      </> })}
      {Box({ title: 'Spin & win', children: <>
        <Toggle on={sp.enabled} set={(x) => set('spin', { enabled: x })} label="Spin & win is on" />
        <div className="grid-3">
          <Field label="Spins are earned"><Select value={sp.mode} onChange={(e) => set('spin', { mode: e.target.value })}><option value="per_order">By delivered orders</option><option value="per_day">One per day</option></Select></Field>
          {sp.mode === 'per_order' && <Field label="Customers: 1 spin every" hint={`${sp.customer_every ?? 1} delivered order${(sp.customer_every ?? 1) === 1 ? '' : 's'}. Guests are counted by phone number. 1 = every order`}><Input inputMode="numeric" value={String(sp.customer_every ?? 1)} onChange={(e) => set('spin', { customer_every: Math.max(1, int(e.target.value)) })} /></Field>}
          {sp.mode === 'per_order' && <Field label="Agents and resellers: 1 spin every" hint={`${sp.agent_every ?? 1} delivered store order${(sp.agent_every ?? 1) === 1 ? '' : 's'}`}><Input inputMode="numeric" value={String(sp.agent_every ?? 1)} onChange={(e) => set('spin', { agent_every: Math.max(1, int(e.target.value)) })} /></Field>}
          {sp.mode === 'per_order' && <Field label="Minimum order (GHS)" hint="Smaller orders do not count"><MoneyInput inputMode="decimal" minor={sp.min_order_minor} onMinor={(m) => set('spin', { min_order_minor: m })} /></Field>}
          <Field label="Most spins per day"><Input inputMode="numeric" value={String(sp.max_per_day)} onChange={(e) => set('spin', { max_per_day: int(e.target.value) })} /></Field>
          <Field label="Daily budget (GHS)" hint="After this, only Try again and percent-off prizes"><MoneyInput inputMode="decimal" minor={sp.daily_budget_minor} onMinor={(m) => set('spin', { daily_budget_minor: m })} /></Field>
          <Field label="Guest prizes last (days)" hint="Credits and codes won without an account"><Input inputMode="numeric" value={String(sp.guest_prize_days ?? 30)} onChange={(e) => set('spin', { guest_prize_days: int(e.target.value) })} /></Field>
        </div>
        <p className="small muted" style={{ margin: '0 0 10px' }}>Orders of the minimum or more count toward the next spin, for guests too, on the main site and on every agent and sub agent store. Until a spin is earned, the order page shows how many orders are left. Guests get a credit or a code tied to their phone instead of wallet money.</p>
        <Toggle on={!!sp.customers_only} set={(x) => set('spin', { customers_only: x })} label="Customers only (no cash, agents and sub agents never win)" />
        <p className="small muted" style={{ margin: '-4px 0 14px' }}>{sp.customers_only ? 'On: prizes are discounts and free data only. Customers of an agent or sub agent store win only from the spin budget that store owner bought, otherwise they see Try again. Agents and sub agents do not spin.' : 'Off: the older rules apply, including cash prizes.'}</p>
        <Toggle on={!!sp.charge_store} set={(x) => set('spin', { charge_store: x })} label="Charge store spin prizes to the store owner" />
        <p className="small muted" style={{ margin: '-4px 0 14px' }}>{sp.charge_store ? 'Cash prizes won on a store come out of that sale\'s profit for the store owner, never below zero. The platform pays the rest from the spin budget.' : 'Off: the platform pays every prize from the spin budget, also on stores.'}</p>
        <div className="prize-table">
          <div className="prize-row prize-head"><span>Prize</span><span>Type</span><span>Value</span><span>Odds</span><span /></div>
          {sp.prizes.map((p: any, i: number) => {
            const upd = (patch: any) => set('spin', { prizes: sp.prizes.map((x: any, j: number) => (j === i ? { ...x, ...patch } : x)) });
            return (
              <div key={i} className="prize-row">
                <input className="input" aria-label="Prize label" value={p.label} onChange={(e) => upd({ label: e.target.value })} />
                <select className="select" aria-label="Prize type" value={p.kind} onChange={(e) => upd({ kind: e.target.value })}><option value="wallet">Wallet credit</option><option value="percent_off">Percent off</option><option value="free_bundle">Free bundle</option><option value="none">Try again</option></select>
                {p.kind === 'wallet' ? <input className="input" aria-label="Amount GHS" inputMode="decimal" value={minorToCedis(p.value)} onChange={(e) => upd({ value: cedisToMinor(e.target.value) || 0 })} />
                  : p.kind === 'percent_off' ? <input className="input" aria-label="Percent" inputMode="decimal" value={pct(p.value)} onChange={(e) => upd({ value: toBps(e.target.value) })} />
                    : p.kind === 'free_bundle' ? <span className="small">{p.network || 'MTN'} {p.data_mb ? `${p.data_mb / 1024}GB` : '1GB'}</span> : <span className="small muted">None</span>}
                <span className="row" style={{ gap: 6, flexWrap: 'nowrap' }}><input className="input" style={{ width: 64 }} aria-label="Weight" inputMode="numeric" value={String(p.weight)} onChange={(e) => upd({ weight: int(e.target.value) })} /><span className="tiny muted nowrap">{totalWeight ? `${Math.round((p.weight / totalWeight) * 1000) / 10}% chance` : '—'}</span></span>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => set('spin', { prizes: sp.prizes.filter((_: any, j: number) => j !== i) })} aria-label={`Remove ${p.label}`}>Remove</button>
              </div>
            );
          })}
          <button type="button" className="btn btn-light btn-sm" onClick={() => set('spin', { prizes: [...sp.prizes, { id: `p${Date.now().toString(36).slice(-5)}`, label: 'GHS 0.50 wallet credit', kind: 'wallet', value: 50, weight: 10 }] })}>Add prize</button>
        </div>
      </> })}
      {Box({ title: 'Top buyers leaderboard', children: <>
        <Toggle on={v.leaderboard.enabled} set={(x) => set('leaderboard', { enabled: x })} label="Leaderboard is on" />
        <div className="grid-2">
          <Field label="Rank buyers by"><Select value={v.leaderboard.metric} onChange={(e) => set('leaderboard', { metric: e.target.value })}><option value="gb">Delivered data (GB)</option><option value="amount">Amount spent</option></Select></Field>
          <Field label="Weekly reward note (optional)" hint="Shown above the leaderboard"><Textarea value={v.leaderboard.reward_note || ''} maxLength={160} onChange={(e) => set('leaderboard', { reward_note: e.target.value || null })} style={{ minHeight: 48 }} /></Field>
          <Field label="Minimum spend this week to qualify (GHS)" hint="0 = anyone with a delivered order"><MoneyInput inputMode="decimal" minor={v.leaderboard.min_qualify_minor ?? 0} onMinor={(m) => set('leaderboard', { min_qualify_minor: m })} /></Field>
        </div>
      </> })}
      {Box({ title: 'Membership tiers', children: <>
        <p className="small muted" style={{ margin: '0 0 12px' }}>Each customer's tier on their profile card comes from what they spent on delivered orders in the last days below.</p>
        <div className="grid-3">
          <Field label="Counted over (days)"><Input inputMode="numeric" value={String(v.tiers?.window_days ?? 90)} onChange={(e) => set('tiers', { window_days: int(e.target.value) })} /></Field>
          <Field label="Silver from (GHS)"><MoneyInput inputMode="decimal" minor={v.tiers?.silver_minor ?? 20000} onMinor={(m) => set('tiers', { silver_minor: m })} /></Field>
          <Field label="Gold from (GHS)"><MoneyInput inputMode="decimal" minor={v.tiers?.gold_minor ?? 100000} onMinor={(m) => set('tiers', { gold_minor: m })} /></Field>
          <Field label="Platinum from (GHS)"><MoneyInput inputMode="decimal" minor={v.tiers?.platinum_minor ?? 300000} onMinor={(m) => set('tiers', { platinum_minor: m })} /></Field>
        </div>
      </> })}
      {msg && <div style={{ marginBottom: 10 }}><Alert kind="success">{msg}</Alert></div>}
      {err && <div style={{ marginBottom: 10 }}><Alert>{err}</Alert></div>}
      {canEdit && <div className="sticky-save"><button type="button" className="btn btn-dark btn-block" disabled={busy || JSON.stringify(v) === JSON.stringify(data.settings.rewards)} onClick={save}>{busy ? <Spinner /> : msg ? 'Saved ✓' : 'Save rewards settings'}</button></div>}
    </fieldset>
  );
}

function Referrals() {
  const [status, setStatus] = useState('');
  const { data, error, reload } = useLoad<any>(`/api/admin/rewards/referrals${status ? `?status=${status}` : ''}`);
  const [act, setAct] = useState<any>(null);
  return (
    <>
      <div className="toolbar"><select className="select" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Filter"><option value="">All referrals</option><option value="joined">Joined</option><option value="verified">Verified</option><option value="blocked">Blocked</option><option value="flagged">Flagged</option></select></div>
      {error && <Alert>{error}</Alert>}
      {!data ? <Loading /> : data.referrals.length === 0 ? <div className="panel empty">No referrals yet.</div> : (
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Referrer</th><th>Referred</th><th>Status</th><th className="num">Paid</th><th className="num">On hold</th><th>Joined</th><th /></tr></thead>
          <tbody>{data.referrals.map((r: any) => (
            <tr key={r.id}>
              <td><b>{r.referrer_name}</b><div className="tiny muted">{r.referrer_phone}</div></td>
              <td>{r.referred_name}<div className="tiny muted">{r.referred_phone}</div></td>
              <td><StatusPill status={r.status === 'verified' ? 'success' : r.status === 'blocked' ? 'rejected' : 'pending'} label={cap(r.status)} />{r.flagged && <div><StatusPill status="needs_review" label="Flagged" /></div>}{r.blocked_reason && <div className="tiny muted">{r.blocked_reason}</div>}</td>
              <td className="num">{ghs(r.paid_minor)}</td><td className="num">{ghs(r.held_minor)}</td>
              <td className="small nowrap">{dateTime(r.created_at)}</td>
              <td><button className="btn btn-light btn-sm" onClick={() => setAct(r)}>{r.flagged ? 'Unflag and pay' : 'Flag'}</button></td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {act && <ReasonAction title={act.flagged ? 'Unflag this referral' : 'Flag this referral for review'} label="Note (recorded permanently)" confirmLabel={act.flagged ? 'Unflag and pay held commission' : 'Flag and hold commission'} onClose={() => setAct(null)} run={(note) => post(`/api/admin/rewards/referrals/${act.id}/flag`, { flagged: !act.flagged, note })} onDone={() => { setAct(null); reload(); }} />}
    </>
  );
}

function Promos() {
  const { data, error, reload } = useLoad<any>('/api/admin/promos');
  const products = useLoad<any>('/api/admin/products');
  const [f, setF] = useState({ code: '', kind: 'percent', value: '', min_order: '', max_uses: '', max_per_customer: '1', expires: '', networks: [] as string[], min_delivered: '0', note: '',
    campaign: false, reward_kind: 'amount', audience: 'all', min_agent: '0', max_claims: '', reward_days: '30', product_id: '' });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [claimsFor, setClaimsFor] = useState<any>(null);
  const isPct = f.campaign ? f.reward_kind === 'percent' : f.kind === 'percent';
  const create = async () => {
    setBusy(true); setErr(null);
    try {
      const kind = f.campaign ? (f.reward_kind === 'percent' ? 'percent' : 'fixed') : f.kind;
      const value = f.campaign && f.reward_kind === 'bundle' ? 10000 : kind === 'percent' ? toBps(f.value) : cedisToMinor(f.value);
      await post('/api/admin/promos', { code: f.code, kind, value, min_order_minor: cedisToMinor(f.min_order || '0') || 0,
        max_uses: f.max_uses ? int(f.max_uses) : null, max_per_customer: f.max_per_customer ? int(f.max_per_customer) : null, expires_at: f.expires ? new Date(f.expires + 'T23:59:59Z').toISOString() : null,
        networks: f.networks.length ? f.networks : null, min_delivered_orders: int(f.min_delivered), note: f.note || null,
        ...(f.campaign ? { campaign: true, reward_kind: f.reward_kind, audience: f.audience, min_delivered_agent: int(f.min_agent), max_claims: f.max_claims ? int(f.max_claims) : null, reward_days: Math.max(1, int(f.reward_days)),
          product_ids: f.reward_kind === 'bundle' && f.product_id ? [Number(f.product_id)] : null } : {}) });
      setF({ ...f, code: '', value: '', note: '' }); reload();
    } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  const bundles = (products.data?.products || []).filter((p: any) => p.status === 'live' && p.kind === 'data');
  return (
    <>
      <Panel title="New promo code">
        <div className="seg" style={{ marginBottom: 14 }} role="group" aria-label="Code type">
          <button type="button" className={!f.campaign ? 'active' : ''} onClick={() => setF({ ...f, campaign: false })}>Typed at checkout</button>
          <button type="button" className={f.campaign ? 'active' : ''} onClick={() => setF({ ...f, campaign: true })}>Campaign code (claimed)</button>
        </div>
        {f.campaign && <p className="small muted" style={{ margin: '0 0 12px' }}>Share this code on WhatsApp or anywhere outside the site. People type it with their phone number in Claim a code. The code is never shown or copied on the site. The reward sits on that number and comes off its next bundle on any store.</p>}
        <div className="grid-3">
          <Field label="Code"><Input value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') })} placeholder={f.campaign ? 'e.g. XMAS' : 'e.g. WEEKEND10'} /></Field>
          {f.campaign ? <>
            <Field label="Reward"><Select value={f.reward_kind} onChange={(e) => setF({ ...f, reward_kind: e.target.value })}><option value="amount">Amount off next bundle</option><option value="percent">Percent off next bundle</option><option value="bundle">A free bundle</option></Select></Field>
            {f.reward_kind === 'bundle'
              ? <Field label="Free bundle"><Select value={f.product_id} onChange={(e) => setF({ ...f, product_id: e.target.value })}><option value="">Choose a bundle</option>{bundles.map((p: any) => <option key={p.id} value={p.id}>{p.network_code} {p.name} · {ghs(Number(p.price_minor) + Number(p.fee_minor || 0))}</option>)}</Select></Field>
              : <Field label={isPct ? 'Percent off' : 'Amount off (GHS)'}><Input inputMode="decimal" value={f.value} onChange={(e) => setF({ ...f, value: e.target.value })} /></Field>}
            <Field label="Who can claim"><Select value={f.audience} onChange={(e) => setF({ ...f, audience: e.target.value })}><option value="all">Customers and agents</option><option value="customers">Customers only</option><option value="agents">Agents and sub agents only</option></Select></Field>
            {f.audience !== 'agents' && <Field label="Customers need delivered orders" hint="0 = any number that has received a bundle"><Input inputMode="numeric" value={f.min_delivered} onChange={(e) => setF({ ...f, min_delivered: e.target.value })} /></Field>}
            {f.audience !== 'customers' && <Field label="Agents need delivered store orders"><Input inputMode="numeric" value={f.min_agent} onChange={(e) => setF({ ...f, min_agent: e.target.value })} /></Field>}
            <Field label="Total claims"><Input inputMode="numeric" value={f.max_claims} onChange={(e) => setF({ ...f, max_claims: e.target.value })} placeholder="No limit" /></Field>
            <Field label="Code expires"><Input type="date" value={f.expires} onChange={(e) => setF({ ...f, expires: e.target.value })} /></Field>
            <Field label="Reward lasts (days)" hint="After claiming"><Input inputMode="numeric" value={f.reward_days} onChange={(e) => setF({ ...f, reward_days: e.target.value })} /></Field>
          </> : <>
            <Field label="Discount"><div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}><select className="select" style={{ width: 110 }} value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="percent">%</option><option value="fixed">GHS</option></select><Input inputMode="decimal" value={f.value} onChange={(e) => setF({ ...f, value: e.target.value })} /></div></Field>
            <Field label="Minimum order (GHS)"><Input inputMode="decimal" value={f.min_order} onChange={(e) => setF({ ...f, min_order: e.target.value })} placeholder="None" /></Field>
            <Field label="Total uses"><Input inputMode="numeric" value={f.max_uses} onChange={(e) => setF({ ...f, max_uses: e.target.value })} placeholder="No limit" /></Field>
            <Field label="Uses per customer"><Input inputMode="numeric" value={f.max_per_customer} onChange={(e) => setF({ ...f, max_per_customer: e.target.value })} placeholder="No limit" /></Field>
            <Field label="Expires"><Input type="date" value={f.expires} onChange={(e) => setF({ ...f, expires: e.target.value })} /></Field>
            <Field label="Only for customers with delivered orders"><Input inputMode="numeric" value={f.min_delivered} onChange={(e) => setF({ ...f, min_delivered: e.target.value })} /></Field>
            <Field label="Networks"><div className="row" style={{ gap: 12 }}>{['MTN', 'AT', 'TELECEL'].map((n) => <label key={n} className="check"><input type="checkbox" checked={f.networks.includes(n)} onChange={(e) => setF({ ...f, networks: e.target.checked ? [...f.networks, n] : f.networks.filter((x) => x !== n) })} /><span>{n === 'AT' ? 'AirtelTigo' : n === 'TELECEL' ? 'Telecel' : n}</span></label>)}</div></Field>
          </>}
          <Field label="Note (for the team)"><Input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
        </div>
        {err && <div style={{ marginBottom: 10 }}><Alert>{err}</Alert></div>}
        <button className="btn btn-dark btn-sm" disabled={busy || !f.code || (f.campaign && f.reward_kind === 'bundle' ? !f.product_id : !f.value)} onClick={create}>{busy ? <Spinner /> : f.campaign ? 'Create campaign code' : 'Create promo code'}</button>
      </Panel>
      {error && <Alert>{error}</Alert>}
      {!data ? <Loading /> : (
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Code</th><th>Reward</th><th>Rules</th><th className="num">Used</th><th className="num">Given</th><th>Status</th><th /></tr></thead>
          <tbody>{data.promos.map((p: any) => (
            <tr key={p.id}>
              <td><span className="promo-code">{p.code}</span>{p.campaign && <span className="pill pill-dark" style={{ marginLeft: 6 }}>Campaign</span>}<div className="tiny muted">{p.source === 'admin' ? p.note || (p.campaign ? 'Claimed with a phone number' : 'Admin code') : p.source === 'claim' ? `Claimed by ${p.owner}` : `Spin prize for ${p.owner}`}</div></td>
              <td>{p.campaign && p.reward_kind === 'bundle' ? 'Free bundle' : p.kind === 'percent' ? `${p.value / 100}%` : ghs(p.value)}</td>
              <td className="small">{(p.campaign
                ? [p.audience === 'customers' ? 'Customers only' : p.audience === 'agents' ? 'Agents only' : null, p.audience !== 'agents' && `customers ${p.min_delivered_orders}+ orders`, p.audience !== 'customers' && `agents ${p.min_delivered_agent}+ store orders`, 'once per number', p.expires_at && `ends ${dateTime(p.expires_at)}`]
                : [p.min_order_minor > 0 && `min ${ghs(p.min_order_minor)}`, p.networks?.length && p.networks.join(', '), p.min_delivered_orders > 0 && `${p.min_delivered_orders}+ delivered orders`, p.max_per_customer && `${p.max_per_customer} per customer`, p.expires_at && `ends ${dateTime(p.expires_at)}`]).filter(Boolean).join(' · ') || 'None'}</td>
              <td className="num">{p.campaign ? <>{p.claims}{p.max_claims ? ` / ${p.max_claims}` : ''} claimed<div className="tiny muted">{p.claims_used} used</div></> : <>{p.uses}{p.max_uses ? ` / ${p.max_uses}` : ''}</>}</td>
              <td className="num">{ghs(p.given_minor)}</td>
              <td><StatusPill status={p.active ? 'active' : 'paused'} label={p.active ? 'On' : 'Off'} /></td>
              <td><div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>{p.campaign && <button className="btn btn-light btn-sm" onClick={() => setClaimsFor(p)}>Claims</button>}<button className="btn btn-light btn-sm" onClick={async () => { await post(`/api/admin/promos/${p.id}`, { active: !p.active }); reload(); }}>{p.active ? 'Turn off' : 'Turn on'}</button></div></td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {claimsFor && <ClaimsModal promo={claimsFor} onClose={() => setClaimsFor(null)} />}
    </>
  );
}

function ClaimsModal({ promo, onClose }: { promo: any; onClose: () => void }) {
  const { data } = useLoad<any>(`/api/admin/promos/${promo.id}/claims`);
  return (
    <Modal title={`Claims for ${promo.code}`} onClose={onClose}>
      {!data ? <Loading /> : data.claims.length === 0 ? <div className="empty small">No one has claimed this code yet.</div> : (
        <div className="table-wrap" style={{ maxHeight: '60vh' }}><table className="table">
          <thead><tr><th>Phone</th><th>Who</th><th>Claimed</th><th>Reward</th></tr></thead>
          <tbody>{data.claims.map((c: any) => (
            <tr key={c.id}>
              <td className="mono">{c.phone}</td>
              <td>{c.full_name || 'Guest'}<div className="tiny muted">{c.role === 'agent' ? 'Agent' : 'Customer'}</div></td>
              <td className="small nowrap">{dateTime(c.created_at)}</td>
              <td>{c.used ? <><StatusPill status="success" label="Used" /><div className="tiny muted mono">{c.used_on}</div></> : <StatusPill status={c.reward_status === 'available' ? 'pending' : 'neutral'} label={c.reward_status === 'available' ? 'Waiting' : cap(c.reward_status || 'void')} />}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
    </Modal>
  );
}

function Spins() {
  const { data } = useLoad<any>('/api/admin/rewards/spins');
  if (!data) return <Loading />;
  return (
    <>
      <div className="row" style={{ gap: 10, marginBottom: 12 }}>
        <div className="panel" style={{ margin: 0, flex: '1 1 160px' }}><div className="small muted">Spins today</div><div style={{ fontWeight: 800, fontSize: '1.3rem' }}>{data.today.spins}</div></div>
        <div className="panel" style={{ margin: 0, flex: '1 1 160px' }}><div className="small muted">Paid out today</div><div style={{ fontWeight: 800, fontSize: '1.3rem' }}>{ghs(data.today.spent)}</div></div>
      </div>
      <div className="table-wrap"><table className="table"><thead><tr><th>When</th><th>Buyer</th><th>Order</th><th>Prize</th><th className="num">Platform</th><th className="num">Store owner</th><th /></tr></thead>
        <tbody>{data.spins.map((s: any) => <tr key={s.id}><td className="small nowrap">{dateTime(s.created_at)}</td><td>{s.full_name || '—'}</td><td className="small"><span className="mono">{s.reference || '—'}</span>{s.store_name && <div className="tiny muted">{s.store_name}</div>}</td><td>{s.prize_label}{s.code ? <span className="tiny muted"> · {s.code}</span> : null}{s.credit_status ? <div className="tiny muted">Credit {s.credit_status}</div> : null}</td><td className="num">{ghs(s.cost_minor)}</td><td className="num">{Number(s.agent_covered_minor) ? ghs(s.agent_covered_minor) : '—'}</td><td>{s.capped && <StatusPill status="needs_review" label="Budget cap" />}</td></tr>)}</tbody></table></div>
    </>
  );
}

function Invites() {
  const { data } = useLoad<any>('/api/admin/rewards/invites');
  if (!data) return <Loading />;
  return data.invites.length === 0 ? <div className="panel empty">No invite rewards yet.</div> : (
    <div className="table-wrap"><table className="table"><thead><tr><th>Sharer</th><th>New buyer</th><th>Order</th><th className="num">Credit</th><th>Paid by</th><th>Status</th></tr></thead>
      <tbody>{data.invites.map((i: any) => <tr key={i.id}><td>{i.sharer_phone}</td><td>{i.new_buyer_phone}</td><td className="mono small">{i.reference}</td><td className="num">{ghs(i.amount_minor)}</td><td className="small">{i.agent_covered_minor > 0 ? `${i.store_name}: ${ghs(i.agent_covered_minor)}` : ''}{i.platform_covered_minor > 0 ? `${i.agent_covered_minor > 0 ? ' · ' : ''}Platform: ${ghs(i.platform_covered_minor)}` : ''}</td><td><StatusPill status={i.status === 'used' ? 'success' : i.status === 'void' ? 'neutral' : 'pending'} label={cap(i.status)} /></td></tr>)}</tbody></table></div>
  );
}
