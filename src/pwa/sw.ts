/// <reference lib="webworker" />
// MotionCam service worker: offline app shell ONLY.
//
// A service worker cannot access the camera (no getUserMedia in worker scope),
// so it never takes part in capture or recording. Its single job is to make the
// app load with no network after the first visit.
//
// At build time, vite.config.ts replaces the two placeholders below with the
// list of emitted files and a content hash. A new build => new cache name.
//
// Update safety (learned the hard way on GitHub Pages, which serves files with
// `Cache-Control: max-age=600`):
//  1. Precache with `cache: 'reload'`, i.e. straight from the server. A plain
//     fetch may be answered by the browser's HTTP cache with the *previous*
//     index.html, which points at script/style files that no longer exist after
//     a redeploy → blank page.
//  2. Navigations are network-first: online you always get the current page;
//     offline (or a very slow network) falls back to the cached one.
//  3. Asset lookups search every cache, and activate keeps the previous
//     generation, so a page that was already open (or loaded the old HTML a
//     moment before the update) can still get its old files.

declare const self: ServiceWorkerGlobalScope;

declare global {
  interface ServiceWorkerGlobalScope {
    __PRECACHE__: string[];
    __CACHE_VERSION__: string;
  }
}

const PRECACHE: string[] = self.__PRECACHE__;
const PREFIX = 'motioncam-';
const CACHE = `${PREFIX}${self.__CACHE_VERSION__}`;
const SHELL = './index.html';
/** How long a navigation waits for the network before using the cached page. */
const NAV_TIMEOUT_MS = 4000;

// ignoreVary: servers often send `Vary: Origin`. Vite's <script type="module"
// crossorigin> requests carry an Origin header while precache requests don't,
// so a Vary-respecting match would miss.
const MATCH: CacheQueryOptions = { ignoreVary: true };

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(PRECACHE.map((url) => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => {
        // keys() lists caches in creation order. Keep the current one and the
        // one before it; delete anything older.
        const ours = keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE);
        const stale = ours.slice(0, -1);
        return Promise.all(stale.map((k) => caches.delete(k)));
      })
      .then(() => self.clients.claim()),
  );
});

function timeout(ms: number): Promise<never> {
  return new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms));
}

async function navigate(req: Request): Promise<Response> {
  try {
    const res = await Promise.race([fetch(req, { cache: 'no-cache' }), timeout(NAV_TIMEOUT_MS)]);
    if (res.ok) {
      // Keep the offline copy in step with what the server just gave us.
      const copy = res.clone();
      void caches.open(CACHE).then((c) => c.put(SHELL, copy));
      return res;
    }
  } catch {
    /* offline or slow: fall through to the cached shell */
  }
  return (await caches.match(SHELL, MATCH)) ?? fetch(req);
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    event.respondWith(navigate(req));
    return;
  }

  // Hashed assets never change content, so cache-first (any generation) is safe.
  event.respondWith(caches.match(req, MATCH).then((hit) => hit ?? fetch(req)));
});

export {};
