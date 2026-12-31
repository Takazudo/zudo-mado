import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { build } from "../../sdk/build.mjs";
import { compile } from "../../sdk/index.mjs";
import { example } from "../../sdk/example.mjs";

export async function serve(dir, port = 0) {
  build(dir);
  const files = new Map();
  for (const path of [
    "apps/studio/index.html",
    "apps/studio/ui.mjs",
    "apps/studio/author.mjs",
    "apps/studio/launch.mjs",
    "apps/studio/midi.mjs",
    "apps/studio/style.css",
    "apps/studio/worker.mjs",
    "apps/studio/engine.mjs",
    "apps/studio/output.mjs",
    "apps/studio/adapter.mjs",
    "design/tokens.css",
    "packages/contract/index.mjs",
    "contracts/graph.schema.json",
    "contracts/operators.json",
    "sdk/index.mjs",
  ])
    files.set("/" + path, readFileSync(path));
  files.set("/studio", files.get("/apps/studio/index.html"));
  files.set("/core.wasm", readFileSync(dir + "/core.wasm"));
  files.set("/lantern.mado", await compile(example()));
  const version = createHash("sha256");
  for (const [path, data] of files) version.update(path).update(data);
  files.set(
    "/offline.js",
    Buffer.from(
      'const key="mado-s-' +
        version.digest("hex") +
        '", assets=' +
        JSON.stringify([...files.keys()]) +
        ";\n" +
        readFileSync("apps/studio/offline.js", "utf8"),
    ),
  );
  const server = createServer((req, res) => {
    const path = req.url;
    if (
      req.headers.host !== "127.0.0.1:" + server.address().port ||
      req.method !== "GET"
    ) {
      res.writeHead(403).end();
      return;
    }
    if (path === "/") {
      res.writeHead(302, { location: "/studio" }).end();
      return;
    }
    const body = files.get(path);
    if (!body) {
      res.writeHead(404).end();
      return;
    }
    res
      .writeHead(200, {
        "Content-Type":
          {
            css: "text/css",
            json: "application/json",
            wasm: "application/wasm",
            mado: "application/octet-stream",
            html: "text/html",
            studio: "text/html",
          }[path.split(/[./]/).at(-1)] || "text/javascript",
        "Cache-Control": "no-cache",
      })
      .end(body);
  });
  await new Promise((ok, no) =>
    server.once("error", no).listen(port, "127.0.0.1", ok),
  );
  return server;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const server = await serve(resolve(".build/studio"), 4378);
  console.log("http://127.0.0.1:" + server.address().port + "/studio");
}
