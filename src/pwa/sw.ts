/// <reference lib="webworker" />
// MotionCam service worker: offline app shell ONLY.
//
// A service worker cannot access the camera (no getUserMedia in worker scope),
// so it never takes part in capture or recording. Its single job is to make the
// app load with no network after the first visit.
//
// At build time, vite.config.ts replaces the two placeholders below with the
// list of emitted files and a content hash. A new build => new cache name =>
// old cache deleted on activate.

declare const self: ServiceWorkerGlobalScope;

const PRECACHE: string[] = self.__PRECACHE__;
const CACHE = `motioncam-${self.__CACHE_VERSION__}`;

declare global {
  interface ServiceWorkerGlobalScope {
    __PRECACHE__: string[];
    __CACHE_VERSION__: string;
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((k) => k.startsWith('motioncam-') && k !== CACHE).map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // ignoreVary: servers often send `Vary: Origin`. Vite's <script type="module"
  // crossorigin> requests carry an Origin header while the precache requests
  // made in `install` don't, so a Vary-respecting match would miss and the app
  // would fail to load offline.
  const opts: CacheQueryOptions = { ignoreVary: true };

  // Navigations (incl. hash routes, which never reach the server anyway) get the shell.
  if (req.mode === 'navigate') {
    event.respondWith(
      caches.match('./index.html', opts).then((hit) => hit ?? fetch(req)),
    );
    return;
  }

  // Cache-first for everything else same-origin; fall back to network.
  event.respondWith(caches.match(req, opts).then((hit) => hit ?? fetch(req)));
});

export {};
