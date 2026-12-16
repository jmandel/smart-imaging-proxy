import assert from "node:assert/strict";
import type { Page } from "puppeteer-core";
export async function checkConnections(page: Page, origin: string) {
  page.setDefaultTimeout(7000);
  const load = async (path = "") => {
    await page.goto(origin + "/client" + path);
    await page.waitForSelector("#connect:enabled");
  };
  const report = async (pattern: RegExp) => {
    await page.waitForSelector(".workflow-checks summary");
    await page.click(".workflow-checks summary");
    await page.waitForSelector(".check-report");
    assert.match(
      await page.$eval(".check-report", (e) => e.textContent!),
      pattern,
    );
  };
  await load();
  await page.waitForSelector("#check-setup", { visible: true });
  await page.click("#check-setup");
  await page.waitForFunction(() =>
    document.body.innerText.includes("Discovery complete"),
  );
  await report(/Discovery only/);
  assert.equal((await page.$$(".call")).length, 1);
  for (const back of [true, false]) {
    await load();
    await page.evaluate(() => {
      const layout = () => {
        const button = document.querySelector<HTMLButtonElement>("#connect")!;
        return JSON.stringify([
          button.textContent,
          button.offsetWidth,
          button.offsetTop,
          document.querySelector("#connection")?.clientWidth,
          !!document.querySelector(".preview"),
          !!document.querySelector(".workflow-checks"),
        ]);
      };
      const before = layout();
      sessionStorage.removeItem("steady-connect");
      window.addEventListener(
        "pagehide",
        () => {
          sessionStorage.setItem(
            "steady-connect",
            String(
              before === layout() &&
                !!document.querySelector("#connect:disabled"),
            ),
          );
        },
        { once: true },
      );
    });
    await page.click("#connect");
    await page.waitForSelector("[name=cancel]");
    assert.equal(
      await page.evaluate(() => sessionStorage.getItem("steady-connect")),
      "true",
    );
    if (back) await page.goBack();
    else await page.click("[name=cancel]");
    await report(/No authorization code/);
  }
  await load();
  await page.setViewport({ width: 360, height: 800 });
  const step = () =>
    page.$eval(".connection-steps [aria-current=step]", (e) => e.textContent);
  assert.equal(await page.$("details#connection"), null);
  assert.match((await step())!, /Client setup/);
  await page.click("#change-server");
  assert.match((await step())!, /Server/);
  await page.type("#iss", origin + "/s/missing/fhir");
  await page.click("#choose-server");
  assert.match((await step())!, /Client setup/);
  assert.ok(await page.$("#connect:disabled"));
  assert.equal(await page.$eval("#connect", (e) => e.textContent), "Connect");
  assert.equal(await page.$("#register"), null);
  assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  await page.click(".registration-choice button:last-child");
  assert.ok(await page.$("#register"));
  assert.equal(await page.$("#client"), null);
  await page.click(".registration-choice button:first-child");
  await page.waitForSelector("#check-setup", { visible: true });
  await page.click("#check-setup");
  await page.waitForSelector("#error:not([hidden])");
  await report(/Could not read SMART configuration/);
  await page.click(".save-connection summary");
  await page.type(".save-connection input", "Draft");
  await page.type("#client", "draft-id");
  await page.click(".save-connection button");
  await page.click(".saved-trigger");
  await page.waitForSelector('.saved a[href*="duplicate="]');
  await page.click('.saved a[href*="duplicate="]');
  await page.waitForSelector(".save-connection input");
  assert.equal(await page.$eval("input#client", (e) => e.value), "draft-id");
  assert.equal(
    await page.$eval(
      ".save-connection input",
      (e) => (e as HTMLInputElement).value,
    ),
    "Copy of Draft",
  );
  await page.click(".save-connection button");
  await page.click(".saved-trigger");
  await page.waitForFunction(
    () =>
      document.querySelectorAll('.saved a[href*="duplicate="]').length === 2,
  );
  await page.click('.saved a[href*="connection="]');
  await page.waitForSelector(".save-connection summary");
  await page.click(".save-connection summary");
  await page.waitForSelector(".save-connection input");
  await page.type(".save-connection input", " edited");
  await page.click(".save-connection button");
  await page.click(".saved-trigger");
  await page.waitForFunction(() =>
    document.querySelector(".saved")?.textContent?.includes("edited"),
  );
  for (let i = 2; i > 0; i--) {
    page.once("dialog", (d) => void d.accept());
    await page.$eval(".saved section button:last-child", (el) =>
      (el as HTMLButtonElement).click(),
    );
    await page.waitForFunction(
      (n) =>
        document.querySelectorAll('.saved a[href*="duplicate="]').length === n,
      {},
      i - 1,
    );
  }
  console.log(
    "Discovery only, failed discovery, Back, denial and saved connection editing passed",
  );
}

export async function checkDynamic(
  page: Page,
  origin: string,
  external: string,
) {
  page.setDefaultTimeout(8000);
  const requests: string[] = [];
  page.on("request", (r) => {
    if (r.url().startsWith(external) && r.method() !== "OPTIONS")
      requests.push(r.method() + " " + new URL(r.url()).pathname);
  });
  await page.goto(
    origin + "/client?iss=" + encodeURIComponent(external + "/s/demo/fhir"),
  );
  await page.waitForSelector("#connect:disabled");
  await page.click(".registration-choice button:last-child");
  await page.waitForSelector("#register");
  assert.deepEqual(requests, []);
  await page.click("#register");
  await page.waitForSelector("#connect:enabled");
  assert.deepEqual(requests, [
    "GET /s/demo/fhir/.well-known/smart-configuration",
    "POST /s/demo/register",
  ]);
  const client = await page.$eval("input#client", (e) => e.value);
  assert.ok(client);
  await page.click("#change-server");
  await page.waitForSelector("a.server-choice");
  await page.click("a.server-choice");
  await page.waitForSelector("#connect:enabled");
  assert.equal(await page.$eval("input#client", (e) => e.value), client);
  console.log(
    "Explicit external registration stopped before sign-in and reopened from the picker",
  );
}
