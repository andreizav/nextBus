// Opens the app without internet. Bus times are never cached: /api always goes to the network.
const CACHE = 'nextbus-shell-v1';
const MAX_FILES = 40;

async function savePage(cache, response) {
  const html = await response.clone().text();
  await cache.put('/', response);
  const files = [...html.matchAll(/(?:src|href)="([\w./-]+\.(?:js|css))"/g)].map((m) => new URL(m[1], location.origin).pathname);
  await Promise.all(files.map(async (file) => (await cache.match(file)) || cache.add(file)));
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    Promise.all([caches.open(CACHE), fetch('/', { cache: 'no-store' })])
      .then(([cache, page]) => savePage(cache, page))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api')) return;

  if (request.mode === 'navigate' && url.pathname === '/') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            event.waitUntil(caches.open(CACHE).then((cache) => savePage(cache, copy)));
          }
          return response;
        })
        .catch(() => caches.match('/'))
    );
    return;
  }

  // File names contain a hash of the content, so a saved file is never out of date.
  if (/-[A-Z0-9]{8}\.(js|css)$/.test(url.pathname)) {
    event.respondWith(
      caches.open(CACHE).then(async (cache) => {
        const saved = await cache.match(url.pathname);
        if (saved) return saved;
        const response = await fetch(request);
        if (response.ok && !response.headers.get('content-type')?.includes('html')) {
          await cache.put(url.pathname, response.clone());
          const keys = (await cache.keys()).filter((key) => new URL(key.url).pathname !== '/');
          await Promise.all(keys.slice(0, Math.max(0, keys.length - MAX_FILES)).map((key) => cache.delete(key)));
        }
        return response;
      })
    );
  }
});
