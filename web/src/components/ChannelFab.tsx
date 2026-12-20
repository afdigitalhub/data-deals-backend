// Floating "Join our channel" WhatsApp button on every page, with a small speech bubble that greets people when they arrive.
import { useEffect, useState } from 'react';
import { useApp } from '../lib/app-state';
import { safeStorage } from '../lib/api';
import { IcWhatsApp } from './icons';

const KEY = 'aig-channel-joined';

export function ChannelFab() {
  const { config } = useApp();
  const url = config?.business?.whatsappChannel;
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
      {bubble && <span className="chan-bubble" role="status">Join our channel!</span>}
      <a href={url} target="_blank" rel="noopener noreferrer" className="chan-btn" aria-label="Join our WhatsApp channel" onClick={() => { safeStorage().set(KEY, '1'); setSeen(true); setBubble(false); }}>
        <IcWhatsApp width={30} height={30} />
        {!seen && <i className="chan-dot" aria-hidden="true">!</i>}
      </a>
    </div>
  );
}
