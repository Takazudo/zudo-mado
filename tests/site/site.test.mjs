import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
import { bundle, serve } from "../../apps/site/build.mjs";
import { fixture } from "../../design/serve.mjs";

const output = "test-results/site";
async function metrics(page, ...selectors) {
  return page.evaluate(
    (selectors) =>
      selectors.map((selector) => {
        const element = document.querySelector(selector),
          c = getComputedStyle(element);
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
function contrast(a, b) {
  function luminance(rgb) {
    return rgb
      .match(/\d+/g)
      .map(Number)
      .map((c) => c / 255)
      .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
      .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0.05);
  }
  const x = luminance(a),
    y = luminance(b);
  return Math.max(x, y) / Math.min(x, y);
}
async function bounds(page, touch) {
  assert.deepEqual(
    await page.evaluate((touch) => {
      const bad = [];
      if (document.documentElement.scrollWidth > innerWidth)
        bad.push("overflow");
      for (const node of document.querySelectorAll(
        "button, a, input, select",
      )) {
        const r = node.getBoundingClientRect();
        if (
          r.width &&
          (r.left < 0 ||
            r.right > innerWidth + 0.5 ||
            node.scrollWidth > node.clientWidth + 1 ||
            (touch && (r.width < 44 || r.height < 44)))
        )
          bad.push(node.outerHTML.slice(0, 100));
      }
      return bad;
    }, touch),
    [],
  );
}
async function capture(page, name) {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({
    path: output + "/" + name + ".png",
    fullPage: true,
    timeout: 30000,
  });
}
async function matrix(browser, site, comparison) {
  for (const [width, height] of [
    [360, 800],
    [767, 900],
    [768, 900],
    [1440, 960],
  ])
    for (const colorScheme of ["light", "dark"])
      for (const hasTouch of [false, true]) {
        const name = [width, colorScheme, hasTouch ? "touch" : "mouse"].join(
          "-",
        );
        const context = await browser.newContext({
          locale: "ja",
          viewport: { width, height },
          colorScheme,
          hasTouch,
          reducedMotion: hasTouch ? "reduce" : "no-preference",
          serviceWorkers: "block",
        });
        const page = await context.newPage(),
          ref = await context.newPage();
        page.setDefaultTimeout(15000);
        await ref.goto(comparison);
        await page.goto(site);
        const toggle = page.locator("figcaption button");
        if (!hasTouch) {
          await toggle.click();
          await page.mouse.move(0, 0);
          await page.waitForTimeout(200);
        }
        await bounds(page, hasTouch);
        await capture(page, name + "-home");
        await capture(ref, name + "-fixture");
        const styles = await metrics(
          page,
          "html",
          "figure",
          "figcaption button",
          ".primary",
          ".notes",
        );
        assert.deepEqual(
          styles,
          await metrics(ref, "html", "article", "#clear", "#new", ".notes"),
        );
        assert(contrast(...styles[0]) >= 4.5);
        assert(contrast(...styles[3]) >= 4.5);
        const border = await toggle.evaluate(
          (e) => getComputedStyle(e).borderTopColor,
        );
        assert(contrast(border, styles[0][0]) >= 3);
        const box = await page.locator("canvas").boundingBox();
        assert.deepEqual(
          await page.locator("canvas").evaluate((e) => [e.width, e.height]),
          [64, 32],
        );
        assert.equal(box.width, box.height * 2);
        const cta = await page.locator(".primary").boundingBox();
        assert(cta.y + cta.height <= height);
        writeFileSync(
          output + "/" + name + ".json",
          JSON.stringify({ styles, box, cta }),
        );
        if (process.env.W_COMPARE) {
          for (const path of [
            "tokens/",
            "components/density/",
            "components/",
            "examples/",
            "components/preview/?slug=density&variant=Nested",
          ]) {
            await ref.goto("http://127.0.0.1:4398/" + path);
            await capture(
              ref,
              name + "-" + path.split("?")[0].replaceAll("/", "-"),
            );
          }
          const [compact, standard, prose, panel] = await metrics(
            ref,
            ".zui-action",
            "[data-density=standard] .zui-action",
            ".zui-prose",
            ".zui-sample",
          );
          assert.deepEqual(compact.slice(2), styles[2].slice(2));
          assert.deepEqual(standard, styles[3]);
          assert.deepEqual(prose.slice(2, 5), styles[4].slice(2, 5));
          assert.deepEqual(panel.slice(0, 2), styles[1].slice(0, 2));
        }
        const frame = () =>
          page.locator("canvas").evaluate((e) => e.toDataURL());
        const before = await frame();
        if (hasTouch) await toggle.tap();
        else await page.getByLabel("Ⅰ　左の波 ＋").click();
        assert.notEqual(await frame(), before);
        const opener = page.getByText("実機の操作", { exact: true });
        await opener.focus();
        await page.keyboard.press("Tab");
        await page.keyboard.press("Shift+Tab");
        assert(
          contrast(
            await opener.evaluate((e) => getComputedStyle(e).outlineColor),
            styles[0][0],
          ) >= 3,
        );
        await page.keyboard.press("Enter");
        await page.locator("dialog[open]").waitFor();
        await bounds(page, hasTouch);
        await page.keyboard.press("Escape");
        assert(await opener.evaluate((e) => e === document.activeElement));
        await page.locator(".primary").click();
        await page.getByText("このページは現在利用できません。").waitFor();
        await page.goBack();
        await page.locator("canvas").waitFor();
        for (const path of [
          "/account",
          "/device",
          "/studio",
          "/publish",
          "/programs",
          "/programs/user/example/monitor?v=1.0.0",
        ]) {
          const response = await page.goto(site + path);
          assert.equal(response.status(), 200);
          await page.locator("h1").waitFor();
          await bounds(page, hasTouch);
          await capture(
            page,
            name +
              "-" +
              path.split("/")[1] +
              (path.includes("?") ? "-detail" : ""),
          );
        }
        await page.locator("select").selectOption("dark");
        await page.reload();
        assert.equal(
          await page.locator("html").getAttribute("data-theme"),
          "dark",
        );
        await context.close();
      }
}
async function synthetic(browser, site) {
  const page = await browser.newPage({
    locale: "ja",
    viewport: { width: 360, height: 800 },
    hasTouch: true,
    serviceWorkers: "block",
  });
  page.setDefaultTimeout(15000);
  await page.goto(site + "/account");
  const click = (text) => page.getByText(text, { exact: true }).tap();
  await click("新規登録");
  await page.getByLabel("メールアドレス").fill("member@example.test");
  await page.getByLabel("表示名").fill("テスト会員");
  await click("登録コードを送信");
  await click("コードを再送");
  const code = page.getByLabel("メールの確認コード");
  await code.fill("999999");
  await click("確認する");
  await page.locator("[role=alert]").waitFor();
  assert.equal(await code.inputValue(), "999999");
  await bounds(page, true);
  await capture(page, "recover");
  await code.fill("123456");
  await click("確認する");
  await click("スタジオ");
  await page.getByText("テスト用スタジオ").waitFor();
  await page.goBack();
  await page.getByText("確認済み").waitFor();
  await click("ログアウト");
  await page.getByText("新規登録").waitFor();
  await page.goto(site + "/studio?id=001&v=1.0.0");
  await page.locator("[role=alert]").waitFor();
  await click("再試行");
  await page.locator("[role=alert]").waitFor();
  await page.goto(site + "/device");
  await click("接続せずに光を動かす");
  await page.locator("canvas").waitFor();
  assert.deepEqual(
    await page.evaluate(async () => {
      const host = document.createElement("div");
      host.dataset.theme = "dark";
      host.dataset.density = "compact";
      document.body.append(host);
      const item = {
        id: "001",
        version: "1.0.0",
        digest: "0".repeat(64),
        status: "待機",
      };
      let removed;
      window.installQueue(host, [item], (entry) => {
        removed = entry.id;
        window.installQueue(host, [], () => {});
      });
      host.querySelector("button").click();
      const empty = host.textContent;
      const dialog = document.querySelector("dialog");
      host.append(dialog);
      dialog.showModal();
      const { colorScheme, minHeight } = getComputedStyle(
        dialog.querySelector("button"),
      );
      dialog.close();
      host.remove();
      return [removed, empty, colorScheme, minHeight];
    }),
    ["001", "転送待ちの作品はありません。", "dark", "44px"],
  );
  assert.deepEqual(
    await page.evaluate(async () => {
      const host = document.createElement("div");
      const log = [];
      let release;
      const gate = new Promise((resolve) => (release = resolve));
      const visit = window.router(
        host,
        {
          studio: async (root, url, _, signal) => {
            log.push(url.hash);
            if (url.hash === "#a") signal.onabort = () => log.push("aborted");
            return async () => {
              log.push("dispose");
              await gate;
              if (url.hash === "#c") throw Error();
            };
          },
        },
        [],
        10,
      );
      const url = (hash) => new URL("/studio#" + hash, location.href);
      await visit(url("a"));
      const b = visit(url("b")),
        c = visit(url("c"));
      await new Promise((ok) => setTimeout(ok, 30));
      log.push(host.textContent);
      release();
      await Promise.all([b, c]);
      await visit(url("d"));
      await visit(url("e"));
      log.push(host.textContent);
      return log;
    }),
    [
      "#a",
      "aborted",
      "dispose",
      "前の画面の終了を待っています。",
      "#c",
      "dispose",
      "終了を確認できないため、操作を停止しました。",
    ],
  );
  await page.close();
}
async function setup(t) {
  execFileSync("node_modules/.bin/tsc", ["-p", "apps/site"], {
    stdio: "inherit",
  });
  mkdirSync(output, { recursive: true });
  mkdirSync(".build", { recursive: true });
  const dir = resolve(mkdtempSync(".build/w-"));
  t.after(() => rmSync(dir, { recursive: true }));
  await bundle(dir);
  const server = await serve(dir);
  t.after(() => server.close());
  const site = "http://127.0.0.1:" + server.address().port;
  assert.equal((await fetch(site + "/__fixture/")).status, 404);
  const browser = await chromium.launch({
    args: ["--disable-lcd-text", "--font-render-hinting=none"],
    executablePath: process.env.CI
      ? undefined
      : process.env.W_DIAGNOSTIC_BROWSER,
  });
  t.after(() => browser.close());
  return { browser, site, dir };
}
test("isolated adapters and offline shell", async (t) => {
  const { browser, site, dir } = await setup(t);
  const page = await browser.newPage();
  await page.goto(site);
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  await page.context().setOffline(true);
  await page.reload();
  await page.locator("canvas").waitFor();
  assert(
    await page.evaluate(
      async () =>
        !(
          await Promise.all(
            ["/account", "/api/v1/session", "/private"].map((path) =>
              caches.match(path),
            ),
          )
        ).some(Boolean),
    ),
  );
  await page.context().setOffline(false);
  const stale = await page.evaluate(async () => {
    await caches.open("mado-shell-obsolete");
    await caches.open("another-app");
    return caches.keys();
  });
  assert(stale.includes("mado-shell-obsolete"));
  const worker = readFileSync(dir + "/sw.js", "utf8");
  await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    await reg.unregister();
  });
  await page.goto(site);
  await page.waitForFunction(
    async () => !(await caches.keys()).includes("mado-shell-obsolete"),
  );
  assert((await page.evaluate(() => caches.keys())).includes("another-app"));
  await page.close();
  await bundle(dir, [
    {
      name: "synthetic-only",
      transform(code, id) {
        if (id.endsWith("/apps/site/entry.ts"))
          return 'import "../../tests/site/synthetic.ts"';
      },
    },
  ]);
  assert.notEqual(readFileSync(dir + "/sw.js", "utf8"), worker);
  await synthetic(browser, site);
});

test("production build and comparison matrix", async (t) => {
  const { browser, site } = await setup(t);
  const f = await fixture();
  t.after(() => f.httpServer.close());
  await matrix(
    browser,
    site,
    "http://127.0.0.1:" + f.httpServer.address().port + "/__fixture/",
  );
});
