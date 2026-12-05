/**
 * Service Worker：在线时优先取网络（保证题目是最新的），
 * 断网时回退到缓存，这样地铁上没信号也能继续刷。
 */

const CACHE_NAME = 'quiz-v4';

const ASSETS = [
  './',
  './index.html',
  './style.css',
  './manifest.json',
  './src/app.js',
  './src/store.js',
  './data/index.json',
  './data/cards.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // 页面导航强制走网络：浏览器对没有 Cache-Control 的 HTML 会启发式缓存，
  // 导致改了 index.html 后用户仍拿到旧版引用的旧 JS
  const fetchOptions = request.mode === 'navigate' ? { cache: 'no-store' } : undefined;

  event.respondWith(
    fetch(request, fetchOptions)
      .then((response) => {
        if (response && response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(() =>
        caches.match(request).then((hit) => hit || caches.match('./index.html'))
      )
  );
});
