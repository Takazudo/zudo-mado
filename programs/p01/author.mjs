import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
export const ids = Array.from({ length: 10 }, (_, i) =>
  String(i + 1).padStart(3, "0"),
);
export async function assemble(id, dir) {
  const { compose, trace } = await import("./" + id + "/source.mjs");
  const graph = compose();
  mkdirSync(join(dir, "examples"), { recursive: true });
  for (const [file, data] of [
    ["graph.json", graph],
    ["examples/trace.json", trace],
  ])
    writeFileSync(join(dir, file), JSON.stringify(data) + "\n");
  for (const cmd of ["validate", "pack"]) {
    const output = execFileSync(
      process.execPath,
      ["sdk/cli.mjs", cmd, dir, "--factory"],
      { encoding: "utf8" },
    );
    console.log(id, cmd, output.split("\n")[0]);
  }
  unlinkSync(join(dir, "parameters.hpp"));
}
