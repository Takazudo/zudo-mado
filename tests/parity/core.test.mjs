import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { build } from "../../sdk/build.mjs";
import { pack } from "../../packages/contract/index.mjs";
import graph from "../../contracts/example.json" with { type: "json" };
const dir = process.env.MADO_BUILD_DIR;
test("ZM1 host, WASM and freestanding M7 link without heap, IO or lock dependencies", async () => {
  assert.ok(dir);
  build(dir);
  writeFileSync(dir + "/reference.mado", await pack(graph));
  execFileSync("ctest", ["--test-dir", dir, "--output-on-failure"], {
    stdio: "inherit",
  });
  const arm = dir + "/m7.elf";
  assert.equal(readFileSync(arm).readUInt16LE(18), 40);
  const symbols = execFileSync("arm-none-eabi-nm", [arm], { encoding: "utf8" });
  assert.doesNotMatch(
    symbols,
    /malloc|_sbrk|_write|printf|mutex|__atomic_|_Zn[aw]|\bU /,
  );
  for (const name of ["zm_load", "zm_step", "zm_render"])
    assert.ok(symbols.includes(" T " + name));
  const module = new WebAssembly.Module(readFileSync(dir + "/core.wasm"));
  assert.deepEqual(WebAssembly.Module.imports(module), []);
});
