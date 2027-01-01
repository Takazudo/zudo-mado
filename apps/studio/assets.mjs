import { build as bundle } from "vite";
import { build } from "../../sdk/build.mjs";
import { example } from "../../sdk/example.mjs";
import { compile, createEngine } from "../../sdk/index.mjs";
import { verifyDemo } from "./demo.mjs";
import { runtime } from "./runtime.mjs";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { resolve } from "node:path";

// Called after W's bundle, in a clean output directory. Return only the
// public runtime inventory. Only the pinned SDK example, no author modules or build tree.
export async function studioAssets(dir) {
  mkdirSync(".build", { recursive: true });
  const tmp = mkdtempSync(resolve(".build/studio-k-"));
  const pins = [];
  function emit(path, bytes) {
    writeFileSync(dir + path, bytes, { flag: "wx" });
    pins.push({
      path,
      digest: createHash("sha256").update(bytes).digest("hex"),
    });
  }
  try {
    build(tmp);
    mkdirSync(dir + "/assets", { recursive: true });
    for (const [path, name] of [
      [runtime.worker, "worker"],
      [runtime.worklet, "output"],
    ]) {
      const result = await bundle({
        configFile: false,
        publicDir: false,
        logLevel: "error",
        build: {
          target: "esnext",
          write: false,
          minify: false,
          lib: {
            entry: resolve("apps/studio/" + name + ".mjs"),
            formats: ["es"],
            fileName: name,
          },
        },
      });
      const outputs = [result].flat().flatMap((item) => item.output);
      const [chunk] = outputs;
      if (
        outputs.length !== 1 ||
        chunk.type !== "chunk" ||
        chunk.imports.length ||
        chunk.dynamicImports.length
      )
        throw Error("Studio requires standalone modules");
      emit(path, chunk.code);
    }
    const core = readFileSync(tmp + "/core.wasm");
    const demo = await verifyDemo(await compile(example()));
    await createEngine(core, demo.bytes);
    emit(runtime.wasm, core);
    emit(runtime.demo, demo.bytes);
    return pins;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
