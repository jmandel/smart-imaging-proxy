import { parseDicom } from "dicom-parser";
import { multipart } from "../ui/viewer-dicom";
import { studyContext } from "../src/context";
import { test, expect } from "bun:test";
import type { Config, Grant } from "../src/types";
import { imaging, summary, deniedUid, imagingDiscovery } from "../src/imaging";
import { EVRLE } from "../src/fixtures";

const base = "http://localhost/s/one";
const c: Config = {
  base,
  imagingBase: base + "/imaging/fhir",
  patient: "sam",
  empty: "robin",
  introspectionId: "testing",
  inspectionKeys: { keys: [] },
};
const app: Grant = {
  scope: "launch/patient patient/ImagingStudy.rs",
  patient: "sam",
  client_id: "app",
  exp: Date.now() / 1000 + 300,
};
const service: Grant = {
  scope: "system/ImagingStudy.rs",
  client_id: "service",
  exp: app.exp,
};
const endpoint = "/imaging/fhir/ImagingStudy";
const search = endpoint + "?patient=sam";
const uid = summary()[0].uid;
const study = "/wado/" + studyContext(c, app, uid) + "/studies/" + uid;
const get = (path: string, g: Grant | null = app, accept = "*/*", config = c) =>
  imaging(new Request(base + path, { headers: { accept } }), config, g);

test("SMART imaging search returns a usable Endpoint and inventory with no withheld study", async () => {
  for (const query of [
    search,
    search + "&_include=ImagingStudy:endpoint",
    endpoint + "?patient=Patient/sam",
    endpoint + "?patient=" + base + "/imaging/fhir/Patient/sam",
  ]) {
    const response = await get(query);
    expect(response.status).toBe(200);
    const b = (await response.json()) as any;
    expect(b.total).toBe(1);
    expect(JSON.stringify(b)).not.toContain(deniedUid);
    const [match, include] = b.entry;
    expect(match.resource.endpoint[0].reference).toEqual(include.fullUrl);
    expect(include.resource.address).toStartWith(base + "/wado/");
    expect(include.resource.connectionType.code).toBe("dicom-wado-rs");
    expect(match.resource.numberOfSeries).toBe(2);
    expect(match.resource.numberOfInstances).toBe(42);
    expect(match.resource.subject.reference).toBe(
      base + "/imaging/fhir/Patient/sam",
    );
  }
});
test("anchored search and retrieval enforce both the grant and the clinical namespace", async () => {
  const cfg = { ...c, patientBase: "https://ehr.example/fhir/" };
  const absolute = cfg.patientBase + "Patient/sam";
  const bound = { ...app, patient: absolute };
  const path = endpoint + "?patient=" + encodeURIComponent(absolute);
  const call = (path: string, token: Grant = bound) =>
    get(path, token, "*/*", cfg);
  const b = (await (await call(path)).json()) as any;
  expect(b.entry[0].resource.subject.reference).toBe(absolute);
  const study =
    b.entry[1].resource.address.slice(base.length) + "/studies/" + uid;
  expect((await call(study)).status).toBe(200);
  expect((await call(path, service)).status).toBe(200);
  for (const bad of [
    "sam",
    "Patient/sam",
    "https://other.example/fhir/Patient/sam",
    cfg.imagingBase + "/Patient/sam",
  ]) {
    const query = endpoint + "?patient=" + encodeURIComponent(bad);
    expect((await call(query)).status).toBe(403);
    expect((await call(query, service)).status).toBe(403);
    expect((await call(path, { ...app, patient: bad })).status).toBe(403);
    expect((await call(study, { ...app, patient: bad })).status).toBe(403);
  }
});
test("imaging discovery mirrors clinical capabilities, namespace and authorization origins", async () => {
  const anchor = "https://ehr.example/fhir";
  const cfg = { ...c, patientBase: anchor };
  const peer = {
    url: c.imagingBase,
    patient_reference_base: anchor,
    capabilities: ["smart-imaging-access"],
  };
  const clinical = {
    capabilities: ["launch-standalone"],
    associated_endpoints: [peer],
    issuer: "https://auth.example",
    authorization_endpoint: "https://auth.example/authorize",
    token_endpoint: "https://auth.example/token",
  };
  const document = (await imagingDiscovery(cfg, clinical).json()) as any;
  expect(document).toEqual({
    ...clinical,
    capabilities: peer.capabilities,
    patient_reference_base: anchor,
    associated_endpoints: [
      {
        url: anchor,
        capabilities: clinical.capabilities,
        patient_reference_base: anchor,
      },
    ],
  });
  expect(
    imagingDiscovery(cfg, {
      ...clinical,
      associated_endpoints: [
        { ...peer, patient_reference_base: "https://wrong.example" },
      ],
    }).status,
  ).toBe(502);
});
test("patient scoped token search for UID or accession", async () => {
  const b = (await (await get(search)).json()) as any;
  for (const { system, value } of b.entry[0].resource.identifier) {
    for (const key of [system + "|" + value, value]) {
      const hit = (await (
        await get(search + "&identifier=" + encodeURIComponent(key))
      ).json()) as any;
      expect(hit.total).toBe(1);
    }
  }
  for (const missing of [
    search + "&identifier=SYNSAM2021",
    search + "&identifier=urn:oid:" + deniedUid,
    search + "&identifier=wrong|SYNSAM2024",
    endpoint + "?patient=robin",
  ]) {
    const result = (await (
      await get(
        missing,
        missing.endsWith("robin") ? { ...app, patient: "robin" } : app,
      )
    ).json()) as any;
    expect(result.total).toBe(0);
    expect(result.entry?.length || 0).toBe(0);
  }
});
test("enforce authorization on each request, including direct retrieval", async () => {
  for (const path of [search, study]) {
    expect((await get(path, null)).status).toBe(401);
    expect((await get(path, { ...app, exp: 1 })).status).toBe(401);
    expect((await get(path, { ...app, patient: "robin" })).status).toBe(403);
    expect(
      (await get(path, { ...app, scope: "patient/Patient.rs" })).status,
    ).toBe(403);
  }
  for (const g of [service, { ...app, scope: "patient/*.read" }]) {
    const bundle = (await (await get(search, g)).json()) as any;
    const path =
      bundle.entry[1].resource.address.slice(base.length) + "/studies/" + uid;
    expect((await get(path, g)).status).toBe(200);
    expect((await get(study, g)).status).toBe(403);
  }
  for (const grant of [app, service]) {
    expect((await get(endpoint, grant)).status).toBe(400);
    expect((await get(search + "&patient=another", grant)).status).toBe(400);
    expect((await get(endpoint + "?patient=another", grant)).status).toBe(403);
    expect((await get("/wado/studies/" + deniedUid, grant)).status).toBe(403);
  }
  expect(
    (await get(study, { ...app, scope: "patient/ImagingStudy.s" })).status,
  ).toBe(403);
  expect(
    (await get(search, { ...app, scope: "patient/ImagingStudy.r" })).status,
  ).toBe(403);
});
test("study, series and instance retrieval return the same DICOM bytes and declared encoding", async () => {
  const b = (await (await get(search)).json()) as any;
  const study =
    b.entry[1].resource.address.slice(base.length) + "/studies/" + uid;
  const first = b.entry[0].resource.series[0];
  const series = study + "/series/" + first.uid;
  const instance = series + "/instances/" + first.instance[0].uid;
  let expected;
  for (const [path, count] of [
    [study, 42],
    [series, 31],
    [instance, 1],
  ] as const) {
    const response = await get(path);
    expect(response.status).toBe(200);
    const boundary = response.headers
      .get("content-type")!
      .split("boundary=")[1];
    const parts = Buffer.from(await response.arrayBuffer())
      .toString("latin1")
      .split("--" + boundary);
    expect(parts.length).toBe(count + 2);
    expect(parts.pop()).toBe("--\r\n");
    for (const part of parts.slice(1)) {
      expect(part).toStartWith(
        "\r\nContent-Type: application/dicom; transfer-syntax=" +
          EVRLE +
          "\r\n\r\n",
      );
      expect(part.slice(part.indexOf("\r\n\r\n") + 132)).toStartWith("DICM");
    }
    expect(parts[1]).toContain(first.instance[0].uid);
    expected ??= parts[1];
    expect(parts[1] === expected).toBe(true);
  }
  expect(
    (
      await get(
        series + "/instances/" + b.entry[0].resource.series[1].instance[0].uid,
      )
    ).status,
  ).toBe(404);
});
test("reject unsupported formats and select supported fallback", async () => {
  const accept =
    'multipart/related; type="application/dicom"; transfer-syntax=';
  for (const value of [
    "image/jpeg",
    accept + "1.2.3",
    'multipart/related; type="image/png"',
    accept + EVRLE + ";q=0, */*",
  ])
    expect((await get(study, app, value)).status).toBe(406);
  for (const value of [
    accept + "*",
    accept + EVRLE,
    accept + "1.2.3, " + accept + EVRLE + "; q=0.5",
  ])
    expect((await get(study, app, value)).status).toBe(200);
});

test("unified FHIR base serves local patient IDs and advertises its own study URLs", async () => {
  const unified = {
    ...c,
    imagingBase: base + "/fhir",
    patientBase: base + "/fhir",
  };
  const result = await get(
    "/fhir/ImagingStudy?patient=sam",
    app,
    "*/*",
    unified,
  );
  const bundle = (await result.json()) as any;
  expect(bundle.entry[0].fullUrl).toStartWith(
    unified.imagingBase + "/ImagingStudy/",
  );
  expect(bundle.entry[0].resource.subject.reference).toBe(
    unified.imagingBase + "/Patient/sam",
  );
  expect((await get(search, app, "*/*", unified)).status).toBe(404);
});

test("mixed RIS returns only the mapped patient's follow-up study", async () => {
  const risBase = base + "/ris";
  const ris = {
    ...c,
    base: risBase,
    imagingBase: risBase + "/imaging/fhir",
    patientBase: risBase + "/imaging/fhir",
    patient: "local-23",
    alternate: true,
  };
  const mapped: Grant = { ...app, patient: ris.patient };
  const call = (path: string, g = mapped) =>
    imaging(new Request(risBase + path), ris, g);
  const summaryRIS = summary(true)[0];
  expect(summaryRIS.uid).not.toBe(deniedUid);
  expect(summaryRIS.uid).not.toBe(summary()[0].uid);
  expect(summaryRIS.instances).toBe(1);
  const lookup = endpoint + "?patient=" + ris.patient;
  expect((await call(lookup, app)).status).toBe(403);
  expect((await call(search)).status).toBe(403);
  const matching = (await (
    await call(lookup + "&identifier=SYNSAM2025")
  ).json()) as any;
  const xr = matching.entry[0].resource;
  expect(matching.total).toBe(1);
  expect(xr.subject.reference).toBe(
    ris.imagingBase + "/Patient/" + ris.patient,
  );
  expect(xr.started).toStartWith("2025-05-06");
  expect(matching.entry[1].resource.address).toStartWith(risBase + "/wado/");
  expect((await call(study)).status).toBe(403);
  expect((await call("/wado/studies/" + deniedUid)).status).toBe(403);
  const path =
    matching.entry[1].resource.address.slice(risBase.length) +
    "/studies/" +
    summaryRIS.uid;
  expect((await get(path)).status).toBe(403);
  const guardian = {
    ...mapped,
    fhirUser: base + "/fhir/RelatedPerson/sam-guardian",
  };
  const hidden = (await (await call(lookup, guardian)).json()) as any;
  expect(hidden.total).toBe(0);
  expect(hidden.entry).toEqual([]);
  expect((await call(path, guardian)).status).toBe(403);
  const assertion = studyContext(ris, guardian, summaryRIS.uid);
  expect(
    (await call("/wado/" + assertion + "/studies/" + summaryRIS.uid, guardian))
      .status,
  ).toBe(403);
  const primary = { ...guardian, patient: app.patient };
  const visible = (await (await get(search, primary)).json()) as any;
  expect(visible.total).toBe(1);
  expect(
    (
      await get(
        visible.entry[1].resource.address.slice(base.length) +
          "/studies/" +
          uid,
        primary,
      )
    ).status,
  ).toBe(200);
  const dicom = Buffer.from(await (await call(path)).arrayBuffer()).toString(
    "latin1",
  );
  for (const s of xr.series) {
    expect(dicom).toContain(s.uid);
    expect(dicom).toContain(s.instance[0].uid);
  }
  expect(dicom).toContain("20250506");
  expect(dicom).toContain(summaryRIS.uid);
  expect(dicom).not.toContain(deniedUid);
});

test("signed study context survives equivalent refresh but fails closed on context or policy changes", async () => {
  const config = {
    ...c,
    contextSecret: "sandbox-key",
    issuer: "https://issuer.example",
  };
  const grant = {
    ...app,
    fhirUser: "Patient/sam",
    client_id: "private-client",
  };
  const call = (path: string, g: Grant | null = grant, cfg: Config = config) =>
    get(path, g, "*/*", cfg);
  const bundle = (await (await call(search)).json()) as any;
  const address = bundle.entry[1].resource.address;
  const assertion = address.slice((base + "/wado/").length);
  expect(assertion).toMatch(/^\d{10}\.[A-Za-z0-9_-]{43}$/);
  const path = (value: string) => "/wado/" + value + "/studies/" + uid;
  const target = path(assertion);
  const refresh = {
    ...grant,
    exp: grant.exp + 500,
    scope: "patient/ImagingStudy.rs launch/patient",
  };
  expect((await call(target, refresh)).status).toBe(200);
  expect((await call(target, null)).status).toBe(401);
  expect((await call(target, { ...grant, exp: 1 })).status).toBe(401);
  for (const change of [
    { client_id: "another-client" },
    { fhirUser: "Patient/other" },
    { fhirUser: undefined },
    { patient: "robin" },
    { scope: "patient/ImagingStudy.rs" },
  ])
    expect((await call(target, { ...grant, ...change })).status).toBe(403);
  for (const change of [
    { contextSecret: "new-key" },
    { issuer: "https://other.example" },
    { imagingBase: base + "/fhir" },
  ])
    expect((await call(target, grant, { ...config, ...change })).status).toBe(
      403,
    );
  const sibling = { ...config, base: base + "/sibling" };
  expect((await call("/sibling" + target, grant, sibling)).status).toBe(403);
  const expired = studyContext(config, grant, uid, Date.now() - 301000);
  const tampered =
    assertion.slice(0, -1) + (assertion.endsWith("a") ? "b" : "a");
  const extended =
    Number(assertion.split(".")[0]) + 60 + "." + assertion.split(".")[1];
  for (const invalid of [
    expired,
    tampered,
    extended,
    studyContext(config, grant, deniedUid),
    "invalid",
  ])
    expect((await call(path(invalid))).status).toBe(403);
  expect((await call("/wado/studies/" + uid)).status).toBe(403);
  expect((await call(target.replace(uid, deniedUid))).status).toBe(403);
  const searchOnly = { ...grant, scope: "patient/ImagingStudy.s" };
  expect(
    (await call(path(studyContext(config, searchOnly, uid)), searchOnly))
      .status,
  ).toBe(403);
});

test("each released study has its own signed endpoint and matching DICOM instances", async () => {
  const cfg: Config = { ...c, topology: "unified" };
  const studies = summary(false, cfg.topology);
  expect(studies.map((s) => s.instances)).toEqual([42, 1, 42, 1, 1]);
  const call = (path: string, g = app) => get(path, g, "*/*", cfg);
  const entries = (await (await call(search)).json()).entry;
  expect(entries).toHaveLength(10);
  expect(JSON.stringify(entries)).not.toContain(deniedUid);
  expect((await (await call(search, service)).json()).total).toBe(5);
  const guardian = { ...app, fhirUser: "RelatedPerson/sam-guardian" };
  expect((await (await call(search, guardian)).json()).total).toBe(1);
  for (const [index, s] of studies.entries()) {
    const study = entries[2 * index].resource;
    const endpoint = entries[2 * index + 1];
    expect(study.endpoint[0].reference).toBe(endpoint.fullUrl);
    expect(study.modality[0].code).toBe(["CT", "CR", "MR", "CR", "CR"][index]);
    expect(study.identifier[0].value).toBe("urn:oid:" + s.uid);
    if (index === 2)
      expect(study.series.map((item: any) => item.numberOfInstances)).toEqual([
        21, 21,
      ]);
    const isolated = await (
      await call(search + "&identifier=urn:oid:" + s.uid)
    ).json();
    expect(isolated.total).toBe(1);
    const prefix = endpoint.resource.address.slice(base.length) + "/studies/";
    const res = await call(prefix + s.uid);
    expect(res.status).toBe(200);
    const parts = multipart(
      new Uint8Array(await res.arrayBuffer()),
      res.headers.get("Content-Type")!,
    );
    expect(parts).toHaveLength(s.instances);
    let n = 0;
    for (const series of study.series)
      for (const instance of series.instance) {
        const dicom = parseDicom(parts[n++].bytes);
        expect(dicom.string("x00080060")).toBe(series.modality.code);
        expect(dicom.string("x0020000d")).toBe(s.uid);
        expect(dicom.string("x00080050")).toBe(study.identifier[1].value);
        expect(dicom.string("x00080020")).toBe(
          study.started.slice(0, 10).replaceAll("-", ""),
        );
        expect(dicom.string("x0020000e")).toBe(series.uid);
        expect(dicom.string("x00080018")).toBe(instance.uid);
        expect(dicom.string("x00020003")).toBe(instance.uid);
        expect("urn:oid:" + dicom.string("x00080016")).toBe(
          instance.sopClass.code,
        );
        expect(dicom.elements.x7fe00010.length).toBe(
          dicom.uint16("x00280010")! * dicom.uint16("x00280011")! * 2,
        );
      }
    expect(
      (await call(prefix + studies[(index + 1) % studies.length].uid)).status,
    ).toBe(403);
    if (index)
      expect(
        (
          await call(
            "/wado/" + studyContext(cfg, guardian, s.uid) + "/studies/" + s.uid,
            guardian,
          )
        ).status,
      ).toBe(403);
  }
  expect(
    (
      await call(
        "/wado/" + studyContext(cfg, app, deniedUid) + "/studies/" + deniedUid,
      )
    ).status,
  ).toBe(403);
});

test("updated studies use stable import times and strict bounds", async () => {
  const cfg = { ...c, topology: "unified" as const };
  const query = async (extra = "") =>
    (await (await get(search + extra, app, "*/*", cfg)).json()) as any;
  const all = await query();
  const times = all.entry
    .filter((e: any) => e.search.mode === "match")
    .map((e: any) => e.resource.meta.lastUpdated)
    .sort();
  expect(times.length).toBeGreaterThan(1);
  const after = await query("&_lastUpdated=gt" + times[0]);
  expect(after.total).toBe(times.length - 1);
  expect(after.entry).toHaveLength(after.total * 2);
  expect((await query("&_lastUpdated=gt" + times.at(-1))).total).toBe(0);
  expect(
    (await query("&_lastUpdated=ge" + times[0] + "&_lastUpdated=lt" + times[1]))
      .total,
  ).toBe(1);
  expect((await get(search + "&_lastUpdated=gtinvalid")).status).toBe(400);
});

test("metadata, native pixels and rendering retain the original instance and grant", async () => {
  const metadata = await get(
    study + "/metadata",
    app,
    "application/dicom+json",
  );
  expect(metadata.status).toBe(200);
  const list = (await metadata.json()) as any[];
  expect(list).toHaveLength(42);
  const first = list[0];
  expect(first["0020000D"]).toEqual({ vr: "UI", Value: [uid] });
  expect(first["00020010"]).toBeUndefined();
  expect(first["00100010"].Value[0].Alphabetic).toBeTruthy();
  const frame = first["7FE00010"].BulkDataURI.slice(base.length);
  const path = frame.replace(/\/frames\/1$/, "");
  const original = await get(path);
  const file = parseDicom(
    multipart(await original.bytes(), original.headers.get("content-type")!)[0]
      .bytes,
  );
  const px = file.elements.x7fe00010;
  const response = await get(
    frame,
    app,
    'multipart/related; type="application/octet-stream"',
  );
  const [part] = multipart(
    await response.bytes(),
    response.headers.get("content-type")!,
    "application/octet-stream",
  );
  expect(
    Buffer.compare(
      part.bytes,
      file.byteArray.subarray(px.dataOffset, px.dataOffset + px.length),
    ),
  ).toBe(0);
  expect((await get(path + "/frames/2")).status).toBe(404);
  expect((await get(frame, app, "application/dicom")).status).toBe(406);
  expect((await get(path + "/rendered", app, "image/*;q=0")).status).toBe(406);
  const jpeg = await get(path + "/rendered", app, "image/png;q=0.3,image/jpeg");
  expect(jpeg.headers.get("content-type")).toBe("image/jpeg");
  expect([...(await jpeg.bytes()).slice(0, 2)]).toEqual([255, 216]);
  for (const url of [path + "/metadata", path + "/rendered", frame]) {
    expect((await get(url, null)).status).toBe(401);
    expect((await get(url, { ...app, client_id: "other" })).status).toBe(403);
  }
});
