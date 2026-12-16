/* Guarda o painel no aparelho para ele abrir sem internet. */
const CACHE = "sl90-painel-v2";
const NETWORK_TIMEOUT_MS = 3000;
const SHELL = [
  "./",
  "./index.html",
  "./panel.css",
  "./app.js",
  "./awake.js",
  "./ble.js",
  "./keeper.js",
  "./midi.js",
  "./mixer.js",
  "./nearby.js",
  "./protocol.js",
  "./saved.js",
  "./state.js",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL.map((url) => new Request(url, { cache: "reload" }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((name) => name !== CACHE).map((name) => caches.delete(name))))
      .then(() => self.clients.claim()),
  );
});

/**
 * Com rede, pega a versão nova e atualiza a cópia; sem rede (ou com um Wi-Fi
 * que não responde em 3 s), usa a cópia guardada.
 */
async function networkFirst(event) {
  const cache = await caches.open(CACHE);
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), NETWORK_TIMEOUT_MS);
  try {
    const fresh = await fetch(event.request, { cache: "no-cache", signal: abort.signal });
    if (fresh.ok) event.waitUntil(cache.put(event.request, fresh.clone()));
    return fresh;
  } catch (offline) {
    const stored = await cache.match(event.request, { ignoreSearch: true });
    if (stored) return stored;
    throw offline;
  } finally {
    clearTimeout(timer);
  }
}

self.addEventListener("fetch", (event) => {
  const sameOrigin = new URL(event.request.url).origin === self.location.origin;
  if (event.request.method !== "GET" || !sameOrigin) return;
  event.respondWith(networkFirst(event));
});
