/*
 * Offline-Speicher: legt die App-Dateien auf dem Handy ab, damit sie auch ohne Netz startet.
 * Neue Versionen werden im Hintergrund geholt und sind beim nächsten Start da.
 */
const CACHE = 'fuhrbescheinigung-v4';
const DATEIEN = [
  './',
  'index.html',
  'styles.css',
  'app.js',
  'pdf.js',
  'sprache.js',
  'manifest.webmanifest',
  'icons/icon-180.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(DATEIEN)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const gespeichert = await cache.match(req, { ignoreSearch: true });
    const ausNetz = fetch(req)
      .then((antwort) => { if (antwort && antwort.ok) cache.put(req, antwort.clone()); return antwort; })
      .catch(() => null);
    if (gespeichert) { e.waitUntil(ausNetz); return gespeichert; }
    const antwort = await ausNetz;
    if (antwort) return antwort;
    if (req.mode === 'navigate') return (await cache.match('index.html')) || Response.error();
    return Response.error();
  })());
});
