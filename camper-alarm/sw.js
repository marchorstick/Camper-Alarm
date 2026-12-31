// Alles startet sofort aus dem Speicher. Bei jeder neuen Version V erhöhen, dann lädt die App sich neu.
const V = 'camper-v6', M = 'camper-modell-1';
const APP = ['./', 'index.html', 'app.js', 'worker.js', 'manifest.webmanifest', 'camper-180.png', 'camper-512.png', 'figtree.woff2'];
const BIG = ['tf.min.js', 'coco-ssd.min.js', 'modell.json', 'modell.bin'];
self.addEventListener('install', e => e.waitUntil((async () => {
  // Grosse Dateien aus einer älteren Version übernehmen statt neu zu laden
  const m = await caches.open(M);
  for (const f of BIG) if (!await m.match(f)) { const old = await caches.match(f); if (old) await m.put(f, old); else await m.add(f); }
  await (await caches.open(V)).addAll(APP.map(f => new Request(f, { cache: 'reload' })));
  await self.skipWaiting();
})()));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(n => n.startsWith('camper-') && n !== V && n !== M).map(n => caches.delete(n)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/')) return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(r => r || fetch(e.request)));
});
