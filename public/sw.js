// Service worker: makes the site open instantly and gives an "offline" page instead of a browser error.
// Rules: the page shell, scripts, styles and icons are kept on the phone; barber photos are kept once seen;
// everything under /api/ (bookings, the queue, the live stream) always goes to the network and is never stored.
// Bump VERSION when this file's rules change; old caches are removed on activate.
const VERSION = 'v2';
// Each shop has its own worker and its own saved copies; they share one cache storage, so the shop's path is in the names.
const BASE = new URL(self.registration.scope).pathname.replace(/\/$/, '');
const STATIC = `static-${VERSION}${BASE}`;
const IMAGES = `images-${VERSION}${BASE}`;
const mine = (key) => /^(?:static|images)-v\d+(.*)$/.exec(key)?.[1] === BASE;
const MAX_IMAGES = 80;
const NETWORK_WAIT_MS = 3000;

// Paths inside the shop get BASE in front; /css, /js and /icons are shared by every shop.
const SHARED = /^\/(css|js|icons)\//;
const PRECACHE = [
  "/", "/staff/", "/offline.html",
  "/css/app.css", "/css/staff.css",
  "/js/app.js", "/js/staff/main.js", "/js/pwa.js", "/js/fonts.js",
  "/icons/icon.svg", "/icons/icon-192.png", "/icons/staff-icon-192.png"
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(STATIC)
      .then((cache) => cache.addAll(PRECACHE.map((u) => new Request(SHARED.test(u) ? u : BASE + u, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => mine(k) && k !== STATIC && k !== IMAGES).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return; // fonts etc. use the browser's own cache
  if (url.pathname.startsWith(`${BASE}/api/`)) return; // live data: never cached, never delayed
  if (url.pathname === `${BASE}/sw.js`) return;
  if (url.pathname.startsWith(`${BASE}/uploads/`)) return void event.respondWith(photo(req));
  if (req.mode === 'navigate') return void event.respondWith(page(event));
  event.respondWith(asset(event));
});

// Pages: the HTML is the same for every address, so open the saved copy at once and refresh it in the background.
async function page(event) {
  const key = new URL(event.request.url).pathname.startsWith(`${BASE}/staff`) ? `${BASE}/staff/` : `${BASE}/`;
  const cache = await caches.open(STATIC);
  const saved = await cache.match(key);
  const fresh = fetch(event.request).then((res) => { if (res.ok) cache.put(key, res.clone()); return res; });
  if (saved) { event.waitUntil(fresh.catch(() => {})); return saved; }
  try { return await fresh; } catch { return (await cache.match(`${BASE}/offline.html`)) || Response.error(); }
}

// Scripts, styles, icons: take the fresh copy if the network answers within a few seconds, otherwise the saved one.
async function asset(event) {
  const req = event.request;
  const cache = await caches.open(STATIC);
  const saved = await cache.match(req);
  const fresh = fetch(req).then((res) => { if (res.ok) cache.put(req, res.clone()); return res; });
  if (!saved) return fresh;
  event.waitUntil(fresh.catch(() => {}));
  return Promise.race([fresh.catch(() => saved), new Promise((done) => setTimeout(() => done(saved), NETWORK_WAIT_MS))]);
}

// Barber photos: file names never repeat, so a saved copy is always right.
async function photo(req) {
  const cache = await caches.open(IMAGES);
  const saved = await cache.match(req);
  if (saved) return saved;
  const res = await fetch(req);
  if (res.status === 200) {
    cache.put(req, res.clone());
    cache.keys().then((keys) => Promise.all(keys.slice(0, Math.max(0, keys.length - MAX_IMAGES)).map((k) => cache.delete(k))));
  }
  return res;
}
