import { parseDicom, type DataSet } from "dicom-parser";

export const explicit = "1.2.840.10008.1.2.1",
  rle = "1.2.840.10008.1.2.5";
const base = 'multipart/related; type="application/dicom"';
const ask = (uid: string) => base + "; transfer-syntax=" + uid;
export const anySyntax = ask("*");
export const variants = {
  native: ask(explicit),
  default: base,
  compressed: ask(rle),
  weighted: ask(explicit) + "; q=0.4, " + ask(rle) + "; q=1",
  reverse: ask(explicit) + "; q=1, " + ask(rle) + "; q=0.4",
  jpeg: ask("1.2.840.10008.1.2.4.90"),
  lossy: ask("1.2.840.10008.1.2.4.91"),
  unsupported: ask("2.25.272915174579311383912180526080634316642"),
  excluded: ask(explicit) + "; q=0, " + ask(rle) + "; q=0",
};
export type Variant = keyof typeof variants;
export const titles: Record<Variant, string> = {
  jpeg: "JPEG 2000 Lossless",
  lossy: "JPEG 2000 and lossy derivation",
  default: "Default transfer syntax",
  native: "Explicit uncompressed",
  compressed: "RLE Lossless",
  weighted: "Prefer lossless compression",
  reverse: "Prefer uncompressed",
  unsupported: "Unrecognized syntax",
  excluded: "Reject excluded syntaxes",
};
export function expectedRefusal(status: number, operation: string) {
  return (
    status === 406 &&
    [
      titles.excluded,
      titles.unsupported,
      titles.jpeg,
      titles.lossy,
      titles.compressed,
    ].some((title) => operation === "WADO-RS · " + title)
  );
}
export const evidenceKey = (url: string, accept: string) => url + "\n" + accept;

// PS3.6 Table A-1, including retired Transfer Syntax UIDs. Unknown UIDs
// need investigation (e.g. a newer standard), not a claim of private-only storage.
export function standard(uid: string) {
  return (
    /^1\.2\.840\.10008\.1\.2(\.(1(\.9[89])?|2|4\.(5\d|6[0-6]|70|8[01]|9[0-5]|10[0-6](\.1)?|10[78]|11[0-2]|20[1-5])|5|6\.[12]|7\.[123]|8\.1))?$/.test(
      uid,
    ) || uid === "1.2.840.10008.1.20"
  );
}
export function name(uid: string) {
  return uid === explicit
    ? "Explicit VR Little Endian"
    : uid === rle
      ? "RLE Lossless"
      : standard(uid)
        ? uid
        : "an unrecognized syntax";
}

// Decode a single-frame RLE image for preview and for independent comparison
// against the uncompressed response. Limit allocations even for external data.
function unpack(d: DataSet) {
  const width = d.uint16("x00280011")!,
    height = d.uint16("x00280010")!;
  const samples = d.uint16("x00280002")!,
    bytes = d.uint16("x00280100")! / 8;
  const count = samples * bytes,
    n = width * height;
  const px = d.elements.x7fe00010;
  if (
    !n ||
    !Number.isInteger(bytes) ||
    bytes < 1 ||
    !count ||
    count > 15 ||
    px.fragments?.length !== 1
  )
    throw Error("Unsupported RLE layout");
  const f = px.fragments[0];
  const b = d.byteArray.subarray(f.position, f.position + f.length);
  const view = new DataView(b.buffer, b.byteOffset, b.length);
  if (b.length < 64 || view.getUint32(0, true) !== count)
    throw Error("Invalid RLE segment count");
  const raw = new Uint8Array(n * count);
  for (let plane = 0; plane < count; plane++) {
    let p = view.getUint32(4 + 4 * plane, true);
    const end =
      plane + 1 === count ? b.length : view.getUint32(8 + 4 * plane, true);
    if (p < 64 || p >= end || end > b.length)
      throw Error("Invalid RLE offsets");
    const offset =
      Math.floor(plane / bytes) * bytes + bytes - 1 - (plane % bytes);
    let j = 0;
    while (p < end && j < n) {
      const code = b[p++];
      if (code === 128) continue;
      const run = code > 128 ? 257 - code : code + 1;
      if (j + run > n || p + (code > 128 ? 1 : run) > end)
        throw Error("Invalid RLE run");
      for (let i = 0; i < run; i++)
        raw[j++ * count + offset] = b[code > 128 ? p : p++];
      if (code > 128) p++;
    }
    if (j !== n) throw Error("Incomplete RLE segment");
  }
  return raw;
}
export function pixelBytes(file: Uint8Array) {
  const d = parseDicom(file);
  const px = d.elements.x7fe00010;
  if (!px || Number(d.string("x00280008") ?? 1) !== 1) return;
  const uid = d.string("x00020010");
  if (uid === rle) {
    const size =
      (d.uint16("x00280011")! *
        d.uint16("x00280010")! *
        d.uint16("x00280002")! *
        d.uint16("x00280100")!) /
      8;
    if (size > 64000000) return;
    return unpack(d);
  }
  if (uid !== explicit || d.uint16("x00280006") === 1) return;
  const n =
    (d.uint16("x00280011")! *
      d.uint16("x00280010")! *
      d.uint16("x00280002")! *
      d.uint16("x00280100")!) /
    8;
  if (!Number.isInteger(n) || !n || n > px.length) return;
  return new Uint8Array(d.byteArray.subarray(px.dataOffset, px.dataOffset + n));
}
