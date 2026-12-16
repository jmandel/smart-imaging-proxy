// Run with bun scripts/activity.ts to exercise both private activity views.
import assert from "node:assert/strict";
import puppeteer from "puppeteer-core";
import { consume, record } from "../src/diagnostics";
import { start } from "../src/server";
const server = start(0, ":memory:");
const browser = await puppeteer.launch({
  executablePath:
    process.env.CHROME_PATH ||
    Bun.which("chromium") ||
    Bun.which("google-chrome")!,
});
try {
  const send = async (url: string, body: unknown) => {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 201);
    return response.json();
  };
  const sandbox = await send(server.url.origin + "/api/sandboxes", {
    mode: "complete",
    name: "Activity test",
  });
  const register = (client_name: string) =>
    send(sandbox.base + "/register", {
      client_name,
      redirect_uris: ["http://localhost:3478/cb"],
      grant_types: ["authorization_code"],
      token_endpoint_auth_method: "none",
    });
  const client = await register("First");
  const other = await register("Second");
  const grantId = crypto.randomUUID();
  function request(id: string, simulate = false) {
    const requestId = "rq_" + crypto.randomUUID();
    record(sandbox.base, id, {
      requestId,
      grantId,
      path: "/imaging/ImagingStudy",
      method: "GET",
      status: simulate ? 503 : 200,
      ms: 20,
      condition: simulate ? "search.503" : undefined,
    });
    return requestId;
  }
  const first = request(client.client_id);
  const otherRequest = request(other.client_id);
  const applied = await fetch(sandbox.base + "/conditions", {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + client.debug_key,
    },
    body: JSON.stringify({ search: { effect: "503", times: 1 } }),
  });
  assert.equal(applied.status, 200);
  const page = await browser.newPage();
  page.setDefaultTimeout(8500);
  await page.setViewport({ width: 360, height: 740 });
  await page.goto(sandbox.private_url);
  await page.waitForSelector(".handoff");
  await page.goto(client.private_url);
  await page.waitForSelector(".trace");
  await page.click(".saved-trigger");
  const links = await page.$$eval(
    'dialog.saved section a[href*="activity=1"]',
    (els) => els.map((e) => (e as HTMLAnchorElement).href),
  );
  assert.equal(links.length, 2);
  await page.goto(links.find((link) => link.includes("#debug="))!);
  await page.waitForSelector(".trace");
  assert.equal((await page.$$(".trace")).length, 1);
  await page.click(".trace summary");
  assert.equal(
    await page.$eval(".trace .copy code", (el) => el.textContent),
    first,
  );
  assert.ok(await page.$(".controls .active"));
  assert.equal(consume(sandbox.base, client.client_id, "search"), "503");
  const second = request(client.client_id, true);
  await page.waitForSelector(".live-activity button.primary");
  assert.ok(await page.$(".trace[open] summary:focus"));
  await page.waitForSelector(".controls .active", { hidden: true });
  await page.click(".live-activity button.primary");
  assert.ok(await page.$(".trace[open]"));
  await page.type(".live-search input", second);
  assert.equal((await page.$$(".trace")).length, 1);
  assert.match(
    await page.$eval(".trace summary", (el) => el.textContent!),
    /Simulated/,
  );
  assert.ok(
    await page.evaluate(() => document.body.scrollWidth <= window.innerWidth),
  );
  await page.click(".live-activity .row button");
  assert.match(
    await page.$eval(".live-activity strong", (el) => el.textContent!),
    /Paused/,
  );
  await page.setOfflineMode(true);
  await page.click(".live-activity .row button");
  await page.waitForSelector(".live-activity [role=status]");
  assert.match(
    await page.$eval(".live-activity strong", (el) => el.textContent!),
    /Reconnecting/,
  );
  await page.setOfflineMode(false);
  await page.waitForFunction(
    () =>
      document.querySelector(".live-activity strong")?.textContent === "Live",
  );
  assert.equal((await page.$$(".trace")).length, 1);
  assert.equal(
    await page.$eval(
      ".live-search input",
      (el) => (el as HTMLInputElement).value,
    ),
    second,
  );
  await page.emulateMediaFeatures([
    { name: "prefers-color-scheme", value: "dark" },
  ]);
  await page.goto(links.find((link) => link.includes("#key="))!);
  await page.waitForSelector(".ops[open] .trace");
  const ids = await page.$$eval(".trace .copy code", (els) =>
    els.map((el) => el.textContent),
  );
  for (const id of [first, second, otherRequest]) assert.ok(ids.includes(id));
  assert.ok(
    await page.evaluate(() => document.body.scrollWidth <= window.innerWidth),
  );
  await page.goto(
    links.find((link) => link.includes("#debug="))! + "&request=" + second,
  );
  await page.waitForSelector(".trace");
  assert.equal((await page.$$(".trace")).length, 1);
  assert.equal(
    await page.$eval(
      ".live-search input",
      (el) => (el as HTMLInputElement).value,
    ),
    second,
  );
  assert.ok(!page.url().includes(second));
  await page.setViewport({ width: 1200, height: 850 });
  await page.select(".live-search select", "simulated");
  assert.equal((await page.$$(".trace")).length, 1);
  const rotated = await fetch(sandbox.base + "/rotate-key", {
    method: "POST",
    headers: { Authorization: "Bearer " + client.debug_key },
  });
  assert.equal(rotated.status, 200);
  await page.waitForSelector(".activity [role=alert]");
  assert.equal((await page.$$(".trace")).length, 0);
  console.log(
    "Private activity passed: scope, live updates, keyboard focus, search, pause, offline reconnect and revocation.",
  );
} finally {
  await browser.close();
  await server.stop();
}
