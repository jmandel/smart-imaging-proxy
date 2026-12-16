import { brandIcon } from "./brand";
import { clientTypes, externalDocument } from "./discovery";
import { inventory } from "./archive";
import { isDeepStrictEqual } from "node:util";
import { example } from "./examples";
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
function page(viewer = false, missing = false) {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>SMART Imaging · Reference sandbox</title><link rel="icon" href="/icon.svg"><script src="/theme.js"></script><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/console.css">${viewer ? '<link rel="stylesheet" href="/viewer.css">' : ""}</head><body><div id="root">${missing ? '<main class="wrap"><h1>Page unavailable</h1><a href="/">SMART Imaging Access</a></main>' : ""}</div><script type="module" src="/${viewer ? "viewer" : "app"}.js"></script></body></html>`,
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
  return `# ${s.name} • SMART Imaging test sandbox

Public setup: ${base}
Clinical FHIR base: ${d.clinicalBase}
Discovery: ${d.clinicalBase}/.well-known/smart-configuration
Imaging FHIR base: ${d.imagingBase}
Registration: ${d.registration || d.registrationGuide || "ask the authorization server operator"}
Sample patient with studies: ${s.patient}.
Expected: ${d.studies.length ? JSON.stringify(d.studies) : s.expected || "confirm with the imaging team"}.

Available app types: ${clientTypes(s).join(", ")}. ${s.userApps !== "none" ? "For user access request launch/patient patient/ImagingStudy.rs with PKCE S256." : ""} ${!s.issuer || s.systemClient ? "For backend access use a registered public key and system/ImagingStudy.rs." : ""} Follow the sandbox's discovery metadata.
Search for ${s.patient} with GET ${d.search}${s.empty && s.userApps !== "none" ? `\nOptional empty-result test: authorize as ${s.empty} and GET ${d.emptySearch}` : ""}\n${d.secondaryBase ? "\nAlso GET " + d.secondaryBase + "/ImagingStudy?patient=ris-987&_include=ImagingStudy:endpoint. The sample guardian sees only the primary CT." : ""}
Resolve the dicom-wado-rs Endpoint and preserve the entire base path. Use the same grant to retrieve images from trusted servers. Sample data only. Never publish tokens, private keys or operator links.
See ${new URL(base).origin}/llms.txt for API examples.
`;
}
export function start(
  port = 4210,
  path = process.env.DB_PATH || ".local/sandboxes.sqlite",
) {
  const publicOrigin = process.env.PUBLIC_ORIGIN;
  if (
    publicOrigin &&
    (new URL(publicOrigin).origin !== publicOrigin ||
      !publicOrigin.startsWith("https://"))
  )
    throw Error("PUBLIC_ORIGIN must be an HTTPS origin");
  const store = openStore(path);
  const closeDiagnostics = openDiagnostics(path);
  let origin = "";
  const route = async (req: Request): Promise<Response> => {
    const u = new URL(req.url),
      p = u.pathname;
    if (u.origin !== origin)
      return error("Use " + origin + " to access this local server.", 421);
    if (req.method === "OPTIONS") return new Response(null, { status: 204 });
    if (["GET", "HEAD"].includes(req.method)) {
      if (p === "/icon.svg")
        return new Response(brandIcon, {
          headers: { "Content-Type": "image/svg+xml" },
        });
      if (p.startsWith("/examples/")) return example(p);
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
      if (p === "/llms.txt")
        return new Response(
          (await Bun.file(join(publicDir, p)).text()).replaceAll(
            "$ORIGIN",
            origin,
          ),
          { headers: { "content-type": "text/plain;charset=utf-8" } },
        );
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
      const activity = p.endsWith("/activity");
      const checkArchive = p.endsWith("/check-archive");
      const id = (
        activity
          ? p.slice(0, -9)
          : checkArchive
            ? p.slice(0, -"/check-archive".length)
            : p
      ).match(/^\/api\/sandboxes\/([\w-]+)$/)?.[1];
      if (!id) return error("Unknown API path.", 404);
      const key = req.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1];
      if (!key || !store.owns(id, key))
        return error("Use the private management link for this sandbox.", 403);
      const current = store.get(id)!;
      const base = origin + "/s/" + id;
      if (checkArchive) {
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
      if (activity)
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
    const c = config(base, s);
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
        return error("Use the external service.", 404);
      return metadata(c, s, endpoint);
    }
    const isClinical =
      /^\/fhir\/(Patient|DiagnosticReport|RelatedPerson)(\/|$)/.test(suffix);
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
        return error("Use the advertised endpoint.", 404);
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
      const condition = response.headers.get("X-Test-Condition") || undefined;
      if (!reason) {
        if (condition) reason = "Test condition applied.";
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
    if (s.mode === "external-authorization")
      return error(
        "Use the configured clinical FHIR base for authorization.",
        404,
      );
    return auth(req, c);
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
      store.close();
    },
  };
}
