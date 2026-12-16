// Isolated loopback interoperability exercise. Only synthetic records.
import { authorization, signIn } from "./keycloak";
import { discoverImaging, authorizedSearches } from "../ui/viewer-patient";
import { SignJWT, importJWK, exportJWK, generateKeyPair } from "jose";
const mode = process.argv.includes("--backend")
  ? "backend"
  : process.argv.includes("--confidential")
    ? "confidential"
    : "public";
const backend = mode === "backend",
  signed = mode !== "public";
const appId = backend ? "trial-backend" : "trial-confidential";
const results: {
  mask: number;
  combined: boolean;
  count: number;
  files: number;
  ms: number;
}[] = [];
const kc = process.argv.includes("--keycloak");
import assert from "node:assert/strict";
import {
  createPublicKey,
  createPrivateKey,
  randomBytes,
  createHash,
  generateKeyPairSync,
} from "node:crypto";
import { parseDicom } from "dicom-parser";
import { start } from "../src/server";
import { multipart } from "../ui/viewer-dicom";
import { makeIssuer } from "./issuer";
import { fhir } from "./fhir";
import type { Peer } from "./types";
const hapi = "http://127.0.0.1:8090/fhir",
  orthanc = "http://127.0.0.1:8042",
  archive = orthanc + "/dicom-web";
if (process.env.PUBLIC_ORIGIN) throw Error("Use an isolated deployment");
const reference = start(0, ":memory:"),
  R = reference.url.origin;
const random = () => randomBytes(32).toString("base64url");
const post = (obj: Record<string, string>) => ({
  method: "POST",
  body: new URLSearchParams(obj),
  redirect: "manual" as const,
});
const json = (data: any, method = "POST") => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(data),
});
async function ok(url: string, init: RequestInit = {}) {
  const r = await fetch(url, { redirect: "error", ...init });
  if (!r.ok)
    throw Error(
      new URL(url).pathname +
        " HTTP " +
        r.status +
        " " +
        (await r.text()).slice(0, 340),
    );
  return r;
}
async function seed() {
  const file = new Uint8Array(
    await (await ok(R + "/examples/instance.dcm")).arrayBuffer(),
  );
  const study = parseDicom(file).string("x0020000d")!;
  await ok(orthanc + "/instances", {
    method: "POST",
    headers: { "Content-Type": "application/dicom" },
    body: file,
  });
  const sample = await (await ok(R + "/examples/search.json")).json();
  const [image, endpoint] = sample.entry.map((e: any) => e.resource);
  endpoint.id = "trial-endpoint";
  endpoint.address = "https://example.org/dicom-web";
  image.id = "trial-study";
  image.subject.reference = "Patient/sam-example";
  image.endpoint = [{ reference: "Endpoint/trial-endpoint" }];
  for (const obj of [
    { resourceType: "Patient", id: "sam-example", active: true },
    { resourceType: "Patient", id: "robin-example", active: true },
    endpoint,
    image,
  ]) {
    await ok(hapi + "/" + obj.resourceType + "/" + obj.id, json(obj, "PUT"));
  }
  const meta = await (await ok(hapi + "/metadata")).json();
  console.log(
    "Clinical:",
    meta.software,
    meta.fhirVersion,
    "Archive:",
    (await (await ok(orthanc + "/system")).json()).Version,
  );
  return { study, file };
}
const keys = await generateKeyPair("RS384", { extractable: true });
const fixed =
  kc && signed
    ? await Bun.file(".local/kc-signed/" + appId + ".json").json()
    : undefined;
const appKey = {
  ...(await exportJWK(keys.publicKey)),
  kid: appId,
  alg: "RS384",
};
async function login(
  C: string,
  doc: any,
  patient: string,
  cfg: Peer,
  outside: boolean,
) {
  const redirect_uri = "http://localhost/callback",
    state = random(),
    verifier = random();
  const { client_id } =
    outside && (signed || kc)
      ? { client_id: signed ? appId : "trial-app" }
      : await (
          await ok(
            doc.registration_endpoint,
            json({
              client_name: "Imaging trial",
              grant_types: [
                backend ? "client_credentials" : "authorization_code",
              ],
              token_endpoint_auth_method: signed ? "private_key_jwt" : "none",
              jwks: signed ? { keys: [appKey] } : undefined,
              redirect_uris: backend ? undefined : [redirect_uri],
            }),
          )
        ).json();
  const proof: Record<string, string> = {};
  if (signed) {
    const privateKey =
      outside && fixed ? await importJWK(fixed, "RS384") : keys.privateKey;
    proof.client_assertion_type =
      "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";
    proof.client_assertion = await new SignJWT({})
      .setProtectedHeader({
        alg: "RS384",
        kid:
          outside && fixed
            ? createHash("sha256")
                .update(
                  createPublicKey(
                    createPrivateKey({ key: fixed, format: "jwk" }),
                  ).export({ format: "der", type: "spki" }),
                )
                .digest("base64url")
            : appId,
        typ: "JWT",
      })
      .setSubject(client_id)
      .setIssuer(client_id)
      .setAudience(doc.token_endpoint)
      .setIssuedAt()
      .setExpirationTime("2m")
      .setJti(random())
      .sign(privateKey);
  }
  if (backend) {
    cfg.backendId = client_id;
    const body = {
      client_id,
      ...proof,
      grant_type: "client_credentials",
      scope: "system/ImagingStudy.rs",
    };
    const response = await ok(doc.token_endpoint, post(body));
    const grant = await response.json();
    assert.equal(grant.patient, undefined);
    assert.ok(grant.scope.split(" ").includes(body.scope));
    const replay = await fetch(doc.token_endpoint, post(body));
    assert.ok(
      [400, 401].includes(replay.status),
      "Repeated backend assertion accepted",
    );
    return grant;
  }
  const params = new URLSearchParams({
    aud: C,
    client_id,
    redirect_uri,
    state,
    scope: "launch/patient patient/Patient.r patient/ImagingStudy.rs",
    response_type: "code",
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  });
  let res: Response;
  if (doc.authorization_endpoint === authorization)
    res = await signIn(params, patient);
  else {
    const consent = await (
      await ok(doc.authorization_endpoint + "?" + params)
    ).text();
    const request = consent.match(/name="request" value="([^"]+)"/)?.[1];
    assert.ok(request);
    res = await fetch(doc.authorization_endpoint, post({ patient, request }));
    assert.equal(res.status, 303);
  }
  const to = new URL(res.headers.get("location")!);
  assert.equal(to.searchParams.get("state"), state);
  const token = await (
    await ok(
      doc.token_endpoint,
      post({
        client_id,
        redirect_uri,
        grant_type: "authorization_code",
        code: to.searchParams.get("code")!,
        code_verifier: verifier,
        ...proof,
      }),
    )
  ).json();
  assert.equal(token.patient, patient);
  return token;
}
async function run(
  mask: number,
  seeded: Awaited<ReturnType<typeof seed>>,
  combined = false,
) {
  const [auth, clinical, imaging, dicom] = [1, 2, 4, 8].map(
    (n) => !!(mask & n),
  );
  const startTime = performance.now();
  let received = 0;
  const issuer = makeIssuer(kc);
  let cfg: Peer;
  const peer = Bun.serve({
    port: auth && kc ? 8093 : 0,
    hostname: "127.0.0.1",
    fetch(req) {
      if (!cfg) return new Response(null, { status: 503 });
      if (new URL(req.url).pathname.startsWith(kc ? "/realms/" : "/auth/"))
        return issuer.fetch(req, cfg);
      return fhir(req, cfg);
    },
  });
  try {
    const P = peer.url.origin;
    process.env.TRUSTED_ORIGINS = [P, orthanc].join(",");
    const A = P + (kc ? "/realms/imaging/protocol/openid-connect" : "/auth"),
      E = P + "/clinical",
      F = combined ? E : P + "/imaging";
    const keys = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const key = { kid: random(), alg: "ES256" };
    const privateKey = { ...keys.privateKey.export({ format: "jwk" }), ...key };
    const pub = { ...keys.publicKey.export({ format: "jwk" }), ...key };
    const external = auth && clinical && imaging;
    let C = E,
      I = F,
      AS = A,
      publicKeys = { keys: [pub] },
      discovery,
      operator = "";
    if (!external) {
      const body = {
        name: "Synthetic trial " + mask,
        empty: backend ? undefined : "robin-example",
        mode: auth
          ? "external-authorization"
          : clinical
            ? "external-ehr"
            : imaging
              ? "external-imaging"
              : dicom
                ? "archive"
                : "complete",
        ...(auth
          ? {
              issuer: A,
              userApps: backend ? "none" : mode,
              systemClient: backend ? appId : undefined,
              authorizationUrl: kc ? authorization : A + "/authorize",
              tokenUrl: A + "/token",
              registration: kc ? undefined : A + "/register",
              introspectionUrl: A + "/introspect",
            }
          : clinical || imaging
            ? { inspectionKeys: publicKeys }
            : {}),
        ...(clinical ? { clinicalBase: E } : {}),
        ...(imaging
          ? { imagingBase: F }
          : dicom
            ? { archiveBase: archive, study: seeded.study }
            : {}),
      };
      const {
        id,
        base,
        key: secret,
      } = await (await ok(R + "/api/sandboxes", json(body))).json();
      operator = R + "/api/sandboxes/" + id;
      const headers = { Authorization: "Bearer " + secret };
      const d = await (await ok(operator, { headers })).json();
      C = d.setup.clinicalBase;
      I = d.setup.imagingBase;
      AS = auth ? A : base;
      discovery = d.discovery;
      if (auth) publicKeys.keys.push(...d.inspectionKeys.keys);
      if (dicom && !imaging)
        await ok(operator + "/check-archive", {
          ...json({}),
          headers: { ...headers, "Content-Type": "application/json" },
        });
    } else {
      const clinicalDoc = {
        issuer: A,
        grant_types_supported: [
          backend ? "client_credentials" : "authorization_code",
        ],
        authorization_endpoint: kc ? authorization : A + "/authorize",
        token_endpoint: A + "/token",
        registration_endpoint: kc ? undefined : A + "/register",
        introspection_endpoint: A + "/introspect",
        patient_reference_base: C,
        capabilities: combined ? ["smart-imaging-access"] : [],
        associated_endpoints: combined
          ? []
          : [
              {
                url: I,
                capabilities: ["smart-imaging-access"],
                patient_reference_base: C,
              },
            ],
      };
      discovery = {
        clinical: clinicalDoc,
        imaging: {
          ...clinicalDoc,
          capabilities: ["smart-imaging-access"],
          associated_endpoints: [
            { url: C, capabilities: [], patient_reference_base: C },
          ],
        },
      };
    }
    cfg = {
      ...seeded,
      appKey,
      issuer: AS,
      clinical: C,
      imaging: I,
      archive: dicom ? archive : "",
      hapi,
      publicKeys,
      privateKey,
      discovery,
      inspectorId: "imaging",
    };
    const doc = await (await ok(C + "/.well-known/smart-configuration")).json();
    const targets = discoverImaging(C, doc);
    const target = targets[0].imaging;
    assert.equal(target, I);
    assert.equal(
      (await (await ok(I + "/.well-known/smart-configuration")).json()).issuer,
      AS,
    );
    let wado = "",
      count = 0;
    for (const id of backend
      ? ["sam-example"]
      : ["sam-example", "robin-example"]) {
      const grant = await login(C, doc, id, cfg, auth);
      const headers = { Authorization: "Bearer " + grant.access_token };
      if (backend)
        assert.equal(
          (await fetch(C + "/Patient/" + id, { headers })).status,
          403,
        );
      else {
        const record = await (
          await ok(C + "/Patient/" + id, { headers })
        ).json();
        assert.equal(record.id, id);
      }
      const ref = authorizedSearches(
        targets,
        grant,
        backend ? { patient: id } : undefined,
      )[0].patient;
      assert.equal(ref, C === I ? id : C + "/Patient/" + id);
      const search = (patient: string): string =>
        target +
        "/ImagingStudy?" +
        new URLSearchParams({ patient, _include: "ImagingStudy:endpoint" });
      const bundle = await (await ok(search(ref), { headers })).json();
      const matches = (bundle.entry || []).filter(
        (e: any) => e.resource.resourceType === "ImagingStudy",
      );
      if (id === "robin-example") {
        assert.equal(matches.length, 0);
        assert.equal((await fetch(wado, { headers })).status, 403);
        continue;
      }
      assert.equal(
        (await fetch(search(ref.replace(id, "robin-example")), { headers }))
          .status,
        403,
      );
      count = matches.length;
      assert.ok(count > 0);
      const entry = matches[0].resource;
      const link = entry.endpoint[0].reference;
      const ep = bundle.entry.find(
        (e: any) =>
          e.fullUrl === link ||
          e.resource.resourceType + "/" + e.resource.id === link,
      );
      assert.ok(ep, "Missing included Endpoint");
      const uid = entry.identifier
        .find((x: any) => x.system === "urn:dicom:uid")
        .value.replace(/^urn:oid:/, "");
      if (dicom || imaging) assert.equal(uid, seeded.study);
      wado = ep.resource.address + "/studies/" + uid;
      assert.equal(new URL(wado).origin, new URL(I).origin);
      const result = await ok(wado, {
        headers: {
          ...headers,
          Accept:
            'multipart/related; type="application/dicom"; transfer-syntax=1.2.840.10008.1.2.1',
        },
      });
      const files = multipart(
        new Uint8Array(await result.arrayBuffer()),
        result.headers.get("content-type")!,
      );
      assert.ok(files.length);
      received = files.length;
      assert.equal(received, entry.numberOfInstances);
      for (const file of files)
        assert.equal(parseDicom(file.bytes).string("x0020000d"), uid);
    }
    results.push({
      mask,
      combined,
      count,
      files: received,
      ms: Math.round(performance.now() - startTime),
    });
    console.log(
      "PASS",
      mask,
      combined ? "unified" : "split",
      auth ? "issuer" : "-",
      clinical ? "clinical" : "-",
      imaging ? "imaging" : "-",
      dicom ? "Orthanc" : "-",
      count,
      "studies",
    );
  } finally {
    await peer.stop(true);
  }
}
try {
  const seeded = await seed();
  for (const mask of [0, 8, 2, 4, 1, 3, 5, 6, 7, 9, 10, 11, 12, 13, 14, 15]) {
    try {
      await run(mask, seeded);
    } catch (e) {
      console.error("FAIL", mask, (e as Error).message.slice(0, 400));
      process.exitCode = 1;
    }
  }
  for (const mask of [6, 7, 14, 15]) await run(mask, seeded, true);
  assert.equal(results.length, 20);
  await Bun.write(
    (kc ? "keycloak" : "issuer") + (signed ? "-" + mode : "") + "-results.json",
    JSON.stringify({ at: new Date().toISOString(), results }, null, 2),
  );
} finally {
  await reference.stop();
}
