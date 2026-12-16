import { checkTheme } from "./theme";
import { checkConsole } from "./console";
import puppeteer, { type Page } from "puppeteer-core";
import assert from "node:assert/strict";
import { start } from "../src/server";

const executablePath =
  process.env.CHROME_PATH ||
  Bun.which("chromium") ||
  Bun.which("google-chrome");
if (!executablePath)
  throw new Error(
    "Install Chromium or set CHROME_PATH to a Chrome executable.",
  );

async function ready(page: Page, selector: string) {
  await page.waitForSelector(selector + ", #error:not([hidden])");
  const error = await page.$("#error:not([hidden])");
  if (error)
    throw new Error(
      await error.evaluate((el) => el.textContent || "Viewer error"),
    );
}
async function rendered(page: Page) {
  await ready(page, "#image:not([hidden])");
  await page.waitForFunction(() => {
    const img = document.querySelector<HTMLCanvasElement>("#image");
    if (!img?.width || !img.height || img.hidden) return false;
    const pixels = img
      .getContext("2d")!
      .getImageData(0, 0, img.width, img.height).data;
    return pixels.some((value, i) => i % 4 === 0 && value !== pixels[0]);
  });
}

async function checkPatientChoice(page: Page, origin: string) {
  await page.setViewport({ width: 320, height: 820 });
  await page.goto(origin + "/setup?mode=external-ehr");
  await page.waitForSelector('input[name="patient"]', {
    visible: true,
    timeout: 8000,
  });
  assert.equal(
    await page.$eval('input[name="patient"]', (e: HTMLInputElement) => e.value),
    "sam-example",
  );
  assert.equal(
    await page.$eval(
      'input[name="empty"]',
      (e: HTMLInputElement) => e.value === "" && !e.closest("details")!.open,
    ),
    true,
  );
  await page.goto(origin + "/client?patient=sam-example");
  await page.waitForSelector("#connect:enabled", { timeout: 8000 });
  await page.click("#additional > summary");
  await page.waitForSelector(".scope-list", { visible: true });
  assert.ok(
    await page.evaluate(() => {
      const field = document.querySelector<HTMLTextAreaElement>(".scope-list")!;
      return (
        document.documentElement.scrollWidth <= innerWidth &&
        field.scrollHeight <= field.clientHeight + 1
      );
    }),
    "All default scopes should be visible on a narrow phone",
  );
  const scopes = await page.$eval(
    "textarea.scope-list",
    (field) => field.value,
  );
  await page.focus(".scope-list");
  await page.$eval("textarea.scope-list", (field) => field.select());
  await page.keyboard.sendCharacter(scopes.split(" ").join("\n"));
  const authorize = page.waitForRequest((req) =>
    new URL(req.url()).pathname.endsWith("/authorize"),
  );
  await page.click("#connect");
  assert.equal(
    new URL((await authorize).url()).searchParams.get("scope"),
    scopes,
  );
  const choice = 'button[data-patient="robin-example"]';
  await page.waitForSelector(choice, { timeout: 8000 });
  await Promise.all([page.waitForNavigation(), page.click(choice)]);
  await page.waitForFunction(
    () =>
      document.body.innerText.includes("No studies for this sample patient."),
    { timeout: 10000 },
  );
  console.log(
    "External setup defaults and authorized Robin overriding Sam passed",
  );
}

async function smoke(page: Page, origin: string, id: string, mode: string) {
  const guardian = mode === "guardian";
  const phone = id === "demo" && mode === "patient";
  await page.setViewport({ width: phone ? 375 : 1280, height: 860 });
  if (mode === "backend")
    await page.emulateMediaFeatures([
      { name: "prefers-color-scheme", value: "dark" },
    ]);
  const url = new URL("/client", origin);
  url.search = new URLSearchParams({
    iss: origin + "/s/" + (id === "art" ? "demo" : id) + "/fhir",
    ...(id === "art" && mode === "backend" ? { patient: "art-example" } : {}),
    client_id: "viewer",
    mode: guardian ? "patient" : mode,
  }).toString();
  if (mode === "backend" && ["mixed", "independent"].includes(id))
    url.searchParams.set("independentPatient", "ris-987");
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.setDefaultTimeout(15000);
  await page.goto(url.href);
  await ready(page, "#connect:enabled");
  assert.equal(
    await page.$eval("select#mode", (el) => el.value),
    guardian ? "patient" : mode,
  );
  if (phone) await page.select("[data-appearance]", "dark");
  await page.click("#connect");
  if (mode !== "backend") {
    const choice = guardian
      ? 'button[data-patient="sam-guardian"]'
      : id === "art"
        ? 'button[data-patient="art-example"]'
        : 'button[data-patient="sam-example"]';
    await ready(page, choice);
    if (phone) {
      assert.equal(
        await page.evaluate(() => document.documentElement.dataset.theme),
        "dark",
      );
      assert.ok(
        await page.evaluate(() => document.body.scrollWidth <= innerWidth),
      );
      await page.select("[data-appearance]", "light");
    }
    await page.click(choice);
  }
  await rendered(page);
  assert.ok(
    await page.evaluate(() => document.body.scrollWidth <= innerWidth),
    "viewer horizontal overflow",
  );
  if (process.env.SNAPSHOTS && id === "demo")
    await page.screenshot({
      path: `/tmp/ref-view-${mode}.png`,
      fullPage: true,
    });
  if (mode === "patient" || mode === "confidential" || guardian) {
    await page.waitForSelector(".clinical-report");
    assert.match(
      await page.$eval(".clinical-report", (e) => e.textContent!),
      id === "art" ? /ARTCT05/ : /SYNSAM2024/,
    );
  } else assert.equal((await page.$$(".clinical-report")).length, 0);
  if (id === "art" && mode === "patient") {
    for (const [index, count] of [
      [0, 96],
      [1, 128],
      [2, 3],
      [3, 192],
    ]) {
      if (index) await page.select("#study", String(index));
      await page.waitForFunction(
        (n) => document.querySelectorAll("#frame option").length === n,
        {},
        count,
      );
      await rendered(page);
    }
    assert(
      await page.$eval("#image", (e) => {
        const image = e as HTMLCanvasElement;
        const data = image
          .getContext("2d")!
          .getImageData(0, 0, image.width, image.height).data;
        return data.some((v, i) => i % 4 === 0 && v !== data[i + 1]);
      }),
    );
  }
  if (phone) {
    assert.equal(
      await page.evaluate(() => document.documentElement.dataset.theme),
      "light",
    );
    await page.select("[data-appearance]", "dark");
    await page.click(".call:last-child summary");
    const inspector = await page.$eval(
      ".call[open] .exchange",
      (e) => e.textContent!,
    );
    assert.match(inspector, /42 DICOM objects/);
    assert.match(inspector, /Request headers/);
    assert.match(inspector, /Response headers/);
    assert.match(inspector, /wado\/\[hidden\]/);
    assert.doesNotMatch(inspector, /sam-example|Bearer [A-Za-z0-9_]/);
    assert.ok(
      await page.evaluate(() => document.body.scrollWidth <= innerWidth),
    );
    await page.click(".call:last-child summary");
    for (const [index, count] of [
      [1, 42],
      [2, 1],
      [3, 1],
      [0, 42],
    ] as const) {
      const done = page.waitForResponse(
        (r) => r.url().includes("/studies/") && r.ok(),
      );
      await page.select("#study", String(index));
      await done;
      await page.waitForFunction(
        (n) => document.querySelectorAll("#frame option").length === n,
        {},
        count,
      );
      await rendered(page);
    }
    await page.click('[aria-label="Next image"]');
    assert.equal(await page.$eval("select#frame", (el) => el.value), "21");
    await page.click('[aria-label="Previous image"]');
    assert.equal(await page.$eval("select#frame", (el) => el.value), "20");
    await page.click(".retrieval summary");
    await page.select("#series", "0");
    await page.select("#instance", "0");
    await page.click("#retrieve");
    await rendered(page);
    assert.equal((await page.$$("#frame option")).length, 1);
  }
  const studies = await page.$$eval("#study option", (items) =>
    items.map((i) => i.textContent),
  );
  assert.ok(studies.length);
  if (guardian) {
    assert.equal(studies.length, 1);
    assert.ok(!studies[0].includes("/ris/"));
  } else if (id === "mixed") {
    const index = studies.findIndex((label) => label.includes("/ris/"));
    assert.ok(index > 0, "Expected studies from both imaging servers");
    const retrieved = page.waitForResponse(
      (r) =>
        r.ok() &&
        new URL(r.url()).pathname.includes("/ris/") &&
        r.url().includes("/studies/"),
    );
    await page.select("#study", String(index));
    await retrieved;
    await rendered(page);
  }
  assert.deepEqual(errors, []);
  console.log(id, mode, "studies=" + studies.length, "image rendered");
}

const hosted = process.argv.includes("--hosted");
const server = hosted
  ? {
      url: new URL(process.env.SITE || "https://imaging.argo.run"),
      async stop() {},
    }
  : start(0, ":memory:");
try {
  const browser = await puppeteer.launch({ executablePath, headless: true });
  try {
    await checkTheme(browser, server.url.origin);
    const patientContext = await browser.createBrowserContext();
    try {
      await checkPatientChoice(
        await patientContext.newPage(),
        server.url.origin,
      );
    } finally {
      await patientContext.close();
    }
    if (!hosted) await checkConsole(browser, server.url.origin);
    if (!hosted) {
      const other = start(0, ":memory:");
      try {
        const base = other.url.origin + "/s/demo";
        for (const mode of ["patient", "confidential", "backend"]) {
          const page = await browser.newPage();
          page.setDefaultTimeout(9000);
          const url =
            server.url.origin +
            "/client?" +
            new URLSearchParams({
              iss: base + "/fhir",
              mode,
              patient: "sam-example",
            });
          await page.goto(url);
          await page.waitForSelector("#additional pre");
          const metadata = JSON.parse(
            await page.$eval("#additional pre", (e) => e.textContent!),
          );
          assert.equal(!!metadata.jwks, mode !== "patient");
          const res = await fetch(base + "/register", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(metadata),
          });
          assert.equal(res.status, 201);
          const reg = await res.json();
          await page.type("#client", reg.client_id);
          for (let run = 0; run < 2; run++) {
            if (run) await page.goto(url);
            await ready(page, "#connect:enabled");
            assert.equal(
              await page.$eval("input#client", (e) => e.value),
              reg.client_id,
            );
            await page.click("#connect");
            if (mode !== "backend") {
              await ready(page, 'button[data-patient="sam-example"]');
              await page.click('button[data-patient="sam-example"]');
            }
            await rendered(page);
            const ids = await page.$$eval(".call code", (nodes) =>
              nodes
                .map((n) => n.textContent!)
                .filter((s) => s.startsWith("rq_")),
            );
            const logs = await (
              await fetch(base + "/diagnostics", {
                headers: { Authorization: "Bearer " + reg.debug_key },
              })
            ).json();
            assert.ok(
              logs.events.some(
                (e: any) => ids.includes(e.requestId) && e.grantId,
              ),
            );
          }
          console.log(
            mode,
            "manual registration with separate issuer, reconnect and correlated activity passed",
          );
          await page.close();
        }
      } finally {
        await other.stop();
      }
    }
    for (const id of ["art", "demo", "unified", "independent", "mixed"]) {
      for (const mode of id === "mixed"
        ? ["patient", "confidential", "backend", "guardian"]
        : ["patient", "confidential", "backend"]) {
        const context = await browser.createBrowserContext();
        try {
          await smoke(await context.newPage(), server.url.origin, id, mode);
        } catch (e) {
          throw new Error(id + " " + mode + " failed", { cause: e });
        } finally {
          await context.close();
        }
      }
    }
  } finally {
    await browser.close();
  }
} finally {
  await server.stop();
}
