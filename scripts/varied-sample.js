// Offline build using the same Part 10 writer as art-samples.js.
import { part10 } from "../../le3d/dicom";
import { syntheticUid } from "../src/fixtures";
import { gzipSync, gunzipSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { parseDicom } from "dicom-parser";
import art from "../data/art.json";
const id = "art-example-varied",
  accession = "ARTMIX01";
const study = {
  id,
  accession,
  description: "Projections and color sequence",
  studyDate: "2026-07-05",
  studyTime: "12:00:00",
  site: "Section Studies",
  report: {
    reason: "Check a study with multiple modalities.",
    findings: "Three projections and a 16-frame color sequence.",
    impression: "Synthetic projection and motion test.",
  },
  series: [],
};
const chunks = [];
for (const [i, source] of art.slice(2).entries()) {
  const n = i + 1;
  const packed = gunzipSync(readFileSync("data/" + source.id + ".gz"));
  const frames = [];
  for (let pos = 0; pos < packed.length;) {
    const len = packed.readUInt32LE(pos);
    pos += 4;
    frames.push(packed.subarray(pos, pos + len));
    pos += len;
  }
  const group = { ...source.series[0], number: n };
  if (i) {
    group.sopClass += ".4";
    group.instances = 1;
    group.description = "Color sequence";
  }
  study.series.push(group);
  for (let j = 1; j <= group.instances; j++) {
    const uid = syntheticUid(id, n, j);
    const ds = parseDicom(frames[j - 1]);
    const tags = new Map();
    for (const [key, e] of Object.entries(ds.elements)) {
      const tag = parseInt(key.slice(1), 16);
      if (tag > 0x0002ffff)
        tags.set(tag, [
          tag,
          e.vr,
          e.vr === "US"
            ? ds.uint16(key)
            : ds.byteArray.subarray(e.dataOffset, e.dataOffset + e.length),
        ]);
    }
    for (const [key, value] of Object.entries({
      x00080016: group.sopClass,
      x00080018: uid,
      x00080050: accession,
      x00081030: study.description,
      x0008103e: group.description,
      x0020000d: syntheticUid(id),
      x0020000e: syntheticUid(id, n),
      x00200010: accession,
      x00200011: String(n),
      x00200013: String(j),
      x00200052: syntheticUid(id, "frame"),
      x00080020: "20260705",
      x00080021: "20260705",
      x00080023: "20260705",
    })) {
      const tag = parseInt(key.slice(1), 16);
      if (tags.has(tag)) tags.get(tag)[2] = value;
    }
    if (i) {
      for (const tag of [
        0x00180050, 0x00180088, 0x00200032, 0x00200037, 0x00280030, 0x00200052,
        0x00201040,
      ])
        tags.delete(tag);
      const pixels = Buffer.concat(
        frames.slice(152, 168).map((b) => {
          const e = parseDicom(b).elements.x7fe00010;
          return b.subarray(e.dataOffset, e.dataOffset + e.length);
        }),
      );
      for (const entry of [
        [0x00200020, "CS", ""],
        [0x00200060, "CS", ""],
        [0x00181063, "DS", "100"],
        [0x00280008, "IS", "16"],
        [0x00280009, "AT", Uint8Array.of(0x18, 0, 0x63, 0x10)],
        [0x7fe00010, "OB", pixels],
      ])
        tags.set(entry[0], entry);
    }
    const file = part10(
      group.sopClass,
      uid,
      [...tags.values()].sort((a, b) => a[0] - b[0]),
    );
    const length = Buffer.alloc(4);
    length.writeUInt32LE(file.length);
    chunks.push(length, file);
  }
}
await Bun.write("data/" + id + ".gz", gzipSync(Buffer.concat(chunks)));
await Bun.write("data/varied.json", JSON.stringify(study, null, 2) + "\n");
