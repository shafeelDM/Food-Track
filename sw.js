'use strict';

// Lets the tracker open with no signal. Online, it always uses the newest files;
// offline (or on a very slow connection) it falls back to the saved copy.
const CACHE = 'food-tracker-simple';
const FILES = [
  './', // not index.html: many hosts redirect it here, and a saved redirect fails offline
  'style.css',
  'backup.js',
  'app.js',
  'manifest.webmanifest',
  'icons/icon.svg',
  'icons/icon-180.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(FILES.map((f) => new Request(f, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== location.origin) return;

  // 'no-cache' asks the host whether a file changed, so updates show up straight away.
  const fresh = fetch(request, { cache: 'no-cache' }).then(async (response) => {
    if (response.ok) await (await caches.open(CACHE)).put(request, response.clone());
    return response;
  });
  event.waitUntil(fresh.catch(() => {}));

  const saved = () => caches.match(request, { ignoreSearch: true });
  const slow = new Promise((resolve) => setTimeout(resolve, 2500)).then(saved);
  event.respondWith(
    Promise.race([fresh, slow.then((hit) => hit ?? fresh)]).catch(
      async () => (await saved()) ?? Response.error()
    )
  );
});
