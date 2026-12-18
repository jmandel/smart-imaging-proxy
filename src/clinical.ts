import type { Config, Grant } from "./types";
import { orderId, releasedStudies, studyIdentifiers } from "./imaging";
import {
  matchesIdentifierQuery,
  patientResource,
  patientRoleFor,
} from "./patients";
export function clinical(
  req: Request,
  c: Config,
  path: string,
  g: Grant | null,
) {
  const reply = (body: any, status = 200) =>
    Response.json(body, {
      status,
      headers: {
        "Content-Type": "application/fhir+json",
        ...(status === 401 ? { "WWW-Authenticate": "Bearer" } : {}),
      },
    });
  const fail = (status: number) =>
    reply(
      {
        resourceType: "OperationOutcome",
        issue: [
          {
            severity: "error",
            code: status === 404 ? "not-found" : "forbidden",
          },
        ],
      },
      status,
    );
  if (!g) return fail(401);
  if (req.method !== "GET") return fail(405);
  const m =
    /^\/fhir\/(Patient|DiagnosticReport|RelatedPerson|ServiceRequest)(?:\/([\w.-]+))?$/.exec(
      path,
    );
  if (!m) return fail(404);
  const [, type, id] = m;
  if (
    !g.patient ||
    !g.scope
      .split(" ")
      .some(
        (v) =>
          v === "patient/" + type + ".rs" ||
          (id && v === "patient/" + type + ".r"),
      )
  )
    return fail(403);
  const patient = g.patient;
  const subject = { reference: "Patient/" + patient };
  let resource: any = patientResource(patient, patientRoleFor(patient, c));
  if (type === "RelatedPerson") {
    if (patient !== c.patient) return fail(403);
    resource = {
      resourceType: type,
      id: c.guardian,
      patient: subject,
      active: true,
      relationship: [{ text: "Guardian" }],
    };
  }
  let resources = [resource];
  if (type === "DiagnosticReport" || type === "ServiceRequest") {
    const local = (base: string, alternate = false) =>
      releasedStudies({ ...c, alternate }, g).map((study) => ({ base, study }));
    const studies =
      c.archive || !c.imagingBase.startsWith(c.base + "/")
        ? []
        : [
            ...local(c.imagingBase),
            ...(c.secondaryBase ? local(c.secondaryBase, true) : []),
          ];
    if (type === "ServiceRequest") {
      const byAccession = new Map<
        string,
        { base: string; studies: (typeof studies)[number]["study"][] }
      >();
      if (patient !== c.empty) {
        for (const { base, study } of studies) {
          const group = byAccession.get(study.accession) ?? {
            base,
            studies: [],
          };
          group.studies.push(study);
          byAccession.set(study.accession, group);
        }
      }
      resources = [...byAccession.entries()].map(
        ([accessionCode, { base, studies: group }]) => {
          const [, accession] = studyIdentifiers(
            base,
            group[0].uid,
            accessionCode,
          );
          const earliest = Math.min(
            ...group.map((item) => Date.parse(item.started)),
          );
          const authoredOn = new Date(earliest - 30 * 60000).toISOString();
          const reasons = [
            ...new Set(
              group.map((item) => item.report?.reason).filter(Boolean),
            ),
          ];
          const titles = group.map((item) =>
            item.description.replace(/^SYNTHETIC:\s*/i, ""),
          );
          return {
            resourceType: "ServiceRequest",
            id: orderId(accessionCode),
            status: "completed",
            intent: "order",
            category: [
              {
                coding: [
                  {
                    system: "http://snomed.info/sct",
                    code: "363679005",
                    display: "Imaging",
                  },
                ],
              },
            ],
            identifier: [accession],
            subject,
            code: { text: titles.join(" + ") },
            reasonCode: reasons.length
              ? reasons.map((text) => ({ text }))
              : undefined,
            authoredOn,
            performer: [{ display: group[0].site }],
          };
        },
      );
    } else {
      resources =
        patient === c.empty
          ? []
          : studies.map(({ base, study }, index) => {
              const [uid, accession] = studyIdentifiers(
                base,
                study.uid,
                study.accession,
              );
              const report = study.report!;
              const issued = new Date(
                Date.parse(study.started) + 45 * 60000,
              ).toISOString();
              const text = [
                "SYNTHETIC TEST REPORT | " + study.site,
                study.description,
                "Accession " + study.accession + " | " + study.studyDate,
                "Study Instance UID " + study.uid,
                "Indication: " + report.reason,
                "Findings: " + report.findings,
                "Impression: " + report.impression,
              ].join("\n\n");
              return {
                resourceType: type,
                id:
                  patient === c.artPatient
                    ? study.id
                    : index === 0
                      ? "sample"
                      : "sample-" + (index + 1),
                status: "final",
                subject,
                basedOn: [
                  {
                    reference: "ServiceRequest/" + orderId(study.accession),
                    identifier: accession,
                  },
                ],
                identifier: [accession],
                category: [
                  {
                    coding: [
                      {
                        system: "http://terminology.hl7.org/CodeSystem/v2-0074",
                        code: "RAD",
                        display: "Radiology",
                      },
                    ],
                  },
                ],
                effectiveDateTime: study.started,
                issued,
                performer: [{ display: study.site }],
                imagingStudy: [
                  c.varied
                    ? {
                        reference: base + "/ImagingStudy/" + study.id,
                        display: study.description,
                      }
                    : { identifier: uid, display: study.description },
                ],
                code: { text: study.description },
                conclusion: report.impression,
                presentedForm: [
                  {
                    title: "Synthetic imaging report",
                    contentType: "text/plain",
                    data: Buffer.from(text).toString("base64"),
                    creation: issued,
                  },
                ],
              };
            });
      // An archive can supply an identifier, but no findings were authored for it.
      if (patient !== c.empty && c.archive)
        resources = [
          {
            resourceType: type,
            id: "sample",
            status: "final",
            subject,
            code: { text: "Synthetic archive reference" },
            imagingStudy: [
              {
                identifier: {
                  system: "urn:dicom:uid",
                  value: "urn:oid:" + c.archive.study,
                },
              },
            ],
          },
        ];
    }
  }
  if (id) {
    const match = resources.find((r) => r.id === id);
    return match ? reply(match) : fail(404);
  }
  const q = new URL(req.url).searchParams;
  const filter = q.get(type === "Patient" ? "_id" : "patient");
  if (filter && filter !== patient && filter !== "Patient/" + patient)
    return fail(403);
  if (
    type === "Patient" ||
    type === "DiagnosticReport" ||
    type === "ServiceRequest"
  ) {
    const idQueries = q.getAll("identifier");
    if (idQueries.length)
      resources = resources.filter((r) =>
        matchesIdentifierQuery(r.identifier, idQueries),
      );
  }
  const paged = c.varied && type === "DiagnosticReport";
  const start = paged ? Number(q.get("_offset") || 0) : 0;
  if (!Number.isSafeInteger(start) || start < 0) return fail(400);
  const next = new URL(req.url);
  next.searchParams.set("_offset", String(start + 2));
  return reply({
    resourceType: "Bundle",
    link:
      paged && start + 2 < resources.length
        ? [{ relation: "next", url: next.href }]
        : undefined,
    type: "searchset",
    total: resources.length,
    entry: (paged ? resources.slice(start, start + 2) : resources).map(
      (resource) => ({
        resource,
        fullUrl: c.patientBase + "/" + type + "/" + resource.id,
      }),
    ),
  });
}
