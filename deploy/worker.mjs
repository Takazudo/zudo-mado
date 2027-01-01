import { route } from "./routes.mjs";

// Static Assets serves files first. Only explicit application routes get HTML.
export default {
  fetch(request, env) {
    const url = new URL(request.url);
    if (
      url.origin !== "https://zudo-mado.zudolab.dev" ||
      !["GET", "HEAD"].includes(request.method) ||
      !["site", "studio", "device", "gallery"].includes(route(url.pathname))
    )
      return new Response(null, {
        status: 404,
        headers: { "Cache-Control": "no-store" },
      });
    return env.ASSETS.fetch(new URL("/index.html", url), {
      method: request.method,
    });
  },
};
