const offlinePage = '/offline.html';
const offlineStyles = '/offline.css';
const shellCache = 'syncclipboard-offline-v1';
const mediaCache = 'syncclipboard-playback-v1';
const mediaFileLimit = 32 * 1024 ** 2;
const mediaCacheEntries = 2;
const mediaMaxAge = 24 * 60 * 60_000;
const mediaWrites = new Map();
const playbackPath = /^\/api\/history\/File\/[a-f0-9]{64}\/inline$/i;
const cacheScopePattern = /^[a-f0-9]{64}$/;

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

async function cachedRange(cached, range) {
  const blob = await cached.blob();
  const bounds = /^bytes=(\d{0,15})-(\d{0,15})$/.exec(range);
  const start = bounds?.[1] ? Number(bounds[1]) : Math.max(0, blob.size - Number(bounds?.[2]));
  const end = bounds?.[1] && bounds[2] ? Math.min(Number(bounds[2]), blob.size - 1) : blob.size - 1;
  if (!bounds || start > end) {
    return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + blob.size } });
  }
  const headers = new Headers(cached.headers);
  headers.set('Accept-Ranges', 'bytes');
  headers.set('Content-Range', 'bytes ' + start + '-' + end + '/' + blob.size);
  headers.set('Content-Length', String(end - start + 1));
  return new Response(blob.slice(start, end + 1, blob.type), { status: 206, headers });
}

async function readMedia(cache, key, range, scope) {
  try {
    const cached = await cache.match(key);
    if (!cached) return;
    if (Date.now() - Number(cached.headers.get('X-SyncClipboard-Cached-At')) >= mediaMaxAge) {
      await cache.delete(key);
      return;
    }
    // A shared browser may still have the bytes after its WebUI session has ended.
    const auth = await fetch('/api/session', { cache: 'no-store', credentials: 'same-origin' });
    if (!auth.ok || (await auth.json()).session?.thumbnailScope !== scope) return;
    return range ? await cachedRange(cached, range) : cached;
  } catch {
    // Browser storage and session validation can fail. Use the normal media route.
  }
}

function rememberMedia(cache, key, response) {
  const length = Number(response.headers.get('content-length'));
  if (response.status !== 200 || !response.body || !Number.isSafeInteger(length) || length <= 0 || length > mediaFileLimit
    || !/^(?:audio|video)\//i.test(response.headers.get('content-type') || '')
    || mediaWrites.has(key) || mediaWrites.size >= mediaCacheEntries) return;
  const headers = new Headers(response.headers);
  headers.set('X-SyncClipboard-Cached-At', String(Date.now()));
  const body = response.clone().body;
  const saved = cache.put(key, new Response(body, { headers })).then(async () => {
    const keys = await cache.keys();
    await Promise.all(keys.slice(0, Math.max(0, keys.length - mediaCacheEntries)).map((entry) => cache.delete(entry)));
  }).catch(() => {}).finally(() => mediaWrites.delete(key));
  mediaWrites.set(key, saved);
  return saved;
}

async function loadMedia(request, url, scope) {
  const cache = await caches.open(mediaCache).catch(() => null);
  const key = url.href;
  const range = request.headers.get('X-Clipboard-Playback') === 'fallback' ? null : request.headers.get('Range');
  const cached = cache && await readMedia(cache, key, range, scope);
  if (cached) return { response: cached };
  const response = await fetch(request);
  return { response, saved: cache && rememberMedia(cache, key, response) };
}

self.addEventListener('message', (event) => {
  const scope = event.data?.clearPlayback;
  if (typeof scope !== 'string' || !cacheScopePattern.test(scope)) return;
  const belongsToScope = (url) => new URL(url).searchParams.get('playback') === scope;
  event.waitUntil((async () => {
    await Promise.all([...mediaWrites].filter(([url]) => belongsToScope(url)).map(([, saved]) => saved));
    const cache = await caches.open(mediaCache);
    const keys = await cache.keys();
    await Promise.all(keys.filter((key) => belongsToScope(key.url)).map((key) => cache.delete(key)));
  })().catch(() => {}));
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  const scope = url.searchParams.get('playback');
  const mediaRequest = ['audio', 'video'].includes(event.request.destination)
    || event.request.headers.get('X-Clipboard-Playback') === 'fallback';
  if (event.request.method === 'GET' && mediaRequest && playbackPath.test(url.pathname) && scope && cacheScopePattern.test(scope)) {
    const playback = loadMedia(event.request, url, scope);
    event.respondWith(playback.then(({ response }) => response));
    event.waitUntil(playback.then(({ saved }) => saved).catch(() => {}));
    return;
  }
  if (event.request.mode === 'navigate' && url.pathname === '/') {
    event.respondWith(fetch(event.request).catch(() => caches.match(offlinePage)));
  } else if (url.pathname === offlineStyles) {
    event.respondWith(caches.match(offlineStyles).then((response) => response ?? fetch(event.request)));
  }
});
