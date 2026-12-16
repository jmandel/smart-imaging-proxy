import { parseDicom } from "dicom-parser";
import { multipart } from "./viewer-dicom";
import type { Finding } from "../src/checks";

type Item = { uid: string; sopClass?: { code?: string } };
type Group = { uid: string; instance?: Item[] };
type Outcome = Pick<Finding, "detail" | "review"> & { image?: boolean };
const review = (detail: string): Outcome => ({ detail, review: true });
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
    syntaxErrors = 0,
    image = false;
  for (const part of parts) {
    const data = parseDicom(part.bytes, { untilTag: "x7fe00010" });
    if (data.string("x0020000d") !== study)
      return review(
        "A Study Instance UID differs from the requested study. Check the archive mapping.",
      );
    const key = data.string("x0020000e") + "/" + data.string("x00080018");
    if (seen.has(key)) duplicates++;
    seen.add(key);
    if (!expected.has(key)) extra++;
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
    syntaxErrors &&
      `${syntaxErrors} parts have a missing transfer-syntax header parameter or one that differs from the file.`,
  ].filter(Boolean);
  return {
    image,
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
};
export type Evidence = Outcome & { requestId?: string; status: number };
export type Target = {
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
  (uid: string, series: string, instance: string): Inspect =>
  (b, t) => {
    if (!/^application\/dicom\+json\b/i.test(t))
      return review("Expected DICOM JSON.");
    const data = JSON.parse(new TextDecoder().decode(b));
    return Array.isArray(data) &&
      data.length === 1 &&
      [
        ["0020000D", uid],
        ["0020000E", series],
        ["00080018", instance],
      ].every(([tag, value]) => data[0][tag]?.Value?.[0] === value)
      ? { detail: "DICOM JSON matches all three UIDs." }
      : review(
          "Expected metadata for the selected study, series and instance.",
        );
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
    const cutoff = now.toISOString();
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
              Date.parse(r.meta.lastUpdated) <= now.getTime(),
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
          return review(
            "Matches lack meta.lastUpdated. Cannot tell whether the server honored the time filter.",
          );
        return {
          detail: results.length
            ? "All first-page matches are newer than the cutoff."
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
            inspect: metadata(uid, group.uid, item.uid),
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
  return plan.sort((a, b) => Number(!!a.recommended) - Number(!!b.recommended));
}
type FetchCheck = (
  url: string,
  accept: string,
  title: string,
) => Promise<Response>;
async function execute(c: Check, get: FetchCheck): Promise<Evidence> {
  let response: Response;
  try {
    response = await get(c.address!, c.accept!, c.title);
  } catch (error) {
    if (!(error instanceof TypeError || error instanceof DOMException))
      throw error;
    return {
      status: 0,
      ...review(
        "No response. Check the network, timeout and browser access in API requests.",
      ),
    };
  }
  const status = response.status;
  const requestId = response.headers
    .get("x-request-id")
    ?.match(/^rq_[a-zA-Z0-9-]+$/)?.[0];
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
      ...review(
        c.recommended && [400, 404, 405, 406, 501].includes(status)
          ? "Unavailable for this sample or representation."
          : problem || "Inspect the path and response in API requests.",
      ),
    };
  }
  try {
    const bytes = await read(response);
    return {
      status,
      requestId,
      ...(bytes
        ? c.inspect!(bytes, response.headers.get("content-type") || "")
        : review(
            "Stopped at the client’s 128 MiB limit. Response unverified.",
          )),
    };
  } catch {
    return {
      status,
      requestId,
      ...review(
        "Could not read the response. Check the media type and response format.",
      ),
    };
  }
}
export type CheckFinding = Finding & {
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
