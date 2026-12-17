import { decode } from "fast-png";
import { representation } from "../src/dicom-responses";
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
  expect(studies.map((s) => s.bytes.size)).toEqual([96, 128, 3, 320]);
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
        expect(file.uint16("x00280010")).toBe([384, 384, 640, 320][i]);
        expect(file.uint16("x00280011")).toBe([384, 384, 640, 320][i]);
        expect(file.string("x00080050")).toBe(s.accession);
        expect(file.string("x00081030")).toBe(s.description);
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

test("Art renders real windowed grayscale and keeps RGB channels intact", async () => {
  const db = openStore(":memory:");
  const c = config("http://localhost/s/demo", db.get("demo")!);
  db.close();
  const studies = releasedStudies(c, {
    client_id: "art",
    scope: "patient/ImagingStudy.rs",
    patient: c.artPatient!,
    exp: Date.now() / 1000 + 300,
  });
  expect(studies).toHaveLength(4);
  for (const study of studies) {
    const files = [...study.bytes.values()];
    const file = files[Math.floor(files.length / 2)];
    const d = parseDicom(file);
    const image = decode(
      await (await representation([file], c.base, "image/png")).bytes(),
    );
    expect(image.width).toBe(d.uint16("x00280011")!);
    expect(image.height).toBe(d.uint16("x00280010")!);
    expect(image.channels).toBe(d.uint16("x00280002")!);
    expect(new Set(image.data).size).toBeGreaterThan(1);
    if (image.channels === 3) {
      const start = d.elements.x7fe00010.dataOffset;
      expect(
        Buffer.compare(
          Buffer.from(image.data.buffer),
          file.subarray(start, start + image.data.length),
        ),
      ).toBe(0);
    }
  }
});
