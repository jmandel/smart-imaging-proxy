import { expect, test } from "bun:test";
import { archiveDate } from "../src/archive";
import { releasedStudies } from "../src/imaging";
import { representation } from "../src/dicom-responses";
import { patientMatches, reportMatch } from "../ui/clinical-links";
import { headers, orderImages } from "../ui/image-identity";
import { compareInventory, read } from "../ui/retrieval-checks";
import { multipart, type Part } from "../ui/viewer-dicom";
const clinical = "https://ehr.example/fhir",
  imaging = "https://images.example/fhir";
const [study] = releasedStudies(
  {
    base: clinical,
    imagingBase: imaging,
    artPatient: "art",
    patient: "sam",
    introspectionId: "test",
    inspectionKeys: { keys: [] },
    varied: true,
  },
  {
    patient: "art",
    scope: "patient/ImagingStudy.rs",
    client_id: "test",
    exp: 1,
  },
);
const type = "application/dicom; transfer-syntax=1.2.840.10008.1.2.1";
const files = (): Part[] =>
  Array.from(study.bytes.values(), (bytes) => ({
    bytes: new Uint8Array(bytes),
    type,
  }));
test("order shuffled files by actual series and instance, reject wrong requested identity", () => {
  const shuffled = files().reverse();
  const ordered = orderImages(shuffled, study.uid, study.series);
  expect(ordered.map((p) => p.header?.sop)).toEqual(
    study.series.flatMap((s) => s.instance.map((i) => i.uid)),
  );
  expect(ordered[3].label).toBe("Color sequence · 1");
  expect(() => orderImages(shuffled, "wrong", study.series)).toThrow();
  expect(() =>
    orderImages(shuffled, study.uid, study.series, study.series[0].uid),
  ).toThrow();
  expect(() =>
    orderImages(
      [ordered[0]],
      study.uid,
      study.series,
      study.series[0].uid,
      study.series[0].instance[1].uid,
    ),
  ).toThrow();
});
test("parallel slices follow the orientation normal even when numbering disagrees", () => {
  const parts = files().slice(0, 3);
  parts.forEach((p, i) => {
    p.header = {
      ...headers(p.bytes),
      orientation: [0, 1, 0, 0, 0, 1],
      position: [3 - i, 0, 0],
    };
  });
  expect(
    orderImages(parts, study.uid, study.series).map((p) => p.header?.number),
  ).toEqual(["3", "2", "1"]);
});
test("distinguish missing evidence, conflicting values and invalid frame count", () => {
  const parts = files();
  const check = (context?: { accession?: string; started?: string }) =>
    compareInventory(
      new Uint8Array(),
      'multipart/related; type="application/dicom"',
      study.uid,
      study.series,
      parts,
      context,
    ).metrics!;
  expect(check()).toMatchObject({
    accessions: 0,
    dates: 0,
    multiframe: 1,
    badFrames: 0,
  });
  expect(check(study)).toMatchObject({
    accessions: 4,
    dates: 4,
    badAccessions: 0,
    badDates: 0,
  });
  expect(check({ accession: "wrong", started: "2025-01-01" })).toMatchObject({
    badDates: 4,
    badAccessions: 4,
  });
  const b = parts[3].bytes;
  const offset = Buffer.from(b).indexOf(
    Buffer.from([40, 0, 8, 0, 73, 83, 2, 0, 49, 54]),
  );
  expect(offset).toBeGreaterThan(0);
  b[offset + 9] = 55;
  expect(check().badFrames).toBe(1);
});
test("multiframe retrieval returns only the requested frame", async () => {
  const b = files()[3].bytes;
  const get = (n: number) =>
    representation([b], imaging, "multipart/related", n);
  const frame = async (n: number) => {
    const r = await get(n);
    return multipart(
      new Uint8Array(await r.arrayBuffer()),
      r.headers.get("content-type")!,
      "application/octet-stream",
    )[0].bytes;
  };
  const first = await frame(1),
    last = await frame(16);
  expect(first.length).toBe(320 * 320 * 3);
  expect(Buffer.compare(first, last)).not.toBe(0);
  expect((await get(17)).status).toBe(404);
  expect((await get(0)).status).toBe(404);
  expect(await read(await get(1), 100)).toBeUndefined();
});
test("resolve references in the correct namespace and exclude other patients", () => {
  const item = { uid: "1.2.3", resource: { id: "a" }, imaging };
  const uid = {
    identifier: { system: "urn:dicom:uid", value: "urn:oid:1.2.3" },
  };
  expect(reportMatch(uid, item, clinical)).toBeTrue();
  expect(
    reportMatch(uid, { ...item, wrongPatient: true }, clinical),
  ).toBeFalse();
  expect(
    reportMatch({ reference: "ImagingStudy/a" }, item, clinical),
  ).toBeFalse();
  expect(
    reportMatch({ reference: "ImagingStudy/a" }, item, imaging),
  ).toBeTrue();
  expect(
    reportMatch(
      { reference: imaging + "/ImagingStudy/a/_history/1" },
      item,
      clinical,
    ),
  ).toBeTrue();
  expect(
    patientMatches("Patient/a", clinical + "/Patient/a", imaging),
  ).toBeFalse();
  expect(
    patientMatches("Patient/a", clinical + "/Patient/a", clinical),
  ).toBeTrue();
  expect(
    patientMatches(undefined, clinical + "/Patient/a", clinical),
  ).toBeFalse();
});
test("archive dates retain precision without guessing the time zone", () => {
  expect(archiveDate("20260230", "", "")).toBeUndefined();
  expect(archiveDate("20260302", "140000", "")).toBe("2026-03-02");
  expect(archiveDate("20260302", "140000", "-0600")).toBe(
    "2026-03-02T14:00:00-06:00",
  );
});
