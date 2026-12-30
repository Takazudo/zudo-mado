import { regressions } from "./regressions.mjs";
import assert from "node:assert/strict";
import { chromium } from "@playwright/test";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { fixture } from "./serve.mjs";
const compare = process.argv.includes("--compare");
const record = process.argv.includes("--record");
if (record) assert(compare && !process.env.CI);
const folder = "test-results/fixture";
mkdirSync(folder, { recursive: true });
const server = await fixture();
const browser = await chromium.launch({
  args: ["--disable-lcd-text", "--font-render-hinting=none"],
});
const results = {};
function contrast(a, b) {
  function L(rgb) {
    return rgb
      .match(/\d+/g)
      .map((n) => n / 255)
      .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
      .reduce((acc, v, i) => acc + v * [0.2126, 0.7152, 0.0722][i], 0.05);
  }
  return Math.max(L(a), L(b)) / Math.min(L(a), L(b));
}
async function metrics(p, list) {
  return p.evaluate(
    (selectors) =>
      selectors.map((s) => {
        const e = document.querySelector(s),
          c = getComputedStyle(e);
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
    list,
  );
}
async function ready(p) {
  await p.evaluate(async () => {
    await document.fonts.ready;
  });
}
async function verify(width, height, colorScheme, hasTouch) {
  const name = [width, colorScheme, hasTouch ? "touch" : "mouse"].join("-");
  const context = await browser.newContext({
    viewport: { width, height },
    locale: "ja",
    hasTouch,
    colorScheme,
    reducedMotion: hasTouch ? "reduce" : "no-preference",
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(4000);
  async function shot(p, suffix) {
    const filename = name + "-" + suffix + ".png";
    const png = await p.screenshot({
      path: folder + "/" + filename,
      fullPage: suffix === "cards",
      caret: "hide",
    });
    if (hasTouch || suffix === "modal") return;
    const golden = "design/baselines/" + filename;
    if (record) {
      writeFileSync(golden, png);
      return;
    }
    const fraction = await p.evaluate(
      async (pair) => {
        const render = async (data) => {
          const img = new Image();
          img.src = "data:image/png;base64," + data;
          await img.decode();
          const canvas = document.createElement("canvas");
          canvas.width = img.width;
          canvas.height = img.height;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(img, 0, 0);
          return ctx.getImageData(0, 0, img.width, img.height);
        };
        const [a, b] = await Promise.all(pair.map(render));
        if (a.width !== b.width || a.height !== b.height) return 1;
        let diff = 0;
        for (let i = 0; i < a.data.length; i += 4)
          if (
            [0, 1, 2].some((c) => Math.abs(a.data[i + c] - b.data[i + c]) > 24)
          )
            diff++;
        return diff / (a.width * a.height);
      },
      [png.toString("base64"), readFileSync(golden, "base64")],
    );
    assert(fraction < 0.012, filename + " difference " + fraction);
  }
  await page.goto(
    "http://127.0.0.1:" + server.httpServer.address().port + "/__fixture/",
  );
  await ready(page);
  const locator = (s) => page.locator(s);
  const click = async (s) => (hasTouch ? locator(s).tap() : locator(s).click());
  const measurements = await metrics(page, [
    "html",
    "article",
    "#new",
    "#clear",
    ".notes",
    "#warning",
  ]);
  const [paper, panel, primary, compact, notes, warning] = measurements;
  assert.equal(paper[3], "16px");
  assert.equal(primary[3], "14px");
  assert.equal(primary[5], "4px");
  assert.equal(primary[6], hasTouch ? "44px" : "36px");
  assert.equal(compact[6], hasTouch ? "44px" : "28px");
  assert.deepEqual(notes.slice(3, 5), ["17px", "30.6px"]);
  for (const [bg, fg] of [paper, panel, primary, warning])
    assert(contrast(bg, fg) >= 4.5, [bg, fg]);
  const geometry = await page.evaluate(() => {
    const rects = [...document.querySelectorAll("canvas")].map((e) => [
      e.offsetLeft,
      e.offsetTop,
      e.getBoundingClientRect().width,
      e.getBoundingClientRect().height,
    ]);
    const rows = [
      ...document.querySelectorAll(".filters,.filters [data-density]"),
    ].map((e) => getComputedStyle(e).minHeight);
    return { rects, rows };
  });
  assert.equal(geometry.rects.length, 2);
  assert.deepEqual(
    geometry.rows,
    hasTouch ? ["44px", "44px"] : ["32px", "40px"],
  );
  assert.equal(geometry.rects[0][0] === geometry.rects[1][0], width < 768);
  for (const [, , w, h] of geometry.rects) assert(Math.abs(w / h - 2) < 0.01);
  async function bounds() {
    assert.deepEqual(
      await page.evaluate((touch) => {
        const bad = [...document.querySelectorAll("button,select,input")]
          .filter((e) => e.checkVisibility())
          .filter((e) => {
            const r = e.getBoundingClientRect();
            return (
              r.x < 0 ||
              r.right > innerWidth + 0.1 ||
              e.scrollWidth > e.clientWidth + 1 ||
              (touch && (r.height < 44 || r.width < 44))
            );
          })
          .map((e) => e.outerHTML.slice(0, 80));
        if (document.documentElement.scrollWidth > innerWidth)
          bad.push("overflow");
        return bad;
      }, hasTouch),
      [],
    );
  }
  await bounds();
  await shot(page, "cards");
  await locator("#query").fill("なし");
  assert(await locator("#empty").isVisible());
  await click("#clear");
  assert.equal(await locator("article:visible").count(), 2);
  const frame = () =>
    locator("canvas")
      .first()
      .evaluate((e) => e.toDataURL());
  const before = await frame();
  await click("article:first-child button");
  await page.waitForFunction(
    (old) => document.querySelector("canvas").toDataURL() !== old,
    before,
  );
  if (hasTouch)
    assert.equal(
      await locator("article:first-child button").textContent(),
      "次のコマへ",
    );
  else await click("article:first-child button");
  await page.reload();
  await ready(page);
  await page.evaluate(() => scrollTo(0, 0));
  await locator("#new").focus();
  await page.keyboard.press("Enter");
  assert(await locator("#title:focus").count());
  await locator("#title").fill("テスト");
  await click("#save");
  assert(await locator("[role=alert]").isVisible());
  await bounds();
  await ready(page);
  await shot(page, "error");
  const modal = (await metrics(page, ["dialog"]))[0];
  await page.keyboard.press("Escape");
  assert(await locator("#new:focus").count());
  const focus = await locator("#new").evaluate(
    (e) => getComputedStyle(e).outlineColor,
  );
  assert(contrast(focus, paper[0]) >= 3);
  await click("#login");
  await click("#new");
  assert.equal(await locator("#title").inputValue(), "テスト");
  await click("#save");
  assert(await locator("#save:disabled[aria-busy=true]").count());
  await locator("dialog").waitFor({ state: "hidden" });
  assert.match(await locator("#status").textContent(), /テスト/);
  assert.equal(await locator("article:last-child h2").textContent(), "テスト");
  const field = await locator("#query").evaluate(
    (e) => getComputedStyle(e).borderTopColor,
  );
  const opposite = colorScheme === "light" ? "dark" : "light";
  await locator("#theme").selectOption(opposite);
  await page.reload();
  assert.equal(await locator("html").getAttribute("data-theme"), opposite);
  assert.notEqual((await metrics(page, ["html"]))[0][0], paper[0]);

  assert(contrast(field, paper[0]) >= 3);
  results[name] = { measurements, geometry, modal, focus, field };
  if (compare) {
    const ref = await context.newPage();
    const visit = async (path, label) => {
      await ref.goto("http://127.0.0.1:4398/" + path);
      await ready(ref);
      if (label)
        await ref.screenshot({
          path: folder + "/" + name + "-" + label + ".png",
        });
    };
    if (!hasTouch) {
      for (const [path, label] of [
        ["tokens/", "tokens"],
        ["components/density/", "density"],
        ["components/", "catalog"],
        ["examples/", "examples"],
      ])
        await visit(path, label);
    }
    await visit("components/preview/?slug=density&variant=Nested", "nested");
    const [small, standard, prose, surface] = await metrics(ref, [
      ".zui-action",
      "[data-density=standard] .zui-action",
      ".zui-prose",
      ".zui-sample",
    ]);
    await ref.locator(".zui-action").first().focus();
    await ref.keyboard.press("Tab");
    assert.equal(
      await ref
        .locator(".zui-action")
        .last()
        .evaluate((e) => getComputedStyle(e).outlineColor),
      focus,
    );
    assert.deepEqual(standard, primary);
    assert.deepEqual(small.slice(2), compact.slice(2));
    assert.deepEqual(prose.slice(0, 5), [
      ...paper.slice(0, 2),
      ...notes.slice(2, 5),
    ]);
    assert.deepEqual(surface.slice(0, 2), panel.slice(0, 2));
    await visit("components/preview/?slug=notice&variant=States", "notice");
    assert.deepEqual((await metrics(ref, ["[data-tone=warning]"]))[0], warning);
    await visit("components/preview/?slug=dialog&variant=Fixed");
    await ref.getByText("削除の確認", { exact: true }).click({ timeout: 3500 });
    await ref.locator("dialog[open]").waitFor({ timeout: 3500 });
    await shot(ref, "modal");
    assert.equal(
      await ref
        .locator("dialog")
        .evaluate((e) => getComputedStyle(e).borderTopColor),
      field,
    );
    assert.deepEqual(
      (await metrics(ref, ["dialog"]))[0].slice(0, 6),
      modal.slice(0, 6),
    );
  }
  assert.deepEqual(errors, []);
  console.log(name);
  await context.close();
}
try {
  await regressions(
    browser,
    "http://127.0.0.1:" + server.httpServer.address().port + "/__fixture/",
  );
  for (const [w, h] of [
    [360, 800],
    [767, 900],
    [768, 900],
    [1440, 960],
  ])
    for (const theme of ["light", "dark"])
      for (const touch of [false, true]) await verify(w, h, theme, touch);
  const file = "design/baseline.json";
  if (record) writeFileSync(file, JSON.stringify(results, null, 2) + "\n");
  else assert.deepEqual(results, JSON.parse(readFileSync(file)));
} finally {
  await browser.close();
  await server.httpServer.close();
}
