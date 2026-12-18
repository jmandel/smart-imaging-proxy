// Only fixed diagnostic messages and counts leave these validators. Payloads,
// resource IDs and endpoint paths never enter the shareable report.
export const areas = [
  "Discovery",
  "Authorization",
  "FHIR",
  "DICOMweb",
  "Transfer syntax negotiation",
] as const;
export const outcomes = [
  "Passed",
  "Review",
  "Unverified",
  "Not applicable",
  "Ready",
  "Unsupported",
  "Unavailable",
  "Invalid response",
  "Not exercised",
] as const;
export type Result = (typeof outcomes)[number];
export type Row = {
  area: (typeof areas)[number];
  title: string;
  result: Result;
  detail: string;
  level: "SHALL" | "SHOULD" | "Check";
  source: string;
  requestId?: string;
};
export const row = (
  area: Row["area"],
  title: string,
  result: Result,
  detail: string,
  level: Row["level"] = "Check",
  source = "Observed",
): Row => ({ area, title, result, detail, level, source });
const list = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const secure = (value: unknown) => {
  if (typeof value !== "string" || !URL.canParse(value)) return false;
  const u = new URL(value);
  return (
    !u.username &&
    !u.password &&
    !u.hash &&
    (u.protocol === "https:" ||
      (u.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)))
  );
};
export function discoveryChecks(
  config: any,
  backend: boolean,
  signed: boolean,
  algorithm?: string,
) {
  const peers = list(config?.associated_endpoints);
  const services = [config, ...peers].filter((s) =>
    list(s?.capabilities).includes("smart-imaging-access"),
  );
  const urls = peers.map((p) => p?.url);
  const bad =
    urls.some((u) => !secure(u)) ||
    new Set(urls).size !== urls.length ||
    services.some(
      (s) =>
        s?.patient_reference_base !== undefined &&
        !secure(s.patient_reference_base),
    ) ||
    (config?.associated_endpoints !== undefined &&
      !Array.isArray(config.associated_endpoints));
  const endpoints =
    secure(config?.token_endpoint) &&
    (backend || secure(config?.authorization_endpoint));
  const method = signed ? "private_key_jwt" : "none";
  const methods = list(config?.token_endpoint_auth_methods_supported);
  const grants = list(config?.grant_types_supported);
  const grant = backend ? "client_credentials" : "authorization_code";
  const algorithms = list(
    config?.token_endpoint_auth_signing_alg_values_supported,
  );
  const signedSupported = algorithms.some(
    (a) => a === "ES384" || a === "RS384",
  );
  const pkce = list(config?.code_challenge_methods_supported).includes("S256");
  return [
    ...(signed && algorithm
      ? [
          row(
            "Discovery",
            "Selected signing algorithm",
            algorithms.includes(algorithm)
              ? "Passed"
              : algorithms.length
                ? "Review"
                : "Unverified",
            algorithms.includes(algorithm)
              ? "The selected algorithm is advertised for token endpoint authentication."
              : "The selected algorithm is absent from the advertised signing algorithms.",
          ),
        ]
      : []),
    row(
      "Discovery",
      "Grant type",
      grants.includes(grant) ? "Passed" : "Review",
      grants.includes(grant)
        ? grant + " appears in grant_types_supported."
        : "The selected flow requires " +
            grant +
            " in grant_types_supported for in-band discovery.",
      "SHALL",
    ),
    ...(backend || grants.includes("client_credentials")
      ? [
          row(
            "Discovery",
            "Backend client authentication",
            methods.includes("private_key_jwt") && signedSupported
              ? "Passed"
              : "Review",
            methods.includes("private_key_jwt") && signedSupported
              ? "The token endpoint advertises private_key_jwt and ES384 or RS384."
              : "Check token_endpoint_auth_methods_supported and token_endpoint_auth_signing_alg_values_supported for asymmetric SMART authentication.",
            "SHALL",
          ),
          row(
            "Discovery",
            "Backend imaging scope",
            list(config?.scopes_supported).includes("system/ImagingStudy.rs")
              ? "Passed"
              : "Review",
            list(config?.scopes_supported).includes("system/ImagingStudy.rs")
              ? "system/ImagingStudy.rs is listed in scopes_supported."
              : "Consider advertising system/ImagingStudy.rs in scopes_supported.",
            "SHOULD",
          ),
        ]
      : []),
    ...(!backend
      ? [
          row(
            "Discovery",
            "Authorization code response",
            list(config?.response_types_supported).includes("code")
              ? "Passed"
              : "Review",
            list(config?.response_types_supported).includes("code")
              ? "The authorization endpoint advertises the code response type."
              : "Check response_types_supported for code.",
          ),
        ]
      : []),
    row(
      "Discovery",
      "Imaging capability",
      services.length ? "Passed" : "Review",
      services.length
        ? `smart-imaging-access advertised on ${services.length} FHIR ${services.length === 1 ? "base" : "bases"}.`
        : "No smart-imaging-access capability on the starting base or its associated endpoints.",
      "SHALL",
    ),
    row(
      "Discovery",
      "Endpoint declarations",
      bad ? "Review" : "Passed",
      bad
        ? "Check associated endpoint URLs for duplicates, malformed addresses or invalid patient_reference_base."
        : `${peers.length} associated ${peers.length === 1 ? "endpoint" : "endpoints"}. Declared base URLs use HTTPS or loopback.`,
    ),
    row(
      "Discovery",
      "OAuth endpoints",
      endpoints ? "Passed" : "Review",
      endpoints
        ? backend
          ? "Token endpoint supplied for Backend Services."
          : "Authorization and token endpoint addresses are usable."
        : "Check SMART endpoint addresses for this access method.",
    ),
    row(
      "Discovery",
      "Client authentication",
      !methods.length
        ? "Unverified"
        : methods.includes(method)
          ? "Passed"
          : "Review",
      !methods.length
        ? "No token authentication methods advertised."
        : methods.includes(method)
          ? signed
            ? "The server advertises private_key_jwt."
            : "The server advertises “none” for public clients."
          : "The selected method (" +
            method +
            ") is absent from token_endpoint_auth_methods_supported.",
    ),
    row(
      "Discovery",
      "PKCE S256",
      backend ? "Not applicable" : pkce ? "Passed" : "Review",
      backend
        ? "Client credentials do not use an authorization code."
        : pkce
          ? "S256 appears in code_challenge_methods_supported."
          : "S256 was not advertised for authorization code exchange.",
    ),
  ];
}
const normBase = (value: string) => value.replace(/\/+$/, "");
const validLogicalId = (value: string) =>
  /^[a-zA-Z0-9.-]{1,64}$/.test(value) && value !== "." && value !== "..";

export function grantChecks(
  grant: any,
  response: Response,
  targets?: { iss: string; imaging: string; patientBase?: string }[],
  backend = false,
) {
  const bearer =
    typeof grant?.access_token === "string" &&
    !!grant.access_token.trim() &&
    /^Bearer$/i.test(grant?.token_type);
  const expires = grant?.expires_in;
  const noStore = response.headers
    .get("cache-control")
    ?.split(",")
    .some((v) => v.trim().toLowerCase() === "no-store");
  const json = /^application\/json\b/i.test(
    response.headers.get("content-type") || "",
  );
  const rows: Row[] = [
    row(
      "Authorization",
      "Token response caching",
      noStore ? "Passed" : "Review",
      noStore
        ? "Cache-Control includes no-store."
        : "Check the token response for Cache-Control: no-store.",
    ),
    row(
      "Authorization",
      "Token response",
      bearer && json ? "Passed" : "Review",
      bearer && json
        ? "JSON contains a nonempty access token and Bearer token type."
        : "Expected JSON with a nonempty access_token and token_type Bearer.",
    ),
    row(
      "Authorization",
      "Token lifetime",
      expires == null
        ? "Unverified"
        : Number.isInteger(expires) && expires > 0
          ? "Passed"
          : "Review",
      expires == null
        ? "No expires_in supplied."
        : Number.isInteger(expires) && expires > 0
          ? "The grant expires in " + expires + " seconds."
          : "Expected a positive integer in expires_in.",
    ),
  ];

  const hasDetails = grant?.authorization_details !== undefined;
  if (targets?.length || hasDetails) {
    if (backend) {
      rows.push(
        row(
          "Authorization",
          "Authorization details",
          "Not applicable",
          "Backend Services client credentials grants do not use per-endpoint authorization_details.",
          "Check",
          "Token exchange",
        ),
      );
    } else {
      const imagingTargets = targets ?? [];
      const singleUnified =
        imagingTargets.length === 1 &&
        normBase(imagingTargets[0].imaging) === normBase(imagingTargets[0].iss);
      if (!hasDetails) {
        rows.push(
          row(
            "Authorization",
            "Authorization details",
            singleUnified ? "Passed" : "Review",
            singleUnified
              ? "Single-endpoint unified server relies on top-level patient context."
              : "Multi-endpoint interactive grants require authorization_details entries for each imaging endpoint.",
            singleUnified ? "Check" : "SHALL",
            "Token exchange",
          ),
        );
      } else if (!Array.isArray(grant.authorization_details)) {
        rows.push(
          row(
            "Authorization",
            "Authorization details",
            "Review",
            "Expected authorization_details to be a JSON array.",
            "SHALL",
            "Token exchange",
          ),
        );
      } else {
        const smartEntries = grant.authorization_details.filter(
          (entry: any) => entry?.type === "smart_on_fhir",
        );
        const issues: string[] = [];
        if (!smartEntries.length)
          issues.push(
            "No smart_on_fhir entries found in authorization_details.",
          );
        for (const entry of smartEntries) {
          if (
            !Array.isArray(entry.locations) ||
            !entry.locations.length ||
            entry.locations.some((loc: unknown) => !secure(loc))
          ) {
            issues.push(
              "Each smart_on_fhir entry needs a nonempty locations array of HTTPS or loopback URLs.",
            );
            break;
          }
          if (
            entry.fhirVersions !== undefined &&
            (!Array.isArray(entry.fhirVersions) ||
              !entry.fhirVersions.length ||
              entry.fhirVersions.some(
                (v: unknown) => typeof v !== "string" || !v.trim(),
              ))
          ) {
            issues.push(
              "fhirVersions, when present, must be a nonempty array of version strings.",
            );
            break;
          }
          if (
            entry.scope !== undefined &&
            (typeof entry.scope !== "string" || !entry.scope.trim())
          ) {
            issues.push(
              "scope in authorization_details, when present, must be a nonempty string.",
            );
            break;
          }
        }
        let validatedEndpoints = 0;
        for (const target of imagingTargets) {
          const imaging = normBase(target.imaging);
          const anchor = normBase(target.patientBase ?? imaging);
          const anchored = imaging !== anchor;
          const matches = smartEntries.filter((entry: any) =>
            list(entry.locations).some(
              (loc: unknown) =>
                typeof loc === "string" && normBase(loc) === imaging,
            ),
          );
          if (matches.length > 1) {
            issues.push(
              "Conflicting smart_on_fhir entries target the same imaging endpoint.",
            );
            break;
          }
          if (!matches.length) continue;
          const binding = matches[0];
          const patient = binding.patient;
          const prefix = anchor + "/Patient/";
          const validAbsolute =
            typeof patient === "string" &&
            patient.startsWith(prefix) &&
            validLogicalId(patient.slice(prefix.length));
          const validLocal =
            !anchored && typeof patient === "string" && validLogicalId(patient);
          if (!validAbsolute && !validLocal) {
            issues.push(
              anchored
                ? "Anchored imaging endpoint requires an absolute patient URL matching patient_reference_base."
                : "Independent or unified imaging endpoint patient binding does not match its Patient namespace.",
            );
            break;
          }
          validatedEndpoints++;
        }
        if (imagingTargets.length && !validatedEndpoints && !issues.length)
          issues.push(
            "No smart_on_fhir entry in authorization_details matched an advertised imaging endpoint.",
          );
        rows.push(
          row(
            "Authorization",
            "Authorization details",
            issues.length ? "Review" : "Passed",
            issues.length
              ? issues[0]
              : `Validated ${smartEntries.length} smart_on_fhir ${smartEntries.length === 1 ? "entry" : "entries"}` +
                  (validatedEndpoints
                    ? ` covering ${validatedEndpoints} imaging ${validatedEndpoints === 1 ? "endpoint" : "endpoints"}.`
                    : "."),
            "SHALL",
            "Token exchange",
          ),
        );
      }
    }
  }
  return rows;
}
const oid = (value: unknown) =>
  typeof value === "string" &&
  value.length <= 64 &&
  /^[0-2](?:\.(?:0|[1-9][0-9]*))+$/.test(value);
const urn = (value: unknown) =>
  typeof value === "string" &&
  value.startsWith("urn:oid:") &&
  oid(value.slice(8));
const statuses = new Set([
  "registered",
  "available",
  "cancelled",
  "entered-in-error",
  "unknown",
]);
// Resolve only within this Bundle and the referencing study. A matching ID
// on another server must not substitute for the referenced Endpoint.
export function resolveEndpoint(
  id: unknown,
  study: any,
  entries: any[],
  imaging: string,
) {
  if (typeof id !== "string" || !id) return;
  if (id.startsWith("#"))
    return list(study.contained).find((e) => e?.id === id.slice(1));
  const base = imaging.replace(/\/+$/, "") + "/";
  const absolute = URL.canParse(id, base) ? new URL(id, base).href : undefined;
  return entries.find(
    (e) =>
      e?.fullUrl === id ||
      (absolute && e?.fullUrl === absolute) ||
      (!e?.fullUrl && e?.resource?.id && id === "Endpoint/" + e.resource.id),
  )?.resource;
}
export function fhirChecks(
  bundle: any,
  type: string,
  patientUrl: string,
  page: number,
  server: number,
  imaging: string,
) {
  const entries = list(bundle?.entry);
  const matches = entries
    .map((e) => e?.resource)
    .filter((r) => r?.resourceType === "ImagingStudy");
  const references = (s: any) =>
    [s, ...list(s.series)].flatMap((r) => list(r?.endpoint));
  const wado = (s: any, source: any) =>
    list(source?.endpoint).some(
      (ref) =>
        resolveEndpoint(ref?.reference, s, entries, imaging)?.connectionType
          ?.code === "dicom-wado-rs",
    );
  const active = matches.filter((s) => s.status !== "entered-in-error");
  const released = active.filter(
    (s) => wado(s, s) || list(s.series).some((g) => wado(s, g)),
  );
  const errors = matches.filter((s) => s.status === "entered-in-error");
  const metadataOnly = active.filter(
    (s) => !released.includes(s) && !references(s).length,
  );
  const source = "Search " + server + " · page " + page;
  const rows: Row[] = [];
  function test(
    title: string,
    issue: string | undefined,
    ok: string,
    level: Row["level"] = "Check",
    applicable = true,
  ) {
    rows.push(
      row(
        "FHIR",
        title,
        !applicable ? "Not applicable" : issue ? "Review" : "Passed",
        !applicable ? "No applicable resources on this page." : issue || ok,
        level,
        source,
      ),
    );
  }
  const searchset =
    bundle?.resourceType === "Bundle" &&
    bundle?.type === "searchset" &&
    (bundle.entry === undefined || Array.isArray(bundle.entry));
  test(
    "Search Bundle",
    !searchset
      ? "Expected a searchset Bundle with an entry array when populated."
      : !/^application\/(?:fhir\+)?json\b/i.test(type)
        ? "Check the FHIR JSON response media type."
        : undefined,
    `JSON searchset with ${matches.length} ImagingStudy matches.`,
  );
  if (!searchset) return rows;
  const names = entries.map((e) => e?.fullUrl).filter(Boolean);
  test(
    "Bundle entries",
    entries.some(
      (e) =>
        !e?.resource?.resourceType ||
        (e.resource.resourceType === "ImagingStudy" &&
          e.search?.mode &&
          e.search.mode !== "match") ||
        (e.resource.resourceType === "Endpoint" &&
          e.search?.mode &&
          e.search.mode !== "include"),
    )
      ? "Check resource types and search modes. Studies are matches and referenced endpoints are includes."
      : new Set(names).size !== names.length
        ? "Repeated fullUrl values. Check resource versions and endpoint resolution."
        : undefined,
    "Entries have resource types, distinct supplied fullUrls and consistent search modes.",
    "Check",
    !!entries.length,
  );
  const links = list(bundle.link).filter((l) => l?.relation === "next");
  if (links.length)
    test(
      "Next link",
      links.length > 1 ||
        links.some(
          (l) =>
            typeof l.url !== "string" ||
            !l.url ||
            !URL.canParse(l.url, patientUrl),
        )
        ? "Expected one usable next link per nonfinal page."
        : undefined,
      "The page advertises one usable next link.",
      "Check",
      !!links.length,
    );
  const problems = new Map<string, string>();
  const mark = (name: string, index: number, reason: string) => {
    if (!problems.has(name))
      problems.set(name, `Study ${index + 1} · ${reason}`);
  };
  let nSeries = 0,
    nItems = 0,
    nCounts = 0;
  const studyUids = new Set<string>();
  const normalizedImaging = normBase(imaging);
  const localNamespace = patientUrl.startsWith(normalizedImaging + "/Patient/");
  let relativeCount = 0;
  let absoluteCount = 0;
  for (const [i, s] of matches.entries()) {
    const subject = s.subject?.reference;
    if (typeof subject !== "string" || !subject) {
      mark(
        "subject",
        i,
        "Missing subject.reference. Compare with the requested patient and namespace.",
      );
    } else if (subject.startsWith("Patient/")) {
      relativeCount++;
      if (!localNamespace)
        mark(
          "subject",
          i,
          "Externally anchored imaging server returned a relative subject.reference instead of an absolute clinical Patient URL.",
        );
      else if (normalizedImaging + "/" + subject !== patientUrl)
        mark(
          "subject",
          i,
          "Relative subject.reference resolves to a different patient on this imaging server.",
        );
    } else {
      absoluteCount++;
      if (subject !== patientUrl)
        mark(
          "subject",
          i,
          "Absolute subject.reference differs from the requested patient and namespace.",
        );
    }
    if (!statuses.has(s.status))
      mark("status", i, "Missing or unknown ImagingStudy.status.");
    const ids = list(s.identifier).filter(
      (id) => id?.system === "urn:dicom:uid",
    );
    if (ids.length !== 1 || !urn(ids[0]?.value) || studyUids.has(ids[0].value))
      mark(
        "uid",
        i,
        "Expected one distinct urn:dicom:uid identifier with a valid urn:oid: value.",
      );
    else studyUids.add(ids[0].value);
    const modalities = list(s.modality);
    if (
      !modalities.length ||
      modalities.some((m) => typeof m?.code !== "string" || !m.code.trim())
    )
      mark("modality", i, "Expected a study modality coding with a code.");
    if (s.status === "entered-in-error") continue;
    const groups = list(s.series);
    if (
      groups.some(
        (g) =>
          g?.modality?.code &&
          !modalities.some((m) => m?.code === g.modality.code),
      )
    )
      mark(
        "modality",
        i,
        "A series modality is missing from the study modality list.",
      );
    const seriesIds = new Set(),
      instanceIds = new Set();
    let total = 0;
    const count = (n: unknown, expected: number, kind: string) => {
      if (n === undefined) return;
      nCounts++;
      if (n !== expected)
        mark(
          "counts",
          i,
          kind +
            " · declared " +
            String(typeof n === "number" ? n : "invalid count") +
            " but listed " +
            expected +
            ". Check the release policy and FHIR mapping.",
        );
    };
    const root = wado(s, s);
    if (root) count(s.numberOfSeries, groups.length, "Study series");
    if (root && !groups.length)
      mark("series", i, "An available study has no released series.");
    for (const [j, g] of groups.entries()) {
      if (!root && !wado(s, g)) continue;
      nSeries++;
      const items = list(g?.instance);
      if (
        !oid(g?.uid) ||
        seriesIds.has(g.uid) ||
        !g.modality?.code ||
        !items.length
      )
        mark(
          "series",
          i,
          `Series ${j + 1} needs a unique DICOM UID, modality code and listed instances.`,
        );
      seriesIds.add(g?.uid);
      count(
        g?.numberOfInstances,
        items.length,
        "Series " + (j + 1) + " instances",
      );
      total += items.length;
      for (const [k, item] of items.entries()) {
        if (
          !oid(item?.uid) ||
          instanceIds.has(item.uid) ||
          !urn(item.sopClass?.code) ||
          item.sopClass?.system !== "urn:ietf:rfc:3986"
        )
          mark(
            "instance",
            i,
            `Series ${j + 1}, instance ${k + 1} · check the SOP Instance UID, uniqueness and SOP Class urn:oid: coding.`,
          );
        instanceIds.add(item?.uid);
      }
    }
    nItems += total;
    if (root || (groups.length && groups.every((g) => wado(s, g))))
      count(s.numberOfInstances, total, "Study instances");
    for (const ref of [s, ...groups].flatMap((r) => list(r?.endpoint))) {
      const id = ref?.reference;
      const target = resolveEndpoint(id, s, entries, imaging);
      if (target?.resourceType !== "Endpoint")
        mark(
          "links",
          i,
          "A referenced Endpoint could not be resolved on the same Bundle page. Check _include and contained resources.",
        );
      else if (
        target.connectionType?.code === "dicom-wado-rs" &&
        (target.status !== "active" ||
          !secure(target.address) ||
          !list(target.payloadType).length)
      )
        mark(
          "links",
          i,
          "Check WADO-RS Endpoint status, address and payloadType.",
        );
    }
  }
  const refStyle =
    relativeCount && absoluteCount
      ? "relative and absolute references"
      : relativeCount
        ? "relative references"
        : "absolute URLs";
  test(
    "Patient references",
    problems.get("subject"),
    "Each study refers to the requested patient (" +
      (localNamespace
        ? "local namespace; " + refStyle
        : "externally anchored absolute URL") +
      ").",
    "SHALL",
    !!matches.length,
  );
  test(
    "Study status",
    problems.get("status"),
    "Study status codes are recognized.",
    "Check",
    !!matches.length,
  );
  test(
    "Study UID encoding",
    problems.get("uid"),
    "Study UID identifiers are distinct and use urn:oid: values.",
    "SHALL",
    !!matches.length,
  );
  test(
    "Study modality",
    problems.get("modality"),
    "Each study has at least one modality coding.",
    "SHALL",
    !!matches.length,
  );
  if (errors.length) {
    test(
      "Entered-in-error studies",
      errors.some((s) => wado(s, s) || list(s.series).some((g) => wado(s, g)))
        ? "An entered-in-error study still advertises WADO-RS retrieval. Remove its image links."
        : errors.some((s) =>
              references(s).some(
                (ref) => !resolveEndpoint(ref?.reference, s, entries, imaging),
              ),
            )
          ? "An unresolved endpoint prevents checking withdrawal of image links."
          : undefined,
      "No WADO-RS links on " + errors.length + " entered-in-error studies.",
      "SHOULD",
    );
  }
  if (metadataOnly.length)
    rows.push(
      row(
        "FHIR",
        "Metadata only",
        "Not exercised",
        metadataOnly.length +
          " studies have no retrieval links. Their inventory cannot be checked against DICOM files.",
        "Check",
        source,
      ),
    );
  const outcomes = entries.filter(
    (e) => e?.resource?.resourceType === "OperationOutcome",
  );
  if (outcomes.length)
    test(
      "Search outcomes",
      outcomes.some(
        (e) => e.search?.mode !== "outcome" || !list(e.resource.issue).length,
      )
        ? "Expected mode outcome and an issue list for each OperationOutcome."
        : undefined,
      "Outcome entries are separate from study matches.",
    );
  test(
    "Series inventory",
    problems.get("series"),
    `${nSeries} series with distinct UIDs, modality codes and listed instances.`,
    "SHALL",
    !!released.length,
  );
  test(
    "SOP identifiers",
    problems.get("instance"),
    `${nItems} unique instance identifiers and SOP Class codings checked within their studies.`,
    "SHALL",
    nItems > 0,
  );
  test(
    "Declared counts",
    problems.get("counts"),
    `${nCounts} supplied counts agree with the listed inventory.`,
    "Check",
    nCounts > 0,
  );
  test(
    "Endpoint resolution",
    problems.get("links"),
    "Referenced endpoints resolve and WADO-RS declarations have active status, a usable address and payload type.",
    "Check",
    active.some(
      (s) =>
        s.endpoint?.length || list(s.series).some((g) => g?.endpoint?.length),
    ),
  );
  return rows;
}

export function searchCoverage(
  input: {
    count: number;
    totals: number[];
    reported: boolean;
    repeated: boolean;
    continuation?: "cycle" | "limit";
  },
  server: number,
) {
  const { count, totals, reported, repeated, continuation } = input;
  const issues = [
    reported &&
      "The server reported an incomplete search in OperationOutcome. Additional studies may exist.",
    continuation === "cycle" &&
      "A next link repeated. The client stopped to avoid a loop.",
    continuation === "limit" && "More results remain after 50 pages.",
    repeated && "A Study Instance UID appeared more than once in this search.",
    totals.length > 1 && "The reported total changed between pages.",
    !continuation &&
      totals.length === 1 &&
      totals[0] !== count &&
      "The server reported " +
        totals[0] +
        " matches and returned " +
        count +
        ". The total may be an estimate.",
  ].filter(Boolean);
  return row(
    "FHIR",
    "Search coverage",
    repeated || continuation === "cycle"
      ? "Review"
      : issues.length
        ? "Unverified"
        : "Passed",
    issues.join(" ") ||
      "Reached the end of the search with " +
        count +
        " matches." +
        (totals.length ? " The supplied total agrees." : " No total supplied."),
    "Check",
    "Search " + server,
  );
}
