import { expect, test } from "bun:test";
import { parseDicom } from "dicom-parser";
import { releasedStudies } from "../src/imaging";
import { clinical } from "../src/clinical";
import { config, openStore } from "../src/config";
test("Section Studies reports and DICOM inventories describe the same four artworks", async () => {
  const db = openStore(":memory:");
  const c = config("http://localhost/s/demo", db.get("demo")!);
  db.close();
  const grant = {
    client_id: "art-client",
    scope: "patient/DiagnosticReport.rs",
    patient: c.artPatient!,
    exp: Date.now() / 1000 + 300,
  };
  const studies = releasedStudies(c, grant);
  expect(studies.map((s) => s.bytes.size)).toEqual([96, 128, 3, 192]);
  const path = "/fhir/DiagnosticReport";
  const result = (await clinical(
    new Request(c.base + path + "?patient=" + grant.patient),
    c,
    path,
    grant,
  ).json()) as any;
  expect(result.entry).toHaveLength(4);
  for (const [i, s] of studies.entries()) {
    const report = result.entry[i].resource;
    expect(report.identifier[0].value).toBe(s.accession);
    expect(report.imagingStudy[0].identifier.value).toBe("urn:oid:" + s.uid);
    for (const group of s.series)
      for (const instance of group.instance) {
        const file = parseDicom(s.bytes.get(instance.uid)!);
        expect(file.string("x00080050")).toBe(s.accession);
        expect(file.string("x00100020")).toBe("AEXAMPLE01");
        expect(file.string("x0020000d")).toBe(s.uid);
        expect(file.string("x0020000e")).toBe(group.uid);
        expect(file.string("x00080018")).toBe(instance.uid);
        expect(file.string("x00080060")).toBe(group.modality.code);
        expect(file.string("x00020003")).toBe(instance.uid);
        expect(file.string("x00080016")).toBe(instance.sopClass.code.slice(8));
      }
  }
});
