import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

export function checkRevision(env, checkout, main) {
  assert.equal(env.GITHUB_ACTIONS, "true");
  assert.equal(env.GITHUB_REPOSITORY, "Takazudo/zudo-mado");
  assert.equal(env.GITHUB_EVENT_NAME, "push");
  assert.equal(
    env.GITHUB_RUN_ATTEMPT,
    "1",
    "only the first attempt may deploy",
  );
  assert.equal(env.GITHUB_REF, "refs/heads/main");
  assert.equal(
    env.GITHUB_WORKFLOW_REF,
    "Takazudo/zudo-mado/.github/workflows/verify.yml@refs/heads/main",
  );
  assert.match(env.GITHUB_SHA, /^[0-9a-f]{40}$/);
  assert.equal(checkout, env.GITHUB_SHA, "wrong checkout");
  assert.equal(main, env.GITHUB_SHA, "superseded main");
}

export function checkSettings(env) {
  // Never include credential values in assertion diagnostics.
  assert(
    /^[a-f0-9]{32}$/.test(env.CLOUDFLARE_ACCOUNT_ID ?? ""),
    "site-production account ID missing or invalid",
  );
  assert(env.CLOUDFLARE_API_TOKEN?.trim(), "site-production token missing");
}

if (import.meta.main) {
  const head = execFileSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
  checkRevision(process.env, head, process.env.MAIN_SHA);
  checkSettings(process.env);
}
