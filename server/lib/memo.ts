// Tiny in-memory cache for public, identical-for-everyone data. Many visitors in the same few seconds share ONE database read.
const store = new Map<string, { at: number; v: unknown; p?: Promise<unknown> }>();

export async function memo<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const e = store.get(key);
  if (e && e.p) return e.p as Promise<T>;                    // someone is already loading it: wait for that
  if (e && now - e.at < ttlMs) return e.v as T;
  const p = fn().then((v) => { store.set(key, { at: Date.now(), v }); return v; },
    (err) => { if (e && 'v' in e) store.set(key, { at: e.at, v: e.v }); else store.delete(key); throw err; });
  store.set(key, { at: e?.at ?? 0, v: e?.v, p });
  return p;
}
export function clearMemo(prefix = '') { for (const k of store.keys()) if (k.startsWith(prefix)) store.delete(k); }
