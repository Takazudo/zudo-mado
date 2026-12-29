import assert from "node:assert/strict";

export async function regressions(browser, url) {
  const page = await browser.newPage({
    locale: "ja",
    reducedMotion: "no-preference",
    viewport: { width: 360, height: 800 },
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(3000);
  await page.clock.install({ time: new Date("2030-01-01T00:00:00Z") });
  await page.goto(url);
  await page.clock.pauseAt(new Date("2030-01-01T00:01:00Z"));
  const click = (sel) => page.locator(sel).click();
  const open = () => click("#new");
  const title = page.locator("#title");
  await click("#login");
  const initial = await page.locator("article:last-child h2").textContent();
  for (const cancel of [
    () => click("#cancel"),
    () => page.keyboard.press("Escape"),
  ]) {
    await open();
    await title.fill("取り消し");
    await click("#save");
    await page.clock.runFor(200);
    await cancel();
    await open();
    assert(await page.locator("#save").isEnabled());
    await title.fill("再開");
    await page.clock.runFor(300);
    assert(await title.isVisible());
    assert(await title.evaluate((el) => el === document.activeElement));
    assert.equal(
      await page.locator("article:last-child h2").textContent(),
      initial,
    );
    await click("#cancel");
  }
  await open();
  await click("#save");
  await page.clock.runFor(200);
  await click("#cancel");
  await open();
  await title.fill("新しい操作");
  await click("#save");
  await page.clock.runFor(300);
  assert(await page.locator("#save").isDisabled());
  await page.clock.runFor(151);
  assert.equal(
    await page.locator("article:last-child h2").textContent(),
    "新しい操作",
  );
  console.log("dialog cancel, reopen and concurrent submissions");
  const play = page.locator("article:first-child button");
  const read = () =>
    page
      .locator("canvas")
      .first()
      .evaluate((c) => c.toDataURL());
  // The virtual timer controls playback, not Chromium's media change event.
  // Observe that event independently before checking the app's response.
  async function changeMotion(reducedMotion) {
    await page.evaluate(() => {
      window.nextMotion = new Promise((resolve) =>
        matchMedia("(prefers-reduced-motion: reduce)").addEventListener(
          "change",
          (event) => resolve(event.matches),
          { once: true },
        ),
      );
    });
    await page.emulateMedia({ reducedMotion });
    await page.waitForFunction(
      async (expected) => (await window.nextMotion) === expected,
      reducedMotion === "reduce",
      { timeout: 3000 },
    );
  }
  await play.click();
  await page.clock.runFor(120);
  assert.equal(await play.getAttribute("aria-pressed"), "true");
  await changeMotion("reduce");
  await page.clock.runFor(60);
  assert.equal(await play.getAttribute("aria-pressed"), "false");
  const stopped = await read();
  await page.clock.runFor(300);
  assert.equal(await read(), stopped);
  await play.click();
  const next = await read();
  assert.notEqual(next, stopped);
  await page.clock.runFor(300);
  assert.equal(await read(), next);
  await changeMotion("no-preference");
  await page.clock.runFor(100);
  assert.equal(await read(), next);
  assert.equal(await play.textContent(), "動きを見る");
  console.log("live reduced-motion switches stop continuous playback");
  await page.addInitScript(() => {
    HTMLCanvasElement.prototype.getContext = () => null;
  });
  await page.reload();
  assert.equal(await page.locator("article [role=status]:visible").count(), 2);
  assert.match(
    await page.locator("article [role=status]").first().textContent(),
    /表示できません/,
  );
  assert.equal(await page.locator("article button:disabled").count(), 2);
  await open();
  assert(await title.isVisible());
  assert.deepEqual(errors, []);
  console.log("no 2D canvas, announced fallback and usable form");
  await page.close();
}
