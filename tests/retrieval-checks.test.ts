import { test, expect } from "bun:test";
import {
  planChecks,
  runRetrievalChecks,
  type Evidence,
  type CheckFinding,
  type Target,
} from "../ui/retrieval-checks";

const root = "https://archive.example/prefix/studies/9.22";
const other = "https://files.example/scoped/studies/9.22";
const target: Target = {
  imaging: "https://fhir.example/r4",
  patient: "https://records.example/Patient/abc",
  uid: "9.22",
  root,
  groups: [
    { uid: "9.4", address: root, instance: [{ uid: "9.8" }, { uid: "9.9" }] },
  ],
};
test("plan samples separate routes, preserves prefixes and prefers observed evidence", () => {
  const m = new Map<string, Evidence>();
  const selected = root + "/series/9.4/instances/9.9";
  m.set(selected, { status: 200, detail: "Previously retrieved", image: true });
  const plan = planChecks(
    [target, { ...target, groups: [{ ...target.groups[0], address: other }] }],
    m,
  );
  expect(plan.filter((c) => c.title === "Full study")).toHaveLength(1);
  expect(
    plan.filter((c) => c.title === "Instance").map((c) => c.address),
  ).toEqual([selected, other + "/series/9.4/instances/9.8"]);
  expect(plan.filter((c) => c.title === "Study UID search")).toHaveLength(1);
  const params = new URL(
    plan.find((c) => c.title === "Study UID search")!.address!,
  ).searchParams;
  expect(params.get("identifier")).toBe("urn:oid:9.22");
  expect(params.get("patient")).toBe(target.patient);
  expect(plan.some((c) => c.address === selected + "/metadata")).toBe(true);
});
test("series-only releases skip the study and reuse the manual series request", async () => {
  const series = other + "/series/9.4";
  const known = new Map<string, Evidence>([
    [series, { status: 200, detail: "Verified series" }],
  ]);
  const plan = planChecks(
    [{ ...target, root: undefined, groups: [{ uid: "9.4", address: other }] }],
    known,
  );
  const urls: string[] = [];
  let rows: CheckFinding[] = [];
  await runRetrievalChecks(
    plan,
    known,
    async (u) => {
      urls.push(u);
      return Response.json({
        resourceType: "Bundle",
        type: "searchset",
        entry: [],
      });
    },
    (r) => (rows = r),
  );
  expect(
    urls.every(
      (url) => url.startsWith(target.imaging) || url === series + "/metadata",
    ),
  ).toBe(true);
  expect(rows.find((c) => c.title === "Series")?.source).toBe("Reused");
  expect(rows.find((c) => c.title === "Full study")?.source).toBe("Skipped");
  expect(rows.find((c) => c.title === "Instance")?.source).toBe("Skipped");
  expect(rows.find((c) => c.title === "Study UID search")?.review).toBe(true);
});
test("observed instance supports optional checks and repeat plans send no duplicate requests", async () => {
  const instance = root + "/series/9.4/instances/9.8";
  const known = new Map<string, Evidence>([
    [instance, { image: true, status: 200, detail: "Verified instance" }],
  ]);
  const plan = planChecks([target], known);
  const sent = new Set<string>();
  let rows: CheckFinding[] = [];
  await runRetrievalChecks(
    plan,
    known,
    async (url, accept) => {
      expect(sent.has(url + accept)).toBe(false);
      sent.add(url + accept);
      if (url.endsWith("/metadata"))
        return Response.json(
          [
            {
              "0020000D": { vr: "UI", Value: ["9.22"] },
              "0020000E": { vr: "UI", Value: ["9.4"] },
              "00080018": { vr: "UI", Value: ["9.8"] },
            },
          ],
          { headers: { "content-type": "application/dicom+json" } },
        );
      if (url.endsWith("/frames/1"))
        return new Response(
          "--f\r\nContent-Type: application/octet-stream\r\n\r\nABC\r\n--f--\r\n",
          { headers: { "content-type": "multipart/related; boundary=f" } },
        );
      if (url.endsWith("/rendered"))
        return new Response("<html/>", {
          headers: { "content-type": "image/jpeg" },
        });
      if (url.includes("_lastUpdated"))
        return new Response(null, { status: 501 });
      if (url === root) return new Response(null, { status: 206 });
      return new Response(null, { status: 404 });
    },
    (r) => (rows = r),
  );
  expect(rows.find((c) => c.title === "Full study")?.review).toBe(true);
  expect(rows.find((c) => c.title === "Frame 1")?.detail).toContain("nonempty");
  expect(rows.find((c) => c.title === "Instance metadata")?.detail).toContain(
    "match",
  );
  expect(rows.find((c) => c.title === "Rendered instance")?.review).toBe(true);
  expect(rows.find((c) => c.title === "Updated since")?.problem).toBe(
    "Unsupported",
  );
  expect(rows.find((c) => c.title === "Rendered instance")?.problem).toBe(
    "Invalid response",
  );
  expect(rows.find((c) => c.title === "Study UID search")?.review).toBe(true);
  expect(
    sent.has(
      instance +
        'multipart/related; type="application/dicom"; transfer-syntax=*',
    ),
  ).toBe(false);
  await runRetrievalChecks(
    plan,
    known,
    async () => {
      throw Error("duplicate request");
    },
    (r) => (rows = r),
  );
  expect(rows.every((r) => r.source === "Reused" || r.notExercised)).toBe(true);
});

test("pagination follows opaque links and catches duplicates, loops and missing matches", async () => {
  const targets = [target, { ...target, uid: "9.23" }];
  async function check(second: string, next?: string) {
    const known = new Map<string, Evidence>();
    const plan = planChecks(targets, known).filter((c) => c.paging);
    let result: CheckFinding[] = [];
    await runRetrievalChecks(
      plan,
      known,
      async (url) => {
        const first = new URL(url).searchParams.get("_count") === "1";
        if (!first) expect(url).toBe("https://fhir.example/r4/page?opaque=abc");
        return Response.json({
          resourceType: "Bundle",
          type: "searchset",
          entry: [
            {
              resource: {
                resourceType: "ImagingStudy",
                identifier: [
                  {
                    system: "urn:dicom:uid",
                    value: "urn:oid:" + (first ? target.uid : second),
                  },
                ],
              },
            },
            {
              resource: { resourceType: "Endpoint" },
              search: { mode: "include" },
            },
          ],
          link:
            first && next
              ? [{ relation: "next", url: next === "loop" ? url : next }]
              : [],
        });
      },
      (rows) => (result = rows),
    );
    return result[0];
  }
  expect((await check("9.23", "page?opaque=abc")).requests).toBe(2);
  expect((await check("9.22", "page?opaque=abc")).review).toBe(true);
  expect((await check("9.23", "loop")).review).toBe(true);
  expect((await check("9.23")).review).toBe(true);
});

test("patient searches keep remote identity absolute and repeat local searches using equivalent spellings", () => {
  const queries = (t: Target) =>
    planChecks([t], new Map()).filter(
      (c) => c.accept === "application/fhir+json" && c.address,
    );
  const remote = queries(target);
  expect(
    remote.every(
      (c) => new URL(c.address!).searchParams.get("patient") === target.patient,
    ),
  ).toBe(true);
  const local = queries({ ...target, patient: "abc" });
  const refs = local
    .filter((c) => new URL(c.address!).searchParams.has("identifier"))
    .map((c) => new URL(c.address!).searchParams.get("patient"));
  expect(new Set(refs)).toEqual(
    new Set(["abc", "Patient/abc", target.imaging + "/Patient/abc"]),
  );
  const bare = remote.find(
    (c) => c.title === "Patient search without _include",
  )!;
  expect(new URL(bare.address!).searchParams.has("_include")).toBe(false);
  const study = {
    resourceType: "ImagingStudy",
    identifier: [{ system: "urn:dicom:uid", value: "urn:oid:" + target.uid }],
    subject: { reference: target.patient },
    series: [{ endpoint: [{ reference: "urn:uuid:ep" }] }],
  };
  const inspect = (entries: object[]) =>
    bare.inspect!(
      new TextEncoder().encode(
        JSON.stringify({
          resourceType: "Bundle",
          type: "searchset",
          entry: [{ resource: study }, ...entries],
        }),
      ),
      "application/fhir+json",
    );
  expect(inspect([]).review).toBe(true);
  expect(
    inspect([
      { fullUrl: "urn:uuid:ep", resource: { resourceType: "Endpoint" } },
    ]).review,
  ).toBeFalsy();
});

test("incomplete OperationOutcome is inconclusive for follow-up searches", async () => {
  const checks = planChecks([target], new Map()).filter(
    (c) => c.title === "Study UID search" || c.title === "Updated since",
  );
  let rows: CheckFinding[] = [];
  await runRetrievalChecks(
    checks,
    new Map(),
    async () =>
      Response.json({
        resourceType: "Bundle",
        type: "searchset",
        entry: [
          {
            search: { mode: "outcome" },
            resource: {
              resourceType: "OperationOutcome",
              issue: [{ code: "incomplete", severity: "warning" }],
            },
          },
        ],
      }),
    (r) => (rows = r),
  );
  expect(rows).toHaveLength(2);
  for (const r of rows) {
    expect(r.inconclusive).toBeTrue();
    expect(r.detail).toContain("OperationOutcome");
  }
});

test("multi-endpoint imaging discovery, independent Patient, and 1:N accession search checks", async () => {
  const clinical = "https://ehr.example/fhir";
  const ris = "https://ris.example/fhir";
  const risTarget = {
    imaging: ris,
    patient: "ris-987",
    uid: "2.25.100",
    accession: "SYNSAM2024",
    accessionSystem: "https://imaging.argo.run/accession",
    groups: [
      {
        uid: "2.25.101",
        address: "https://wado.example/studies/2.25.100",
        instance: [{ uid: "2.25.102" }],
      },
    ],
  };
  const plan = planChecks([risTarget], new Map(), new Date(), {
    iss: clinical,
    endpoints: [
      {
        imaging: ris,
        patientBase: ris,
        patient: "ris-987",
        scope: "patient/ImagingStudy.rs patient/Patient.rs",
      },
    ],
    clinicalPatient: {
      mrnSystem: "https://imaging.argo.run/mrn",
      mrn: "SEXAMPLE01",
      birthDate: "1985-01-01",
      gender: "other",
    },
  }).filter((c) =>
    [
      "Imaging discovery",
      "Independent Patient read",
      "Independent Patient identifier search",
      "Accession number search",
    ].includes(c.title),
  );
  expect(plan.map((c) => c.title).sort()).toEqual([
    "Accession number search",
    "Imaging discovery",
    "Independent Patient identifier search",
    "Independent Patient read",
  ]);
  const risPatient = {
    resourceType: "Patient",
    id: "ris-987",
    identifier: [
      { system: "https://imaging.argo.run/mrn", value: "SEXAMPLE01" },
    ],
    birthDate: "1985-01-01",
    gender: "other",
  };
  let rows: CheckFinding[] = [];
  await runRetrievalChecks(
    plan,
    new Map(),
    async (address) => {
      if (address.endsWith("/.well-known/smart-configuration"))
        return Response.json({
          capabilities: ["smart-imaging-access"],
          patient_reference_base: ris,
          associated_endpoints: [{ url: clinical }],
        });
      if (address === ris + "/Patient/ris-987")
        return Response.json(risPatient);
      if (address.startsWith(ris + "/Patient?"))
        return Response.json({
          resourceType: "Bundle",
          type: "searchset",
          total: 1,
          entry: [{ resource: risPatient }],
        });
      // 1:N shared accession returns 2 studies sharing SYNSAM2024
      return Response.json({
        resourceType: "Bundle",
        type: "searchset",
        total: 2,
        entry: [
          {
            resource: {
              resourceType: "ImagingStudy",
              subject: { reference: "Patient/ris-987" },
              identifier: [
                { system: "urn:dicom:uid", value: "urn:oid:2.25.100" },
                {
                  system: "https://imaging.argo.run/accession",
                  value: "SYNSAM2024",
                },
              ],
            },
          },
          {
            resource: {
              resourceType: "ImagingStudy",
              subject: { reference: ris + "/Patient/ris-987" },
              identifier: [
                { system: "urn:dicom:uid", value: "urn:oid:2.25.200" },
                {
                  system: "https://imaging.argo.run/accession",
                  value: "SYNSAM2024",
                },
              ],
            },
          },
        ],
      });
    },
    (r) => (rows = r),
  );
  expect(rows).toHaveLength(4);
  for (const r of rows) expect(r.review).toBeFalsy();
  expect(
    rows.find((r) => r.title === "Accession number search")?.detail,
  ).toContain("2 matching studies sharing");
});
