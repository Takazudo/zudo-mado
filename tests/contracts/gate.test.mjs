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
import { resolve } from "node:path";

test("CI rejects a missing owner, a deleted suite and a corrupt package fixture", () => {
  const cwd = mkdtempSync(".build/gate-");
  const git = (...args) => execFileSync("git", args, { cwd });
  const run = (...args) =>
    spawnSync(process.execPath, [resolve("tools/check.mjs"), ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, MADO_CI_LANE: "" },
    });
  try {
    git("init", "-q");
    mkdirSync(cwd + "/tests/contracts", { recursive: true });
    mkdirSync(cwd + "/apps/device", { recursive: true });
    writeFileSync(cwd + "/apps/device/app.json", "{}");
    const checker = cwd + "/tests/contracts/check.mjs";
    const module = JSON.stringify(resolve("packages/contract/index.mjs"));
    writeFileSync(
      checker,
      "import {unpack} from " +
        module +
        ';import {readFileSync} from "node:fs";await unpack(readFileSync("tests/contracts/bad.mado"))',
    );
    copyFileSync("contracts/example.json", cwd + "/tests/contracts/bad.mado");
    assert.match(run("matrix").stderr, /Missing suite U/);
    const bad = run("present");
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /FORMAT/);
    assert.equal(run("all").status, 1);
    assert.equal(run("site-partial").status, 1);
    const u = cwd + "/apps/device/check.mjs";
    writeFileSync(u, 'throw Error("synthetic")');
    git("add", "--", "apps/device", "tests/contracts");
    const base = git("write-tree").toString().trim();
    git("rm", "-q", "--cached", "-r", "apps/device");
    rmSync(cwd + "/apps/device", { recursive: true });
    const head = git("write-tree").toString().trim();
    const commit = git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=ci@example.test",
      "commit-tree",
      head,
      "-m",
      "fixture",
    )
      .toString()
      .trim();
    git("update-ref", "HEAD", commit);
    assert.match(run("matrix", base).stderr, /Missing suite U/);
  } finally {
    rmSync(cwd, { recursive: true });
  }
});
