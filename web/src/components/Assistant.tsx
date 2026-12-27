import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, post } from '../lib/api';
import { useApp } from '../lib/app-state';
import { Link } from '../lib/router';
import { Spinner } from './ui';

interface Reply { reply: string; links: Array<{ label: string; to: string }>; handoff: boolean; chips?: string[] }
interface Line { role: 'user' | 'assistant'; content: string; links?: Reply['links']; handoff?: boolean; chips?: string[] }

/**
 * When the phone keyboard opens, the chat takes exactly the space that is left above it. Without this the phone pushes the whole page
 * up or down and the person has to scroll back to the box.
 */
function useKeyboardRoom() {
  useEffect(() => {
    const v = window.visualViewport; const root = document.documentElement; if (!v) return;
    const fit = () => {
      const box = document.activeElement; const typing = !!box && (box.tagName === 'TEXTAREA' || box.tagName === 'INPUT') && !!box.closest('.chat-panel, .szp-chat');
      const open = typing && window.matchMedia('(max-width: 640px)').matches && v.scale < 1.05 && window.innerHeight - v.height > 120;
      root.classList.toggle('kb-open', open); root.style.setProperty('--kb-h', `${Math.round(v.height)}px`); root.style.setProperty('--kb-t', `${Math.round(v.offsetTop)}px`);
    };
    v.addEventListener('resize', fit); v.addEventListener('scroll', fit); document.addEventListener('focusout', fit);
    return () => { v.removeEventListener('resize', fit); v.removeEventListener('scroll', fit); document.removeEventListener('focusout', fit); root.classList.remove('kb-open'); };
  }, []);
}

/** Shaizy: checks orders, gives live prices, helps people buy, and calls the team when a person is needed. */
export function AssistantView({ onTeam, onNavigate, orderRef, orderToken, owner }: { onTeam?: (said: string) => void; onNavigate?: () => void; orderRef?: string; orderToken?: string; owner?: boolean }) {
  const { user, agent } = useApp(); const first = user?.fullName.split(' ')[0]; const isAgent = !!agent && ['active', 'paused'].includes(agent.status);
  const hello: Line = owner
    ? { role: 'assistant', content: `Akwaaba${first ? `, ${first}` : ''}! Ask me about your profit, your agents’ money, your suppliers, or what needs you now.`, chips: ['How is today?', 'My profit this week', 'What needs me now?', 'Which supplier is fast?'] }
    : { role: 'assistant', content: `Akwaaba${first ? `, ${first}` : ''}! I am Shaizy, the assistant of AIG Data Solution. I can check your order, give you prices and help you buy. What do you need?`, chips: isAgent ? ['My sales today', 'How do I withdraw?', 'Check an order', 'Is MTN fast now?'] : ['Where is my order?', 'MTN prices', 'How do I buy data?', 'Is it fast now?', 'I want a refund'] };
  const [lines, setLines] = useState<Line[]>([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const all = [hello, ...lines];
  // While waiting, show the end. When the answer comes, show it from its first line; a short one is seen whole, with the box to type under it.
  useEffect(() => {
    const el = body.current; if (!el || !lines.length) return; const mine = [...el.querySelectorAll<HTMLElement>('.chat-msg.them')].pop();
    const top = busy || !mine ? el.scrollHeight : el.scrollTop + mine.getBoundingClientRect().top - el.getBoundingClientRect().top - 12; el.scrollTo({ top, behavior: 'smooth' });
  }, [lines, busy]);

  useKeyboardRoom();

  const ask = async (text: string) => {
    const t = text.trim(); if (!t || busy) return;
    const next: Line[] = [...lines, { role: 'user', content: t }];
    setLines(next); setDraft(''); setBusy(true);
    try {
      const r = await post<Reply>('/api/assistant', { messages: next.slice(-11).map((l) => ({ role: l.role, content: l.content })), order_reference: orderRef, order_token: orderToken });
      setLines([...next, { role: 'assistant', content: r.reply, links: r.links, handoff: r.handoff, chips: r.chips }]);
    } catch (e) {
      setLines([...next, { role: 'assistant', content: e instanceof ApiError && e.status === 429 ? 'You are asking very fast. Please wait a minute and try again.' : 'I could not answer just now. Check your internet and try again, or chat with our team.', handoff: true }]);
    } finally { setBusy(false); }
  };
  const submit = (e: FormEvent) => { e.preventDefault(); void ask(draft); };
  const lastSaid = [...lines].reverse().find((l) => l.role === 'user')?.content ?? '';

  return (
    <>
      <div className="chat-body" ref={body} aria-live="polite">
        {all.map((l, i) => (
          <div key={i} className={`chat-msg ${l.role === 'user' ? 'me' : 'them'}`}>
            {l.role === 'assistant' && <span className="chat-from">Shaizy</span>}
            <div className="chat-bubble">{l.content}</div>
            {l.links && l.links.length > 0 && <div className="ast-links">{l.links.map((k) => <Link key={k.to + k.label} to={k.to} className="ast-link" onClick={onNavigate}>{k.label}</Link>)}</div>}
            {l.handoff && onTeam && <button type="button" className="ast-link ast-team" onClick={() => onTeam(lastSaid)}>Chat with our team</button>}
          </div>
        ))}
        {busy && <div className="chat-msg them"><div className="chat-bubble ast-typing" role="status" aria-label="Shaizy is typing"><i /><i /><i /></div></div>}
        {!busy && !!all[all.length - 1]!.chips?.length && <div className="chat-chips">{all[all.length - 1]!.chips!.map((c) => <button key={c} type="button" onClick={() => (c === 'Talk to a person' && onTeam ? onTeam(lastSaid) : ask(c))}>{c}</button>)}</div>}
      </div>
      <form className="chat-compose" onSubmit={submit}>
        <div className="chat-row">
          <textarea rows={1} placeholder={owner ? 'Ask Shaizy…' : 'Ask Shaizy…'} aria-label="Your message" value={draft} maxLength={600} onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void ask(draft); } }} />
          <button type="submit" className="chat-send" disabled={busy || !draft.trim()} aria-label="Send">
            {busy ? <Spinner /> : <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><path d="M3.4 20.4 21 12 3.4 3.6 3.3 10l12.4 2-12.4 2z" /></svg>}
          </button>
        </div>
        {!owner && <div className="chat-foot">Shaizy is an automated assistant. Never share your MoMo PIN or card details.</div>}
      </form>
    </>
  );
}
