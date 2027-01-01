import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync, execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  rmSync,
  copyFileSync,
  readFileSync,
  chmodSync,
  symlinkSync,
  renameSync,
} from "node:fs";
import { resolve, dirname } from "node:path";
import suites from "../../tools/suites.json" with { type: "json" };

import { ioFiles, ioCases } from "../../tools/verify-suite.mjs";

function sandbox(t, localRunner = false) {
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
      [
        resolve(localRunner ? cwd : ".", "tools/check.mjs"),
        mode,
        ...(base ? [base] : []),
      ],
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

// A disposable copy of the gate uses synthetic blob IDs. No override exists
// in the real CLI, and a real split is never required to run F alone.
const ioTest = "hardware/tool/io.test.mjs";
const transportTest = "tests/contracts/transport.test.mjs";
const wrapper = "tools/h-contract/check.mjs";
function syntheticCases(names) {
  return (
    'import test from "node:test";import assert from "node:assert/strict";\n' +
    names
      .map((name) => "test(" + JSON.stringify(name) + ",()=>assert.ok(1))")
      .join("\n")
  );
}
function ioSandbox(t, { extra = false, full = false } = {}) {
  const fixture = sandbox(t, true);
  const { cwd, put, git } = fixture;
  const commit = () => {
    git("add", "-A");
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=ci@example.test",
      "commit",
      "-qm",
      "synthetic gate fixture",
    );
    return git("rev-parse", "HEAD");
  };
  foundation(put);
  for (const path of ["tools/check.mjs", "tools/suites.json", wrapper])
    put(path);
  put(transportTest, syntheticCases(ioCases[transportTest]));
  const data = new Map();
  let runner = readFileSync("tools/verify-suite.mjs", "utf8");
  for (const [path, oid] of Object.entries(ioFiles)) {
    const bytes =
      path === ioTest ? syntheticCases(ioCases[path]) : "fixture for " + path;
    data.set(path, bytes);
    const hash = execFileSync("git", ["hash-object", "--stdin"], {
      input: bytes,
      encoding: "utf8",
      cwd,
    }).trim();
    runner = runner.replace(oid, hash);
  }
  put("tools/verify-suite.mjs", runner);
  const generator = [
    "hardware/check.mjs",
    "hardware/tool/generate.py",
    "hardware/tool/generate.test.mjs",
  ];
  if (full) for (const path of generator) put(path, probe);
  const base = commit();
  if (full) for (const path of generator) rmSync(cwd + "/" + path);
  for (const [path, bytes] of data) put(path, bytes);
  if (extra) put("README.md", "mixed scope");
  const split = commit();
  return { ...fixture, base, split, commit, data };
}
test("isolated admission is partial only and preserves all writer requirements", (t) => {
  const { run, reject, base, put, commit } = ioSandbox(t);
  assert.equal(Object.keys(ioFiles).length, 11);
  assert.deepEqual(
    [ioCases[ioTest].length, ioCases[transportTest].length],
    [6, 12],
  );
  assert.equal(run("matrix", "", base).stdout.trim(), '["assembled"]');
  for (const [mode, lane] of [
    ["H-contract", ""],
    ["present", "assembled"],
  ]) {
    const { status, stdout, stderr } = run(mode, lane, base);
    assert.equal(status, 0, stderr);
    assert.match(stdout, /PARTIAL H I\/O ONLY/);
    assert.equal(
      stdout.split("Running H-contract")[1].match(/^ok /gm).length,
      18,
    );
  }
  reject("H", /Missing suite H/);
  reject("all", /Missing suite H/);
  assert.doesNotMatch(run("site-partial").stdout, /Running H-contract/);
  put("README.md", "later independent F work");
  commit();
  assert.equal(run("present").status, 0);
  put("hardware/boards/board.ts", "export const id=1");
  reject("matrix", /Missing suite B/);
});
test("partial H admission rejects changed scope and downgrade from full H", (t) => {
  for (const [options, why] of [
    [{ extra: true }, /isolated addition/],
    [{ full: true }, /Cannot downgrade/],
  ]) {
    const { reject, base } = ioSandbox(t, options);
    for (const mode of ["H-contract", "matrix", "present"])
      reject(mode, why, "", base);
  }
  const { put, reject, git, base, commit, cwd, split } = ioSandbox(t);
  put("hardware/tool/unreviewed.mjs", "export {}");
  reject("matrix", /path set differs/, "", base);
  rmSync(cwd + "/hardware/tool/unreviewed.mjs");
  put("unassigned.txt", "unassigned");
  reject("present", /Unassigned path/, "", base);
  rmSync(cwd + "/unassigned.txt");
  git("rm", "-qr", "hardware");
  commit();
  reject("matrix", /path set differs/, "", split);
  reject("present", /path set differs/);
});
test("H-contract checks committed and working bytes, index, mode and links", (t) => {
  const { cwd, put, git, commit, reject, split, data } = ioSandbox(t);
  const path = "hardware/contracts/pins.tsv",
    file = cwd + "/" + path;
  renameSync(file, file + ".old");
  reject("matrix", /path set differs/, "", split);
  renameSync(file + ".old", file);
  chmodSync(file, 0o755);
  reject("present", /mode or link/, "", split);
  chmodSync(file, 0o644);
  rmSync(file);
  symlinkSync("io.json", file);
  reject("H-contract", /mode or link/, "", split);
  rmSync(file);
  put(path, "changed");
  reject("matrix", /worktree differs/, "", split);
  git("add", path);
  put(path, data.get(path));
  reject("matrix", /index differs/, "", split);
  put(path, "changed");
  commit();
  reject("matrix", /commit differs/, "", split);
});
test("empty, single-origin, substituted, incomplete or failed H-contract runs fail", (t) => {
  const { put, split, reject } = ioSandbox(t);
  for (const [entry, why] of [
    ["", /Empty suite/],
    ["console.log('ok')", /Unexecuted/],
    ['import "../../tests/contracts/transport.test.mjs"', /Unexecuted/],
    ['import "../../hardware/tool/io.test.mjs"', /Unexecuted/],
  ]) {
    put(wrapper, entry);
    reject("H-contract", why, "", split);
  }
  put(wrapper);
  const names = ioCases[transportTest],
    normal = syntheticCases(names);
  for (const [suite, why] of [
    [syntheticCases(names.slice(1)), /Missing H-contract cases/],
    [
      syntheticCases([...names.slice(1), ioCases[ioTest][0]]),
      /Unexpected H-contract case/,
    ],
    [
      syntheticCases([...names.slice(1), names[1]]),
      /Unexpected H-contract case/,
    ],
    [normal.replace("test(", "test.skip("), /failed or incomplete/],
    [normal.replace("test(", "test.todo("), /failed or incomplete/],
    [normal.replace("ok(1)", "ok(0)"), /failed or incomplete/],
  ]) {
    put(transportTest, suite);
    reject("H-contract", why, "", split);
  }
});
test("adding an entry alone cannot promote I/O checks to full H", (t) => {
  const { put, reject } = ioSandbox(t);
  put("hardware/check.mjs", 'import "./tool/io.test.mjs"');
  for (const mode of ["H", "all", "matrix", "present"])
    reject(mode, /Missing implementation H/);
  put("hardware/tool/build.py", "print(1)");
  reject("H", /Missing H generator tests/);
  put("hardware/tool/build.test.mjs", probe);
  reject("H", /Unexecuted owner tests/);
});

test("Verify shares a real comparison commit across both target branches", (t) => {
  const yaml = readFileSync(".github/workflows/verify.yml", "utf8");
  assert.match(
    yaml,
    /pull_request:\n    branches: \[main, develop\]\n  push:\n    branches: \[main, develop\]/,
  );
  assert.match(yaml, /permissions:\n  contents: read\nconcurrency:/);
  assert.match(
    yaml,
    /BASE: \$\{\{ github.event.pull_request.base.sha \|\| github.event.before \}\}/,
  );
  assert.match(yaml, /base: \$\{\{ steps.plan.outputs.base \}\}/);
  assert.match(
    yaml,
    /verify:\n    needs: plan[\s\S]*BASE: \$\{\{ needs.plan.outputs.base \}\}[\s\S]*present "\$BASE"/,
  );
  const script = yaml.match(
    /- id: plan\n        run: \|\n([\s\S]+?)          jobs=\$\(node tools\/check.mjs matrix "\$BASE"\)/,
  )[1];
  const { cwd, git } = sandbox(t);
  const zero = "0".repeat(40);
  function check(event, base, expected) {
    writeFileSync(cwd + "/output", "");
    const result = spawnSync("bash", ["-ec", script], {
      cwd,
      encoding: "utf8",
      env: {
        ...process.env,
        BASE: base,
        GITHUB_EVENT_NAME: event,
        GITHUB_OUTPUT: "output",
      },
    });
    if (!expected) return assert.notEqual(result.status, 0);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      readFileSync(cwd + "/output", "utf8").trim(),
      "base=" + expected,
    );
  }
  const commit = () => {
    git(
      "-c",
      "user.name=test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "--allow-empty",
      "-qm",
      "fixture",
    );
    return git("rev-parse", "HEAD");
  };
  const root = commit();
  check("push", zero, null);
  git("update-ref", "refs/remotes/origin/main", root);
  check("push", zero, root);
  const parent = commit();
  commit();
  check("push", zero, parent);
  check("push", root, root);
  check("pull_request", root, root);
  check("pull_request", zero, null);
  check("push", "a".repeat(40), null);
});

test("Web Preview requires the owned main push and all Verify lanes", () => {
  const yaml = readFileSync(".github/workflows/verify.yml", "utf8");
  const call = "./.github/workflows/deploy-mado.yml";
  const forwarding =
    "    secrets:\n      CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}";
  assert.equal(yaml.split(call).length, 2);
  assert.doesNotMatch(
    yaml.replace(forwarding, ""),
    /workflow_dispatch|pull_request_target|\bsecrets\b|CLOUDFLARE_/i,
  );
  assert.match(yaml, /lane: \$\{\{ fromJSON\(needs.plan.outputs.jobs\) \}\}/);
  const job = yaml.split("\n  web-preview:\n")[1].trimEnd();
  const [header, body] = job.split("    if: >-\n");
  assert.equal(header, "    needs: [plan, verify]\n");
  const [condition, permissions] = body.split("\n    permissions:\n");
  assert.equal(
    permissions,
    "      contents: read\n    uses: " + call + "\n" + forwarding,
  );
  const clauses = condition.trim().split(/\s+&&\s+/);
  const push = {
    "github.repository": "Takazudo/zudo-mado",
    "github.event_name": "push",
    "github.run_attempt": "1",
    "github.ref": "refs/heads/main",
    "github.event.after": "current",
    "github.sha": "current",
    "needs.plan.result": "success",
    "needs.verify.result": "success",
  };
  const allowed = (change) => {
    const context = { ...push, ...change };
    return clauses.every((clause) => {
      const [, key, literal, ref] = clause.match(
        /^([\w.]+) == (?:'([^']+)'|(github\.sha))$/,
      );
      return context[key] === (literal ?? context[ref]);
    });
  };
  assert.ok(allowed({}));
  assert.ok(allowed({ "github.event.after": "fix", "github.sha": "fix" }));
  for (const change of [
    { "github.repository": "fork/zudo-mado" },
    { "github.event_name": "pull_request" },
    { "github.event_name": "workflow_dispatch" },
    { "github.run_attempt": "2" },
    { "github.ref": "refs/heads/develop" },
    { "github.ref": "refs/tags/main" },
    { "github.event.after": "other" },
    { "github.sha": "other" },
  ])
    assert.equal(allowed(change), false, JSON.stringify(change));
  for (const job of ["plan", "verify"])
    for (const result of ["failure", "cancelled", "skipped"])
      assert.equal(allowed({ ["needs." + job + ".result"]: result }), false);
});
