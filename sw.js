// Service worker: guarda los archivos de la app para que funcione sin conexión.
// No toca datos: los movimientos viven en IndexedDB, no en la caché.
// Cambia VERSION en cada actualización para que el móvil descargue la nueva versión.
const VERSION = 'v6';
const FILES = [
  './', './index.html', './app.css', './manifest.webmanifest',
  './js/app.js', './js/db.js', './js/money.js', './js/parse.js', './js/xls.js', './js/loans.js', './js/crypto.js', './js/charts.js', './js/plan.js', './js/wealth.js', './js/theme.js',
  './icons/icon-180.png', './icons/icon-192.png', './icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || fetch(e.request)));
});
