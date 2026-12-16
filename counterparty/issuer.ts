// Isolated, synthetic test issuer for the loopback counterparty harness.
import { createHash, randomBytes } from "node:crypto";
import { decodeProtectedHeader, importJWK, jwtVerify, type JWK } from "jose";
import type { Peer } from "./types";

type Launch = {
  client: string;
  callback: string;
  state: string;
  challenge: string;
  scope: string;
  expires: number;
};
type Ticket = Launch & { patient: string };
const now = () => Math.floor(Date.now() / 1000);
const opaque = () => randomBytes(32).toString("base64url");
const reply = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
const reject = (error: string, status = 400) => reply({ error }, status);

function validCallback(value: unknown): value is string {
  if (typeof value !== "string" || !URL.canParse(value)) return false;
  const u = new URL(value);
  return (
    !u.hash &&
    !u.username &&
    !u.password &&
    (u.protocol === "https:" ||
      (u.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)))
  );
}
export function claims(
  cfg: Peer,
  grant: Pick<Ticket, "patient" | "scope" | "client" | "expires">,
) {
  const { clinical, imaging, issuer } = cfg;
  const { patient, scope, client, expires } = grant;
  const aud = [...new Set([clinical, imaging])];
  return {
    active: true,
    client_id: client,
    iss: issuer,
    aud,
    exp: expires,
    scope,
    patient,
    token_type: "Bearer",
    authorization_details: aud.map((base) => ({
      type: "smart_on_fhir",
      fhirVersions: ["4.0.1"],
      locations: [base],
      patient: base === clinical ? patient : clinical + "/Patient/" + patient,
      scope: base === clinical ? scope : "patient/ImagingStudy.rs",
    })),
  };
}

export function makeIssuer(kc = false) {
  const exchanged = new Set<string>();
  const clients = new Map<string, string[]>();
  const prompts = new Map<string, Launch>();
  const codes = new Map<string, Ticket>();
  const patients = new Map<string, Ticket>();
  const inspectors = new Map<string, number>();
  const used = new Map<string, number>();

  const backendTokens = new Map<string, number>();
  async function verify(
    p: URLSearchParams,
    cfg: Peer,
    client: string,
    keys: JsonWebKey[],
  ) {
    const assertion = p.get("client_assertion") || "";

    if (
      (p.has("client_id") && p.get("client_id") !== client) ||
      p.get("client_assertion_type") !==
        "urn:ietf:params:oauth:client-assertion-type:jwt-bearer"
    )
      return reject("invalid_client", 401);
    try {
      const { kid, alg } = decodeProtectedHeader(assertion);
      if (!kid || (alg !== "ES256" && alg !== "ES384" && alg !== "RS384"))
        throw Error();
      const jwk = keys.find((k) => (k as JWK).kid === kid) as JWK | undefined;
      if (!jwk || jwk.d || (jwk.alg && jwk.alg !== alg)) throw Error();
      const key = await importJWK(jwk, alg);
      if (key instanceof Uint8Array || key.type !== "public") throw Error();
      const { payload } = await jwtVerify(assertion, key, {
        algorithms: [alg],
        audience: cfg.issuer + "/token",
        issuer: client,
        subject: client,
        requiredClaims: ["exp", "jti"],
      });
      if (!payload.jti || used.has(payload.jti) || payload.exp! > now() + 300)
        throw Error();
      used.set(payload.jti, payload.exp!);
    } catch {
      return reject("invalid_client", 401);
    }
    return null;
  }
  async function service(p: URLSearchParams, cfg: Peer) {
    const failure = await verify(p, cfg, cfg.inspectorId, cfg.publicKeys.keys);
    if (failure) return failure;
    const access_token = opaque();
    inspectors.set(access_token, now() + 120);
    return reply({
      access_token,
      scope: "system/introspect",
      expires_in: 120,
      token_type: "Bearer",
    });
  }

  return {
    async fetch(req: Request, cfg: Peer): Promise<Response> {
      for (const cache of [inspectors, used])
        for (const [k, expiry] of cache) if (expiry <= now()) cache.delete(k);
      for (const cache of [prompts, codes, patients])
        for (const [k, v] of cache) if (v.expires <= now()) cache.delete(k);
      const url = new URL(req.url);
      const root = new URL(cfg.issuer).pathname.replace(/\/$/, "");
      if (!url.pathname.startsWith(root + "/")) return reject("not_found", 404);
      const route = req.method + " " + url.pathname.slice(root.length);
      if (route === "POST /register") {
        const metadata = await req.json().catch(() => null);
        const redirects = metadata?.redirect_uris;
        if (
          !Array.isArray(redirects) ||
          !redirects.length ||
          !redirects.every(validCallback)
        )
          return reject("invalid_redirect_uri");
        if ((metadata.token_endpoint_auth_method || "none") !== "none")
          return reject("invalid_client_metadata");
        const client_id = opaque();
        clients.set(client_id, redirects);
        return reply(
          {
            client_id,
            redirect_uris: redirects,
            grant_types: ["authorization_code"],
            response_types: ["code"],
            token_endpoint_auth_method: "none",
          },
          201,
        );
      }
      if (route === "GET /authorize") {
        const q = url.searchParams;
        const client = q.get("client_id") || "",
          callback = q.get("redirect_uri") || "";
        const challenge = q.get("code_challenge") || "",
          state = q.get("state") || "";
        if (
          !(client === "trial-confidential"
            ? callback === "http://localhost/callback"
            : clients.get(client)?.includes(callback)) ||
          q.get("aud") !== cfg.clinical ||
          q.get("response_type") !== "code" ||
          !state ||
          q.get("code_challenge_method") !== "S256" ||
          !/^[\w-]{43}$/.test(challenge)
        )
          return reject("invalid_request");
        const scope = (q.get("scope") || "")
          .split(/\s+/)
          .filter((s) =>
            [
              "launch/patient",
              "patient/Patient.r",
              "patient/ImagingStudy.rs",
            ].includes(s),
          );
        if (
          !scope.includes("patient/ImagingStudy.rs") ||
          !scope.includes("launch/patient")
        )
          return reject("invalid_scope");
        const request = opaque();
        prompts.set(request, {
          client,
          callback,
          challenge,
          state,
          scope: scope.join(" "),
          expires: now() + 300,
        });
        return new Response(
          `<!doctype html><title>Test issuer</title><h1>Choose a synthetic patient</h1><form method="post"><input type="hidden" name="request" value="${request}"><button data-patient="sam-example" name="patient" value="sam-example">Sam</button><button data-patient="robin-example" name="patient" value="robin-example">Robin</button></form>`,
          {
            headers: {
              "Content-Type": "text/html;charset=utf-8",
              "Cache-Control": "no-store",
              "Referrer-Policy": "no-referrer",
            },
          },
        );
      }
      const p = new URLSearchParams(await req.text());
      if (route === "POST /authorize") {
        const request = p.get("request") || "",
          patient = p.get("patient") || "";
        const launch = prompts.get(request);
        if (!launch || !["sam-example", "robin-example"].includes(patient))
          return reject("invalid_request");
        prompts.delete(request);
        const code = opaque();
        codes.set(code, { ...launch, patient, expires: now() + 60 });
        const dest = new URL(launch.callback);
        dest.searchParams.set("state", launch.state);
        dest.searchParams.set("code", code);
        return new Response(null, {
          status: 303,
          headers: {
            Location: dest.href,
            "Cache-Control": "no-store",
            "Referrer-Policy": "no-referrer",
          },
        });
      }
      if (route === "POST /token") {
        const backend = p.get("grant_type") === "client_credentials";
        if (backend && p.get("scope") === "system/introspect")
          return service(p, cfg);
        if (
          backend &&
          (p.get("scope") !== "system/ImagingStudy.rs" ||
            p.get("client_id") !== "trial-backend")
        )
          return reject("invalid_scope");
        if (!backend && p.get("grant_type") !== "authorization_code")
          return reject("unsupported_grant_type");
        if (kc) {
          const response = await (await import("./keycloak")).exchange(p, cfg);
          if (response.ok)
            exchanged.add((await response.clone().json()).access_token);
          return response;
        }
        if (backend || p.get("client_id") === "trial-confidential") {
          const failure = await verify(
            p,
            cfg,
            backend ? "trial-backend" : "trial-confidential",
            [cfg.appKey],
          );
          if (failure) return failure;
          if (backend) {
            const access_token = opaque();
            backendTokens.set(access_token, now() + 600);
            return reply({
              access_token,
              token_type: "Bearer",
              expires_in: 600,
              scope: "system/ImagingStudy.rs",
            });
          }
        }
        const code = p.get("code") || "",
          ticket = codes.get(code);
        codes.delete(code);
        const verifier = p.get("code_verifier") || "";
        if (
          !ticket ||
          ticket.client !== p.get("client_id") ||
          ticket.callback !== p.get("redirect_uri") ||
          !/^[\w.~\-]{43,128}$/.test(verifier) ||
          createHash("sha256").update(verifier).digest("base64url") !==
            ticket.challenge
        )
          return reject("invalid_grant");
        const access_token = opaque();
        const grant = { ...ticket, expires: now() + 600 };
        patients.set(access_token, grant);
        const { patient, scope, authorization_details, token_type } = claims(
          cfg,
          grant,
        );
        return reply({
          access_token,
          expires_in: 600,
          token_type,
          scope,
          patient,
          authorization_details,
        });
      }
      if (route === "POST /introspect") {
        const bearer = req.headers
          .get("authorization")
          ?.match(/^Bearer ([\w-]+)$/i)?.[1];
        if (!bearer || (inspectors.get(bearer) ?? 0) <= now())
          return reject("invalid_token", 401);
        if (kc && !exchanged.has(p.get("token") || ""))
          return reply({ active: false });
        if (kc)
          return reply(
            await (
              await import("./keycloak")
            ).inspectKeycloak(p.get("token") || "", cfg),
          );
        const exp = backendTokens.get(p.get("token") || "");
        if (exp && exp > now())
          return reply({
            active: true,
            iss: cfg.issuer,
            aud: [...new Set([cfg.clinical, cfg.imaging])],
            exp,
            client_id: "trial-backend",
            scope: "system/ImagingStudy.rs",
          });
        const grant = patients.get(p.get("token") || "");
        return reply(
          grant && grant.expires > now()
            ? claims(cfg, grant)
            : { active: false },
        );
      }
      return reject("not_found", 404);
    },
  };
}
