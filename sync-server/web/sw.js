// Only cache the public shell. Account data and media stay behind a live session.
const cacheName = "bookmarkio-shell-v2";
const shell = ["/", "/manifest.webmanifest", "/icon-192.png", "/icon-512.png"];
self.addEventListener("install", event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(shell)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith("bookmarkio-shell-") && k !== cacheName).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", event => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  const key = url.pathname === "/save" ? "/" : url.pathname;
  if (!shell.includes(key) && !key.startsWith("/assets/")) return;
  event.respondWith(fetch(request).then(async response => {
    if (response.ok) await (await caches.open(cacheName)).put(key, response.clone());
    return response;
  }).catch(async () => (await caches.match(key)) || Response.error()));
});
