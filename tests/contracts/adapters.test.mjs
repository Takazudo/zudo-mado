import assert from "node:assert/strict";
import test from "node:test";
import { dispatch, route, ordered } from "../../packages/contract/routes.mjs";
import { local, mailbox } from "../../tools/local.mjs";
import { discover } from "../../tools/discover.mjs";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
test("local D1, private R2, no live mail", async () => {
  const mf = local();
  try {
    const db = await mf.getD1Database("DB"),
      bucket = await mf.getR2Bucket("PROGRAMS");
    assert.equal(await db.prepare("SELECT 24+24 AS value").first("value"), 48);
    await bucket.put("synthetic", "data");
    assert.equal(await (await bucket.get("synthetic")).text(), "data");
    const res = await mf.dispatchFetch("http://localhost/api/v1/programs");
    assert.equal(res.status, 503);
    assert.equal(
      (await mf.dispatchFetch("http://localhost/__fixture")).status,
      404,
    );
  } finally {
    await mf.dispose();
  }
  const mail = mailbox();
  await assert.rejects(mail.send("other@invalid.test", "123"), /MAIL_DISABLED/);
  await mail.send("a@example.test", "123");
  assert.equal(mail.take("a@example.test"), "123");
  assert.equal(mail.take("a@example.test"), undefined);
});
test("adapters and deterministic discovery", async () => {
  const api = dispatch({
    identity: () => new Response("session"),
    studio: () => new Response("studio"),
  });
  for (const [path, target] of [
    ["/api/v1/session", "session"],
    ["/studio", "studio"],
  ]) {
    const response = await api(new Request("https://example.test" + path), {
      DB: {},
      PROGRAMS: {},
    });
    assert.equal(await response.text(), target);
  }
  assert.equal(route("/api/v1/sessionX"), null);
  assert.equal(route("/__fixture"), null);
  assert.equal(route("/programs/user/demo/test"), "gallery");
  assert.throws(() => ordered([{ id: "a" }, { id: "a" }]), /ID/);
  const root = mkdtempSync(".build/discover-");
  try {
    for (const id of ["022", "003"]) {
      const dir = root + "/programs/p01/" + id;
      mkdirSync(dir, { recursive: true });
      writeFileSync(dir + "/manifest.json", JSON.stringify({ id }));
    }
    assert.deepEqual(
      discover(root).programs.map((x) => x.id),
      ["003", "022"],
    );
  } finally {
    rmSync(root, { recursive: true });
  }
});
