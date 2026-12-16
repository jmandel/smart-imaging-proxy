import puppeteer from "puppeteer-core";
import { start } from "../src/server";
import assert from "node:assert/strict";

const key = crypto.randomUUID();
process.env.ADMIN_TOKEN = key;
const server = start(0, ":memory:");
delete process.env.ADMIN_TOKEN;
const base = server.url.origin;
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH || Bun.which("chromium")!,
  args: ["--no-sandbox"],
});
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(4500);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await fetch(base + "/s/demo/fhir/.well-known/smart-configuration");
  await page.goto(base + "/admin");
  await page.waitForSelector("[name=access]");
  await page.type("[name=access]", key);
  await page.click("form.organizer button");
  await page.waitForSelector(".trace");
  const click = async (label: string) =>
    page.evaluate((label) => {
      const button = [
        ...document.querySelectorAll<HTMLButtonElement>(".organizer button"),
      ].find((b) => b.textContent?.startsWith(label));
      if (!button) throw Error(label);
      button.click();
    }, label);
  await click("15 min");
  await click("Pause");
  await page.click(".trace summary");
  await click("Refresh");
  await page.waitForSelector(".trace[open]");
  for (const mode of ["patient", "confidential", "backend"]) {
    const p = Bun.spawn(
      [
        process.execPath,
        "public/examples/imaging-check.mjs",
        "--base",
        base + "/s/demo",
        "--mode",
        mode,
      ],
      { stdout: "ignore" },
    );
    assert.equal(await p.exited, 0);
  }
  const client = await browser.newPage();
  await client.goto(base + "/client");
  for (const sel of [
    "#connect:enabled",
    'button[data-patient="sam-example"]',
  ]) {
    await client.waitForSelector(sel);
    await client.click(sel);
  }
  await client.waitForSelector("#image:not([hidden])");
  await client.close();
  await page.bringToFront();
  await click("Refresh");
  await page.waitForFunction(
    () => Number(document.querySelector(".readouts button b")?.textContent) > 5,
  );
  assert.ok(await page.$(".trace[open]"));
  await click("Retrievals");
  await page.waitForSelector(".trace");
  assert.ok(
    await page.$$eval(".trace summary", (nodes) =>
      nodes.every(
        (el) =>
          el.textContent?.includes("retriev") ||
          el.textContent?.includes("DICOM"),
      ),
    ),
  );
  await click("Clear filters");
  await click("48 h");
  await page.waitForSelector(".trace");
  await page.click(".apps summary");
  await page.waitForSelector(".apps td button");
  await click("Reference client");
  await page.waitForFunction(
    () =>
      document.querySelector<HTMLSelectElement>(".facets select")?.value ===
      "demo",
  );
  await page.waitForSelector(".trace");
  for (const width of [1280, 360]) {
    await page.setViewport({ width, height: 960 });
    await page.select("[data-appearance]", width === 360 ? "dark" : "light");
    assert.equal(
      await page.evaluate(() => document.body.scrollWidth <= innerWidth),
      true,
    );
    if (process.env.PREVIEW) {
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: "/tmp/organizer-" + width + ".png" });
    }
  }
  await click("Present totals");
  await page.waitForSelector(".apps", { hidden: true });
  assert.equal(await page.$(".trace"), null);
  await click("Sign out");
  await page.waitForSelector("[name=access]");
  await page.goto(base + "/admin#key=" + key);
  await page.waitForSelector(".history");
  assert.equal(page.url(), base + "/admin");
  await click("14 days");
  await page.waitForSelector(".history");
  await page.click(".history summary");
  assert.ok(await page.$(".history tbody td"));
  assert.equal(
    await page.evaluate(
      (secret) =>
        [localStorage, sessionStorage].some((s) =>
          JSON.stringify(s).includes(secret),
        ),
      key,
    ),
    false,
  );
  await page.reload();
  await page.waitForSelector("[name=access]");
  assert.deepEqual(errors, []);
  console.log(
    "Organizer overview, filtered requests, scoped timeline, presentation and mobile layout passed.",
  );
} finally {
  await browser.close();
  await server.stop();
}
