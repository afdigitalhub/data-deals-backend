// TEMPO's bell: shows a call or a reminder on the phone, even when TEMPO is closed. It keeps no pages and no data.
self.addEventListener('install', () => self.skipWaiting()); self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('push', (e) => {
  let d = {}; try { d = e.data.json(); } catch { return; }
  e.waitUntil((async () => {
    const open = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).filter((c) => c.visibilityState === 'visible');
    if (d.kind === 'call') {
      open.forEach((c) => c.postMessage({ kind: 'call', id: d.id, text: d.text }));
      await self.registration.showNotification('TEMPO is calling you', { body: d.text ? d.text : 'Tap to answer.', tag: 'call-' + d.id, renotify: true, requireInteraction: true, silent: open.length > 0, ...(open.length ? {} : { vibrate: [1000, 350, 1000, 350, 1000, 350, 1000, 350, 1000, 350, 1000] }), icon: '/icons/tempo-192.png', badge: '/icons/tempo-badge.png', data: d, actions: [{ action: 'answer', title: 'Answer' }, { action: 'stop', title: 'Not now' }] });
    } else if (d.kind === 'remind') await self.registration.showNotification('TEMPO: it is time', { body: d.text, tag: 'remind-' + d.id, requireInteraction: true, vibrate: [400, 200, 400], icon: '/icons/tempo-192.png', badge: '/icons/tempo-badge.png', data: d });
  })());
});
self.addEventListener('notificationclick', (e) => {
  const d = e.notification.data || {}; e.notification.close();
  e.waitUntil((async () => {
    if (d.kind === 'call' && e.action === 'stop') { await fetch('/api/tempo/calls/' + d.id + '/end', { method: 'POST', credentials: 'same-origin', headers: { 'X-Requested-With': '3dinteractive', 'Content-Type': 'application/json' }, body: '{"how":"cancelled"}' }).catch(() => {}); return; }
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true }); const w = all[0];
    if (w) { await w.focus().catch(() => {}); w.postMessage(d.kind === 'call' ? { kind: 'call', id: d.id, text: d.text } : { kind: 'remind' }); } else await self.clients.openWindow(d.kind === 'call' ? '/?call=' + d.id : '/');
  })());
});
