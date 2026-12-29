import { build, preview } from "vite";
import { pathToFileURL } from "node:url";
export async function fixture(port = 0) {
  const config = {
    root: "design",
    base: "/__fixture/",
    configFile: false,
    logLevel: "error",
    build: { outDir: "../.build/fixture", emptyOutDir: true },
  };
  await build(config);
  return preview({
    ...config,
    preview: { host: "127.0.0.1", port, strictPort: true },
  });
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = await fixture(4399);
  server.printUrls();
}
