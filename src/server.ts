import { sharing } from "./sharing";
import { conformancePage } from "./conformance-page";
import { timingSafeEqual, createHash } from "node:crypto";
import { checkDiscovery } from "./check-discovery";
import { brandIcon } from "./brand";
import { clientTypes, externalDocument } from "./discovery";
import { inventory } from "./archive";
import { isDeepStrictEqual } from "node:util";
import { example } from "./examples";
import { datasetRoute } from "./dataset-export";
import {
  openStore,
  config,
  settings,
  trust,
  allowEndpoint,
  discover,
  validate,
  Invalid,
  type Settings,
} from "./config";
import {
  auth,
  discovery,
  resetSessions,
  clearAuth,
  diagnosticGrant,
  getGrant,
} from "./auth";
import {
  record,
  diagnostics,
  openDiagnostics,
  bindDiagnostics,
  operatorActivity,
  registrationInventory,
  publicAddress,
  adminActivity,
} from "./diagnostics";
import { clinical } from "./clinical";
import { imaging, summary } from "./imaging";
import { join } from "node:path";
import type { Config } from "./types";
const publicDir = join(import.meta.dir, "../public");
const json = Response.json;
function error(message: string, status = 400) {
  return json({ error: message }, { status });
}
const scripts = new Map<string, string>();
async function script(name: string) {
  if (!scripts.has(name)) {
    const result = await Bun.build({
      entrypoints: [join(import.meta.dir, "../ui/" + name + ".tsx")],
      target: "browser",
      minify: true,
      define: { "process.env.NODE_ENV": '"production"' },
    });
    if (!result.success) throw new Error(result.logs.join("\n"));
    scripts.set(name, await result.outputs[0].text());
  }
  return new Response(scripts.get(name), {
    headers: { "Content-Type": "text/javascript" },
  });
}
function page(viewer = false, missing = false, report = false) {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>SMART Imaging · Reference sandbox</title><link rel="icon" href="/icon.svg"><script src="/theme.js"></script><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/console.css">${viewer ? '<link rel="stylesheet" href="/viewer.css">' : ""}</head><body><div id="root">${missing ? '<main class="wrap"><h1>Page unavailable</h1><a href="/">SMART Imaging Access</a></main>' : ""}</div><script type="module" src="/${report ? "report" : viewer ? "viewer" : "app"}.js"></script></body></html>`,
    {
      status: missing ? 404 : 200,
      headers: { "Content-Type": "text/html;charset=utf-8" },
    },
  );
}
function details(base: string, s: Settings) {
  const c = config(base, s);
  const { name, mode, patient, empty, expected, registration, topology } = s;
  const {
    patientBase: clinicalBase,
    imagingBase,
    secondaryBase,
    independentPatient,
  } = c;
  const ref =
    topology === "independent"
      ? independentPatient
      : clinicalBase === imagingBase
        ? patient
        : clinicalBase + "/Patient/" + patient;
  const emptyRef =
    topology === "independent"
      ? "ris-empty"
      : clinicalBase === imagingBase
        ? empty
        : clinicalBase + "/Patient/" + empty;
  const emptySearch =
    empty &&
    imagingBase +
      "/ImagingStudy?" +
      new URLSearchParams({
        patient: emptyRef!,
        _include: "ImagingStudy:endpoint",
      });
  const search =
    imagingBase +
    "/ImagingStudy?" +
    new URLSearchParams({ patient: ref!, _include: "ImagingStudy:endpoint" });
  return {
    name,
    mode,
    base,
    clinicalBase,
    sampleAuthorization: s.issuer ? undefined : base + "/authorize",
    artPatient: s.artPatient,
    artStudies: s.artPatient
      ? summary(false, c.topology, true, c.varied)
      : undefined,
    artSearch: s.artPatient
      ? imagingBase +
        "/ImagingStudy?" +
        new URLSearchParams({
          patient: clinicalBase + "/Patient/" + s.artPatient,
          _include: "ImagingStudy:endpoint",
        })
      : undefined,
    patient,
    empty,
    imagingBase,
    registration:
      mode === "external-authorization" ? registration : base + "/register",
    clientTypes: clientTypes(s),
    registrationGuide: s.registrationGuide,
    expected,
    topology,
    secondaryBase,
    independentPatient,
    search,
    emptySearch,
    studies:
      s.imagingBase || s.archive
        ? []
        : [
            ...summary(false, c.topology),
            ...(secondaryBase ? summary(true) : []),
          ],
  };
}
function connectionSettings(s: Settings) {
  const { name, expected, registrationGuide, contextSecret, ...connection } = s;
  // Normalize optional fields absent from the stored JSON.
  return JSON.parse(JSON.stringify(connection));
}
function awaitingApproval(s: Settings, origin: string) {
  const missing = new Set<string>();
  for (const url of [s.tokenUrl, s.introspectionUrl, s.archive?.base]) {
    if (!url) continue;
    try {
      allowEndpoint(url, origin);
    } catch {
      missing.add(new URL(url).origin);
    }
  }
  return [...missing];
}
async function operator(base: string, s: Settings) {
  const { privateKey, contextSecret, archive, ...safe } = s;
  const c = config(base, s);
  return {
    ...safe,
    base,
    inspectionKeys:
      s.mode === "external-ehr" ? s.inspectionKeys : c.inspectionKeys,
    archiveBase: archive?.base,
    study: archive?.study,
    hasCredential: !!archive?.credential,
    setup: details(base, s),
    pendingOrigins: awaitingApproval(s, new URL(base).origin),
    discovery: {
      clinical: await (await metadata(c, s, c.patientBase!)).json(),
      imaging: await (await metadata(c, s, c.imagingBase)).json(),
    },
  };
}
async function metadata(c: Config, s: Settings, target: string) {
  const local = discovery(c, target);
  if (!local.ok || !s.issuer) return local;
  return json(externalDocument(await local.json(), s));
}
function guide(base: string, s: Settings) {
  const d = details(base, s);
  const origin = new URL(base).origin;
  const summary = (items: typeof d.studies) =>
    items
      .map((i) => i.description + " (" + i.instances + " images)")
      .join(", ");
  const lines = [
    "# SMART Imaging sandbox",
    "",
    "Open " + base + " or GET " + base + "/info for the JSON inventory.",
    "Start discovery at " + d.clinicalBase + "/.well-known/smart-configuration",
    "Registration — " +
      (d.registration ||
        d.registrationGuide ||
        "ask the authorization server operator"),
    "Client modes — " + d.clientTypes.join(", "),
    "",
    "## Try a request",
    "",
    ...(s.userApps !== "none"
      ? [
          "For user access request launch/patient patient/ImagingStudy.rs with PKCE S256.",
          ...(d.sampleAuthorization
            ? [
                "For the synthetic account picker send Accept: application/json on the authorization GET.",
              ]
            : ["Follow the external issuer’s sign-in flow."]),
        ]
      : []),
    ...(!s.issuer || s.systemClient
      ? [
          "For Backend Services register a public key and request system/ImagingStudy.rs.",
        ]
      : []),
    "Use the patient binding for each imaging endpoint. These example searches require the matching bearer.",
    "",
    "- " +
      s.patient +
      " — " +
      (summary(d.studies) ||
        s.expected ||
        "confirm the expected results with the server team"),
    "  GET " + d.search,
    ...(d.secondaryBase
      ? [
          "  GET " +
            d.secondaryBase +
            "/ImagingStudy?" +
            new URLSearchParams({
              patient: "ris-987",
              _include: "ImagingStudy:endpoint",
            }),
        ]
      : []),
    ...(d.artStudies
      ? [
          "- " + d.artPatient + " — " + summary(d.artStudies),
          "  GET " + d.artSearch,
        ]
      : []),
    ...(s.empty && s.userApps !== "none"
      ? [
          "- " +
            s.empty +
            " — optional empty-result test with patient authorization",
          "  GET " + d.emptySearch,
        ]
      : []),
    "",
    "Resolve the dicom-wado-rs Endpoint for each study. Preserve its full address when appending the study, series or instance path.",
    "See " +
      origin +
      "/guides/client.txt for HTTP examples and " +
      origin +
      "/llms.txt for other tasks.",
  ];
  return lines.join("\n") + "\n";
}
export function start(
  port = 4210,
  path = process.env.DB_PATH || ".local/sandboxes.sqlite",
) {
  const publicOrigin = process.env.PUBLIC_ORIGIN;
  const hash = (s: string) => createHash("sha256").update(s).digest();
  const adminHash = process.env.ADMIN_TOKEN?.trim()
    ? hash(process.env.ADMIN_TOKEN.trim())
    : null;
  if (
    publicOrigin &&
    (new URL(publicOrigin).origin !== publicOrigin ||
      !publicOrigin.startsWith("https://"))
  )
    throw Error("PUBLIC_ORIGIN must be an HTTPS origin");
  const store = openStore(path);
  const library = sharing(path);
  const closeDiagnostics = openDiagnostics(path);
  let origin = "";
  const route = async (req: Request): Promise<Response> => {
    const u = new URL(req.url),
      p = u.pathname;
    if (u.origin !== origin)
      return error("Use " + origin + " to access this local server.", 421);
    if (
      p === "/admin" ||
      p === "/api/admin/activity" ||
      p === "/api/admin/sandboxes" ||
      p === "/api/admin/connections"
    ) {
      if (!adminHash) return error("Not found.", 404);
      if (
        req.method !== "GET" &&
        !(p === "/api/admin/connections" && req.method === "POST")
      )
        return error("Use GET.", 405);
      if (p === "/admin") return page();
      if (req.headers.has("origin") && req.headers.get("origin") !== origin)
        return error("Use the local console", 403);
      const supplied = req.headers
        .get("authorization")
        ?.match(/^Bearer (\S+)$/i)?.[1];
      if (!supplied || !timingSafeEqual(hash(supplied), adminHash))
        return error("Organizer access required.", 401);
      if (p === "/api/admin/connections") return library.route(req, p);
      if (p === "/api/admin/sandboxes")
        return json(
          store.inventory().map(({ id, s, created, builtin }) => {
            const base = origin + "/s/" + id,
              c = config(base, s);
            return {
              id,
              created,
              builtin,
              name: s.name,
              enabled: s.enabled,
              topology: c.topology,
              externalAuth: !!s.issuer,
              services: {
                Authorization: publicAddress(s.issuer || base),
                "Clinical FHIR": publicAddress(c.patientBase!),
                "Imaging FHIR": publicAddress(c.imagingBase),
                ...(c.secondaryBase
                  ? { "Second imaging service": publicAddress(c.secondaryBase) }
                  : {}),
                DICOMweb: s.archive
                  ? publicAddress(s.archive.base)
                  : s.imagingBase
                    ? "Via imaging FHIR"
                    : "Reference archive",
              },
              registrations: s.issuer ? [] : registrationInventory(base),
            };
          }),
        );
      return adminActivity(origin, u.searchParams);
    }
    if (req.method === "OPTIONS") return new Response(null, { status: 204 });
    if (
      /^\/api\/(identities|connections)(\/|$)/.test(p) ||
      p.startsWith("/client/jwks")
    ) {
      if (
        req.method !== "GET" &&
        req.method !== "HEAD" &&
        req.headers.has("origin") &&
        req.headers.get("origin") !== origin
      )
        return error("Use the local client.", 403);
      try {
        return await library.route(req, p);
      } catch (e) {
        if (e instanceof Invalid || e instanceof TypeError)
          return error("Check the connection fields and server URLs.");
        throw e;
      }
    }
    if (["GET", "HEAD"].includes(req.method)) {
      if (/^\/c\/[\w-]+$/.test(p)) {
        const data = await library.route(req, "/api/connections/" + p.slice(3));
        if (!data.ok) return error("Connection unavailable.", 404);
        return page(true);
      }
      if (p === "/icon.svg")
        return new Response(brandIcon, {
          headers: { "Content-Type": "image/svg+xml" },
        });
      if (p === "/examples/imaging-check.mjs")
        return new Response(Bun.file(join(publicDir, p)), {
          headers: { "Content-Type": "text/javascript; charset=utf-8" },
        });
      if (p === "/conformance")
        return new Response(conformancePage, {
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      if (p === "/report") return page(true, false, true);
      if (p === "/report.js") return script("report");
      if (p.startsWith("/examples/")) return example(p);
      if (p === "/dataset" || p.startsWith("/dataset/"))
        return datasetRoute(p, origin, req.headers.get("accept"));
      if (["/server-setup", "/setup/"].includes(p))
        return Response.redirect(origin + "/setup" + u.search);
      if (["/register", "/sandbox"].includes(p))
        return Response.redirect(origin + "/s/demo");
      if (
        ["/", "/client", "/viewer", "/setup", "/manage", "/interop"].includes(p)
      )
        return page(p === "/viewer" || p === "/client");
      if (
        [
          "/theme.js",
          "/scan.svg",
          "/style.css",
          "/console.css",
          "/viewer.css",
        ].includes(p)
      )
        return new Response(Bun.file(join(publicDir, p)));
      if (
        p === "/llms.txt" ||
        p === "/llms-full.txt" ||
        p.startsWith("/guides/")
      ) {
        const index = await Bun.file(join(publicDir, "llms.txt")).text();
        const paths = [
          ...new Set(
            Array.from(
              index.matchAll(/\$ORIGIN(\/guides\/[a-z-]+\.txt)/g),
              (m) => m[1],
            ),
          ),
        ];
        const read = (path: string) => Bun.file(join(publicDir, path)).text();
        const content =
          p === "/llms.txt"
            ? index
            : p === "/llms-full.txt"
              ? [index, ...(await Promise.all(paths.map(read)))].join("\n")
              : paths.includes(p)
                ? await read(p)
                : null;
        if (!content) return error("Unknown guide. See /llms.txt.", 404);
        return new Response(content.replaceAll("$ORIGIN", origin), {
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        });
      }
      if (p === "/viewer.js" || p === "/app.js") return script(p.slice(1, -3));
      if (p === "/build-an-app") return Response.redirect(origin + "/s/demo");
      if (p === "/build-a-server") return Response.redirect(origin + "/client");
    }
    if (p.startsWith("/api/")) {
      if (req.headers.has("origin") && req.headers.get("origin") !== origin)
        return error("Use the local console", 403);
      const write = ["PUT", "POST"].includes(req.method);
      if (
        write &&
        !req.headers.get("content-type")?.startsWith("application/json")
      )
        return error("Send JSON.", 415);
      const raw = write ? await req.json().catch(() => null) : null;
      if (write && (!raw || typeof raw !== "object" || Array.isArray(raw)))
        return error("Provide a JSON object.");
      if (p === "/api/presets" && req.method === "GET")
        return json(
          [...store.presets()].map((id) => {
            const base = origin + "/s/" + id;
            return {
              id,
              base,
              info: base + "/info",
              guide: base + "/llms.txt",
              clinicalBase: base + "/fhir",
            };
          }),
        );
      if (p === "/api/discover" && req.method === "POST") {
        try {
          return json(await discover(raw.clinicalBase, origin));
        } catch (e) {
          if (e instanceof Invalid) throw e;
          return error(
            "Could not read SMART metadata from that clinical FHIR base.",
            502,
          );
        }
      }
      if (p === "/api/sandboxes" && req.method === "POST") {
        if (publicOrigin && store.count() >= 500)
          return error("Sandbox capacity reached. Contact the host.", 503);
        const s = settings(raw);
        if (raw.allowDraft === true && awaitingApproval(s, origin).length)
          s.enabled = false;
        else trust(s, origin);
        const { id, key } = store.create(s);
        return json(
          {
            id,
            key,
            base: origin + "/s/" + id,
            enabled: s.enabled,
            private_url: origin + "/manage?id=" + id + "#key=" + key,
          },
          { status: 201 },
        );
      }
      const route = p.match(
        /^\/api\/sandboxes\/([\w-]+)(?:\/(activity|registrations|check-archive|check-discovery))?$/,
      );
      if (!route) return error("Unknown API path.", 404);
      const [, id, action] = route;
      const key = req.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1];
      if (!key || !store.owns(id, key))
        return error("Use the private management link for this sandbox.", 403);
      const current = store.get(id)!;
      const base = origin + "/s/" + id;
      if (action === "check-discovery") {
        if (req.method !== "POST") return error("Use POST", 405);
        const { role, document } = raw;
        if (role !== "clinical" && role !== "imaging")
          return error("Choose clinical or imaging.");
        if (
          !document ||
          typeof document !== "object" ||
          Array.isArray(document)
        )
          return error("Supply the published SMART configuration as document.");
        const c = config(base, current);
        const url = role === "clinical" ? c.patientBase! : c.imagingBase;
        const expected = await (await metadata(c, current, url)).json();
        const mismatches = checkDiscovery(expected, document);
        return json({
          url: url + "/.well-known/smart-configuration",
          matches: mismatches.length === 0,
          mismatches,
        });
      }
      if (action === "check-archive") {
        if (req.method !== "POST") return error("Use POST", 405);
        if (!current.archive)
          return error("This sandbox does not connect to an archive.");
        trust(current, origin);
        let status = 0;
        try {
          const study = await inventory(current.archive, (code) => {
            status = code;
          });
          return json({
            series: study.series.length,
            instances: study.series.reduce(
              (n, s) => n + s.numberOfInstances,
              0,
            ),
          });
        } catch {
          if (status === 401 || status === 403)
            return error(
              "The archive denied access (HTTP " +
                status +
                "). Check the token, its expiry and permission to read this study.",
              502,
            );
          if (status === 404)
            return error(
              "The archive could not find the study. Check the DICOMweb base URL and Study Instance UID.",
              502,
            );
          if (status === 200)
            return error(
              "The archive responded, but its DICOM metadata could not be verified. Check the study and instance identifiers and the 16 MiB metadata limit.",
              502,
            );
          return error(
            status
              ? "The archive returned HTTP " +
                  status +
                  ". Check the metadata URL. Redirects are not followed."
              : "Could not reach the archive. Check the address, TLS and network access from the reference server.",
            502,
          );
        }
      }
      if (action === "registrations")
        return req.method === "GET"
          ? json(current.issuer ? null : registrationInventory(base))
          : error("Use GET", 405);
      if (action === "activity")
        return req.method === "GET"
          ? operatorActivity(base)
          : error("Use GET", 405);
      if (req.method === "GET") return json(await operator(base, current));
      if (req.method === "DELETE") {
        store.remove(id);
        clearAuth(base);
        return new Response(null, { status: 204 });
      }
      if (req.method === "PUT") {
        const next = settings({ ...current, ...raw }, current);

        if (next.enabled || !raw.allowDraft) trust(next, origin);
        const changed = !isDeepStrictEqual(
          connectionSettings(current),
          connectionSettings(next),
        );
        if (!changed) next.contextSecret = current.contextSecret;
        store.set(id, next);
        if (changed) resetSessions(base);
        return json(await operator(base, next));
      }
      return error("Unsupported method.", 405);
    }
    const match = p.match(/^\/s\/([\w-]+)(\/.*)?$/);
    if (!match) {
      if (
        req.method === "GET" &&
        req.headers.get("accept")?.includes("text/html")
      )
        return page(false, true);
      return error("Not found. Start at /llms.txt for available routes.", 404);
    }
    const [, id, suffix = ""] = match;
    const s = store.get(id);
    if (!s || !s.enabled) {
      if (
        !suffix &&
        req.method === "GET" &&
        req.headers.get("accept")?.includes("text/html")
      )
        return page(false, true);
      return error("Sandbox unavailable.", 404);
    }
    const base = origin + "/s/" + id;
    const started = performance.now();
    const logResponse = (response: Response, client = "") => {
      record(base, client, {
        method: req.method,
        path: suffix,
        status: response.status,
        ms: performance.now() - started,
        requestId: req.headers.get("X-Request-ID")!,
      });
      return response;
    };
    const c = config(base, s);
    c.clientKeys = library.readKeys;
    if (req.method === "GET") {
      if (!suffix || suffix === "/") return page();
      if (suffix === "/info") return json(details(base, s));
      if (suffix === "/llms.txt")
        return new Response(guide(base, s), {
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        });
    }
    if (
      [
        "/diagnostics",
        "/conditions",
        "/revoke-all",
        "/rotate-key",
        "/registration",
      ].includes(suffix)
    )
      return diagnostics(req, base);
    if (
      req.method === "GET" &&
      suffix.endsWith("/.well-known/smart-configuration")
    ) {
      const endpoint = origin + p.split("/.well-known/")[0];
      if (
        (endpoint === c.patientBase && s.clinicalBase) ||
        (endpoint === c.imagingBase && s.imagingBase)
      )
        return logResponse(error("Use the external service.", 404));
      return logResponse(await metadata(c, s, endpoint));
    }
    const isClinical =
      /^\/fhir\/(Patient|DiagnosticReport|RelatedPerson|ServiceRequest)(\/|$)/.test(
        suffix,
      );
    const ris = suffix.startsWith("/ris/");
    if (
      isClinical ||
      suffix.startsWith("/imaging/") ||
      suffix.startsWith("/wado/") ||
      ris ||
      (suffix === "/fhir/ImagingStudy" && s.topology === "unified")
    ) {
      if (
        (ris && !c.secondaryBase) ||
        (isClinical && s.clinicalBase) ||
        (!isClinical && s.imagingBase)
      )
        return logResponse(error("Use the advertised endpoint.", 404));
      const start = performance.now();
      const target: Config =
        !isClinical && (ris || s.topology === "independent")
          ? {
              ...c,
              base: ris ? base + "/ris" : base,
              imagingBase: ris ? c.secondaryBase! : c.imagingBase,
              patientBase: ris ? c.secondaryBase : c.imagingBase,
              alternate: ris,
              patient: c.independentPatient!,
              empty: "ris-empty",
            }
          : c;
      const checks: string[] = [];
      let reason = "";
      const track: Config = {
        ...target,
        diagnosticBase: s.issuer ? undefined : base,
        explain: (message) => {
          reason = message;
        },
        archive: target.archive
          ? {
              ...target.archive,
              trace: (message: string) => checks.push(message),
            }
          : undefined,
      };
      let grant = null;
      let response: Response;
      try {
        grant =
          isClinical && !s.issuer
            ? getGrant(req, c)
            : await validate(req, s, c, track, isClinical, checks);
        if (grant && isClinical && !s.issuer)
          checks.push("Clinical access token validated");
        response = isClinical
          ? clinical(req, c, suffix, grant)
          : await imaging(req, track, grant);
      } catch {
        reason =
          "Could not validate the app token. Check the inspection client, keys and service endpoints.";
        response = error(reason, 503);
      }
      if (suffix.endsWith("/ImagingStudy")) {
        // Record the shape of a binding, never the supplied ID, URL or cursor.
        const values = u.searchParams.getAll("patient");
        checks.push(
          values.length !== 1 || !values[0]
            ? "Missing or repeated patient"
            : /^https?:\/\//i.test(values[0])
              ? "Absolute patient URL"
              : "Local patient reference",
        );
        if (u.searchParams.getAll("_include").includes("ImagingStudy:endpoint"))
          checks.push("Endpoint include requested");
        if (u.searchParams.has("identifier")) checks.push("Identifier search");
        if (u.searchParams.has("_lastUpdated")) checks.push("Update filter");
        if (response.ok && u.searchParams.has("_cursor"))
          checks.push("Followed next link");
      }
      const condition = response.headers.get("X-Test-Condition") || undefined;
      if (!reason) {
        if (condition && !(response.ok && suffix.endsWith("/ImagingStudy")))
          reason = "Test condition applied.";
        else if (response.status === 401)
          reason =
            "Missing, expired or unrecognized grant. Obtain a fresh token and check its audience.";
        else if (response.status === 403)
          reason = "Check the granted scope, patient and allowed study.";
        else if (response.status === 406)
          reason = "Request a supported DICOM transfer syntax.";
        else if (response.status === 502)
          reason =
            "Archive verification failed. Check the study mapping and upstream files.";
        else if (response.ok && suffix.endsWith("/ImagingStudy")) {
          const body = await response.clone().json();
          if (body.link?.some((l: any) => l.relation === "next"))
            checks.push("Next page available");
          const matches =
            body.entry?.filter(
              (e: any) => e.resource?.resourceType === "ImagingStudy",
            ).length || 0;
          reason =
            matches +
            " matching " +
            (matches === 1 ? "study" : "studies") +
            " on this page.";
        } else if (response.ok && suffix.includes("/wado/"))
          reason = "Study context and read permission verified.";
      }
      const attribution = s.issuer
        ? undefined
        : (grant ?? diagnosticGrant(req, c));
      record(base, attribution?.client_id || "", {
        method: req.method,
        path: suffix,
        status: response.status,
        ms: performance.now() - start,
        requestId: req.headers.get("X-Request-ID")!,
        grantId: attribution?.grantId,
        checks,
        condition,
        reason,
      });
      return response;
    }
    if (s.mode === "external-authorization") {
      const response = error(
        "Use the configured clinical FHIR base for authorization.",
        404,
      );
      return [
        "/authorize",
        "/token",
        "/register",
        "/.well-known/openid-configuration",
      ].includes(suffix)
        ? logResponse(response)
        : response;
    }
    const response = await auth(req, c);
    if (suffix === "/register" && response.status === 201)
      return logResponse(response, (await response.clone().json()).client_id);
    // Successful user grants, token issuance and cancellations have attributed events in auth().
    if (
      suffix === "/register" ||
      suffix === "/.well-known/openid-configuration" ||
      (suffix === "/authorize" && response.status !== 303) ||
      (suffix === "/token" && !response.ok)
    )
      return logResponse(response);
    return response;
  };
  const server: Bun.Server<undefined> = Bun.serve({
    hostname: "127.0.0.1",
    port,
    maxRequestBodySize: 512 * 1024,
    async fetch(req) {
      let response: Response;
      const requestId = "rq_" + crypto.randomUUID();
      try {
        if (publicOrigin) {
          const incoming = new URL(req.url);
          if (incoming.origin !== server.url.origin)
            return error("Unexpected origin", 421);
          req = new Request(
            publicOrigin + incoming.pathname + incoming.search,
            req,
          );
        }
        req.headers.set("X-Request-ID", requestId);
        response = await route(req);
      } catch (e) {
        if (e instanceof Invalid) response = error(e.message);
        else {
          console.error(
            "Request failed",
            e instanceof Error ? e.name : "unknown",
          );
          response = error("Unable to process request.", 500);
        }
      }
      const headers = new Headers(response.headers);
      headers.set("X-Request-ID", requestId);
      headers.set("Cache-Control", "no-store");
      headers.set("Referrer-Policy", "no-referrer");
      headers.set("X-Content-Type-Options", "nosniff");
      headers.set("X-Frame-Options", "DENY");
      if (
        headers.get("content-type")?.startsWith("text/html") &&
        !headers.has("Content-Security-Policy")
      )
        headers.set(
          "Content-Security-Policy",
          "default-src 'self'; script-src 'self'; connect-src 'self' https: http://127.0.0.1:* http://localhost:* http://[::1]:*; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
        );
      const path = new URL(req.url).pathname;
      if (path.startsWith("/s/") && !path.endsWith("/authorize")) {
        headers.set("Access-Control-Allow-Origin", "*");
        headers.set(
          "Access-Control-Allow-Headers",
          "Authorization, Content-Type, Accept",
        );
        headers.set(
          "Access-Control-Allow-Methods",
          "GET, POST, PUT, DELETE, OPTIONS",
        );
        headers.set(
          "Access-Control-Expose-Headers",
          "Retry-After, WWW-Authenticate, X-Request-ID, X-Test-Condition",
        );
      }
      return new Response(response.body, { headers, status: response.status });
    },
  });
  origin = publicOrigin || server.url.origin;
  bindDiagnostics(origin, closeDiagnostics);
  return {
    url: server.url,
    async stop() {
      await server.stop(true);
      closeDiagnostics();
      library.close();
      store.close();
    },
  };
}
