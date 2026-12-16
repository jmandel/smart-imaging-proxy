import { test, expect } from "bun:test";
import { config, openStore } from "../src/config";
import { imaging, releasedStudies } from "../src/imaging";
import { compressInstance } from "../src/rle";
import { studyContext } from "../src/context";
import {
  planChecks,
  runRetrievalChecks,
  type Evidence,
  type CheckFinding,
} from "../ui/retrieval-checks";
import {
  pixelBytes,
  variants,
  titles,
  standard,
  anySyntax,
  explicit,
  rle,
} from "../ui/transfer";

const db = openStore(":memory:");
const c = config("http://localhost/s/demo", db.get("demo")!);
db.close();
const grant = {
  client_id: "client",
  scope: "patient/ImagingStudy.rs",
  patient: c.patientBase + "/Patient/" + c.patient,
  exp: Date.now() / 1000 + 300,
};
const study = releasedStudies(c, grant)[0],
  group = study.series[0];
const root =
  c.base +
  "/wado/" +
  studyContext(c, grant, study.uid) +
  "/studies/" +
  study.uid;
const target = {
  uid: study.uid,
  imaging: c.imagingBase,
  patient: c.patient,
  root,
  groups: [{ ...group, address: root }],
};
const get = (url: string, accept: string) =>
  imaging(new Request(url, { headers: { accept } }), c, grant);

async function exercise(fetch: typeof get) {
  const known = new Map<string, Evidence>();
  const plan = planChecks([target], known).filter(
    (x) => x.variant || x.title === "Instance",
  );
  const sent = new Set<string>();
  let results: CheckFinding[] = [];
  await runRetrievalChecks(
    plan,
    known,
    (url, accept) => {
      expect(sent.has(accept)).toBe(false);
      sent.add(accept);
      return fetch(url, accept);
    },
    (r) => (results = r),
  );
  expect(sent.size).toBe(Object.keys(variants).length + 1);
  await runRetrievalChecks(
    plan,
    known,
    async () => {
      throw Error("duplicate");
    },
    (r) => (results = r),
  );
  expect(results.every((r) => r.source === "Reused")).toBe(true);
  return (v: keyof typeof variants) =>
    results.find((x) => x.title === titles[v])!;
}

test("negotiation validates actual pixels, optional codec refusal and both preference orders", async () => {
  const result = await exercise(get);
  expect(result("compressed").detail).toContain("byte for byte");
  expect(result("weighted").detail).toContain("Received RLE");
  expect(result("reverse").detail).toContain("Received Explicit");
  expect(result("lossy").detail).toContain("New UID");
  expect(result("jpeg").detail).toContain("reversible");
  for (const v of Object.keys(variants) as (keyof typeof variants)[])
    expect(result(v).review).toBeFalsy();
});
test("detect a server ignoring preferences, exclusions and unsupported syntax requests", async () => {
  const result = await exercise((url, accept) =>
    get(url, accept === variants.compressed ? accept : anySyntax),
  );
  for (const v of ["weighted", "unsupported", "excluded", "lossy"] as const)
    expect(result(v).problem).toBe("Invalid response");
  expect(result("reverse").review).toBeFalsy();
});
test("fallback when a codec is unavailable and uncertainty for lossy-only exceptions", async () => {
  const fallback = await exercise((url, accept) =>
    accept === variants.compressed
      ? Promise.resolve(new Response(null, { status: 406 }))
      : get(url, accept === variants.weighted ? variants.native : accept),
  );
  expect(fallback("weighted").detail).toContain("fallback applies");
  expect(fallback("compressed").notExercised).toBe(true);
  const exception = await exercise((url, accept) =>
    accept === variants.native
      ? Promise.resolve(new Response(null, { status: 406 }))
      : get(
          url,
          accept === variants.default || accept === anySyntax
            ? variants.compressed
            : accept,
        ),
  );
  expect(exception("default").inconclusive).toBe(true);
  expect(exception("native").inconclusive).toBe(true);
});
test("known standard syntaxes and RLE round trips across the complete fixture catalog", () => {
  expect(standard(explicit)).toBe(true);
  expect(standard(rle)).toBe(true);
  expect(standard("1.2.840.10008.1.2.4.91")).toBe(true);
  expect(standard("1.2.840.10008.1.2.4.999")).toBe(false);
  expect(standard("2.25.123")).toBe(false);
  for (const patient of [c.patient, c.artPatient!]) {
    for (const s of releasedStudies(c, { ...grant, patient })) {
      for (const file of s.bytes.values()) {
        const native = pixelBytes(file)!,
          decoded = pixelBytes(compressInstance(file))!;
        expect(Buffer.compare(native, decoded)).toBe(0);
      }
    }
  }
}, 30000);

test("an unchanged UID with altered lossless pixels is detected", async () => {
  const result = await exercise(async (url, accept) => {
    const response = await get(url, accept);
    if (accept !== variants.native) return response;
    const bytes = await response.bytes();
    // Modify the final native pixel, leaving the multipart delimiter intact.
    const delimiter =
      "\r\n--" +
      response.headers.get("content-type")!.split("boundary=")[1] +
      "--\r\n";
    bytes[bytes.length - delimiter.length - 1] ^= 1;
    return new Response(bytes, { headers: response.headers });
  });
  expect(result("compressed").problem).toBe("Invalid response");
  expect(result("compressed").detail).toContain("pixels differ");
});

test("JPEG 2000 frames decode across every built-in study and only lossy derivatives change UID", async () => {
  const { parseDicom } = await import("dicom-parser");
  const { codec, jpeg2000, lossless, general } =
    await import("../src/jpeg2000");
  const lib = await codec();
  const Decoder = (
    lib as unknown as {
      J2KDecoder: new () => {
        getEncodedBuffer(length: number): Uint8Array;
        decode(): void;
        getIsReversible(): boolean;
        getDecodedBuffer(): Uint8Array;
        delete(): void;
      };
    }
  ).J2KDecoder;
  for (const patient of [c.patient, c.artPatient!]) {
    for (const study of releasedStudies(c, { ...grant, patient })) {
      const files = [...study.bytes.values()];
      const file = files[Math.floor(files.length / 2)];
      const original = parseDicom(file);
      for (const ts of [lossless, general]) {
        const encoded = jpeg2000(file, ts, lib);
        const dataset = parseDicom(encoded);
        expect(dataset.string("x00020010")).toBe(ts);
        expect(dataset.string("x00020003")).toBe(dataset.string("x00080018"));
        expect(dataset.string("x0020000d")).toBe(study.uid);
        const fragment = dataset.elements.x7fe00010.fragments![0];
        const decoder = new Decoder();
        try {
          decoder
            .getEncodedBuffer(fragment.length)
            .set(
              encoded.subarray(
                fragment.position,
                fragment.position + fragment.length,
              ),
            );
          decoder.decode();
          expect(decoder.getIsReversible()).toBe(ts === lossless);
          if (ts === lossless) {
            expect(dataset.string("x00080018")).toBe(
              original.string("x00080018"),
            );
            expect(
              Buffer.compare(decoder.getDecodedBuffer(), pixelBytes(file)!),
            ).toBe(0);
          } else {
            expect(dataset.string("x00080018")).not.toBe(
              original.string("x00080018"),
            );
            expect(dataset.string("x00282110")).toBe("01");
            expect(dataset.floatString("x00282112")).toBeGreaterThan(0);
            expect(dataset.string("x00282114")).toBe("ISO_15444_1");
            expect(dataset.string("x00080008")).toStartWith("DERIVED");
          }
        } finally {
          decoder.delete();
        }
      }
    }
  }
}, 30000);
