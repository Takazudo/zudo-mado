export default {
  worker: {
    name: "zudo-mado",
    compatibilityDate: "2026-12-17",
    // The Worker already owns zudo-mado.zudolab.dev. CI must not rebind it.
    workersDev: false,
    previewUrls: false,
    env: { ASSETS: { type: "assets" } },
    assets: { htmlHandling: "none", notFoundHandling: "none" },
  },
};
