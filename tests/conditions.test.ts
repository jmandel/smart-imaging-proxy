import { appFindings } from "../src/checks";
import { compareInventory } from "../ui/retrieval-checks";
import { test, expect, beforeEach, afterEach } from "bun:test";
import { generateKeyPair, exportJWK, SignJWT } from "jose";
import { start } from "../src/server";
import { assertionType } from "../src/introspection";
import { multipart } from "../ui/viewer-dicom";

let server: ReturnType<typeof start>, base: string, search: string;
beforeEach(() => {
  server = start(0, ":memory:");
  base = server.url.origin + "/s/demo";
  search =
    base +
    "/imaging/fhir/ImagingStudy?" +
    new URLSearchParams({
      patient: base + "/fhir/Patient/sam-example",
      _include: "ImagingStudy:endpoint",
    });
});
afterEach(async () => {
  await server.stop();
});

async function client() {
  const { privateKey, publicKey } = await generateKeyPair("ES256");
  const registration = await fetch(base + "/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      grant_types: ["client_credentials"],
      token_endpoint_auth_method: "private_key_jwt",
      jwks: {
        keys: [{ ...(await exportJWK(publicKey)), kid: "test", alg: "ES256" }],
      },
    }),
  });
  expect(registration.status).toBe(201);
  const { client_id, debug_key } = await registration.json();
  const assertion = await new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: "test" })
    .setIssuer(client_id)
    .setSubject(client_id)
    .setAudience(base + "/token")
    .setExpirationTime("2m")
    .setJti(crypto.randomUUID())
    .sign(privateKey);
  const response = await fetch(base + "/token", {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id,
      client_assertion_type: assertionType,
      client_assertion: assertion,
      scope: "system/ImagingStudy.rs",
    }),
  });
  expect(response.status).toBe(200);
  const { access_token } = await response.json();
  return {
    async report(query: string) {
      const r = await fetch(base + "/diagnostics?" + query, {
        headers: { authorization: "Bearer " + debug_key },
      });
      return { status: r.status, ...(await r.json()) };
    },
    async events() {
      const result = await fetch(base + "/diagnostics", {
        headers: { authorization: "Bearer " + debug_key },
      });
      return (await result.json()).events;
    },
    get: (url = search) =>
      fetch(url, { headers: { authorization: "Bearer " + access_token } }),
    async set(conditions?: object) {
      const r = await fetch(base + "/conditions", {
        method: conditions ? "PUT" : "DELETE",
        headers: {
          authorization: "Bearer " + debug_key,
          "Content-Type": "application/json",
        },
        body: conditions ? JSON.stringify(conditions) : undefined,
      });
      expect(r.status).toBe(200);
    },
  };
}

const marker = (r: Response) => r.headers.get("X-Test-Condition");
function path(bundle: any) {
  const [study, endpoint] = bundle.entry;
  expect(study.resource.endpoint[0].reference).toBe(endpoint.fullUrl);
  return (
    endpoint.resource.address +
    "/studies/" +
    study.resource.identifier[0].value.slice(8)
  );
}
async function files(response: Response) {
  return multipart(
    new Uint8Array(await response.arrayBuffer()),
    response.headers.get("Content-Type")!,
  ).map((part) => part.bytes);
}

test("search conditions isolate clients, respect authorization and reset", async () => {
  const a = await client(),
    b = await client();
  await a.set({ search: { effect: "503", times: 1 } });
  expect((await b.get()).status).toBe(200);
  expect(
    (await a.get(search.replace("sam-example", "robin-example"))).status,
  ).toBe(403);
  const failed = await a.get();
  expect(failed.status).toBe(503);
  expect(marker(failed)).toBe("search.503");
  expect(failed.headers.get("Retry-After")).toBe("3");
  expect((await (await a.get()).json()).total).toBe(4);
  await a.set({ search: { effect: "empty" } });
  for (let i = 0; i < 2; i++) {
    const result = await a.get();
    expect(marker(result)).toBe("search.empty");
    expect(await result.json()).toMatchObject({ total: 0, entry: [] });
  }
  await a.set();
  expect((await (await a.get()).json()).total).toBe(4);
});

test("one-shot paging keeps matching studies paired with their Endpoint and binds filters and grant", async () => {
  const a = await client(),
    b = await client();
  const all = await (await a.get()).json();
  const ids = [2, 4].map((i) => all.entry[i].resource.identifier[0].value);
  const query = search + "&identifier=" + ids.join(",");
  await a.set({ search: { effect: "page", times: 1 } });
  const first = await a.get(query);
  expect(marker(first)).toBe("search.page");
  const page = await first.json();
  expect(page.total).toBe(2);
  expect(page.entry).toHaveLength(2);
  expect(path(page)).toEndWith(ids[0].slice(8));
  const next = page.link.find((l: any) => l.relation === "next").url;
  expect(new URL(next).searchParams.get("identifier")).toBe(ids.join(","));
  expect((await b.get(next)).status).toBe(403);
  expect((await a.get(next + "&identifier=changed")).status).toBe(403);
  const last = await (await a.get(next)).json();
  expect(last.entry).toHaveLength(2);
  expect(last.link).toHaveLength(1);
  expect(path(last)).toEndWith(ids[1].slice(8));
  expect((await (await a.get(query)).json()).entry).toHaveLength(4);
});

test("retrieval conditions require a valid study context and preserve complete multipart objects", async () => {
  const a = await client();
  const url = path(await (await a.get()).json());
  await a.set({ retrieval: { effect: "partial", times: 1 } });
  const denied = await a.get(url.replace(/wado\/[^/]+/, "wado/wrong"));
  expect(denied.status).toBe(403);
  expect(marker(denied)).toBeNull();
  const result = await a.get(url);
  expect(result.status).toBe(206);
  expect(marker(result)).toBe("retrieval.partial");
  const partial = await files(result);
  const all = await files(await a.get(url));
  expect(partial.length).toBeGreaterThan(0);
  expect(partial.length).toBeLessThan(all.length);
  expect(partial).toEqual(all.slice(0, partial.length));
  for (const [effect, status] of [
    ["expired", 403],
    ["406", 406],
    ["503", 503],
  ] as const) {
    await a.set({ retrieval: { effect, times: 1 } });
    const response = await a.get(url);
    expect(marker(response)).toBe("retrieval." + effect);
    expect(response.status).toBe(status);
    if (status === 503) expect(response.headers.get("Retry-After")).toBe("3");
    expect((await a.get(url)).status).toBe(200);
  }
});

test("delays are stage-specific and keep the original response", async () => {
  const a = await client();
  const url = path(await (await a.get()).json());
  await a.set({
    search: { effect: "delay", times: 1 },
    retrieval: { effect: "delay", times: 1 },
  });
  await Promise.all(
    [search, url].map(async (target) => {
      const start = performance.now();
      const response = await a.get(target);
      expect(performance.now() - start).toBeGreaterThanOrEqual(1950);
      expect(marker(response)).toBe(
        target === search ? "search.delay" : "retrieval.delay",
      );
      expect(response.status).toBe(200);
    }),
  );
});

test("app report explains failed binding, paging, recovery and partial data without query values", async () => {
  const a = await client();
  expect(
    (await a.get(search.split("?")[0] + "?patient=private-example")).status,
  ).toBe(403);
  await a.set({ search: { effect: "503", times: 1 } });
  await a.get();
  await a.set({ search: { effect: "page", times: 1 } });
  let page = await (await a.get()).json();
  const url = path(page);
  while (page.link.some((l: any) => l.relation === "next"))
    page = await (
      await a.get(page.link.find((l: any) => l.relation === "next").url)
    ).json();
  await a.set({ retrieval: { effect: "partial", times: 1 } });
  expect((await a.get(url)).status).toBe(206);
  const events = await a.events();
  expect(JSON.stringify(events)).not.toMatch(
    /private-example|sam-example|_cursor/,
  );
  const findings = appFindings(events, "demo", "pages");
  const report = JSON.stringify(findings);
  expect(report).toContain("full clinical Patient URL");
  expect(report).toContain("Local patient reference");
  expect(report).toContain("last page");
  expect(report).toContain("signed client assertion");
  expect(report).toContain("A later request");
  expect(report).toContain("After partial data");
  expect(report).not.toContain("simulation observed");
});
test("sample verification detects mismatched DICOM identifiers", async () => {
  const a = await client();
  const bundle = await (await a.get()).json();
  const series = bundle.entry[0].resource.series[0],
    instance = series.instance[0];
  const url = path(bundle);
  const uid = url.split("/").at(-1)!;
  const r = await a.get(
    url + "/series/" + series.uid + "/instances/" + instance.uid,
  );
  const bytes = new Uint8Array(await r.arrayBuffer()),
    type = r.headers.get("Content-Type")!;
  const parts = multipart(bytes, type);
  const expected = [{ uid: series.uid, instance: [instance] }];
  expect(compareInventory(bytes, type, uid, expected).review).toBe(false);
  expect(
    compareInventory(bytes, type, uid, [{ ...series, instance: [instance] }])
      .metrics,
  ).toMatchObject({
    seriesNumbers: 1,
    badSeriesNumbers: 0,
    instanceNumbers: 1,
    badInstanceNumbers: 0,
    badModalities: 0,
  });
  expect(
    compareInventory(bytes, type, uid, [
      {
        ...series,
        number: 999,
        modality: { code: "wrong" },
        instance: [{ ...instance, number: 999 }],
      },
    ]).metrics,
  ).toMatchObject({
    badSeriesNumbers: 1,
    badInstanceNumbers: 1,
    badModalities: 1,
  });
  expect(compareInventory(bytes, type, "wrong", expected).detail).toContain(
    "Study Instance",
  );
  expect(
    compareInventory(bytes, type, uid, [{ uid: "wrong", instance: [instance] }])
      .detail,
  ).toContain("1 unexpected");
  expect(
    compareInventory(bytes, type, uid, [
      { uid: series.uid, instance: [{ uid: "wrong" }] },
    ]).detail,
  ).toContain("1 missing");
  expect(
    compareInventory(bytes, type, uid, expected, [...parts, ...parts]).detail,
  ).toContain("1 duplicate");
  expect(
    compareInventory(bytes, type, uid, expected, [
      { ...parts[0], type: "application/dicom" },
    ]).detail,
  ).toContain("transfer-syntax");
  expect(
    compareInventory(bytes, type, uid, [
      {
        uid: series.uid,
        instance: [{ uid: instance.uid, sopClass: { code: "wrong" } }],
      },
    ]).detail,
  ).toContain("SOP class");
});

test("text report only covers the requesting registration and chosen grant", async () => {
  const a = await client(),
    b = await client();
  await a.get();
  const { grantId, report } = await a.report("report=normal");
  expect(grantId).toBeTruthy();
  expect(report).toContain("4 matching studies");
  expect(report).not.toContain("sam-example");
  expect(
    (await b.report("report=normal&grantId=" + grantId)).grantId,
  ).toBeNull();
  expect((await a.report("report=unknown")).status).toBe(400);
});

test("ordinary _count pages keep Endpoint includes, totals, filters and access", async () => {
  const a = await client(),
    b = await client();
  for (const count of [1, 2, 3, 10]) {
    const ids = new Set<string>();
    let url = search + "&_count=" + count;
    let pages = 0;
    do {
      const response = await a.get(url);
      expect(response.status).toBe(200);
      expect(marker(response)).toBeNull();
      const bundle = await response.json();
      expect(bundle.total).toBe(4);
      const matches = bundle.entry.filter(
        (e: any) => e.search.mode === "match",
      );
      expect(matches).toHaveLength(Math.min(count, 4 - ids.size));
      expect(bundle.entry).toHaveLength(2 * matches.length);
      for (const { resource } of matches) {
        expect(ids.has(resource.id)).toBe(false);
        ids.add(resource.id);
        expect(
          bundle.entry.some(
            (e: any) => e.fullUrl === resource.endpoint[0].reference,
          ),
        ).toBe(true);
      }
      url = bundle.link.find((l: any) => l.relation === "next")?.url;
      if (url) {
        expect((await b.get(url)).status).toBe(403);
        expect(
          (await a.get(url.replace("_count=" + count, "_count=9"))).status,
        ).toBe(403);
      }
      pages++;
    } while (url && pages < 6);
    expect(ids.size).toBe(4);
    expect(pages).toBe(Math.ceil(4 / count));
  }
  expect(await (await a.get(search + "&_count=0")).json()).toMatchObject({
    total: 4,
    entry: [],
  });
  for (const suffix of ["-1", "abc", "1&_count=1"])
    expect((await a.get(search + "&_count=" + suffix)).status).toBe(400);
});

test("app report uses observed successful retrieval levels and ordinary continuations", () => {
  const events = [
    {
      path: "/fhir/ImagingStudy",
      checks: ["Endpoint include requested", "Next page available"],
    },
    { path: "/fhir/ImagingStudy", checks: ["Followed next link"] },
    { path: "/wado/{id}/studies/{id}/series/{id}/metadata", status: 406 },
    { path: "/wado/{id}/studies/{id}/series/{id}/instances/{id}" },
  ].map((e, i) => ({ status: 200, requestId: String(i), method: "GET", ...e }));
  const rows = appFindings(events, "demo", "normal");
  expect(rows.find((r) => r.title === "Pagination")?.detail).toContain(
    "last page",
  );
  expect(
    rows.find((r) => r.title === "Successful retrievals")?.detail,
  ).toStartWith("Instance.");
  expect(
    rows.find((r) => r.title === "Optional retrieval fallback")?.detail,
  ).toContain("succeeded");
});

test("incomplete searches are explicit and unlisted instances are confined to one response", async () => {
  const a = await client(),
    b = await client();
  await a.set({ search: { effect: "incomplete", times: 1 } });
  const r = await a.get();
  expect(marker(r)).toBe("search.incomplete");
  const partial = await r.json();
  expect(partial.total).toBeUndefined();
  expect(partial.entry).toHaveLength(3);
  expect(partial.entry[2]).toMatchObject({
    search: { mode: "outcome" },
    resource: {
      resourceType: "OperationOutcome",
      issue: [{ code: "incomplete" }],
    },
  });
  expect((await a.get(path(partial))).status).toBe(200);
  expect((await (await a.get()).json()).total).toBe(4);
  await a.set({ search: { effect: "unlisted", times: 1 } });
  const response = await a.get();
  expect(marker(response)).toBe("search.unlisted");
  const result = await response.json();
  const study = result.entry[0].resource;
  const first = study.series[0];
  expect(first.instance.length).toBe(first.numberOfInstances - 1);
  const download = await a.get(path(result));
  const checked = compareInventory(
    await download.bytes(),
    download.headers.get("content-type")!,
    study.identifier[0].value.slice(8),
    study.series,
  );
  expect(checked.metrics?.extra).toBe(1);
  for (const app of [a, b]) {
    const clean = await (await app.get()).json();
    expect(clean.entry[0].resource.series[0].instance).toHaveLength(
      first.numberOfInstances,
    );
  }
});
