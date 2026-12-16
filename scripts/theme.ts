import assert from "node:assert/strict";
import type { Browser } from "puppeteer-core";
export async function checkTheme(browser: Browser, origin: string) {
  const context = await browser.createBrowserContext();
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const picker = "select[data-appearance]";
    const paper = () =>
      page.evaluate(
        () => getComputedStyle(document.documentElement).backgroundColor,
      );
    const ready = async (path: string) => {
      await page.goto(origin + path);
      await page.waitForSelector("main h1");
      await page.waitForSelector("footer .frieze");
      assert.ok(
        await page.evaluate(() => document.body.scrollWidth <= innerWidth),
        path + " overflow",
      );
    };
    await page.emulateMediaFeatures([
      { name: "prefers-color-scheme", value: "dark" },
    ]);
    await ready("/");
    const dark = await paper();
    assert.equal(
      await page.$eval(picker, (s) => (s as HTMLSelectElement).value),
      "system",
    );
    await page.select(picker, "light");
    const light = await paper();
    assert.notEqual(dark, light);
    await page.emulateMediaFeatures([
      { name: "prefers-color-scheme", value: "light" },
    ]);
    await page.select(picker, "dark");
    for (const [width, theme] of [
      [320, "dark"],
      [1280, "light"],
    ] as const) {
      await page.setViewport({ width, height: 850 });
      await page.select(picker, theme);
      for (const path of [
        "/",
        "/client",
        "/setup?mode=external-ehr",
        "/s/demo",
        "/interop",
        "/unavailable-page",
      ]) {
        await ready(path);
        assert.equal(await paper(), theme === "dark" ? dark : light);
        assert.equal(
          await page.$eval(picker, (s) => (s as HTMLSelectElement).value),
          theme,
        );
      }
    }
    await ready("/setup?mode=external-ehr#keep-this-fragment");
    await page.type("input[name=clinicalBase]", "https://example.org/fhir");
    const before = await page.$eval(".frieze", (node) => node.innerHTML);
    await page.click(".redraw");
    await page.waitForFunction(
      (previous) => document.querySelector(".frieze")!.innerHTML !== previous,
      {},
      before,
    );
    assert.equal(
      await page.$eval(
        "input[name=clinicalBase]",
        (node) => (node as HTMLInputElement).value,
      ),
      "https://example.org/fhir",
    );
    await page.click(".to-top");
    assert.equal(new URL(page.url()).hash, "#keep-this-fragment");
    await page.select(picker, "system");
    await page.emulateMediaFeatures([
      { name: "prefers-color-scheme", value: "dark" },
    ]);
    assert.equal(await paper(), dark);
    await page.emulateMediaFeatures([
      { name: "prefers-color-scheme", value: "light" },
    ]);
    assert.equal(await paper(), light);
    console.log(
      "Light, dark, system preference, redraw, form state and fragment checks passed",
    );
  } finally {
    await context.close();
  }
}
