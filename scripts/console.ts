import { checkHandoff } from "./handoff";
import { checkServices } from "./services";
import assert from "node:assert/strict";
import type { Browser } from "puppeteer-core";
export async function checkConsole(browser: Browser, origin: string) {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  for (const width of [1280, 360]) {
    await page.setViewport({ width, height: 850 });
    for (const path of [
      "/",
      "/s/demo",
      "/setup",
      "/setup?mode=external-imaging",
      "/viewer",
    ]) {
      await page.goto(origin + path);
      await page.waitForSelector("h1");
      assert.ok(
        await page.evaluate(
          () => document.body.scrollWidth <= window.innerWidth,
        ),
        path + " overflow",
      );
      if (process.env.SNAPSHOTS)
        await page.screenshot({
          path: `/tmp/ref-${width}-${path.replace(/\W/g, "")}.png`,
          fullPage: true,
        });
    }
  }
  await page.goto(origin + "/s/demo");
  await page.waitForSelector("input[name=redirect]");
  await page.type("input[name=redirect]", "http://localhost:3000/callback");
  await page.click("form button");
  await page.waitForSelector(".private-link code");
  const diagnosticLink = await page.$eval(
    ".private-link code",
    (el) => el.textContent!,
  );
  await page.goto(origin + "/");
  await page.goto(diagnosticLink);
  await page.waitForSelector(".controls", {
    visible: true,
  });
  await page.goto(origin + "/s/demo");
  await page.waitForSelector(".switch button");
  await page.click(".switch button:last-child");
  await page.type("textarea[name=keys]", "malformed");
  await page.click("form button");
  await page.waitForSelector("[role=alert]", { visible: true });
  assert.match(
    await page.$eval("[role=alert]", (el) => el.textContent!),
    /JSON/,
  );
  await page.goto(origin + "/setup?mode=external-imaging");
  await page.waitForSelector("input[name=name]");
  await page.type("input[name=name]", "Browser smoke");
  await page.type("input[name=imagingBase]", "https://images.example.org/fhir");
  await page.click("form button[type=submit]");
  await page.waitForSelector('main a[href^="http"][href*="/s/"]');
  assert.ok(page.url().includes("#key="));
  const base = await page.$eval('main a[href^="http"][href*="/s/"]', (e) =>
    e.getAttribute("href")!,
  );
  assert.equal((await fetch(base + "/info")).status, 200);
  await page.click("input[name=enabled]");
  await page.click("form button[type=submit]");
  await page.waitForFunction(() =>
    document.body.innerText.includes("Sandbox disabled"),
  );
  assert.equal((await fetch(base + "/info")).status, 404);
  assert.deepEqual(errors, []);
  console.log(
    "Console passed at desktop and mobile widths, including registration, diagnostics, setup and disable",
  );
  await page.close();
  await checkServices(browser, origin);
  await checkHandoff(browser, origin);
}
