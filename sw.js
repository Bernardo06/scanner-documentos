// Rede primeiro (pega sempre a versão nova), cache como reserva para abrir offline. Ao mudar arquivos, aumente a versão.
const V = 'scanner-v10';
const FILES = ['./', 'index.html', 'app.js', 'lib.js', 'docscan.js', 'manifest.webmanifest', 'icon-180.png', 'icon-512.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(V).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim())));
// opencv.js (10 MB) nunca muda: cache primeiro, para não baixar de novo a cada abertura. O resto: rede primeiro.
const save = (req, r) => { const c = r.clone(); caches.open(V).then(k => k.put(req, c)); return r; };
self.addEventListener('fetch', e => {
  const fromNet = () => fetch(e.request).then(r => save(e.request, r));
  e.respondWith(e.request.url.endsWith('opencv.js')
    ? caches.match(e.request).then(r => r || fromNet())
    : fromNet().catch(() => caches.match(e.request)));
});
