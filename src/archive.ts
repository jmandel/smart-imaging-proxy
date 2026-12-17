import { parseDicom } from "dicom-parser";
import { multipart } from "../ui/viewer-dicom";
import { EVRLE } from "./fixtures";
import type { Config } from "./types";

type Archive = NonNullable<Config["archive"]>;
type Attributes = Record<string, { Value?: (number | string)[] }>;
export interface Series {
  uid: string;
  description?: string;
  number?: number;
  modality: { system: string; code: string };
  numberOfInstances: number;
  instance: {
    uid: string;
    number?: number;
    sopClass: { system: string; code: string };
  }[];
}
function check(ok: unknown): asserts ok {
  if (!ok) throw Error("Invalid or incomplete DICOMweb response");
}
function validUID(value: string) {
  check(value.length <= 64 && /^\d+(?:\.\d+)+$/.test(value));
  return value;
}
const text = (row: Attributes, key: string) =>
  String(row[key]?.Value?.[0] ?? "").trim();
function number(row: Attributes, key: string) {
  const value = Number(text(row, key));
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

// The router allowlists the configured origin. Never reuse request headers,
// redirect the service credential, or trust addresses from DICOM metadata.
async function read(
  a: Archive,
  suffix: string,
  accept: string,
  limit: number,
  onStatus?: (status: number) => void,
) {
  const headers = new Headers({ Accept: accept });
  if (a.credential) headers.set("Authorization", "Bearer " + a.credential);
  const url =
    a.base.replace(/\/$/, "") + "/studies/" + validUID(a.study) + suffix;
  const started = performance.now();
  const res = await fetch(url, {
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(30000),
  });
  onStatus?.(res.status);
  a.trace?.(
    "Archive " +
      (suffix === "/metadata" ? "metadata" : "retrieval") +
      " · " +
      res.status +
      " · " +
      Math.round(performance.now() - started) +
      " ms",
  );
  check(res.status === 200 && res.body);
  let total = 0;
  const chunks: Uint8Array[] = [];
  const reader = res.body.getReader();
  while (true) {
    const { value: chunk, done } = await reader.read();
    if (done) break;
    total += chunk.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw Error("Archive response too large");
    }
    chunks.push(chunk);
  }
  return {
    type: res.headers.get("content-type") || "",
    bytes: Buffer.concat(chunks),
  };
}

export function archiveDate(date: string, time: string, zone: string) {
  if (!/^\d{8}$/.test(date)) return;
  const day = date.slice(0, 4) + "-" + date.slice(4, 6) + "-" + date.slice(6);
  const d = new Date(day);
  if (!Number.isFinite(d.valueOf()) || !d.toISOString().startsWith(day)) return;
  if (
    !/^([01]\d|2[0-3])[0-5]\d[0-5]\d(?:\.\d{1,6})?$/.test(time) ||
    !/^[-+](?:(?:0\d|1[0-3])[0-5]\d|1400)$/.test(zone)
  )
    return day;
  return (
    day +
    "T" +
    time.slice(0, 2) +
    ":" +
    time.slice(2, 4) +
    ":" +
    time.slice(4) +
    zone.slice(0, 3) +
    ":" +
    zone.slice(3)
  );
}
export async function inventory(
  a: Archive,
  onStatus?: (status: number) => void,
) {
  const response = await read(
    a,
    "/metadata",
    "application/dicom+json",
    16 << 20,
    onStatus,
  );
  check(/^application\/(dicom\+)?json\b/i.test(response.type));
  const rows: Attributes[] = JSON.parse(response.bytes.toString("utf8"));
  check(Array.isArray(rows) && rows.length);
  const groups = new Map<string, Series>();
  const seen = new Set<string>();
  for (const row of rows) {
    check(
      text(row, "0020000D") === a.study &&
        text(row, "00100020") === text(rows[0], "00100020"),
    );
    const uid = validUID(text(row, "0020000E"));
    const sop = validUID(text(row, "00080018"));
    const modality = text(row, "00080060");
    check(modality && !seen.has(sop));
    seen.add(sop);
    const group: Series = groups.get(uid) ?? {
      uid,
      description: text(row, "0008103E") || undefined,
      number: number(row, "00200011"),
      modality: {
        system: "http://dicom.nema.org/resources/ontology/DCM",
        code: modality,
      },
      numberOfInstances: 0,
      instance: [],
    };
    group.instance.push({
      uid: sop,
      number: number(row, "00200013"),
      sopClass: {
        system: "urn:ietf:rfc:3986",
        code: "urn:oid:" + validUID(text(row, "00080016")),
      },
    });
    group.numberOfInstances++;
    groups.set(uid, group);
  }
  return {
    patientId: text(rows[0], "00100020"),
    uid: a.study,
    id: a.study,
    description: text(rows[0], "00081030") || undefined,
    accession: text(rows[0], "00080050") || undefined,
    started: archiveDate(
      text(rows[0], "00080020"),
      text(rows[0], "00080030"),
      text(rows[0], "00080201"),
    ),
    series: [...groups.values()],
  };
}

// Rebuild the multipart envelope locally. Before releasing any bytes, verify
// each PS3.10 file against the exact authorized study, series and instance set.
export async function objectsFromArchive(
  a: Archive,
  series: Series[],
  patientId: string,
  group?: string,
  instance?: string,
) {
  const expected = new Map(
    series.flatMap((s) =>
      s.instance
        .filter((i) => !instance || i.uid === instance)
        .map((i) => [i.uid, s.uid] as const),
    ),
  );
  const suffix =
    (group ? "/series/" + validUID(group) : "") +
    (instance ? "/instances/" + validUID(instance) : "");
  const { type, bytes } = await read(
    a,
    suffix,
    'multipart/related; type="application/dicom"; transfer-syntax=' + EVRLE,
    128 << 20,
  );
  check(/^multipart\/related\b|^application\/dicom\b/i.test(type));
  const files = multipart(
    new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    type,
  );
  for (const file of files) {
    const dicom = parseDicom(file.bytes);
    const sop = dicom.string("x00080018");
    check(!patientId || dicom.string("x00100020") === patientId);
    check(sop === dicom.string("x00020003"));
    check(
      dicom.string("x00020010") === EVRLE &&
        dicom.string("x0020000d") === a.study,
    );
    check(
      sop &&
        expected.has(sop) &&
        expected.get(sop) === dicom.string("x0020000e"),
    );
    expected.delete(sop);
  }
  check(!expected.size);
  return files.map((file) => file.bytes);
}
