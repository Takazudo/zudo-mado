import { build } from "vite";
import { createHash } from "node:crypto";
import { deflateSync, crc32 } from "node:zlib";
import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { resolve, extname } from "node:path";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { route } from "../../packages/contract/routes.mjs";

function icon(size) {
  function int(n) {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(n);
    return b;
  }
  function chunk(type, body) {
    const data = Buffer.concat([Buffer.from(type), body]);
    return Buffer.concat([int(body.length), data, int(crc32(data))]);
  }
  const pixels = Buffer.alloc(size * (size * 3 + 1));
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const u = (x / size) * 6,
        v = (y / size) * 6;
      const dot =
        u >= 1 &&
        u < 5 &&
        v >= 1 &&
        v < 5 &&
        Math.hypot((u % 1) - 0.5, (v % 1) - 0.5) < 0.35;
      pixels.set(
        dot ? [137, 86, 41] : [246, 245, 242],
        y * (size * 3 + 1) + 1 + x * 3,
      );
    }
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk(
      "IHDR",
      Buffer.concat([int(size), int(size), Buffer.from([8, 2, 0, 0, 0])]),
    ),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
export async function bundle(dir, plugins = []) {
  await build({
    root: "apps/site",
    configFile: false,
    publicDir: false,
    plugins,
    logLevel: "error",
    build: { outDir: dir, emptyOutDir: true },
  });
  const icons = [192, 512].map((n) => {
    writeFileSync(dir + "/" + n + ".png", icon(n));
    return { src: "/" + n + ".png", sizes: n + "x" + n, type: "image/png" };
  });
  writeFileSync(
    dir + "/manifest.webmanifest",
    JSON.stringify({
      name: "Zudo MADO",
      short_name: "MADO",
      start_url: "/",
      display: "standalone",
      icons,
    }),
  );
  const files = [
    "/index.html",
    "/192.png",
    "/512.png",
    "/manifest.webmanifest",
    ...readdirSync(dir + "/assets")
      .sort()
      .map((f) => "/assets/" + f),
  ];
  const template = readFileSync("apps/site/worker.js", "utf8");
  const hash = createHash("sha256")
    .update(template)
    .update(JSON.stringify(files));
  for (const file of files) hash.update(readFileSync(dir + file));
  writeFileSync(
    dir + "/sw.js",
    template
      .replace("__FILES__", JSON.stringify(files))
      .replace("__VERSION__", JSON.stringify(hash.digest("hex"))),
  );
}
export async function serve(dir, port = 0) {
  const types = {
    ".js": "text/javascript",
    ".css": "text/css",
    ".woff2": "font/woff2",
    ".html": "text/html",
    ".png": "image/png",
    ".webmanifest": "application/manifest+json",
  };
  const server = createServer((req, res) => {
    const { pathname } = new URL(req.url, "http://127.0.0.1");
    const page = !pathname.startsWith("/api/") && route(pathname);
    const file = page ? "/index.html" : pathname;
    res.setHeader("Cache-Control", "no-store");
    if (
      !/^\/(assets\/)?[\w.-]+$/.test(file) ||
      !types[extname(file)] ||
      !existsSync(dir + file)
    ) {
      res.writeHead(404).end();
      return;
    }
    res.setHeader("Content-Type", types[extname(file)]);
    res.end(readFileSync(dir + file));
  });
  await new Promise((ok, fail) =>
    server.once("error", fail).listen(port, "127.0.0.1", ok),
  );
  return server;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = resolve(".build/site");
  await bundle(dir);
  if (process.argv.includes("--serve")) {
    await serve(dir, 4400);
    console.log("http://127.0.0.1:4400");
  }
}
