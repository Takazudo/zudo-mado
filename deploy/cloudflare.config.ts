export default {
  worker: {
    name: "zudo-mado",
    compatibilityDate: "2026-12-17",
    workersDev: false,
    previewUrls: false,
    domains: [
      { hostname: "zudo-mado.zudolab.dev", production: true, previews: false },
    ],
    env: { ASSETS: { type: "assets" } },
    assets: { htmlHandling: "none", notFoundHandling: "none" },
  },
};
