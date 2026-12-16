import { SignJWT, importJWK } from "jose";
import type { Peer } from "./types";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/fhir+json; charset=utf-8",
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET, OPTIONS",
      "access-control-allow-headers": "Authorization, Content-Type, Accept",
    },
  });
const fail = (status: number, msg: string) =>
  json(
    {
      resourceType: "OperationOutcome",
      issue: [
        {
          severity: "error",
          code: status === 401 ? "login" : "forbidden",
          diagnostics: msg,
        },
      ],
    },
    status,
  );
const norm = (s: string) => s.replace(/\/+$/, "");

async function introspect(
  req: Request,
  cfg: Peer,
  audience: string,
  patient: string,
  scope: string,
) {
  const authorization = req.headers.get("authorization") || "";
  const match = /^Bearer\s+(.+)$/i.exec(authorization);
  if (!match) return false;
  try {
    const now = Math.floor(Date.now() / 1000);
    const key = await importJWK(cfg.privateKey, "ES256");
    const assertion = await new SignJWT({})
      .setProtectedHeader({ alg: "ES256", kid: cfg.privateKey.kid, typ: "JWT" })
      .setIssuer(cfg.inspectorId)
      .setSubject(cfg.inspectorId)
      .setAudience(cfg.issuer + "/token")
      .setIssuedAt(now)
      .setExpirationTime(now + 60)
      .setJti(crypto.randomUUID())
      .sign(key);
    const tokenRes = await fetch(cfg.issuer + "/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        scope: "system/introspect",
        client_id: cfg.inspectorId,
        client_assertion_type:
          "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
        client_assertion: assertion,
      }),
    });
    if (!tokenRes.ok) return false;
    const service = (await tokenRes.json()) as any;
    const res = await fetch(cfg.issuer + "/introspect", {
      method: "POST",
      headers: {
        authorization: `Bearer ${service.access_token}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ token: match[1] }),
    });
    if (!res.ok) return false;
    const data = (await res.json()) as any;
    if (
      !data.active ||
      !Number.isFinite(data.exp) ||
      data.exp <= now ||
      data.iss !== cfg.issuer
    )
      return false;
    const aud = Array.isArray(data.aud) ? data.aud : [data.aud];
    if (!aud.includes(audience)) return false;
    const scopes = String(data.scope || "").split(/\s+/);
    if (scopes.includes("system/ImagingStudy.rs")) {
      if (
        !cfg.backendId ||
        data.client_id !== cfg.backendId ||
        data.patient !== undefined ||
        data.fhirUser !== undefined ||
        patient !== "sam-example" ||
        scope !== "patient/ImagingStudy.rs" ||
        audience !== cfg.imaging
      )
        return false;
      return { data, token: match[1] };
    }
    if (!scopes.includes(scope)) return false;
    if (data.patient !== patient) return false;
    const detail = (data.authorization_details || []).find(
      (d: any) =>
        d.type === "smart_on_fhir" && (d.locations || []).includes(audience),
    );
    if (
      !detail ||
      detail.patient !==
        (audience === cfg.clinical
          ? patient
          : norm(cfg.clinical) + "/Patient/" + patient) ||
      !String(detail.scope || data.scope)
        .split(/\s+/)
        .includes(scope)
    )
      return false;
    return { data, token: match[1] };
  } catch {
    return false;
  }
}

function withCors(r: Response) {
  const h = new Headers(r.headers);
  h.set("access-control-allow-origin", "*");
  h.set("access-control-allow-methods", "GET, OPTIONS");
  h.set("access-control-allow-headers", "Authorization, Content-Type, Accept");
  return new Response(r.body, { status: r.status, headers: h });
}

export async function fhir(req: Request, cfg: Peer): Promise<Response> {
  if (req.method === "OPTIONS")
    return new Response(null, {
      status: 204,
      headers: {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET, OPTIONS",
        "access-control-allow-headers": "Authorization, Content-Type, Accept",
      },
    });
  if (req.method !== "GET") return fail(405, "GET only");
  const url = new URL(req.url);
  const c = norm(cfg.clinical),
    i = norm(cfg.imaging);
  const path = url.pathname;
  if (
    (path === new URL(c).pathname + "/.well-known/smart-configuration" ||
      path === new URL(i).pathname + "/.well-known/smart-configuration") &&
    (url.origin === new URL(c).origin || url.origin === new URL(i).origin)
  ) {
    const isC =
      path === new URL(c).pathname + "/.well-known/smart-configuration";
    return json(isC ? cfg.discovery.clinical : cfg.discovery.imaging);
  }
  if (
    url.origin === new URL(c).origin &&
    path.startsWith(new URL(c).pathname + "/Patient/")
  ) {
    const id = decodeURIComponent(
      path.slice((new URL(c).pathname + "/Patient/").length),
    );
    if (
      !/^[A-Za-z0-9.-]+$/.test(id) ||
      !["sam-example", "robin-example"].includes(id)
    )
      return fail(404, "Unknown synthetic patient");
    const grant = await introspect(req, cfg, c, id, "patient/Patient.r");
    if (!grant)
      return fail(
        403,
        "Active patient/Patient.r grant for this patient and clinical endpoint required",
      );
    const res = await fetch(cfg.hapi + "/Patient/" + id);
    if (!res.ok) return fail(502, "Clinical record unavailable");
    return json(await res.json());
  }
  if (
    url.origin === new URL(i).origin &&
    path.startsWith(new URL(i).pathname + "/ImagingStudy")
  ) {
    const raw = url.searchParams.get("patient") || "";
    const m = /(?:\/Patient\/)?(sam-example|robin-example)$/.exec(raw);
    if (!m || raw !== (i === c ? m[1] : c + "/Patient/" + m[1]))
      return fail(400, "Expected authorized clinical Patient reference");
    const id = m[1];
    const grant = await introspect(req, cfg, i, id, "patient/ImagingStudy.rs");
    if (!grant)
      return fail(
        403,
        "Active patient/ImagingStudy.rs grant for this patient and imaging endpoint required",
      );
    const res = await fetch(
      cfg.hapi +
        "/ImagingStudy?" +
        new URLSearchParams({
          patient: "Patient/" + id,
          _include: "ImagingStudy:endpoint",
        }),
    );
    if (!res.ok) return fail(502, "Study search failed");
    const bundle = await res.json();
    delete bundle.link;
    for (const entry of bundle.entry || []) {
      const r = entry.resource;
      delete r.text;
      entry.fullUrl = i + "/" + r.resourceType + "/" + r.id;
      if (r.resourceType === "ImagingStudy") {
        if (
          r.subject.reference !== "Patient/" + id ||
          r.id !== "trial-study" ||
          id !== "sam-example"
        )
          return fail(403, "Unexpected study");
        r.subject.reference = c + "/Patient/" + id;
      } else if (r.resourceType === "Endpoint" && r.id === "trial-endpoint")
        r.address = i + "/wado";
      else return fail(403, "Unexpected resource");
    }
    return json(bundle);
  }
  if (
    url.origin === new URL(i).origin &&
    path.startsWith(new URL(i).pathname + "/wado/studies/")
  ) {
    const uid = decodeURIComponent(
      path.slice((new URL(i).pathname + "/wado/studies/").length),
    );
    const grant = await introspect(
      req,
      cfg,
      i,
      "sam-example",
      "patient/ImagingStudy.rs",
    );
    if (!grant || uid !== cfg.study)
      return fail(403, "Authorized grant and configured study required");
    if (!cfg.archive)
      return new Response(cfg.file.slice(), {
        headers: { "content-type": "application/dicom" },
      });
    const upstream = await fetch(cfg.archive + "/studies/" + cfg.study, {
      headers: {
        accept:
          req.headers.get("accept") ||
          "multipart/related; type=application/dicom",
      },
      redirect: "error",
    });
    return withCors(upstream);
  }
  return fail(404, "Not found");
}
