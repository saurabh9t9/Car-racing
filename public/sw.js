
const SHELL_CACHE = 'turbo-drifter-shell-v2';

const STATIC_ASSETS = [
  '/',
  '/manifest.json',
  '/icons/android-chrome-192x192.png',
  '/icons/android-chrome-512x512.png',
  '/icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(STATIC_ASSETS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter(
              (key) =>
                key.startsWith('turbo-drifter-shell-') &&
                key !== SHELL_CACHE,
            )
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;

  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Only handle requests from this application.
  if (url.origin !== self.location.origin) return;

  // Never intercept partial-content or range requests.
  // Important for large GLB models and media assets.
  if (
    request.headers.has('range') ||
    request.headers.has('if-range')
  ) {
    return;
  }

  // Never cache API, WebSocket, or 3D model requests.
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/ws') ||
    url.pathname.startsWith('/models/') ||
    url.pathname.startsWith('/optimized-models/')
  ) {
    return;
  }

  // Navigation requests: network first, cached homepage as fallback.
  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          const response = await fetch(request);

          if (response.status === 200) {
            try {
              const cache = await caches.open(SHELL_CACHE);
              await cache.put('/', response.clone());
            } catch (error) {
              console.warn('[SW] Navigation cache skipped:', error);
            }
          }

          return response;
        } catch (error) {
          const cached = await caches.match('/');
          if (cached) return cached;

          throw error;
        }
      })(),
    );

    return;
  }

  const isCacheable =
    url.pathname.startsWith('/assets/') ||
    url.pathname.startsWith('/icons/');

  if (!isCacheable) return;

  event.respondWith(
    (async () => {
      const cached = await caches.match(request);

      if (cached) return cached;

      const response = await fetch(request);

      // Cache only complete HTTP 200 responses.
      if (
        response.status === 200 &&
        response.ok &&
        !response.headers.has('content-range')
      ) {
        try {
          const cache = await caches.open(SHELL_CACHE);
          await cache.put(request, response.clone());
        } catch (error) {
          console.warn('[SW] Asset cache skipped:', request.url, error);
        }
      }

      return response;
    })(),
  );
});
