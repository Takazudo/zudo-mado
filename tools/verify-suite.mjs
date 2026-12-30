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

// Git blob IDs for the reviewed I/O-only snapshot. No directory wildcards.
export const ioFiles = Object.freeze({
  "hardware/contracts/README.md": "da806747e705a0a1a2f31693617aa51fb5a96ebd",
  "hardware/contracts/io.json": "4276b3c9081bd067b8f9f31d8eca48b6158582f0",
  "hardware/contracts/pins.h": "461dbe8a169146e3bf38d16ac18accb44c309697",
  "hardware/contracts/pins.tsv": "9b3b9481850cb83b5d9ca4a448b1d01ce097086c",
  "hardware/contracts/sources.json": "d63bdb2bf583aa96662f6446699e6bed8b6e1b37",
  "hardware/tool/assignments.py": "c633aa5e8413c741fa6ea195d35779b2970f989a",
  "hardware/tool/audit.py": "63e5ed5dc37986fc6967c92a58c767745b347adf",
  "hardware/tool/io.test.mjs": "7861e2166fb9e9c67bd4279a658c88becfd3e5c3",
  "hardware/tool/mutations.py": "8e71e201cc6a3010402a906a7e9d195232069b2b",
  "hardware/tool/pins.mjs": "0f262562ce09baabf1327567b0fae28df1683297",
  "hardware/tool/rounds/001/channel.json":
    "03dc78ae53e64332adc7e63cf70327c0dd800c3d",
});
export const ioCases = {
  "hardware/tool/io.test.mjs": [
    "IO v1 exports match the author table and independent package audit",
    "independent v1 audit covers each contact field, macro, DMA role, lane and clock",
    "independent audit rejects changed USB, control, clock, ADC and panel assignments",
    "all sixteen protected input intents include each physical return",
    "DMA, AF, clocks, bus overhead and panel colour assignments",
    "round 001 evidence identifies real contacts and intentional NC",
  ],
  "tests/contracts/transport.test.mjs": [
    "CDC CRC and handoff",
    "edge pairs retain both transitions",
    "RP and Seed exchange little endian sensor and frame blocks",
    "CDC arbitrary segmentation, coalescing and disconnect discard",
    "export pages are bound to sequence, byte offset, LIST size and digest",
    "SPI NACK, control, response and poll agree with independent CRC vectors",
    "resume binds staged and verified transactions to one device and target",
    "matching invalid resume destination pair/101 is rejected",
    "matching invalid resume destination program/null is rejected",
    "matching invalid resume destination program/-1 is rejected",
    "matching invalid resume destination program/101.5 is rejected",
    "program slots respect confirmed capacity and preserve transfer limits",
  ],
};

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
  const io = key === "H-contract";
  assert(io || Object.hasOwn(suites, key), "Unknown suite " + key);
  const entry = io
    ? "tools/h-contract/check.mjs"
    : suites[key][0] + "/check.mjs";
  assert(
    ordinary(entry) && (key !== "H" || paths.includes(entry)),
    "Missing suite " + key + " " + entry,
  );
  assert(source(entry), "Empty suite " + key);
  const implementationPaths =
    key === "H" ? paths.filter((path) => !Object.hasOwn(ioFiles, path)) : paths;
  assert(
    implementation(io ? "H" : key, implementationPaths),
    "Missing implementation " + key,
  );
  const tests = io
    ? Object.keys(ioCases)
    : paths.filter((path) => path.endsWith(".test.mjs"));
  if (key === "H")
    assert(
      tests.some((path) => !Object.hasOwn(ioFiles, path)),
      "Missing H generator tests",
    );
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
  // Each expected case must pass once in the specified file. A synthetic
  // file pass, a duplicate name or extra transport cases cannot replace I/O.
  const records = new Map();
  if (key === "H-contract") {
    console.log("PARTIAL H I/O ONLY — generator and full H not verified");
    for (const [path, names] of Object.entries(ioCases))
      records.set(resolve(path), new Set(names));
  }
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
            if (records.size) {
              assert(
                data.nesting === 0 && records.get(data.file)?.delete(data.name),
                "Unexpected H-contract case " + data.file + " " + data.name,
              );
            }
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
    for (const [file, names] of records)
      assert(
        !names.size,
        "Missing H-contract cases in " + file + ": " + [...names].join(", "),
      );
    if (records.size)
      for (const [path, names] of Object.entries(ioCases))
        console.log("H-contract verified", path, names.length);
    if (dir) checkBuild(key, dir);
  } finally {
    if (dir) {
      delete process.env.MADO_BUILD_DIR;
      rmSync(dir, { recursive: true, force: true });
    }
  }
}
