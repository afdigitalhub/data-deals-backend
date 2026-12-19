// Anonymous "someone is on the site" ping for the live visitors count. A random id lives in this browser only;
// the server keeps a hash of it and nothing else (no IP, no device details).
import { useEffect } from 'react';
import { post, safeStorage } from './api';

function visitorId() {
  const s = safeStorage();
  let v = s.get('aig_vid');
  if (!v || !/^[A-Za-z0-9_-]{16,64}$/.test(v)) {
    const a = new Uint8Array(18); crypto.getRandomValues(a);
    v = Array.from(a, (b) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'[b & 63]).join('');
    s.set('aig_vid', v);
  }
  return v;
}

export function usePresence(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    const vid = visitorId();
    const ping = () => { if (document.visibilityState === 'visible') post('/api/public/presence', { vid }).catch(() => {}); };
    ping();
    const t = window.setInterval(ping, 60_000);
    document.addEventListener('visibilitychange', ping);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', ping); };
  }, [enabled]);
}
