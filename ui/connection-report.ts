import { reportMatch } from "./clinical-links";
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
  rows.push(...s.coverage);
  const released = s.studies.filter((t) => t.retrievable);
  if (
    s.inventory.length &&
    !s.pages.some((r) => r.title === "Entered-in-error studies")
  )
    rows.push(
      row(
        "FHIR",
        "Entered-in-error studies",
        "Not exercised",
        "No studies in this search were marked entered in error. Image link withdrawal could not be checked.",
        "SHOULD",
        "Search results",
      ),
    );
  if (s.inventory.length && !s.pages.some((r) => r.title === "Metadata only"))
    rows.push(
      row(
        "FHIR",
        "Metadata-only studies",
        "Not exercised",
        "No studies without image links were observed.",
        "Check",
        "Search results",
      ),
    );
  const seriesOnly = released.filter((t) => !t.endpoint(t.resource));
  const inherited = released.flatMap(
    (t) =>
      t.resource.series?.filter(
        (g) => !t.endpoint(g) && t.endpoint(t.resource),
      ) ?? [],
  ).length;
  const direct = released.flatMap(
    (t) => t.resource.series?.filter((g) => t.endpoint(g)) ?? [],
  ).length;
  if (released.length) {
    const missing = seriesOnly.reduce(
      (n, t) =>
        n + (t.resource.series?.filter((g) => !t.endpoint(g)).length ?? 0),
      0,
    );
    observed(
      row(
        "FHIR",
        "WADO-RS coverage",
        inherited + direct ? "Passed" : "Not exercised",
        inherited + direct
          ? released.length +
              " released studies. " +
              inherited +
              " series inherit a study link and " +
              direct +
              " have a direct WADO-RS link." +
              (missing
                ? " " +
                  missing +
                  " more series have no retrieval link and may be metadata only."
                : "")
          : "A study advertises retrieval without a series inventory.",
        "SHALL",
      ),
    );
    observed(
      row(
        "FHIR",
        "Series-level routing",
        direct ? "Passed" : "Not exercised",
        direct
          ? direct +
              " series have their own retrieval address. " +
              seriesOnly.length +
              " studies rely entirely on series links."
          : "No separate series links were supplied. Series retrieval uses the study address.",
        "Check",
        "Search results",
      ),
    );
  } else if (s.searchComplete)
    observed(
      row(
        "FHIR",
        "Released inventory",
        "Not exercised",
        "No study in this search offers image retrieval. An empty or metadata-only result can be valid.",
        "Check",
        "Search results",
      ),
    );
  else
    missing("FHIR", "Released inventory", "No released inventory to compare.");
  if (s.connected && s.inventory.length) {
    const ok = (name: string) =>
      s.calls.some((c) => c.operation === name && c.status === 200);
    const shared =
      ok("ImagingStudy search") &&
      (ok("DICOM retrieval") ||
        s.spot.some(
          (f) =>
            f.title === "Instance" &&
            !f.review &&
            !f.inconclusive &&
            f.source !== "Skipped",
        ));
    const clinical = ok("Clinical reports");
    observed(
      row(
        "Authorization",
        "Single-token workflow",
        shared ? "Passed" : "Not exercised",
        shared
          ? "One grant was accepted for " +
              (clinical ? "clinical reports, " : "") +
              "study search and DICOM retrieval."
          : "A successful search and image retrieval are needed to check token reuse.",
        "SHALL",
        "This connection",
      ),
    );
  }
  const accessions = s.reports.flatMap((r) =>
    s.studies.flatMap((t) => {
      if (!r.imagingStudy?.some?.((ref) => ref && reportMatch(ref, t, s.iss)))
        return [];
      return (Array.isArray(r.identifier) ? r.identifier : []).flatMap((id) => {
        if (
          !id?.system ||
          !id.value ||
          !id.type?.coding?.some?.(
            (code: { code?: string }) => code?.code === "ACSN",
          )
        )
          return [];
        const other = t.resource.identifier?.filter(
          (a) =>
            a?.system === id.system &&
            a.value &&
            a.type?.coding?.some((c) => c.code === "ACSN"),
        );
        return other?.length
          ? [
              {
                matches: other.some((a) => a.value === id.value),
                id: r.traceId,
              },
            ]
          : [];
      });
    }),
  );
  const differing = accessions.filter((a) => !a.matches);
  if (s.reports.length)
    observed(
      row(
        "FHIR",
        "Report accession",
        !accessions.length
          ? "Not exercised"
          : differing.length
            ? "Review"
            : "Passed",
        !accessions.length
          ? "No linked report and study supplied accession numbers in the same namespace."
          : differing.length
            ? differing.length +
              " report accessions differ from their linked study. Check identifier systems and mappings."
            : "Accession numbers agree across " +
              accessions.length +
              " report and study pairs.",
      ),
      (differing[0] ?? accessions[0])?.id,
    );
  const refs = s.reports
    .flatMap((r) => (Array.isArray(r.imagingStudy) ? r.imagingStudy : []))
    .filter((r) => r?.reference || r?.identifier?.system === "urn:dicom:uid");
  const matched = refs.filter((r) =>
    s.studies.some((t) => reportMatch(r, t, s.iss)),
  ).length;
  if (s.reports.length || s.reportMismatches)
    observed(
      row(
        "FHIR",
        "Clinical report patient",
        s.reportMismatches ? "Review" : "Passed",
        s.reportMismatches
          ? s.reportMismatches +
              " reports excluded because the subject was missing or different."
          : "All returned active reports reference the requested clinical patient.",
      ),
      s.reportMismatchTrace ?? s.reports[0]?.traceId,
    );
  if (refs.length || s.reportStatus)
    observed(
      row(
        "FHIR",
        "DiagnosticReport links",
        s.reportStatus
          ? "Unverified"
          : matched === refs.length
            ? "Passed"
            : "Not exercised",
        s.reportStatus
          ? "Clinical report search incomplete. Inspect the request and granted permissions."
          : matched +
              " of " +
              refs.length +
              " report references match visible studies by UID or address." +
              (matched < refs.length
                ? " Release policies can limit visibility."
                : ""),
      ),
      s.reports[0]?.traceId,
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
    const multi = sum("multiframe");
    observed(
      row(
        "DICOMweb",
        "Multiframe pixel data",
        !multi ? "Not exercised" : sum("badFrames") ? "Review" : "Passed",
        !multi
          ? "No supported uncompressed multiframe sample was retrieved."
          : sum("badFrames")
            ? sum("badFrames") +
              " files have an inconsistent frame count or pixel data length."
            : "Frame counts and pixel lengths agree in " +
              multi +
              " sampled files.",
        "Check",
        "DICOM files",
      ),
    );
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
    for (const [title, checked, bad, tag, field, level] of [
      [
        "Series numbers",
        sum("seriesNumbers"),
        sum("badSeriesNumbers"),
        "(0020,0011)",
        "series.number",
        "SHALL",
      ],
      [
        "Instance numbers",
        sum("instanceNumbers"),
        sum("badInstanceNumbers"),
        "(0020,0013)",
        "series.instance.number",
        "SHALL",
      ],
      [
        "Study date",
        sum("dates"),
        sum("badDates"),
        "(0008,0020)",
        "ImagingStudy.started",
        "Check",
      ],
      [
        "Accession number",
        sum("accessions"),
        sum("badAccessions"),
        "(0008,0050)",
        "ImagingStudy.identifier",
        "Check",
      ],
      [
        "Series modality",
        sum("modalities"),
        sum("badModalities"),
        "(0008,0060)",
        "series.modality",
        "Check",
      ],
    ] as const) {
      rows.push(
        row(
          "DICOMweb",
          title,
          !checked ? "Not exercised" : bad ? "Review" : "Passed",
          !checked
            ? "No comparable source values for " + tag + "."
            : bad
              ? bad +
                " of " +
                checked +
                " comparisons differ. Check " +
                field +
                " against DICOM " +
                tag +
                "."
              : field +
                " matches DICOM " +
                tag +
                " in " +
                checked +
                " comparisons.",
          level,
          "FHIR and DICOM",
        ),
      );
    }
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
        sum("extra") +
          " unlisted, " +
          sum("missing") +
          " missing and " +
          sum("duplicates") +
          " duplicate instances across sampled responses. Compare the FHIR list with the returned files and check for changes in release policy.",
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
  } else if (released.length)
    missing(
      "DICOMweb",
      "DICOM file headers",
      "No readable DICOM inventory to compare yet.",
    );
  const plan = plannedChecks();
  for (const [i, p] of plan.entries()) {
    const f = s.spot[i];
    const area =
      p.area ??
      (p.variant
        ? "Transfer syntax negotiation"
        : p.fhir ||
            p.title === "Updated since" ||
            p.title === "Study UID search"
          ? "FHIR"
          : "DICOMweb");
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
      f?.notExercised || (s.searchComplete && skip) || (p.pagination && p.skip)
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
