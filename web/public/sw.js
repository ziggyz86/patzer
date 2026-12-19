// Patzer service worker: Web Push only. No offline or app-shell caching —
// every page load still comes from the server. The server decides what to
// send and when (it skips games you have open in front of you); this file
// only shows the notification and opens the right page on a tap.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { body: event.data ? event.data.text() : '' }; }
  const title = data.title || 'Patzer';
  event.waitUntil(self.registration.showNotification(title, {
    body: data.body || '',
    // One tag per game: a newer notification replaces the older one, and
    // renotify still makes it ring.
    tag: data.tag || 'patzer',
    renotify: !!data.tag,
    icon: '/icon-192.png',
    data: { url: data.url || '/' },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || '/', self.location.origin);
  event.waitUntil((async () => {
    const tabs = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    // Already open on that page: bring it forward. Else reuse any Patzer tab.
    const exact = tabs.find((c) => new URL(c.url).pathname + new URL(c.url).search === target.pathname + target.search);
    if (exact) return exact.focus();
    const any = tabs.find((c) => new URL(c.url).origin === target.origin);
    if (any) {
      await any.focus();
      return any.navigate(target.href).catch(() => self.clients.openWindow(target.href));
    }
    return self.clients.openWindow(target.href);
  })());
});
