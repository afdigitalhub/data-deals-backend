// Floating "Join our channel" WhatsApp button on every page, with a small speech bubble that greets people when they arrive.
import { useEffect, useState } from 'react';
import { useLocation } from '../lib/router';
import { useApp } from '../lib/app-state';
import { safeStorage } from '../lib/api';
import { IcWhatsApp } from './icons';

const KEY = 'aig-channel-joined';

// A store page (or the receipt of a store order) shows the store owner's own WhatsApp group, never the AIG Data one.
let override: string | null | undefined;
const listeners = new Set<() => void>();
/** Call from a page: pass the store's group link (or '' for none) while it is shown. Cleared when the page goes. */
export function useChannelOverride(url: string | null | undefined) {
  useEffect(() => {
    if (url === undefined) return;
    override = url || '';
    listeners.forEach((f) => f());
    return () => { override = undefined; listeners.forEach((f) => f()); };
  }, [url]);
}

/** On store pages the owner's own group is passed in as `url`; the shop's own channel is never shown there. */
export function ChannelFab({ url: own }: { url?: string | null } = {}) {
  const { config, agent } = useApp();
  const { path } = useLocation();
  const [ov, setOv] = useState(override);
  useEffect(() => { const f = () => setOv(override); listeners.add(f); return () => { listeners.delete(f); }; }, []);
  const onStore = path.startsWith('/store/');
  // Resellers never see the AIG Data group, on their dashboard or anywhere else.
  const url = own !== undefined ? own : ov !== undefined ? (ov || null) : onStore || agent?.isSubAgent ? null : config?.business?.whatsappChannel;
  const [seen, setSeen] = useState(() => !!safeStorage().get(KEY));
  const [bubble, setBubble] = useState(false);
  useEffect(() => {
    if (!url || seen) return;
    const a = window.setTimeout(() => setBubble(true), 1800);
    const b = window.setTimeout(() => setBubble(false), 9500);
    return () => { clearTimeout(a); clearTimeout(b); };
  }, [url, seen]);
  if (!url) return null;
  return (
    <div className="chan-fab">
      {bubble && <span className="chan-bubble" role="status">{ov ? 'Join our WhatsApp group' : 'Join our WhatsApp channel for more updates'}</span>}
      <a href={url} target="_blank" rel="noopener noreferrer" className="chan-btn" aria-label="Join our WhatsApp channel" onClick={() => { safeStorage().set(KEY, '1'); setSeen(true); setBubble(false); }}>
        <IcWhatsApp width={30} height={30} />
        {!seen && <i className="chan-dot" aria-hidden="true">!</i>}
      </a>
    </div>
  );
}
