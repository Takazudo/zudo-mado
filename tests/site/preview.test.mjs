import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";
import { product, inventory, serve } from "../../apps/site/build.mjs";
import { admit } from "../../deploy/static.mjs";

test("production preview serves a closed inventory and recovers to real Studio playback", async (t) => {
  mkdirSync(".build", { recursive: true });
  const dir = mkdtempSync(resolve(".build/w-release-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const { files, pins } = await product(dir);
  // Apply the release packager's full admission check to the actual W output.
  assert.deepEqual(admit(dir, files), files);
  console.log("W entry.ts release inventory admitted", files.length);
  const server = await serve(dir, 0, pins);
  t.after(() => server.close());
  const origin = "http://127.0.0.1:" + server.address().port;
  const sw = readFileSync(dir + "/sw.js", "utf8");
  const demo = "/assets/studio-lantern.mado";
  const runtime = [
    demo,
    "/core.wasm",
    "/assets/studio-worker.mjs",
    "/assets/studio-output.mjs",
  ];
  assert.deepEqual(pins.map((p) => p.path).sort(), [...runtime].sort());
  for (const { path, bytes, digest } of files) {
    const res = await fetch(origin + path);
    assert.equal(res.status, 200, path);
    const content = await res.bytes();
    assert.equal(content.length, bytes);
    assert.equal(createHash("sha256").update(content).digest("hex"), digest);
    if (runtime.includes(path)) {
      assert.equal(res.headers.get("cache-control"), "no-store");
      assert(!sw.includes(path));
      assert.equal(
        res.headers.get("content-type"),
        path === demo
          ? "application/octet-stream"
          : path.endsWith(".wasm")
            ? "application/wasm"
            : "text/javascript",
      );
      console.log(path, bytes, digest);
    }
    if (path.endsWith(".js"))
      assert.doesNotMatch(
        new TextDecoder().decode(content),
        /テスト用スタジオ|作者用 \.mado|127\.0\.0\.1:4378|member@example\.test/,
      );
  }
  assert(files.some((f) => f.path === "/NOTICE.txt"));
  assert.throws(() => inventory(dir, pins.slice(1)), /Incomplete/);
  assert.throws(
    () =>
      inventory(
        dir,
        pins.map((p) => ({ ...p, digest: "0".repeat(64) })),
      ),
    /mismatch/,
  );
  writeFileSync(dir + "/private.map", "inert");
  assert.throws(() => inventory(dir, pins), /Unexpected/);
  assert.equal((await fetch(origin + "/private.map")).status, 404);
  const browser = await chromium.launch({
    executablePath: process.env.CI
      ? undefined
      : process.env.W_DIAGNOSTIC_BROWSER,
  });
  t.after(() => browser.close());
  const page = await browser.newPage({
    locale: "ja",
    viewport: { width: 360, height: 800 },
    hasTouch: true,
    reducedMotion: "reduce",
    serviceWorkers: "block",
  });
  const requests = [];
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (r) => requests.push(new URL(r.url()).pathname));
  await page.addInitScript(() => {
    const Audio = window.AudioContext;
    window.AudioContext = class extends Audio {
      constructor() {
        super({ sampleRate: 48000 });
        window.lastAudio = this;
      }
    };
    // Observe the real output alongside the normal destination connection.
    const Worklet = window.AudioWorkletNode;
    window.AudioWorkletNode = class extends Worklet {
      constructor(context, ...options) {
        super(context, ...options);
        const analyser = context.createAnalyser();
        this.connect(analyser);
        const silent = context.createGain();
        silent.gain.value = 0;
        analyser.connect(silent).connect(context.destination);
        const samples = new Float32Array(analyser.fftSize);
        window.peak = () => {
          analyser.getFloatTimeDomainData(samples);
          return Math.max(...samples.map(Math.abs));
        };
      }
    };
  });
  await page.goto(origin);
  await page.getByText(/WEB PREVIEW/).waitFor();
  await page.tap(".stage .primary");
  const select = page.getByRole("button", {
    name: "SDKデモ・光のものさしを試す",
  });
  await select.waitFor();
  assert.equal(page.url(), origin + "/studio");
  assert.equal(await page.locator("#start").count(), 0);
  assert(
    !requests.some(
      (path) => runtime.includes(path) || path.startsWith("/api/"),
    ),
  );
  await page.route("**" + demo, (r) => r.fulfill({ status: 503, body: "" }), {
    times: 1,
  });
  await select.tap();
  await page.getByText(/デモを確認できませんでした/).waitFor();
  assert(await select.evaluate((el) => document.activeElement === el));
  await select.tap();
  await page.waitForSelector("#start");
  assert.match(
    await page.textContent("#title"),
    /光のものさし 1\.0\.0 .*CC0-1\.0/,
  );
  assert.equal(await page.evaluate(() => !!window.lastAudio), false);
  assert.equal(
    await page.locator("#hash").textContent(),
    "8e96e42332614f381f2edd9028767291d4f0201f3e394283414be3a129092093",
  );
  assert.deepEqual(
    requests.filter((path) => runtime.includes(path)),
    [demo, demo],
  );
  await page.route(
    "**/core.wasm",
    (r) => r.fulfill({ status: 503, body: "" }),
    { times: 1 },
  );
  await page.tap("#start");
  const status = page.locator(".studio [role=status]");
  await status.filter({ hasText: "読み込めません" }).waitFor();
  await page.waitForFunction(() => window.lastAudio.state === "closed");
  await page.tap("#start");
  await status.filter({ hasText: "再生中" }).waitFor();
  await page.tap("#routes button:last-of-type");
  await status.filter({ hasText: "ENGINE" }).waitFor();
  await page.locator('[aria-label="C ゲート"]').focus();
  await page.keyboard.down("Space");
  const measured = await page.waitForFunction(() => {
    const peak = window.peak();
    const levels = [...document.querySelectorAll("meter")].map((m) => m.value);
    const frame = document.querySelector("canvas").dataset.snapshot;
    return (
      peak > 0.0001 &&
      levels.length === 2 &&
      levels.every((n) => n > 0) &&
      frame !== undefined && { peak, levels, frame }
    );
  });
  console.log("W entry.ts Lantern 48000 Hz", await measured.jsonValue());
  await page.keyboard.up("Space");
  mkdirSync("test-results/site-playback", { recursive: true });
  await page.screenshot({
    path: "test-results/site-playback/playing.png",
    fullPage: true,
  });
  await page.tap("#stop");
  await page.waitForFunction(() => window.lastAudio.state === "closed");
  await status.filter({ hasText: "停止中" }).waitFor();
  assert.deepEqual(
    await page
      .locator("meter")
      .evaluateAll((meters) => meters.map((m) => m.value)),
    [0, 0],
  );
  assert.match(await status.textContent(), /停止中.*THRU/);
  await page.goBack();
  await page.waitForSelector(".stage");
  await page.goForward();
  await select.waitFor();
  await page.reload();
  await select.waitFor();
  assert.equal(await page.locator("#start").count(), 0);
  await page.goto(origin + "/studio?id=001&v=1.0.0");
  await page.waitForSelector("main [role=alert]");
  assert.equal(await page.locator("#start").count(), 0);
  assert(!requests.some((path) => path.startsWith("/api/")));
  assert.deepEqual(errors, []);
});
