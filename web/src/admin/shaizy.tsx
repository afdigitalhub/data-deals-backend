// Shaizy, for the owner: ask about the business, teach it answers, switch it on or off, and share delivery news on WhatsApp.
import { useState, type FormEvent } from 'react';
import { del, get, post, put } from '../lib/api';
import { dateTime } from '../lib/format';
import { useApp } from '../lib/app-state';
import { usePageTitle } from '../lib/router';
import { useLoad } from './common';
import { AssistantView } from '../components/Assistant';
import { Alert, CopyButton, Field, Input, Loading, Spinner, Textarea, errMsg, fieldErr } from '../components/ui';
import { IcWhatsApp } from '../components/icons';

function Row({ on, label, note, set, busy }: { on: boolean; label: string; note: string; set: (v: boolean) => void; busy: boolean }) {
  return (
    <label className="switch-row sz-row"><span className="switch-label"><b>{label}</b><small>{note}</small></span>
      <span className={`switch ${on ? 'on' : ''}`}><input type="checkbox" role="switch" aria-label={label} checked={on} disabled={busy} onChange={(e) => set(e.target.checked)} /><span className="switch-track" aria-hidden="true"><span className="switch-knob" /></span></span></label>
  );
}

const CH: Record<string, string> = { inbox: 'Inbox', phone: 'Phone alert', email: 'Email' };
/** The morning report: when it comes, by which way, and whether each copy really went out. */
function MorningPanel({ canEdit }: { canEdit: boolean }) {
  const { data, error, reload } = useLoad<any>('/api/admin/morning-report');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null); const [see, setSee] = useState<{ title: string; body: string } | null>(null);
  if (error) return null; if (!data) return <section className="panel"><h2>Morning report</h2><Loading /></section>;
  const s = data.settings; const last = data.days[0];
  const save = async (p: object) => { setBusy(true); setErr(null); try { await put('/api/admin/morning-report', { enabled: s.enabled, hour: s.hour, email: s.email, phone: s.phone, ...p }); await reload(); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); } };
  const look = async () => { if (see) { setSee(null); return; } setBusy(true); setErr(null); try { setSee(await get('/api/admin/morning-report/preview')); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); } };
  return (
    <section className="panel"><h2>Morning report</h2><p className="small muted">Every morning you get yesterday’s sales, profit, best agents, suppliers, security and what to do first.</p>
      <Row on={s.enabled} busy={busy || !canEdit} set={(v) => save({ enabled: v })} label="Send it every morning" note="It is always kept in your inbox here." />
      <Row on={s.phone} busy={busy || !canEdit || !s.enabled} set={(v) => save({ phone: v })} label="Phone alert" note="Goes to the phones where you allowed notifications." />
      <Row on={s.email} busy={busy || !canEdit || !s.enabled} set={(v) => save({ email: v })} label="Email" note={data.emailConnected ? 'Goes to the owners and to the alert emails in Settings.' : 'No email service is connected yet, so emails cannot leave.'} />
      <label className="small" htmlFor="mr-hour" style={{ display: 'block', margin: '12px 0 4px', fontWeight: 700 }}>Time (Ghana)</label>
      <select id="mr-hour" className="select" value={s.hour} disabled={busy || !canEdit || !s.enabled} onChange={(e) => save({ hour: Number(e.target.value) })}>{[4, 5, 6, 7, 8, 9, 10, 11].map((h) => <option key={h} value={h}>{h}:00 am</option>)}</select>
      {err && <div style={{ marginTop: 10 }}><Alert>{err}</Alert></div>}
      <div className="row" style={{ marginTop: 12 }}><button type="button" className="btn btn-dark btn-sm" disabled={busy} onClick={look}>{busy ? <Spinner /> : see ? 'Close it' : 'See yesterday’s report'}</button></div>
      {see && <div className="sz-post" style={{ marginTop: 10 }}><b>{see.title}</b><pre>{see.body}</pre></div>}
      <h2 style={{ marginTop: 18 }}>Was it sent?</h2>
      {!last ? <p className="small muted">No report has been made yet. The first one comes at the next report time.</p> : data.days.slice(0, 3).map((d: any) => <details key={d.day} className="sz-post" open={d === last}><summary>{d.title}</summary>{d.sent.map((x: any, i: number) => <p key={i} className="small" style={{ margin: '4px 0' }}><b>{CH[x.channel]}</b> to {x.to}: {x.status === 'sent' ? `sent, ${dateTime(x.at)}` : x.status === 'failed' ? `NOT sent. ${x.why || ''}` : `waiting${x.tries ? `, tried ${x.tries} time${x.tries === 1 ? '' : 's'}` : ''}`}</p>)}</details>)}
      <p className="tiny muted" style={{ marginTop: 8 }}>“Sent” means the email service or your phone accepted it. WhatsApp is not connected, because it needs a paid service.</p>
    </section>
  );
}

export function ShaizyPage() {
  usePageTitle('Shaizy');
  const { user } = useApp(); const canEdit = !!user?.permissions.includes('settings.manage'); const seesMoney = !!user?.permissions.includes('analytics.view');
  const { data, error, reload } = useLoad<any>('/api/admin/shaizy');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<unknown>(null); const [flash, setFlash] = useState('');
  const [f, setF] = useState<{ question: string; answer: string; id?: number }>({ question: '', answer: '' });
  if (error) return <Alert>{error}</Alert>; if (!data) return <Loading />;
  const s = data.settings ?? { enabled: true, reply_in_chat: true, speed_alerts: true };
  const run = async (fn: () => Promise<unknown>, msg = '') => { setBusy(true); setErr(null); setFlash(''); try { await fn(); setFlash(msg); await reload(); } catch (e) { setErr(e); } finally { setBusy(false); } };
  const save = (p: object) => run(() => put('/api/admin/shaizy', { ...s, ...p }), 'Saved.');
  const teach = (e: FormEvent) => { e.preventDefault(); void run(async () => { await post('/api/admin/shaizy/answers', { question: f.question, answer: f.answer, question_id: f.id }); setF({ question: '', answer: '' }); }, 'Shaizy has learned it.'); };
  const away = `Hello, thank you for messaging AIG Data Solution 🙏 For a quick answer, chat with Shaizy here: ${data.chatLink} Shaizy can check your order, give you prices and help you buy. We will also reply to you here soon.`;
  return (
    <>
      <div className="admin-head"><h1>Shaizy</h1><span className="tiny muted">Your assistant. It answers customers and agents, and tells you what needs you.</span></div>
      {flash && <div style={{ marginBottom: 12 }}><Alert kind="success">{flash}</Alert></div>}
      {err && !fieldErr(err, 'question') && !fieldErr(err, 'answer') ? <div style={{ marginBottom: 12 }}><Alert>{errMsg(err)}</Alert></div> : null}
      {data.days.length > 0 && (() => { const t0 = new Date().toISOString().slice(0, 10); const today = data.days.find((x: any) => x.day === t0) ?? { answered: 0, passed: 0 }; const sum = (k: string) => data.days.reduce((n: number, x: any) => n + x[k], 0); return <p className="sz-count"><b>{today.answered}</b> answered today by Shaizy, <b>{today.passed}</b> passed to you. In the last 7 days: {sum('answered')} answered, {sum('passed')} passed to you.</p>; })()}
      <div className="sz-grid">
        <section className="panel sz-ask"><h2>Ask Shaizy</h2><div className="sz-chat"><AssistantView owner={seesMoney} /></div></section>
        <div>
          <section className="panel"><h2>On and off</h2>
            <Row on={s.enabled} busy={busy || !canEdit} set={(v) => save({ enabled: v })} label="Shaizy is on" note="Customers and agents can ask it questions on the website." />
            <Row on={s.reply_in_chat} busy={busy || !canEdit || !s.enabled} set={(v) => save({ reply_in_chat: v })} label="Reply in Live chat" note="It answers at once. When you reply, it keeps quiet for 20 minutes." />
            <Row on={s.speed_alerts} busy={busy || !canEdit || !s.enabled} set={(v) => save({ speed_alerts: v })} label="Tell everyone when delivery is fast or slow" note="A phone notification to customers and agents who allowed it. Between 7am and 9pm only." />
          </section>
          {seesMoney && <MorningPanel canEdit={canEdit} />}
          <section className="panel"><h2>Share on WhatsApp</h2><p className="small muted">WhatsApp does not let a website post to Status, groups or a channel by itself. The words are ready: tap Share and choose where to post.</p>
            {data.posts.map((p: any) => <details key={p.key} className="sz-post"><summary>{p.title}</summary><pre>{p.text}</pre><div className="row"><a className="btn btn-whatsapp btn-sm" href={`https://wa.me/?text=${encodeURIComponent(p.text)}`} target="_blank" rel="noopener"><IcWhatsApp width={16} height={16} />Share</a><CopyButton text={p.text} label="Copy" /></div></details>)}
            <details className="sz-post"><summary>Automatic reply for your WhatsApp</summary><p className="small">You need the free WhatsApp Business app. Open it, tap Tools, then Away message. Turn it on, paste this, choose Always send and tap Save. People who message you get the link to Shaizy at once. It is free.</p><pre>{away}</pre><CopyButton text={away} label="Copy" /></details>
          </section>
        </div>
      </div>
      {canEdit && <div className="sz-grid">
        <section className="panel"><h2>{f.id ? 'Answer this question' : 'Teach Shaizy'}</h2><p className="small muted">Write a question people ask and the answer you want. Shaizy uses your words from now on.</p>
          <form noValidate onSubmit={teach}>
            <Field label="Question" error={fieldErr(err, 'question')}><Input value={f.question} maxLength={300} onChange={(e) => setF({ ...f, question: e.target.value })} placeholder="Do you sell data on Sunday?" /></Field>
            <Field label="Answer" error={fieldErr(err, 'answer')}><Textarea rows={4} value={f.answer} maxLength={1500} onChange={(e) => setF({ ...f, answer: e.target.value })} placeholder="Yes, we sell every day, also on Sunday." /></Field>
            <div className="row"><button className="btn btn-dark" disabled={busy || f.question.trim().length < 5 || f.answer.trim().length < 2}>{busy ? <Spinner /> : 'Save answer'}</button>{f.id && <button type="button" className="btn btn-light" onClick={() => setF({ question: '', answer: '' })}>Cancel</button>}</div>
          </form>
        </section>
        <section className="panel"><h2>Questions it could not answer</h2>
          {data.questions.length === 0 ? <p className="small muted">None right now. New ones show here so you can teach the answer.</p> : <ul className="sz-list">{data.questions.map((x: any) => <li key={x.id}><div><b>{x.question}</b><small>Asked {x.times} time{x.times === 1 ? '' : 's'}</small></div><span className="row"><button type="button" className="btn btn-yellow btn-sm" onClick={() => { setF({ question: x.question, answer: '', id: x.id }); document.querySelector('.sz-grid form')?.scrollIntoView({ block: 'center' }); }}>Answer</button><button type="button" className="btn btn-light btn-sm" disabled={busy} onClick={() => run(() => post(`/api/admin/shaizy/questions/${x.id}/close`))}>Remove</button></span></li>)}</ul>}
          {data.answers.length > 0 && <><h2 style={{ marginTop: 20 }}>What you taught it</h2><ul className="sz-list">{data.answers.map((x: any) => <li key={x.id}><div><b>{x.question}</b><p>{x.answer}</p><small>Used {x.uses} time{x.uses === 1 ? '' : 's'}</small></div><button type="button" className="btn btn-light btn-sm" disabled={busy} onClick={() => run(() => del(`/api/admin/shaizy/answers/${x.id}`), 'Removed.')}>Remove</button></li>)}</ul></>}
        </section>
      </div>}
    </>
  );
}
