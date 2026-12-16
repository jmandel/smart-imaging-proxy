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
  const pkce = list(config?.code_challenge_methods_supported).includes("S256");
  return [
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
export function grantChecks(grant: any, response: Response) {
  const bearer =
    typeof grant?.access_token === "string" &&
    !!grant.access_token.trim() &&
    /^Bearer$/i.test(grant?.token_type);
  const expires = grant?.expires_in;
  const json = /^application\/json\b/i.test(
    response.headers.get("content-type") || "",
  );
  return [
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
  const released = matches.filter((s) => s.status !== "entered-in-error");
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
  for (const [i, s] of matches.entries()) {
    const subject = s.subject?.reference;
    if (
      typeof subject !== "string" ||
      (subject.startsWith("Patient/") ? imaging + "/" + subject : subject) !==
        patientUrl
    )
      mark(
        "subject",
        i,
        "Missing or different subject.reference. Compare with the requested patient and namespace.",
      );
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
    if (s.status === "entered-in-error") continue;
    const groups = list(s.series);
    const seriesIds = new Set(),
      instanceIds = new Set();
    let total = 0;
    const count = (n: unknown, expected: number) => {
      if (n === undefined) return;
      nCounts++;
      if (n !== expected)
        mark(
          "counts",
          i,
          "Declared series or instance count differs from the listed inventory. Check the release policy and FHIR mapping.",
        );
    };
    count(s.numberOfSeries, groups.length);
    if (s.status === "available" && !groups.length)
      mark("series", i, "An available study has no released series.");
    for (const [j, g] of groups.entries()) {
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
      count(g?.numberOfInstances, items.length);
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
    count(s.numberOfInstances, total);
    for (const ref of [s, ...groups].flatMap((r) => list(r?.endpoint))) {
      const id = ref?.reference;
      const target =
        typeof id === "string" &&
        (id.startsWith("#")
          ? list(s.contained).find((e) => e?.id === id.slice(1))
          : entries.find(
              (e) =>
                e?.fullUrl === id ||
                id === "Endpoint/" + e?.resource?.id ||
                e?.fullUrl?.endsWith?.("/" + id),
            )?.resource);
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
  test(
    "Patient references",
    problems.get("subject"),
    "Each study refers to the requested patient.",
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
    released.some(
      (s) =>
        s.endpoint?.length || list(s.series).some((g) => g?.endpoint?.length),
    ),
  );
  return rows;
}
