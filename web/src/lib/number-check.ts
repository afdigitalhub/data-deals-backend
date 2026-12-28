// "This page also checks by itself": while the network has not answered, the page asks again a few times, then stops.
import { useEffect, useRef } from 'react';
const EVERY_MS = 12_000, TIMES = 6;
/** Runs `again` while `waiting` is true, at most six times. A new `key` (another number) starts the count from zero. */
export function useAskAgain(waiting: boolean, key: string, again: () => Promise<void>) {
  const n = useRef({ key, count: 0 }); const fn = useRef(again); fn.current = again;
  if (n.current.key !== key) n.current = { key, count: 0 };
  useEffect(() => {
    if (!waiting) return;
    let on = true, t = 0;
    const next = () => { if (on && n.current.count < TIMES) t = window.setTimeout(async () => { n.current.count++; if (document.visibilityState === 'visible') await fn.current().catch(() => {}); next(); }, EVERY_MS); };
    next(); return () => { on = false; clearTimeout(t); };
  }, [waiting, key]);
}
