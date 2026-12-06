/* Verso service worker - keeps the bench usable with the network unplugged.
   The Ollama API lives on another origin and never passes through here.
   Bump VERSION whenever index.html, app.css, app.js or langs.js change. */
const VERSION = 'verso-v12';
const SHELL = [
  './', 'index.html', 'app.css', 'app.js', 'langs.js',
  'manifest.webmanifest', 'icon.svg', 'icon-192.png'
];
self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(VERSION).then((c) =>
    Promise.all(SHELL.map((u) => fetch(u, { cache: 'reload' })
      .then((r) => (r && r.ok ? c.put(u, r) : null)).catch(() => null)))
  ));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) =>
    Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))
  ).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req, { cache: 'no-cache' }).then((r) => {
        const copy = r.clone();
        caches.open(VERSION).then((c) => c.put('index.html', copy));
        return r;
      }).catch(() => caches.match('index.html'))
    );
    return;
  }
  /* network first: the files sit next to this page on 127.0.0.1, so a fresh copy
     costs nothing - and an edited app.js or app.css shows up on the next reload
     instead of being masked by an old cache entry. The copy is kept as a fallback
     for when the page server has stopped. */
  e.respondWith(fetch(req, { cache: 'no-cache' }).then((r) => {
    if (r && r.ok) {
      const copy = r.clone();
      caches.open(VERSION).then((c) => c.put(req, copy));
    }
    return r;
  }).catch(() => caches.match(req).then((hit) => hit || caches.match('index.html'))));
});
