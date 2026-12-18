import { afterEach, expect, test } from "bun:test";
import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import { parseDicom } from "dicom-parser";
import { SignJWT } from "jose";
import {
  buildDatasetPackage,
  buildZip,
  DATASET_NAME,
} from "../src/dataset-export";
import { exportCatalog } from "../src/imaging";
import {
  ACCESSION_LOCAL_NAMESPACE,
  ACCESSION_SYSTEM,
  MRN_LOCAL_NAMESPACE,
  MRN_SYSTEM,
  TIMEZONE_OFFSET,
} from "../src/patients";
import { start } from "../src/server";

const servers: ReturnType<typeof start>[] = [];
function local() {
  const server = start(0, ":memory:");
  servers.push(server);
  return server.url.origin;
}
afterEach(async () => {
  for (const server of servers.splice(0)) await server.stop();
});

async function login(
  base: string,
  patient = "sam-example",
  scope = "openid fhirUser launch/patient patient/ImagingStudy.rs patient/Patient.rs patient/DiagnosticReport.rs",
) {
  const redirect_uri = new URL("/viewer", base).href;
  const reg = await (
    await fetch(base + "/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "Dataset test app",
        grant_types: ["authorization_code"],
        token_endpoint_auth_method: "none",
        redirect_uris: [redirect_uri],
      }),
    })
  ).json();
  const code_verifier = randomBytes(32).toString("base64url");
  const params = new URLSearchParams({
    redirect_uri,
    client_id: reg.client_id,
    aud: base + "/fhir",
    state: "dataset-test",
    response_type: "code",
    scope,
    code_challenge: createHash("sha256")
      .update(code_verifier)
      .digest("base64url"),
    code_challenge_method: "S256",
  });
  const picker = await (
    await fetch(base + "/authorize?" + params, {
      headers: { Accept: "application/json" },
    })
  ).json();
  const auth = await fetch(base + "/authorize", {
    method: "POST",
    body: new URLSearchParams({ request: picker.request, patient }),
    redirect: "manual",
  });
  const code = new URL(auth.headers.get("location")!).searchParams.get("code")!;
  const grant = await (
    await fetch(base + "/token", {
      method: "POST",
      body: new URLSearchParams({
        client_id: reg.client_id,
        redirect_uri,
        code,
        code_verifier,
        grant_type: "authorization_code",
      }),
    })
  ).json();
  return grant;
}

async function backendToken(base: string, scope: string) {
  const { publicKey, privateKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const pub = {
    ...publicKey.export({ format: "jwk" }),
    kid: "k1",
    alg: "ES256",
  };
  const reg = await (
    await fetch(base + "/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "Backend dataset test",
        grant_types: ["client_credentials"],
        token_endpoint_auth_method: "private_key_jwt",
        jwks: { keys: [pub] },
      }),
    })
  ).json();
  const assertion = await new SignJWT({ jti: randomBytes(16).toString("hex") })
    .setProtectedHeader({ alg: "ES256", kid: "k1" })
    .setIssuer(reg.client_id)
    .setSubject(reg.client_id)
    .setAudience(base + "/token")
    .setExpirationTime("2m")
    .sign(privateKey);
  const res = await fetch(base + "/token", {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: reg.client_id,
      client_assertion_type:
        "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
      client_assertion: assertion,
      scope,
    }),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as { access_token: string; scope: string };
}

test("DICOM fixtures carry matching issuers, timezone, 12-bit metadata and CT coronal/spacing tags", () => {
  const { samReleased, samWithheld, artReleased } = exportCatalog();
  const [ct] = samReleased;

  for (const study of [...samReleased, ...samWithheld]) {
    for (const group of study.series) {
      for (const inst of group.instance) {
        const ds = parseDicom(study.bytes.get(inst.uid)!);
        expect(ds.string("x00100020")).toBe("SEXAMPLE01");
        expect(ds.string("x00100021")).toBe(MRN_SYSTEM);
        expect(ds.string("x00100030")).toBe("19850101");
        expect(ds.string("x00100040")).toBe("O");
        expect(ds.string("x00080201")).toBe(TIMEZONE_OFFSET);
        expect(ds.uint16("x00280100")).toBe(16);
        expect(ds.uint16("x00280101")).toBe(12);
        expect(ds.uint16("x00280102")).toBe(11);

        const patientQual = ds.elements.x00100024?.items?.[0]?.dataSet;
        expect(patientQual?.string("x00400031")).toBe(MRN_LOCAL_NAMESPACE);
        expect(patientQual?.string("x00400032")).toBe(MRN_SYSTEM);
        expect(patientQual?.string("x00400033")).toBe("URI");

        const accIssuer = ds.elements.x00080051?.items?.[0]?.dataSet;
        expect(accIssuer?.string("x00400031")).toBe(ACCESSION_LOCAL_NAMESPACE);
        expect(accIssuer?.string("x00400032")).toBe(ACCESSION_SYSTEM);
        expect(accIssuer?.string("x00400033")).toBe("URI");
      }
    }
  }

  // CT axial vs coronal ImageType and SliceThickness/SpacingBetweenSlices
  const axial = parseDicom(ct.bytes.get(ct.series[0].instance[0].uid)!);
  expect(axial.string("x00080008")).toBe("DERIVED\\PRIMARY\\AXIAL");
  expect(axial.string("x00180050")).toBe("9");
  expect(axial.string("x00180088")).toBe("9");

  const coronal = parseDicom(ct.bytes.get(ct.series[1].instance[0].uid)!);
  expect(coronal.string("x00080008")).toBe("DERIVED\\SECONDARY\\REFORMATTED");
  expect(coronal.string("x00180050")).toBe("10");
  expect(coronal.string("x00180088")).toBe("10");

  // Art instances also receive canonical patient & accession issuer tags on inflation
  for (const study of artReleased) {
    const first = parseDicom(study.bytes.get(study.series[0].instance[0].uid)!);
    expect(first.string("x00100020")).toBe("AEXAMPLE01");
    expect(first.string("x00100021")).toBe(MRN_SYSTEM);
    expect(
      first.elements.x00080051?.items?.[0]?.dataSet?.string("x00400032"),
    ).toBe(ACCESSION_SYSTEM);
  }
});

test("clinical FHIR Patient resources match DICOM MRN, issuer, birthDate and gender and support identifier search", async () => {
  const base = local() + "/s/demo";
  for (const [id, mrn, dob, given] of [
    ["sam-example", "SEXAMPLE01", "1985-01-01", "Sam"],
    ["art-example", "AEXAMPLE01", "1990-06-07", "Art"],
    ["robin-example", "REXAMPLE01", "1988-04-12", "Robin"],
  ] as const) {
    const { access_token } = await login(base, id);
    const headers = { Authorization: "Bearer " + access_token };
    const patient = await (
      await fetch(base + "/fhir/Patient/" + id, { headers })
    ).json();
    expect(patient.id).toBe(id);
    expect(patient.gender).toBe("other");
    expect(patient.birthDate).toBe(dob);
    expect(patient.name[0]).toEqual({ family: "Example", given: [given] });
    expect(patient.identifier[0]).toMatchObject({
      system: MRN_SYSTEM,
      value: mrn,
      type: {
        coding: [
          {
            system: "http://terminology.hl7.org/CodeSystem/v2-0203",
            code: "MR",
          },
        ],
      },
    });

    const byId = await (
      await fetch(
        base +
          "/fhir/Patient?" +
          new URLSearchParams({ identifier: MRN_SYSTEM + "|" + mrn }),
        { headers },
      )
    ).json();
    expect(byId.total).toBe(1);
    expect(byId.entry[0].resource.id).toBe(id);

    const miss = await (
      await fetch(
        base +
          "/fhir/Patient?" +
          new URLSearchParams({ identifier: "https://other.example|" + mrn }),
        { headers },
      )
    ).json();
    expect(miss.total).toBe(0);
  }
});

test("independent and mixed imaging bases serve Patient/ris-987 with matching MRN and enforce scopes", async () => {
  const origin = local();
  for (const [preset, imagingPath] of [
    ["independent", "/imaging/fhir"],
    ["mixed", "/ris/imaging/fhir"],
  ] as const) {
    const base = origin + "/s/" + preset;
    const imagingBase = base + imagingPath;

    const samGrant = await login(base, "sam-example");
    const samHeaders = { Authorization: "Bearer " + samGrant.access_token };
    const clinicalSam = await (
      await fetch(base + "/fhir/Patient/sam-example", { headers: samHeaders })
    ).json();
    const risSamRes = await fetch(imagingBase + "/Patient/ris-987", {
      headers: samHeaders,
    });
    expect(risSamRes.status).toBe(200);
    const risSam = await risSamRes.json();
    expect(risSam.id).toBe("ris-987");
    expect(risSam.identifier).toEqual(clinicalSam.identifier);
    expect(risSam.birthDate).toBe(clinicalSam.birthDate);
    expect(risSam.gender).toBe(clinicalSam.gender);
    expect(risSam.name).toEqual(clinicalSam.name);

    // Search by MRN identifier returns ris-987
    const searchRes = await fetch(
      imagingBase +
        "/Patient?" +
        new URLSearchParams({ identifier: MRN_SYSTEM + "|SEXAMPLE01" }),
      { headers: samHeaders },
    );
    expect(searchRes.status).toBe(200);
    const searchBundle = await searchRes.json();
    expect(searchBundle.total).toBe(1);
    expect(searchBundle.entry[0].resource.id).toBe("ris-987");

    // Cross-patient isolation
    expect(
      (await fetch(imagingBase + "/Patient/ris-empty", { headers: samHeaders }))
        .status,
    ).toBe(403);

    // Robin can read ris-empty but not ris-987
    const robinGrant = await login(base, "robin-example");
    const robinHeaders = { Authorization: "Bearer " + robinGrant.access_token };
    const risRobin = await (
      await fetch(imagingBase + "/Patient/ris-empty", { headers: robinHeaders })
    ).json();
    expect(risRobin.id).toBe("ris-empty");
    expect(risRobin.identifier[0].value).toBe("REXAMPLE01");
    expect(
      (await fetch(imagingBase + "/Patient/ris-987", { headers: robinHeaders }))
        .status,
    ).toBe(403);

    // Missing Patient scope is denied
    const imagingOnly = await login(
      base,
      "sam-example",
      "launch/patient patient/ImagingStudy.rs",
    );
    expect(
      (
        await fetch(imagingBase + "/Patient/ris-987", {
          headers: { Authorization: "Bearer " + imagingOnly.access_token },
        })
      ).status,
    ).toBe(403);

    // Backend Services with system/Patient.rs can read and search ris-987
    const service = await backendToken(
      base,
      "system/ImagingStudy.rs system/Patient.rs",
    );
    const svcHeaders = { Authorization: "Bearer " + service.access_token };
    const svcPatient = await (
      await fetch(imagingBase + "/Patient/ris-987", { headers: svcHeaders })
    ).json();
    expect(svcPatient.id).toBe("ris-987");
    expect(svcPatient.identifier[0].value).toBe("SEXAMPLE01");
    const svcSearch = await (
      await fetch(
        imagingBase +
          "/Patient?" +
          new URLSearchParams({ identifier: "SEXAMPLE01" }),
        { headers: svcHeaders },
      )
    ).json();
    expect(svcSearch.total).toBe(1);
    expect(svcSearch.entry[0].resource.id).toBe("ris-987");
  }

  // Anchored imaging base does not serve local Patient resources
  const demoBase = origin + "/s/demo";
  const demoGrant = await login(demoBase, "sam-example");
  expect(
    (
      await fetch(demoBase + "/imaging/fhir/Patient/sam-example", {
        headers: { Authorization: "Bearer " + demoGrant.access_token },
      })
    ).status,
  ).toBe(404);
});

test("/examples/search.json conforms to SmartImagingStudy and /examples/metadata.json exposes full DICOM JSON", async () => {
  const origin = local();
  const [dcmRes, metaRes, searchRes] = await Promise.all([
    fetch(origin + "/examples/instance.dcm"),
    fetch(origin + "/examples/metadata.json"),
    fetch(origin + "/examples/search.json"),
  ]);
  expect(dcmRes.status).toBe(200);
  expect(metaRes.status).toBe(200);
  expect(searchRes.status).toBe(200);

  const ds = parseDicom(new Uint8Array(await dcmRes.arrayBuffer()));
  const [meta] = (await metaRes.json()) as any[];
  const bundle = (await searchRes.json()) as any;
  const study = bundle.entry[0].resource;
  const endpoint = bundle.entry[1].resource;

  // SmartImagingStudy required/must-support fields
  expect(study.modality).toEqual([
    { system: "http://dicom.nema.org/resources/ontology/DCM", code: "CT" },
  ]);
  expect(study.started).toBe("2024-09-02T14:05:00-05:00");
  expect(study.identifier).toHaveLength(2);
  expect(study.identifier[1]).toMatchObject({
    system: ACCESSION_SYSTEM,
    value: "EXAMPLE1",
    type: {
      coding: [
        {
          system: "http://terminology.hl7.org/CodeSystem/v2-0203",
          code: "ACSN",
        },
      ],
    },
  });
  expect(study.series[0].number).toBe(1);
  expect(study.series[0].description).toBe("SYNTHETIC: Axial lung");
  expect(study.series[0].bodySite.code).toBe("51185008");
  expect(study.series[0].instance[0].number).toBe(1);
  expect(endpoint.payloadType[0].coding[0]).toEqual({
    system: "http://terminology.hl7.org/CodeSystem/endpoint-payload-type",
    code: "any",
  });

  // Full DICOM JSON fidelity
  expect(Object.keys(meta).length).toBeGreaterThan(25);
  expect(meta["00100021"]).toEqual({ vr: "LO", Value: [MRN_SYSTEM] });
  expect(meta["00080201"]).toEqual({ vr: "SH", Value: [TIMEZONE_OFFSET] });
  expect(meta["00280101"]).toEqual({ vr: "US", Value: [12] });
  expect(meta["00280102"]).toEqual({ vr: "US", Value: [11] });
  expect(meta["00080051"].vr).toBe("SQ");
  expect(meta["00080051"].Value[0]["00400032"].Value[0]).toBe(ACCESSION_SYSTEM);
  expect(meta["00100024"].vr).toBe("SQ");
  expect(meta["00100024"].Value[0]["00400032"].Value[0]).toBe(MRN_SYSTEM);
  expect(meta["7FE00010"].BulkDataURI).toContain(ds.string("x00080018"));
});

test("dataset export package and /dataset server routes match 100% between FHIR and DICOM", async () => {
  const origin = local();
  const infoRes = await fetch(origin + "/dataset", {
    headers: { Accept: "application/json" },
  });
  expect(infoRes.status).toBe(200);
  expect(infoRes.headers.get("content-type")).toContain("application/json");
  expect(infoRes.headers.get("vary")).toBe("Accept");
  const info = (await infoRes.json()) as any;
  expect(info.dataset).toBe(DATASET_NAME);
  expect(info.download).toBe(origin + "/dataset/" + DATASET_NAME + ".zip");

  // Browser Accept: text/html gets a readable HTML landing page
  const htmlRes = await fetch(origin + "/dataset", {
    headers: {
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    },
  });
  expect(htmlRes.status).toBe(200);
  expect(htmlRes.headers.get("content-type")).toContain("text/html");
  expect(htmlRes.headers.get("vary")).toBe("Accept");
  const html = await htmlRes.text();
  expect(html).toContain("/dataset/" + DATASET_NAME + ".zip");
  expect(html).toContain("/dataset/manifest.json");
  expect(html).toContain("/dataset/README.md");
  expect(html).toContain("storescu");
  expect(html).toContain("SEXAMPLE01");
  expect(html).toContain("ris-987");

  const [manifestRes, readmeRes, zipRes] = await Promise.all([
    fetch(info.manifest),
    fetch(info.readme),
    fetch(info.download),
  ]);
  expect(manifestRes.status).toBe(200);
  expect(readmeRes.status).toBe(200);
  expect(zipRes.status).toBe(200);
  expect(zipRes.headers.get("content-type")).toBe("application/zip");

  const servedManifestBytes = new Uint8Array(await manifestRes.arrayBuffer());
  const zipBytes = new Uint8Array(await zipRes.arrayBuffer());
  expect(zipBytes.length).toBe(info.zipBytes);
  expect(createHash("sha256").update(zipBytes).digest("hex")).toBe(
    info.zipSha256,
  );
  // PKZIP magic bytes PK\x03\x04
  expect([...zipBytes.slice(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);

  // Verify deterministic build matches server zip and manifest byte-for-byte
  const pkg = buildDatasetPackage();
  expect(Buffer.compare(buildZip(pkg.files), zipBytes)).toBe(0);
  expect(pkg.manifest.generatedBy).toContain("jmandel/smart-imaging-proxy");

  const byPath = new Map(pkg.files.map((f) => [f.path, f.content]));
  const root = DATASET_NAME + "/";
  expect(
    Buffer.compare(servedManifestBytes, byPath.get(root + "manifest.json")!),
  ).toBe(0);

  // Verify SHA-256 checksums for all 3 FHIR Bundles in manifest.json
  for (const key of ["clinical", "imagingAnchored", "imagingIndependent"]) {
    const entry = pkg.manifest.fhirBundles[key];
    const bytes = byPath.get(root + entry.path)!;
    expect(bytes).toBeTruthy();
    expect(entry.bytes).toBe(bytes.length);
    expect(entry.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
  }

  // Verify client guide documents patient/Patient.rs and mixed llms.txt encodes _include consistently
  const clientGuide = await (await fetch(origin + "/guides/client.txt")).text();
  expect(clientGuide).toContain("patient/Patient.rs");
  expect(clientGuide).toContain("Patient?identifier=");
  const mixedGuide = await (await fetch(origin + "/s/mixed/llms.txt")).text();
  expect(mixedGuide).toContain("_include=ImagingStudy%3Aendpoint");
  expect(mixedGuide).not.toContain("_include=ImagingStudy:endpoint");
  const clinicalBundle = JSON.parse(
    new TextDecoder().decode(byPath.get(root + "fhir/clinical-bundle.json")!),
  );
  const anchoredBundle = JSON.parse(
    new TextDecoder().decode(
      byPath.get(root + "fhir/imaging-bundle-anchored.json")!,
    ),
  );
  const independentBundle = JSON.parse(
    new TextDecoder().decode(
      byPath.get(root + "fhir/imaging-bundle-independent.json")!,
    ),
  );

  const clinicalSam = clinicalBundle.entry.find(
    (e: any) =>
      e.resource.resourceType === "Patient" && e.resource.id === "sam-example",
  ).resource;
  const independentSam = independentBundle.entry.find(
    (e: any) =>
      e.resource.resourceType === "Patient" && e.resource.id === "ris-987",
  ).resource;
  expect(independentSam.identifier).toEqual(clinicalSam.identifier);
  expect(independentSam.birthDate).toBe(clinicalSam.birthDate);
  expect(independentSam.gender).toBe(clinicalSam.gender);

  const orders = clinicalBundle.entry
    .map((e: any) => e.resource)
    .filter((r: any) => r.resourceType === "ServiceRequest");
  const reports = clinicalBundle.entry
    .map((e: any) => e.resource)
    .filter((r: any) => r.resourceType === "DiagnosticReport");
  const anchoredStudies = anchoredBundle.entry
    .map((e: any) => e.resource)
    .filter((r: any) => r.resourceType === "ImagingStudy");
  const independentStudies = independentBundle.entry
    .map((e: any) => e.resource)
    .filter((r: any) => r.resourceType === "ImagingStudy");

  expect(orders).toHaveLength(4);
  expect(reports).toHaveLength(5);
  expect(anchoredStudies).toHaveLength(5);
  expect(independentStudies).toHaveLength(5);

  // Two released studies share accession SYNSAM2024 and reference the same ServiceRequest
  const sharedStudies = anchoredStudies.filter(
    (s: any) => s.identifier[1]?.value === "SYNSAM2024",
  );
  expect(sharedStudies).toHaveLength(2);
  for (const s of sharedStudies) {
    expect(s.basedOn[0].reference).toBe("ServiceRequest/order-synsam2024");
  }
  expect(orders.filter((o: any) => o.id === "order-synsam2024")).toHaveLength(
    1,
  );

  // Withheld study must NEVER appear in FHIR bundles, only in sam-example-withheld/
  const withheld = pkg.manifest.studies.find((s) => !s.released)!;
  expect(withheld.accession).toBe("SYNSAM2021");
  expect(withheld.dicomDir).toStartWith("dicom/sam-example-withheld/");
  for (const b of [clinicalBundle, anchoredBundle, independentBundle]) {
    expect(JSON.stringify(b)).not.toContain(withheld.studyInstanceUid);
    expect(JSON.stringify(b)).not.toContain(withheld.accession);
    for (const e of b.entry) {
      expect(e.fullUrl).toBe(
        `https://imaging.argo.run/fhir/${e.resource.resourceType}/${e.resource.id}`,
      );
      expect(e.request.url).toBe(`${e.resource.resourceType}/${e.resource.id}`);
    }
  }

  // Cross-check every exported DICOM file against manifest and FHIR resources
  for (const study of pkg.manifest.studies) {
    const fhirStudy = anchoredStudies.find((s: any) => s.id === study.id);
    const fhirReport = reports.find(
      (r: any) =>
        r.imagingStudy[0].identifier.value ===
        "urn:oid:" + study.studyInstanceUid,
    );
    if (study.released) {
      expect(fhirStudy).toBeTruthy();
      expect(fhirReport).toBeTruthy();
      expect(fhirStudy.identifier[0].value).toBe(
        "urn:oid:" + study.studyInstanceUid,
      );
      expect(fhirStudy.identifier[1].value).toBe(study.accession);
      expect(fhirStudy.identifier[1].system).toBe(ACCESSION_SYSTEM);
      expect(fhirReport.identifier[0].value).toBe(study.accession);
      expect(fhirReport.imagingStudy[0].identifier.value).toBe(
        "urn:oid:" + study.studyInstanceUid,
      );
      expect(fhirStudy.started).toBe(study.started);
      expect(fhirReport.effectiveDateTime).toBe(study.started);
    }
    for (const s of study.series) {
      for (const inst of s.instances) {
        const bytes = byPath.get(root + inst.path)!;
        expect(bytes).toBeTruthy();
        expect(createHash("sha256").update(bytes).digest("hex")).toBe(
          inst.sha256,
        );
        const ds = parseDicom(bytes);
        expect(ds.string("x0020000d")).toBe(study.studyInstanceUid);
        expect(ds.string("x0020000e")).toBe(s.seriesInstanceUid);
        expect(ds.string("x00080018")).toBe(inst.sopInstanceUid);
        expect(ds.string("x00080016")).toBe(s.sopClassUid);
        expect(ds.string("x00080050")).toBe(study.accession);
        expect(ds.string("x00080060")).toBe(s.modality);
        expect(ds.string("x00100020")).toBe(clinicalSam.identifier[0].value);
        expect(ds.string("x00100021")).toBe(clinicalSam.identifier[0].system);
        expect(ds.string("x00100030")).toBe(
          clinicalSam.birthDate.replaceAll("-", ""),
        );
        expect(ds.string("x00100040")).toBe("O");
        expect(ds.string("x00080020")).toBe(
          study.studyDate.replaceAll("-", ""),
        );
        expect(ds.string("x00081030")).toBe(study.description);
        expect(ds.string("x0008103e")).toBe(s.description);
      }
    }
  }
});

test("ServiceRequest endpoint and 1:N shared-accession ImagingStudy search work end to end", async () => {
  const base = local() + "/s/demo";
  const grant = await login(
    base,
    "sam-example",
    "launch/patient patient/ImagingStudy.rs patient/ServiceRequest.rs patient/DiagnosticReport.rs",
  );
  const headers = { Authorization: "Bearer " + grant.access_token };

  // Clinical ServiceRequest search returns 4 deduplicated orders
  const ordersRes = await fetch(
    base + "/fhir/ServiceRequest?patient=sam-example",
    { headers },
  );
  expect(ordersRes.status).toBe(200);
  const ordersBundle = (await ordersRes.json()) as any;
  expect(ordersBundle.total).toBe(4);
  const order = await (
    await fetch(base + "/fhir/ServiceRequest/order-synsam2024", { headers })
  ).json();
  expect(order.resourceType).toBe("ServiceRequest");
  expect(order.identifier[0]).toMatchObject({
    system: ACCESSION_SYSTEM,
    value: "SYNSAM2024",
  });

  // Search ServiceRequest by accession identifier
  const byAcc = await (
    await fetch(
      base +
        "/fhir/ServiceRequest?" +
        new URLSearchParams({
          patient: "sam-example",
          identifier: ACCESSION_SYSTEM + "|SYNSAM2024",
        }),
      { headers },
    )
  ).json();
  expect(byAcc.total).toBe(1);
  expect(byAcc.entry[0].resource.id).toBe("order-synsam2024");

  // Search ImagingStudy by shared accession SYNSAM2024 returns BOTH studies (CT + PA scout)
  const studiesByAcc = await (
    await fetch(
      base +
        "/imaging/fhir/ImagingStudy?" +
        new URLSearchParams({
          patient: base + "/fhir/Patient/sam-example",
          identifier: ACCESSION_SYSTEM + "|SYNSAM2024",
          _include: "ImagingStudy:endpoint",
        }),
      { headers },
    )
  ).json();
  expect(studiesByAcc.total).toBe(2);
  const studyIds = studiesByAcc.entry
    .filter((e: any) => e.resource.resourceType === "ImagingStudy")
    .map((e: any) => e.resource.id)
    .sort();
  expect(studyIds).toEqual([
    "syn-sam-chest-scout-2024",
    "syn-sam-ct-chest-2024",
  ]);
  for (const e of studiesByAcc.entry.filter(
    (x: any) => x.resource.resourceType === "ImagingStudy",
  )) {
    expect(e.resource.basedOn[0].reference).toBe(
      base + "/fhir/ServiceRequest/order-synsam2024",
    );
  }

  // Without patient/ServiceRequest scope, ServiceRequest is refused (403)
  const limited = await login(
    base,
    "sam-example",
    "launch/patient patient/ImagingStudy.rs",
  );
  expect(
    (
      await fetch(base + "/fhir/ServiceRequest?patient=sam-example", {
        headers: { Authorization: "Bearer " + limited.access_token },
      })
    ).status,
  ).toBe(403);
});
