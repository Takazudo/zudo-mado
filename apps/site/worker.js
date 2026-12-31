const files = __FILES__;
const name = "mado-shell-" + __VERSION__;
self.addEventListener("install", (event) =>
  event.waitUntil(
    (async () => {
      const cache = await caches.open(name);
      await cache.addAll(
        files.map(
          (path) =>
            new Request(path, {
              credentials: "omit",
              cache: "reload",
              redirect: "error",
            }),
        ),
      );
    })(),
  ),
);
self.addEventListener("activate", (event) =>
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys())
        if (key.startsWith("mado-shell-") && key !== name)
          await caches.delete(key);
      await self.clients.claim();
    })(),
  ),
);
self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (
    request.method !== "GET" ||
    url.origin !== location.origin ||
    request.headers.has("authorization")
  )
    return;
  const shell =
    request.mode === "navigate" &&
    ["/", "/studio", "/device", "/programs"].includes(url.pathname);
  const path = shell ? "/index.html" : url.pathname;
  if (!files.includes(path) || (!shell && url.search)) return;
  event.respondWith(
    caches
      .open(name)
      .then(async (cache) => (await cache.match(path)) || fetch(request)),
  );
});
