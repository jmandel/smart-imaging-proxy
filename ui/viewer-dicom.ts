import { rle, pixelBytes } from "./transfer";
const encoder = new TextEncoder(),
  decoder = new TextDecoder();
export type Part = {
  bytes: Uint8Array<ArrayBuffer>;
  type: string;
  syntax?: string;
  header?: ReturnType<typeof import("./image-identity").headers>;
  label?: string;
  traceId?: string;
};
function fail(message: string): never {
  throw new Error(message);
}
export function multipart(
  bytes: Uint8Array<ArrayBuffer>,
  type: string,
  media = "application/dicom",
): Part[] {
  const match = /boundary\s*=\s*(?:"([^"]+)"|([^;\s]+))/i.exec(type);
  if (!match) {
    if (
      media === "application/dicom" &&
      /^application\/dicom(?:;|$)/i.test(type)
    )
      return [{ bytes, type }];
    fail("Expected multipart DICOM with a boundary.");
  }
  const marker = encoder.encode("--" + (match[1] || match[2]));
  function locate(start: number) {
    for (
      let i = bytes.indexOf(45, start);
      i >= 0;
      i = bytes.indexOf(45, i + 1)
    ) {
      if (
        (!i || bytes[i - 1] === 10) &&
        marker.every((v, j) => v === bytes[i + j])
      )
        return i;
    }
    fail("Incomplete multipart response.");
  }
  let start = locate(0);
  const result = [];
  while (bytes[start + marker.length] !== 45) {
    const next = locate(start + marker.length);
    const end = next - (bytes[next - 2] === 13 ? 2 : 1);
    const h = start + marker.length;
    const head = decoder.decode(bytes.subarray(h, Math.min(h + 8192, end)));
    const sep = /\r?\n\r?\n/.exec(head);
    const header = head
      .slice(0, sep?.index)
      .match(/content-type:\s*([^\r\n]+)/i);
    if (
      !sep ||
      !header ||
      header[1].split(";")[0].trim().toLowerCase() !== media
    )
      fail("Expected " + media + " on every part.");
    result.push({
      bytes: bytes.subarray(h + sep.index + sep[0].length, end),
      type: header[1],
    });
    start = next;
  }
  return result;
}
// Small preview decoder for the sample files: unsigned monochrome or RGB in Explicit VR Little Endian or RLE Lossless.
export type WindowLevel = { center: number; width: number };
export type DecodedInfo = {
  pixels: ImageData;
  defaultWindow?: WindowLevel;
  modality?: string;
  isMonochrome: boolean;
  slope: number;
  intercept: number;
};
type CachedFrame = Omit<DecodedInfo, "pixels"> &
  (
    | {
        isMonochrome: true;
        raw: Uint16Array;
        x: number;
        y: number;
        defaultWindow: WindowLevel;
      }
    | { isMonochrome: false; pixels: ImageData }
  );
const cache = new WeakMap<Part, Map<number, CachedFrame>>();

export function decode(part: Part, frame = 0, windowLevel?: WindowLevel) {
  return decodeWithInfo(part, frame, windowLevel)?.pixels;
}

export function decodeWithInfo(
  part: Part,
  frame = 0,
  windowLevel?: WindowLevel,
): DecodedInfo | undefined {
  let frames = cache.get(part);
  let cached = frames?.get(frame);
  if (!cached) {
    cached = readFrame(part, frame);
    if (!cached) return;
    if (!frames) {
      frames = new Map();
      cache.set(part, frames);
    }
    frames.set(frame, cached);
  }
  if (!cached.isMonochrome) return cached;
  const { raw, x, y, defaultWindow, modality, slope, intercept } = cached;
  const { center, width: w } = windowLevel ?? defaultWindow;
  const width = Math.max(1, w);
  const low = (center - width / 2 - intercept) / slope;
  const high = low + Math.max(1, width - 1) / slope;
  const scale = 255 / (high - low || 1);
  const pixels = new ImageData(x, y);
  // Pack opaque grayscale RGBA in one write per pixel.
  const out = new Uint32Array(pixels.data.buffer);
  for (let j = 0; j < raw.length; j++) {
    const gray = Math.min(255, Math.max(0, (raw[j] - low) * scale + 0.5)) | 0;
    out[j] = 0xff000000 | (gray * 0x010101);
  }
  return {
    pixels,
    defaultWindow,
    modality,
    isMonochrome: true,
    slope,
    intercept,
  };
}

function readFrame(part: Part, frame: number): CachedFrame | undefined {
  let modality = part.header?.modality;
  let b = part.bytes;
  if (decoder.decode(b.subarray(128, 132)) !== "DICM") return;
  let dv = new DataView(b.buffer, b.byteOffset, b.length);
  const u16 = (i: number) => dv.getUint16(i, true);
  let center = NaN,
    width = NaN,
    intercept = 0,
    slope = 1;
  let frames = 1;
  let planar, x, y, bits, samples, photo, signed;
  for (let i = 132; i + 8 <= b.length;) {
    const tag = u16(i) * 65536 + u16(i + 2);
    const vr = String.fromCharCode(b[i + 4], b[i + 5]);
    const long = [
      "OB",
      "OD",
      "OF",
      "OL",
      "OV",
      "OW",
      "SQ",
      "UC",
      "UN",
      "UR",
      "UT",
    ].includes(vr);
    if (long && i + 12 > b.length) return;
    const length = long ? dv.getUint32(i + 8, true) : u16(i + 6);
    i += long ? 12 : 8;
    if (tag === 0x7fe00010 && part.syntax === rle) {
      try {
        const raw = pixelBytes(b);
        if (!raw) return;
        b = raw;
        dv = new DataView(b.buffer, b.byteOffset, b.length);
        i = 0;
        planar = 0;
      } catch {
        return;
      }
    } else if (i + length > b.length) return;
    const text = () =>
      decoder
        .decode(b.subarray(i, i + length))
        .replace(/\0/g, "")
        .trim();
    if (tag === 0x00020010) {
      part.syntax = text();
      if (part.syntax !== "1.2.840.10008.1.2.1" && part.syntax !== rle) return;
    }
    if (length === 2) {
      if (tag === 0x00280006) planar = u16(i);
      if (tag === 0x00280010) y = u16(i);
      if (tag === 0x00280011) x = u16(i);
      if (tag === 0x00280100) bits = u16(i);
      if (tag === 0x00280002) samples = u16(i);
      if (tag === 0x00280103) signed = u16(i);
    }
    if (tag === 0x00080060) modality = text() || modality;
    if (tag === 0x00280008) frames = Number(text());
    if (tag === 0x00280004) photo = text();
    if (tag === 0x00281050) center = parseFloat(text());
    if (tag === 0x00281051) width = parseFloat(text());
    if (tag === 0x00281052) intercept = parseFloat(text());
    if (tag === 0x00281053) slope = parseFloat(text());
    if (tag === 0x7fe00010) {
      if (
        !Number.isSafeInteger(frames) ||
        frame < 0 ||
        frame >= frames ||
        !x ||
        !y ||
        !bits ||
        !samples
      )
        return;
      const stride = (x * y * samples * bits) / 8;
      if (frames > 1) {
        if (
          part.syntax === rle ||
          stride * frames > length ||
          !Number.isInteger(stride)
        )
          return;
        i += frame * stride;
      }
      if (
        x &&
        y &&
        x * y <= 16000000 &&
        samples === 3 &&
        planar === 0 &&
        bits === 8 &&
        !signed &&
        photo === "RGB" &&
        b.length - i >= 3 * x * y &&
        (part.syntax === rle ||
          length === 3 * x * y * frames + ((3 * x * y * frames) % 2))
      ) {
        const pixels = new ImageData(x, y);
        for (let j = 0; j < x * y; j++) {
          pixels.data[4 * j] = b[i + 3 * j];
          pixels.data[4 * j + 1] = b[i + 3 * j + 1];
          pixels.data[4 * j + 2] = b[i + 3 * j + 2];
          pixels.data[4 * j + 3] = 255;
        }
        return { pixels, modality, isMonochrome: false, slope, intercept };
      }
      if (
        !x ||
        !y ||
        x * y > 16000000 ||
        samples !== 1 ||
        signed ||
        photo !== "MONOCHROME2" ||
        bits !== 16 ||
        length < x * y * 2
      )
        return;
      const raw = new Uint16Array(x * y);
      const useHeader = Number.isFinite(center) && width >= 1 && slope > 0;
      let min = 65535,
        max = 0;
      for (let j = 0; j < raw.length; j++) {
        raw[j] = u16(i + 2 * j);
        if (!useHeader) {
          min = Math.min(min, raw[j]);
          max = Math.max(max, raw[j]);
        }
      }
      if (!(slope > 0)) slope = 1;
      const defaultWindow = useHeader
        ? { center, width }
        : {
            center: Math.round(((min + max) / 2) * slope + intercept),
            width: Math.max(1, Math.round((max - min) * slope)),
          };
      return {
        raw,
        x,
        y,
        defaultWindow,
        modality,
        isMonochrome: true,
        slope,
        intercept,
      };
    }
    i += length;
  }
}
