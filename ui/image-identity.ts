import { parseDicom } from "dicom-parser";
import type { Part } from "./viewer-dicom";
type Series = {
  uid: string;
  number?: number;
  description?: string;
  modality?: { code?: string };
  instance?: { uid: string; number?: number }[];
};
export function headers(bytes: Uint8Array) {
  const d = parseDicom(bytes, { untilTag: "x7fe00010" });
  const str = (tag: string) => d.string("x" + tag)?.trim();
  const vector = (tag: string, n: number) => {
    const a = str(tag)
      ?.split("\\")
      .map((x) => (x.trim() ? Number(x) : NaN));
    return a?.length === n && a.every(Number.isFinite) ? a : undefined;
  };
  return {
    study: str("0020000d"),
    series: str("0020000e"),
    sop: str("00080018"),
    sopClass: str("00080016"),
    syntax: str("00020010"),
    modality: str("00080060"),
    number: str("00200013"),
    seriesNumber: str("00200011"),
    description: str("0008103e"),
    date: str("00080020"),
    accession: str("00080050"),
    position: vector("00200032", 3),
    orientation: vector("00200037", 6),
    reference: str("00200052"),
    frames: Number(str("00280008") || 1),
    rows: d.uint16("x00280010"),
    columns: d.uint16("x00280011"),
    photo: str("00280004"),
    bits: d.uint16("x00280100"),
    stored: d.uint16("x00280101"),
    highBit: d.uint16("x00280102"),
    representation: d.uint16("x00280103"),
    samples: d.uint16("x00280002"),
    planar: d.uint16("x00280006"),
    spacing: vector("00280030", 2),
    windowCenter: str("00281050"),
    windowWidth: str("00281051"),
    slope: str("00281053"),
    intercept: str("00281052"),
  };
}
export function orderImages(
  parts: Part[],
  study: string,
  series: Series[],
  requestedSeries?: string,
  requestedInstance?: string,
) {
  const groups = new Map(
    series.map((group, index) => [
      group.uid,
      { group, index, items: new Map(group.instance?.map((x) => [x.uid, x])) },
    ]),
  );
  const buckets = new Map<string, Part[]>();
  for (const part of parts) {
    const h = (part.header ??= headers(part.bytes));
    if (
      !h.study ||
      h.study !== study ||
      !h.series ||
      !h.sop ||
      (requestedSeries && h.series !== requestedSeries) ||
      (requestedInstance && h.sop !== requestedInstance)
    )
      throw Error(
        "The returned DICOM identifiers do not match the requested study, series or instance. Preview stopped.",
      );
    const match = groups.get(h.series);
    const item = match?.items.get(h.sop);
    part.syntax = h.syntax;
    part.label = [
      match?.group.description?.replace(/^SYNTHETIC: /i, "") ||
        h.description ||
        "Series " + (h.seriesNumber || match?.group.number || h.series),
      h.number || item?.number || h.sop,
    ].join(" · ");
    const bucket = buckets.get(h.series) ?? [];
    bucket.push(part);
    buckets.set(h.series, bucket);
  }
  return [...buckets.entries()]
    .sort(
      ([a], [b]) =>
        (groups.get(a)?.index ?? Infinity) - (groups.get(b)?.index ?? Infinity),
    )
    .flatMap(([, files]) => {
      const first = files[0].header!,
        o = first.orientation;
      const samePlane =
        o &&
        files.every(
          ({ header: h }) =>
            h?.position &&
            h.reference === first.reference &&
            h.orientation?.every((n, i) => Math.abs(n - o[i]) < 0.0001),
        );
      if (samePlane) {
        const normal = [
          o[1] * o[5] - o[2] * o[4],
          o[2] * o[3] - o[0] * o[5],
          o[0] * o[4] - o[1] * o[3],
        ];
        const distance = (p: Part) =>
          p.header!.position!.reduce((sum, n, i) => sum + n * normal[i], 0);
        if (
          Math.abs(Math.hypot(...normal) - 1) < 0.001 &&
          new Set(files.map(distance)).size === files.length
        )
          return files.sort((a, b) => distance(a) - distance(b));
      }
      if (files.every((p) => Number.isFinite(Number(p.header?.number))))
        files.sort(
          (a, b) => Number(a.header?.number) - Number(b.header?.number),
        );
      return files;
    });
}
