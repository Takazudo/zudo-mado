import { run } from "node:test";
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  lstatSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { resolve } from "node:path";
import suites from "./suites.json" with { type: "json" };

const firmware = ["K", "O", "E"];
const ordinary = (path) => lstatSync(path, { throwIfNoEntry: false })?.isFile();
function source(path) {
  return (
    ordinary(path) &&
    readFileSync(path, "utf8")
      .replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "")
      .trim()
  );
}
function implementation(key, paths) {
  if (key === "F") {
    return [
      "packages/contract/index.mjs",
      "packages/contract/routes.mjs",
      "packages/contract/wire.mjs",
      "design/fixture.mjs",
    ].every((path) => paths.includes(path) && source(path));
  }
  if (/^P\d\d$/.test(key)) {
    for (
      let n = 10 * Number(key.slice(1)) - 9;
      n <= 10 * Number(key.slice(1));
      n++
    ) {
      const id = String(n).padStart(3, "0");
      const dir = suites[key][0] + "/" + id;
      const meta = JSON.parse(readFileSync(dir + "/manifest.json"));
      const graph = JSON.parse(readFileSync(dir + "/graph.json"));
      assert(
        meta.id === id && graph.meta?.id === id && graph.nodes?.length,
        "Missing graph " + id,
      );
    }
    return true;
  }
  const pattern = firmware.includes(key)
    ? /\.(c|cc|cpp|cxx)$/i
    : ({
        H: /\.(sh|mjs|ts|py)$/,
        X: /(graph\.json|\.(mjs|ts|js|py))$/,
        B: /\.(kicad_pcb|kicad_sch|ts|py|mjs)$/,
        D: /\.(mdx?|astro|tsx?)$/,
        J: /\.(mdx?|json|mjs)$/,
        L: /\.(sh|mjs|ts|yml|yaml)$/,
      }[key] ?? /\.(?:[cm]?[jt]sx?|py|astro|vue|svelte|rs)$/);
  return paths.some(
    (path) =>
      pattern.test(path) &&
      !/(^|\/)(tests?|check\.mjs|node_modules)(\/|$)|\.(test|spec)\./.test(
        path,
      ) &&
      source(path),
  );
}

export function inspect(key, paths) {
  assert(Object.hasOwn(suites, key), "Unknown suite " + key);
  const entry = suites[key][0] + "/check.mjs";
  assert(ordinary(entry), "Missing suite " + key + " " + entry);
  assert(source(entry), "Empty suite " + key);
  assert(implementation(key, paths), "Missing implementation " + key);
  const tests = paths.filter((path) => path.endsWith(".test.mjs"));
  assert(tests.length, "Missing owner tests " + key);
  if (key === "F")
    for (const name of ["graph", "adapters", "transport", "gate"])
      assert(
        tests.includes("tests/contracts/" + name + ".test.mjs"),
        "Missing contract tests " + name,
      );
  for (const path of tests) {
    const code = source(path);
    // Static floor against placeholder callbacks. The runner below independently
    // checks execution. Review still has to establish what the assertions prove.
    assert(
      code && /\bassert(?:\.\w+)?\s*\(/.test(code),
      "Missing assertion in " + path,
    );
  }
  return { entry, tests: new Set(tests.map((path) => resolve(path))) };
}

function checkBuild(key, dir) {
  const native = key === "K";
  const path = dir + (native ? "/native" : "/firmware.elf");
  assert(ordinary(path), "Missing fresh build " + path);
  const elf = readFileSync(path);
  assert(
    elf.length > 64 &&
      elf.subarray(0, 6).toString("hex") ===
        (native ? "7f454c460201" : "7f454c460101") &&
      elf.readUInt16LE(18) === (native ? 62 : 40) &&
      (elf.readUInt16LE(16) === 2 || (native && elf.readUInt16LE(16) === 3)),
    "Invalid executable " + path,
  );
  if (native) {
    const wasm = dir + "/core.wasm";
    assert(ordinary(wasm), "Missing fresh build " + wasm);
    const module = new WebAssembly.Module(readFileSync(wasm));
    assert(
      WebAssembly.Module.exports(module).some((e) => e.kind === "function"),
      "No WASM exports",
    );
  }
}
export async function verify(key, { entry, tests }) {
  console.log("Running", key, entry);
  let dir;
  if (firmware.includes(key)) {
    mkdirSync(".build", { recursive: true });
    dir = resolve(mkdtempSync(".build/" + key + "-"));
    process.env.MADO_BUILD_DIR = dir;
  }
  try {
    let success = false;
    // Node also reports a synthetic pass for a file containing no tests.
    for await (const { type, data } of run({ files: [entry] })) {
      switch (type) {
        case "test:stdout":
          process.stdout.write(data.message);
          break;
        case "test:stderr":
          process.stderr.write(data.message);
          break;
        case "test:fail":
          console.error(data.name, data.details.error);
          break;
        case "test:pass":
          if (
            data.entryFile === resolve(entry) &&
            data.details.type === "test" &&
            !data.skip &&
            !data.todo
          ) {
            tests.delete(data.file);
            console.log("ok", data.name);
          }
          break;
        case "test:summary":
          if (!data.file)
            success =
              data.success &&
              !data.counts.skipped &&
              !data.counts.todo &&
              !data.counts.cancelled;
      }
    }
    assert(success, key + " failed or incomplete");
    assert(!tests.size, "Unexecuted owner tests " + [...tests].join(", "));
    if (dir) checkBuild(key, dir);
  } finally {
    if (dir) {
      delete process.env.MADO_BUILD_DIR;
      rmSync(dir, { recursive: true, force: true });
    }
  }
}
