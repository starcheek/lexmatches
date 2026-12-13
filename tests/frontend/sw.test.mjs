/**
 * The service worker's routing rules, checked without a browser (`npm run test:sw`).
 *
 * The first test is the one that matters: an earlier worker cached authenticated `/api` GETs by
 * URL and served one account's books to the next (docs/ARCHITECTURE.md). If it fails, fix
 * public/sw.js — do not relax the test.
 */
import { strict as assert } from "node:assert";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SOURCE = fs.readFileSync(path.join(root, "public/sw.js"), "utf8");
const ORIGIN = "https://read.example.com";

/** Load public/sw.js with the globals a worker gets, and return what it registered. */
function loadWorker({ shell = null, preCached = {}, offlineUrls = [] } = {}) {
  const listeners = {};
  const puts = [];
  const fetched = [];
  const self = {
    addEventListener: (type, fn) => (listeners[type] = fn),
    location: new URL(`${ORIGIN}/sw.js`),
    skipWaiting: async () => {},
    clients: { claim: async () => {}, matchAll: async () => [] },
    registration: { unregister: async () => {} },
  };
  if (shell) {
    self.__SHELL_CORE__ = shell.core;
    self.__SHELL_ALL__ = shell.all;
  }
  const stored = new Map(Object.entries(preCached)); // url -> response already in the cache
  const cache = {
    put: async (request, response) => puts.push({ request, response }),
    match: async (request) => stored.get(typeof request === "string" ? request : request.url),
    keys: async () => [],
  };
  const sandbox = {
    self,
    URL,
    Promise,
    console,
    caches: {
      open: async () => cache,
      keys: async () => [],
      match: async (request) => stored.get(typeof request === "string" ? request : request.url),
      delete: async () => true,
    },
    fetch: async (url) => {
      const href = typeof url === "string" ? url : url.url;
      fetched.push(String(href));
      if (offlineUrls.includes(href)) throw new TypeError("Failed to fetch");
      return { ok: true, from: "network", clone: () => ({}) };
    },
    setTimeout,
    clearTimeout,
  };
  // The build substitutes the placeholders; source form keeps the `self.__SHELL_*__` fallbacks.
  const code = SOURCE.replaceAll("__SHELL_VERSION__", "testbuild0001");
  vm.runInNewContext(code, vm.createContext(sandbox));
  return { listeners, puts, fetched, self };
}

/** Dispatch one fetch event and report whether the worker took the request over. */
function dispatchFetch(listeners, url, init = {}) {
  let handled = null;
  const waits = [];
  listeners.fetch({
    request: { url: `${url.startsWith("http") ? "" : ORIGIN}${url}`, method: init.method ?? "GET", mode: init.mode ?? "cors" },
    respondWith: (promise) => (handled = promise),
    waitUntil: (promise) => waits.push(promise),
  });
  return handled === null ? null : Object.assign(Promise.resolve(handled), { waits });
}

test("the worker never answers a request to /api", () => {
  const { listeners } = loadWorker();
  const apiUrls = [
    "/api/books",
    "/api/books/1234/pages?numbers=1,2",
    "/api/auth/me",
    "/api/tts/clip.mp3",
    "/api",
    "/api/books?x=/assets/index.js", // an /assets/ string in the query must not matter
  ];
  for (const url of apiUrls) {
    assert.equal(dispatchFetch(listeners, url), null, `the worker took over ${url}`);
    assert.equal(dispatchFetch(listeners, url, { mode: "navigate" }), null, `the worker took over ${url} as a navigation`);
  }
});

test("non-GET and cross-origin requests are left alone", () => {
  const { listeners } = loadWorker();
  assert.equal(dispatchFetch(listeners, "/assets/index.js", { method: "POST" }), null);
  assert.equal(dispatchFetch(listeners, "/index.html", { method: "DELETE" }), null);
  assert.equal(dispatchFetch(listeners, "https://fonts.googleapis.com/css2?family=Inter"), null);
  assert.equal(dispatchFetch(listeners, "https://api.stripe.com/v1/checkout"), null);
});

test("the built frontend is served from the cache", () => {
  const { listeners } = loadWorker();
  assert.notEqual(dispatchFetch(listeners, "/assets/index-abc123.js"), null);
  assert.notEqual(dispatchFetch(listeners, "/assets/index-abc123.css"), null);
  assert.notEqual(dispatchFetch(listeners, "/icon-192.png"), null);
  assert.notEqual(dispatchFetch(listeners, "/manifest.webmanifest"), null);
  assert.notEqual(dispatchFetch(listeners, "/read/some-book", { mode: "navigate" }), null);
});

test("install precaches the shell the build injected, and nothing under /api", async () => {
  const shell = { core: ["/index.html", "/assets/index-abc.js"], all: ["/index.html", "/assets/index-abc.js", "/assets/Read-xyz.js"] };
  const { listeners, fetched } = loadWorker({ shell });
  const waits = [];
  listeners.install({ waitUntil: (p) => waits.push(p) });
  await Promise.all(waits);
  assert.deepEqual(fetched.sort(), shell.core.slice().sort());
  assert.equal(
    fetched.filter((u) => u.includes("/api")).length,
    0,
    "the precache list must never contain an API path",
  );
});

test("CACHE_SHELL caches the rest of the build on request", async () => {
  const shell = { core: ["/index.html"], all: ["/index.html", "/assets/PdfViewer-xyz.js"] };
  const { listeners, fetched } = loadWorker({ shell });
  const waits = [];
  const messages = [];
  listeners.message({
    data: { type: "CACHE_SHELL" },
    waitUntil: (p) => waits.push(p),
    source: { postMessage: (m) => messages.push(m) },
  });
  await Promise.all(waits);
  assert.deepEqual(fetched.sort(), shell.all.slice().sort());
  // Built inside the vm context, so compare the field rather than the object identity.
  assert.equal(messages.length, 1);
  assert.equal(messages[0].type, "SHELL_CACHED");
});

test("an unknown message type does nothing", () => {
  const { listeners, fetched } = loadWorker();
  listeners.message({ data: { type: "SOMETHING_ELSE" }, waitUntil: () => {}, source: null });
  assert.deepEqual(fetched, []);
});

test("a stored asset is served from the cache, a missing one from the network", async () => {
  const iconUrl = `${ORIGIN}/icon-192.png`;
  const { listeners, fetched } = loadWorker({ preCached: { [iconUrl]: { from: "cache" } } });

  const cachedHit = await dispatchFetch(listeners, "/icon-192.png");
  assert.equal(cachedHit.from, "cache");

  const missed = await dispatchFetch(listeners, "/icon-512.png");
  assert.equal(missed.from, "network");
  assert.ok(fetched.includes(`${ORIGIN}/icon-512.png`));
});

test("an offline navigation falls back to the cached shell", async () => {
  const indexUrl = "/index.html";
  const { listeners } = loadWorker({
    preCached: { [indexUrl]: { from: "cache", ok: true } },
    offlineUrls: [`${ORIGIN}/read/a-book`],
  });
  const response = await dispatchFetch(listeners, "/read/a-book", { mode: "navigate" });
  assert.equal(response.from, "cache", "offline, a navigation must be answered from the cached shell");
});

test("an offline navigation with nothing cached fails like a normal request", async () => {
  const { listeners } = loadWorker({ offlineUrls: [`${ORIGIN}/read/a-book`] });
  await assert.rejects(dispatchFetch(listeners, "/read/a-book", { mode: "navigate" }), /Failed to fetch/);
});

test("the source keeps the /api bypass ahead of every handler", () => {
  const body = SOURCE.slice(SOURCE.indexOf('addEventListener("fetch"'));
  const bypass = body.indexOf('url.pathname.startsWith("/api/")');
  const firstRespond = body.indexOf("respondWith");
  assert.ok(bypass > 0, "the /api bypass is gone from the fetch handler");
  assert.ok(bypass < firstRespond, "the /api bypass must come before any respondWith");
});

test("the retired worker's caches are dropped on activate", () => {
  assert.match(SOURCE, /caches\.delete/, "activate must delete caches from older builds");
  assert.match(SOURCE, /startsWith\("lexmatches-"\)/, "older lexmatches-* caches must be matched");
});
