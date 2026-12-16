import { parseDicom } from "dicom-parser";

export const RLE = "1.2.840.10008.1.2.5";

// PS3.5 Annex G. Pack each row independently and pad each byte plane to
// even length. The bundled files are single-frame 16-bit gray or 8-bit RGB.
function segment(
  raw: Uint8Array,
  width: number,
  height: number,
  stride: number,
  offset: number,
) {
  const out: number[] = [];
  for (let row = 0; row < height; row++) {
    const at = (x: number) => raw[(row * width + x) * stride + offset];
    let x = 0;
    while (x < width) {
      const start = x++;
      while (x < width && x - start < 128 && at(x) === at(start)) x++;
      if (x - start >= 2) {
        out.push(257 - (x - start), at(start));
        continue;
      }
      while (
        x < width &&
        x - start < 128 &&
        (x + 1 === width || at(x) !== at(x + 1))
      )
        x++;
      out.push(x - start - 1);
      for (let j = start; j < x; j++) out.push(at(j));
    }
  }
  if (out.length % 2) out.push(0);
  return Uint8Array.from(out);
}

export function compressInstance(file: Uint8Array) {
  const d = parseDicom(file);
  const px = d.elements.x7fe00010;
  const rgb = d.string("x00280004") === "RGB";
  const planes = rgb ? [0, 1, 2] : [1, 0];
  const raw = file.subarray(px.dataOffset, px.dataOffset + px.length);
  const segments = planes.map((p) =>
    segment(
      raw,
      d.uint16("x00280011")!,
      d.uint16("x00280010")!,
      planes.length,
      p,
    ),
  );
  const header = Buffer.alloc(64);
  header.writeUInt32LE(planes.length);
  let size = 64;
  segments.forEach((s, i) => {
    header.writeUInt32LE(size, 4 + i * 4);
    size += s.length;
  });
  // Both transfer syntax UIDs have the same padded length. Keep the
  // original SOP instance, file meta group length and all non-pixel tags.
  const prefix = Buffer.from(file.subarray(0, px.dataOffset - 12));
  const ts = d.elements.x00020010;
  if (ts.length !== RLE.length + 1)
    throw Error("Unexpected fixture transfer syntax length");
  prefix.write(RLE + "\0", ts.dataOffset, "ascii");
  if (rgb) prefix.writeUInt16LE(1, d.elements.x00280006.dataOffset);
  // Undefined-length OB, empty Basic Offset Table, one fragment, delimiter.
  const start = Buffer.from(
    "e07f10004f420000fffffffffeff00e000000000feff00e000000000",
    "hex",
  );
  start.writeUInt32LE(size, 24);
  return Buffer.concat([
    prefix,
    start,
    header,
    ...segments,
    Buffer.from("feffdde000000000", "hex"),
    file.subarray(px.dataOffset + px.length),
  ]);
}
