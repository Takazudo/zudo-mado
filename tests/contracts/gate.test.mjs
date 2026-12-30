import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync, execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  rmSync,
  copyFileSync,
} from "node:fs";
import { resolve, dirname } from "node:path";
import suites from "../../tools/suites.json" with { type: "json" };

function sandbox(t) {
  mkdirSync(".build", { recursive: true });
  const cwd = mkdtempSync(".build/gate-");
  t.after(() => rmSync(cwd, { recursive: true }));
  const git = (...args) => execFileSync("git", args, { cwd }).toString().trim();
  git("init", "-q");
  const put = (path, content) => {
    const file = cwd + "/" + path;
    mkdirSync(dirname(file), { recursive: true });
    if (content === undefined) copyFileSync(path, file);
    else writeFileSync(file, content);
  };
  function run(mode, lane = "", base) {
    const result = spawnSync(
      process.execPath,
      [resolve("tools/check.mjs"), mode, ...(base ? [base] : [])],
      {
        cwd,
        encoding: "utf8",
        env: {
          ...process.env,
          MADO_CI_LANE: lane,
          NODE_TEST_CONTEXT: undefined,
        },
      },
    );
    assert.ifError(result.error);
    return result;
  }
  function reject(mode, why, lane, base) {
    const { status, stderr, stdout } = run(mode, lane, base);
    assert.equal(status, 1, stdout + stderr);
    assert.match(stderr, why);
  }
  return { cwd, git, put, run, reject };
}
const probe =
  'import test from "node:test";import assert from "node:assert/strict";test("probe",()=>assert.equal(3+4,7))';
function foundation(put) {
  for (const path of [
    "packages/contract/index.mjs",
    "packages/contract/routes.mjs",
    "packages/contract/wire.mjs",
    "design/fixture.mjs",
  ])
    put(path);
  const names = ["graph", "gate", "transport", "adapters"];
  for (const name of names) put("tests/contracts/" + name + ".test.mjs", probe);
  put(
    "tests/contracts/check.mjs",
    names.map((n) => 'import "./' + n + '.test.mjs"').join("\n"),
  );
}
test("CI rejects a missing owner, a deleted suite and a corrupt package fixture", (t) => {
  const { cwd, git, put, reject } = sandbox(t);
  foundation(put);
  put("apps/device/app.json", "{}");
  put(
    "tests/contracts/graph.test.mjs",
    "import {unpack} from " +
      JSON.stringify(resolve("packages/contract/index.mjs")) +
      ';import test from "node:test";import assert from "node:assert/strict";import {readFileSync} from "node:fs";test("corruption",async()=>assert.ok(await unpack(readFileSync("tests/contracts/bad.mado"))))',
  );
  copyFileSync("contracts/example.json", cwd + "/tests/contracts/bad.mado");
  reject("matrix", /Missing suite U/);
  reject("present", /FORMAT/);
  reject("all", /Missing suite U/);
  reject("site-partial", /Missing suite U/);
  put("apps/device/check.mjs", 'throw Error("synthetic")');
  git("add", "--", "apps/device", "tests/contracts");
  const base = git("write-tree");
  git("rm", "-q", "--cached", "-r", "apps/device");
  rmSync(cwd + "/apps/device", { recursive: true });
  const commit = git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=ci@example.test",
    "commit-tree",
    git("write-tree"),
    "-m",
    "fixture",
  );
  git("update-ref", "HEAD", commit);
  reject("matrix", /Missing suite U/, "", base);
});
test("all 26 empty checks cannot satisfy any plan or build lane", (t) => {
  const { put, reject } = sandbox(t);
  for (const [dir] of Object.values(suites))
    put(dir + "/check.mjs", " // placeholder");
  for (const mode of ["F", "present", "matrix", "all", "site-partial"])
    reject(mode, /Empty suite F/);
  for (const [lane, key] of [
    ["native-wasm", "K"],
    ["arm", "E"],
  ])
    reject("present", new RegExp("Empty suite " + key), lane);
  put("tests/contracts/check.mjs", "console.log('ok')");
  reject("F", /Missing implementation F/);
});
test("owner tests must execute, skips, failures and no-op entrypoints fail", (t) => {
  const { put, reject, run } = sandbox(t);
  foundation(put);
  const entry = "tests/contracts/check.mjs";
  put(entry, "console.log('ok')");
  reject("F", /Unexecuted owner tests/);
  foundation(put);
  put(
    "tests/contracts/graph.test.mjs",
    'import test from "node:test";test("nothing",()=>{})',
  );
  reject("F", /Missing assertion/);
  for (const replacement of [
    probe.replace("test(", "test.skip("),
    probe.replace("3+4", "3-4"),
  ]) {
    put("tests/contracts/graph.test.mjs", replacement);
    reject("present", /F failed/);
  }
  put("tests/contracts/graph.test.mjs", probe);
  const valid = run("F");
  assert.equal(valid.status, 0, valid.stderr);
  for (const lane of ["native-wasm", "arm"])
    reject("present", /No work for lane/, lane);
});
test("dedicated build lanes require owned source, executed tests and fresh binaries", (t) => {
  const { put, reject } = sandbox(t);
  foundation(put);
  for (const [key, lane] of [
    ["K", "native-wasm"],
    ["O", "arm"],
    ["E", "arm"],
  ]) {
    const [dir] = suites[key];
    put(dir + "/check.mjs", 'import "./build.test.mjs"');
    put(dir + "/build.test.mjs", probe);
    reject("matrix", new RegExp("Missing implementation " + key));
    put(dir + "/main.cpp", "int main(){return 0;}");
    reject("present", new RegExp("Missing fresh build .*" + key + "-"), lane);
    put(dir + "/check.mjs", "console.log('ok')");
    reject(key, /Unexecuted owner tests/);
    put(dir + "/check.mjs", 'import "./build.test.mjs"');
  }
});
