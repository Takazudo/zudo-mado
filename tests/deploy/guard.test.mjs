import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { checkRevision, checkSettings } from "../../deploy/guard.mjs";

const head = "a".repeat(40);
const event = {
  GITHUB_ACTIONS: "true",
  GITHUB_REPOSITORY: "Takazudo/zudo-mado",
  GITHUB_REF: "refs/heads/main",
  GITHUB_EVENT_NAME: "push",
  GITHUB_RUN_ATTEMPT: "1",
  GITHUB_WORKFLOW_REF:
    "Takazudo/zudo-mado/.github/workflows/verify.yml@refs/heads/main",
  GITHUB_SHA: head,
};

test("publish only a verified, current main push", () => {
  checkRevision(event, head, head);
  for (const change of [
    { GITHUB_ACTIONS: "false" },
    { GITHUB_REPOSITORY: "fork/zudo-mado" },
    { GITHUB_EVENT_NAME: "pull_request" },
    { GITHUB_EVENT_NAME: "workflow_dispatch" },
    { GITHUB_REF: "refs/heads/develop" },
    { GITHUB_WORKFLOW_REF: "other.yml" },
  ])
    assert.throws(() => checkRevision({ ...event, ...change }, head, head));
  const stale = "b".repeat(40);
  assert.throws(() => checkRevision(event, head, stale), /superseded/);
  assert.throws(() => checkRevision(event, stale, head), /checkout/);
});

test("reject reruns even on current main and accept a fresh push after a fix", () => {
  for (const attempt of ["2", "10", undefined]) {
    assert.throws(
      () =>
        checkRevision({ ...event, GITHUB_RUN_ATTEMPT: attempt }, head, head),
      /first attempt/,
    );
  }
  const fix = "c".repeat(40);
  checkRevision({ ...event, GITHUB_SHA: fix }, fix, fix);
});

test("fail closed for absent production settings", () => {
  const settings = {
    CLOUDFLARE_ACCOUNT_ID: "0".repeat(32),
    CLOUDFLARE_API_TOKEN: "test",
  };
  checkSettings(settings);
  for (const key of Object.keys(settings)) {
    assert.throws(() => checkSettings({ ...settings, [key]: " " }));
    assert.throws(() => checkSettings({ ...settings, [key]: undefined }));
  }
});

test("account preflight and production reject malformed IDs without logging values", () => {
  const name = "CLOUDFLARE_ACCOUNT_ID";
  const id = "0123456789abcdef".repeat(2);
  const run = (input) =>
    spawnSync(process.execPath, ["deploy/account.mjs"], {
      env: {},
      encoding: "utf8",
      input,
    });
  const ok = run(JSON.stringify({ name, value: id }));
  assert.equal(ok.status, 0);
  assert.equal(ok.stdout + ok.stderr, "site-production account ID format OK\n");
  for (const value of [
    "",
    id.slice(1),
    id.toUpperCase(),
    id + "\n",
    " " + id,
  ]) {
    const result = run(JSON.stringify({ name, value }));
    assert.equal(result.status, 1);
    const reason = value ? /32 lowercase hex/ : /missing/;
    assert.match(result.stderr, reason);
    assert.throws(
      () => checkSettings({ [name]: value, CLOUDFLARE_API_TOKEN: "test" }),
      reason,
    );
    if (value) assert(!(result.stdout + result.stderr).includes(value.trim()));
  }
  for (const input of [id, JSON.stringify({ name: "OTHER", value: id })]) {
    const result = run(input);
    assert.equal(result.status, 1);
    assert(!(result.stdout + result.stderr).includes(id));
  }
});

test("workflow isolates credentials and deploys only a successful package by ID and digest", () => {
  const yaml = readFileSync(".github/workflows/deploy-mado.yml", "utf8");
  assert.match(
    yaml,
    /^on:\n  workflow_call:\n    secrets:\n      CLOUDFLARE_API_TOKEN:\n        required: true\n\npermissions:\n  contents: read\n\njobs:\n/m,
  );
  assert.doesNotMatch(
    yaml,
    /workflow_dispatch|pull_request|secrets: inherit|--force/,
  );
  const [build, release] = yaml.split("\n  production:\n");
  // A production-only rerun can reuse the successful package's outputs.
  for (const job of [build, release])
    assert.match(job, /^    if: >-\n      github\.run_attempt == '1' &&$/m);
  assert.match(build, /github\.event\.after == github\.sha/);
  assert.match(
    build,
    /node tools\/check\.mjs L[\s\S]*node deploy\/package\.mjs[\s\S]*actions\/upload-artifact@/,
  );
  assert.match(
    release,
    /needs: package[\s\S]*needs\.package\.result == 'success' && needs\.package\.outputs\.commit == github\.sha/,
  );
  assert.match(
    release,
    /environment: site-production[\s\S]*group: zudo-mado-production\n      cancel-in-progress: false/,
  );
  assert.match(
    release,
    /artifact-ids: .*needs\.package\.outputs\.artifact[\s\S]*needs\.package\.outputs\.digest[\s\S]*sha256sum -c -[\s\S]*git\/ref\/heads\/main[\s\S]*node deploy\/guard.mjs[\s\S]*deploy --prebuilt --mode production --no-provision/,
  );
  assert.doesNotMatch(
    yaml.split("\njobs:\n")[1].split("- name: Publish only")[0],
    /CLOUDFLARE_|\bsecrets\b/i,
  );
  assert.doesNotMatch(release, /package\.mjs|tools\/bootstrap/);
  assert.deepEqual(
    release.split("\n").filter((line) => /CLOUDFLARE_|\bsecrets\b/i.test(line)),
    [
      "          CLOUDFLARE_ACCOUNT_ID: ${{ vars.CLOUDFLARE_ACCOUNT_ID }}",
      "          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}",
    ],
  );
});
