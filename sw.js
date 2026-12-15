// Service worker: guarda los archivos de la app para que funcione sin conexión.
// No toca datos: los movimientos viven en IndexedDB, no en la caché.
// Cambia VERSION en cada actualización para que el móvil descargue la nueva versión.
const VERSION = 'v9';
// El OCR (unos 6 MB) va en una caché aparte que no se borra al actualizar la app:
// se guarda la primera vez que se usa o al pulsar "Preparar lectura de tiques" en Ajustes.
const OCR_CACHE = 'ocr-v1';
const FILES = [
  './', './index.html', './app.css', './manifest.webmanifest',
  './js/app.js', './js/db.js', './js/money.js', './js/parse.js', './js/xls.js', './js/loans.js', './js/crypto.js', './js/charts.js',
  './js/plan.js', './js/wealth.js', './js/theme.js', './js/voice.js', './js/receipt.js', './js/ocr.js', './js/smartimport.js', './js/lock.js', './privacy.html',
  './icons/icon-180.png', './icons/icon-192.png', './icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== OCR_CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.includes('/vendor/tesseract/')) {
    e.respondWith(caches.open(OCR_CACHE).then(async (c) => {
      const hit = await c.match(e.request, { ignoreSearch: true });
      if (hit) return hit;
      const res = await fetch(e.request);
      if (res.ok) await c.put(e.request, res.clone());
      return res;
    }));
    return;
  }
  // Navegación a la app (raíz o index.html, con o sin ?parámetros): index.html de la caché.
  // Otras páginas (p. ej. privacy.html) se sirven tal cual; antes se devolvía siempre la app y el enlace "no funcionaba".
  const scope = new URL(self.registration.scope).pathname;
  if (e.request.mode === 'navigate' && (url.pathname === scope || url.pathname === scope + 'index.html')) {
    e.respondWith(caches.match('./index.html').then((hit) => hit || fetch(e.request)));
    return;
  }
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || fetch(e.request)));
});
