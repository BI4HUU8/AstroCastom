/**
 * Service worker: офлайн-робота та SPA-фолбек.
 * Стратегія «спершу мережа»: під час розробки завжди свіжі файли,
 * без мережі — останні збережені копії.
 */
const VERSION = 'astro-native-v2';
const SHELL = [
  './',
  './index.html',
  './admin.html',
  './compon.js',
  './base.json',
  './components.json',
  './astro/runtime.js',
  './astro/compiler.js',
  './astro.config.js',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(VERSION).then((cache) => Promise.allSettled(SHELL.map((u) => cache.add(u)))).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

async function networkFirst(request, cacheKey = request) {
  const cache = await caches.open(VERSION);
  try {
    const res = await fetch(request, { cache: 'no-cache' });
    if (res.ok && res.type === 'basic') cache.put(cacheKey, res.clone());
    else if (res.status === 404) cache.delete(cacheKey);
    return res;
  } catch (err) {
    const hit = await cache.match(cacheKey, { ignoreSearch: false });
    if (hit) return hit;
    throw err;
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin || url.pathname.includes('/__astro/') || url.pathname.includes('/__admin/')) return;
  // exports/ — окремий згенерований статичний сайт: без SPA-фолбеку й кешу оболонки
  if (url.pathname.startsWith(new URL('./exports/', self.registration.scope).pathname)) return;

  // Будь-яка навігація без розширення файлу → оболонка застосунку (працює на будь-якому статичному хостингу)
  if (request.mode === 'navigate' && !/\.[a-z0-9]{1,8}$/i.test(url.pathname)) {
    const shell = new URL('./index.html', self.registration.scope).href;
    event.respondWith(networkFirst(shell, shell));
    return;
  }
  event.respondWith(networkFirst(request));
});
