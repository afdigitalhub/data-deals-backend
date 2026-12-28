export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string, public details?: Record<string, string>) { super(message); }
}

export async function api<T = any>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  let res: Response;
  // A request that gets stuck (weak signal, or the server restarting) must end with a clear message, never spin for ever.
  // Staff actions that wait for a supplier are allowed longer.
  const stop = new AbortController();
  const limit = path.startsWith('/api/admin') ? 200_000 : method === 'GET' ? 25_000 : 60_000;
  const timer = window.setTimeout(() => stop.abort(), limit);
  let data: any = null;
  try {
    res = await fetch(path, {
      method, signal: stop.signal,
      credentials: 'same-origin',
      headers: { 'X-Requested-With': 'datadeals', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (res.status !== 204) try { data = await res.json(); } catch (e) { if (stop.signal.aborted) throw e; }
  } catch {
    if (!stop.signal.aborted) throw new ApiError(0, 'No connection. Check your internet and try again.', 'network');
    throw new ApiError(0, method === 'GET' ? 'This is taking too long. Check your internet and try again.' : 'This is taking too long. Check your orders first, then try again.', 'timeout');
  } finally { clearTimeout(timer); }
  if (res.status === 204) return null as T;
  if (!res.ok) {
    const e = data?.error;
    // The login has ended while a page was open: tell the app, so it shows the login instead of an error.
    if (res.status === 401 && e?.code === 'unauthenticated') window.dispatchEvent(new Event('dd-signed-out'));
    throw new ApiError(res.status, e?.message || (res.status >= 500 ? 'Something went wrong on our side. Please try again.' : res.status === 429 ? 'Too many tries from your connection. Please wait some minutes, then try again.' : 'That did not work. Please try again.'), e?.code, e?.details);
  }
  return data as T;
}

export const get = <T = any>(p: string, h?: Record<string, string>) => api<T>('GET', p, undefined, h);
export const post = <T = any>(p: string, b: unknown = {}, h?: Record<string, string>) => api<T>('POST', p, b, h);
export const put = <T = any>(p: string, b: unknown = {}) => api<T>('PUT', p, b);
export const patch = <T = any>(p: string, b: unknown = {}) => api<T>('PATCH', p, b);
export const del = <T = any>(p: string) => api<T>('DELETE', p);

export function safeStorage() {
  return {
    get(k: string): string | null { try { return localStorage.getItem(k); } catch { return null; } },
    set(k: string, v: string) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
    remove(k: string) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
  };
}
