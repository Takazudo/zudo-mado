import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
export function mailbox() {
  const inbox = new Map();
  return {
    async send(to, code) {
      if (!/^[a-z0-9.+_-]+@example\.test$/.test(to))
        throw Error("MAIL_DISABLED");
      inbox.set(to, code);
    },
    take(to) {
      const code = inbox.get(to);
      inbox.delete(to);
      return code;
    },
  };
}
export function local(port = 0) {
  const routes = readFileSync(
    new URL("../packages/contract/routes.mjs", import.meta.url),
    "utf8",
  );
  return new Miniflare(
    convertV4MiniflareOptions({
      host: "127.0.0.1",
      port,
      workers: [
        {
          name: "mado",
          modules: true,
          compatibilityDate: "2026-09-01",
          d1Databases: ["DB"],
          r2Buckets: ["PROGRAMS"],
          script: routes + "\nexport default {fetch:dispatch({})}",
        },
      ],
    }),
  );
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const mf = local(8787);
  console.log("Local bindings only", String(await mf.ready));
}
