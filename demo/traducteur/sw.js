// Service worker: once its files have been loaded, the translator opens and
// works without a network (abroad, in airplane mode).
// - Models and engines (.gz, .wasm) never change under the same name: they come
//   from the cache first, and are saved there the first time they are fetched.
// - The page's small files come from the network first, so that updates
//   arrive, and from the cache when the network is missing or too slow.
// Change CACHE when a model or an engine is replaced.
const CACHE = "traducteur-v1";
const SHELL = ["./", "translate.js", "translate-worker.js", "fichiers.json", "bergamot/bergamot-translator-worker.js",
  "ocr/tesseract.esm.min.js", "ocr/worker.min.js", "ocr/tesseract-core-simd-lstm.js"];
const SLOW_NETWORK_MS = 4000;

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith("traducteur-") && key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== location.origin) return;
  // The page is saved under one name, whatever its address (./, index.html, ?query).
  const key = request.mode === "navigate" ? new URL("./", location.href).href : request;
  event.respondWith(/\.(gz|wasm)$/.test(url.pathname) ? cacheFirst(event, request) : networkFirst(event, request, key));
});

async function cacheFirst(event, request) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  // Saved while the page reads its own copy, which keeps the download progress live.
  if (res.ok) event.waitUntil(cache.put(request, res.clone()).catch(() => {}));
  return res;
}

async function networkFirst(event, request, key) {
  const cache = await caches.open(CACHE);
  const network = fetch(request).then((res) => {
    if (res.ok) event.waitUntil(cache.put(key, res.clone()).catch(() => {}));
    return res;
  });
  network.catch(() => {});
  const res = await Promise.race([network, new Promise((r) => setTimeout(r, SLOW_NETWORK_MS))]).catch(() => null);
  if (res) return res;
  return (await cache.match(key, { ignoreSearch: true })) ?? network;
}
