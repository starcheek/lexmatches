/* LexMatches service worker — STATIC APP SHELL ONLY.
 *
 * ============================ READ THIS BEFORE EDITING ============================
 * An earlier worker cached authenticated `/api` GETs by URL. Two accounts on one
 * browser share one cache, so the second user was served the first user's books
 * (docs/ARCHITECTURE.md). The rule that prevents it:
 *
 *     THIS WORKER NEVER READS, WRITES OR RESPONDS TO ANYTHING UNDER /api.
 *
 * It caches only the built frontend, which is public, identical for every visitor and
 * carries no Authorization header. Book content is cached by the app itself in
 * IndexedDB, namespaced per user id and wiped on sign-out (src/lib/offline.ts).
 * e2e/specs/offline.spec.ts fails if an /api response ever lands in a cache.
 * ==================================================================================
 */

// Replaced at build time by the sw-shell plugin in vite.config.ts. The fallbacks keep
// `npm run dev` working, where modules are served unbundled and nothing is precached.
const VERSION = "__SHELL_VERSION__";
const SHELL_CORE = self.__SHELL_CORE__ || ["/index.html"];
const SHELL_ALL = self.__SHELL_ALL__ || SHELL_CORE;

const CACHE = `lexmatches-shell-${VERSION}`;

/** Add to the cache without failing the whole batch on one bad response (a 404 asset, an offline install). */
async function cacheAll(urls) {
  const cache = await caches.open(CACHE);
  await Promise.all(
    urls.map(async (url) => {
      try {
        const res = await fetch(url, { cache: "reload", credentials: "omit" });
        if (res.ok) await cache.put(url, res);
      } catch {
        /* offline or missing: the runtime handler picks it up later */
      }
    }),
  );
}

self.addEventListener("install", (event) => {
  event.waitUntil(cacheAll(SHELL_CORE).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      // Every lexmatches-* cache from an older build (and from the retired worker) goes.
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.startsWith("lexmatches-") && k !== CACHE).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  );
});

/** The app asks for the rest of the bundle (pdf viewer, charts) when a book is taken offline. */
self.addEventListener("message", (event) => {
  if (event.data?.type !== "CACHE_SHELL") return;
  event.waitUntil(
    cacheAll(SHELL_ALL).then(() => event.source?.postMessage({ type: "SHELL_CACHED" })),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // --- The bypass. Keep these four lines first and do not add exceptions. ---
  if (url.origin !== self.location.origin) return; // fonts, Stripe, Turnstile: straight to the network
  if (url.pathname === "/api" || url.pathname.startsWith("/api/")) return; // authenticated: never cached
  if (request.method !== "GET") return;
  if (url.searchParams.has("no-sw")) return;

  // Navigations: the network decides, the cached shell is the fallback when it cannot be reached.
  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const res = await fetch(request);
          if (res.ok) {
            const cache = await caches.open(CACHE);
            await cache.put("/index.html", res.clone());
          }
          return res;
        } catch (err) {
          return (await caches.match("/index.html")) ?? Promise.reject(err);
        }
      })(),
    );
    return;
  }

  // Hashed build output is immutable: serve it from the cache and only go out on a miss.
  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(
      (async () => {
        const hit = await caches.match(request);
        if (hit) return hit;
        const res = await fetch(request);
        if (res.ok) {
          const cache = await caches.open(CACHE);
          await cache.put(request, res.clone());
        }
        return res;
      })(),
    );
    return;
  }

  // Icons, the manifest, favicon: serve what we have and refresh it behind the reader's back.
  if (/\.(png|svg|ico|webmanifest|woff2?)$/.test(url.pathname)) {
    event.respondWith(
      (async () => {
        const store = async (res) => {
          if (res.ok) (await caches.open(CACHE)).put(request, res.clone());
          return res;
        };
        const hit = await caches.match(request);
        if (hit) {
          event.waitUntil(fetch(request).then(store).catch(() => undefined));
          return hit;
        }
        // Nothing stored: go to the network and let a failure surface as it would with no worker.
        return store(await fetch(request));
      })(),
    );
  }
});
