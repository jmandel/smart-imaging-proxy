import { urlKeys, verificationKeys } from "./client-jwks";
import { randomBytes, createHash, randomUUID } from "node:crypto";
import {
  exportJWK,
  generateKeyPair,
  SignJWT,
  decodeJwt,
  decodeProtectedHeader,
  importJWK,
  jwtVerify,
  type JWK,
} from "jose";
import type { Config, Grant } from "./types";
import { consent } from "./consent";
import {
  clearDiagnostics,
  createDiagnostics,
  record,
  registrations,
  consume,
  onAuthReset,
  onClientRevoke,
} from "./diagnostics";

import {
  clinical,
  endpoints,
  localDocument,
  inspectionScope,
  clinicalScopes,
  patientScope,
  systemScope,
} from "./discovery";
import { assertionType, signingAlgorithm } from "./introspection";
const id = () => randomBytes(32).toString("base64url");
const now = () => Math.floor(Date.now() / 1000);

type Pending = {
  client_id: string;
  redirect: string;
  state: string;
  challenge: string;
  nonce?: string;
  requestId?: string;
  scope: string;
  exp: number;
};
type Key = { alg: string; key: CryptoKey };
type Client = {
  grant: string;
  method: string;
  name: string;
  redirects: string[];
  keys: Map<string, Key>;
  jwks_uri?: string;
};

// Registrations reload from SQLite. Pending flows and grants end on restart.
class Store {
  // Keep the identity signing key distinct from registered client keys.
  ready?: Promise<void>;
  oidc?: Promise<Awaited<ReturnType<typeof generateKeyPair>>>;
  kid = id();
  signingKey() {
    return (this.oidc ??= generateKeyPair("RS256"));
  }
  clients = new Map<string, Client>();
  requests = new Map<string, Pending>();
  codes = new Map<
    string,
    Pending & {
      patient: string;
      fhirUser: string;
      authorizationMs: number;
      authorizedAt: number;
    }
  >();
  grants = new Map<string, Grant>();
  used = new Map<string, { exp: number }>();
  tombstones = new Map<
    string,
    { client_id: string; grantId?: string; exp: number }
  >();
  constructor(
    base: string,
    public readKeys?: Config["clientKeys"],
  ) {
    this.clients.set("viewer", {
      name: "Reference client",
      grant: "authorization_code",
      method: "none",
      redirects: [
        new URL(base).origin + "/viewer",
        new URL(base).origin + "/client",
      ],
      keys: new Map(),
    });
  }
  retire(token: string, grant: Grant) {
    this.tombstones.set(createHash("sha256").update(token).digest("hex"), {
      client_id: grant.client_id,
      grantId: grant.grantId,
      exp: now() + 48 * 3600,
    });
    if (this.tombstones.size > 1000)
      this.tombstones.delete(this.tombstones.keys().next().value!);
    this.grants.delete(token);
  }
  prune() {
    for (const [token, grant] of this.grants)
      if (grant.exp <= now()) this.retire(token, grant);
    for (const map of [
      this.requests,
      this.codes,
      this.grants,
      this.used,
      this.tombstones,
    ])
      for (const [key, item] of map) if (item.exp <= now()) map.delete(key);
  }
}
const stores = new Map<string, Store>();
onAuthReset((origin) => {
  for (const base of stores.keys())
    if (new URL(base).origin === origin) stores.delete(base);
});
onClientRevoke((base, client, remove) => {
  const db = stores.get(base);
  if (!db) return;
  if (remove) {
    db.clients.delete(client);
    void db.ready?.then(() => db.clients.delete(client));
  }
  for (const [token, grant] of db.grants)
    if (grant.client_id === client) db.retire(token, grant);
  for (const map of [db.codes, db.requests])
    for (const [key, value] of map)
      if (value.client_id === client) map.delete(key);
});
async function store(config: Config) {
  let db = stores.get(config.base);
  if (!db) {
    db = new Store(config.base, config.clientKeys);
    stores.set(config.base, db);
    const target = db;
    db.ready = (async () => {
      for (const { client, registration: r } of registrations(config.base)) {
        const keys = new Map<string, Key>();
        for (const jwk of r.jwks?.keys ?? []) {
          const alg = signingAlgorithm(jwk as JWK);
          const key = await importJWK(jwk as JWK, alg);
          if (!(key instanceof Uint8Array) && key.type === "public")
            keys.set((jwk as JWK).kid!, { alg, key });
        }
        target.clients.set(client, {
          name: r.client_name,
          jwks_uri: r.jwks_uri,
          redirects: r.redirect_uris,
          keys,
          grant: r.grant_types[0],
          method: r.token_endpoint_auth_method,
        });
      }
    })();
  }
  await db.ready;
  db.prune();
  return db;
}
export function resetSessions(base: string) {
  stores.delete(base);
}
export function clearAuth(base: string) {
  clearDiagnostics(base);
  resetSessions(base);
}
export function diagnosticGrant(
  req: Request,
  config: Config,
): { client_id: string; grantId?: string } | undefined {
  const db = stores.get(config.base);
  if (!db) return;
  db.prune();
  const token = req.headers
    .get("authorization")
    ?.match(/^Bearer ([\w-]+)$/i)?.[1];
  if (!token) return;
  const grant =
    db.grants.get(token) ??
    db.tombstones.get(createHash("sha256").update(token).digest("hex"));
  return grant && "scope" in grant && grant.scope === inspectionScope
    ? undefined
    : grant;
}
export function getGrant(req: Request, config: Config): Grant | null {
  const grant = lookup(req, config);
  return grant?.scope === inspectionScope ? null : grant;
}
function lookup(req: Request, config: Config) {
  const token = req.headers
    .get("authorization")
    ?.match(/^Bearer ([\w-]+)$/i)?.[1];
  if (!token) return null;
  const grant = stores.get(config.base)?.grants.get(token);
  return grant && grant.exp > now() ? grant : null;
}

const json = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
const fail = (error: string, error_description: string, status = 400) =>
  json({ error, error_description }, status);
const badGrant = () =>
  fail(
    "invalid_grant",
    "Check the client ID, code, redirect URI and PKCE verifier. Start again if the code has expired.",
  );
const badClient = () =>
  fail(
    "invalid_client",
    "Check the registered client ID, public key and assertion.",
    401,
  );

export function discovery(c: Config, endpoint = clinical(c)): Response {
  const doc = localDocument(c, endpoint);
  return doc
    ? json(doc)
    : fail("not_found", "No discovery document for this endpoint.", 404);
}
function redirectOK(s: unknown) {
  if (typeof s !== "string" || !URL.canParse(s)) return false;
  const u = new URL(s);
  return (
    !u.username &&
    !u.password &&
    !s.includes("#") &&
    (u.protocol === "https:" ||
      (u.protocol === "http:" &&
        ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname)))
  );
}
async function register(req: Request, db: Store, base: string) {
  const r = await req.json().catch(() => null);
  if (!r || typeof r !== "object" || Array.isArray(r))
    return fail("invalid_client_metadata", "Supply a JSON object.");
  const name =
    typeof r.client_name === "string" && r.client_name.trim()
      ? r.client_name.trim().slice(0, 100)
      : "Test app";
  const grants = r.grant_types ?? ["authorization_code"];
  const method = r.token_endpoint_auth_method ?? "none";
  let keys = new Map<string, Key>();
  let redirects: string[] = [];
  if (!Array.isArray(grants) || grants.length !== 1)
    return fail("invalid_client_metadata", "Choose a single grant type.");
  if (
    grants[0] === "authorization_code" &&
    ["none", "private_key_jwt"].includes(method)
  ) {
    if (
      !Array.isArray(r.redirect_uris) ||
      !r.redirect_uris.length ||
      !r.redirect_uris.every(redirectOK)
    )
      return fail(
        "invalid_redirect_uri",
        "Provide exact HTTPS or loopback redirect URLs.",
      );
    redirects = r.redirect_uris;
  }
  if (
    ["authorization_code", "client_credentials"].includes(grants[0]) &&
    method === "private_key_jwt"
  ) {
    if ("jwks" in r && "jwks_uri" in r)
      return fail("invalid_client_metadata", "Choose either jwks or jwks_uri.");
    try {
      keys =
        "jwks_uri" in r
          ? await urlKeys(r.jwks_uri, base, db.readKeys)
          : await verificationKeys(r.jwks);
    } catch {
      return fail(
        "invalid_client_metadata",
        ("jwks_uri" in r
          ? "Could not load a valid key set. Use a public HTTPS JWKS URL without redirects. "
          : "") +
          "Provide 1–8 public ES256, ES384 or RS384 keys with distinct kid values.",
      );
    }
  } else if (!(grants[0] === "authorization_code" && method === "none"))
    return fail(
      "invalid_client_metadata",
      "Use none or private_key_jwt for authorization_code, or private_key_jwt for client_credentials.",
    );
  if (process.env.PUBLIC_ORIGIN && db.clients.size >= 5000)
    return fail(
      "temporarily_unavailable",
      "Registration capacity reached. Contact the host.",
      503,
    );
  const client_id = id();
  db.clients.set(client_id, {
    name,
    redirects,
    keys,
    jwks_uri: method === "private_key_jwt" ? r.jwks_uri : undefined,
    grant: grants[0],
    method,
  });
  const debug_key = createDiagnostics(base, client_id, {
    client_name: name,
    redirect_uris: redirects,
    grant_types: grants,
    token_endpoint_auth_method: method,
    ...(method === "private_key_jwt"
      ? r.jwks_uri
        ? { jwks_uri: r.jwks_uri }
        : {
            jwks: {
              keys: r.jwks.keys.map((k: JWK) => ({
                kty: k.kty,
                crv: k.crv,
                x: k.x,
                y: k.y,
                n: k.n,
                e: k.e,
                alg: k.alg,
                kid: k.kid,
                use: k.use,
              })),
            },
          }
      : {}),
  });
  return json(
    {
      client_id,
      debug_key,
      private_url: base + "#debug=" + debug_key,
      client_name: name,
      client_id_issued_at: now(),
      ...(method === "private_key_jwt" && r.jwks_uri
        ? { jwks_uri: r.jwks_uri }
        : {}),
      grant_types: grants,
      token_endpoint_auth_method: method,
      ...(redirects.length ? { redirect_uris: redirects } : {}),
    },
    201,
  );
}
function authorize(
  p: URLSearchParams,
  c: Config,
  db: Store,
  requestId?: string,
  asJson = false,
) {
  const client_id = p.get("client_id") || "",
    client = db.clients.get(client_id);
  const redirect = p.get("redirect_uri") || "",
    challenge = p.get("code_challenge") || "",
    state = p.get("state") || "";
  if (!client?.redirects.includes(redirect))
    return fail(
      "invalid_request",
      "Register this exact redirect URL in this sandbox first.",
    );
  if (
    p.get("aud") !== clinical(c) ||
    p.get("response_type") !== "code" ||
    !state
  )
    return fail(
      "invalid_request",
      "Include state, response_type=code and aud=" + clinical(c),
    );
  if (
    !/^[\w-]{43}$/.test(challenge) ||
    p.get("code_challenge_method") !== "S256"
  )
    return fail("invalid_request", "Provide a PKCE S256 code challenge.");
  const scopes = new Set((p.get("scope") || patientScope).split(/\s+/));
  const all = scopes.has("patient/*.rs");
  const granted = [
    ...clinicalScopes.filter(
      (s) =>
        scopes.has(s) ||
        (all && (!s.endsWith(".r") || s === "patient/RelatedPerson.r")),
    ),
  ];
  if (all || scopes.has(patientScope)) granted.push(patientScope);
  if (!granted.length)
    return fail("invalid_scope", "Request launch/patient " + patientScope);
  if (scopes.has("launch/patient")) granted.unshift("launch/patient");
  if (scopes.has("openid")) {
    granted.push("openid");
    if (scopes.has("fhirUser")) granted.push("fhirUser");
  }
  const scope = granted.join(" ");
  const request = id();
  db.requests.set(request, {
    client_id,
    requestId,
    redirect,
    state,
    challenge,
    nonce: p.get("nonce") || undefined,
    scope,
    exp: now() + 300,
  });
  const choices = granted.includes("fhirUser")
    ? c
    : { ...c, guardian: undefined };
  if (asJson)
    return json({
      request,
      expires_in: 300,
      accounts: [
        choices.patient,
        choices.artPatient,
        choices.empty,
        choices.guardian,
      ].filter(Boolean),
    });
  return consent(choices, request, client.name, redirect);
}
function selectAccount(
  p: URLSearchParams,
  c: Config,
  db: Store,
  requestId: string,
) {
  const started = performance.now();
  const request = p.get("request") || "",
    item = db.requests.get(request);
  if (!item)
    return fail("invalid_request", "Start a fresh authorization request.");
  db.requests.delete(request);
  const target = new URL(item.redirect);
  target.searchParams.set("state", item.state);
  const condition = consume(c.base, item.client_id, "authorization");
  if (p.has("cancel") || condition === "deny") {
    target.searchParams.set("error", "access_denied");
    record(c.base, item.client_id, {
      requestId,
      method: "POST",
      path: "/authorize",
      status: 303,
      ms: 0,
      condition: condition ? "authorization." + condition : undefined,
      checks: ["registration"],
      reason: condition
        ? "Authorization denied by test condition"
        : "Authorization declined",
    });
  } else {
    const selected = p.get("patient");
    const guardian =
      c.guardian &&
      selected === c.guardian &&
      item.scope.split(" ").includes("fhirUser");
    const patient = guardian ? c.patient : selected;
    if (
      !patient ||
      (patient !== c.patient && patient !== c.artPatient && patient !== c.empty)
    )
      return fail("invalid_request", "Select a sample account.");
    const code = id();
    const fhirUser =
      clinical(c) +
      (guardian ? "/RelatedPerson/" + c.guardian : "/Patient/" + patient);
    const authorizedAt = Date.now(),
      authorizationMs = performance.now() - started;
    // Count the redirect now, including cases where the app never exchanges its code.
    // Only publish its private detail when the client proves the verifier.
    record(
      c.base,
      item.client_id,
      {
        requestId,
        method: "POST",
        path: "/authorize",
        status: 303,
        ms: authorizationMs,
        note: "Authorization code",
      },
      "metrics",
      authorizedAt,
    );
    db.codes.set(code, {
      ...item,
      requestId,
      patient,
      fhirUser,
      authorizationMs,
      authorizedAt,
      exp: now() + 60,
    });
    target.searchParams.set("code", code);
  }
  return new Response(null, {
    status: 303,
    headers: {
      Location: target.href,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}
function details(c: Config, patient: string, scope: string) {
  const entry = (url: string, patient: string, scope?: string) => ({
    type: "smart_on_fhir",
    locations: [url],
    fhirVersions: ["4.0.1"],
    patient,
    scope,
  });
  const tokens = scope.split(" ");
  const imagingStudyScope = tokens.includes(patientScope)
    ? patientScope
    : tokens.includes("patient/ImagingStudy.s")
      ? "patient/ImagingStudy.s"
      : undefined;
  const patientScopes = tokens.filter(
    (s) => s === "patient/Patient.r" || s === "patient/Patient.rs",
  );
  const locations = [entry(clinical(c), patient)];
  for (const { url, patient_reference_base } of endpoints(c).slice(1)) {
    const independent = patient_reference_base !== clinical(c);
    const endpointScopes = [
      ...(imagingStudyScope ? [imagingStudyScope] : []),
      ...(independent ? patientScopes : []),
    ];
    if (!endpointScopes.length) continue;
    const mapped = independent
      ? patient === c.empty
        ? "ris-empty"
        : c.independentPatient
      : clinical(c) + "/Patient/" + patient;
    if (mapped) locations.push(entry(url, mapped, endpointScopes.join(" ")));
  }
  return locations;
}
const subject = (identity: string) =>
  createHash("sha256").update(identity).digest("base64url");
async function issue(
  db: Store,
  client_id: string,
  scope: string,
  c: Config,
  identity?: { patient: string; fhirUser: string; nonce?: string },
) {
  const condition =
    scope === inspectionScope ? undefined : consume(c.base, client_id, "token");
  const access_token = id(),
    expires_in =
      condition === "short" ? 60 : scope === inspectionScope ? 120 : 3600;
  const grantId = randomUUID();
  if (condition === "reduced")
    scope = scope.replace(/ImagingStudy\.rs/g, "ImagingStudy.s");
  const patient = identity?.patient;
  const fhirUser = identity?.fhirUser;
  let id_token: string | undefined;
  if (identity && scope.split(" ").includes("openid")) {
    const claims = {
      nonce: identity.nonce,
      fhirUser: scope.split(" ").includes("fhirUser") ? fhirUser : undefined,
    };
    id_token = await new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256", kid: db.kid, typ: "JWT" })
      .setIssuer(c.base)
      .setAudience(client_id)
      .setSubject(subject(identity.fhirUser))
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign((await db.signingKey()).privateKey);
  }
  if (scope !== inspectionScope && !db.clients.has(client_id))
    return badClient();
  db.grants.set(access_token, {
    client_id,
    grantId,
    scope,
    patient,
    fhirUser,
    exp: now() + expires_in,
  });
  return json({
    access_token,
    grantId,
    token_type: "Bearer",
    expires_in,
    scope,
    patient,
    id_token,
    authorization_details: patient ? details(c, patient, scope) : undefined,
  });
}
async function exchange(
  p: URLSearchParams,
  db: Store,
  c: Config,
  requestId?: string,
) {
  const started = performance.now();
  const code = p.get("code") || "",
    item = db.codes.get(code),
    verifier = p.get("code_verifier") || "";
  if (!item) return badGrant();
  db.codes.delete(code);
  if (
    p.get("client_id") !== item.client_id ||
    p.get("redirect_uri") !== item.redirect ||
    !/^[\w.~\-]{43,128}$/.test(verifier) ||
    createHash("sha256").update(verifier).digest("base64url") !== item.challenge
  )
    return badGrant();
  const client = db.clients.get(item.client_id);
  if (client?.grant !== "authorization_code") return badClient();
  if (
    client.method === "private_key_jwt" &&
    (await verifyAssertion(p, db, c.base + "/token")) !== item.client_id
  )
    return badClient();
  const response = await issue(db, item.client_id, item.scope, c, item);
  const issued = await response.clone().json();
  // Wait for proof of the verifier before attributing either half of the flow.
  record(
    c.base,
    item.client_id,
    {
      method: "POST",
      path: "/authorize",
      status: 303,
      ms: item.authorizationMs,
      note: "Authorization code",
      requestId: item.requestId,
      grantId: issued.grantId,
      checks: ["registration"],
    },
    "detail",
    item.authorizedAt,
  );
  record(c.base, item.client_id, {
    method: "POST",
    path: "/token",
    status: response.status,
    ms: performance.now() - started,
    note: "Authorization code with PKCE",
    requestId,
    grantId: issued.grantId,
    checks: [
      "pkce",
      ...(client.method === "private_key_jwt" ? ["assertion"] : []),
    ],
    condition:
      issued.expires_in === 60
        ? "token.short"
        : issued.scope.includes("ImagingStudy.s") &&
            !issued.scope.includes("ImagingStudy.rs")
          ? "token.reduced"
          : undefined,
  });
  return response;
}
// Client credentials and introspection use the same signed assertion format,
// but draw from independent key stores and target distinct endpoints.
async function verifyAssertion(
  p: URLSearchParams,
  db: Store,
  audience: string,
  inspection?: Config,
) {
  if (p.get("client_assertion_type") !== assertionType) return null;
  const jwt = p.get("client_assertion") || "";
  try {
    const clientId = inspection
      ? inspection.introspectionId
      : decodeJwt(jwt).iss;
    if (
      !clientId ||
      ((inspection || p.has("client_id")) && p.get("client_id") !== clientId)
    )
      return null;
    const kid = decodeProtectedHeader(jwt).kid;
    if (!kid || typeof kid !== "string") return null;
    let signing: Key | undefined;
    if (inspection) {
      const matches = (
        inspection.inspectionKeys?.keys as JWK[] | undefined
      )?.filter((k) => k.kid === kid);
      if (matches?.length !== 1 || matches[0].d) return null;
      const alg = signingAlgorithm(matches[0]);
      const key = await importJWK(matches[0], alg);
      if (key instanceof Uint8Array || key.type !== "public") return null;
      signing = { alg, key };
    } else {
      const client = db.clients.get(clientId);
      if (!client) return null;
      // Re-read on every signed grant, including after a restart or key removal.
      signing = (
        client.jwks_uri
          ? await urlKeys(client.jwks_uri, audience, db.readKeys)
          : client.keys
      ).get(kid);
      if (db.clients.get(clientId) !== client) return null;
    }
    if (!signing) return null;
    const { payload } = await jwtVerify(jwt, signing.key, {
      algorithms: [signing.alg],
      issuer: clientId,
      subject: clientId,
      audience,
      requiredClaims: ["exp", "jti"],
    });
    if (
      (inspection && payload.aud !== audience) ||
      !payload.exp ||
      payload.exp > now() + 300 ||
      typeof payload.jti !== "string" ||
      !payload.jti
    )
      return null;
    const replay = clientId + ":" + payload.jti;
    if (db.used.has(replay)) return null;
    db.used.set(replay, { exp: payload.exp });
    return clientId;
  } catch {
    return null;
  }
}
async function backend(
  p: URLSearchParams,
  c: Config,
  db: Store,
  requestId?: string,
) {
  if (p.get("scope") === inspectionScope) {
    const service = await verifyAssertion(p, db, c.base + "/token", c);
    return service ? issue(db, service, inspectionScope, c) : badClient();
  }
  const allowedBackend = new Set([
    systemScope,
    "system/Patient.r",
    "system/Patient.rs",
    "system/*.rs",
  ]);
  const requested = (p.get("scope") || "").trim().split(/\s+/).filter(Boolean);
  if (
    !requested.length ||
    !requested.every((token) => allowedBackend.has(token))
  )
    return fail("invalid_scope", "Request " + systemScope);
  const granted = [...new Set(requested)].join(" ");
  const started = performance.now();
  const client = await verifyAssertion(p, db, c.base + "/token");
  if (!client || db.clients.get(client)?.grant !== "client_credentials")
    return badClient();
  const response = await issue(db, client, granted, c);
  const issued = await response.clone().json();
  record(c.base, client, {
    method: "POST",
    path: "/token",
    status: response.status,
    ms: performance.now() - started,
    note: "Backend Services",
    requestId,
    grantId: issued.grantId,
    checks: ["assertion"],
    condition:
      issued.expires_in === 60
        ? "token.short"
        : issued.scope === "system/ImagingStudy.s"
          ? "token.reduced"
          : undefined,
  });
  return response;
}
async function introspect(
  req: Request,
  p: URLSearchParams,
  c: Config,
  db: Store,
) {
  if (req.headers.get("authorization")) {
    const service = lookup(req, c);
    if (
      !service ||
      service.scope !== inspectionScope ||
      service.client_id !== c.introspectionId
    )
      return badClient();
  } else if (!(await verifyAssertion(p, db, c.base + "/introspect", c)))
    return badClient();
  const grant = db.grants.get(p.get("token") || "");
  return json(
    grant
      ? {
          active: true,
          iss: c.base,
          aud:
            grant.scope === inspectionScope
              ? [c.base + "/introspect"]
              : endpoints(c).map((e) => e.url),
          token_type: "Bearer",
          ...grant,
          sub:
            grant.fhirUser && grant.scope.split(" ").includes("openid")
              ? subject(grant.fhirUser)
              : undefined,
          fhirUser: grant.scope.split(" ").includes("fhirUser")
            ? grant.fhirUser
            : undefined,
          authorization_details: grant.patient
            ? details(c, grant.patient, grant.scope)
            : undefined,
        }
      : { active: false },
  );
}
export async function auth(req: Request, config: Config): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname.slice(
    new URL(config.base).pathname.replace(/\/$/, "").length,
  );
  const db = await store(config);
  const requestId = req.headers.get("X-Request-ID") || randomUUID();
  if (req.method === "GET") {
    if (path === "/jwks")
      return json({
        keys: [
          {
            ...(await exportJWK((await db.signingKey()).publicKey)),
            kid: db.kid,
            alg: "RS256",
            use: "sig",
          },
        ],
      });
    if (
      path === "/.well-known/openid-configuration" ||
      path === "/fhir/.well-known/smart-configuration"
    )
      return discovery(config);
    if (path === "/authorize")
      return authorize(
        url.searchParams,
        config,
        db,
        requestId,
        req.headers.get("accept")?.trim() === "application/json",
      );
  }
  if (req.method === "POST") {
    if (path === "/register") return register(req, db, config.base);
    const p = new URLSearchParams(await req.text());
    if (path === "/authorize") return selectAccount(p, config, db, requestId);
    if (path === "/introspect") return introspect(req, p, config, db);
    if (path === "/revoke") {
      const token = p.get("token") || "";
      const grant = db.grants.get(token);
      if (grant) db.retire(token, grant);
      return new Response(null, { status: 200 });
    }
    if (path === "/token") {
      if (p.get("grant_type") === "authorization_code")
        return exchange(p, db, config, requestId);
      if (p.get("grant_type") === "client_credentials")
        return backend(p, config, db, requestId);
      return fail(
        "unsupported_grant_type",
        "Use authorization_code or client_credentials.",
      );
    }
  }
  return json({ error: "not_found" }, 404);
}
