import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";

export const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const demo =
  "8e96e42332614f381f2edd9028767291d4f0201f3e394283414be3a129092093";
const shell = ["/index.html", "/192.png", "/512.png", "/manifest.webmanifest"];
const runtime = [
  "/core.wasm",
  "/assets/studio-worker.mjs",
  "/assets/studio-output.mjs",
  "/assets/studio-lantern.mado",
];
const fixed = [...shell, ...runtime, "/sw.js", "/NOTICE.txt"];
const js = /^\/assets\/index-[\w-]{8}\.js$/;
const css = /^\/assets\/index-[\w-]{8}\.css$/;
const font =
  /^\/assets\/(?:jost|noto-sans(?:-jp)?)-[\w-]+-wght-normal-[\w-]{8}\.woff2$/;

export function inventory(dir) {
  const files = [];
  assert(lstatSync(dir).isDirectory());
  for (const name of readdirSync(dir, { recursive: true })) {
    const path = "/" + name;
    const stat = lstatSync(dir + path);
    if (name === "assets" && stat.isDirectory()) continue;
    assert(stat.isFile() && stat.size > 0, "invalid output " + path);
    files.push({
      path,
      bytes: stat.size,
      digest: hash(readFileSync(dir + path)),
    });
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

export function admit(dir, list) {
  const files = inventory(dir);
  assert.deepEqual(files, list, "site differs from this build's inventory");
  const names = files.map((f) => f.path);
  for (const path of fixed) assert(names.includes(path), "missing " + path);
  for (const path of names)
    assert(
      fixed.includes(path) ||
        js.test(path) ||
        css.test(path) ||
        font.test(path),
      "unexpected " + path,
    );
  const read = (path) => readFileSync(dir + path, "utf8");
  const html = read("/index.html");
  for (const pattern of [js, css]) {
    const matches = names.filter((p) => pattern.test(p));
    assert.equal(matches.length, 1, "expected one " + pattern);
    assert(html.includes('"' + matches[0] + '"'), "unreferenced entry");
  }
  const code = read(names.find((p) => js.test(p)));
  const style = read(names.find((p) => css.test(p)));
  const fonts = [
    ...style.matchAll(/url\(["']?(\/assets\/[^"')]+\.woff2)["']?\)/g),
  ].map((m) => m[1]);
  assert.deepEqual(
    [...new Set(fonts)].sort(),
    names.filter((p) => font.test(p)).sort(),
    "missing or unused font",
  );
  for (const family of ["jost", "noto-sans", "noto-sans-jp"]) {
    assert(
      names.some((p) =>
        p.startsWith("/assets/" + family + "-latin-wght-normal-"),
      ),
      "missing " + family,
    );
  }
  for (const pkg of [
    "@fontsource-variable/jost",
    "@fontsource-variable/noto-sans",
    "@fontsource-variable/noto-sans-jp",
    "@takazudo/zudo-icons",
  ]) {
    const license = readFileSync("node_modules/" + pkg + "/LICENSE", "utf8");
    assert(
      read("/NOTICE.txt").includes(pkg + "\n" + license),
      "missing notice " + pkg,
    );
  }
  assert.equal(JSON.parse(read("/manifest.webmanifest")).start_url, "/");
  assert(
    code.includes(demo) && code.includes("user/example/lantern"),
    "missing pinned SDK demo",
  );
  for (const path of runtime)
    assert(code.includes(path), "Studio missing " + path);
  assert.equal(hash(readFileSync(dir + runtime[3])), demo, "SDK demo bytes");
  assert.match(read(runtime[1]), /postMessage\(/);
  assert.match(read(runtime[2]), /registerProcessor\(["']mado-output["']/);
  for (const path of names.filter((p) => /\.(?:html|m?js|css)$/.test(p))) {
    assert.doesNotMatch(
      read(path),
      /\/__fixture|\/apps\/studio\/|\/lantern\.mado|127\.0\.0\.1:4378|@example\.test|作者用 \.mado|sourceMappingURL=/,
    );
  }
  const wasm = new WebAssembly.Module(readFileSync(dir + "/core.wasm"));
  const exports = WebAssembly.Module.exports(wasm)
    .filter((e) => e.kind === "function")
    .map((e) => e.name);
  for (const fn of [
    "_initialize",
    "zm_address",
    "zm_load",
    "zm_step",
    "zm_render",
    "zm_front",
    "zm_pcm",
    "zm_attach",
  ])
    assert(exports.includes(fn), "missing " + fn);

  checkShell(dir, names);
  return files;
}

export function checkShell(dir, names) {
  // Reproduce W's shell key. Fixed-name Studio assets must never enter that cache.
  const urls = [
    ...shell,
    ...names.filter((p) => font.test(p) || css.test(p) || js.test(p)).sort(),
  ];
  const template = readFileSync("apps/site/worker.js", "utf8");
  const key = createHash("sha256")
    .update(template)
    .update(JSON.stringify(urls));
  for (const url of urls) key.update(readFileSync(dir + url));
  const sw = template
    .replace("__FILES__", JSON.stringify(urls))
    .replace("__VERSION__", JSON.stringify(key.digest("hex")));
  assert.equal(
    readFileSync(dir + "/sw.js", "utf8"),
    sw,
    "stale or unexpected service worker",
  );
}

export function headers() {
  return [
    "/*",
    "  X-Content-Type-Options: nosniff",
    "  Strict-Transport-Security: max-age=31536000",
    "  Permissions-Policy: midi=(self), serial=(self), microphone=(self)",
    ...[...fixed, "/version.json"].map((p) => {
      let rule = p + "\n  Cache-Control: no-store";
      if (p.endsWith(".wasm")) rule += "\n  Content-Type: application/wasm";
      if (p.endsWith(".mjs")) rule += "\n  Content-Type: text/javascript";
      if (p.endsWith(".mado"))
        rule += "\n  Content-Type: application/octet-stream";
      return rule;
    }),
    ...["index", "jost", "noto-sans"].map(
      (n) =>
        "/assets/" +
        n +
        "-*\n  Cache-Control: public, max-age=31536000, immutable",
    ),
    "",
  ].join("\n");
}
