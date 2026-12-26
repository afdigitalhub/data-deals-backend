import { useEffect, useState } from 'react';
import { del, get, post, put } from '../lib/api';
import { useApp } from '../lib/app-state';
import { ghs } from '../lib/format';
import { Link, useLocation } from '../lib/router';
import { ScheduleCard, ScheduleForm, type Sched } from '../components/Schedules';
import { Alert, Loading, errMsg } from '../components/ui';
import { AccountShell } from './account';

export function SchedulesPage() {
  const { search } = useLocation(); const { products, loadProducts } = useApp(); const ask = Number(search.get('product')) || 0; const pre = (products || []).find((p) => p.id === ask);
  const [d, setD] = useState<{ schedules: Sched[]; balanceMinor: number } | null>(null); const [form, setForm] = useState<'none' | 'new' | Sched>(ask ? 'new' : 'none'); const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null); const [busy, setBusy] = useState(false);
  const load = () => get('/api/account/schedules').then(setD).catch((e) => setMsg({ ok: false, text: errMsg(e) }));
  useEffect(() => { load(); loadProducts().catch(() => {}); }, []);
  const open = (d?.schedules || []).filter((s) => s.status === 'active' || s.status === 'paused'); const old = (d?.schedules || []).filter((s) => !open.includes(s)).slice(0, 10);
  const stop = async (id: number) => { setBusy(true); try { await del(`/api/account/schedules/${id}`); setMsg({ ok: true, text: 'Cancelled. Nothing was taken from your wallet.' }); await load(); } catch (e) { setMsg({ ok: false, text: errMsg(e) }); } finally { setBusy(false); } };
  const save = async (b: any) => { if (form === 'new') await post('/api/account/schedules', b); else if (form !== 'none') await put(`/api/account/schedules/${form.id}`, b); setForm('none'); setMsg({ ok: true, text: 'Saved. We take the money from your wallet at that time, not now.' }); await load(); window.scrollTo({ top: 0, behavior: 'smooth' }); };
  const soon = open.filter((s) => s.status === 'active').sort((a, b) => a.nextAt.localeCompare(b.nextAt))[0]; const short = soon && d ? soon.priceMinor - d.balanceMinor : 0;
  return (
    <AccountShell title="Scheduled orders">
      <h2>Scheduled orders</h2>
      <p className="muted small">Data that goes out by itself at the time you choose. It is paid from your wallet at that moment. If the money is not enough, nothing is sent and we tell you.</p>
      {msg && <div style={{ marginBottom: 12 }}><Alert kind={msg.ok ? 'success' : 'error'}>{msg.text}</Alert></div>}
      {!d ? <Loading /> : (
        <div className="stack">
          <div className="card row between"><span>Your wallet<br /><b style={{ fontSize: '1.2rem' }}>{ghs(d.balanceMinor)}</b></span><Link to="/account/deposit" className="btn btn-light btn-sm">Add money</Link></div>
          {short > 0 && <Alert kind="warn">Add {ghs(short)} before your next order goes out.</Alert>}
          {form === 'none' ? <button className="btn btn-dark btn-block btn-lg" onClick={() => { setMsg(null); setForm('new'); }}>Schedule an order</button>
            : ask && !products ? <Loading /> : <ScheduleForm key={form === 'new' ? 'new' : form.id} start={form === 'new' ? { productId: pre?.id, network: pre?.network, phone: search.get('phone') || '' } : form} onSave={save} onClose={() => setForm('none')} saveLabel="Save" />}
          {form === 'none' && open.map((s) => <ScheduleCard key={s.id} s={s} busy={busy} onEdit={() => { setMsg(null); setForm(s); window.scrollTo({ top: 0 }); }} onStop={() => stop(s.id)} />)}
          {form === 'none' && !open.length && <p className="muted" style={{ textAlign: 'center' }}>Nothing is scheduled.</p>}
          {form === 'none' && old.length > 0 && <><h3 style={{ margin: '10px 0 0' }}>Finished</h3>{old.map((s) => <ScheduleCard key={s.id} s={s} busy={busy} onEdit={() => {}} onStop={() => {}} />)}</>}
        </div>
      )}
    </AccountShell>
  );
}
