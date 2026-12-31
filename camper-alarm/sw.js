// App-Dateien: zuerst Netz (Updates), sonst Speicher. Modell und Bibliotheken: zuerst Speicher.
const V = 'camper-v1';
const APP = ['./', 'index.html', 'app.js', 'manifest.webmanifest', 'icon-180.png', 'icon-512.png'];
const BIG = ['tf.min.js', 'coco-ssd.min.js', 'modell.json', 'modell.bin', 'figtree.woff2'];
self.addEventListener('install', e => e.waitUntil(caches.open(V).then(c => c.addAll([...APP, ...BIG])).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(n => n.startsWith('camper-') && n !== V).map(n => caches.delete(n)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  const big = BIG.some(f => u.pathname.endsWith('/' + f));
  const put = r => { if (r.ok) { const k = r.clone(); caches.open(V).then(c => c.put(e.request, k)); } return r; };
  const cached = () => caches.match(e.request, { ignoreSearch: true });
  if (big) { e.respondWith(cached().then(r => r || fetch(e.request).then(put))); return; }
  // Bei schlechtem Empfang nach 4 s den Speicher nehmen
  e.respondWith((async () => {
    const net = fetch(e.request).then(put), c = await cached();
    if (!c) return net;
    return Promise.race([net.catch(() => c), new Promise(r => setTimeout(() => r(c), 4000))]);
  })());
});
