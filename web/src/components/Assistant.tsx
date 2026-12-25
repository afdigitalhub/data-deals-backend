import { useEffect, useRef, useState, type FormEvent } from 'react';
import { post } from '../lib/api';
import { Link } from '../lib/router';
import { Spinner } from './ui';

interface Reply { reply: string; links: Array<{ label: string; to: string }>; handoff: boolean }
interface Line { role: 'user' | 'assistant'; content: string; links?: Reply['links']; handoff?: boolean }

const CHIPS = ['How do I buy data?', 'Who is the founder?', 'How long does delivery take?', 'MTN 5GB price', 'How do I become a reseller?'];
const HELLO: Line = { role: 'assistant', content: 'Akwaaba! I am the RICHIE’S assistant. Ask me about prices, buying data, delivery, refunds, becoming a reseller, or who is behind RICHIE’S DATA CENTER.' };

/** Instant answers about RICHIE’S DATA CENTER. Anything about a specific order goes to the team. */
export function AssistantView({ onTeam, onNavigate }: { onTeam: () => void; onNavigate: () => void }) {
  const [lines, setLines] = useState<Line[]>([HELLO]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [lines, busy]);

  const ask = async (text: string) => {
    const t = text.trim();
    if (!t || busy) return;
    const next: Line[] = [...lines, { role: 'user', content: t }];
    setLines(next); setDraft(''); setBusy(true);
    try {
      const history = next.filter((l) => l !== HELLO).map((l) => ({ role: l.role, content: l.content }));
      const r = await post<Reply>('/api/assistant', { messages: history });
      setLines([...next, { role: 'assistant', content: r.reply, links: r.links, handoff: r.handoff }]);
    } catch {
      setLines([...next, { role: 'assistant', content: 'I could not answer just now. Please try again, or chat with our team.', handoff: true }]);
    } finally { setBusy(false); }
  };
  const submit = (e: FormEvent) => { e.preventDefault(); ask(draft); };

  return (
    <>
      <div className="chat-body">
        {lines.map((l, i) => (
          <div key={i} className={`chat-msg ${l.role === 'user' ? 'me' : 'them'}`}>
            <div className="chat-bubble" style={{ whiteSpace: 'pre-line' }}>{l.content}</div>
            {l.links && l.links.length > 0 && (
              <div className="ast-links">{l.links.map((k) => <Link key={k.to} to={k.to} className="ast-link" onClick={onNavigate}>{k.label}</Link>)}</div>
            )}
            {l.handoff && <button type="button" className="ast-link ast-team" onClick={onTeam}>Chat with our team</button>}
          </div>
        ))}
        {busy && <div className="chat-msg them"><div className="chat-bubble ast-typing"><i /><i /><i /></div></div>}
        {lines.length === 1 && <div className="chat-chips">{CHIPS.map((c) => <button key={c} onClick={() => ask(c)}>{c}</button>)}</div>}
        <div ref={end} />
      </div>
      <form className="chat-compose" onSubmit={submit}>
        <div className="chat-row">
          <textarea rows={1} placeholder="Ask a question…" value={draft} maxLength={600} onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(draft); } }} />
          <button type="submit" className="chat-send" disabled={busy || !draft.trim()} aria-label="Send">
            {busy ? <Spinner /> : <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><path d="M3.4 20.4 21 12 3.4 3.6 3.3 10l12.4 2-12.4 2z" /></svg>}
          </button>
        </div>
        <div className="chat-foot">Automated assistant. For a specific order or payment, chat with our team. Never share your MoMo PIN or card details.</div>
      </form>
    </>
  );
}
