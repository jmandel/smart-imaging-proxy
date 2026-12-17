import { searchCoverage } from "../ui/payload-checks";
import { test, expect } from "bun:test";
import {
  discoveryChecks,
  fhirChecks,
  grantChecks,
  row,
} from "../ui/payload-checks";
import { plainText, loadReport, shareURL } from "../ui/report-data";

test("the report explains FHIR payload issues without copying the payload", () => {
  const base = "https://clinical.example/fhir";
  const patient = base + "/Patient/secret-patient";
  const study = {
    resourceType: "ImagingStudy",
    status: "available",
    modality: [{ code: "MR" }],
    identifier: [{ system: "urn:dicom:uid", value: "urn:oid:1.22" }],
    subject: { reference: "Patient/secret-patient" },
    numberOfSeries: 1,
    series: [
      {
        uid: "1.22.4",
        modality: { code: "MR" },
        instance: [
          {
            uid: "1.22.5",
            sopClass: { system: "urn:ietf:rfc:3986", code: "urn:oid:1.2.3" },
          },
        ],
      },
    ],
    endpoint: [{ reference: "urn:uuid:ep" }],
  };
  const ep = {
    resourceType: "Endpoint",
    connectionType: { code: "dicom-wado-rs" },
    address: "https://images.example/private-path",
    status: "active",
    payloadType: [{}],
  };
  const report = () =>
    fhirChecks(
      {
        resourceType: "Bundle",
        type: "searchset",
        entry: [{ resource: study }, { fullUrl: "urn:uuid:ep", resource: ep }],
      },
      "application/fhir+json",
      patient,
      1,
      1,
      base,
    );
  expect(report().filter((r) => r.result === "Review")).toHaveLength(0);
  study.subject.reference = "Patient/different-patient";
  study.series[0].instance.push(study.series[0].instance[0]);
  study.numberOfSeries = 2;
  study.identifier[0].value = "urn:oid:1.01.9";
  ep.status = "off";
  const result = report();
  expect(
    result.filter((r) => r.result === "Review").map((r) => r.title),
  ).toEqual([
    "Patient references",
    "Study UID encoding",
    "SOP identifiers",
    "Declared counts",
    "Endpoint resolution",
  ]);
  expect(JSON.stringify(result)).not.toMatch(
    /private-path|secret-patient|different-patient|1\.22\.5/,
  );
  expect(
    fhirChecks(
      { resourceType: "OperationOutcome" },
      "text/plain",
      patient,
      1,
      1,
      base,
    )[0].result,
  ).toBe("Review");
});
test("SMART checks distinguish backend, unavailable evidence, and malformed grants", () => {
  const rows = discoveryChecks(
    {
      token_endpoint: "https://issuer.example/token",
      capabilities: ["smart-imaging-access"],
      associated_endpoints: [{ url: "nope" }],
    },
    true,
    true,
  );
  expect(rows.find((r) => r.title === "PKCE S256")?.result).toBe(
    "Not applicable",
  );
  expect(rows.find((r) => r.title === "Client authentication")?.result).toBe(
    "Unverified",
  );
  expect(rows.find((r) => r.title === "Endpoint declarations")?.result).toBe(
    "Review",
  );
  const grant = grantChecks(
    { token_type: "bad", access_token: "example-only", expires_in: -1 },
    Response.json({}),
  );
  expect(grant.every((r) => r.result === "Review")).toBe(true);
  expect(JSON.stringify(grant)).not.toContain("example-only");
});
test("compressed snapshot round trips display fields only", async () => {
  const report = {
    server: "clinical.example",
    at: new Date().toISOString(),
    mode: "Public app",
    rows: [
      {
        ...row("FHIR", "Counts", "Review", "2 missing · check counts"),
        requestId: "rq_private",
      },
    ],
  };
  const url = await shareURL(report, "https://test.example");
  expect(new URL(url).pathname).toBe("/report");
  const result = await loadReport(new URL(url).hash);
  expect(plainText(result)).toBe(plainText(report));
  expect(JSON.stringify(result)).not.toContain("rq_private");
  await expect(loadReport("#oops")).rejects.toThrow();
});

test("metadata-only and withdrawn studies need no inventory, and withdrawn links are flagged", () => {
  const base = "https://example.org/fhir";
  const study = {
    resourceType: "ImagingStudy",
    subject: { reference: "Patient/1" },
    identifier: [{ system: "urn:dicom:uid", value: "urn:oid:1.2" }],
    modality: [{ code: "CT" }],
    status: "available",
    numberOfInstances: 10,
    series: [{ uid: "1.2.3", modality: { code: "CT" } }],
  };
  const endpoint = {
    id: "images",
    resourceType: "Endpoint",
    status: "active",
    connectionType: { code: "dicom-wado-rs" },
    address: "https://archive.example/wado",
    payloadType: [{}],
  };
  const check = (fields: object) =>
    fhirChecks(
      {
        resourceType: "Bundle",
        type: "searchset",
        entry: [{ resource: { ...study, ...fields } }],
      },
      "application/fhir+json",
      base + "/Patient/1",
      1,
      1,
      base,
    );
  expect(check({}).filter((r) => r.result === "Review")).toHaveLength(0);
  expect(check({}).find((r) => r.title === "Metadata only")?.result).toBe(
    "Not exercised",
  );
  const withdrawn = { status: "entered-in-error" };
  expect(
    check(withdrawn).find((r) => r.title === "Entered-in-error studies")
      ?.result,
  ).toBe("Passed");
  expect(
    check({
      ...withdrawn,
      contained: [endpoint],
      series: [{ endpoint: [{ reference: "#images" }] }],
    }).find((r) => r.title === "Entered-in-error studies")?.result,
  ).toBe("Review");
  expect(
    check({ modality: [] }).find((r) => r.title === "Study modality")?.result,
  ).toBe("Review");
  expect(
    check({ contained: [endpoint], endpoint: [{ reference: "#images" }] }).find(
      (r) => r.title === "Series inventory",
    )?.result,
  ).toBe("Review");
});
test("discovery validates the active grant and advertised backend configuration", () => {
  const rows = discoveryChecks(
    {
      grant_types_supported: ["client_credentials"],
      token_endpoint_auth_methods_supported: ["private_key_jwt"],
      token_endpoint_auth_signing_alg_values_supported: ["RS384"],
    },
    false,
    true,
    "ES384",
  );
  for (const title of [
    "Grant type",
    "Backend imaging scope",
    "Selected signing algorithm",
  ])
    expect(rows.find((r) => r.title === title)?.result).toBe("Review");
  expect(
    rows.find((r) => r.title === "Backend client authentication")?.result,
  ).toBe("Passed");
});

test("inventory coverage respects limited grants, estimates and incomplete pages", () => {
  const check = (overrides: Partial<Parameters<typeof searchCoverage>[0]>) =>
    searchCoverage(
      { count: 1, totals: [1], reported: false, repeated: false, ...overrides },
      1,
    ).result;
  expect(check({})).toBe("Passed");
  expect(check({ totals: [] })).toBe("Passed");
  expect(check({ totals: [4] })).toBe("Unverified");
  expect(check({ reported: true })).toBe("Unverified");
  expect(check({ continuation: "cycle" })).toBe("Review");
  expect(check({ repeated: true })).toBe("Review");
});
