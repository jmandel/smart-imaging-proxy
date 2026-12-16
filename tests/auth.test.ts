import { diagnostics, record } from "../src/diagnostics";
import { test, expect, beforeEach } from "bun:test";
import { createHash } from "node:crypto";
import {
  jwtVerify,
  createLocalJWKSet,
  generateKeyPair,
  exportJWK,
  SignJWT,
} from "jose";
import { auth, clearAuth, getGrant, discovery } from "../src/auth";
import type { Config } from "../src/types";
const base = "http://localhost:4210/s/testauth";
import { inspect, assertionType } from "../src/introspection";
const identity = await generateKeyPair("ES256");
const publicKey = {
  ...(await exportJWK(identity.publicKey)),
  kid: "inspection",
};
const config: Config & { empty: string } = {
  base,
  guardian: "sam-guardian",
  patient: "sam-example",
  empty: "robin-example",
  patientBase: base + "/fhir",
  imagingBase: base + "/imaging/fhir",
  introspectionId: "imaging",
  inspectionKeys: { keys: [publicKey] },
};
const redirect_uri = "http://localhost:4210/viewer";
const verifier = "v".repeat(64);
const challenge = createHash("sha256").update(verifier).digest("base64url");
const grantParams = {
  redirect_uri,
  client_id: "viewer",
  scope: "launch/patient patient/ImagingStudy.rs",
  code_challenge: challenge,
  code_challenge_method: "S256",
  response_type: "code",
  state: "opaque",
  aud: base + "/fhir",
};
const get = (path: string) => auth(new Request(base + path), config);
const post = (path: string, data: Record<string, string>, authorization = "") =>
  auth(
    new Request(base + path, {
      method: "POST",
      headers: { authorization },
      body: new URLSearchParams(data),
    }),
    config,
  );
const register = (data: object) =>
  auth(
    new Request(base + "/register", {
      method: "POST",
      body: JSON.stringify(data),
    }),
    config,
  );
const login = (changes = {}) =>
  get("/authorize?" + new URLSearchParams({ ...grantParams, ...changes }));
async function signedForm(
  token: string,
  claims: Record<string, unknown> = {},
  key = identity.privateKey,
) {
  const client_id = config.introspectionId;
  const jwt = await new SignJWT({
    iss: client_id,
    sub: client_id,
    aud: base + "/introspect",
    jti: crypto.randomUUID(),
    exp: Math.floor(Date.now() / 1000) + 120,
    ...claims,
  })
    .setProtectedHeader({ alg: "ES256", kid: publicKey.kid })
    .sign(key);
  return {
    token,
    client_id,
    client_assertion_type: assertionType,
    client_assertion: jwt,
  };
}
const introspect = async (token: string) =>
  post("/introspect", await signedForm(token));
const exchange = (code: string, code_verifier = verifier) =>
  post("/token", {
    code,
    code_verifier,
    redirect_uri,
    client_id: "viewer",
    grant_type: "authorization_code",
  });
beforeEach(() => clearAuth(base));
async function pending(changes = {}) {
  const response = await login(changes);
  const page = await response.text();
  expect(page).toContain('data-patient="sam-example"');
  expect(page).toContain('data-patient="robin-example"');
  return page.match(/name="request" value="([^"]+)"/)![1];
}
async function select(patient: string, changes = {}) {
  const request = await pending(changes);
  const response = await post("/authorize", { request, patient });
  expect(response.status).toBe(303);
  const target = new URL(response.headers.get("location")!);
  expect(target.searchParams.get("state")).toBe("opaque");
  expect((await post("/authorize", { request, patient })).status).toBe(400);
  return target.searchParams.get("code")!;
}
test("SMART discovery maps the imaging service to the sandbox", async () => {
  const metadata = await (
    await get("/fhir/.well-known/smart-configuration")
  ).json();
  expect(metadata.associated_endpoints).toEqual([
    {
      url: config.imagingBase,
      patient_reference_base: config.patientBase,
      capabilities: ["smart-imaging-access"],
    },
  ]);
  expect(metadata.introspection_endpoint_auth_methods_supported).toEqual([
    "private_key_jwt",
  ]);
  expect(
    metadata.introspection_endpoint_auth_signing_alg_values_supported,
  ).toEqual(["ES256", "ES384", "RS384"]);
  expect(metadata.issuer).toBe(config.base);
  expect(metadata.grant_types_supported).toContain("client_credentials");
});
test("one-time codes, both sample identities, authenticated introspection, revocation and isolation", async () => {
  for (const patient of [config.patient, config.empty]) {
    const code = await select(patient);
    const response = await exchange(code);
    expect(response.status).toBe(200);
    const { access_token: token, patient: selected } = await response.json();
    expect(selected).toBe(patient);
    expect((await exchange(code)).status).toBe(400);
    const req = new Request(base, {
      headers: { authorization: "Bearer " + token },
    });
    expect(getGrant(req, config)?.patient).toBe(patient);
    expect(getGrant(req, { ...config, base: base + "-another" })).toBeNull();
    expect((await post("/introspect", { token })).status).toBe(401);
    expect(await (await introspect(token)).json()).toMatchObject({
      active: true,
      client_id: "viewer",
      patient,
      iss: base,
      aud: [base + "/fhir", config.imagingBase],
    });
    await post("/revoke", { token });
    expect(await (await introspect(token)).json()).toEqual({ active: false });
    expect(getGrant(req, config)).toBeNull();
  }
});
test("invalid authorization parameters, canceled login, invalid verifier and invalidated requests", async () => {
  for (const params of [
    { redirect_uri: "https://other.example/" },
    { state: "" },
    { aud: config.imagingBase },
    { code_challenge_method: "plain" },
    { scope: "system/*.rs" },
  ])
    expect((await login(params)).status).toBe(400);
  const response = await post("/authorize", {
    request: await pending(),
    cancel: "1",
  });
  expect(
    new URL(response.headers.get("location")!).searchParams.get("error"),
  ).toBe("access_denied");
  expect(
    (await exchange(await select(config.patient), "x".repeat(64))).status,
  ).toBe(400);
  const code = await select(config.patient);
  clearAuth(base);
  expect((await exchange(code)).status).toBe(400);
});
test("dynamic registration binds an exact redirect URI", async () => {
  expect((await register({ redirect_uris: ["*"] })).status).toBe(400);
  const { client_id } = await (
    await register({
      redirect_uris: ["https://app.example/callback"],
      client_name: "<demo>",
    })
  ).json();
  expect((await login({ client_id })).status).toBe(400);
  const loginPage = await login({
    client_id,
    redirect_uri: "https://app.example/callback",
  });
  expect(loginPage.status).toBe(200);
  expect(await loginPage.text()).toContain("&lt;demo&gt;");
});
for (const alg of ["ES256", "ES384", "RS384"]) {
  test(
    alg +
      " service clients require signed, single-use assertions bound to the token endpoint",
    async () => {
      const { publicKey, privateKey } = await generateKeyPair(alg);
      const kid = "test";
      const metadata = {
        grant_types: ["client_credentials"],
        token_endpoint_auth_method: "private_key_jwt",
      };
      expect((await register(metadata)).status).toBe(400);
      const { client_id, debug_key } = await (
        await register({
          ...metadata,
          jwks: { keys: [{ ...(await exportJWK(publicKey)), kid, alg }] },
        })
      ).json();
      const assertion = (aud: string) =>
        new SignJWT({})
          .setProtectedHeader({ alg, kid })
          .setAudience(aud)
          .setExpirationTime("2m")
          .setIssuer(client_id)
          .setSubject(client_id)
          .setJti(crypto.randomUUID())
          .sign(privateKey);
      const request = (client_assertion: string) =>
        post("/token", {
          client_assertion,
          grant_type: "client_credentials",
          scope: "system/ImagingStudy.rs",
          client_assertion_type:
            "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
        });
      expect((await request(await assertion(base + "/other"))).status).toBe(
        401,
      );
      const jwt = await assertion(base + "/token");
      const token = await request(jwt);
      expect(token.status).toBe(200);
      const grant = await token.json();
      expect(grant.scope).toBe("system/ImagingStudy.rs");
      expect(grant.patient).toBeUndefined();
      expect((await request(jwt)).status).toBe(401);
      const { events } = await (await debug(debug_key)).json();
      expect(events).toMatchObject([
        { path: "/token", status: 200, note: "Backend Services" },
      ]);
    },
  );
}
test("introspection requires a fresh, signed assertion from the configured imaging client", async () => {
  const body = await signedForm("unknown");
  expect(
    (await post("/introspect", body, "Basic " + btoa("imaging:test"))).status,
  ).toBe(401);
  expect(
    (await post("/introspect", { ...body, client_id: "another" })).status,
  ).toBe(401);
  expect(
    (await post("/introspect", { ...body, client_assertion_type: "invalid" }))
      .status,
  ).toBe(401);
  const other = await generateKeyPair("ES256");
  expect(
    (
      await post(
        "/introspect",
        await signedForm("unknown", {}, other.privateKey),
      )
    ).status,
  ).toBe(401);
  for (const change of [
    { iss: "another" },
    { sub: "other" },
    { aud: base + "/token" },
    { aud: [base + "/introspect", "another"] },
    { exp: 1 },
    { exp: Math.floor(Date.now() / 1000) + 999 },
    { jti: "" },
  ]) {
    expect(
      (await post("/introspect", await signedForm("unknown", change))).status,
    ).toBe(401);
  }
  expect(await (await post("/introspect", body)).json()).toEqual({
    active: false,
  });
  expect((await post("/introspect", body)).status).toBe(401);
});
for (const alg of ["ES256", "ES384", "RS384"]) {
  test(
    alg + " introspection helper signs a new assertion for each local request",
    async () => {
      const pair = await generateKeyPair(alg, { extractable: true });
      const kid = "local-" + alg;
      const key = { ...(await exportJWK(pair.privateKey)), alg, kid };
      const keys = [{ ...(await exportJWK(pair.publicKey)), alg, kid }];
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(req) {
          return auth(req, {
            ...config,
            base: new URL(req.url).origin,
            inspectionKeys: { keys },
          });
        },
      });
      const url = server.url.origin + "/introspect";
      try {
        for (let i = 0; i < 2; i++)
          expect(
            await inspect("unknown", url, config.introspectionId, key),
          ).toEqual({ active: false });
        expect(
          await inspect(
            "unknown",
            url,
            config.introspectionId,
            key,
            server.url.origin + "/token",
          ),
        ).toEqual({ active: false });
        await expect(inspect("unknown", url, "other", key)).rejects.toThrow(
          "401",
        );
      } finally {
        clearAuth(server.url.origin);
        await server.stop(true);
      }
    },
  );
}
test("guardian identity, signed ID token, launch context and anchored details", async () => {
  const authz = {
    scope:
      "openid fhirUser launch/patient patient/Patient.r patient/RelatedPerson.r patient/ImagingStudy.rs",
    nonce: "test-nonce",
  };
  const token = await (
    await exchange(await select(config.guardian!, authz))
  ).json();
  expect(token.patient).toBe(config.patient);
  const jwks = await (await get("/jwks")).json();
  const { payload } = await jwtVerify(token.id_token, createLocalJWKSet(jwks), {
    issuer: base,
    audience: "viewer",
  });
  expect(payload.nonce).toBe("test-nonce");
  expect(payload.fhirUser).toBe(
    config.patientBase + "/RelatedPerson/" + config.guardian,
  );
  expect(token.authorization_details[1]).toEqual({
    type: "smart_on_fhir",
    locations: [config.imagingBase],
    patient: config.patientBase + "/Patient/" + config.patient,
    scope: "patient/ImagingStudy.rs",
    fhirVersions: ["4.0.1"],
  });
  const data = await (await introspect(token.access_token)).json();
  expect(data.authorization_details).toEqual(token.authorization_details);
  expect(data.fhirUser).toBe(payload.fhirUser);
  expect(data.sub).toBe(payload.sub);
});
test("introspection service tokens cannot authorize FHIR and vice versa", async () => {
  const { token, ...form } = await signedForm("", { aud: base + "/token" });
  const grant = await (
    await post("/token", {
      ...form,
      grant_type: "client_credentials",
      scope: "system/introspect",
    })
  ).json();
  expect(grant.scope).toBe("system/introspect");
  expect(grant.expires_in).toBe(120);
  const bearer = "Bearer " + grant.access_token;
  expect(
    getGrant(new Request(base, { headers: { authorization: bearer } }), config),
  ).toBeNull();
  const patient = await (await exchange(await select(config.patient))).json();
  expect(patient.id_token).toBeUndefined();
  const data = { token: patient.access_token };
  expect((await post("/introspect", data, "Bearer " + data.token)).status).toBe(
    401,
  );
  expect((await (await post("/introspect", data, bearer)).json()).active).toBe(
    true,
  );
  await post("/revoke", { token: grant.access_token });
  expect((await post("/introspect", data, bearer)).status).toBe(401);
});
for (const topology of [
  "unified",
  "anchored",
  "independent",
  "mixed",
] as const) {
  test(
    topology + " discovery, grant details and audience agree for all endpoints",
    async () => {
      const clinical = base + "/fhir";
      const imaging = topology === "unified" ? clinical : config.imagingBase;
      const secondary = base + "/second/fhir";
      const local = {
        ...config,
        topology,
        imagingBase: imaging,
        independentPatient: "ris-987",
        secondaryBase: topology === "mixed" ? secondary : undefined,
      };
      const urls =
        topology === "unified"
          ? [clinical]
          : topology === "mixed"
            ? [clinical, imaging, secondary]
            : [clinical, imaging];
      for (const endpoint of urls) {
        const doc = await discovery(local, endpoint).json();
        expect(doc.associated_endpoints.map((e: any) => e.url)).toEqual(
          urls.filter((u) => u !== endpoint),
        );
        expect(doc.patient_reference_base).toBe(
          endpoint === secondary ||
            (endpoint === imaging && topology === "independent")
            ? endpoint
            : clinical,
        );
        expect(doc.capabilities.includes("smart-imaging-access")).toBe(
          endpoint !== clinical || topology === "unified",
        );
      }
      for (const patient of [config.patient, config.empty]) {
        const code = await select(patient);
        const postLocal = async (path: string, data: Record<string, string>) =>
          auth(
            new Request(base + path, {
              method: "POST",
              body: new URLSearchParams(data),
            }),
            local,
          );
        const grant = await (
          await postLocal("/token", {
            grant_type: "authorization_code",
            client_id: "viewer",
            code,
            code_verifier: verifier,
            redirect_uri,
          })
        ).json();
        const details = grant.authorization_details;
        const alt =
          patient === config.empty ? "ris-empty" : local.independentPatient;
        expect(details.map((entry: any) => entry.locations[0])).toEqual(urls);
        expect(details.map((entry: any) => entry.patient)).toEqual(
          urls.map((url) =>
            url === clinical
              ? patient
              : url === secondary || topology === "independent"
                ? alt
                : clinical + "/Patient/" + patient,
          ),
        );
        const result = await (
          await postLocal("/introspect", await signedForm(grant.access_token))
        ).json();
        expect(result.aud).toEqual(urls);
        expect(result.authorization_details).toEqual(details);
      }
    },
  );
}

function debug(key: string, method = "GET", root = base) {
  return diagnostics(
    new Request(root + "/diagnostics", {
      method,
      headers: { Authorization: "Bearer " + key },
    }),
    root,
  );
}

test("diagnostics logs successful exchanges only and uses separate per-client, per-sandbox keys", async () => {
  const app = async () =>
    (await register({ redirect_uris: [redirect_uri] })).json();
  const { client_id, debug_key } = await app();
  const other = await app();
  const redeem = async (code: string, code_verifier: string) =>
    post("/token", {
      client_id,
      redirect_uri,
      grant_type: "authorization_code",
      code,
      code_verifier,
    });
  expect(
    (await redeem(await select(config.patient, { client_id }), "x".repeat(64)))
      .status,
  ).toBe(400);
  const code = await select(config.patient, { client_id });
  expect(await (await debug(debug_key)).json()).toMatchObject({
    client_id,
    events: [],
  });
  const { access_token } = await (await redeem(code, verifier)).json();
  expect(access_token).toBeTruthy();
  expect((await debug(access_token)).status).toBe(401);
  expect(
    getGrant(
      new Request(base, { headers: { Authorization: "Bearer " + debug_key } }),
      config,
    ),
  ).toBeNull();
  expect((await debug(debug_key, "GET", base + "2")).status).toBe(401);
  expect(await (await debug(other.debug_key)).json()).toMatchObject({
    client_id: other.client_id,
    events: [],
  });
  const response = await debug(debug_key);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  const data = await response.json();
  expect(data.events).toMatchObject([
    { path: "/authorize", status: 303 },
    { path: "/token", status: 200 },
  ]);
  for (const value of [debug_key, access_token, config.patient, code])
    expect(JSON.stringify(data)).not.toContain(value);
  expect(await (await debug(debug_key, "DELETE")).json()).toMatchObject({
    client_id,
    events: [],
  });
  expect((await (await debug(debug_key)).json()).events).toEqual([]);
  clearAuth(base);
  expect((await debug(debug_key)).status).toBe(401);
});
test("diagnostics bounds history and removes request data", async () => {
  const { client_id, debug_key } = await (
    await register({ redirect_uris: [redirect_uri] })
  ).json();
  const event = {
    method: "GET",
    path: base + "/imaging/fhir/ImagingStudy/secret?token=secret",
    status: 200,
    ms: 0,
    note: "secret",
  };
  for (let ms = 0; ms <= 100; ms++) record(base, client_id, { ...event, ms });
  record(base + "2", client_id, event);
  const { events } = await (await debug(debug_key)).json();
  expect(events).toHaveLength(100);
  expect(events[0]).toMatchObject({
    ms: 1,
    path: "/imaging/fhir/ImagingStudy/{id}",
  });
  expect(events[99].ms).toBe(100);
  expect(JSON.stringify(events)).not.toContain("secret");
});

test("guardian selection is only available with openid and fhirUser", async () => {
  for (const prefix of ["", "openid ", "fhirUser "]) {
    const changes = { scope: prefix + grantParams.scope };
    expect(await (await login(changes)).text()).not.toContain(config.guardian!);
    const request = await pending(changes);
    expect(
      (await post("/authorize", { request, patient: config.guardian! })).status,
    ).toBe(400);
    const token = await (
      await exchange(await select(config.patient, changes))
    ).json();
    const data = await (await introspect(token.access_token)).json();
    expect(data.fhirUser).toBeUndefined();
    if (prefix === "openid ") expect(data.sub).toBeTruthy();
    else expect(data.sub).toBeUndefined();
  }
});

test("confidential code clients require both assertions and S256 and cannot obtain backend grants", async () => {
  const registration = await register({
    grant_types: ["authorization_code"],
    token_endpoint_auth_method: "private_key_jwt",
    redirect_uris: [redirect_uri],
    jwks: { keys: [publicKey] },
  });
  expect(registration.status).toBe(201);
  const { client_id } = await registration.json();
  const assertion = async (claims = {}, key = identity.privateKey) =>
    signedForm(
      "",
      { iss: client_id, sub: client_id, aud: base + "/token", ...claims },
      key,
    );
  const redeem = async (form = {}, code_verifier = verifier) =>
    post("/token", {
      ...form,
      client_id,
      grant_type: "authorization_code",
      redirect_uri,
      code_verifier,
      code: await select("sam-example", { client_id }),
    });
  expect(
    (await login({ client_id, code_challenge_method: "plain" })).status,
  ).toBe(400);
  expect((await redeem()).status).toBe(401);
  for (const claims of [
    { sub: "wrong" },
    { aud: base + "/wrong" },
    { exp: 1 },
    { jti: "" },
    { iss: "wrong" },
  ])
    expect((await redeem(await assertion(claims))).status).toBe(401);
  const other = await generateKeyPair("ES256");
  expect((await redeem(await assertion({}, other.privateKey))).status).toBe(
    401,
  );
  expect((await redeem(await assertion(), "x".repeat(64))).status).toBe(400);
  const valid = await assertion();
  expect((await redeem(valid)).status).toBe(200);
  expect((await redeem(valid)).status).toBe(401);
  expect(
    (
      await post("/token", {
        ...(await assertion()),
        client_id,
        grant_type: "client_credentials",
        scope: "system/ImagingStudy.rs",
      })
    ).status,
  ).toBe(401);
});

test("legacy viewer client also accepts the client callback", async () => {
  expect(
    (await login({ redirect_uri: "http://localhost:4210/client" })).status,
  ).toBe(200);
});

test("owner conditions deny once, shorten and reduce grants, and revoke remains after reset", async () => {
  const { client_id, debug_key } = await (
    await register({ redirect_uris: [redirect_uri] })
  ).json();
  const other = await (
    await register({ redirect_uris: [redirect_uri] })
  ).json();
  const control = (
    path: string,
    method: string,
    body?: unknown,
    key = debug_key,
  ) =>
    diagnostics(
      new Request(base + "/" + path, {
        method,
        headers: { Authorization: "Bearer " + key },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
      base,
    );
  const redeem = async () =>
    post("/token", {
      client_id,
      redirect_uri,
      grant_type: "authorization_code",
      code: await select(config.patient, { client_id }),
      code_verifier: verifier,
    });
  await control("conditions", "PUT", {
    authorization: { effect: "deny", times: 1 },
  });
  const request = await pending({ client_id });
  const denied = await post("/authorize", { request, patient: config.patient });
  expect(
    new URL(denied.headers.get("Location")!).searchParams.get("error"),
  ).toBe("access_denied");
  expect(
    (
      await (
        await control("conditions", "GET", undefined, other.debug_key)
      ).json()
    ).conditions,
  ).toEqual({});
  await control("conditions", "PUT", { token: { effect: "short", times: 1 } });
  const short = await (await redeem()).json();
  expect(short.expires_in).toBe(60);
  expect((await (await redeem()).json()).expires_in).toBe(3600);
  await control("conditions", "PUT", {
    token: { effect: "reduced", times: 1 },
  });
  const reduced = await (await redeem()).json();
  expect(reduced.scope).toContain("patient/ImagingStudy.s");
  expect(reduced.scope).not.toContain("patient/ImagingStudy.rs");
  const inspected = await (await introspect(reduced.access_token)).json();
  expect(inspected.grantId).toBe(reduced.grantId);
  expect(
    inspected.authorization_details.find((v: any) =>
      v.locations.includes(config.imagingBase),
    ).scope,
  ).toBe("patient/ImagingStudy.s");
  expect((await control("revoke-all", "POST", undefined, "bad")).status).toBe(
    401,
  );
  await control("revoke-all", "POST");
  await control("conditions", "DELETE");
  expect((await (await introspect(short.access_token)).json()).active).toBe(
    false,
  );
  expect((await (await introspect(reduced.access_token)).json()).active).toBe(
    false,
  );
  const events = (await (await debug(debug_key)).json()).events;
  expect(events.some((e: any) => e.condition === "authorization.deny")).toBe(
    true,
  );
  expect(events.some((e: any) => e.condition === "token.short")).toBe(true);
  expect(events.some((e: any) => e.condition === "token.reduced")).toBe(true);
});

test("JWKS URL follows rotations, survives restart, and fails closed", async () => {
  const { resetSessions } = await import("../src/auth");
  const alg = "ES256";
  const first = await generateKeyPair(alg),
    next = await generateKeyPair(alg);
  let active = first,
    online = true;
  const fixture = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch() {
      return online
        ? Response.json({
            keys: [
              { ...(await exportJWK(active.publicKey)), kid: "active", alg },
            ],
          })
        : new Response(null, { status: 503 });
    },
  });
  const old = process.env.TRUSTED_ORIGINS;
  process.env.TRUSTED_ORIGINS = fixture.url.origin;
  try {
    const jwks_uri = fixture.url.href + "keys";
    const data = {
      jwks_uri,
      token_endpoint_auth_method: "private_key_jwt",
      grant_types: ["client_credentials"],
    };
    expect(
      (await register({ ...data, jwks: { keys: [publicKey] } })).status,
    ).toBe(400);
    for (const bad of [
      "http://example.com/jwks",
      "https://localhost/jwks",
      "https://example.org/jwks#x",
    ])
      expect((await register({ ...data, jwks_uri: bad })).status).toBe(400);
    const registered = await register(data);
    expect(registered.status).toBe(201);
    const body = await registered.json();
    expect(body.jwks_uri).toBe(jwks_uri);
    const id = body.client_id;
    const exchangeKey = async (pair: typeof first) =>
      post("/token", {
        grant_type: "client_credentials",
        scope: "system/ImagingStudy.rs",
        client_assertion_type: assertionType,
        client_assertion: await new SignJWT({})
          .setIssuer(id)
          .setSubject(id)
          .setAudience(base + "/token")
          .setExpirationTime("2m")
          .setJti(crypto.randomUUID())
          .setProtectedHeader({ alg, kid: "active" })
          .sign(pair.privateKey),
      });
    expect((await exchangeKey(first)).status).toBe(200);
    active = next;
    expect((await exchangeKey(first)).status).toBe(401);
    expect((await exchangeKey(next)).status).toBe(200);
    resetSessions(base);
    expect((await exchangeKey(next)).status).toBe(200);
    online = false;
    expect((await exchangeKey(next)).status).toBe(401);
  } finally {
    fixture.stop(true);
    if (old === undefined) delete process.env.TRUSTED_ORIGINS;
    else process.env.TRUSTED_ORIGINS = old;
  }
});
