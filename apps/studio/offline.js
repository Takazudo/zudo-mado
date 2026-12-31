self.oninstall = (e) =>
  e.waitUntil(caches.open(key).then((c) => c.addAll(assets)));
self.onactivate = (e) => e.waitUntil(self.clients.claim());
self.onfetch = (e) => {
  const u = new URL(e.request.url);
  if (
    e.request.method === "GET" &&
    u.origin === location.origin &&
    !u.search &&
    assets.includes(u.pathname)
  )
    e.respondWith(
      caches
        .open(key)
        .then((c) => c.match(e.request))
        .then((r) => r || fetch(e.request)),
    );
};
