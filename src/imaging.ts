import variedSample from "../data/varied.json";
import { codec, jpeg2000, lossless, general } from "./jpeg2000";
import { compressInstance, RLE } from "./rle";
import { representation } from "./dicom-responses";
import { consume } from "./diagnostics";
import { studyContext, validContext } from "./context";
import { inventory, objectsFromArchive } from "./archive";
import art from "../data/art.json";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import studies from "../data/studies.json";
import {
  syntheticInstance,
  syntheticUid,
  withIssuerTags,
  type SyntheticStudy,
  EVRLE,
} from "./fixtures";
import {
  ACCESSION_SYSTEM,
  matchesIdentifierQuery,
  patientResource,
  patientRoleFor,
} from "./patients";
import type { Config, Grant } from "./types";

const BODY_SITE: Record<
  string,
  { system: string; code: string; display: string }
> = {
  CHEST: {
    system: "http://snomed.info/sct",
    code: "51185008",
    display: "Thoracic structure",
  },
  HEAD: {
    system: "http://snomed.info/sct",
    code: "69536005",
    display: "Head structure",
  },
};

// Build the DICOM files and FHIR inventory from the same immutable source.
const chest = studies.find(
  (s) => s.id === "syn-sam-chest-xr-2021",
) as SyntheticStudy;
export const deniedUid = syntheticUid(chest.id);
// Art files are packed in series and instance order. Inflate a study only on retrieval.
function fixture(study: SyntheticStudy | (typeof art)[number]) {
  const bytes = new Map<string, Uint8Array<ArrayBuffer>>();
  const series = study.series.map((s) => ({
    uid: syntheticUid(study.id, s.number),
    description: s.description,
    number: s.number,
    modality: {
      system: "http://dicom.nema.org/resources/ontology/DCM",
      code: s.modality,
    },
    ...("bodyPart" in s && BODY_SITE[s.bodyPart]
      ? { bodySite: BODY_SITE[s.bodyPart] }
      : {}),
    numberOfInstances: s.instances,
    instance: Array.from({ length: s.instances }, (_, i) => {
      const number = i + 1;
      const id = syntheticUid(study.id, s.number, number);
      if ("synthetic" in study)
        bytes.set(
          id,
          syntheticInstance(
            study,
            s as SyntheticStudy["series"][number],
            number,
          ).slice(),
        );
      return {
        uid: id,
        number,
        sopClass: {
          system: "urn:ietf:rfc:3986",
          code: "urn:oid:" + s.sopClass,
        },
      };
    }),
  }));

  const started = study.studyDate + "T" + study.studyTime + "-05:00";
  return {
    ...study,
    series,
    context:
      "synthetic" in study
        ? {
            procedureCode: [
              { text: study.description.replace(/^SYNTHETIC: /, "") },
            ],
            reasonCode: study.report
              ? [{ text: study.report.reason }]
              : undefined,
            location: { display: study.site },
          }
        : undefined,
    get bytes() {
      if (!bytes.size) {
        const packed = gunzipSync(
          readFileSync(new URL("../data/" + study.id + ".gz", import.meta.url)),
        );
        let at = 0;
        for (const group of series)
          for (const i of group.instance) {
            const len = packed.readUInt32LE(at);
            at += 4;
            bytes.set(i.uid, withIssuerTags(packed.subarray(at, at + len)));
            at += len;
          }
      }
      return bytes;
    },
    uid: syntheticUid(study.id),
    started,
    // Simulated import time for these immutable studies.
    lastUpdated: new Date(Date.parse(started) + 3600000).toISOString(),
  };
}
const withheldStudy = fixture(chest);
const [ct, scout, mr, radiograph, followUp] = studies
  .slice(1)
  .map((s) => fixture(s as SyntheticStudy));
const artworks = art.map(fixture);
const variedStudy = fixture(variedSample);
export type FixtureStudy = ReturnType<typeof fixture>;
export function orderId(accession: string) {
  return "order-" + accession.toLowerCase().replace(/[^a-z0-9]+/g, "-");
}
export function exportCatalog() {
  return {
    samReleased: [ct, scout, mr, radiograph, followUp],
    samWithheld: [withheldStudy],
    artReleased: [...artworks, variedStudy],
  };
}
function catalog(
  alternate = false,
  topology?: Config["topology"],
  art = false,
  varied = false,
) {
  if (art) return varied ? [variedStudy, ...artworks] : artworks;
  if (alternate) return [radiograph, followUp];
  if (!topology) return [ct];
  return topology === "mixed"
    ? [ct, scout, mr]
    : [ct, scout, mr, radiograph, followUp];
}
export function summary(
  alternate = false,
  topology?: Config["topology"],
  art = false,
  varied = false,
) {
  return catalog(alternate, topology, art, varied).map(
    ({ uid, description, series }) => ({
      uid,
      description,
      series: series.length,
      instances: series.reduce((n, s) => n + s.numberOfInstances, 0),
    }),
  );
}

function fhir(body: unknown, status = 200) {
  const headers = new Headers({
    "Content-Type": "application/fhir+json",
    "Cache-Control": "no-store",
  });
  if (status === 401) headers.set("WWW-Authenticate", "Bearer");
  return Response.json(body, { status, headers });
}
function error(status: number, code: string, diagnostics: string) {
  return fhir(
    {
      resourceType: "OperationOutcome",
      issue: [{ severity: "error", code, diagnostics }],
    },
    status,
  );
}
function forbidden(c: Config, reason: string) {
  c.explain?.(reason);
  return error(403, "forbidden", "Outside the permitted imaging access.");
}

type Stage = "search" | "retrieval";
function marked(response: Response, stage: Stage, effect?: string) {
  if (effect) response.headers.set("X-Test-Condition", stage + "." + effect);
  return response;
}
async function simulate(c: Config, stage: Stage, effect?: string) {
  if (effect === "delay") await Bun.sleep(2000);
  if (effect === "503") {
    const response = error(
      503,
      "transient",
      "Service temporarily unavailable.",
    );
    response.headers.set("Retry-After", "3");
    return marked(response, stage, effect);
  }
  if (effect === "406")
    return marked(
      error(406, "not-supported", "Requested representation unavailable."),
      stage,
      effect,
    );
  if (effect === "expired")
    return marked(
      forbidden(c, "Simulated expired study context."),
      stage,
      effect,
    );
}

function patientBase(c: Config) {
  return (c.patientBase || c.imagingBase).replace(/\/$/, "");
}
function anchored(c: Config) {
  return patientBase(c) !== c.imagingBase.replace(/\/$/, "");
}
function patientReference(c: Config, id: string) {
  return patientBase(c) + "/Patient/" + id;
}

// Reuse the clinical server's public authorization metadata. The two resource
// endpoints describe each other, with a single authoritative Patient namespace.
export function imagingDiscovery(c: Config, clinicalMetadata: any): Response {
  const anchor = patientBase(c);
  const peer = clinicalMetadata.associated_endpoints?.find(
    (entry: any) => entry.url === c.imagingBase,
  );
  if (
    peer &&
    ((peer.patient_reference_base ?? peer.url).replace(/\/$/, "") !== anchor ||
      !peer.capabilities?.includes("smart-imaging-access"))
  )
    return error(
      502,
      "conflict",
      "Clinical discovery advertises a different imaging capability or patient namespace.",
    );
  const clinical = anchored(c)
    ? anchor
    : (clinicalMetadata.patient_reference_base ?? c.base + "/fhir");
  if (clinical === c.imagingBase) return Response.json(clinicalMetadata);
  return Response.json({
    ...clinicalMetadata,
    capabilities: peer?.capabilities ?? ["smart-imaging-access"],
    patient_reference_base: anchor,
    associated_endpoints: [
      ...(clinicalMetadata.associated_endpoints ?? []).filter(
        (entry: any) => entry.url !== c.imagingBase && entry.url !== clinical,
      ),
      {
        url: clinical,
        capabilities: clinicalMetadata.capabilities ?? [],
        patient_reference_base:
          clinicalMetadata.patient_reference_base ?? clinical,
      },
    ],
  });
}

function deniedReason(g: Grant, patient: string, c: Config, action: "s" | "r") {
  if (patient !== c.patient && patient !== c.artPatient && patient !== c.empty)
    return "Unrecognized patient reference.";
  const context = anchored(c) ? patientReference(c, patient) : patient;
  let permittedAction = false;
  const allowed = g.scope.split(/\s+/).some((scope) => {
    const match =
      /^(patient|system)\/(?:ImagingStudy|\*)\.(read|c?r?u?d?s?)$/.exec(scope);
    if (!match || !(match[2] === "read" || match[2].includes(action)))
      return false;
    permittedAction = true;
    if (match[1] === "patient") return g.patient === context;
    return (
      (patient === c.patient || patient === c.artPatient) &&
      (g.patient === undefined || g.patient === context)
    );
  });
  if (!allowed)
    return permittedAction
      ? "Patient outside grant context."
      : action === "s"
        ? "Missing ImagingStudy search scope."
        : "Missing ImagingStudy read scope.";
}

// Apply the same release policy to inventory, reports and direct retrieval.
export function releasedStudies(c: Config, g: Grant, patient = g.patient) {
  const guardian = "RelatedPerson/" + (c.guardian ?? "sam-guardian");
  const restricted =
    g.fhirUser === guardian || g.fhirUser?.endsWith("/" + guardian);
  return catalog(
    c.alternate,
    c.topology,
    !!c.artPatient && patient === c.artPatient,
    c.varied,
  ).filter((study) => !restricted || study === ct);
}

export function studyIdentifiers(
  base: string,
  uid: string,
  accession?: string,
  accessionSystem = ACCESSION_SYSTEM,
) {
  return [
    { system: "urn:dicom:uid", value: "urn:oid:" + uid },
    {
      system: accessionSystem || base + "/accession",
      value: accession,
      type: {
        coding: [
          {
            system: "http://terminology.hl7.org/CodeSystem/v2-0203",
            code: "ACSN",
          },
        ],
      },
    },
  ].filter((i) => i.value);
}
async function search(url: URL, c: Config, g: Grant) {
  const params = url.searchParams;
  const patients = params.getAll("patient");
  if (patients.length !== 1 || !patients[0])
    return error(400, "required", "Supply one patient reference.");
  const base = c.imagingBase;
  const patient = [c.patient, c.artPatient, c.empty].find(
    (id) =>
      !!id &&
      (patients[0] === patientReference(c, id) ||
        (!anchored(c) &&
          (patients[0] === id || patients[0] === "Patient/" + id))),
  );
  if (!patient) return forbidden(c, "Unrecognized patient reference.");
  const denial = deniedReason(g, patient, c, "s");
  if (denial) return forbidden(c, denial);

  const filters = params.getAll("_lastUpdated");
  if (filters.length && c.archive)
    return error(
      501,
      "not-supported",
      "The archive does not expose study update times.",
    );
  const bounds = [];
  for (const filter of filters) {
    const match =
      /^(gt|ge|le|lt|eq|ne)?(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d))$/.exec(
        filter,
      );
    if (!match || !Number.isFinite(Date.parse(match[2])))
      return error(
        400,
        "invalid",
        "Use an instant with a timezone for _lastUpdated.",
      );
    const [, op = "eq", instant] = match;
    const t = Date.parse(instant);
    bounds.push(
      (value: number) =>
        ({
          gt: value > t,
          ge: value >= t,
          lt: value < t,
          le: value <= t,
          eq: value === t,
          ne: value !== t,
        })[op],
    );
  }
  // Bind continuations to the exact query and grant. A one-use paging
  // condition applies to the entire result set, even after its counter clears.
  const query = new URL(url);
  const count = params.get("_count");
  if (
    count !== null &&
    (params.getAll("_count").length !== 1 ||
      !/^\d+$/.test(count) ||
      !Number.isSafeInteger(Number(count)))
  )
    return error(400, "invalid", "Use one nonnegative integer for _count.");
  const cursor = params.get("_cursor");
  query.searchParams.delete("_cursor");
  let offset = 0;
  let signatureMode: "page" | undefined;
  if (cursor !== null) {
    const [index, signature] = cursor.split(":");
    offset = Number(index);
    if (
      c.diagnosticBase &&
      validContext(signature || "", c, g, "forced:" + offset + ":" + query.href)
    )
      signatureMode = "page";
    if (
      (!c.diagnosticBase && !Number(count)) ||
      params.getAll("_cursor").length !== 1 ||
      cursor !== offset + ":" + signature ||
      !Number.isSafeInteger(offset) ||
      offset < 1 ||
      !signature ||
      (!signatureMode &&
        !validContext(signature, c, g, "page:" + offset + ":" + query.href))
    )
      return forbidden(c, "Invalid or expired search continuation.");
  }
  const effect = offset
    ? signatureMode
    : c.diagnosticBase
      ? consume(c.diagnosticBase, g.client_id, "search")
      : undefined;
  const failure = await simulate(c, "search", effect);
  if (failure) return failure;

  const bundle = {
    resourceType: "Bundle",
    type: "searchset",
    link: [{ relation: "self", url: url.href }],
  };
  if (patient === c.empty || effect === "empty")
    return marked(fhir({ ...bundle, total: 0, entry: [] }), "search", effect);
  const candidates = c.archive
    ? [await inventory(c.archive)]
    : releasedStudies(c, g, patient);
  const entry = [];
  for (const selected of candidates) {
    const meta =
      "lastUpdated" in selected
        ? { lastUpdated: selected.lastUpdated }
        : undefined;
    if (
      meta &&
      !bounds.every((matches) => matches(Date.parse(meta.lastUpdated)))
    )
      continue;
    const identifier = studyIdentifiers(
      base,
      selected.uid,
      selected.accession,
      c.archive ? base + "/accession" : ACCESSION_SYSTEM,
    );
    const found =
      (patient === c.patient || patient === c.artPatient) &&
      params
        .getAll("identifier")
        .every((param) =>
          param
            .split(",")
            .some((token) =>
              identifier.some(
                (id) =>
                  token === id.value || token === id.system + "|" + id.value,
              ),
            ),
        );
    if (!found) continue;

    const accessionId = identifier[1];
    const basedOn =
      !c.archive && accessionId && selected.accession
        ? [
            c.patientBase && (anchored(c) || !c.independentPatient)
              ? {
                  reference:
                    patientBase(c) +
                    "/ServiceRequest/" +
                    orderId(selected.accession),
                  identifier: accessionId,
                }
              : {
                  identifier: accessionId,
                  display: "Order " + selected.accession,
                },
          ]
        : undefined;
    // Response-local references must resolve on this same page even without _include.
    const endpoint = "urn:uuid:" + crypto.randomUUID();
    const study = {
      resourceType: "ImagingStudy",
      id: selected.id,
      meta,
      status: "available",
      identifier,
      subject: { reference: patientReference(c, patient) },
      basedOn,
      description: selected.description,
      ...("context" in selected ? selected.context : undefined),
      started: selected.started,
      modality: [
        ...new Map(
          selected.series.map((s) => [s.modality.code, s.modality]),
        ).values(),
      ],
      numberOfSeries: selected.series.length,
      numberOfInstances: selected.series.reduce(
        (n, s) => n + s.instance.length,
        0,
      ),
      endpoint: [{ reference: endpoint }],
      series: selected.series,
    };
    const wado = {
      resourceType: "Endpoint",
      status: "active",
      connectionType: {
        system:
          "http://terminology.hl7.org/CodeSystem/endpoint-connection-type",
        code: "dicom-wado-rs",
      },
      payloadType: [
        {
          coding: [
            {
              system:
                "http://terminology.hl7.org/CodeSystem/endpoint-payload-type",
              code: "any",
            },
          ],
        },
      ],
      address:
        c.base + "/wado/" + studyContext({ ...c, patient }, g, selected.uid),
    };
    entry.push(
      {
        fullUrl: base + "/ImagingStudy/" + selected.id,
        resource:
          c.varied &&
          selected.uid !== variedStudy.uid &&
          selected.series.length > 1
            ? {
                ...study,
                description: undefined,
                numberOfInstances: undefined,
                numberOfSeries: undefined,
                endpoint: undefined,
                series: study.series.map((group) => ({
                  ...group,
                  numberOfInstances: undefined,
                  endpoint: study.endpoint,
                })),
              }
            : study,
        search: { mode: "match" },
      },
      { fullUrl: endpoint, resource: wado, search: { mode: "include" } },
    );
  }
  const total = entry.length / 2;
  // Simulate a partial search without suggesting that the subset is exhaustive.
  if (effect === "incomplete") {
    const outcome = {
      resource: {
        resourceType: "OperationOutcome",
        issue: [
          {
            severity: "warning",
            code: "incomplete",
            diagnostics:
              "Simulated timeout. Additional matching studies may exist.",
          },
        ],
      },
      search: { mode: "outcome" },
    };
    return marked(
      fhir({
        ...bundle,
        entry: [...entry.slice(0, total > 1 && count !== "0" ? 2 : 0), outcome],
      }),
      "search",
      effect,
    );
  }
  const limit = count === null ? total : Number(count);
  const size = effect === "page" ? Math.min(1, limit) : limit;
  if (size && offset + size < total) {
    const index = offset + size;
    const signature = studyContext(
      c,
      g,
      (effect === "page" ? "forced:" : "page:") + index + ":" + query.href,
    );
    query.searchParams.set("_cursor", index + ":" + signature);
    bundle.link.push({ relation: "next", url: query.href });
  }
  // Each match and its included Endpoint must travel together.
  const page = entry.slice(2 * offset, 2 * (offset + size));
  if (effect === "unlisted") {
    // Modify only this response. The archive, declared totals and other clients stay intact.
    for (const { resource } of page) {
      if (!("series" in resource)) continue;
      const index = resource.series.findIndex(
        (group) => group.instance.length > 1,
      );
      if (index < 0) continue;
      const changed = {
        ...resource,
        series: resource.series.map((g, i) =>
          i === index ? { ...g, instance: g.instance.slice(0, -1) } : g,
        ),
      };
      return marked(
        fhir({
          ...bundle,
          total,
          entry: page.map((e) =>
            e.resource === resource ? { ...e, resource: changed } : e,
          ),
        }),
        "search",
        effect,
      );
    }
    return fhir({ ...bundle, total, entry: page });
  }
  return marked(fhir({ ...bundle, total, entry: page }), "search", effect);
}

// Score each offered representation using its most specific acceptable range.
function qualityFor(
  header: string | null,
  offered: string,
  part?: string,
  available = EVRLE,
) {
  let rank = -1,
    quality = 0;
  for (const range of (header || "*/*").split(",")) {
    const [media, ...params] = range.split(";").map((v) => v.trim());
    const specificity = ["*/*", offered.split("/")[0] + "/*", offered].indexOf(
      media.toLowerCase(),
    );
    if (specificity < 0) continue;
    const fields = new Map(
      params.map((param) => {
        const [key, value = ""] = param.split("=");
        return [
          key.trim().toLowerCase(),
          value.trim().replace(/^"|"$/g, "").toLowerCase(),
        ] as const;
      }),
    );
    if (fields.has("type") && fields.get("type") !== part) continue;
    const syntax = fields.get("transfer-syntax");
    if (
      syntax === undefined
        ? available !== EVRLE
        : syntax !== "*" && syntax !== available
    )
      continue;
    const q = Number(fields.get("q") ?? 1);
    if (!Number.isFinite(q) || q < 0 || q > 1) continue;
    const priority =
      specificity * 4 +
      Number(fields.has("type")) +
      Number(syntax === available);
    if (priority > rank) {
      rank = priority;
      quality = q;
    } else if (priority === rank) quality = Math.max(quality, q);
  }
  return quality;
}

async function retrieve(path: string, req: Request, c: Config, g: Grant) {
  if (path.startsWith("/wado/studies/"))
    return forbidden(c, "Missing study context prefix.");
  const route =
    /^\/wado\/([^/]+)\/studies\/([^/]+)(?:\/series\/([^/]+)(?:\/instances\/([^/]+))?)?(?:\/(metadata|rendered|bulkdata|frames\/\d+))?$/.exec(
      path,
    );
  if (!route) return error(404, "not-found", "Unknown WADO-RS path.");
  const [, assertion, study, group, instance, operation] = route;
  const patient =
    c.artPatient &&
    (artworks.some((a) => a.uid === study) ||
      (c.varied && study === variedStudy.uid))
      ? c.artPatient
      : c.patient;
  const denial = deniedReason(g, patient, c, "r");
  if (denial) return forbidden(c, denial);
  if (!validContext(assertion, { ...c, patient }, g, study))
    return forbidden(c, "Invalid or expired study context.");
  if (c.archive && study !== c.archive.study)
    return forbidden(c, "Study outside archive configuration.");
  const selected = c.archive
    ? await inventory(c.archive)
    : releasedStudies(c, g, patient).find((item) => item.uid === study);
  if (!selected) return forbidden(c, "Study unavailable under release policy.");
  const groups = selected.series.filter((s) => !group || s.uid === group);
  const objects = groups
    .flatMap((s) => s.instance)
    .filter((i) => !instance || i.uid === instance);
  if (!objects.length)
    return error(404, "not-found", "No matching DICOM object.");
  if (operation && operation !== "metadata" && !instance)
    return error(
      404,
      "not-found",
      "Choose an instance and an available frame.",
    );
  if (operation && c.archive)
    return error(
      501,
      "not-supported",
      "The archive adapter supports DICOM file retrieval only.",
    );
  const accept = req.headers.get("Accept");
  const media =
    operation === "metadata"
      ? "application/dicom+json"
      : operation === "rendered"
        ? qualityFor(accept, "image/jpeg") > qualityFor(accept, "image/png")
          ? "image/jpeg"
          : "image/png"
        : "multipart/related";
  const part =
    media === "multipart/related"
      ? operation
        ? "application/octet-stream"
        : "application/dicom"
      : undefined;
  const choices =
    !operation &&
    !c.archive &&
    !(
      study === variedStudy.uid &&
      groups.some((g) => g.uid === variedStudy.series[1].uid)
    )
      ? [EVRLE, RLE, lossless, general]
      : [EVRLE];
  const best = choices
    .map((transfer) => ({
      transfer,
      q: qualityFor(accept, media, part, transfer),
    }))
    .sort((a, b) => b.q - a.q)[0];
  const transfer = best.transfer;
  if (!best.q)
    return error(
      406,
      "not-supported",
      operation
        ? "Requested representation unavailable."
        : "No accepted DICOM transfer syntax is available.",
    );
  const effect = c.diagnosticBase
    ? consume(c.diagnosticBase, g.client_id, "retrieval")
    : undefined;
  const failure = await simulate(c, "retrieval", effect);
  if (failure) return failure;
  const boundary = crypto.randomUUID();
  const files =
    "patientId" in selected
      ? await objectsFromArchive(
          c.archive!,
          groups,
          selected.patientId,
          group,
          instance,
        )
      : objects.map((i) => selected.bytes.get(i.uid)!);
  if (c.varied && !operation) files.reverse();
  if (operation)
    return marked(
      await representation(
        files,
        c.base + "/wado/" + assertion + "/studies/" + study,
        media,
        operation === "bulkdata"
          ? "all"
          : operation.startsWith("frames/")
            ? Number(operation.slice(7))
            : 1,
      ),
      "retrieval",
      effect === "partial" ? undefined : effect,
    );
  const jp =
    transfer === lossless || transfer === general ? await codec() : undefined;
  const partial = effect === "partial" && files.length > 1;
  const content = (partial ? files.slice(0, -1) : files).flatMap((file) => [
    "--" +
      boundary +
      "\r\nContent-Type: application/dicom; transfer-syntax=" +
      transfer +
      "\r\n\r\n",
    jp
      ? jpeg2000(file, transfer, jp)
      : transfer === RLE
        ? compressInstance(file)
        : file,
    "\r\n",
  ]);
  return marked(
    new Response(new Blob([...content, "--" + boundary + "--\r\n"]), {
      status: partial ? 206 : 200,
      headers: {
        "Content-Type":
          'multipart/related; type="application/dicom"; boundary=' + boundary,
        "Cache-Control": "no-store",
        Vary: "Accept",
      },
    }),
    "retrieval",
    effect === "partial" && !partial ? undefined : effect,
  );
}

function patientDeniedReason(
  g: Grant,
  c: Config,
  action: "s" | "r",
  targetId?: string,
) {
  let permittedAction = false;
  let systemAllowed = false;
  let patientAllowed = false;
  for (const scope of g.scope.split(/\s+/)) {
    const match = /^(patient|system)\/(?:Patient|\*)\.(read|c?r?u?d?s?)$/.exec(
      scope,
    );
    if (!match || !(match[2] === "read" || match[2].includes(action))) continue;
    permittedAction = true;
    if (match[1] === "system") systemAllowed = true;
    else patientAllowed = true;
  }
  if (!permittedAction)
    return action === "s"
      ? "Missing Patient search scope."
      : "Missing Patient read scope.";
  if (systemAllowed && g.patient === undefined) return undefined;
  if (patientAllowed && g.patient) {
    if (targetId && targetId !== g.patient)
      return "Patient outside grant context.";
    return undefined;
  }
  return "Patient outside grant context.";
}

function localPatient(url: URL, id: string | undefined, c: Config, g: Grant) {
  const knownIds = [c.patient, c.artPatient, c.empty].filter(
    (v): v is string => !!v,
  );
  if (id) {
    const denial = patientDeniedReason(g, c, "r", id);
    if (denial) return forbidden(c, denial);
    if (!knownIds.includes(id))
      return error(404, "not-found", "Unknown Patient.");
    return fhir(patientResource(id, patientRoleFor(id, c)));
  }
  const denial = patientDeniedReason(g, c, "s");
  if (denial) return forbidden(c, denial);
  const q = url.searchParams;
  const filterId = q.get("_id");
  const normalizedFilter = filterId?.replace(/^Patient\//, "");
  if (g.patient && normalizedFilter && normalizedFilter !== g.patient)
    return forbidden(c, "Patient outside grant context.");
  let ids = g.patient
    ? knownIds.filter((candidate) => candidate === g.patient)
    : knownIds;
  if (normalizedFilter)
    ids = ids.filter((candidate) => candidate === normalizedFilter);
  let resources = ids.map((candidate) =>
    patientResource(candidate, patientRoleFor(candidate, c)),
  );
  const idQueries = q.getAll("identifier");
  if (idQueries.length)
    resources = resources.filter((r) =>
      matchesIdentifierQuery(r.identifier, idQueries),
    );
  return fhir({
    resourceType: "Bundle",
    type: "searchset",
    total: resources.length,
    link: [{ relation: "self", url: url.href }],
    entry: resources.map((resource) => ({
      fullUrl: c.imagingBase + "/Patient/" + resource.id,
      resource,
      search: { mode: "match" },
    })),
  });
}

export async function imaging(
  req: Request,
  config: Config,
  grant: Grant | null,
): Promise<Response> {
  if (!grant || !(grant.exp > Date.now() / 1000))
    return error(401, "login", "A valid access token is required.");
  if (req.method !== "GET") return error(405, "not-supported", "Use GET.");
  const url = new URL(req.url);
  const prefix = new URL(config.base).pathname.replace(/\/$/, "");
  const path = url.pathname.slice(prefix.length);
  if (!url.pathname.startsWith(prefix + "/"))
    return error(404, "not-found", "Unknown sandbox.");
  const imagingPath = new URL(config.imagingBase).pathname.replace(/\/$/, "");
  try {
    if (url.pathname === imagingPath + "/ImagingStudy")
      return await search(url, config, grant);
    if (
      !anchored(config) &&
      url.pathname.startsWith(imagingPath + "/Patient")
    ) {
      const m = /^\/Patient(?:\/([\w.-]+))?$/.exec(
        url.pathname.slice(imagingPath.length),
      );
      if (m) return localPatient(url, m[1], config, grant);
    }
    return await retrieve(path, req, config, grant);
  } catch (cause) {
    if (!config.archive) throw cause;
    return error(
      502,
      "exception",
      "Could not verify the configured DICOMweb study.",
    );
  }
}
