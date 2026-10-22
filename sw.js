/* HEALME ServiceWorker
 * Кэширует оболочку приложения и позволяет открыть интерфейс без сети.
 */
const CACHE = 'healme-shell-v4';
const APP_SHELL = [
  './',
  './index.html',
  './css/styles.css',
  './js/app.js',
  './js/data.js',
  './js/db.js',
  './js/mcp-actions.js',
  './js/mcp-bridge.js',
  './js/shared-worker.js',
  './assets/logo-dark.png',
  './assets/logo-white.png'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(cache => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(key => key !== CACHE).map(key => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);
  // MCP-мост работает на другом порту (127.0.0.1:7788): не перехватываем его
  // EventSource/POST и вообще не трогаем чужие источники.
  if (url.origin !== self.location.origin || url.pathname.endsWith('/events')) return;

  event.respondWith(
    caches.match(event.request).then(cached => {
      if (cached) return cached;

      return fetch(event.request)
        .then(response => {
          if (!response || response.status !== 200 || response.type === 'opaque') return response;
          const copy = response.clone();
          caches.open(CACHE).then(cache => cache.put(event.request, copy));
          return response;
        })
        .catch(() => caches.match('./index.html'));
    })
  );
});
