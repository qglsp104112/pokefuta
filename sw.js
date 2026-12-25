// アプリ本体を端末に保存して、圏外でも開けるようにする
const CACHE = 'pokefuta-v1';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'spots.js', 'manifest.webmanifest', 'icon-180.png',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css', 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES)));
});

// まず通信して最新版を使い、失敗したら保存した版を使う
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== location.origin && url.host !== 'unpkg.com') return; // 地図画像は保存しない
  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          event.waitUntil(caches.open(CACHE).then((cache) => cache.put(event.request, copy)));
        }
        return response;
      })
      .catch(() => caches.match(event.request, { ignoreSearch: true }))
  );
});
