// The admin's view of every scheduled order, and scheduling for a customer.
import { useEffect, useState } from 'react';
import { del, get, post, put } from '../lib/api';
import { useApp } from '../lib/app-state';
import { ghs } from '../lib/format';
import { usePageTitle } from '../lib/router';
import { ScheduleCard, ScheduleForm, type Sched } from '../components/Schedules';
import { Alert, Field, Input, Loading, errMsg } from '../components/ui';
import { useLoad } from './common';

export function SchedulesAdminPage() {
  usePageTitle('Scheduled orders'); const { user } = useApp(); const may = !!user?.permissions.includes('orders.fulfil');
  const [all, setAll] = useState(false); const { data, error, reload } = useLoad<{ schedules: Sched[] }>(`/api/admin/schedules${all ? '?all=1' : ''}`, [all]);
  const [form, setForm] = useState<'none' | 'new' | Sched>('none'); const [who, setWho] = useState<any>(null); const [find, setFind] = useState(''); const [hits, setHits] = useState<any[] | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null); const [busy, setBusy] = useState(false);
  useEffect(() => { if (find.trim().length < 3) { setHits(null); return; } let off = false; const t = setTimeout(() => get(`/api/admin/schedules/customers?q=${encodeURIComponent(find.trim())}`).then((r) => { if (!off) setHits(r.customers); }).catch(() => {}), 350); return () => { off = true; clearTimeout(t); }; }, [find]);
  if (error) return <Alert>{error}</Alert>;
  const close = () => { setForm('none'); setWho(null); setFind(''); };
  const save = async (b: any) => { if (form === 'new') { if (!who) throw new Error('Choose the customer first'); await post('/api/admin/schedules', { ...b, user_id: who.id }); } else if (form !== 'none') await put(`/api/admin/schedules/${form.id}`, b); setMsg({ ok: true, text: 'Saved. The customer was told.' }); close(); reload(); window.scrollTo({ top: 0, behavior: 'smooth' }); };
  const stop = async (id: number) => { setBusy(true); try { await del(`/api/admin/schedules/${id}`); setMsg({ ok: true, text: 'Cancelled. The customer was told.' }); reload(); } catch (e) { setMsg({ ok: false, text: errMsg(e) }); } finally { setBusy(false); } };
  const pick = who ? <div className="card-soft" style={{ marginBottom: 14 }}><b>{who.name}</b><div className="small muted">{who.phone || 'No phone'}. Wallet {ghs(who.walletMinor)}</div><button className="link small" onClick={() => setWho(null)}>Choose another customer</button></div> : (
    <div style={{ marginBottom: 14 }}><Field label="Customer" hint="It is paid from this customer's wallet, and they are told at once."><Input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Name, phone or email" /></Field>{hits && (hits.length ? hits.map((h) => <button key={h.id} className="sch-hit" onClick={() => setWho(h)}><b>{h.name}</b><span className="small muted">{h.phone ? `${h.phone}, ` : ''}wallet {ghs(h.walletMinor)}</span></button>) : <p className="small muted">Nobody found.</p>)}</div>);
  return (
    <>
      <div className="admin-head"><h1>Scheduled orders</h1>{may && form === 'none' && <button className="btn btn-dark btn-sm" onClick={() => { setMsg(null); setForm('new'); }}>Schedule for a customer</button>}</div>
      {msg && <div style={{ margin: '0 0 12px' }}><Alert kind={msg.ok ? 'success' : 'error'}>{msg.text}</Alert></div>}
      {form !== 'none' ? <div style={{ maxWidth: 560 }}><ScheduleForm key={form === 'new' ? 'new' : form.id} start={form === 'new' ? undefined : form} top={form === 'new' ? pick : <p style={{ marginTop: 0 }}>For <b>{form.customer}</b></p>} onSave={save} onClose={close} saveLabel="Save" /></div> : (
        <>
          <div className="seg" style={{ marginBottom: 14 }}>{([[false, 'Coming up'], [true, 'Everything']] as const).map(([v, l]) => <button key={l} className={all === v ? 'active' : ''} onClick={() => setAll(v)}>{l}</button>)}</div>
          {!data ? <Loading /> : data.schedules.length === 0 ? <p className="muted">Nothing is scheduled. Customers find it in their menu under Scheduled orders.</p> : <div className="sch-grid">{data.schedules.map((s) => <ScheduleCard key={s.id} s={s} admin busy={busy || !may} onEdit={() => { setMsg(null); setForm(s); }} onStop={() => stop(s.id)} />)}</div>}
        </>
      )}
    </>
  );
}
