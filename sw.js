const CACHE_VERSION = 'danjiki-dojo-v4';
const APP_SHELL = [
  './',
  './index.html',
  './css/styles.css',
  './js/theme-init.js',
  './js/app.js',
  './js/i18n.js',
  './js/storage.js',
  './js/quotaManager.js',
  './js/decisionsApi.js',
  './js/alertSystem.js',
  './js/monitorEngine.js',
  './js/mediaArchive.js',
  './js/locales/en.js',
  './js/locales/zh.js',
  './js/locales/ko.js',
  './js/locales/vi.js',
  './manifest.webmanifest',
  './assets/favicon.svg',
  './assets/icon-192.png',
  './assets/badge-monochrome.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_VERSION)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_VERSION).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

function isCodeAsset(pathname) {
  return (
    pathname.endsWith('/') ||
    pathname.endsWith('.html') ||
    pathname.endsWith('.js') ||
    pathname.endsWith('.css') ||
    pathname.endsWith('.webmanifest')
  );
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  // Strictly restrict caching to our own registration scope (e.g. /neon-ddd/)
  // External APIs (generativelanguage.googleapis.com) are NEVER intercepted or cached.
  if (!url.href.startsWith(self.registration.scope)) {
    return;
  }

  // Network-First for HTML/JS/CSS/manifest prevents mixed-version deploy mismatches
  if (request.mode === 'navigate' || isCodeAsset(url.pathname)) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok && response.type === 'basic') {
            const copy = response.clone();
            const cacheKey = request.mode === 'navigate' ? './index.html' : request;
            event.waitUntil(
              caches
                .open(CACHE_VERSION)
                .then((cache) => cache.put(cacheKey, copy))
                .catch(() => {})
            );
          }
          return response;
        })
        .catch(async () => {
          const fallback = await caches.match(request.mode === 'navigate' ? './index.html' : request);
          return fallback || Response.error();
        })
    );
    return;
  }

  // Cache-First with background waitUntil revalidation for static images/icons
  event.respondWith(
    caches.match(request).then((cached) => {
      const networkFetch = fetch(request)
        .then((response) => {
          if (response && response.ok && response.type === 'basic') {
            const copy = response.clone();
            event.waitUntil(
              caches
                .open(CACHE_VERSION)
                .then((cache) => cache.put(request, copy))
                .catch(() => {})
            );
          }
          return response;
        })
        .catch(() => cached || Response.error());

      if (cached) {
        event.waitUntil(networkFetch.catch(() => {}));
        return cached;
      }
      return networkFetch;
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow('./');
      }
      return undefined;
    })
  );
});
