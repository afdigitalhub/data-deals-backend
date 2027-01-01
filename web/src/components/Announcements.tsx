// Announcement banners the owner writes for agents and resellers. Shown at the top of their dashboards.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { get, safeStorage } from '../lib/api';
import { useApp } from '../lib/app-state';
import { Link, useLocation } from '../lib/router';

export interface Announcement { id: string; title: string; text: string; tone: 'green' | 'gold' | 'blue' | 'red'; show?: 'bar' | 'popup'; linkLabel?: string | null; linkUrl?: string | null }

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
      const list: Announcement[] = (r.items || []).filter((a: Announcement) => a.show !== 'popup');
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

/** The box itself. The admin page shows the same one as a preview. */
export function PopupCard({ a, onLater, onDone, preview }: { a: Announcement; onLater?: () => void; onDone?: () => void; preview?: boolean }) {
  const btn = a.linkLabel || 'Open'; const first = useRef<HTMLDivElement>(null); useEffect(() => { if (!preview) first.current?.focus({ preventScroll: true }); }, [preview]);
  const go = !a.linkUrl ? null : preview ? <span className="annp-go">{btn}</span> : a.linkUrl.startsWith('/') ? <Link to={a.linkUrl} className="annp-go" onClick={onDone}>{btn}</Link> : <a href={a.linkUrl} className="annp-go" target="_blank" rel="noopener noreferrer" onClick={onDone}>{btn}</a>;
  return (
    <div ref={first} className={`annp annp-${a.tone}`} {...(preview ? {} : { tabIndex: -1, role: 'dialog', 'aria-modal': true, 'aria-labelledby': 'annp-h' })}>
      <div className="annp-top">
        <span className="annp-ic"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 11v2a1 1 0 0 0 1 1h2l5 4V6L6 10H4a1 1 0 0 0-1 1z" /><path d="M15.5 8.5a5 5 0 0 1 0 7M18 6a8.5 8.5 0 0 1 0 12" /></svg></span>
        <b id={preview ? undefined : 'annp-h'}>{a.title || 'Announcement'}</b>
        {!preview && <button type="button" className="annp-x" aria-label="Close" onClick={onDone}><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg></button>}
      </div>
      <p className="annp-text">{a.text}</p>
      <div className="annp-acts">
        {go ? <>{preview ? <span className="annp-later">Maybe later</span> : <button type="button" className="annp-later" onClick={onLater}>Maybe later</button>}{go}</> : preview ? <span className="annp-go">Okay</span> : <button type="button" className="annp-go" onClick={onDone}>Okay</button>}
      </div>
    </div>
  );
}

const PUBLIC_AT = ['/', '/data-bundles', '/express', '/instant', '/account'];
/** Opens once for each person, one at a time. "Maybe later" brings it back the next day. New words bring it back for everybody. */
export function AnnouncementPopup() {
  const { path } = useLocation(); const { user, userLoaded, agent } = useApp(); const [a, setA] = useState<Announcement | null>(null);
  const url = !userLoaded ? null : path === '/agent' && agent?.status === 'active' ? '/api/agent/announcements' : PUBLIC_AT.includes(path) ? '/api/public/announcements' : null;
  useEffect(() => {
    setA(null); if (!url) return; let live = true; let t = 0;
    get<{ items: Announcement[] }>(url).then((r) => {
      const next = (r.items || []).find((x) => { if (x.show !== 'popup') return false; let k: string | null = null; try { k = safeStorage().get(popKey(x)); } catch { /* ignore */ } return !k || (k !== '1' && Number(k) < Date.now()); });
      if (!next) return;
      // Never on top of the opening screen, a payment box or any other box: it waits for its turn.
      const turn = () => { if (!live) return; if (document.querySelector('.modal-backdrop, .fc-backdrop, [aria-modal="true"]') || document.hidden) { t = window.setTimeout(turn, 1500); return; } setA(next); };
      t = window.setTimeout(turn, 2600);
    }).catch(() => {});
    return () => { live = false; window.clearTimeout(t); };
  }, [url, user?.id]);
  const close = (v: string) => { if (a) try { safeStorage().set(popKey(a), v); } catch { /* ignore */ } setA(null); };
  useEffect(() => { if (!a) return; const k = (e: KeyboardEvent) => { if (e.key === 'Escape') close('1'); }; const was = document.body.style.overflow; document.body.style.overflow = 'hidden'; document.addEventListener('keydown', k); return () => { document.body.style.overflow = was; document.removeEventListener('keydown', k); }; }, [a]);
  if (!a) return null;
  const later = () => close(String(Date.now() + 20 * 3600_000));
  return createPortal(<div className="annp-back" onMouseDown={(e) => { if (e.target === e.currentTarget) later(); }}><PopupCard a={a} onLater={later} onDone={() => close('1')} /></div>, document.body);
}
const popKey = (a: Announcement) => { let h = 0; for (const c of `${a.title}|${a.text}|${a.linkUrl ?? ''}`) h = (h * 31 + c.charCodeAt(0)) | 0; return `dd_annp_${a.id}_${h}`; };
