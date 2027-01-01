import { studioAssets } from "../studio/assets.mjs";
import { build } from "vite";
import { createHash } from "node:crypto";
import { deflateSync, crc32 } from "node:zlib";
import { readFileSync, writeFileSync, lstatSync, readdirSync } from "node:fs";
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
// Local preview serves only this process’s known build outputs.
const previews = new Map();
export async function bundle(dir, plugins = []) {
  const result = await build({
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
  const outputs = [result].flat().flatMap((build) => build.output);
  const fixture = outputs.some(
    (item) =>
      item.type === "chunk" &&
      item.moduleIds.some((id) => id.includes("/tests/")),
  );
  const shell = [
    "/index.html",
    "/192.png",
    "/512.png",
    "/manifest.webmanifest",
    ...outputs
      .filter((item) =>
        item.type === "chunk"
          ? item.isEntry &&
            item.name === "index" &&
            /^assets\/index-[\w-]+\.js$/.test(item.fileName)
          : /^assets\/(?:index-[\w-]+\.css|(?:jost|noto-sans)-[\w-]+\.woff2)$/.test(
              item.fileName,
            ),
      )
      .map((item) => "/" + item.fileName)
      .sort(),
  ];
  const files = fixture ? [] : shell;
  const publicBytes = new Map(
    shell.map((path) => [path, readFileSync(dir + path)]),
  );
  const template = readFileSync("apps/site/worker.js", "utf8");
  const hash = createHash("sha256")
    .update(template)
    .update(JSON.stringify(files));
  for (const file of files) hash.update(publicBytes.get(file));
  writeFileSync(
    dir + "/sw.js",
    template
      .replace("__FILES__", JSON.stringify(files))
      .replace("__VERSION__", JSON.stringify(hash.digest("hex"))),
  );
  publicBytes.set("/sw.js", readFileSync(dir + "/sw.js"));
  previews.set(resolve(dir), publicBytes);
}
// Caller supplies exact reviewed public paths and SHA-256 pins, never URL input.
// These optional bytes are deliberately outside the service worker cache.
export async function serve(dir, port = 0, pins = []) {
  const approved = new Map();
  for (const { path, digest } of pins) {
    if (
      (path !== "/core.wasm" &&
        !/^\/assets\/[a-zA-Z0-9_-]+\.(?:mado|mjs)$/.test(path)) ||
      approved.has(path) ||
      !/^[a-f0-9]{64}$/.test(digest)
    )
      throw Error("Invalid public pin");
    if (
      !lstatSync(dir + path).isFile() ||
      (path.startsWith("/assets/") && !lstatSync(dir + "/assets").isDirectory())
    )
      throw Error("Invalid public file");
    const bytes = readFileSync(dir + path);
    if (createHash("sha256").update(bytes).digest("hex") !== digest)
      throw Error("Public digest mismatch");
    approved.set(path, bytes);
  }
  const types = {
    ".txt": "text/plain; charset=utf-8",
    ".js": "text/javascript",
    ".mjs": "text/javascript",
    ".wasm": "application/wasm",
    ".mado": "application/octet-stream",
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
    const bytes = approved.get(file) ?? previews.get(resolve(dir))?.get(file);
    res.setHeader("Cache-Control", "no-store");
    if (
      !/^\/(assets\/)?[\w.-]+$/.test(file) ||
      !types[extname(file)] ||
      !["GET", "HEAD"].includes(req.method) ||
      !bytes
    ) {
      res.writeHead(404).end();
      return;
    }
    res.setHeader("Content-Type", types[extname(file)]);
    res.end(bytes);
  });
  await new Promise((ok, fail) =>
    server.once("error", fail).listen(port, "127.0.0.1", ok),
  );
  return server;
}
const demoPath = "/assets/studio-lantern.mado";
const studioPaths = [
  demoPath,
  "/core.wasm",
  "/assets/studio-worker.mjs",
  "/assets/studio-output.mjs",
];
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function inventory(dir, pins) {
  const expected = new Map(previews.get(resolve(dir)));
  if (!expected.size || pins.length !== studioPaths.length)
    throw Error("Incomplete site");
  for (const path of studioPaths) {
    const pin = pins.find((item) => item.path === path);
    if (!pin || !lstatSync(dir + path).isFile())
      throw Error("Missing Studio asset " + path);
    const bytes = readFileSync(dir + path);
    if (!bytes.length || sha256(bytes) !== pin.digest)
      throw Error("Studio asset mismatch " + path);
    if (
      path === demoPath &&
      (bytes.length !== 1372 ||
        pin.digest !==
          "8e96e42332614f381f2edd9028767291d4f0201f3e394283414be3a129092093")
    )
      throw Error("SDK demo mismatch");
    expected.set(path, bytes);
  }
  const files = [];
  for (const file of readdirSync(dir, { recursive: true })) {
    const path = "/" + file;
    const stat = lstatSync(dir + path);
    if (file === "assets" && stat.isDirectory()) continue;
    const bytes = expected.get(path);
    if (
      !stat.isFile() ||
      !bytes ||
      stat.size !== bytes.length ||
      !bytes.equals(readFileSync(dir + path))
    )
      throw Error("Unexpected site output " + path);
    files.push({ path, bytes: stat.size, digest: sha256(bytes) });
  }
  if (files.length !== expected.size) throw Error("Missing site output");
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

export async function product(dir) {
  await bundle(dir);
  const pins = await studioAssets(dir);
  const licenses = [
    "@fontsource-variable/jost",
    "@fontsource-variable/noto-sans",
    "@fontsource-variable/noto-sans-jp",
    "@takazudo/zudo-icons",
  ];
  const notices = Buffer.from(
    "SDK demo: user/example/lantern 1.0.0 (CC0-1.0)\n\n" +
      licenses
        .map(
          (pkg) =>
            pkg +
            "\n" +
            readFileSync("node_modules/" + pkg + "/LICENSE", "utf8"),
        )
        .join("\n\n"),
  );
  writeFileSync(dir + "/NOTICE.txt", notices, { flag: "wx" });
  previews.get(resolve(dir)).set("/NOTICE.txt", notices);
  const files = inventory(dir, pins);
  return { files, pins };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const dir = resolve(".build/site");
  const { files, pins } = await product(dir);
  writeFileSync(dir + "-inventory.json", JSON.stringify(files, null, 2) + "\n");
  console.log(
    "Studio runtime",
    files.filter((file) => studioPaths.includes(file.path)),
  );
  if (process.argv.includes("--serve")) {
    await serve(dir, 4400, pins);
    console.log("http://127.0.0.1:4400");
  }
}
