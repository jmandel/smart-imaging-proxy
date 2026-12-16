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
  await page.evaluate(() => window.scrollTo(0, 0));
  const y = await page.evaluate(() => window.scrollY);
  for (const [label, name] of [
    ["Sandboxes", "Sandbox activity"],
    ["Sandboxes", "Reference client"],
  ]) {
    await click(label);
    await page.waitForSelector(".inventory article button");
    assert.equal(
      await page.$eval(".inventory article h2", (el) => el.textContent?.trim()),
      "Default reference sandbox · demo",
    );
    assert.equal(await page.evaluate(() => window.scrollY), y);
    const opened = new Promise<import("puppeteer-core").Page>(
      (resolve, reject) =>
        page.once("popup", (child) =>
          child ? resolve(child) : reject(Error("No activity tab")),
        ),
    );
    await click(name);
    const activity = await opened;
    await activity.waitForSelector(".scoped .trace", { timeout: 6000 });
    await activity.reload();
    await activity.waitForSelector(".scoped .trace", { timeout: 6000 });
    assert.ok(!activity.url().includes(key));
    assert.equal(new URL(activity.url()).searchParams.get("sandbox"), "demo");
    assert.equal(
      new URL(activity.url()).searchParams.has("client"),
      name !== "Sandbox activity",
    );
    assert.ok(await activity.evaluate(() => !window.opener));
    assert.equal(await activity.$("dialog"), null);
    assert.ok(
      await activity.$eval(
        ".trace",
        (e) => e.getBoundingClientRect().height < 38,
      ),
    );
    await activity.click(".toggle-chart");
    await activity.waitForSelector(".bars");
    await activity.setViewport({ width: 360, height: 820 });
    await activity.click(".trace summary");
    assert.ok(
      await activity.evaluate(() => document.body.scrollWidth <= innerWidth),
    );
    await activity.close();
    await page.bringToFront();
    assert.equal(await page.evaluate(() => window.scrollY), y);
  }
  await page.click(".browse button");
  await page.waitForSelector(".trace");
  const trace = await page.$(".trace:has(.trace-actions button:nth-child(3))");
  assert.ok(trace);
  const id = await trace.$eval(".copy code", (el) => el.textContent!);
  await page.type(".lookup input", id);
  await page.waitForFunction(
    () => document.querySelectorAll(".explorer .trace").length === 1,
  );
  await page.click(".explorer .trace summary");
  const button = ".explorer .trace-actions button";
  await page.click(button);
  await page.waitForFunction(
    () => document.querySelectorAll("dialog .trace").length > 1,
  );
  await page.keyboard.press("Escape");
  await page.waitForSelector("dialog", { hidden: true });
  assert.ok(await page.$(".explorer .trace[open]"));
  assert.equal(
    await page.$eval(".lookup input", (e) => (e as HTMLInputElement).value),
    id,
  );
  assert.equal(
    await page.evaluate(() => document.activeElement?.textContent),
    "Grant timeline",
  );
  await click("Clear filters");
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
  await click("Sign out");
  await page.waitForSelector("[name=access]");
  await page.goto(base + "/admin#key=" + key);
  await page.waitForSelector(".history");
  assert.equal(page.url(), base + "/admin");
  await click("14 days");
  await page.waitForSelector(".history");
  await page.click(".history summary");
  assert.ok(await page.$(".history .bars button"));
  assert.ok(
    await page.evaluate(
      (secret) =>
        !JSON.stringify(localStorage).includes(secret) &&
        JSON.stringify(sessionStorage).includes(secret),
      key,
    ),
  );
  for (const [label, selector] of [
    ["Sandboxes", ".inventory article"],
    ["Connections", ".admin-connections"],
    ["Activity", ".history"],
  ]) {
    await click(label);
    await page.waitForSelector(selector);
    await page.reload();
    await page.waitForSelector(selector);
  }
  await click("Sign out");
  await page.reload();
  await page.waitForSelector("[name=access]");
  assert.ok(
    await page.evaluate(
      (secret) => !JSON.stringify(sessionStorage).includes(secret),
      key,
    ),
  );
  await page.goto(base + "/admin#key=invalid");
  await page.waitForSelector('[role="alert"]');
  assert.ok(
    await page.evaluate(
      () => !JSON.stringify(sessionStorage).includes("invalid"),
    ),
  );
  assert.deepEqual(errors, []);
  console.log(
    "Organizer overview, filtered requests, scoped timeline, grant drill-down and mobile layout passed.",
  );
} finally {
  await browser.close();
  await server.stop();
}
