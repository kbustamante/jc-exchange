// Abre la app aunque no haya señal; las tasas siempre se piden en vivo a Apps Script.
const CACHE = 'jc-prueba-510833c34c';
const BASE = ['./', 'index.html', 'config.js', 'formulas.js', 'logo.png', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(BASE))); self.skipWaiting(); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))); self.clients.claim(); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return; // Apps Script y fuentes van directo
  if (u.pathname.endsWith('/config.js')) { e.respondWith(fetch(u.pathname, { cache: 'no-store' }).catch(() => caches.match('config.js'))); return; }
  // primero la red (para recibir versiones nuevas); si no hay señal, lo guardado
  e.respondWith(fetch(e.request).then(r => { const c = r.clone(); caches.open(CACHE).then(k => k.put(e.request, c)); return r; }).catch(() => caches.match(e.request).then(r => r || caches.match('index.html'))));
});
