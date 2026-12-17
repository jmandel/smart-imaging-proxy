import { parseDicom, type DataSet } from "dicom-parser";
import { encode } from "fast-png";

// The bundled files are uncompressed Explicit VR Little Endian.
// Keep this deliberately separate from the external archive adapter.
function pixels(d: DataSet) {
  const p = d.elements.x7fe00010;
  return d.byteArray.subarray(p.dataOffset, p.dataOffset + p.length);
}

function serializeDataSet(d: DataSet, studyUrl?: string) {
  const entries: Record<string, unknown> = {};
  for (const key of Object.keys(d.elements).sort()) {
    if (key.startsWith("x0002") || key.endsWith("0000")) continue;
    const element = d.elements[key];
    const { vr, length } = element;
    const tag = key.slice(1).toUpperCase();
    if (!length) entries[tag] = { vr };
    else if (vr === "SQ") {
      entries[tag] = {
        vr,
        Value: (element.items ?? []).map((item) =>
          item.dataSet ? serializeDataSet(item.dataSet, studyUrl) : {},
        ),
      };
    } else if (key === "x7fe00010") {
      entries[tag] = studyUrl
        ? {
            vr,
            BulkDataURI:
              studyUrl +
              "/series/" +
              d.string("x0020000e") +
              "/instances/" +
              d.string("x00080018") +
              (Number(d.string("x00280008")) > 1 ? "/bulkdata" : "/frames/1"),
          }
        : { vr };
    } else if (vr === "AT") {
      entries[tag] = {
        vr,
        Value: [
          d.uint16(key, 0)!.toString(16).padStart(4, "0") +
            d.uint16(key, 1)!.toString(16).padStart(4, "0"),
        ],
      };
    } else if (vr === "US") {
      entries[tag] = {
        vr,
        Value: Array.from({ length: length / 2 }, (_, i) => d.uint16(key, i)),
      };
    } else {
      const text = d.string(key)!;
      const values =
        vr === "ST" || vr === "LT" || vr === "UT" ? [text] : text.split("\\");
      entries[tag] = {
        vr,
        Value: values.map((v) =>
          vr === "PN"
            ? { Alphabetic: v }
            : vr === "DS" || vr === "IS"
              ? Number(v)
              : v,
        ),
      };
    }
  }
  return entries;
}

export function dicomJson(file: Uint8Array, studyUrl?: string) {
  return serializeDataSet(parseDicom(file), studyUrl);
}

function dataset(file: Uint8Array, studyUrl: string) {
  return dicomJson(file, studyUrl);
}

function png(d: DataSet) {
  const width = d.uint16("x00280011")!,
    height = d.uint16("x00280010")!;
  const raw = pixels(d);
  if (d.string("x00280004") === "RGB")
    return encode({
      width,
      height,
      channels: 3,
      depth: 8,
      data: raw.subarray(0, width * height * 3),
    });
  const center = d.floatString("x00281050")!,
    window = d.floatString("x00281051")!;
  const slope = d.floatString("x00281053") ?? 1,
    intercept = d.floatString("x00281052") ?? 0;
  const signed = d.uint16("x00280103") === 1;
  const view = new DataView(raw.buffer, raw.byteOffset, raw.length);
  const data = new Uint8ClampedArray(width * height);
  for (let i = 0; i < data.length; i++) {
    const value = signed
      ? view.getInt16(i * 2, true)
      : view.getUint16(i * 2, true);
    data[i] =
      (255 * (value * slope + intercept - center + window / 2)) / (window - 1);
  }
  return encode({
    width,
    height,
    channels: 1,
    depth: 8,
    data: new Uint8Array(data.buffer),
  });
}

export async function representation(
  files: Uint8Array[],
  studyUrl: string,
  media: string,
  frame: number | "all" = 1,
) {
  const headers = {
    "Cache-Control": "no-store",
    Vary: "Accept",
    "Content-Type": media,
  };
  if (media === "application/dicom+json")
    return Response.json(
      files.map((file) => dataset(file, studyUrl)),
      { headers },
    );
  const d = parseDicom(files[0]);
  if (media === "multipart/related") {
    const boundary = crypto.randomUUID();
    headers["Content-Type"] =
      'multipart/related; type="application/octet-stream"; boundary=' +
      boundary;
    const frames = Number(d.string("x00280008") || 1);
    if (
      frame !== "all" &&
      (!Number.isSafeInteger(frame) || frame < 1 || frame > frames)
    )
      return new Response(null, { status: 404 });
    const bytes = pixels(d);
    const stride =
      (d.uint16("x00280010")! *
        d.uint16("x00280011")! *
        d.uint16("x00280002")! *
        d.uint16("x00280100")!) /
      8;
    const raw =
      frame === "all"
        ? bytes
        : bytes.subarray((frame - 1) * stride, frame * stride);
    return new Response(
      new Blob([
        "--" + boundary + "\r\nContent-Type: application/octet-stream\r\n\r\n",
        new Uint8Array(raw),
        "\r\n--" + boundary + "--\r\n",
      ]),
      { headers },
    );
  }
  const image = png(d);
  return new Response(
    new Uint8Array(
      media === "image/jpeg"
        ? await new Bun.Image(image).jpeg({ quality: 90 }).bytes()
        : image,
    ),
    { headers },
  );
}
