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
  for (const width of [1280, 960, 821, 480, 320, 360]) {
    await page.setViewport({ width, height: 850 });
    assert.ok(
      await page.$$eval(".switch button", (buttons) =>
        buttons.every((button) => {
          const range = document.createRange();
          range.selectNodeContents(button);
          return (
            range.getClientRects().length === 1 &&
            button.scrollWidth <= button.clientWidth
          );
        }),
      ),
      "Registration labels should fit on one line at " + width,
    );
  }
  await page.click(".dynreg summary");
  for (const index of [3, 2, 1]) {
    await page.click(".switch button:nth-child(" + index + ")");
    const [endpoint, example] = await page.$$eval(
      ".dynreg .copy code",
      (nodes) => nodes.map((n) => n.textContent!),
    );
    assert.equal(endpoint, origin + "/s/demo/register");
    const payload = JSON.parse(example);
    assert.equal(
      payload.grant_types[0],
      index === 3 ? "client_credentials" : "authorization_code",
    );
    assert.equal(!!payload.jwks, index !== 1);
    assert.equal(!!payload.redirect_uris, index !== 3);
    assert.ok(
      await page.evaluate(() => document.body.scrollWidth <= innerWidth),
    );
  }

  await page.click(".switch button:nth-child(2)");
  await page.type("input[name=redirect]", "http://localhost:3333/draft");
  async function checkLayout(id: string) {
    const path = "/s/" + id;
    await page.waitForFunction(
      (path) =>
        location.pathname === path &&
        document
          .querySelector(".layout-choices [aria-current]")
          ?.getAttribute("href") === path &&
        document.querySelector(".discovery .copy code")?.textContent ===
          location.origin + path + "/fhir" &&
        document.querySelector(".dynreg .copy code")?.textContent ===
          location.origin + path + "/register",
      {},
      path,
    );
    assert.equal(
      await page.$eval(
        "input[name=redirect]",
        (el) => (el as HTMLInputElement).value,
      ),
      "http://localhost:3333/draft",
    );
    assert.ok(await page.$("textarea[name=keys]"));
    assert.ok(
      await page.evaluate(() => document.body.scrollWidth <= innerWidth),
    );
  }
  for (const id of ["unified", "independent", "mixed"]) {
    await page.click('.layout-choices a[href="/s/' + id + '"]');
    await checkLayout(id);
  }
  await page.goBack();
  await checkLayout("independent");
  await page.goForward();
  await checkLayout("mixed");
  await page.click('.layout-choices a[href="/s/demo"]');
  await checkLayout("demo");
  await page.click(".switch button:first-child");
  await page.$eval("input[name=redirect]", (el) => {
    (el as HTMLInputElement).value = "";
  });
  const marks = await page.$$eval(".account .plate", (els) =>
    els.map((e) => e.innerHTML),
  );
  assert.equal(marks.length, 4);
  const login = await browser.newPage();
  await login.setViewport({ width: 360, height: 860 });
  await login.goto(origin + "/client");
  await login.waitForSelector("#connect:enabled");
  await login.click("#connect");
  await login.waitForSelector("button[data-patient] .plate");
  assert.deepEqual(
    await login.$$eval("button[data-patient] .plate", (els) =>
      els.map((e) => e.innerHTML),
    ),
    marks,
  );
  assert.ok(
    await login.evaluate(() => document.body.scrollWidth <= innerWidth),
  );

  for (const width of [320, 900]) {
    await login.setViewport({ width, height: 850 });
    assert.ok(
      await login.$$eval("button[data-patient]", (buttons) =>
        buttons.every((button) => {
          const name = button.querySelector("strong")!.getBoundingClientRect();
          const label = button.querySelector("span")!.getBoundingClientRect();
          return (
            name.left === label.left &&
            label.top >= name.bottom &&
            button.scrollWidth <= button.clientWidth
          );
        }),
      ),
    );
  }
  await login.close();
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
  await page.click("form button.primary");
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
