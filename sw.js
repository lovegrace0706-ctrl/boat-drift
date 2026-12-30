// 저장해 둔 화면을 먼저 보여 주고, 인터넷이 되면 새 버전을 받아 다음에 열 때 쓴다.
const CACHE = 'boat-drift';
const FONTS = ['Regular', 'Medium', 'Bold', 'ExtraBold'].map(w => `fonts/Pretendard-${w}.subset.woff2`);
const FILES = ['./', 'app.js', 'drift.js', 'boat.webp', 'manifest.webmanifest', 'icon-180.png', 'icon-512.png', ...FONTS];

async function refresh() {
  const got = await Promise.all(FILES.map(f => fetch(f, { cache: 'no-cache' })));
  if (got.some(r => !r.ok)) throw new Error('일부 파일을 받지 못함');
  const cache = await caches.open(CACHE);
  await Promise.all(FILES.map((f, i) => cache.put(f, got[i])));
}

self.addEventListener('install', e => e.waitUntil(refresh().then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.open(CACHE).then(c => c.match(e.request, { ignoreSearch: true })).then(r => r || fetch(e.request)));
  if (e.request.mode === 'navigate') e.waitUntil(refresh().catch(() => {}));
});
