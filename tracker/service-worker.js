/* Greyhill Tracker desktop: service worker.
 * Keeps the app itself (page, scripts, fonts, chart and Excel libraries) on the computer,
 * so the app opens with no internet. Your data is not here: it lives in IndexedDB (local-db.js).
 * Change VERSION on every release so computers pick up the new version.
 */
const VERSION = 'greyhill-tracker-9b96ac40b3';
const SHELL = [
  './', './index.html', './manifest.json', './local-db.js', './sync.js', './unlock.js',
  './stock.json', './icons/icon-192.png', './icons/icon-512.png', './icons/maskable-512.png',
  './lib/chart-4.4.1.umd.min.js', './lib/xlsx-0.18.5.full.min.js', './lib/supabase-js-2.45.4.min.js'
];
const CACHE_HOSTS = ['cdnjs.cloudflare.com', 'cdn.jsdelivr.net', 'fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => Promise.all(SHELL.map(u => c.add(new Request(u, { cache: 'reload' })).catch(() => {})))));
  self.skipWaiting();
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request; if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const same = url.origin === self.location.origin;
  if (!same && !CACHE_HOSTS.includes(url.hostname)) return;   // Supabase API calls always go to the network
  if (req.mode === 'navigate') {                                // the page: newest when online, cached when offline
        // The page: newest copy when online (so updates show at once); the saved copy if the network is down or too slow.
    const net = fetch(req).then(r => { if (r && r.ok) { const c = r.clone(); caches.open(VERSION).then(x => x.put('./index.html', c)); } return r; });
    const slow = new Promise(res => setTimeout(res, 6000)).then(() => caches.match('./index.html'));
    e.respondWith(Promise.race([net.catch(() => caches.match('./index.html')), slow.then(h => h || net)]).then(r => r || net));
    e.waitUntil(net.catch(() => {}));
    return;
  }
  e.respondWith(caches.match(req).then(hit => {                 // everything else: cached first, refreshed in the background
    const net = fetch(req).then(r => { if (r && (r.ok || r.type === 'opaque')) { const c = r.clone(); caches.open(VERSION).then(x => x.put(req, c)); } return r; }).catch(() => hit);
    return hit || net;
  }));
});
