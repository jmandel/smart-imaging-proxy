import { parseDicom } from "dicom-parser";
import { multipart } from "./viewer-dicom";
import type { Finding } from "../src/checks";

type Item = { uid: string; sopClass?: { code?: string } };
type Group = { uid: string; instance?: Item[] };
type Outcome = Pick<Finding, "detail" | "review"> & {
  image?: boolean;
  inconclusive?: boolean;
  problem?: "Unsupported" | "Invalid response" | "Unavailable";
  metrics?: {
    files: number;
    syntaxErrors: number;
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
  let incomplete = !groups.length;
  for (const group of groups) {
    if (!group.uid || !group.instance?.length) incomplete = true;
    for (const item of group.instance ?? []) {
      const key = group.uid + "/" + item.uid;
      if (!item.uid || expected.has(key)) incomplete = true;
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
    image = false;
  for (const part of parts) {
    const data = parseDicom(part.bytes, { untilTag: "x7fe00010" });
    if (data.string("x0020000d") !== study)
      return review(
        "A Study Instance UID differs from the requested study. Check the archive mapping.",
      );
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
    if (seen.has(key)) duplicates++;
    seen.add(key);
    if (!expected.has(key)) extra++;
    else if (!expected.get(key)) unlistedClasses++;
    else if (
      expected.get(key) &&
      expected.get(key) !== data.string("x00080016")
    )
      classes++;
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
    metrics: {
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
async function read(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > maxBytes) {
      void reader.cancel();
      return;
    }
    chunks.push(value);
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
  recommended?: boolean;
  address?: string;
  accept?: string;
  inspect?: Inspect;
  skip?: string;
  imageOf?: string;
  sample?: string;
  metadata?: Inspect;
};
export type Evidence = Outcome & { requestId?: string; status: number };
export type Target = {
  lastUpdated?: string;
  imaging: string;
  patient: string;
  uid?: string;
  root?: string;
  groups: (Group & { address?: string })[];
};
const dicom = 'multipart/related; type="application/dicom"; transfer-syntax=*';
const json = "application/fhir+json";
type Match = {
  resourceType?: string;
  identifier?: { system?: string; value?: string }[];
  meta?: { lastUpdated?: string };
};
function searchResult(bytes: Uint8Array) {
  const bundle = JSON.parse(new TextDecoder().decode(bytes));
  if (bundle.resourceType !== "Bundle" || bundle.type !== "searchset")
    throw new Error();
  return (bundle.entry ?? [])
    .map((e: { resource?: Match }) => e.resource)
    .filter((r?: Match) => r?.resourceType === "ImagingStudy") as Match[];
}
const lookup =
  (uid: string): Inspect =>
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
    return { detail: "The first page returned only the selected study." };
  };
const metadata =
  (uid: string, groups: Group[]): Inspect =>
  (bytes, type) => {
    if (!/^application\/dicom\+json\b/i.test(type))
      return review("Expected application/dicom+json metadata.");
    const data = JSON.parse(new TextDecoder().decode(bytes));
    if (!Array.isArray(data) || !data.length)
      return review("Expected a nonempty array of DICOM datasets.");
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
  const ranges = new Map<string, { first: number; last: number }>();
  for (const t of targets) {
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
      inspect: lookup(uid),
    });
    if (root)
      offer(
        scope + "study" + new URL(root).origin,
        {
          title: "Full study",
          sample,
          address: root,
          accept: dicom,
          inspect: (b, t) => compareInventory(b, t, uid, groups),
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
          inspect: (b, t) => compareInventory(b, t, uid, [group]),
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
          sample: id,
          address: url,
          accept: dicom,
          inspect: (b, t) =>
            compareInventory(b, t, uid, [{ uid: group.uid, instance: [item] }]),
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
  const plan = [...choices.values()].map((c) => c.check);
  if (!targets.length)
    plan.push({
      title: "Updated since",
      recommended: true,
      skip: "No released inventory to compare.",
    });
  for (const check of plan.slice()) {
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
    const outcome = bytes
      ? c.inspect!(bytes, response.headers.get("content-type") || "")
      : inconclusive(
          "Stopped at the client’s 128 MiB limit. Response unverified.",
        );
    return {
      status,
      requestId,
      ...outcome,
      problem: outcome.review ? "Invalid response" : undefined,
    };
  } catch {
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
        inconclusive: !!imageOf,
        detail:
          check.skip ??
          "Could not confirm image dimensions on the sampled instance.",
      });
      continue;
    }
    const prior = known.get(address);
    const result = prior ?? (await execute(check, get));
    known.set(address, result);
    results.push({
      title,
      recommended,
      source: prior ? "Reused" : "Requested",
      requestId: result.requestId,
      review: result.review,
      problem: result.problem,
      inconclusive: result.inconclusive,
      detail: [
        sample,
        result.status ? "HTTP " + result.status : "",
        result.detail,
      ]
        .filter(Boolean)
        .join(" · "),
    });
  }
  update(results, "");
}
