import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  readFileSync,
  readdirSync,
} from "node:fs";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { bundle, serve } from "../../apps/site/build.mjs";
import { studioAssets } from "../../apps/studio/assets.mjs";
import { runtime } from "../../apps/studio/runtime.mjs";
import { snapshot } from "../../apps/studio/launch.mjs";
import { example } from "../../sdk/example.mjs";
import { compile, createEngine } from "../../sdk/index.mjs";
import ref from "../parity/reference.json" with { type: "json" };

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const source = example();
const program = await compile(source);
const { id, version } = source.meta;
const query = "?id=" + encodeURIComponent(id) + "&v=" + version;
const url = new URL("http://127.0.0.1/studio" + query);
test("W Launch identity is immutable at entry, isolated even for Buffer subviews", async () => {
  const bytes = Buffer.concat([Buffer.of(1), program, Buffer.of(2)]).subarray(
    1,
    -1,
  );
  const input = { id, version, bytes, digest: ref.digest };
  const pending = snapshot(url, input);
  bytes.fill(0);
  input.id = "001";
  input.version = "9.0.0";
  input.digest = "0".repeat(64);
  const entry = await pending;
  assert.deepEqual(entry.bytes, program);
  assert.equal(entry.factory, false);
  assert.equal(entry.digest, ref.digest);
  const good = { id, version, digest: ref.digest, bytes: program };
  const other = await snapshot(url, good);
  other.bytes.fill(0);
  assert.deepEqual(entry.bytes, program);
  assert.equal(await snapshot(new URL("/studio", url), undefined), undefined);
  for (const patch of [
    { id: "001" },
    { version: "1.0.1" },
    { digest: ref.digest.toUpperCase() },
    { bytes: new Uint8Array(65537) },
    { bytes: program.slice(0, -1) },
    { bytes: new Uint8Array(program.length) },
  ])
    await assert.rejects(snapshot(url, { ...good, ...patch }));
  await assert.rejects(snapshot(url, undefined));
  for (const suffix of ["&id=001", "&v=1.0.0"])
    await assert.rejects(snapshot(new URL(url + suffix), good));
  const mismatch = new URL(url);
  mismatch.searchParams.set("v", "2.0.0");
  await assert.rejects(snapshot(mismatch, { ...good, version: "2.0.0" }));
  const factory = example();
  factory.meta.id = "011";
  const unapproved = await compile(factory, { factory: true });
  mismatch.searchParams.set("v", version);
  mismatch.searchParams.set("id", "011");
  await assert.rejects(
    snapshot(mismatch, {
      id: "011",
      version,
      digest: hash(unapproved),
      bytes: unapproved,
    }),
    /OWNER/,
  );
});

const cleanup = [];
after(() => {
  for (const release of cleanup.reverse()) release();
});
async function site() {
  execFileSync("node_modules/.bin/tsc", ["-p", "apps/studio/tsconfig.json"], {
    stdio: "inherit",
  });
  mkdirSync(".build", { recursive: true });
  const dir = mkdtempSync(resolve(".build/studio-site-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  await bundle(dir, [
    {
      name: "studio-integration",
      transform(_, id) {
        if (id.endsWith("/apps/site/entry.ts"))
          return 'import {start} from "./main";import {studio} from "../studio/product";start({studio});';
      },
    },
  ]);
  const pins = await studioAssets(dir);
  console.log("Studio public inventory", JSON.stringify(pins));
  assert.deepEqual(
    pins.map((pin) => pin.path),
    Object.values(runtime),
  );
  for (const path of readdirSync(dir + "/assets").filter(
    (path) => path.endsWith(".js") || path.endsWith(".mjs"),
  )) {
    assert.doesNotMatch(
      readFileSync(dir + "/assets/" + path, "utf8"),
      /lantern\.mado|作者用 \.mado|127\.0\.0\.1:4378/,
    );
  }
  await assert.rejects(
    serve(dir, 0, [{ ...pins[0], digest: "0".repeat(64) }]),
    /mismatch/,
  );
  const server = await serve(dir, 0, pins);
  const origin = "http://127.0.0.1:" + server.address().port;
  cleanup.push(() => server.close());
  for (const { path, digest } of pins) {
    const response = await fetch(origin + path);
    assert.equal(response.status, 200);
    const bytes = await response.bytes();
    assert.equal(hash(bytes), digest);
    if (path === runtime.wasm)
      assert.equal(
        (await createEngine(await WebAssembly.compile(bytes), program)).digest,
        ref.digest,
      );
  }
  for (const path of [
    "/lantern.mado",
    "/apps/studio/author.mjs",
    "/offline.js",
  ])
    assert.equal((await fetch(origin + path)).status, 404);
  return origin;
}
let promise;
const built = () => (promise ??= site());
test("W production bundle accepts only the three pinned Studio runtime files", async () => {
  assert.match(await built(), /^http:\/\/127\.0\.0\.1:/);
});

import { chromium } from "@playwright/test";
import { fixture } from "../../design/serve.mjs";
import { writeFileSync } from "node:fs";

async function metrics(page, selectors) {
  await page.evaluate(() => document.fonts.ready);
  return page.evaluate(
    (selectors) =>
      selectors.map((selector) => {
        const c = getComputedStyle(document.querySelector(selector));
        return [
          c.backgroundColor,
          c.color,
          c.fontFamily,
          c.fontSize,
          c.lineHeight,
          c.borderRadius,
          c.minHeight,
        ];
      }),
    selectors,
  );
}
function contrast([a, b]) {
  function light(rgb) {
    const [r, g, b] = rgb
      .match(/\d+/g)
      .map((n) => n / 255)
      .map((n) => (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4));
    return 0.05 + 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  const ratio = light(a) / light(b);
  return Math.max(ratio, 1 / ratio);
}
async function geometry(p, touch) {
  const layout = await p.evaluate((touch) => {
    const box = document.querySelector(".studio");
    const canvas = box.querySelector("canvas");
    const rect = canvas.getBoundingClientRect();
    const bad = [];
    for (const node of box.querySelectorAll("button,select,input")) {
      const { x, right, width, height } = node.getBoundingClientRect();
      if (node.closest("dialog:not([open])")) continue;
      if (
        x < 0 ||
        right > innerWidth ||
        !height ||
        !width ||
        (touch && (height < 44 || width < 44)) ||
        (node.matches("button") &&
          (node.scrollWidth > node.clientWidth + 1 ||
            node.scrollHeight > node.clientHeight + 1))
      )
        bad.push([
          node.id || node.ariaLabel || node.textContent,
          width,
          height,
          node.scrollWidth,
          node.scrollHeight,
        ]);
    }
    return {
      bad,
      overflow: document.documentElement.scrollWidth - innerWidth,
      grid: box.querySelectorAll(".track button").length,
      aperture: [canvas.width, canvas.height, rect.width, rect.height],
      reduced: getComputedStyle(box.querySelector("#start")).transitionDuration,
    };
  }, touch);
  assert.deepEqual(layout.bad, []);
  assert.equal(layout.overflow, 0);
  assert.equal(layout.grid, 128);
  const [w, h, width, height] = layout.aperture;
  assert.deepEqual([w, h], [64, 32]);
  assert.ok(width > 0 && width === 2 * height);
  assert.equal(layout.reduced, "0s");
  return layout;
}

test("S in W shell with synthetic gallery and F reference, Japanese controls and real worklet", async (t) => {
  const preview = await built();
  const browser = await chromium.launch({
    args: ["--disable-lcd-text", "--font-render-hinting=none"],
  });
  t.after(() => browser.close());
  const f = await fixture();
  t.after(() => f.httpServer.close());
  const reference =
    "http://127.0.0.1:" + f.httpServer.address().port + "/__fixture/";
  const folder = "test-results/studio/screens/";
  mkdirSync(folder, { recursive: true });
  const rows = [];
  const errors = [];
  for (const [width, height] of [
    [360, 800],
    [767, 900],
    [768, 900],
    [1440, 960],
  ]) {
    for (const hasTouch of [false, true]) {
      const context = await browser.newContext({
        locale: "ja",
        viewport: { width, height },
        deviceScaleFactor: 1,
        hasTouch,
        colorScheme: "dark",
        reducedMotion: "reduce",
        serviceWorkers: "block",
      });
      try {
        const p = await context.newPage(),
          refPage = await context.newPage();
        p.on("pageerror", (e) => errors.push(e.message));
        const name = width + (hasTouch ? "-touch" : "-mouse");
        const path =
          "/api/v1/programs/" + encodeURIComponent(id) + "/versions/" + version;
        let invalid = false;
        await p.route("**/api/v1/**", (route) => {
          const req = new URL(route.request().url());
          if (req.pathname === path)
            return route.fulfill({
              json: {
                id,
                version,
                digest: ref.digest,
                bytes: program.length,
                authorId: "example",
                license: source.meta.license,
                state: "published",
              },
            });
          if (req.pathname === path + "/bytes")
            return route.fulfill({
              body: Buffer.from(invalid ? program.slice(1) : program),
              contentType: "application/octet-stream",
              headers: { etag: '"' + ref.digest + '"' },
            });
          return route.abort();
        });
        await p.addInitScript(() => {
          const Audio = window.AudioContext;
          window.AudioContext = class extends Audio {
            constructor() {
              super({ sampleRate: 48000 });
              window.ac = this;
            }
          };
          Object.defineProperty(navigator, "requestMIDIAccess", {
            value: undefined,
            configurable: true,
          });
        });
        const studio = preview + "/studio";
        if (width === 360 && !hasTouch) {
          await p.goto(studio);
          await p.getByText("作品を選ぶ", { exact: true }).waitFor();
          assert.equal(await p.locator("#start").count(), 0);
          await p.screenshot({ path: folder + "empty.png" });
          invalid = true;
          await p.goto(studio + query);
          await p.locator('main [role="alert"]').waitFor();
          assert.equal(await p.locator("#start").count(), 0);
          await p.screenshot({ path: folder + "invalid.png" });
          invalid = false;
          await p.getByText("再試行", { exact: true }).click();
        } else await p.goto(studio + query);
        await p.waitForSelector("#hash");
        assert.equal(await p.textContent("#hash"), ref.digest);
        assert.equal(await p.locator("#theme").count(), 1);
        assert.equal(await p.locator("#program").count(), 0);
        assert.match(await p.textContent("#info"), /非対応/);
        assert.match(await p.textContent("#usb"), /未接続/);
        assert.equal(await p.textContent("#in"), "入力なし");
        assert.equal(await p.textContent("#out"), "出力なし");
        assert.equal(await p.evaluate(() => !!window.ac), false);
        await refPage.goto(reference);
        for (const theme of ["light", "dark", "system"]) {
          for (const page of [p, refPage]) {
            await page.selectOption("#theme", theme);
            await page.mouse.move(0, 0);
          }
          const label = name + "-" + theme;
          const styles = await metrics(p, ["html", "#start", "#view"]);
          const baseline = await metrics(refPage, ["html", "#new", "#clear"]);
          assert.deepEqual(styles, baseline, label);
          const ratios = styles.map(contrast);
          assert.ok(ratios.every((n) => n >= 4.5));
          const layout = await geometry(p, hasTouch);
          rows.push({ label, styles, ratios, ...layout });
          await p.screenshot({
            path: folder + label + "-studio.png",
            fullPage: true,
          });
          await refPage.screenshot({
            path: folder + label + "-fixture.png",
            fullPage: true,
          });
        }
        const help = p.getByRole("button", { name: "試聴の手順" });
        await help.focus();
        await p.keyboard.press("Enter");
        const dialog = p.locator("dialog");
        await dialog.waitFor();
        // Escape restores focus natively before W's queued close handler
        // runs. Observe the handler's return before starting the next Tab.
        await dialog.evaluate((node) => {
          node.addEventListener(
            "close",
            () => {
              node.dataset.closed = "yes";
            },
            { once: true },
          );
        });
        await p.keyboard.press("Escape");
        await p.waitForFunction(
          () =>
            document.querySelector(".studio dialog").dataset.closed === "yes" &&
            document.activeElement?.textContent === "試聴の手順",
        );
        await p.keyboard.press("Tab");
        const focus = await p.locator("#view").evaluate((button) => ({
          active: document.activeElement.id,
          visible: button.matches(":focus-visible"),
          outline: parseFloat(getComputedStyle(button).outlineWidth) > 0,
        }));
        assert.deepEqual(
          focus,
          { active: "view", visible: true, outline: true },
          name,
        );
        await p.keyboard.press("Enter");
        assert.equal(await p.getAttribute("canvas", "class"), "soft");
        const last = p.locator('[aria-label="H 16"]');
        if (hasTouch) await last.tap();
        else await last.click();
        assert.equal(await last.getAttribute("aria-pressed"), "true");
        await p.click("#clear");
        assert.equal(await last.getAttribute("aria-pressed"), "false");
        if (width === 360 && hasTouch) {
          await p.evaluate(() =>
            Object.defineProperty(navigator, "requestMIDIAccess", {
              value: async () => {
                throw Error("denied");
              },
            }),
          );
          await p.tap("#access");
          await p.getByText(/許可されません/).waitFor();
          await p.tap("#start");
          await p.waitForFunction(() =>
            document
              .querySelector(".studio [role=status]")
              .textContent.includes("再生中"),
          );
          await p.tap("#routes button:last-of-type");
          await p.tap('[aria-label="C 1"]');
          await p.tap('[aria-label="C 2"]');
          await p.tap("#play");
          await p.waitForFunction(
            () => document.querySelector("meter").value > 0,
          );
          const initial = await p.evaluate(() =>
            document.querySelector("canvas").toDataURL(),
          );
          await p.waitForFunction(
            (first) => document.querySelector("canvas").toDataURL() !== first,
            initial,
          );
          await p.screenshot({ path: folder + "playing.png", fullPage: true });
          await p.tap("#stop");
          await p.waitForFunction(() => ac.state === "closed");
          assert.equal(
            await p
              .locator("meter")
              .first()
              .evaluate((m) => m.value),
            0,
          );
          assert.match(
            await p.textContent(".studio [role=status]"),
            /停止中.*THRU/,
          );
          await p.tap("#start");
          await p.waitForFunction(() =>
            document
              .querySelector(".studio [role=status]")
              .textContent.includes("再生中"),
          );
          await p.tap('nav a[href="/studio"]');
          await p.getByText("作品を選ぶ", { exact: true }).waitFor();
          assert.equal(await p.evaluate(() => ac.state), "closed");
        }
      } finally {
        await context.close();
      }
    }
  }
  assert.deepEqual(errors, []);
  assert.equal(rows.length, 24);
  writeFileSync(folder + "measurements.json", JSON.stringify(rows, null, 2));
  console.log(
    "S W/F matched",
    rows.length,
    "pairs, zero overflow, aperture CSS widths",
    [...new Set(rows.map((row) => row.aperture[2]))],
    "min contrast",
    Math.min(...rows.flatMap((row) => row.ratios)),
  );
});
