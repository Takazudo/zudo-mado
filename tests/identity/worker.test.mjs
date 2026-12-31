import assert from "node:assert/strict";
import test from "node:test";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { build } from "vite";
import { mailbox } from "../../tools/local.mjs";
import { apply, sql, first, origin } from "./fixtures.mjs";

test("bundled Worker signs in through local service binding with external requests blocked", async (t) => {
  const bundle = await build({
    configFile: false,
    logLevel: "error",
    ssr: { noExternal: true },
    build: {
      write: false,
      target: "esnext",
      ssr: "tests/identity/worker.mjs",
      rolldownOptions: { output: { codeSplitting: false } },
    },
  });
  const inbox = mailbox();
  let outbound = 0;
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      host: "127.0.0.1",
      port: 0,
      workers: [
        {
          name: "identity-test",
          modules: true,
          compatibilityDate: "2026-09-01",
          compatibilityFlags: ["nodejs_compat"],
          script: bundle.output[0].code,
          d1Databases: ["DB"],
          r2Buckets: ["PROGRAMS"],
          bindings: {
            MADO_ORIGIN: origin,
            MADO_MAIL_MODE: "fixture",
            MADO_AUTH_SECRET: crypto.randomUUID() + crypto.randomUUID(),
          },
          outboundService: () => {
            outbound++;
            return new Response(null, { status: 403 });
          },
          serviceBindings: {
            INBOX: async (request) => {
              const { to, code } = await request.json();
              await inbox.send(to, code);
              return new Response(null, { status: 204 });
            },
          },
        },
      ],
    }),
  );
  t.after(() => mf.dispose());
  await apply(await mf.getD1Database("DB"), sql);
  const call = (path, data, cookie) =>
    mf.dispatchFetch(origin + "/api/v1/" + path, {
      method: data ? "POST" : "GET",
      headers: {
        Origin: origin,
        "Idempotency-Key": crypto.randomUUID(),
        "Content-Type": "application/json",
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: data ? JSON.stringify(data) : undefined,
    });
  const r = await call("auth/register", {
    email: first,
    displayName: "テスト",
  });
  assert.equal(r.status, 202);
  const signed = await call("auth/verify", {
    challengeId: (await r.json()).challengeId,
    code: inbox.take(first),
  });
  assert.equal(signed.status, 200);
  const cookie = signed.headers.get("set-cookie").split(";")[0];
  const restored = await call("session", undefined, cookie);
  assert.equal(restored.status, 200);
  assert.deepEqual(await restored.json(), await signed.json());
  assert.equal(outbound, 0);
});
