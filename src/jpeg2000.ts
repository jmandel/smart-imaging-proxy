import { parseDicom } from "dicom-parser";
import { encode, LONG_VRS, syntheticUid } from "./fixtures";

export const lossless = "1.2.840.10008.1.2.4.90",
  general = "1.2.840.10008.1.2.4.91";

interface Encoder {
  getDecodedBuffer(info: {
    width: number;
    height: number;
    bitsPerSample: number;
    componentCount: number;
    isSigned: boolean;
  }): Uint8Array;
  setQuality(lossless: boolean, layers: number): void;
  setCompressionRatio(layer: number, ratio: number): void;
  encode(): void;
  getEncodedBuffer(): Uint8Array;
  delete(): void;
}
type Codec = { J2KEncoder: new () => Encoder };
let ready: Promise<Codec> | undefined;
export function codec(): Promise<Codec> {
  return (ready ??= require("@cornerstonejs/codec-openjpeg/wasmjs")({
    print: () => {},
  }) as Promise<Codec>);
}

// Only the immutable single-frame fixtures go through the encoder. Preserve
// original attributes verbatim except for the tags changed by transcoding.
export function jpeg2000(file: Uint8Array, ts: string, library: Codec) {
  const d = parseDicom(file);
  const px = d.elements.x7fe00010;
  const raw = file.subarray(px.dataOffset, px.dataOffset + px.length);
  const reversible = ts === lossless;
  const encoder = new library.J2KEncoder();
  let stream: Buffer;
  try {
    encoder
      .getDecodedBuffer({
        width: d.uint16("x00280011")!,
        height: d.uint16("x00280010")!,
        bitsPerSample: d.uint16("x00280101")!,
        componentCount: d.uint16("x00280002")!,
        isSigned: !!d.uint16("x00280103"),
      })
      .set(raw);
    encoder.setQuality(reversible, 1);
    encoder.setCompressionRatio(0, reversible ? 0 : 10);
    encoder.encode();
    stream = Buffer.from(encoder.getEncodedBuffer());
    if (
      stream.readUInt16BE(0) !== 0xff4f ||
      stream.readUInt16BE(stream.length - 2) !== 0xffd9
    )
      throw Error("Incomplete JPEG 2000 codestream");
  } finally {
    encoder.delete();
  }
  const attrs = new Map<string, Uint8Array>();
  for (const [key, e] of Object.entries(d.elements)) {
    const start = e.dataOffset - (LONG_VRS.has(e.vr || "") ? 12 : 8);
    attrs.set(key, file.subarray(start, e.dataOffset + e.length));
  }
  function set(key: string, vr: string, value: string | Uint8Array) {
    attrs.set(
      key,
      encode([
        parseInt(key.slice(1, 5), 16),
        parseInt(key.slice(5), 16),
        vr,
        value,
      ]),
    );
  }
  set("x00020010", "UI", ts);
  if (d.uint16("x00280002") === 3)
    set("x00280004", "CS", reversible ? "YBR_RCT" : "YBR_ICT");
  if (!reversible) {
    const uid = syntheticUid(d.string("x00080018")!, "lossy-j2k-10-v1");
    set("x00020003", "UI", uid);
    set("x00080018", "UI", uid);
    set(
      "x00080008",
      "CS",
      d.string("x00080008")!.replace(/^[^\\]+/, "DERIVED"),
    );
    set("x00282110", "CS", "01");
    set("x00282112", "DS", (raw.length / stream.length).toFixed(4));
    set("x00282114", "CS", "ISO_15444_1");
  }
  const length = Buffer.alloc(4);
  length.writeUInt32LE(
    [...attrs].reduce(
      (n, [k, v]) =>
        n + (k.startsWith("x0002") && k !== "x00020000" ? v.length : 0),
      0,
    ),
  );
  set("x00020000", "UL", length);
  const header = Buffer.from(
    "e07f10004f420000fffffffffeff00e000000000feff00e000000000",
    "hex",
  );
  const pad = Buffer.alloc(stream.length % 2);
  header.writeUInt32LE(stream.length + pad.length, 24);
  attrs.set(
    "x7fe00010",
    Buffer.concat([
      header,
      stream,
      pad,
      Buffer.from("feffdde000000000", "hex"),
    ]),
  );
  return Buffer.concat([
    file.subarray(0, 132),
    ...Array.from(attrs.keys())
      .sort()
      .map((k) => attrs.get(k)!),
  ]);
}
