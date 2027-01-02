// AIG Data Solution service worker. Caches ONLY the public app shell (hashed JS/CSS, icons).
// Never caches API responses, account data, payment pages or admin content.
const VERSION = '__VERSION__';
const SHELL = `dd-shell-${VERSION}`;
const a2 = (t, r) => new Response(t, { status: r.status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const ASSETS = __ASSETS__;
// Some phones have no storage for saved pages (an iPhone in Lockdown Mode). There we step aside and every page comes straight from the internet.
const SAVES = typeof caches !== 'undefined';
self.addEventListener('install', (e) => {
  if (!SAVES) { e.waitUntil(self.skipWaiting()); return; }
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll([...ASSETS, '/icons/icon-192.png', '/manifest.webmanifest', '/theme.js'])).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  if (!SAVES) { e.waitUntil(self.clients.claim()); return; }
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== SHELL).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  if (!SAVES) return;
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/admin')) return; // always network
  if (url.pathname === '/theme.js') {
    // Tiny script the page waits for before it paints: serve the saved copy at once, refresh it quietly.
    e.respondWith(caches.open(SHELL).then(async (c) => { const hit = await c.match(e.request); const net = fetch(e.request).then((r) => { if (r && r.ok) c.put(e.request, r.clone()); return r; }).catch(() => null); return hit || (await net) || new Response('', { headers: { 'Content-Type': 'text/javascript' } }); }));
    return;
  }
  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/')) {
    e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request)));
    return;
  }
  if (e.request.mode === 'navigate') {
    // Fresh page when the server answers quickly. When the server is slow or asleep (a free host wakes up in 30-60 seconds),
    // open the last saved copy of the page at once so the app and its opening screen appear without waiting.
    const OFFLINE = () => new Response('<!doctype html><meta name=viewport content="width=device-width"><body style="font-family:sans-serif;padding:32px;text-align:center"><h2>You are offline</h2><p>Check your internet connection and try again.</p>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    const KEY = url.origin + url.pathname;
    e.respondWith((async () => {
      const cache = await caches.open(SHELL).catch(() => null); if (!cache) return fetch(e.request);
      const net = fetch(e.request).then((res) => {
        if (res && res.ok) {
          const a = res.clone();
          // The staff area is never saved.
          a.text().then((t) => { if (t.includes('name="dd-ab"')) return; return cache.put(KEY, a2(t, res)).then(() => cache.put(url.origin + '/__shell', a2(t, res))); }).catch(() => {});
        }
        return res;
      });
      const saved = async () => (await cache.match(KEY)) || (await cache.match(url.origin + '/__shell'));
      const slow = new Promise((resolve) => setTimeout(async () => resolve(await saved()), 1500));
      try {
        const first = await Promise.race([net, slow]);
        if (first) return first;
        return await net;
      } catch (_) {
        return (await saved()) || OFFLINE();
      }
    })());
  }
});

// ---------- Phone notifications ----------
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { title: 'AIG Data Solution', body: e.data ? e.data.text() : '' }; }
  const title = d.title || 'AIG Data Solution';
  e.waitUntil(self.registration.showNotification(title, {
    body: d.body || '',
    icon: d.icon || '/icons/icon-192.png',
    badge: d.badge || '/icons/badge-72.png',
    tag: d.tag || undefined,
    renotify: !!d.tag,
    ...(d.ring ? { requireInteraction: true, vibrate: [900, 300, 900, 300, 900, 300, 900, 300, 900, 300, 900] } : {}),
    data: { url: d.url || '/' },
    actions: d.tag === 'daily' || d.tag === 'reminder' ? [{ action: 'open', title: 'Buy now' }, { action: 'settings', title: 'Notification settings' }] : [],
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const target = e.action === 'settings' ? '/notifications' : (e.notification.data && e.notification.data.url) || '/';
  const url = new URL(target, self.location.origin);
  if (url.origin !== self.location.origin) return; // only ever open our own site
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const c of list) {
      if (c.url.startsWith(self.location.origin) && 'focus' in c) {
        // Go to the exact page; if this window cannot be moved, open the page in a new one instead of dropping to the homepage.
        return c.navigate(url.href).then((w) => (w || c).focus()).catch(() => self.clients.openWindow(url.href));
      }
    }
    return self.clients.openWindow(url.href);
  }));
});
