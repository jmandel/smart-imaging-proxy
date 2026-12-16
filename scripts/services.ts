import assert from "node:assert/strict";
import type { Browser } from "puppeteer-core";
import { roles, modeFor } from "../ui/home";

export async function checkServices(browser: Browser, origin: string) {
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  let published: any;
  const mock = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      if (
        new URL(req.url).pathname !==
        "/ehr/fhir/.well-known/smart-configuration"
      )
        return new Response("", { status: 404 });
      return Response.json(published, {
        headers: { "Access-Control-Allow-Origin": origin },
      });
    },
  });
  try {
    for (let mask = 0; mask < 16; mask++) {
      const selected = roles.filter((_, i) => mask & (1 << i));
      const [auth, ehr, imaging, archive] = roles.map((r) =>
        selected.includes(r),
      );
      const mode = modeFor(selected);
      await page.setViewport({ width: mask % 2 ? 360 : 1280, height: 900 });
      await page.goto(origin + "/setup?services=" + selected.join(","));
      await page.waitForSelector(".picker");
      assert.equal(
        await page.evaluate(() => document.body.scrollWidth <= innerWidth),
        true,
      );
      const routes = await page.$$eval(".route-row", (rows) =>
        rows.map((r) => r.getAttribute("aria-label")!),
      );
      assert.deepEqual(
        routes.map((r) => r.includes("→ your ") && !r.includes("gateway")),
        [ehr, auth, imaging, imaging],
      );
      assert.equal(routes[3].includes("gateway"), archive && !imaging);
      const archiveButton = ".role-options button:last-child";
      const imagingButton = ".role-options button:nth-child(3)";
      const archiveState = () =>
        page.$eval(archiveButton, (el) => [
          el.getAttribute("aria-pressed"),
          (el as HTMLButtonElement).disabled,
        ]);
      assert.deepEqual(await archiveState(), [
        String(imaging || archive),
        imaging,
      ]);
      if (imaging) {
        await page.click(imagingButton);
        assert.deepEqual(await archiveState(), [String(archive), false]);
        await page.click(imagingButton);
        assert.deepEqual(await archiveState(), ["true", true]);
      }
      if (!mode || mode === "client") {
        assert.equal(
          await page.$eval(
            ".owners a",
            (a) => a.getAttribute("href")?.split("?")[0],
          ),
          mode ? "/client" : "/s/demo",
        );
        continue;
      }
      if (auth)
        await page.type("input[name=issuer]", "https://as.example/tenant");
      if (ehr)
        await page.type(
          "input[name=clinicalBase]",
          mock.url.origin + "/ehr/fhir",
        );
      const unified = ehr && imaging && archive;
      if (unified) {
        await page.click(".setup-form section input[type=checkbox]");
        assert.equal((await page.$$(".route-row.shared")).length, 2);
      } else if (imaging)
        await page.type(
          "input[name=imagingBase]",
          "https://imaging.example/fhir",
        );
      if (archive && !imaging) {
        await page.type(
          "input[name=archiveBase]",
          "https://archive.example/wado",
        );
        await page.select(
          ".setup-form section:not([hidden]) select:has(option[value=sample])",
          "sample",
        );
        await page.waitForFunction(
          () =>
            !!document.querySelector<HTMLInputElement>("input[name=study]")
              ?.value,
        );
      }
      const preview = ehr
        ? await page.$eval(".discovery-preview pre", (el) => el.textContent!)
        : "";
      if (ehr) {
        await page.click(".discovery-preview summary");
        assert.ok(
          await page.evaluate(() => document.body.scrollWidth <= innerWidth),
        );
      }
      await page.click("button[type=submit]");
      await page.waitForSelector(".handoff");
      const management = new URL(page.url());
      const key = new URLSearchParams(management.hash.slice(1)).get("key")!;
      const endpoint =
        origin + "/api/sandboxes/" + management.searchParams.get("id");
      const headers = { Authorization: "Bearer " + key };
      const d = await (await fetch(endpoint, { headers })).json();
      if (ehr)
        assert.deepEqual(
          JSON.parse(preview.replaceAll(origin + "/s/{sandbox-id}", d.base)),
          d.discovery.clinical,
        );
      assert.equal(d.mode, mode);
      assert.equal(d.enabled, !(auth || (archive && !imaging)));
      assert.equal(
        d.pendingOrigins.length,
        Number(auth) + Number(archive && !imaging),
      );
      assert.equal(!!d.archiveBase, archive && !imaging);
      assert.equal(!!d.clinicalBase, ehr);
      assert.equal(!!d.imagingBase, imaging);
      assert.equal(
        d.discovery.clinical.issuer,
        auth ? "https://as.example/tenant" : d.base,
      );
      assert.equal(
        d.discovery.clinical.token_endpoint,
        d.discovery.clinical.issuer + "/token",
      );
      assert.equal(
        d.discovery.clinical.capabilities.includes("smart-imaging-access"),
        unified,
      );
      if (!unified)
        assert.equal(
          d.discovery.clinical.associated_endpoints[0].url,
          d.setup.imagingBase,
        );
      assert.equal(
        d.discovery.imaging.patient_reference_base,
        d.setup.clinicalBase,
      );
      assert.equal(
        (await page.$$(".publish")).length,
        Number(ehr) + Number(imaging && !unified),
      );
      if (ehr) {
        const data = await page.$eval(".publish details code", (el) =>
          JSON.parse(el.textContent!),
        );
        assert.deepEqual(data, d.discovery.clinical);
        const verify = async (expected: string) => {
          await page.click(".publish button:not(.copy button)");
          await page.waitForFunction(
            (t) =>
              document
                .querySelector(".publish [role=status]")
                ?.textContent?.includes(t),
            {},
            expected,
          );
        };
        published = { ...data, issuer: "https://wrong.example" };
        await verify("Check these values");
        published = data;
        await verify("match this setup");
      }
      assert.equal(
        (await fetch(d.base + "/info")).status,
        d.enabled ? 200 : 404,
      );
      assert.equal(
        await page.evaluate(() => document.body.scrollWidth <= innerWidth),
        true,
      );
      if (!d.enabled)
        assert.equal(
          (
            await fetch(endpoint, {
              method: "PUT",
              headers: { ...headers, "Content-Type": "application/json" },
              body: JSON.stringify({ enabled: true, allowDraft: true }),
            })
          ).status,
          400,
        );
      assert.equal(
        (await fetch(endpoint, { method: "DELETE", headers })).status,
        204,
      );
    }
  } finally {
    await mock.stop(true);
  }
  assert.deepEqual(errors, []);
  await page.close();
  console.log(
    "All 16 role selections passed, including draft isolation and combined FHIR discovery",
  );
}
