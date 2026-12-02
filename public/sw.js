const offlinePage = '/offline.html';
const offlineStyles = '/offline.css';
const shellCache = 'syncclipboard-offline-v1';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(shellCache).then((cache) => cache.addAll([offlinePage, offlineStyles])).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(
      keys.filter((key) => key.startsWith('syncclipboard-offline-') && key !== shellCache)
        .map((key) => caches.delete(key)),
    )).then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (event.request.mode === 'navigate' && url.pathname === '/') {
    event.respondWith(fetch(event.request).catch(() => caches.match(offlinePage)));
  } else if (url.pathname === offlineStyles) {
    event.respondWith(caches.match(offlineStyles).then((response) => response ?? fetch(event.request)));
  }
});
