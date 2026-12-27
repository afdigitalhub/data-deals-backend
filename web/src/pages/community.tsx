// Agent community. The same screens serve agents (inside the agent dashboard) and the team (inside admin, with moderation).
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { del, get, post, put } from '../lib/api';
import { useApp } from '../lib/app-state';
import { SiteLayout } from '../components/layout';
import { timeAgo } from '../lib/format';
import { Link, navigate, useLocation, usePageTitle } from '../lib/router';
import { Alert, Empty, Field, Input, Loading, Modal, Select, Textarea, errMsg, fieldErr } from '../components/ui';
import { IcAlert, IcArrowUp, IcBack, IcBell, IcChat, IcCheckCircle, IcLife, IcLock, IcPlus, IcSearch, IcTag, IcTrash } from '../components/icons';

interface Author { name: string; team: boolean; tag: string }
interface Post { id: number; kind: 'question' | 'suggestion' | 'discussion' | 'announcement'; title: string; body: string; author: Author; mine: boolean; at: string; lastAt: string; ideaStatus: string | null; ideaLabel: string | null; answered: boolean; answerId: number | null; pinned: boolean; locked: boolean; hidden: boolean; votes: number; voted: boolean; replies: number; teamReplied: boolean; authorBlocked?: boolean }
interface Reply { id: number; body: string; author: Author; mine: boolean; at: string; hidden: boolean }

const KIND: Record<Post['kind'], { label: string; icon: ReactNode }> = {
  question: { label: 'Question', icon: <IcLife /> }, suggestion: { label: 'Suggestion', icon: <IcTag /> },
  discussion: { label: 'Discussion', icon: <IcChat /> }, announcement: { label: 'Announcement', icon: <IcBell /> },
};
const IDEAS: [string, string][] = [['new', 'New'], ['reviewing', 'Being reviewed'], ['planned', 'Planned'], ['done', 'Done'], ['declined', 'Not planned']];
const REASONS: [string, string][] = [['private', 'Shows a customer’s private details'], ['scam', 'Scam or false information'], ['spam', 'Advert or spam'], ['rude', 'Rude or insulting'], ['other', 'Something else']];
const TABS: [string, string, string][] = [['all', 'All', ''], ['question', 'Questions', 'kind=question'], ['suggestion', 'Suggestions', 'kind=suggestion'], ['discussion', 'Discussions', 'kind=discussion'], ['mine', 'My posts', 'mine=1']];

function Who({ a, at }: { a: Author; at: string }) {
  return (
    <div className="cm-who">
      <span className={`cm-av${a.team ? ' is-team' : ''}`} aria-hidden="true">{a.name.trim().charAt(0).toUpperCase() || 'A'}</span>
      <span className="cm-who-t"><b>{a.name}</b><span className={`cm-role${a.team ? ' is-team' : ''}`}>{a.tag}</span><time dateTime={at}>{timeAgo(at)}</time></span>
    </div>
  );
}
function Marks({ p }: { p: Post }) {
  return (
    <span className="cm-marks">
      <span className={`cm-kind k-${p.kind}`}>{KIND[p.kind].icon}{KIND[p.kind].label}</span>
      {p.pinned && <span className="cm-mark">Pinned</span>}
      {p.answered && <span className="cm-mark is-ok"><IcCheckCircle />Answered</span>}
      {p.ideaStatus && p.ideaStatus !== 'new' && <span className={`cm-mark i-${p.ideaStatus}`}>{p.ideaLabel}</span>}
      {p.locked && <span className="cm-mark"><IcLock />Closed</span>}
      {p.hidden && <span className="cm-mark is-bad">Removed</span>}
    </span>
  );
}
function Vote({ p, onChange }: { p: Post; onChange: (votes: number, voted: boolean) => void }) {
  const [busy, setBusy] = useState(false);
  const word = p.kind === 'question' ? 'I have this too' : p.kind === 'suggestion' ? 'I want this' : 'Helpful';
  return (
    <button type="button" className={`cm-vote${p.voted ? ' on' : ''}`} aria-pressed={p.voted} aria-label={`${word}. ${p.votes} so far`} disabled={busy} onClick={async () => {
      setBusy(true);
      try { const r = await post(`/api/community/${p.id}/vote`, { on: !p.voted }); onChange(r.votes, r.voted); } catch { /* the count stays as it was */ } finally { setBusy(false); }
    }}><IcArrowUp />{word}<b>{p.votes}</b></button>
  );
}

function Rules() {
  return (
    <section className="cm-rail-card">
      <h3>House rules</h3>
      <ul>
        <li>Search first. Your question may already have an answer.</li>
        <li>Never post a customer’s number, name or payment details.</li>
        <li>For a problem with one order, <Link to="/support" className="link">contact support</Link>.</li>
        <li>Be respectful. Adverts and insults are removed.</li>
      </ul>
    </section>
  );
}

function Composer({ staff, start, onClose, base }: { staff: boolean; start: Post['kind']; onClose: () => void; base: string }) {
  const [kind, setKind] = useState<Post['kind']>(start);
  const [title, setTitle] = useState(''); const [body, setBody] = useState('');
  const [similar, setSimilar] = useState<Post[]>([]);
  const [err, setErr] = useState<unknown>(null); const [busy, setBusy] = useState(false);
  useEffect(() => {
    const t = title.trim(); if (t.length < 5) { setSimilar([]); return; }
    const h = setTimeout(() => get(`/api/community?q=${encodeURIComponent(t)}`).then((r) => setSimilar(r.posts.slice(0, 3))).catch(() => {}), 450);
    return () => clearTimeout(h);
  }, [title]);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(null); setBusy(true);
    try { const r = await post('/api/community', { kind, title, body }); navigate(`${base}/${r.id}`); } catch (x) { setErr(x); setBusy(false); }
  };
  const kinds: Post['kind'][] = staff ? ['announcement', 'question', 'suggestion', 'discussion'] : ['question', 'suggestion', 'discussion'];
  return (
    <Modal title="New post" onClose={onClose}>
      <form onSubmit={submit} noValidate>
        <div className="cm-kinds" role="radiogroup" aria-label="What is this?">
          {kinds.map((k) => <button type="button" key={k} role="radio" aria-checked={kind === k} className={`chip ${kind === k ? 'active' : ''}`} onClick={() => setKind(k)}>{KIND[k].label}</button>)}
        </div>
        <Field label="Title" error={fieldErr(err, 'title')}><Input value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} placeholder={kind === 'question' ? 'What do you want to know?' : kind === 'suggestion' ? 'What should we add or change?' : 'What is it about?'} /></Field>
        {!!similar.length && <div className="cm-similar"><span>Already posted:</span>{similar.map((p) => <Link key={p.id} to={`${base}/${p.id}`}>{p.title}</Link>)}</div>}
        <Field label="Details" hint="Phone numbers are hidden by themselves." error={fieldErr(err, 'body')}><Textarea rows={6} value={body} maxLength={3000} onChange={(e) => setBody(e.target.value)} placeholder={kind === 'suggestion' ? 'How would it help you and your customers?' : 'Write it clearly so others can help.'} /></Field>
        {!!err && !fieldErr(err, 'title') && !fieldErr(err, 'body') && <Alert>{errMsg(err)}</Alert>}
        <button className="btn btn-dark btn-block" disabled={busy || title.trim().length < 6 || body.trim().length < 10}>{busy ? 'Posting…' : 'Post'}</button>
      </form>
    </Modal>
  );
}

function ReportsList({ base, onDone }: { base: string; onDone: () => void }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const load = () => get('/api/community/reports').then((r) => setRows(r.reports)).catch(() => setRows([]));
  useEffect(() => { load(); }, []);
  if (!rows?.length) return null;
  return (
    <section className="cm-reports">
      <h2>Reported ({rows.length})</h2>
      {rows.map((x) => (
        <div key={x.id} className="cm-report">
          <div><b>{REASONS.find((r) => r[0] === x.reason)?.[1]}</b><p>“{x.body}”</p><span className="tiny muted">Reported by {x.by}, {timeAgo(x.at)}</span></div>
          <div className="row" style={{ gap: 8 }}><Link to={`${base}/${x.postId}`} className="btn btn-light btn-sm">Open</Link>
            <button type="button" className="btn btn-ghost btn-sm" onClick={async () => { await post(`/api/community/reports/${x.id}/resolve`).catch(() => {}); await load(); onDone(); }}>It is fine</button></div>
        </div>
      ))}
    </section>
  );
}

/** The owner's switch. Closed means agents cannot open it; nothing is deleted. */
function OnOff({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  const { user } = useApp(); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  if (!user?.permissions.includes('agents.manage')) return null;
  return (
    <div className="cm-switch">
      <label className="switch-row"><span className="switch-label"><b>{on ? 'Community is on' : 'Community is off'}</b><small>{on ? 'Agents and sub agents can read and post.' : 'Agents and sub agents cannot open it. Your posts are kept.'}</small></span>
        <span className={`switch ${on ? 'on' : ''}`}><input type="checkbox" role="switch" checked={on} disabled={busy} aria-label="Community on or off" onChange={async (e) => { const x = e.target.checked; setBusy(true); setErr(null); try { await put('/api/community/switch', { enabled: x }); onChange(x); } catch (e2) { setErr(errMsg(e2)); } finally { setBusy(false); } }} /><span className="switch-track" aria-hidden="true"><span className="switch-knob" /></span></span></label>
      {err && <Alert>{err}</Alert>}
    </div>
  );
}

/** The public door to the community: agents and the team go straight in, everyone else sees what it is and how to join. */
export function CommunityDoor() {
  usePageTitle('Agent community');
  const { user, userLoaded, agent, config, agentPhone } = useApp(); const { path } = useLocation();
  const staff = !!user && user.role !== 'customer'; const isAgent = !!agent && ['active', 'paused'].includes(agent.status);
  useEffect(() => { if (userLoaded && path === '/community' && (staff || isAgent)) navigate(staff ? '/admin/community' : '/agent/community', { replace: true }); }, [userLoaded, staff, isAgent, path]);
  if (!userLoaded || staff || isAgent) return <SiteLayout><Loading /></SiteLayout>;
  return (
    <SiteLayout>
      <div className="container cm-door">
        <h1>Agent community</h1>
        <p className="cm-door-lead">Where our agents and sub agents talk to each other and to our team.</p>
        <ul className="cm-door-list">
          <li><IcLife aria-hidden="true" /><div><b>Ask questions</b><p>Get answers from agents who already sell every day.</p></div></li>
          <li><IcTag aria-hidden="true" /><div><b>Suggest ideas</b><p>Tell us what to add. The ideas with the most votes come first.</p></div></li>
          <li><IcBell aria-hidden="true" /><div><b>Hear news first</b><p>Price changes and network updates from the team.</p></div></li>
        </ul>
        {config?.communityOn === false ? <Alert kind="info">The community is closed for now. Please check again later.</Alert> : <p className="cm-door-note">It is only for our agents, so customers’ details stay safe.</p>}
        <div className="row">{!(!user && agentPhone) && <Link to="/agent" className="btn btn-dark">Become an agent</Link>}{!user && <Link to="/login?next=%2Fcommunity" className="btn btn-outline">I am an agent, log in</Link>}</div>
      </div>
    </SiteLayout>
  );
}

/** Shown on the agent dashboard: the way in, with how many new posts there are. */
export function CommunityCard() {
  const { config } = useApp(); const { path } = useLocation(); const n = useCommunityUnread(config?.communityOn !== false, path);
  if (config?.communityOn === false) return null;
  return <Link to="/agent/community" className="cm-card"><span className="cm-card-ic"><IcChat aria-hidden="true" /></span><span className="cm-card-t"><b>Community</b><small>{n > 0 ? `${n} new post${n === 1 ? '' : 's'} from other agents and the team` : 'Talk to other agents and the team'}</small></span>{n > 0 && <span className="badge-count">{n}</span>}</Link>;
}

export function CommunityFeed({ base }: { base: string }) {
  const { search } = useLocation();
  const [tab, setTab] = useState(TABS.some((t) => t[0] === search.get('tab')) ? search.get('tab')! : 'all');
  const [sort, setSort] = useState('latest'); const [text, setText] = useState(''); const [q, setQ] = useState(''); const [open, setOpen] = useState(false);
  const [d, setD] = useState<any>(null); const [posts, setPosts] = useState<Post[]>([]); const [page, setPage] = useState(1);
  const [err, setErr] = useState<string | null>(null); const [compose, setCompose] = useState<Post['kind'] | null>(null); const [again, setAgain] = useState(0);
  useEffect(() => { const h = setTimeout(() => { setQ(text.trim()); setPage(1); }, 350); return () => clearTimeout(h); }, [text]);
  useEffect(() => {
    let live = true; setErr(null);
    const t = TABS.find((x) => x[0] === tab)![2];
    get(`/api/community?${t}&sort=${sort}&q=${encodeURIComponent(q)}&page=${page}${open && tab === 'question' ? '&open=1' : ''}`)
      .then((r) => { if (!live) return; setD(r); setPosts((cur) => (page === 1 ? r.posts : [...cur, ...r.posts.filter((p: Post) => !cur.some((c) => c.id === p.id))])); })
      .catch((e) => live && setErr(errMsg(e)));
    return () => { live = false; };
  }, [tab, sort, q, page, open, again]);
  const pick = (t: string) => { setTab(t); setPage(1); };
  const canPost = !!d && !d.blocked;
  return (
    <div className="cm">
      <header className="cm-head">
        <div><h1>Community</h1><p>Ask other agents, share what works, and tell us what to build next.</p></div>
        {canPost && <button type="button" className="btn btn-dark" onClick={() => setCompose(d.staff ? 'announcement' : 'question')}><IcPlus width={18} height={18} />New post</button>}
      </header>
      {d?.blocked && <Alert kind="info">You can read the community, but you cannot post right now. Please contact support.</Alert>}
      {d?.staff && <OnOff on={d.enabled} onChange={(x) => setD({ ...d, enabled: x })} />}
      {d?.staff && <ReportsList base={base} onDone={() => setAgain((n) => n + 1)} />}
      <div className="cm-grid">
        <div className="cm-main">
          <div className="cm-tabs" role="tablist" aria-label="Show">{TABS.map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={`chip ${tab === k ? 'active' : ''}`} onClick={() => pick(k)}>{l}</button>)}</div>
          <div className="cm-tools">
            <label className="cm-search"><IcSearch aria-hidden="true" /><input type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Search the community" aria-label="Search the community" /></label>
            <Select value={sort} aria-label="Order" onChange={(e) => { setSort(e.target.value); setPage(1); }}><option value="latest">Latest activity</option><option value="top">Most wanted</option></Select>
          </div>
          {tab === 'question' && <label className="check cm-open"><input type="checkbox" checked={open} onChange={(e) => { setOpen(e.target.checked); setPage(1); }} /><span>Only questions without an answer</span></label>}
          {err ? <Alert>{err}</Alert> : !d ? <Loading /> : posts.length ? (
            <ul className="cm-list">{posts.map((p) => (
              <li key={p.id} className={`cm-item${p.pinned ? ' is-pinned' : ''}`}>
                <Who a={p.author} at={p.at} />
                <Link to={`${base}/${p.id}`} className="cm-link"><h2>{p.title}</h2><p>{p.body}</p></Link>
                <div className="cm-foot"><Marks p={p} /><span className="cm-nums"><span><IcArrowUp aria-hidden="true" />{p.votes}</span><span><IcChat aria-hidden="true" />{p.replies} {p.replies === 1 ? 'reply' : 'replies'}</span>{p.teamReplied && <span className="cm-team">Team replied</span>}</span></div>
              </li>))}</ul>
          ) : q ? <Empty icon={<IcSearch />} title={`Nothing about “${q}” yet`}>{canPost && <button type="button" className="link" onClick={() => setCompose('question')}>Ask it as a question</button>}</Empty>
            : <Empty icon={<IcChat />} title={tab === 'mine' ? 'You have not posted yet' : 'No posts here yet'}>{canPost && <button type="button" className="link" onClick={() => setCompose(tab === 'suggestion' ? 'suggestion' : tab === 'discussion' ? 'discussion' : 'question')}>{tab === 'suggestion' ? 'Share the first idea' : 'Start the first one'}</button>}</Empty>}
          {d?.more && posts.length > 0 && <button type="button" className="btn btn-light btn-block" onClick={() => setPage(page + 1)}>Show more</button>}
        </div>
        <aside className="cm-rail">
          {!!d?.topIdeas?.length && <section className="cm-rail-card"><h3>Most wanted ideas</h3><ol className="cm-top">{d.topIdeas.map((x: any) => <li key={x.id}><Link to={`${base}/${x.id}`}>{x.title}</Link><b>{x.votes}</b></li>)}</ol></section>}
          <Rules />
        </aside>
      </div>
      {compose && <Composer staff={!!d?.staff} start={compose} base={base} onClose={() => setCompose(null)} />}
    </div>
  );
}

export function CommunityPost({ base, id }: { base: string; id: string }) {
  const [d, setD] = useState<{ post: Post; replies: Reply[]; staff: boolean; blocked: boolean } | null>(null);
  const [err, setErr] = useState<string | null>(null); const [msg, setMsg] = useState<string | null>(null);
  const [body, setBody] = useState(''); const [busy, setBusy] = useState(false); const [bad, setBad] = useState<string | null>(null);
  const [report, setReport] = useState<{ reply: number | null } | null>(null); const [remove, setRemove] = useState<{ reply: number | null } | null>(null);
  const load = () => get(`/api/community/${encodeURIComponent(id)}`).then(setD).catch((e) => setErr(errMsg(e)));
  useEffect(() => { setD(null); setErr(null); load(); }, [id]);
  const back = <Link to={base} className="cm-back"><IcBack />Community</Link>;
  if (err) return <div className="cm">{back}<Empty icon={<IcAlert />} title={err} /></div>;
  if (!d) return <Loading />;
  const p = d.post;
  const act = async (fn: () => Promise<unknown>, done?: string) => { setBad(null); setMsg(null); try { await fn(); if (done) setMsg(done); await load(); } catch (e) { setBad(errMsg(e)); } };
  const mod = (b: object, done: string) => act(() => post(`/api/community/${p.id}/moderate`, b), done);
  const canAnswer = p.kind === 'question' && (p.mine || d.staff);
  const ordered = p.answerId ? [...d.replies.filter((r) => r.id === p.answerId), ...d.replies.filter((r) => r.id !== p.answerId)] : d.replies;
  const send = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setBad(null);
    try { await post(`/api/community/${p.id}/replies`, { body }); setBody(''); await load(); } catch (x) { setBad(errMsg(x)); } finally { setBusy(false); }
  };
  return (
    <div className="cm">
      {back}
      <div className="cm-grid">
        <div className="cm-main">
          <article className="cm-post">
            <Who a={p.author} at={p.at} /><h1>{p.title}</h1><Marks p={p} />
            <p className="cm-body">{p.body}</p>
            <div className="cm-actions"><Vote p={p} onChange={(votes, voted) => setD({ ...d, post: { ...p, votes, voted } })} />
              {!p.mine && !d.staff && <button type="button" className="cm-quiet" onClick={() => setReport({ reply: null })}>Report</button>}
              {(p.mine || d.staff) && !p.hidden && <button type="button" className="cm-quiet" onClick={() => setRemove({ reply: null })}><IcTrash />Remove</button>}</div>
          </article>
          {msg && <Alert kind="success">{msg}</Alert>}{bad && <Alert>{bad}</Alert>}
          <h2 className="cm-rh">{d.replies.length ? `${d.replies.length} ${d.replies.length === 1 ? 'reply' : 'replies'}` : 'No replies yet'}</h2>
          <ul className="cm-replies">{ordered.map((r) => (
            <li key={r.id} className={`${r.id === p.answerId ? 'is-answer' : ''}${r.hidden ? ' is-hidden' : ''}`}>
              {r.id === p.answerId && <span className="cm-mark is-ok"><IcCheckCircle />Answer</span>}
              <Who a={r.author} at={r.at} /><p className="cm-body">{r.body}</p>
              {r.hidden ? <span className="tiny muted">Removed. Only the team can see this.</span> : <div className="cm-actions">
                {canAnswer && <button type="button" className="cm-quiet" onClick={() => act(() => post(`/api/community/${p.id}/answer`, { reply_id: r.id === p.answerId ? null : r.id }))}>{r.id === p.answerId ? 'Not the answer' : 'This answered it'}</button>}
                {!r.mine && !d.staff && <button type="button" className="cm-quiet" onClick={() => setReport({ reply: r.id })}>Report</button>}
                {(r.mine || d.staff) && <button type="button" className="cm-quiet" onClick={() => setRemove({ reply: r.id })}><IcTrash />Remove</button>}
              </div>}
            </li>))}</ul>
          {p.locked && !d.staff ? <Alert kind="info">This post is closed to new replies.</Alert> : d.blocked ? <Alert kind="info">You cannot reply right now. Please contact support.</Alert> : !p.hidden && (
            <form className="cm-reply" onSubmit={send}><Field label="Your reply"><Textarea rows={4} maxLength={2000} value={body} onChange={(e) => setBody(e.target.value)} /></Field>
              <button className="btn btn-dark" disabled={busy || body.trim().length < 2}>{busy ? 'Sending…' : 'Reply'}</button></form>)}
        </div>
        <aside className="cm-rail">
          {d.staff && <section className="cm-rail-card cm-mod"><h3>Team tools</h3>
            {p.kind === 'suggestion' && <Field label="Progress of this idea"><Select value={p.ideaStatus || 'new'} onChange={(e) => mod({ idea_status: e.target.value }, 'Saved. The agent was told.')}>{IDEAS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>}
            {p.hidden ? <button type="button" className="btn btn-light btn-sm" onClick={() => mod({ restore: true }, 'The post is back.')}>Bring it back</button> : <>
              <button type="button" className="btn btn-light btn-sm" onClick={() => mod({ pinned: !p.pinned }, p.pinned ? 'Unpinned.' : 'Pinned to the top.')}>{p.pinned ? 'Unpin' : 'Pin to the top'}</button>
              <button type="button" className="btn btn-light btn-sm" onClick={() => mod({ locked: !p.locked }, p.locked ? 'Open to replies again.' : 'Closed to new replies.')}>{p.locked ? 'Open to replies' : 'Close replies'}</button></>}
            {!p.author.team && <button type="button" className="btn btn-ghost btn-sm danger-text" onClick={() => mod({ block_author: !p.authorBlocked }, p.authorBlocked ? 'This agent can post again.' : 'This agent can read but not post.')}>{p.authorBlocked ? 'Let this agent post again' : 'Stop this agent from posting'}</button>}
          </section>}
          <Rules />
        </aside>
      </div>
      {report && <Modal title="Report this" onClose={() => setReport(null)}><p className="small muted">The team will look at it. The person is not told who reported it.</p>
        <div className="cm-reasons">{REASONS.map(([k, l]) => <button type="button" key={k} className="btn btn-light btn-block" onClick={() => { const reply = report.reply; setReport(null); act(() => post(`/api/community/${p.id}/report`, { reply_id: reply, reason: k }), 'Thank you. The team will check it.'); }}>{l}</button>)}</div></Modal>}
      {remove && <Modal title={remove.reply ? 'Remove this reply?' : 'Remove this post?'} onClose={() => setRemove(null)}><p>Agents will not see it any more.</p>
        <div className="row" style={{ gap: 10 }}><button type="button" className="btn btn-dark" onClick={async () => { const reply = remove.reply; setRemove(null); if (reply) await act(() => del(`/api/community/${p.id}/replies/${reply}`)); else try { await del(`/api/community/${p.id}`); navigate(base); } catch (e) { setBad(errMsg(e)); } }}>Remove</button>
          <button type="button" className="btn btn-light" onClick={() => setRemove(null)}>Keep it</button></div></Modal>}
    </div>
  );
}

/** A small count next to the menu item: posts added since the person last opened the community. */
export function useCommunityUnread(on: boolean, path: string) {
  const [n, setN] = useState(0);
  useEffect(() => { if (on) get('/api/community/unread').then((r) => setN(r.posts + r.reports)).catch(() => {}); }, [on, path]);
  return path.includes('/community') ? 0 : n;
}
