import { checkConnections, checkDynamic } from "./connections";
import { checkTheme } from "./theme";
import { checkConsole } from "./console";
import puppeteer, { type Page, type HTTPRequest } from "puppeteer-core";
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
  await ready(page, "#frame:enabled");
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
  await page.waitForSelector(".viewer-start .preview svg");
  assert.equal(await page.$(".preview :is(button, a, h2, p)"), null);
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

async function verifyCheckLinks(page: Page, selector: string) {
  const toggle = ".check-report .explain-toggle input";
  assert.ok(await page.$(toggle + ":checked"));
  assert.equal(await page.$(".check-info"), null);
  assert.ok(
    await page.$('.explain-controls a[href="/conformance"][target="_blank"]'),
  );
  await page.waitForSelector(".check-explanation");
  assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  const missing = await page.evaluate(async (selector) => {
    const html = await (await fetch("/conformance")).text();
    const guide = new DOMParser().parseFromString(html, "text/html");
    const rows = Array.from(document.querySelectorAll(selector));
    if (!rows.length) return ["No report rows"];
    return rows
      .filter((row) => {
        const note = row
          .closest("tr, dl > div")
          ?.querySelector(".check-explanation");
        return (
          !note?.querySelector('a[href^="https://"]') ||
          !Array.from(guide.querySelectorAll("article p")).some(
            (p) => p.textContent && note.textContent?.includes(p.textContent),
          )
        );
      })
      .map((row) => row.textContent);
  }, selector);
  assert.deepEqual(missing, []);
  await page.click(toggle);
  await page.waitForSelector(".check-explanation", { hidden: true });
  await page.click(toggle);
  await page.waitForSelector(".check-explanation");
}
async function checkReport(page: Page, total: number, scenario = "") {
  const panel = ".workflow-checks";
  assert.equal(await page.$(panel + "[open]"), null);
  const before = await page.$$(".call");
  await page.click(panel + " summary");
  await page.waitForFunction(() =>
    document
      .querySelector(".report-info")
      ?.textContent?.includes("Checks complete"),
  );
  assert.equal(await page.$(".server-report .primary"), null);
  const after = (await page.$$(".call")).length;
  assert.ok(after > before.length);
  await page.click(panel + " summary");
  await page.click(panel + " summary");
  await page.waitForSelector(".report-info", { visible: true });
  assert.equal((await page.$$(".call")).length, after);
  const report = await page.$eval(
    ".server-report",
    (e) => (e as HTMLElement).innerText,
  );
  await verifyCheckLinks(page, ".report-section tbody tr");
  if (scenario === "independent") {
    const passed = await page.$$eval(
      '.report-section tr[data-result="Passed"]',
      (rows) =>
        rows
          .filter((row) => row.checkVisibility())
          .map((row) => row.textContent!),
    );
    for (const title of [
      "Authorization details",
      "Imaging discovery",
      "Accession number search",
      "Independent Patient read",
      "Independent Patient identifier search",
    ])
      assert.ok(
        passed.some(
          (row) =>
            row.startsWith(title) &&
            (title !== "Authorization details" ||
              row.includes("authorization_details")),
        ),
        title,
      );
  }
  if (scenario === "varied")
    for (const title of [
      "Multiframe pixel data",
      "Report accession",
      "Clinical report patient",
      "DiagnosticReport links",
      "Study date",
      "Accession number",
    ]) {
      assert.ok(
        await page.$$eval(
          'tr[data-result="Passed"]',
          (rs, title) => rs.some((r) => r.textContent?.startsWith(title)),
          title,
        ),
        title,
      );
    }
  const rows = await page.$$eval(".report-section tbody tr", (rs) =>
    rs.map((r) => r.textContent!),
  );
  assert.ok(
    rows.some((r) => r.includes("Full study") && /Reused|Requested/i.test(r)),
    report,
  );
  for (const title of [
    "Grant type",
    "Backend imaging scope",
    "Series numbers",
    "Instance numbers",
    "Study date",
    "Accession number",
    "Series modality",
    "Study modality",
    "Patient search without _include",
    "Single-token workflow",
    "Entered-in-error studies",
    "Series",
    "Instance",
    "Frame 1",
    "Rendered instance",
    "Instance metadata",
    "Study metadata",
    "Series metadata",
    "File meta information",
    "Transfer syntax",
    "Standard transfer syntax",
    "Pagination",
    "JPEG 2000 Lossless",
    "JPEG 2000 and lossy derivation",
    "Default transfer syntax",
    "Explicit uncompressed",
    "RLE Lossless",
    "Prefer lossless compression",
    "Prefer uncompressed",
    "Reject excluded syntaxes",
    "Unrecognized syntax",
    "SOP identifiers",
  ])
    assert.ok(
      rows.some((r) => r.startsWith(title)),
      title,
    );
  assert.ok(report.includes("Decoded pixels match"), report);
  assert.ok(report.includes("The frame bytes match"), report);
  assert.ok(report.includes("response-local references resolve"), report);
  if (total > 1 && scenario !== "varied")
    assert.ok(report.includes("distinct studies"), report);
  assert.ok(report.includes(total + " released stud"));
  assert.equal(
    await page.$(
      'tr[data-result]:not([data-result="Passed"],[data-result="Not applicable"],[data-result="Not exercised"])',
    ),
    null,
    report,
  );
  assert.equal(await page.$('tr[data-result="Ready"]'), null);
  assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  if (page.viewport()?.width === 375) {
    const requests = (await page.$$(".call")).length;
    await page.click('.report-counts button[data-result="Passed"]');
    assert.equal(await page.$('tr[data-result="Not applicable"]'), null);
    await page.click('.report-counts button[data-result="All"]');
    await page.select('[aria-label="Specification area"]', "FHIR");
    assert.equal((await page.$$(".report-section")).length, 1);
    await page.type('[aria-label="Filter checks"]', "SOP identifiers");
    assert.equal((await page.$$(".report-section tbody tr")).length, 1);
    await page.waitForSelector(".report-tools a");
    const url = await page.$eval(
      ".report-tools a",
      (e) => (e as HTMLAnchorElement).href,
    );
    const snapshot = await page.browserContext().newPage();
    let hits = 0;
    snapshot.on("request", (r) => {
      if (new URL(r.url()).pathname.startsWith("/s/")) hits++;
    });
    await snapshot.goto(url);
    await snapshot.waitForSelector(".report-section");
    assert.equal(
      (await snapshot.$$(".report-section tbody tr")).length,
      rows.length,
    );
    await verifyCheckLinks(snapshot, ".report-section tbody tr");
    assert.equal(await snapshot.$(".inspect-row"), null);
    assert.equal(hits, 0);
    await snapshot.close();
    assert.equal((await page.$$(".call")).length, requests);
    await page.click(".report-filters button");
    await page.click(".inspect-row");
    assert.ok(await page.$("details.call[open]"));
  }
  await page.click(panel + " summary");
}
async function chooseStudy(page: Page, index: number) {
  await page.waitForSelector('#study[aria-disabled="false"]');
  if (await page.$eval("#study", (el) => el.checkVisibility()))
    await page.click("#study");
  await page.click("#study-list button:nth-child(" + (index + 1) + ")");
}
async function checkSlowSwitch(page: Page) {
  await page.setRequestInterception(true);
  let requests = 0;
  let cancelled = false;
  const intercept = async (request: HTTPRequest) => {
    if (
      request.url().includes("/studies/") &&
      ([1, 12, 13].includes(++requests) ||
        !request.url().includes("/instances/"))
    ) {
      await Bun.sleep(1400);
    }
    if (!request.isInterceptResolutionHandled()) await request.continue();
  };
  const failed = (request: HTTPRequest) => {
    if (
      request.url().includes("/studies/") &&
      request.failure()?.errorText.includes("ABORTED")
    )
      cancelled = true;
  };
  page.on("request", intercept);
  page.on("requestfailed", failed);
  const first = await page.$eval("canvas#image", (el) => el.toDataURL());
  await chooseStudy(page, 1);
  const selected = "#study-list button:nth-child(2)[aria-current=true]";
  assert.ok(await page.$(selected + " .retrieval-spinner"));
  assert.match(
    await page.$eval("#controls", (el) => el.textContent!),
    /Soft union/,
  );
  assert.match(
    await page.$eval(".clinical-report", (el) => el.textContent!),
    /ARTMR02/,
  );
  await Bun.sleep(320);
  assert.ok(
    await page.evaluate(() => {
      const opacity = (selector: string) =>
        +getComputedStyle(document.querySelector(selector)!).opacity;
      return (
        [...document.querySelectorAll(".study-tick")].every(
          (el) => !el.textContent?.includes("✓"),
        ) &&
        opacity(".retrieval-bar") > 0.8 &&
        opacity(".progress-card") > 0.8 &&
        opacity("#image") < 0.35 &&
        document
          .querySelector(".progress-card")
          ?.textContent?.includes("Soft union") &&
        document
          .querySelector("#steps li.fetching")
          ?.textContent?.includes("Retrieve") &&
        document.querySelector("#status")?.textContent?.includes("Soft union")
      );
    }),
  );
  await chooseStudy(page, 2);
  await rendered(page);
  assert.match(
    await page.$eval("#controls", (el) => el.textContent!),
    /Counterpoint/,
  );
  await Bun.sleep(1250);
  assert.ok(cancelled, "Superseded WADO request aborted");
  assert.equal(await page.$("#error:not([hidden])"), null);
  assert.equal((await page.$$("#frame option")).length, 3);
  assert.equal(requests, 3);
  await stableRetrieval(page, () => chooseStudy(page, 0), true);
  assert.equal(await page.$eval("canvas#image", (el) => el.toDataURL()), first);
  assert.equal(requests, 3);
  const livePreview = async () => {
    await ready(page, ".progress-pill .progress-action");
    await page.waitForFunction(() => {
      const canvas = document.querySelector<HTMLCanvasElement>("#image")!;
      const pill = document.querySelector(".progress-pill")!;
      if (
        getComputedStyle(canvas).opacity !== "1" ||
        +getComputedStyle(pill).opacity < 0.8
      )
        return false;
      const pixels = canvas
        .getContext("2d")!
        .getImageData(0, 0, canvas.width, canvas.height).data;
      return pixels.some((v, i) => i % 4 === 0 && v !== pixels[0]);
    });
    assert.equal((await page.$$("#frame option")).length, 1);
    assert.equal(
      await page.$eval(".progress-pill button", (el) => el.textContent),
      "Cancel",
    );
  };
  await chooseStudy(page, 1);
  await livePreview();
  await chooseStudy(page, 0);
  await rendered(page);
  assert.equal(await page.$eval("canvas#image", (el) => el.toDataURL()), first);
  assert.equal(requests, 5);
  await chooseStudy(page, 1);
  await livePreview();
  assert.equal(
    await page.$eval(
      "#whole-study",
      (el) => !el.classList.contains("primary") && el.textContent,
    ),
    "Retrieve all 2 series",
  );
  const preview = await page.$eval("canvas#image", (el) => el.toDataURL());
  await page.click(".progress-pill button");
  await ready(page, "#load-series");
  assert.match(
    await page.$eval("#status", (el) => el.textContent!),
    /Cancelled.*1 of 64/,
  );
  assert.equal(
    await page.$eval("canvas#image", (el) => el.toDataURL()),
    preview,
  );
  assert.equal(requests, 7);
  await page.click("#load-series");
  await livePreview();
  await rendered(page);
  assert.equal(requests, 8);
  assert.equal((await page.$$("#frame option")).length, 64);
  assert.equal(await page.$eval("select#frame", (el) => el.value), "31");
  assert.equal(
    await page.$eval("canvas#image", (el) => el.toDataURL()),
    preview,
  );
  assert.equal(await page.$("#error:not([hidden])"), null);
  // While whole-study retrieval is in flight, #whole-study must be hidden.
  await page.click("#whole-study");
  await Bun.sleep(360);
  assert.equal(await page.$("#whole-study"), null);
  assert.match(
    await page.$eval(".progress-pill", (el) =>
      Number(getComputedStyle(el).opacity) > 0.8 ? el.textContent! : "",
    ),
    /^Retrieving whole study…/,
  );
  await page.click(".progress-pill button");
  await ready(page, "#whole-study");
  assert.equal(requests, 9);
  // A series change keeps the current study bright while the next stack streams.
  await page.select("#series-switcher", "1");
  await Bun.sleep(360);
  assert.equal(
    await page.$eval("select#series-switcher", (el) => el.value),
    "1",
  );
  assert.equal(
    await page.$eval("#image", (el) => getComputedStyle(el).opacity),
    "1",
  );
  assert.match(
    await page.$eval(".progress-pill", (el) =>
      Number(getComputedStyle(el).opacity) > 0.8 ? el.textContent! : "",
    ),
    /^Retrieving Soft union \/ T2…/,
  );
  await rendered(page);
  assert.equal(requests, 11);
  // Both series are now cached individually, so #whole-study stays hidden.
  assert.equal(await page.$("#whole-study"), null);
  // Braided light is still uncached. Stop before any image, then opt out
  // of the full stack while the retried instance is in flight.
  await page.setViewport({ width: 375, height: 812 });
  await chooseStudy(page, 3);
  await ready(page, ".progress-card .progress-action");
  await Bun.sleep(320);
  await page.click(".progress-card button");
  await ready(page, "#load-series");
  assert.equal(
    await page.$eval("#status", (el) => el.textContent),
    "Retrieval cancelled.",
  );
  assert.ok(await page.$("#image[hidden]"));
  await page.click("#load-series");
  await ready(page, ".progress-card button:nth-child(2)");
  await Bun.sleep(320);
  await page.click(".progress-card button:nth-child(2)");
  await rendered(page);
  assert.equal(requests, 13);
  assert.equal((await page.$$("#frame option")).length, 1);
  assert.ok(await page.$("#load-series"));
  assert.equal(await page.$("#error:not([hidden])"), null);
  await page.setViewport({ width: 1280, height: 860 });
  page.off("request", intercept);
  page.off("requestfailed", failed);
  await page.setRequestInterception(false);
}
async function stableRetrieval(
  page: Page,
  action: () => Promise<unknown>,
  cached = false,
) {
  const finish = await page.evaluateHandle(() => {
    const img = document.querySelector<HTMLCanvasElement>("#image")!;
    const browse = document.querySelector<HTMLElement>("#browse")!;
    const bounds = img.getBoundingClientRect();
    const top = bounds.top + scrollY;
    const errors = new Set<string>();
    let busy = false;
    function sample() {
      const locked = !!document.querySelector("#frame:disabled");
      if (locked && !busy) {
        busy = true;
        for (const selector of [".loading-image", "#search"]) {
          const style = getComputedStyle(document.querySelector(selector)!);
          if (
            style.transitionDelay !==
            (selector === ".loading-image" ? "0.12s" : "0.15s")
          )
            errors.add(selector + " lacks a delayed busy cue");
        }
      }
      const steps = document.querySelectorAll("#steps li.done small");
      if (steps.length !== 6 || [...steps].some((step) => !step.textContent))
        errors.add("Completed workflow reset");
      if (
        !img.isConnected ||
        img.hidden ||
        !img.width ||
        !img.checkVisibility()
      )
        errors.add("Canvas hidden");
      if (!browse.isConnected || browse.hidden || !browse.checkVisibility())
        errors.add("Transport hidden");
      const rect = img.getBoundingClientRect();
      if (
        rect.height !== bounds.height ||
        Math.abs(rect.top + scrollY - top) > 1
      )
        errors.add(
          "Screen shifted from " + top + " to " + (rect.top + scrollY),
        );
    }
    const observer = new MutationObserver(sample);
    observer.observe(document.body, {
      attributes: true,
      childList: true,
      subtree: true,
    });
    return () => {
      sample();
      observer.disconnect();
      return { busy, errors: [...errors] };
    };
  });
  await action();
  await rendered(page);
  assert.deepEqual(await finish.evaluate((done) => done()), {
    busy: !cached,
    errors: [],
  });
  await finish.dispose();
}

async function checkWheel(page: Page, selector: string) {
  await page.hover("#image");
  const initial = await page.$eval(
    selector,
    (e) => +(e as HTMLInputElement).value,
  );
  const y = await page.evaluate(() => scrollY);
  for (const deltaY of [120, -120]) {
    await page.mouse.wheel({ deltaY });
    await page.waitForFunction(
      (selector, start, forward) => {
        const value =
          +document.querySelector<HTMLInputElement>(selector)!.value;
        return forward ? value > start && value <= start + 2 : value === start;
      },
      {},
      selector,
      initial,
      deltaY > 0,
    );
    assert.equal(await page.evaluate(() => scrollY), y);
  }
}

async function checkWindowLevel(page: Page) {
  const read = () => page.$eval(".window-bar output", (el) => el.textContent);
  const image = () => page.$eval("canvas#image", (el) => el.toDataURL());
  const original = await image();
  const initial = await read();
  assert.equal(initial, "W 1500 · L -420");
  assert.deepEqual(
    await page.$$eval(".window-bar button", (buttons) =>
      buttons.map((b) => b.textContent),
    ),
    ["Default", "Lung", "Soft tissue", "Bone"],
  );
  const calls = (await page.$$(".call")).length;
  const observer = await page.evaluateHandle(() => {
    let changes = 0;
    const observer = new MutationObserver(() => changes++);
    observer.observe(document.querySelector(".loading-image")!, {
      attributes: true,
    });
    observer.observe(document.querySelector("#image")!, {
      attributes: true,
      attributeFilter: ["hidden"],
    });
    return () => {
      observer.disconnect();
      return changes;
    };
  });
  const images = new Set([original]);
  for (const [index, expected] of [
    initial,
    "W 1500 · L -600",
    "W 400 · L 40",
    "W 2000 · L 300",
  ].entries()) {
    const selector = `.window-bar button:nth-child(${index + 1})`;
    if (index) await page.click(selector);
    assert.ok(await page.$(selector + '[aria-pressed="true"]'));
    assert.equal(await read(), expected);
    images.add(await image());
  }
  assert.equal(images.size, 4);
  await page.click(".window-bar button");
  assert.ok((await image()) === original);
  const box = (await (await page.$("#image"))!.boundingBox())!;
  const x = Math.floor(box.x + box.width / 2),
    y = Math.floor(box.y + box.height / 2);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 80, y - 40, { steps: 8 });
  await page.mouse.up();
  const custom = await read();
  assert.equal(custom, "W 1980 · L -660");
  assert.ok((await image()) !== original);
  assert.equal(await page.$('.window-bar [aria-pressed="true"]'), null);
  await page.click('[aria-label="Next image"]');
  assert.equal(await read(), custom);
  await page.mouse.click(x, y, { count: 2 });
  assert.ok(
    await page.$('.window-bar button:first-child[aria-pressed="true"]'),
  );
  await page.click('[aria-label="Previous image"]');
  assert.equal(await read(), initial);
  assert.ok((await image()) === original);
  assert.equal(await observer.evaluate((stop) => stop()), 0);
  await observer.dispose();
  assert.equal((await page.$$(".call")).length, calls);
}

async function smoke(page: Page, origin: string, id: string, mode: string) {
  const guardian = mode === "guardian";
  const phone = id === "demo" && mode === "patient";
  await page.setViewport({
    width: phone ? 375 : 1280,
    height: phone ? 812 : 860,
  });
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
  if (id === "independent" && mode === "patient") {
    await page.click("#additional summary");
    await page.waitForSelector(".scope-list");
    await page.focus(".scope-list");
    await page.keyboard.down("Control");
    await page.keyboard.press("End");
    await page.keyboard.up("Control");
    await page.keyboard.type(" patient/Patient.rs");
    await page.click("#additional summary");
  }
  if (phone) await page.select("[data-appearance]", "dark");
  await page.click("#connect");
  if (mode !== "backend") {
    const choice = guardian
      ? 'button[data-patient="sam-guardian"]'
      : id === "art" || id === "varied"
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
  await page.waitForSelector('.inspector-link[href="#requests"]');
  await rendered(page);
  assert.ok(
    await page.evaluate(() => document.body.scrollWidth <= innerWidth),
    "viewer horizontal overflow",
  );

  if (id === "demo" && mode === "backend") {
    for (const [width, height] of [
      [1440, 900],
      [1280, 800],
    ]) {
      await page.setViewport({ width, height });
      assert.ok(
        await page.evaluate(
          () =>
            document.body.scrollWidth <= innerWidth &&
            document.querySelector(".window-bar")!.getBoundingClientRect()
              .bottom +
              scrollY <=
              innerHeight,
        ),
        "Desktop window controls fit at " + width,
      );
    }
    await checkWindowLevel(page);
  }
  if (id === "demo")
    assert.equal(await page.$("#connection details.sharing"), null);
  if (process.env.SNAPSHOTS && id === "demo")
    await page.screenshot({
      path: `/tmp/ref-view-${mode}.png`,
      fullPage: true,
    });
  if (mode === "patient" || mode === "confidential" || guardian) {
    await page.waitForSelector(".clinical-report");
    assert.match(
      await page.$eval(".clinical-report", (e) => e.textContent!),
      id === "varied" ? /ARTMIX01/ : id === "art" ? /ARTCT05/ : /SYNSAM2024/,
    );
  } else assert.equal((await page.$$(".clinical-report")).length, 0);
  if (id === "varied") {
    for (const width of [720, 900, 1024, 1440, 1280]) {
      await page.setViewport({ width, height: 860 });
      assert.ok(
        await page.evaluate(
          () =>
            document.querySelector("#steps")!.checkVisibility() &&
            ![
              ...document.querySelectorAll(
                ".mobile-session button, .workflow-toggle",
              ),
            ].some((button) => button.checkVisibility()),
        ),
        "Desktop workflow at " + width,
      );
    }
    assert.equal((await page.$$("#frame option")).length, 3);
    await page.click("#tab-tags");
    await stableRetrieval(page, () => page.select("#series-switcher", "1"));
    assert.equal((await page.$$("#frame option")).length, 1);
    assert.equal(await page.$(".window-bar"), null);
    await checkWheel(page, '[aria-label="Frame within instance"]');
    assert.equal(await page.$("#whole-study"), null);
    const requests = (await page.$$(".call")).length;
    await page.select("#series-switcher", "0");
    assert.equal((await page.$$("#frame option")).length, 3);
    assert.match(
      await page.$eval("#frame option", (e) => e.textContent!),
      /Projection · 1/,
    );
    await page.select("#series-switcher", "1");
    assert.match(
      await page.$eval("#frame option", (e) => e.textContent!),
      /Color sequence · 1/,
    );
    assert.equal((await page.$$(".call")).length, requests);
    assert.equal((await page.$$("#series-switcher option")).length, 2);
    await rendered(page);
    const slider = await page.waitForSelector(
      '[aria-label="Frame within instance"]',
    );
    const image = () => page.$eval("canvas#image", (el) => el.toDataURL());
    const first = await image();
    await slider!.focus();
    await page.keyboard.press("End");
    await page.waitForFunction(
      () =>
        document
          .querySelector('input[aria-label="Frame within instance"]')
          ?.getAttribute("value") === "15",
    );
    await Bun.sleep(70);
    assert.ok((await image()) !== first, "last frame differs from first");
    await stableRetrieval(page, () => chooseStudy(page, 2));
    assert.ok(await page.$('#tab-tags[aria-selected="true"]'));
    assert.equal((await page.$$("#frame option")).length, 64);
    assert.match(
      await page.$eval(".clinical-report", (el) => el.textContent!),
      /ARTMR02/,
    );
    await page.click("#whole-study");
    await page.waitForFunction(
      () => document.querySelectorAll("#frame option").length === 128,
    );
    await rendered(page);
    // The two modality badges and longer title wrap differently on a phone.
    await page.setViewport({ width: 375, height: 812 });
    await stableRetrieval(page, () => chooseStudy(page, 0), true);
    await page.setViewport({ width: 1280, height: 860 });
  }
  if (id === "art" && mode === "patient") {
    assert.deepEqual(
      await page.$$eval("#study-list .study-title", (nodes) =>
        nodes.map((n) => n.textContent),
      ),
      ["Fault lines", "Soft union", "Counterpoint", "Braided light"],
    );
    assert.deepEqual(
      await page.$$eval("#study-list .study-codes", (nodes) =>
        nodes.map((n) => n.textContent),
      ),
      ["CT", "MR", "CR", "OT"],
    );
    await page.click("#tab-source");
    await page.waitForSelector(".study-source pre");
    const studyJson = await page.$eval(
      ".study-source pre",
      (el) => el.textContent,
    );
    assert.match(studyJson, /ARTCT05/);
    assert.match(studyJson, /Fault lines/);
    assert.doesNotMatch(studyJson, /art-example"/);
    await page.click("#tab-source");
    await page.setViewport({ width: 375, height: 860 });
    await page.click("#study");
    await page.waitForSelector("#study-list button:focus");
    await page.keyboard.press("End");
    assert.equal(
      await page.$eval(
        "#study-list button:focus .study-title",
        (el) => el.textContent,
      ),
      "Braided light",
    );
    await page.keyboard.press("Escape");
    await page.waitForSelector("#study:focus");
    await page.setViewport({ width: 1280, height: 860 });
    await checkSlowSwitch(page);
    await page.click("#search");
    await rendered(page);
    for (const [index, count] of [
      [0, 96],
      [1, 64],
      [2, 3],
      [3, 320],
    ]) {
      if (index) await stableRetrieval(page, () => chooseStudy(page, index));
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
    assert.equal((await page.$$("#frame option")).length, 31);
    for (const [width, height] of [
      [390, 844],
      [375, 812],
    ]) {
      await page.setViewport({ width, height });
      assert.ok(
        await page.evaluate(
          () =>
            document.body.scrollWidth <= innerWidth &&
            document.querySelector("#top")!.getBoundingClientRect().height <=
              74 &&
            ["#study", "#image", "#series-switcher", "#browse"].every(
              (selector) => {
                const rect = document
                  .querySelector(selector)!
                  .getBoundingClientRect();
                return rect.height > 0 && rect.bottom + scrollY <= innerHeight;
              },
            ),
        ),
        "Mobile viewer fits above fold",
      );
    }
    await page.click(".window-bar button:nth-child(2)");
    await checkWheel(page, "#frame");
    assert.equal(
      await page.$eval(".window-bar output", (el) => el.textContent),
      "W 1500 · L -600",
    );
    await page.click("#whole-study");
    await rendered(page);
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
    await page.select("#series-switcher", "1");
    assert.ok(
      await page.$('.window-bar button:first-child[aria-pressed="true"]'),
    );
    for (const [index, count] of [
      [1, 1],
      [2, 42],
      [3, 1],
      [4, 1],
      [0, 42],
    ] as const) {
      if (index === 0) {
        const calls = (await page.$$(".call")).length;
        await stableRetrieval(page, () => chooseStudy(page, index), true);
        assert.equal((await page.$$(".call")).length, calls);
        assert.equal((await page.$$("#frame option")).length, count);
        continue;
      }
      const done = page.waitForResponse(
        (r) => r.url().includes("/studies/") && r.ok(),
      );
      await stableRetrieval(page, () => chooseStudy(page, index));
      await done;
      await rendered(page);
      if (count === 42) {
        assert.equal((await page.$$("#frame option")).length, 21);
        await page.click("#whole-study");
      }
      await page.waitForFunction(
        (n) => document.querySelectorAll("#frame option").length === n,
        {},
        count,
      );
      await rendered(page);
    }
    const initial = await page.$eval("select#frame", (el) => +el.value);
    await page.click('[aria-label="Next image"]');
    assert.equal(
      await page.$eval("select#frame", (el) => el.value),
      String(initial + 1),
    );
    await page.click('[aria-label="Previous image"]');
    assert.equal(
      await page.$eval("select#frame", (el) => el.value),
      String(initial),
    );
    await page.click("#tab-retrieval");
    await page.select("#series", "0");
    await page.select("#instance", "0");
    if (!hosted) await page.select("#encoding", "1.2.840.10008.1.2.5");
    await page.click("#retrieve");
    if (!hosted)
      await page.waitForFunction(() =>
        document
          .querySelector("#encodingInfo")
          ?.textContent?.includes("1.2.840.10008.1.2.5"),
      );
    await rendered(page);
    assert.equal((await page.$$("#frame option")).length, 1);
  }
  const studies = await page.$$eval(
    "#study-list button, .study-picker > .study-label",
    (items) => items.map((i) => i.textContent),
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
    await chooseStudy(page, index);
    await retrieved;
    await rendered(page);
  }
  if (!hosted && phone) {
    await page.click(".mobile-session button");
    await page.waitForSelector("#edit-connection:enabled");
    assert.match(
      (await page.$eval(
        ".connection-steps [aria-current]",
        (e) => e.textContent,
      ))!,
      /Connected/,
    );
    await page.click("#edit-connection");
    await page.type("#client", "draft");
    await page.click("#cancel-edit");
    await page.click("#edit-connection");
    assert.equal(await page.$eval("input#client", (el) => el.value), "viewer");
    await page.click("#cancel-edit");
  }
  if (!hosted) {
    await checkReport(
      page,
      guardian ? 1 : id === "art" ? 4 : 5,
      mode === "patient" ? id : "",
    );
  }
  assert.deepEqual(errors, []);
  console.log(id, mode, "studies=" + studies.length, "image rendered");
}

async function checkPartialInventory(page: Page, origin: string) {
  const base = origin + "/s/demo";
  const res = await fetch(base + "/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: "Inventory checks",
      grant_types: ["authorization_code"],
      response_types: ["code"],
      redirect_uris: [origin + "/viewer"],
      token_endpoint_auth_method: "none",
    }),
  });
  assert.equal(res.status, 201);
  const reg = await res.json();
  const set = async (effect: string) => {
    const r = await fetch(base + "/conditions", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + reg.debug_key,
      },
      body: JSON.stringify({ search: { effect, times: 1 } }),
    });
    assert.equal(r.status, 200);
  };
  await set("incomplete");
  await page.setViewport({ width: 375, height: 840 });
  await page.goto(
    origin +
      "/client?" +
      new URLSearchParams({
        iss: base + "/fhir",
        mode: "patient",
        client_id: reg.client_id,
      }),
  );
  await ready(page, "#connect:enabled");
  await page.click("#connect");
  await ready(page, 'button[data-patient="sam-example"]');
  await page.click('button[data-patient="sam-example"]');
  await rendered(page);
  await page.waitForSelector(".coverage-alert");
  assert.match(
    await page.$eval(".coverage-alert", (el) => el.textContent!),
    /OperationOutcome/,
  );
  await page.click("#tab-context");
  assert.match(
    await page.$eval(".clinical-context", (el) => el.textContent!),
    /Persistent cough/,
  );
  await page.click("#tab-endpoints");
  await page.click(".endpoint-details details summary");
  await page.click(".endpoint-source summary");
  assert.match(
    await page.$eval(".endpoint-details", (el) => el.textContent!),
    /Bundle fullUrl/,
  );
  assert.doesNotMatch(
    await page.$eval(".endpoint-details", (el) => el.textContent!),
    /\/wado\//,
  );
  await page.click("#tab-tags");
  assert.match(
    await page.$eval("#panel-tags", (el) => el.textContent!),
    /Unsigned/,
  );
  assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  await page.click("#tab-endpoints");
  await page.click(".endpoint-details .exchange-link");
  assert.match(
    await page.$eval(".call[open] summary", (el) => el.textContent!),
    /ImagingStudy search/,
  );
  const open = async () => {
    await page.click(".workflow-checks summary");
    await page.waitForFunction(() =>
      document
        .querySelector(".report-info")
        ?.textContent?.includes("Checks complete"),
    );
  };
  const status = (title: string) =>
    page.$$eval(
      "tr[data-result]",
      (rs, t) =>
        rs
          .find((r) => r.textContent?.startsWith(t))
          ?.getAttribute("data-result"),
      title,
    );
  await open();
  assert.equal(await status("Search coverage"), "Unverified");
  await page.click(".workflow-checks summary");
  await set("unlisted");
  await page.click(".mobile-session button");
  await page.click("#search");
  await page.waitForSelector("#study[aria-disabled=false]");
  await rendered(page);
  assert.equal(await page.$(".coverage-alert"), null);
  assert.match(
    await page.$eval("#controls [role=alert]", (el) => el.textContent!),
    /differ from the FHIR instance list/,
  );
  await open();
  assert.equal(await status("Search coverage"), "Passed");
  assert.equal(await status("Declared counts"), "Review");
  assert.equal(await status("Instance inventory"), "Review");
  console.log(
    "Partial search, unlisted instance and clinical, Endpoint and pixel details passed",
  );
}

const hosted = process.argv.includes("--hosted");
const server = hosted
  ? {
      url: new URL(process.env.SITE || "https://imaging.argo.run"),
      async stop() {},
    }
  : start(0, ":memory:");
try {
  const browser = await puppeteer.launch({
    executablePath,
    headless: true,
    // The disposable Actions runner cannot start Chromium's namespace sandbox.
    args:
      !hosted &&
      process.env.GITHUB_ACTIONS === "true" &&
      process.env.RUNNER_ENVIRONMENT === "github-hosted"
        ? ["--no-sandbox"]
        : [],
  });
  try {
    if (!hosted || process.env.TEST_INVENTORY) {
      const context = await browser.createBrowserContext();
      try {
        await checkPartialInventory(await context.newPage(), server.url.origin);
      } finally {
        await context.close();
      }
    }
    await checkTheme(browser, server.url.origin);
    const patientContext = await browser.createBrowserContext();
    try {
      if (!hosted)
        await checkConnections(
          await patientContext.newPage(),
          server.url.origin,
        );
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
        const registrationContext = await browser.createBrowserContext();
        try {
          await checkDynamic(
            await registrationContext.newPage(),
            server.url.origin,
            other.url.origin,
          );
        } finally {
          await registrationContext.close();
        }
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
          await page.waitForSelector("#additional summary");
          await page.click("#additional summary");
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
            if (!run) await checkReport(page, 5);
            if (mode === "backend" && run === 1) {
              const consolePage = await browser.newPage();
              await consolePage.setViewport({ width: 360, height: 820 });
              await consolePage.goto(base + "#debug=" + reg.debug_key);
              await consolePage.waitForSelector(".workflow-checks summary");
              assert.equal(await consolePage.$(".workflow-checks[open]"), null);
              await consolePage.click(".workflow-checks summary");
              await consolePage.waitForSelector(".check-report");
              await verifyCheckLinks(consolePage, ".check-report dt");
              assert.match(
                await consolePage.$eval(".check-report", (e) => e.textContent!),
                /signed client assertion/,
              );
              await consolePage.select(".workflow-checks select", "pages");
              await consolePage.click(".workflow-checks > button");
              await consolePage.waitForSelector(".controls .active");
              assert.ok(
                await consolePage.evaluate(
                  () => document.body.scrollWidth <= innerWidth,
                ),
              );
              await consolePage.close();
            }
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
    for (const id of [
      "varied",
      "art",
      "demo",
      "unified",
      "independent",
      "mixed",
    ]) {
      for (const mode of id === "varied"
        ? ["patient"]
        : id === "mixed"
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
