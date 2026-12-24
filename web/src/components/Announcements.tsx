// Announcement banners the owner writes for agents and resellers. Shown at the top of their dashboards.
import { useEffect, useState } from 'react';
import { get, safeStorage } from '../lib/api';
import { Link } from '../lib/router';

export interface Announcement { id: string; title: string; text: string; tone: 'green' | 'gold' | 'blue' | 'red'; linkLabel?: string | null; linkUrl?: string | null }

export function AnnouncementCard({ a, onClose }: { a: Announcement; onClose?: () => void }) {
  const link = a.linkUrl ? (a.linkUrl.startsWith('/') ? <Link to={a.linkUrl} className="ann-link">{a.linkLabel || 'Open'} →</Link> : <a href={a.linkUrl} className="ann-link" target="_blank" rel="noopener noreferrer">{a.linkLabel || 'Open'} →</a>) : null;
  return (
    <div className={`ann ann-${a.tone}`} role="status">
      <svg className="ann-ic" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 11v2a1 1 0 0 0 1 1h2l5 4V6L6 10H4a1 1 0 0 0-1 1z" /><path d="M15.5 8.5a5 5 0 0 1 0 7M18 6a8.5 8.5 0 0 1 0 12" /></svg>
      <div className="ann-body">{a.title && <b>{a.title}</b>}<span>{a.text}</span>{link}</div>
      {onClose && <button type="button" className="ann-x" aria-label="Hide this announcement" onClick={onClose}>×</button>}
    </div>
  );
}

const keyOf = (a: Announcement) => `dd_ann_${a.id}_${(a.title + a.text).length}`;

export function AgentAnnouncements({ url = '/api/agent/announcements' }: { url?: string } = {}) {
  const [items, setItems] = useState<Announcement[]>([]);
  const [hidden, setHidden] = useState<Record<string, boolean>>({});
  useEffect(() => {
    get(url).then((r) => {
      const list: Announcement[] = r.items || [];
      setItems(list);
      const h: Record<string, boolean> = {};
      for (const a of list) { try { if (safeStorage().get(keyOf(a))) h[a.id] = true; } catch { /* ignore */ } }
      setHidden(h);
    }).catch(() => {});
  }, []);
  const shown = items.filter((a) => !hidden[a.id]);
  if (!shown.length) return null;
  return <div className="ann-list">{shown.map((a) => <AnnouncementCard key={a.id} a={a} onClose={() => { try { safeStorage().set(keyOf(a), '1'); } catch { /* ignore */ } setHidden({ ...hidden, [a.id]: true }); }} />)}</div>;
}
