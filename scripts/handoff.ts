import assert from "node:assert/strict";
import type { Browser } from "puppeteer-core";

// A plain HTTP client creates both registrations. The browser starts with no state.
export async function checkHandoff(browser: Browser, origin: string) {
  const send = async (url: string, body: unknown) => {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 201);
    return response.json();
  };
  const owner = await send(origin + "/api/sandboxes", {
    mode: "complete",
    name: "Agent sandbox",
  });
  const client = await send(owner.base + "/register", {
    client_name: "Agent test",
    redirect_uris: ["http://localhost:3478/cb"],
    grant_types: ["authorization_code"],
    token_endpoint_auth_method: "none",
  });
  const context = await browser.createBrowserContext();
  try {
    const p = await context.newPage();
    p.setDefaultTimeout(6000);
    await p.setViewport({ width: 360, height: 760 });
    await p.evaluateOnNewDocument(() =>
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: async (text: string) => {
            (window as any).handoff = text;
          },
        },
      }),
    );
    for (const link of [owner.private_url, client.private_url]) {
      await p.goto(link);
      await p.waitForSelector(
        link === owner.private_url ? ".handoff" : ".private-link",
      );
    }
    await p.click(".private-link summary");
    p.once("dialog", (dialog) => void dialog.accept());
    await Promise.all([
      p.waitForNavigation(),
      p.click(".private-link details button"),
    ]);
    await p.waitForSelector(".private-link code");
    const fresh = await p.$eval(".private-link code", (el) => el.textContent!);
    assert.ok(fresh !== client.private_url);
    client.private_url = fresh;
    await p.goto(origin + "/client");
    await p.click(".saved-trigger");
    await p.waitForSelector("dialog.saved[open] section");
    assert.equal((await p.$$("dialog.saved section")).length, 2);
    await p.click("dialog.saved section button");
    assert.equal(
      await p.evaluate(() => JSON.parse((window as any).handoff).setups.length),
      1,
    );
    await p.click("dialog.saved .primary");
    const exported = await p.evaluate(() =>
      JSON.parse((window as any).handoff),
    );
    for (const link of [owner.private_url, client.private_url])
      assert.ok(exported.setups.some((e: any) => e.privateURL === link));
    assert.ok(
      await p.evaluate(
        () => document.querySelector("dialog")!.scrollWidth <= innerWidth,
      ),
    );
    await p.click("dialog.saved section a");
    await p.waitForSelector(".handoff,.private-link");
    await p.click(".saved-trigger");
    p.once("dialog", (dialog) => void dialog.accept());
    await p.click("dialog.saved section button:last-child");
    await p.waitForFunction(
      () => document.querySelectorAll("dialog.saved section").length === 1,
    );
    await p.goto(origin + "/s/demo#debug=invalid");
    await p.waitForSelector("[role=alert]");
    await p.click(".saved-trigger");
    assert.equal((await p.$$("dialog.saved section")).length, 1);
    console.log(
      "Agent API → fresh browser → private JSON, reopen, forget and invalid-link checks passed",
    );
  } finally {
    await context.close();
  }
}
