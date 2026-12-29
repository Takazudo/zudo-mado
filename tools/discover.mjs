import { globSync, readFileSync } from "node:fs";
import { ordered } from "../packages/contract/routes.mjs";
export function discover(cwd = process.cwd()) {
  function collect(pattern) {
    return ordered(
      globSync(pattern, { cwd }).map((path) => {
        const metadata = JSON.parse(readFileSync(cwd + "/" + path, "utf8"));
        if (metadata.id !== path.split("/").at(-2)) throw Error("ID " + path);
        return { ...metadata, path };
      }),
    );
  }
  return {
    apps: collect("apps/*/app.json"),
    programs: collect("programs/p[01][0-9]/*/manifest.json"),
  };
}
