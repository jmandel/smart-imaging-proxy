import {
  anySyntax,
  explicit,
  rle,
  standard,
  name,
  variants,
  titles,
  evidenceKey,
  pixelBytes,
  type Variant,
} from "./transfer";
import { parseDicom } from "dicom-parser";
import { resolveEndpoint } from "./payload-checks";
import { multipart } from "./viewer-dicom";
import type { Finding } from "../src/checks";

type Item = { number?: number; uid: string; sopClass?: { code?: string } };
type Group = {
  number?: number;
  modality?: { code?: string };
  uid: string;
  instance?: Item[];
};
type Outcome = Pick<Finding, "detail" | "review"> & {
  image?: boolean;
  actual?: string;
  changedUid?: boolean;
  accepted?: string;
  digest?: string;
  loss?: {
    flag: boolean;
    derived: boolean;
    ratios: string[];
    methods: string[];
  };
  notApplicable?: boolean;
  notExercised?: boolean;
  requests?: number;
  inconclusive?: boolean;
  problem?: "Unsupported" | "Invalid response" | "Unavailable";
  metrics?: {
    files: number;
    seriesNumbers: number;
    badSeriesNumbers: number;
    instanceNumbers: number;
    badInstanceNumbers: number;
    accessions: number;
    badAccessions: number;
    multiframe: number;
    badFrames: number;
    dates: number;
    badDates: number;
    modalities: number;
    badModalities: number;
    syntaxErrors: number;
    unknown: number;
    classes: number;
    metaErrors: number;
    missing: number;
    extra: number;
    duplicates: number;
    unlistedClasses: number;
  };
};
const review = (detail: string): Outcome => ({ detail, review: true });
const inconclusive = (detail: string): Outcome => ({
  detail,
  inconclusive: true,
});
const syntax = /;\s*transfer-syntax\s*=\s*"?([\d.]+)"?(?=\s*(?:;|$))/i;

export function compareInventory(
  bytes: Uint8Array<ArrayBuffer>,
  type: string,
  study: string,
  groups: Group[],
  parsed?: ReturnType<typeof multipart>,
  context?: { accession?: string; started?: string },
): Outcome {
  if (
    !/^multipart\/related\s*;/i.test(type) ||
    !/;\s*type\s*=\s*"?application\/dicom"?(?=\s*(?:;|$))/i.test(type)
  )
    return review(
      "Expected multipart/related with type application/dicom. Check the response Content-Type.",
    );
  const parts = parsed ?? multipart(bytes, type);
  if (!parts.length)
    return review("The multipart body contains no DICOM files.");
  const expected = new Map<string, string | undefined>();
  const records = new Map<string, { group: Group; item: Item }>();
  const comparisons = {
    seriesNumbers: 0,
    badSeriesNumbers: 0,
    instanceNumbers: 0,
    badInstanceNumbers: 0,
    accessions: 0,
    badAccessions: 0,
    multiframe: 0,
    badFrames: 0,
    dates: 0,
    badDates: 0,
    modalities: 0,
    badModalities: 0,
  };
  let incomplete = !groups.length;
  for (const group of groups) {
    if (!group.uid || !group.instance?.length) incomplete = true;
    for (const item of group.instance ?? []) {
      const key = group.uid + "/" + item.uid;
      if (!item.uid || expected.has(key)) incomplete = true;
      records.set(key, { group, item });
      expected.set(key, item.sopClass?.code?.replace(/^urn:oid:/, ""));
    }
  }
  const seen = new Set<string>();
  let duplicates = 0,
    extra = 0,
    classes = 0,
    metaErrors = 0,
    unlistedClasses = 0,
    syntaxErrors = 0,
    unknown = 0,
    image = false;
  let actual: string | undefined, loss: Outcome["loss"];
  for (const part of parts) {
    const data = parseDicom(part.bytes, { untilTag: "x7fe00010" });
    if (data.string("x0020000d") !== study)
      return review(
        "A Study Instance UID differs from the requested study. Check the archive mapping.",
      );
    const accession = data.string("x00080050")?.trim(),
      date = data.string("x00080020");
    // A native multiframe file has one pixel element, padded once at the end.
    const frames = Number(data.string("x00280008") || 1);
    const px = data.elements.x7fe00010;
    if (
      frames !== 1 &&
      px &&
      data.string("x00020010") === explicit &&
      ["RGB", "MONOCHROME1", "MONOCHROME2"].includes(
        data.string("x00280004") || "",
      )
    ) {
      comparisons.multiframe++;
      const size = Math.ceil(
        (frames *
          data.uint16("x00280010")! *
          data.uint16("x00280011")! *
          data.uint16("x00280002")! *
          data.uint16("x00280100")!) /
          8,
      );
      if (
        !Number.isSafeInteger(frames) ||
        frames < 1 ||
        !Number.isSafeInteger(size) ||
        size <= 0 ||
        size + (size % 2) !== px.length
      )
        comparisons.badFrames++;
    }
    if (context?.accession && accession) {
      comparisons.accessions++;
      if (accession !== context.accession) comparisons.badAccessions++;
    }
    if (context?.started && /^\d{4}-\d\d-\d\d/.test(context.started) && date) {
      comparisons.dates++;
      if (context.started.slice(0, 10).replaceAll("-", "") !== date)
        comparisons.badDates++;
    }
    const instance = data.string("x00080018"),
      sopClass = data.string("x00080016");
    if (
      !instance ||
      !sopClass ||
      data.string("x00020003") !== instance ||
      data.string("x00020002") !== sopClass
    )
      metaErrors++;
    const key = data.string("x0020000e") + "/" + data.string("x00080018");
    const record = records.get(key);
    if (record) {
      const number = data.string("x00200011")?.trim(),
        instanceNumber = data.string("x00200013")?.trim(),
        modality = data.string("x00080060");
      if (number && /^\+?\d+$/.test(number)) {
        comparisons.seriesNumbers++;
        if (Number(number) !== record.group.number)
          comparisons.badSeriesNumbers++;
      }
      if (instanceNumber && /^\+?\d+$/.test(instanceNumber)) {
        comparisons.instanceNumbers++;
        if (Number(instanceNumber) !== record.item.number)
          comparisons.badInstanceNumbers++;
      }
      if (modality && record.group.modality?.code) {
        comparisons.modalities++;
        if (modality !== record.group.modality.code)
          comparisons.badModalities++;
      }
    }
    if (seen.has(key)) duplicates++;
    seen.add(key);
    if (!expected.has(key)) extra++;
    else if (!expected.get(key)) unlistedClasses++;
    else if (
      expected.get(key) &&
      expected.get(key) !== data.string("x00080016")
    )
      classes++;
    actual = data.string("x00020010");
    if (!actual || !standard(actual)) unknown++;
    if (parts.length === 1) loss = lossHistory(data);
    const declared = syntax.exec(part.type)?.[1];
    if (!declared || declared !== data.string("x00020010")) syntaxErrors++;
    image = !!(data.uint16("x00280010") && data.uint16("x00280011"));
  }
  const missing = [...expected.keys()].filter((k) => !seen.has(k)).length;
  const issues = [
    incomplete && "FHIR inventory is incomplete or repeated.",
    (extra || missing || duplicates) &&
      `${missing} missing, ${extra} unexpected, ${duplicates} duplicate. Check for changes in release policy, inventory or derived images.`,
    classes && `${classes} SOP class mismatches.`,
    metaErrors &&
      `${metaErrors} files have missing or inconsistent media storage SOP identifiers.`,
    syntaxErrors &&
      `${syntaxErrors} parts have a missing transfer-syntax header parameter or one that differs from the file.`,
  ].filter(Boolean);
  return {
    image,
    actual,
    loss,
    metrics: {
      ...comparisons,
      unknown,
      files: parts.length,
      syntaxErrors,
      classes,
      metaErrors,
      missing,
      extra,
      duplicates,
      unlistedClasses,
    },
    review: !!issues.length,
    detail: issues.length
      ? issues.join(" ")
      : `${parts.length} of ${expected.size} listed instances matched. Per-part transfer syntaxes agree with the files.`,
  };
}

const maxBytes = 128 * 1024 * 1024;
export async function read(
  response: Response,
  limit = maxBytes,
  onProgress?: (size: number) => void,
) {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      void reader.cancel();
      return;
    }
    chunks.push(value);
    onProgress?.(size);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}
type Inspect = (bytes: Uint8Array<ArrayBuffer>, type: string) => Outcome;
type Check = {
  title: string;
  area?: "Discovery" | "FHIR" | "DICOMweb";
  recommended?: boolean;
  address?: string;
  accept?: string;
  inspect?: Inspect;
  skip?: string;
  imageOf?: string;
  sample?: string;
  metadata?: Inspect;
  variant?: Variant;
  instanceUid?: string;

  studyUid?: string;
  paging?: Set<string>;
};
export type Evidence = Outcome & { requestId?: string; status: number };
export type Target = {
  lastUpdated?: string;
  accession?: string;
  accessionSystem?: string;
  started?: string;
  imaging: string;
  patient: string;
  uid?: string;
  root?: string;
  groups: (Group & { address?: string })[];
};
export type CheckContext = {
  iss?: string;
  clinicalDiscovery?: {
    patient_reference_base?: string;
    associated_endpoints?: {
      url?: string;
      patient_reference_base?: string;
      capabilities?: string[];
    }[];
  };
  endpoints?: {
    imaging: string;
    patientBase?: string;
    patient: string;
    scope?: string;
  }[];
  clinicalPatient?: {
    mrnSystem?: string;
    mrn?: string;
    birthDate?: string;
    gender?: string;
  };
};
const dicom = anySyntax;
const json = "application/fhir+json";
type Match = {
  subject?: { reference?: string };
  series?: (Group & { endpoint?: { reference: string }[] })[];
  endpoint?: { reference: string }[];
  status?: string;
  resourceType?: string;
  identifier?: { system?: string; value?: string }[];
  meta?: { lastUpdated?: string };
};
class IncompleteSearch extends Error {}
function searchResult(bytes: Uint8Array) {
  const bundle = JSON.parse(new TextDecoder().decode(bytes));
  if (bundle.resourceType !== "Bundle" || bundle.type !== "searchset")
    throw new Error();
  if (
    bundle.entry?.some(
      (e: any) =>
        e?.resource?.resourceType === "OperationOutcome" &&
        e.resource.issue?.some((issue: any) => issue.code === "incomplete"),
    )
  )
    throw new IncompleteSearch();
  return (bundle.entry ?? [])
    .map((e: { resource?: Match }) => e.resource)
    .filter((r?: Match) => r?.resourceType === "ImagingStudy") as Match[];
}
const lookup =
  (uid: string, patient?: string, base?: string): Inspect =>
  (bytes) => {
    const results = searchResult(bytes);
    if (
      results.length !== 1 ||
      !results[0].identifier?.some(
        (i) => i.system === "urn:dicom:uid" && i.value === "urn:oid:" + uid,
      )
    )
      return review(
        "Expected the selected study on the first page. Check the patient and identifier filters.",
      );
    if (patient && !samePatient(results[0], patient, base!))
      return review(
        "The study identifier matched, but the subject differs from the requested patient.",
      );
    return { detail: "The first page returned only the selected study." };
  };
const accessionLookup =
  (
    uid: string,
    accession: string,
    accessionSystem: string | undefined,
    patient: string,
    base: string,
  ): Inspect =>
  (bytes) => {
    const results = searchResult(bytes);
    if (!results.length)
      return review(
        "Accession number search returned no studies. Check identifier filtering for accession numbers.",
      );
    const hasExpectedUid = results.some((r) =>
      r.identifier?.some(
        (i) => i.system === "urn:dicom:uid" && i.value === "urn:oid:" + uid,
      ),
    );
    if (!hasExpectedUid)
      return review(
        "Accession number search omitted the sampled study on the first page.",
      );
    for (const r of results) {
      if (!samePatient(r, patient, base))
        return review(
          "Accession number search returned a study for a different patient.",
        );
      const matchesAcc = r.identifier?.some(
        (i) =>
          i.value === accession &&
          (!accessionSystem || !i.system || i.system === accessionSystem),
      );
      if (!matchesAcc)
        return review(
          "Accession number search returned a study without the queried accession identifier.",
        );
    }
    return {
      detail:
        results.length === 1
          ? "First page returned 1 matching study for the queried accession number."
          : "First page returned " +
            results.length +
            " matching studies sharing the queried accession number.",
    };
  };
const normUrl = (value: string) => value.replace(/\/+$/, "");
function hasPatientScope(scope: string | undefined, action: "r" | "s") {
  return (scope || "").split(/\s+/).some((token) => {
    const m = /^(patient|system)\/(?:Patient|\*)\.(read|c?r?u?d?s?)$/.exec(
      token,
    );
    return !!m && (m[2] === "read" || m[2].includes(action));
  });
}
function comparePatientDemographics(
  patient: any,
  clinical?: CheckContext["clinicalPatient"],
) {
  const diffs: string[] = [];
  if (clinical?.birthDate && patient?.birthDate !== clinical.birthDate)
    diffs.push("birthDate");
  if (clinical?.gender && patient?.gender !== clinical.gender)
    diffs.push("gender");
  if (clinical?.mrn) {
    const ids = Array.isArray(patient?.identifier) ? patient.identifier : [];
    const matched = ids.some(
      (i: any) =>
        i?.value === clinical.mrn &&
        (!clinical.mrnSystem || !i?.system || i.system === clinical.mrnSystem),
    );
    if (!matched) diffs.push("MRN identifier");
  }
  return diffs;
}
const metadata =
  (uid: string, groups: Group[]): Inspect =>
  (bytes, type) => {
    if (!/^application\/dicom\+json\b/i.test(type))
      return review("Expected application/dicom+json metadata.");
    const data = JSON.parse(new TextDecoder().decode(bytes));
    if (!Array.isArray(data) || !data.length)
      return review("Expected a nonempty array of DICOM datasets.");
    const classes = new Map(
      groups.flatMap(
        (g) =>
          g.instance?.map(
            (i) =>
              [
                g.uid + "/" + i.uid,
                i.sopClass?.code?.replace(/^urn:oid:/, ""),
              ] as const,
          ) ?? [],
      ),
    );
    const expected = new Set(
      groups.flatMap((g) => g.instance?.map((i) => g.uid + "/" + i.uid) ?? []),
    );
    for (const ds of data) {
      const values = ["0020000D", "0020000E", "00080018"].map(
        (tag) => ds?.[tag],
      );
      if (
        values.some(
          (t) =>
            t?.vr !== "UI" || !Array.isArray(t.Value) || t.Value.length !== 1,
        )
      )
        return review(
          "Study, series and SOP instance tags should each contain one UI value in DICOM JSON.",
        );
      const [study, series, instance] = values.map((v) => v.Value[0]);
      const sop = classes.get(series + "/" + instance);
      if (
        sop &&
        (ds["00080016"]?.vr !== "UI" || ds["00080016"]?.Value?.[0] !== sop)
      )
        return review(
          "Metadata SOP Class UID differs from the ImagingStudy instance coding.",
        );
      if (ds["7FE00010"]?.InlineBinary || ds["7FE00010"]?.Value)
        return review(
          "Metadata contains inline pixel data. Supply a bulk data reference instead.",
        );
      if (study !== uid || !expected.delete(series + "/" + instance))
        return review(
          "Unexpected or duplicate metadata identifiers. Compare with the released FHIR inventory.",
        );
    }
    return expected.size
      ? review(expected.size + " listed instances missing from metadata.")
      : {
          detail:
            data.length +
            " metadata records match FHIR, including study, series and SOP instance identifiers.",
        };
  };
const frame: Inspect = (b, t) => {
  const parts = multipart(b, t, "application/octet-stream");
  return /^multipart\/related\b/i.test(t) &&
    parts.length === 1 &&
    parts[0].bytes.length
    ? { detail: "Received one nonempty frame. Pixel values were not compared." }
    : review(
        "Expected a multipart frame with one application/octet-stream part.",
      );
};
const rendered: Inspect = (b, t) =>
  (/^image\/jpeg\b/i.test(t) && b[0] === 255 && b[1] === 216) ||
  (/^image\/png\b/i.test(t) &&
    b[0] === 137 &&
    b[1] === 80 &&
    b[2] === 78 &&
    b[3] === 71)
    ? { detail: "Received an image with a matching JPEG or PNG signature." }
    : review("Expected a JPEG or PNG image with a matching media type.");

// Context-bound prefixes can be unique per study. Sample each advertised
// routing pattern, without treating every signed URL as another archive.
export function planChecks(
  targets: Target[],
  known: Map<string, Evidence>,
  now = new Date(),
  context?: CheckContext,
) {
  const choices = new Map<string, { score: number; check: Check }>();
  function offer(key: string, check: Check, weight = 1) {
    const score = check.address && known.has(check.address) ? -1 : weight;
    if (!choices.has(key) || choices.get(key)!.score > score)
      choices.set(key, { score, check });
  }
  // Prefer a small multi-object response so a server returning just
  // one file for every URL cannot pass the series check by accident.
  const weight = (size: number) =>
    size > 1 && size <= 64 ? size : size === 1 ? 65 : size || Infinity;
  // Use one request per patient and imaging server. When possible, split
  // observed update times so a server that always returns zero cannot pass.
  const inventories = new Map<string, Set<string>>();
  const ranges = new Map<string, { first: number; last: number }>();
  for (const t of targets) {
    const scope = JSON.stringify([t.imaging, t.patient]);
    if (!inventories.has(scope)) inventories.set(scope, new Set());
    if (t.uid) inventories.get(scope)!.add(t.uid);
    const time = Date.parse(t.lastUpdated ?? "");
    if (!Number.isFinite(time)) continue;
    const key = JSON.stringify([t.imaging, t.patient]);
    const range = ranges.get(key);
    ranges.set(key, {
      first: Math.min(time, range?.first ?? time),
      last: Math.max(time, range?.last ?? time),
    });
  }
  const origins = new Set(targets.map((t) => t.imaging));
  for (const [
    i,
    { uid, patient, imaging, root, groups },
  ] of targets.entries()) {
    const scope = JSON.stringify([imaging, patient]);
    const sample =
      (origins.size > 1
        ? "Server " + ([...origins].indexOf(imaging) + 1) + " · "
        : "") +
      "Study " +
      (i + 1);
    const search = (params: Record<string, string>) =>
      imaging +
      "/ImagingStudy?" +
      new URLSearchParams({
        patient,
        ...params,
        _include: "ImagingStudy:endpoint",
      });
    const paging = inventories.get(scope)!;
    offer(scope + "pages", {
      title: "Pagination",
      sample:
        origins.size > 1 ? "Server " + ([...origins].indexOf(imaging) + 1) : "",
      paging,
      accept: json,
      ...(paging.size > 1
        ? { address: search({ _count: "1" }) }
        : {
            skip: "At least two distinct studies on this server are needed to exercise a next link.",
          }),
    });
    const range = ranges.get(scope);
    const split = range && range.last - range.first >= 2000;
    const threshold = split
      ? Math.floor((range.first + range.last) / 2000) * 1000
      : now.getTime();
    const cutoff = new Date(threshold).toISOString();
    offer(scope + "time", {
      title: "Updated since",
      recommended: true,
      address: search({ _lastUpdated: "gt" + cutoff }),
      accept: json,
      inspect: (bytes) => {
        const results = searchResult(bytes);
        if (
          results.some(
            (r) =>
              r.meta?.lastUpdated &&
              Date.parse(r.meta.lastUpdated) <= threshold,
          )
        )
          return review(
            "Returned older studies. Check _lastUpdated=gt filtering.",
          );
        if (
          results.some(
            (r) => !Number.isFinite(Date.parse(r.meta?.lastUpdated ?? "")),
          )
        )
          return inconclusive(
            "Matches lack meta.lastUpdated. Cannot tell whether the server honored the time filter.",
          );
        if (split && !results.length)
          return inconclusive(
            "No matches, although the original search included a later update. Check the filter and whether the released data changed.",
          );
        return {
          detail: results.length
            ? results.length +
              " first-page matches. All are newer than the cutoff."
            : "No first-page matches after the check started, consistent with filtering.",
        };
      },
    });
    if (!uid) continue;
    offer(scope + "lookup", {
      title: "Study UID search",
      sample,
      address: search({ identifier: "urn:oid:" + uid }),
      accept: json,
      inspect: lookup(
        uid,
        patient.includes("/") ? patient : imaging + "/Patient/" + patient,
        imaging,
      ),
    });
    const accession = targets[i].accession;
    const accessionSystem = targets[i].accessionSystem;
    if (accession) {
      const token = accessionSystem
        ? accessionSystem + "|" + accession
        : accession;
      offer(scope + "accession", {
        title: "Accession number search",
        area: "FHIR",
        recommended: true,
        sample,
        address: search({ identifier: token }),
        accept: json,
        inspect: accessionLookup(
          uid,
          accession,
          accessionSystem,
          patient.includes("/") ? patient : imaging + "/Patient/" + patient,
          imaging,
        ),
      });
    }
    // Keep the authorized namespace. Relative references are only equivalent
    // when the Patient belongs to this imaging FHIR base.
    if (!choices.has(scope + "bare")) {
      const base = imaging.replace(/\/+$/, "");
      const absolute = patient.includes("/")
        ? patient
        : base + "/Patient/" + patient;
      const local = absolute.startsWith(base + "/Patient/")
        ? absolute.slice(base.length + 9)
        : undefined;
      const references = local
        ? [local, "Patient/" + local, absolute]
        : [absolute];
      for (const ref of references) {
        const form =
          ref === absolute
            ? "Absolute URL"
            : ref === local
              ? "Logical ID"
              : "Relative reference";
        const query = (filters: Record<string, string>) =>
          base +
          "/ImagingStudy?" +
          new URLSearchParams({ patient: ref, ...filters });
        if (ref === patient)
          offer(scope + "bare", {
            title: "Patient search without _include",
            address: query({}),
            sample: form,
            accept: json,
            inspect: patientSearch(absolute, base, paging),
          });
        else {
          offer(scope + form + "list", {
            title: form + " · patient search",
            address: query({}),
            sample,
            accept: json,
            inspect: patientSearch(absolute, base, paging),
          });
          offer(scope + form + "lookup", {
            title: form + " · study UID search",
            address: query({
              identifier: "urn:oid:" + uid,
              _include: "ImagingStudy:endpoint",
            }),
            sample,
            accept: json,
            inspect: lookup(uid, absolute, base),
          });
        }
      }
    }
    if (root)
      offer(
        scope + "study" + new URL(root).origin,
        {
          title: "Full study",
          sample,
          address: root,
          accept: dicom,
          inspect: (b, t) =>
            compareInventory(b, t, uid, groups, undefined, targets[i]),
          metadata: metadata(uid, groups),
        },
        weight(groups.reduce((n, g) => n + (g.instance?.length || 0), 0)),
      );
    for (const [j, group] of groups.entries()) {
      if (!group.uid || !group.address) continue;
      const route =
        scope +
        new URL(group.address).origin +
        (group.address === root ? "inherited" : "explicit");
      const address =
        group.address + "/series/" + encodeURIComponent(group.uid);
      const label = sample + " · series " + (j + 1);
      offer(
        route + "series",
        {
          title: "Series",
          sample: label,
          address,
          accept: dicom,
          inspect: (b, t) =>
            compareInventory(b, t, uid, [group], undefined, targets[i]),
          metadata: metadata(uid, [group]),
        },
        weight(group.instance?.length ?? 0),
      );
      for (const [k, item] of (group.instance ?? []).entries()) {
        if (!item.uid) continue;
        const url = address + "/instances/" + encodeURIComponent(item.uid);
        const id = label + " · instance " + (k + 1);
        offer(route + "instance", {
          title: "Instance",
          instanceUid: item.uid,
          studyUid: uid,
          sample: id,
          address: url,
          accept: dicom,
          inspect: (b, t) =>
            compareInventory(
              b,
              t,
              uid,
              [{ ...group, instance: [item] }],
              undefined,
              targets[i],
            ),
        });
        // Keep the optional checks on the sampled instance.
        if (choices.get(route + "instance")?.check.address !== url) continue;
        choices.set(route + "metadata", {
          score: 1,
          check: {
            title: "Instance metadata",
            sample: id,
            recommended: true,
            address: url + "/metadata",
            accept: "application/dicom+json",
            inspect: metadata(uid, [{ uid: group.uid, instance: [item] }]),
          },
        });
        choices.set(route + "frame", {
          score: 1,
          check: {
            title: "Frame 1",
            sample: id,
            imageOf: url,
            recommended: true,
            address: url + "/frames/1",
            accept: 'multipart/related; type="application/octet-stream"',
            inspect: frame,
          },
        });
        choices.set(route + "render", {
          score: 1,
          check: {
            title: "Rendered instance",
            sample: id,
            imageOf: url,
            recommended: true,
            address: url + "/rendered",
            accept: "image/jpeg, image/png",
            inspect: rendered,
          },
        });
      }
    }
  }
  if (context?.iss && context.endpoints?.length) {
    const clinicalBase = normUrl(context.iss);
    const seenEndpoints = new Set<string>();
    const multiServer = context.endpoints.length > 1;
    for (const [idx, ep] of context.endpoints.entries()) {
      const imagingBase = normUrl(ep.imaging);
      if (seenEndpoints.has(imagingBase)) continue;
      seenEndpoints.add(imagingBase);
      const serverLabel = multiServer ? "Server " + (idx + 1) : undefined;
      const expectedAnchor = normUrl(ep.patientBase ?? imagingBase);
      if (imagingBase !== clinicalBase) {
        offer("imaging-discovery:" + imagingBase, {
          title: "Imaging discovery",
          area: "Discovery",
          recommended: true,
          sample: serverLabel,
          address: imagingBase + "/.well-known/smart-configuration",
          accept: "application/json",
          inspect: (bytes) => {
            const doc = JSON.parse(new TextDecoder().decode(bytes));
            const caps = Array.isArray(doc?.capabilities)
              ? doc.capabilities
              : [];
            if (!caps.includes("smart-imaging-access"))
              return review(
                "Imaging SMART configuration omits smart-imaging-access capability.",
              );
            const advertisedAnchor = normUrl(
              doc?.patient_reference_base ?? imagingBase,
            );
            if (advertisedAnchor !== expectedAnchor)
              return review(
                "Imaging patient_reference_base disagrees with clinical SMART discovery.",
              );
            const peers = Array.isArray(doc?.associated_endpoints)
              ? doc.associated_endpoints
              : [];
            const linksClinical = peers.some(
              (p: any) =>
                typeof p?.url === "string" && normUrl(p.url) === clinicalBase,
            );
            if (!linksClinical)
              return review(
                "Imaging associated_endpoints does not list the clinical FHIR base.",
              );
            return {
              detail:
                "Imaging SMART configuration agrees with clinical discovery on capabilities, patient_reference_base and associated endpoints.",
            };
          },
        });
      }
      if (imagingBase !== clinicalBase && expectedAnchor === imagingBase) {
        const localId = ep.patient.startsWith(imagingBase + "/Patient/")
          ? ep.patient.slice(imagingBase.length + 9)
          : ep.patient;
        const canRead = hasPatientScope(ep.scope, "r");
        const canSearch = hasPatientScope(ep.scope, "s");
        offer("independent-patient-read:" + imagingBase, {
          title: "Independent Patient read",
          area: "FHIR",
          recommended: true,
          sample: serverLabel,
          ...(canRead
            ? {
                address:
                  imagingBase + "/Patient/" + encodeURIComponent(localId),
                accept: json,
                inspect: (bytes) => {
                  const res = JSON.parse(new TextDecoder().decode(bytes));
                  if (res?.resourceType !== "Patient" || res?.id !== localId)
                    return review(
                      "Expected the independent Patient resource matching the authorized local ID.",
                    );
                  const diffs = comparePatientDemographics(
                    res,
                    context.clinicalPatient,
                  );
                  if (diffs.length)
                    return review(
                      "Independent Patient differs from clinical Patient on: " +
                        diffs.join(", ") +
                        ".",
                    );
                  return {
                    detail: context.clinicalPatient
                      ? "Independent Patient read succeeded and matched clinical MRN, birthDate and gender."
                      : "Independent Patient read returned a valid Patient resource for the local ID.",
                  };
                },
              }
            : {
                skip: "Patient read scope was not granted for this independent imaging endpoint.",
              }),
        });
        const mrn = context.clinicalPatient?.mrn;
        const mrnSystem = context.clinicalPatient?.mrnSystem;
        const mrnQuery = mrn
          ? mrnSystem
            ? mrnSystem + "|" + mrn
            : mrn
          : undefined;
        offer("independent-patient-search:" + imagingBase, {
          title: "Independent Patient identifier search",
          area: "FHIR",
          recommended: true,
          sample: serverLabel,
          ...(canSearch && mrnQuery
            ? {
                address:
                  imagingBase +
                  "/Patient?" +
                  new URLSearchParams({ identifier: mrnQuery }),
                accept: json,
                inspect: (bytes) => {
                  const bundle = JSON.parse(new TextDecoder().decode(bytes));
                  if (
                    bundle?.resourceType !== "Bundle" ||
                    bundle?.type !== "searchset"
                  )
                    return review(
                      "Expected a FHIR searchset Bundle from Patient?identifier= search.",
                    );
                  const patients = (bundle.entry ?? [])
                    .map((e: any) => e?.resource)
                    .filter((r: any) => r?.resourceType === "Patient");
                  const match = patients.find((p: any) => p.id === localId);
                  if (!match)
                    return review(
                      "Patient?identifier= search did not return the authorized local Patient.",
                    );
                  const diffs = comparePatientDemographics(
                    match,
                    context.clinicalPatient,
                  );
                  if (diffs.length)
                    return review(
                      "Matched independent Patient differs from clinical Patient on: " +
                        diffs.join(", ") +
                        ".",
                    );
                  return {
                    detail:
                      "Patient?identifier= resolved the authorized independent Patient with matching MRN, birthDate and gender.",
                  };
                },
              }
            : {
                skip: !canSearch
                  ? "Patient search scope (patient/Patient.rs or system/Patient.rs) was not granted for this independent imaging endpoint."
                  : "Clinical Patient MRN was not available to run Patient?identifier= search.",
              }),
        });
      }
    }
  }
  const plan = [...choices.values()].map((c) => c.check);
  if (!targets.length)
    plan.push({
      title: "Updated since",
      recommended: true,
      skip: "No released inventory to compare.",
    });
  for (const check of plan.slice()) {
    if (check.title === "Instance") {
      for (const variant of Object.keys(variants) as Variant[])
        plan.push({
          ...check,
          variant,
          title: titles[variant],
          accept: variants[variant],
          imageOf:
            variant === "lossy" || variant === "jpeg"
              ? check.address
              : undefined,
        });
    }
    if (check.metadata)
      plan.push({
        title: check.title === "Series" ? "Series metadata" : "Study metadata",
        sample: check.sample,
        recommended: true,
        address: check.address + "/metadata",
        accept: "application/dicom+json",
        inspect: check.metadata,
      });
  }
  for (const [title, skip] of [
    ["Study UID search", "No study UID."],
    [
      "Full study",
      "No study-level WADO-RS endpoint. Full-study retrieval only applies when advertised.",
    ],
    ["Series", "No addressable series."],
    ["Instance", "No addressable instance."],
  ]) {
    if (!plan.some((c) => c.title === title)) plan.push({ title, skip });
  }
  for (const title of [
    "Study metadata",
    "Series metadata",
    "Instance metadata",
    "Frame 1",
    "Rendered instance",
  ]) {
    if (!plan.some((c) => c.title === title))
      plan.push({
        title,
        skip: "No corresponding retrieval address in the released inventory.",
        recommended: true,
      });
  }
  return plan.sort((a, b) => Number(!!a.recommended) - Number(!!b.recommended));
}
type FetchCheck = (
  url: string,
  accept: string,
  title: string,
) => Promise<Response | { response: Response; traceId: string }>;
async function execute(c: Check, get: FetchCheck): Promise<Evidence> {
  let response: Response, traceId: string | undefined;
  try {
    const exchange = await get(c.address!, c.accept!, c.title);
    if (exchange instanceof Response) response = exchange;
    else ({ response, traceId } = exchange);
  } catch (error) {
    if (!(error instanceof TypeError || error instanceof DOMException))
      throw error;
    return {
      status: 0,
      ...inconclusive(
        "No response. Check the network, timeout and browser access in API requests.",
      ),
    };
  }
  const status = response.status;
  const requestId =
    traceId ??
    response.headers.get("x-request-id")?.match(/^rq_[a-zA-Z0-9-]+$/)?.[0];
  if (status !== 200) {
    void response.body?.cancel();
    const problem = (
      {
        206: "Partial response. Check archive completeness.",
        403: "Access denied. Check whether policy permits this level of retrieval.",
        406: "No accepted representation. Check supported media types and transfer syntaxes.",
      } as Record<number, string>
    )[status];
    return {
      status,
      requestId,
      ...(c.recommended && [405, 501].includes(status)
        ? {
            problem: "Unsupported" as const,
            detail:
              "The server does not support this recommended operation at this endpoint.",
          }
        : c.recommended && [404, 406].includes(status)
          ? {
              problem: "Unavailable" as const,
              detail:
                problem ??
                "The resource was not found for this sample. Other studies may support it.",
            }
          : review(
              problem || "Inspect the path and response in API requests.",
            )),
    };
  }
  try {
    const bytes = await read(response);
    if (bytes && c.inspect === frame) {
      const type = response.headers.get("content-type") || "";
      const checked = frame(bytes, type);
      return {
        status,
        requestId,
        ...checked,
        problem: checked.review ? "Invalid response" : undefined,
        digest: checked.review
          ? undefined
          : await hashPixels(
              multipart(bytes, type, "application/octet-stream")[0].bytes,
            ),
      };
    }
    if (bytes && (c.variant === "jpeg" || c.variant === "lossy")) {
      const part = multipart(
        bytes,
        response.headers.get("content-type") || "",
      )[0];
      const d = parseDicom(part.bytes);
      const fragment = d.elements.x7fe00010?.fragments?.[0];
      const stream =
        fragment &&
        part.bytes.subarray(
          fragment.position,
          fragment.position + fragment.length,
        );
      if (
        !stream ||
        stream.length < 6 ||
        stream[0] !== 255 ||
        stream[1] !== 79 ||
        stream[2] !== 255 ||
        stream[3] !== 81
      )
        return {
          status,
          requestId,
          ...review(
            "Expected encapsulated JPEG 2000 pixel data with SOC and SIZ markers.",
          ),
        };
      if (c.variant === "jpeg") {
        // Inspect the main COD marker. Tile overrides and quantization are
        // outside this header check. The server tests also decode the files.
        let p = 2;
        while (
          p + 4 <= stream.length &&
          stream[p] === 255 &&
          ![82, 144].includes(stream[p + 1])
        ) {
          p += 2 + stream[p + 2] * 256 + stream[p + 3];
        }
        if (stream[p + 1] !== 82 || p + 14 > stream.length)
          return {
            status,
            requestId,
            ...inconclusive(
              "Could not inspect the main JPEG 2000 coding style.",
            ),
          };
        if (stream[p + 13] !== 1)
          return {
            status,
            requestId,
            ...review(
              "The lossless transfer syntax requires a reversible wavelet transform.",
            ),
          };
      }
    }
    if (bytes && c.variant === "lossy")
      return {
        status,
        requestId,
        ...checkLossy(c, bytes, response.headers.get("content-type") || ""),
      };
    const outcome = bytes
      ? c.inspect!(bytes, response.headers.get("content-type") || "")
      : inconclusive(
          "Stopped at the client’s 128 MiB limit. Response unverified.",
        );
    if (
      bytes &&
      (c.variant === "native" || c.variant === "compressed") &&
      !outcome.review
    ) {
      const file = multipart(
        bytes,
        response.headers.get("content-type") || "",
      )[0].bytes;
      outcome.digest = await digest(file);
    }
    return {
      status,
      requestId,
      ...outcome,
      problem: outcome.review ? "Invalid response" : undefined,
    };
  } catch (err) {
    if (err instanceof IncompleteSearch)
      return {
        status,
        requestId,
        ...inconclusive(
          "The server reported incomplete search results in OperationOutcome. Retry before comparing inventories.",
        ),
      };
    return {
      status,
      requestId,
      problem: "Invalid response",
      ...review(
        "Could not read the response. Check the media type and response format.",
      ),
    };
  }
}
export type CheckFinding = Finding & {
  notApplicable?: boolean;
  notExercised?: boolean;
  requests?: number;
  inconclusive?: boolean;
  problem?: "Unsupported" | "Invalid response" | "Unavailable";
  recommended?: boolean;
  source: "Skipped" | "Reused" | "Requested";
};
export async function runRetrievalChecks(
  plan: Check[],
  known: Map<string, Evidence>,
  get: FetchCheck,
  update: (findings: CheckFinding[], next: string) => void,
) {
  const results: CheckFinding[] = [];
  for (const check of plan) {
    const { address, title, recommended, sample, imageOf } = check;
    update([...results], title);
    if (!address || (imageOf && !known.get(imageOf)?.image)) {
      results.push({
        title,
        recommended,
        source: "Skipped",
        notExercised: !!check.paging,
        inconclusive: !!imageOf,
        detail:
          check.skip ??
          "Could not confirm image dimensions on the sampled instance.",
      });
      continue;
    }
    const key = check.variant ? evidenceKey(address, check.accept!) : address;
    const previous = known.get(key);
    const prior =
      title === "Instance" &&
      previous?.accepted &&
      previous.accepted !== anySyntax
        ? undefined
        : previous;
    const raw =
      prior ??
      (check.paging
        ? await pageThrough(check, check.paging, get)
        : await execute(check, get));
    known.set(key, raw);
    let result = check.variant
      ? verdict(check.variant, address, raw, known)
      : raw;
    if (check.inspect === frame && imageOf && raw.digest) {
      const original = known.get(evidenceKey(imageOf, variants.native));
      if (
        original?.digest &&
        original.actual === explicit &&
        !original.review
      ) {
        result =
          original.digest === raw.digest
            ? {
                ...raw,
                detail:
                  "The frame bytes match the native single-frame DICOM pixel data.",
              }
            : {
                ...raw,
                review: true,
                problem: "Invalid response",
                detail:
                  "Frame bytes differ from the same instance’s uncompressed pixel data.",
              };
      }
    }
    if (check.variant === "default" && result.actual === explicit) {
      const direct = known.get(evidenceKey(address, variants.native));
      const row = results.at(-1);
      if (direct?.status === 406 && row?.title === titles.native) {
        row.inconclusive = false;
        row.problem = "Invalid response";
        row.review = true;
        row.detail = [
          sample,
          "HTTP 406",
          "Explicit VR Little Endian was declined, but the default request for this instance returned it.",
        ].join(" · ");
      }
    }
    results.push({
      title,
      recommended,
      source: prior ? "Reused" : "Requested",
      requestId: result.requestId,
      requests: result.requests,
      notExercised: result.notExercised,
      notApplicable: result.notApplicable,
      review: result.review,
      problem: result.problem,
      inconclusive: result.inconclusive,
      detail: [
        sample,
        result.status ? "HTTP " + result.status : "",
        title === "Instance" && result.actual
          ? "Wildcard request returned " + name(result.actual) + "."
          : "",
        result.detail,
      ]
        .filter(Boolean)
        .join(" · "),
    });
  }
  update(results, "");
}

function lossHistory(d: ReturnType<typeof parseDicom>) {
  const values = (key: string) => d.string(key)?.split("\\") ?? [];
  return {
    flag: d.string("x00282110") === "01",
    derived: values("x00080008")[0] === "DERIVED",
    ratios: values("x00282112"),
    methods: values("x00282114"),
  };
}
export async function digest(file: Uint8Array) {
  return hashPixels(pixelBytes(file));
}
async function hashPixels(pixels?: Uint8Array<ArrayBuffer>) {
  if (pixels && crypto.subtle)
    return Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", pixels)),
    ).join(".");
}
function checkLossy(
  c: Check,
  bytes: Uint8Array<ArrayBuffer>,
  type: string,
): Outcome {
  const parts = multipart(bytes, type);
  if (
    parts.length !== 1 ||
    !/;\s*type\s*=\s*"?application\/dicom"?(?=\s*(?:;|$))/i.test(type) ||
    !/^multipart\/related\s*;/i.test(type)
  )
    return review("Expected one multipart JPEG 2000 instance.");
  const d = parseDicom(parts[0].bytes, { untilTag: "x7fe00010" });
  const uid = d.string("x00080018");
  if (
    !uid ||
    !d.string("x00080016") ||
    d.string("x00020003") !== uid ||
    d.string("x00020002") !== d.string("x00080016") ||
    d.string("x0020000d") !== c.studyUid
  )
    return review("The returned study or media storage identifiers disagree.");
  if (
    syntax.exec(parts[0].type)?.[1] !== d.string("x00020010") ||
    d.string("x00020010") !== "1.2.840.10008.1.2.4.91"
  )
    return review(
      "Only JPEG 2000 was accepted. Check the part header and file transfer syntax.",
    );
  const loss = lossHistory(d);
  if (uid === c.instanceUid)
    return {
      loss,
      detail:
        "Original instance UID retained. JPEG 2000 can be reversible. A new lossy step cannot be inferred from the syntax alone.",
    };
  if (
    !loss.flag ||
    !loss.derived ||
    !loss.ratios.length ||
    !loss.ratios.every((v) => Number(v) > 0) ||
    loss.methods.length !== loss.ratios.length ||
    loss.methods.at(-1) !== "ISO_15444_1"
  )
    return review(
      "The instance UID changed. Check DERIVED, Lossy Image Compression (01), positive ratios and matching methods ending in ISO_15444_1.",
    );
  return {
    loss,
    changedUid: true,
    detail:
      "New UID, DERIVED, lossy flag, ratios and JPEG 2000 method present.",
  };
}
function verdict(
  v: Variant,
  url: string,
  raw: Evidence,
  known: Map<string, Evidence>,
): Evidence {
  const prior = (variant: Variant) =>
    known.get(evidenceKey(url, variants[variant]));
  const native = prior("native"),
    compressed = prior("compressed");
  const invalid = (detail: string): Evidence => ({
    ...raw,
    review: true,
    problem: "Invalid response",
    detail,
  });
  const pass = (detail: string): Evidence => ({
    ...raw,
    review: false,
    problem: undefined,
    detail,
  });
  const uncertain = (detail: string): Evidence => ({
    ...pass(detail),
    inconclusive: true,
  });
  if (v === "unsupported") {
    if (raw.status === 406)
      return pass(
        "Only a test UID outside the DICOM registry was offered. The server correctly returned 406.",
      );
    if (raw.status === 200)
      return invalid(
        "The server sent a file for an unrecognized transfer syntax. Check that unsupported UIDs produce 406.",
      );
    return raw;
  }
  if (v === "excluded") {
    if (raw.status === 406)
      return pass(
        "Both listed syntaxes had q=0. The server correctly returned 406 Not Acceptable.",
      );
    if (raw.status === 200)
      return invalid(
        "The server sent a file even though every listed syntax had q=0. Return 406 when none is acceptable.",
      );
    return raw;
  }
  if (raw.status === 406) {
    if (
      (v === "compressed" && known.get(url)?.actual === rle) ||
      (v === "lossy" && known.get(url)?.actual === "1.2.840.10008.1.2.4.91")
    )
      return invalid(
        "This syntax was returned for the wildcard request but rejected when requested explicitly.",
      );
    if (v === "compressed" || v === "lossy" || v === "jpeg")
      return {
        ...pass(
          (v === "compressed" ? "RLE Lossless" : "JPEG 2000") +
            " was declined. This codec is optional.",
        ),
        notExercised: true,
      };
    if (v === "default" || v === "native") {
      if (
        known.get(url)?.actual === explicit ||
        native?.actual === explicit ||
        prior("default")?.actual === explicit
      )
        return invalid(
          "This instance was already returned uncompressed. Check Accept parsing for this request.",
        );
      return uncertain(
        "Uncompressed retrieval was declined. Check for a lossy-only source or pixel data too large for native encoding.",
      );
    }
    if (native?.actual === explicit || compressed?.actual === rle)
      return invalid(
        "The server rejected a list containing a syntax it just supplied.",
      );
    return uncertain("Neither offered syntax was available for this instance.");
  }
  if (raw.status !== 200 || raw.inconclusive) return raw;
  if (raw.review) return invalid(raw.detail);
  if (v === "lossy") {
    const before = native?.loss ?? known.get(url)?.loss,
      after = raw.loss;
    if (before && after) {
      const added =
        after.methods.length > before.methods.length ||
        (!before.flag && after.flag);
      if (added && !raw.changedUid)
        return invalid("Lossy history changed without a new SOP Instance UID.");
      if (raw.changedUid && before.flag && !added)
        return invalid(
          "The returned derivative does not append a compression step to the existing lossy history.",
        );
      if (
        added &&
        (!before.methods.every((m, i) => after.methods[i] === m) ||
          !before.ratios.every((r, i) => Number(after.ratios[i]) === Number(r)))
      )
        return invalid(
          "A new lossy step must append to the previous compression history.",
        );
    }
    return raw;
  }
  const got = raw.actual ?? "";
  const received = "Received " + name(got) + ". ";
  if (v === "default" || v === "native") {
    if (got === explicit)
      return pass(
        (v === "default"
          ? "No transfer-syntax parameter. "
          : "Explicit uncompressed request. ") + received,
      );
    if (
      v === "default" &&
      known.get(url)?.actual !== explicit &&
      native?.actual !== explicit
    )
      return uncertain(
        received +
          "Check whether the source is lossy-only or too large for native encoding.",
      );
    return invalid(
      received + "Expected uncompressed Explicit VR Little Endian.",
    );
  }
  if (v === "jpeg") {
    if (got !== "1.2.840.10008.1.2.4.90")
      return invalid(received + "Only JPEG 2000 Lossless was accepted.");
    return pass(
      "The JPEG 2000 Lossless transfer syntax and original SOP Instance UID match. The codestream has a reversible wavelet transform.",
    );
  }
  if (v === "compressed") {
    if (got !== rle)
      return invalid(received + "Only RLE Lossless was accepted.");
    if (native?.digest && raw.digest && native.digest !== raw.digest)
      return invalid(
        "Decoded RLE pixels differ from the uncompressed response for this instance.",
      );
    return pass(
      received +
        (native?.digest && raw.digest
          ? "Decoded pixels match the uncompressed response byte for byte."
          : "Pixel comparison unavailable for this layout."),
    );
  }
  const prefer = v === "weighted" ? rle : explicit,
    fallback = prefer === rle ? explicit : rle;
  const available = prefer === rle ? compressed : native;
  const why = name(prefer) + " (q=1) over " + name(fallback) + " (q=0.4). ";
  if (got === prefer) return pass(why + received);
  if (got !== fallback || available?.actual === prefer)
    return invalid(why + received + "Check the accepted list and q weights.");
  if (available?.status !== 406)
    return uncertain(
      why +
        received +
        "Could not establish availability of the preferred syntax.",
    );
  return pass(
    why +
      received +
      "The preferred syntax was declined separately, so the fallback applies.",
  );
}

// Follow the supplied continuation verbatim, within the existing trust policy.
// Only study matches count toward _count. Endpoint includes travel with them.
async function pageThrough(
  check: Check,
  inventory: Set<string>,
  get: FetchCheck,
): Promise<Evidence> {
  const seen = new Set<string>(),
    links = new Set<string>();
  let address: string | undefined = check.address!;
  for (let page = 1; ; page++) {
    const current: string = address!;
    links.add(current);
    address = undefined;
    const result = await execute(
      {
        ...check,
        address: current,
        inspect(bytes) {
          const bundle = JSON.parse(new TextDecoder().decode(bytes));
          const studies = searchResult(bytes);
          if (studies.length !== 1)
            return review(
              "Page " +
                page +
                " returned " +
                studies.length +
                " study matches for _count=1. Included Endpoints do not count.",
            );
          const uid = studies[0].identifier
            ?.find((i) => i.system === "urn:dicom:uid")
            ?.value?.replace(/^urn:oid:/, "");
          if (!uid)
            return review(
              "The paged study has no Study Instance UID to compare.",
            );
          const imaging = check.address!.split("/ImagingStudy?")[0];
          for (const source of [studies[0], ...(studies[0].series ?? [])]) {
            for (const ref of (source as Match).endpoint ?? []) {
              if (
                resolveEndpoint(
                  ref.reference,
                  studies[0],
                  bundle.entry,
                  imaging,
                )?.resourceType !== "Endpoint"
              )
                return review(
                  "Page " +
                    page +
                    " omitted a referenced Endpoint despite _include.",
                );
            }
          }
          if (seen.has(uid))
            return review(
              "Page " + page + " repeated a study from an earlier page.",
            );
          if (!inventory.has(uid))
            return inconclusive(
              "A study appeared outside the original results. Check whether the inventory changed.",
            );
          seen.add(uid);
          const next = (bundle.link ?? []).filter(
            (l: { relation: string }) => l.relation === "next",
          );
          if (next.length) {
            if (
              next.length !== 1 ||
              typeof next[0].url !== "string" ||
              !next[0].url
            )
              return review("Expected exactly one usable next link.");
            const url = new URL(next[0].url, current);
            if (
              !["http:", "https:"].includes(url.protocol) ||
              url.hash ||
              url.username ||
              url.password ||
              links.has(url.href)
            )
              return review(
                "Invalid or repeated next link on page " + page + ".",
              );
            address = url.href;
          }
          if (!address && seen.size < inventory.size)
            return review(
              "No next link after " +
                page +
                " of " +
                inventory.size +
                " studies. Check for omitted pages or changes in the original search.",
            );
          if (address && seen.size === inventory.size)
            return review(
              "A next link remains after all original matches were returned. Check for duplicates or inventory changes.",
            );
          return {
            detail:
              "_count=1 · " +
              page +
              " pages, " +
              seen.size +
              " distinct studies. " +
              (address
                ? "Stopped at the five-page sample limit."
                : "All original matches accounted for. The last page has no next link."),
          };
        },
      },
      get,
    );
    if (result.review || result.inconclusive || !address || page === 5)
      return { ...result, requests: page };
  }
}

function samePatient(r: Match, absolute: string, base: string) {
  const ref = r.subject?.reference;
  return (
    (typeof ref === "string" && ref.startsWith("Patient/")
      ? base + "/" + ref
      : ref) === absolute
  );
}
function patientSearch(
  absolute: string,
  base: string,
  inventory: Set<string>,
): Inspect {
  return (bytes) => {
    const matches = searchResult(bytes);
    const bundle = JSON.parse(new TextDecoder().decode(bytes));
    if (!matches.length)
      return inconclusive(
        "The original search returned studies, but this search returned none. Check the patient reference and whether data changed.",
      );
    const seen = new Set<string>();
    let links = 0;
    for (const study of matches) {
      if (!samePatient(study, absolute, base))
        return review(
          "A study subject does not match the original patient reference.",
        );
      const uid = study.identifier
        ?.find((id) => id.system === "urn:dicom:uid")
        ?.value?.replace(/^urn:oid:/, "");
      if (!uid || seen.has(uid))
        return review("A study UID was missing or repeated.");
      seen.add(uid);
      if (study.status === "entered-in-error") continue;
      if (!inventory.has(uid))
        return inconclusive(
          "This search returned a different set of studies. Check for updates or an incomplete original search.",
        );
      for (const resource of [study, ...(study.series ?? [])]) {
        for (const { reference } of resource.endpoint ?? []) {
          if (!reference?.startsWith("urn:uuid:")) continue;
          links++;
          if (
            resolveEndpoint(reference, study, bundle.entry, base)
              ?.resourceType !== "Endpoint"
          )
            return review(
              "A response-local Endpoint is missing from the page. Include it even when _include is omitted.",
            );
        }
      }
    }
    if (
      !bundle.link?.some((l: any) => l.relation === "next") &&
      seen.size !== inventory.size
    )
      return inconclusive(
        "The study count changed between searches. Compare the patient reference and remaining pages.",
      );
    return {
      detail:
        matches.length +
        " matching studies on the first page. " +
        (links
          ? links + " response-local references resolve without _include."
          : "No response-local links to check."),
    };
  };
}
