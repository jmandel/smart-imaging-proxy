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
  const builtin = await open("/client?mode=backend");
  await connect(builtin);
  const hidden = async (page: Page) =>
    assert.equal(await page.$("#connection details.sharing"), null);
  await hidden(builtin);
  const post = async (path: string, body: object) => {
    const response = await fetch(root + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 201);
    return response.json();
  };
  const { id } = await post("/api/sandboxes", { name: "Test site" });
  const base = "/s/" + id;
  const { client_id } = await post(base + "/register", {
    client_name: "Test client",
    grant_types: ["client_credentials"],
    token_endpoint_auth_method: "private_key_jwt",
    jwks_uri: root + "/client/jwks",
  });
  const direct =
    "/client?" +
    new URLSearchParams({
      iss: root + base + "/fhir",
      mode: "backend",
      client_id,
      patient: "sam-example",
    });
  const shared = await open(direct);
  const reconnect = async () => {
    const page = await open(direct);
    const match = page.waitForResponse((r) =>
      r.url().endsWith("/api/connections/match"),
    );
    await connect(page);
    assert.deepEqual(await (await match).json(), { submitted: true });
    await hidden(page);
    await page.close();
  };
  await connect(shared);
  await click(shared, "Share connection");
  await click(shared, "Submit for approval");
  await shared.waitForSelector('#connection a[href*="submission"]');
  await hidden(shared);
  await reconnect();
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
  await a.waitForFunction(() =>
    document.body.textContent?.includes("Unpublish"),
  );
  await reconnect();
  await a.bringToFront();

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
  await hidden(visitor);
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
