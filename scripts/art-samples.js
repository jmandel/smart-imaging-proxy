// Offline build only. Check out jmandel/le3d at b6c99d3 beside this repository.
import { makeStudy } from "../../le3d/imaging";
import { series, part10 } from "../../le3d/dicom";
import lib from "../../le3d/editions.json";
import colors from "../../le3d/colors.json";
import { syntheticUid } from "../src/fixtures";
import parser from "dicom-parser";
import { gzipSync } from "node:zlib";
const samples = [
  [
    lib.CT[4],
    "CT-05",
    "Watch the blocks change height across 96 angled sections.",
  ],
  [
    lib.MR[1],
    "MR-02",
    "Switch between T1 and T2 at the same slice. The contours match and the signal changes.",
  ],
  [lib.XR[0], "XR-01", "Compare three projections of the same woven rods."],
  [
    colors[0],
    "RGB-01",
    "Scroll through the rotating strands. The stack contains 320 full-color sections.",
  ],
];
const manifest = [],
  cards = [];
for (const [o, key, caption] of samples) {
  const id = "art-example-" + key.toLowerCase() + "-v3",
    accession = "ART" + key.replace("-", ""),
    date = "2026070" + (manifest.length + 1);
  const rgb = o.mod === "RGB";
  const groups = rgb
    ? [{ frames: Object.values(series(o)), label: "Color" }]
    : makeStudy(o);
  const description = o.name;
  const study = {
    id,
    description,
    accession,
    studyDate: date.slice(0, 4) + "-" + date.slice(4, 6) + "-" + date.slice(6),
    studyTime: "12:00:00",
    site: "Section Studies",
    report: {
      reason: "Test DICOM retrieval with synthetic geometry.",
      findings: caption,
      impression: "Synthetic test pattern. " + caption,
    },
    series: [],
  };
  const chunks = [];
  for (const [j, g] of groups.entries()) {
    const number = j + 1,
      desc = o.name + " / " + g.label;
    const first = parser.parseDicom(g.frames[0]),
      sop = first.string("x00080016");
    study.series.push({
      number,
      modality: first.string("x00080060"),
      sopClass: sop,
      description: desc,
      instances: g.frames.length,
    });
    for (const [k, b] of g.frames.entries()) {
      const instance = syntheticUid(id, number, k + 1);
      const changes = {
        x00080018: instance,
        x00080050: accession,
        x00081030: description,
        x0008103e: desc,
        x00100010: "Example^Art",
        x00100020: "AEXAMPLE01",
        x00100030: "19900607",
        x00100040: "O",
        x0020000d: syntheticUid(id),
        x0020000e: syntheticUid(id, number),
        x00200052: syntheticUid(id, "frame"),
        x00200010: accession,
        x00200011: String(number),
        x00080201: "-0500",
      };
      for (const i of [0, 1, 3]) {
        changes["x0008002" + i] = date;
        changes["x0008003" + i] = "120000";
      }
      const ds = parser.parseDicom(b);
      const entries = Object.entries(ds.elements)
        .filter(([tag]) => tag > "x0002ffff")
        .map(([tag, e]) => [
          parseInt(tag.slice(1), 16),
          e.vr,
          changes[tag] ??
            (e.vr === "US"
              ? ds.uint16(tag)
              : b.subarray(e.dataOffset, e.dataOffset + e.length)),
        ]);
      const file = part10(sop, instance, entries);
      const len = Buffer.alloc(4);
      len.writeUInt32LE(file.length);
      chunks.push(len, file);
    }
  }
  await Bun.write("data/" + id + ".gz", gzipSync(Buffer.concat(chunks)));
  cards.push({
    depth: rgb
      ? Math.floor(((o.depth + 0.5) * groups[0].frames.length) / 192)
      : o.depth,
    labels: study.series.map((s) => s.description),
  });
  manifest.push(study);
}
await Bun.write("data/art.json", JSON.stringify(manifest, null, 2) + "\n");
await Bun.write("ui/art-cards.json", JSON.stringify(cards, null, 2) + "\n");
