import { start } from "../src/server";
import puppeteer, { type Page } from "puppeteer-core";
import assert from "node:assert/strict";
const admin = crypto.randomUUID();
process.env.ADMIN_TOKEN = admin;
const app = start(0, ":memory:");
const root = app.url.origin;
const browser = await puppeteer.launch({
  executablePath: Bun.which("chromium")!,
});
const open = async (url: string) => {
  const page = await (await browser.createBrowserContext()).newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => console.error(String(e)));
  await page.goto(root + url);
  return page;
};
async function click(p: Page, name: string) {
  await p.waitForFunction(
    (name) =>
      [...document.querySelectorAll("button,summary")].some(
        (el) =>
          (el.textContent?.trim() === name ||
            el.textContent?.trim() === name + " ↗") &&
          !el.matches(":disabled") &&
          el.getBoundingClientRect().height > 0,
      ),
    {},
    name,
  );
  await p.evaluate((name) => {
    const b = [
      ...document.querySelectorAll<HTMLElement>("button,summary"),
    ].find(
      (el) =>
        (el.textContent?.trim() === name ||
          el.textContent?.trim() === name + " ↗") &&
        !el.matches(":disabled") &&
        el.getBoundingClientRect().height > 0,
    )!;
    b.click();
  }, name);
}
async function connect(p: Page) {
  await p.waitForSelector("#connect:enabled");
  await p.click("#connect");
  await p.waitForSelector("#image:not([hidden])");
}
try {
  const p = await open("/client?mode=backend");
  await click(p, "Registration details");
  await click(p, "Optional · test key rotation");
  await click(p, "Create dedicated client");
  await p.waitForFunction(() =>
    document
      .querySelector("#additional pre")
      ?.textContent?.includes("jwks_uri"),
  );
  await connect(p);
  assert(
    !(await p.evaluate(() =>
      document.body.innerText.includes("Share connection"),
    )),
  );
  const shared = await open("/client?mode=backend");
  await connect(shared);
  await click(shared, "Share connection");
  await click(shared, "Submit for approval");
  await shared.waitForSelector('.sharing a[href*="submission"]');
  const a = await open("/admin#key=" + admin);
  await click(a, "Connections");
  const popup = new Promise<Page>((resolve) =>
    a.once("popup", (q) => resolve(q!)),
  );
  await click(a, "Try in reference client");
  const q = await popup;
  q.setDefaultTimeout(8000);
  await connect(q);
  assert(!q.url().includes(admin));
  assert(
    await q.evaluate(
      (secret) => !JSON.stringify(sessionStorage).includes(secret),
      admin,
    ),
  );
  assert.equal(
    await q.evaluate(
      () =>
        Object.keys(localStorage).filter((k) =>
          k.startsWith("smart-imaging.connection."),
        ).length,
    ),
    0,
  );
  const pending = (
    await (
      await fetch(root + "/api/admin/connections", {
        headers: { Authorization: "Bearer " + admin },
      })
    ).json()
  ).connections[0];
  assert.equal(pending.state, "pending");
  assert.equal((await fetch(root + "/c/" + pending.id)).status, 404);
  await a.bringToFront();
  await click(a, "Approve");

  await click(a, "Feature");
  await click(a, "Unfeature");
  await click(a, "Unpublish");
  await click(a, "Unpublished 1");
  await click(a, "Republish");
  await click(a, "Published 1");
  await click(a, "Feature");
  await click(a, "All 1");
  await a.waitForFunction(() =>
    document.body.textContent?.includes("Unfeature"),
  );
  const visitor = await open("/client?choose=1");
  await visitor.waitForSelector('a[href^="/c/"]');
  await visitor.click('a[href^="/c/"]');
  await visitor.waitForFunction(
    () => document.querySelector("input#client")?.getAttribute("value")?.length,
  );
  await connect(visitor);
  await p.bringToFront();
  await click(p, "Edit connection");
  if (!(await p.$eval("#additional", (el) => el.hasAttribute("open"))))
    await click(p, "Registration details");
  await click(p, "Publish new key");
  await click(p, "Switch signing key");
  await p.waitForFunction(() =>
    document.querySelector(".sharing")?.textContent?.includes("Published"),
  );
  await p.waitForFunction(
    () => !document.querySelector(".sharing button:disabled"),
  );
  p.on("dialog", (d) => void d.accept());
  await click(p, "Retire inactive key");
  await p.waitForFunction(() =>
    document.body.textContent?.includes("Publish new key"),
  );
  await visitor.bringToFront();
  await visitor.reload();
  await connect(visitor);
  await visitor.setViewport({ width: 375, height: 850 });
  assert(
    await visitor.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  console.log(
    "Private rotation and shared registration → pending preview in organizer tab → approval → featured picker → clean-browser image retrieval passed",
  );
} finally {
  await browser.close();
  await app.stop();
}
