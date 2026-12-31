// Only public command-center assets belong here. Auth and provider requests
// never pass through this cache, even if they share the same origin later.
const cacheName = 'goliath-shell-20261231b';
const base = self.registration.scope;
const assets = ['index.html', 'style.css', 'logo.png', 'records.js', 'adapter.js',
  'github-repositories.js', 'local-models.js', 'devices.js', 'chat.js',
  'command-display.js', 'dashboard.js'].map(name => new URL(name, base).href);

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache =>
    cache.addAll(assets.map(url => new Request(url, { cache: 'reload', credentials: 'omit' })))));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('goliath-shell-') && key !== cacheName) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  url.search = url.hash = '';
  const key = url.href === base ? assets[0] : url.href;
  if (!assets.includes(key)) return;
  event.respondWith((async () => {
    try {
      const response = await fetch(request);
      if (response.ok || response.status < 500) return response;
    } catch { /* Fall through to the installed application. */ }
    const cache = await caches.open(cacheName);
    return await cache.match(key) || Response.error();
  })());
});
