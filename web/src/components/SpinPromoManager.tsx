// Set up your own spin wheel: a budget, your own prizes and chances. You only pay for prizes that are won.
import { useEffect, useState } from 'react';
import { get, post } from '../lib/api';
import { ghs, cedisToMinor } from '../lib/format';
import { Alert, Field, Input, Loading, Select, Spinner, errMsg } from './ui';

type Row = { network: string; gb: string; weight: string };

export function SpinPromoManager({ admin }: { admin?: boolean }) {
  const base = admin ? '/api/admin/spin-promo' : '/api/agent/spin-promo';
  const [d, setD] = useState<any>(null);
  const [budget, setBudget] = useState('50');
  const [from, setFrom] = useState<'wallet' | 'profit'>('wallet');
  const [rows, setRows] = useState<Row[]>([{ network: 'MTN', gb: '1', weight: '20' }]);
  const [tryW, setTryW] = useState('50');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const load = () => get(base).then(setD).catch((e) => setErr(errMsg(e)));
  useEffect(() => { load(); }, []);
  if (!d) return err ? <Alert>{err}</Alert> : <Loading />;
  const sizes = (net: string) => d.products.filter((p: any) => p.network === net).map((p: any) => p.gb);
  const start = async () => {
    setErr(null); setBusy(true);
    try {
      await post(base, { budget_minor: cedisToMinor(budget), ...(admin ? {} : { pay_from: from }), try_again_weight: Number(tryW) || 0, prizes: rows.map((r) => ({ network: r.network, gb: Number(r.gb), weight: Number(r.weight) || 1 })) });
      load();
    } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  const cur = d.current;
  return (
    <>
      {cur && (
        <div className="card" style={{ marginBottom: 12 }}>
          <b>Your wheel is running</b>
          <p className="small" style={{ margin: '6px 0' }}>Budget {ghs(cur.budgetMinor)} · used {ghs(cur.spentMinor)} · left <b>{ghs(cur.budgetMinor - cur.spentMinor)}</b></p>
          <p className="tiny muted" style={{ margin: '0 0 8px' }}>Prizes: {cur.prizes.map((p: any) => `${p.label} (${p.weight})`).join(', ')}. Try again ({cur.tryAgainWeight}).</p>
          <button className="btn btn-light btn-sm" onClick={async () => { await post(`${base}/stop`, {}); load(); }}>Stop the wheel</button>
        </div>
      )}
      <div className="card" style={{ marginBottom: 12 }}>
        <b>{cur ? 'Start a new wheel (replaces the running one)' : 'Set up your wheel'}</b>
        <p className="tiny muted" style={{ margin: '6px 0 10px' }}>Customers spin after they buy from {admin ? 'the main site' : 'your store'}. You pay only for prizes that are won, until your budget is used up. Winners tap Claim and the data is sent to their number.</p>
        <Field label="Budget (GH₵)"><Input inputMode="decimal" value={budget} onChange={(e) => setBudget(e.target.value.replace(/[^0-9.]/g, ''))} /></Field>
        {!admin && <Field label="Pay prizes from"><Select value={from} onChange={(e) => setFrom(e.target.value as any)}><option value="wallet">Wallet ({ghs(d.balances.walletMinor)})</option><option value="profit">Profit balance ({ghs(d.balances.profitMinor)})</option></Select></Field>}
        <div style={{ fontWeight: 700, margin: '4px 0' }}>Prizes on the wheel</div>
        {rows.map((r, i) => (
          <div key={i} className="row" style={{ gap: 6, marginBottom: 8, flexWrap: "nowrap" }}>
            <Select value={r.network} onChange={(e) => setRows(rows.map((x, j) => j === i ? { ...x, network: e.target.value } : x))}><option value="MTN">MTN</option><option value="TELECEL">Telecel</option><option value="AIRTELTIGO">AirtelTigo</option></Select>
            <Select value={r.gb} onChange={(e) => setRows(rows.map((x, j) => j === i ? { ...x, gb: e.target.value } : x))}>{[...new Set<number>([...sizes(r.network), Number(r.gb)])].sort((a, b) => a - b).map((g) => <option key={g} value={g}>{g}GB</option>)}</Select>
            <Input inputMode="numeric" value={r.weight} onChange={(e) => setRows(rows.map((x, j) => j === i ? { ...x, weight: e.target.value.replace(/\D/g, '') } : x))} aria-label="Chance" style={{ maxWidth: 64, minWidth: 0 }} />
            {rows.length > 1 && <button className="btn btn-ghost btn-sm" onClick={() => setRows(rows.filter((_, j) => j !== i))}>✕</button>}
          </div>
        ))}
        <p className="tiny muted" style={{ margin: '0 0 8px' }}>The last box is the chance (a bigger number comes up more often).</p>
        {rows.length < 8 && <button className="btn btn-light btn-sm" onClick={() => setRows([...rows, { network: 'MTN', gb: '1', weight: '10' }])}>+ Add a prize</button>}
        <Field label="Chance of Try again"><Input inputMode="numeric" value={tryW} onChange={(e) => setTryW(e.target.value.replace(/\D/g, ''))} /></Field>
        {err && <div style={{ marginBottom: 10 }}><Alert>{err}</Alert></div>}
        <button className="btn btn-dark" onClick={start} disabled={busy || !Number(budget)}>{busy ? <Spinner /> : 'Start the wheel'}</button>
      </div>
      {d.history.length > 0 && (
        <div className="card" style={{ paddingTop: 4, paddingBottom: 4 }}>
          <b style={{ display: 'block', padding: '10px 0 0' }}>Earlier wheels</b>
          {d.history.map((h: any) => <div key={h.id} className="list-row"><div style={{ flex: 1 }}><b>{ghs(h.budgetMinor)} budget</b><div className="tiny muted">{h.spins} spins · {h.wins} prizes won</div></div><b>{ghs(h.spentMinor)} used</b></div>)}
        </div>
      )}
    </>
  );
}
