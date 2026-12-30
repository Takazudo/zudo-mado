const pages = {
  "/": "site",
  "/studio": "studio",
  "/device": "device",
  "/programs": "gallery",
  "/publish": "gallery",
  "/account": "site",
};
export function route(path) {
  if (Object.hasOwn(pages, path)) return pages[path];
  if (/^\/programs\/(?:\d{3}|user\/[a-z0-9-]+\/[a-z0-9-]+)$/.test(path))
    return "gallery";
  if (/^\/api\/v1\/(auth|session|account)(\/|$)/.test(path)) return "identity";
  if (
    /^\/api\/v1\/(programs|authors|reports|moderation|sets|installs)(\/|$)/.test(
      path,
    )
  )
    return "gallery-api";
  return null;
}
export function dispatch(adapters) {
  return async (request, env, ctx) => {
    const { pathname } = new URL(request.url);
    const key = route(pathname);
    const api = pathname.startsWith("/api/");
    const adapter = key && Object.hasOwn(adapters, key) ? adapters[key] : null;
    if (adapter && (!api || (env.DB && env.PROGRAMS)))
      return adapter(request, env, ctx);
    const status = key ? 503 : 404;
    return Response.json(
      {
        error: {
          code: key ? "UNAVAILABLE" : "NOT_FOUND",
          message: key ? "利用できません" : "見つかりません",
          retryable: !!key,
        },
      },
      { status, headers: { "Cache-Control": "no-store" } },
    );
  };
}
export function ordered(entries) {
  const ids = new Set();
  for (const { id } of entries) {
    if (
      !/^[a-z0-9][a-z0-9/-]*$/.test(id) ||
      typeof id !== "string" ||
      ids.has(id)
    )
      throw Error("ID");
    ids.add(id);
  }
  return [...entries].sort((a, b) => (a.id < b.id ? -1 : 1));
}
