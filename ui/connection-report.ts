import { row, type Row } from "./payload-checks";
import { fileChecks, plannedChecks, get } from "./viewer-store";
import type { Snapshot } from "./report-data";

export function connectionReport(): Snapshot {
  const s = get();
  const rows: Row[] = [];
  const last = (op: string) => s.calls.findLast((c) => c.operation === op);
  const discovery = last("SMART discovery"),
    grant = last("Token exchange");
  const server = URL.canParse(s.iss) ? new URL(s.iss).host : "Unknown server";
  const observed = (r: Row, id?: string) => rows.push({ ...r, requestId: id });
  const missing = (area: Row["area"], title: string, reason: string) =>
    rows.push(row(area, title, "Unverified", reason, "Check", "Not reached"));
  if (s.discoveryIssue)
    observed(
      row("Discovery", "SMART configuration", "Review", s.discoveryIssue),
      discovery?.traceId,
    );
  if (s.preflight)
    observed(
      row(
        "Discovery",
        "Discovery only",
        "Passed",
        "Registration and sign-in were not attempted.",
      ),
    );
  for (const r of s.discoveryRows) observed(r, discovery?.traceId);
  if (!s.discoveryRows.length)
    missing(
      "Discovery",
      "Imaging capability",
      "No readable SMART configuration.",
    );
  if (s.usedOverride)
    observed(
      row(
        "Discovery",
        "Endpoint selection",
        "Unverified",
        "Manual override used. Discovery of that imaging service remains untested.",
      ),
    );
  for (const r of s.grantRows) observed(r, grant?.traceId);
  if (!s.grantRows.length)
    missing(
      "Authorization",
      "Token response",
      s.interrupted
        ? "No authorization code received. Sign-in ended before token exchange."
        : "No token response available.",
    );
  const registration = last("Client registration");
  if (registration?.status === 201)
    observed(
      row(
        "Authorization",
        "Dynamic registration",
        "Passed",
        "The registration endpoint returned HTTP 201.",
      ),
      registration.traceId,
    );
  if (s.connected)
    observed(
      row(
        "Authorization",
        "Patient and imaging permissions",
        "Passed",
        s.connectionMode +
          " · the grant and patient context resolved to an imaging search.",
      ),
      grant?.traceId,
    );
  else
    missing(
      "Authorization",
      "Imaging permissions",
      "No usable grant for this connection.",
    );
  if (!s.inventory.length)
    missing("FHIR", "Patient search", "No completed ImagingStudy search.");
  for (const f of s.inventory)
    observed(
      row("FHIR", f.title, f.review ? "Review" : "Passed", f.detail, "SHALL"),
      f.requestId,
    );
  rows.push(...s.pages.map((r) => ({ ...r })));
  if (s.inventory.length && !s.searchComplete && !s.busy)
    observed(
      row(
        "FHIR",
        "Search coverage",
        "Unverified",
        "Incomplete results. Check pagination links and OperationOutcome entries.",
      ),
    );
  const released = s.studies.filter(
    (t) => t.resource.status !== "entered-in-error",
  );
  const unreachable = released.filter(
    (t) =>
      !t.endpoint(t.resource) &&
      !(
        t.resource.series?.length &&
        t.resource.series.every((g) => t.endpoint(g))
      ),
  ).length;
  if (released.length)
    observed(
      row(
        "FHIR",
        "WADO-RS coverage",
        unreachable ? "Review" : "Passed",
        unreachable
          ? `${unreachable} studies have series without a resolved WADO-RS endpoint. Check included and contained resources.`
          : `Resolved study or series endpoints for ${released.length} released ${released.length === 1 ? "study" : "studies"}.`,
        "SHALL",
      ),
    );
  else
    missing(
      "FHIR",
      "Released inventory",
      s.searchComplete
        ? "No released studies. An empty result can be correct for this patient."
        : "No released inventory to compare.",
    );
  const refs = s.reports
    .flatMap((r) => (Array.isArray(r.imagingStudy) ? r.imagingStudy : []))
    .filter(
      (r) =>
        r?.identifier?.system === "urn:dicom:uid" &&
        typeof r.identifier.value === "string",
    );
  const matched = refs.filter((r) =>
    released.some(
      (t) => t.uid && t.uid === r.identifier?.value?.replace(/^urn:oid:/, ""),
    ),
  ).length;
  if (refs.length || s.reportStatus)
    observed(
      row(
        "FHIR",
        "DiagnosticReport links",
        s.reportStatus
          ? "Unverified"
          : matched === refs.length
            ? "Passed"
            : "Review",
        s.reportStatus
          ? "Optional clinical reports unavailable. Check DiagnosticReport permissions."
          : `${matched} of ${refs.length} report references match visible study UIDs.` +
              (matched < refs.length
                ? " Release policies can limit visibility."
                : ""),
      ),
    );
  for (const c of s.calls
    .filter(
      (c) =>
        !c.operation.includes(" · ") &&
        (!c.status || c.status >= 400 || c.status === 206),
    )
    .slice(-6)) {
    const area =
      c.operation === "DICOM retrieval"
        ? "DICOMweb"
        : c.operation === "SMART discovery"
          ? "Discovery"
          : c.operation === "Clinical reports" ||
              c.operation === "ImagingStudy search"
            ? "FHIR"
            : "Authorization";
    const hint =
      (
        {
          401: "Check token validity and registration.",
          403: "Check patient binding and permissions.",
          406: "Check the requested transfer syntax.",
          206: "Partial response. Compare the returned inventory.",
          503: "Check later attempts for recovery.",
        } as Record<number, string>
      )[c.status] || "Inspect the request and response.";
    observed(
      row(
        area,
        c.operation,
        "Review",
        (c.status ? "HTTP " + c.status : "No response") + " · " + hint,
      ),
      c.traceId,
    );
  }
  if (s.error && !s.interrupted && !s.discoveryIssue) {
    const step = Math.max(0, s.steps.length - 1);
    observed(
      row(
        step === 0
          ? "Discovery"
          : step === 1
            ? "Authorization"
            : step === 2
              ? "FHIR"
              : "DICOMweb",
        "Workflow stopped",
        "Review",
        [
          "Check the advertised endpoints.",
          "Check client registration, requested permissions and patient bindings.",
          "Check the ImagingStudy search and pagination responses.",
          "Check study UIDs and WADO-RS addresses.",
          "Check multipart boundaries and media types.",
          "Check support for the returned transfer syntax.",
        ][step] || "Check the most recent request.",
      ),
    );
  }
  const metrics = fileChecks();
  if (metrics.length) {
    const sum = (k: keyof (typeof metrics)[number]) =>
      metrics.reduce((n, m) => n + m[k], 0);
    const files = sum("files");
    rows.push(
      row(
        "Transfer syntax negotiation",
        "Standard transfer syntax",
        sum("unknown") ? "Unverified" : "Passed",
        sum("unknown")
          ? "Some returned UIDs were not recognized in the DICOM registry. Check whether a standard encoding is also available."
          : "Every sampled file used a registered DICOM transfer syntax.",
        "SHALL",
        files + " file headers",
      ),
    );
    const tests: [string, number, string, string, Row["level"]][] = [
      [
        "File meta information",
        sum("metaErrors"),
        "Media storage SOP class and instance match the dataset.",
        "Check (0002,0002) and (0002,0003) against the dataset SOP identifiers.",
        "Check",
      ],
      [
        "Transfer syntax",
        sum("syntaxErrors"),
        "Each part’s declared transfer syntax matches the file.",
        "Check each Content-Type transfer-syntax against (0002,0010).",
        "SHALL",
      ],
      [
        "SOP Class mapping",
        sum("classes") + sum("unlistedClasses"),
        "DICOM SOP classes match the FHIR instance codings.",
        "Compare (0008,0016) with ImagingStudy.series.instance.sopClass.",
        "Check",
      ],
      [
        "Instance inventory",
        sum("missing") + sum("extra") + sum("duplicates"),
        "No missing, unexpected or duplicate instances within each response.",
        "Check for release changes, derived images and duplicate parts.",
        "Check",
      ],
    ];
    for (const [title, count, ok, problem, level] of tests)
      rows.push(
        row(
          "DICOMweb",
          title,
          count ? "Review" : "Passed",
          count ? `${count} discrepancies. ${problem}` : ok,
          level,
          files + " file headers",
        ),
      );
  } else
    missing(
      "DICOMweb",
      "DICOM file headers",
      "No readable DICOM inventory to compare yet.",
    );
  const plan = plannedChecks();
  for (const [i, p] of plan.entries()) {
    const f = s.spot[i];
    const area = p.variant
      ? "Transfer syntax negotiation"
      : p.pagination ||
          p.title === "Updated since" ||
          p.title === "Study UID search"
        ? "FHIR"
        : "DICOMweb";
    const skip =
      !!f?.notApplicable || (f?.source === "Skipped" && !f.review) || !!p.skip;
    const detail =
      f?.detail ??
      (p.prior
        ? [p.sample, "HTTP " + p.prior.status, p.prior.detail]
            .filter(Boolean)
            .join(" · ")
        : !released.length
          ? s.searchComplete
            ? "No released study available."
            : "Search did not supply a study to test."
          : s.planned && !s.checking
            ? "Checks stopped before this operation."
            : (p.skip ??
              (s.checking === p.title
                ? "Checking…"
                : "Waiting to sample this operation.")));
    const unverified =
      f?.inconclusive ||
      p.prior?.inconclusive ||
      (f?.source === "Skipped" && f.review) ||
      (!f && !p.prior && !s.checking && s.planned > 0) ||
      (!s.connected && !released.length);
    const result =
      f?.notExercised || (p.pagination && p.skip)
        ? "Not exercised"
        : unverified
          ? "Unverified"
          : skip
            ? "Not applicable"
            : !(f || p.prior)
              ? "Ready"
              : (f?.problem ??
                p.prior?.problem ??
                ((f?.review ?? p.prior?.review) ? "Review" : "Passed"));
    observed(
      row(
        area,
        p.title,
        result,
        detail,
        p.pagination ||
          (p.variant && ["compressed", "lossy", "jpeg"].includes(p.variant))
          ? "Check"
          : p.recommended
            ? "SHOULD"
            : "SHALL",
        f?.source ??
          (p.prior ? "Reused" : skip || unverified ? "Skipped" : "Pending"),
      ),
      f?.requestId ?? p.prior?.requestId,
    );
  }
  return {
    server,
    at: s.calls.at(-1)?.at ?? new Date().toISOString(),
    mode:
      s.connectionMode ||
      (s.backend
        ? "Backend Services"
        : s.signed
          ? "Confidential app"
          : "Public app"),
    rows,
  };
}
