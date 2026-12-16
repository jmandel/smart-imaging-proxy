/**
 * SMART Imaging Access · HTTP walkthrough for the reference sandbox
 *
 * Read this file as API documentation. No execution is required. Start at
 * run(), then follow the numbered steps in order. Each shows the wire format
 * and which response values the next request needs. CLI helpers come last.
 *
 *   patient       registration → PKCE + sample account → token → search → images
 *   confidential  same flow with a signed client assertion at the token step
 *   backend       registration → signed client credentials → search → images
 *
 * Optional run with Node 22+ or Bun, using synthetic data only
 *   node imaging-check.mjs --base https://imaging.argo.run/s/demo --mode patient
 *
 * This example creates a temporary client and attempts to delete it on exit.
 * Sandbox-only operations include /info, the synthetic account picker and
 * /registration cleanup. Read /guides/client.txt for external issuer behavior,
 * clinical reports and scope choices. Read /guides/setups.txt for operator APIs.
 */
import { parseArgs } from "node:util";
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign,
} from "node:crypto";

async function run(options) {
  const { mode } = options;
  const base = checkedBase(options.base);
  const request = referenceHTTP(base);
  const { info, smart, targets } = await discover(request, base);
  const patient = options.patient ?? info.patient;
  check(
    patient === info.patient ||
      patient === info.artPatient ||
      (mode !== "backend" && patient === info.empty),
    "Choose a sample patient listed in /info for this grant.",
  );
  const client = await register(
    request,
    smart,
    mode,
    new URL(base).origin + "/probe-callback",
  );
  try {
    const form =
      mode === "backend"
        ? new URLSearchParams({
            grant_type: "client_credentials",
            scope: "system/ImagingStudy.rs",
          })
        : await authorize(request, smart, info, client, patient);
    const grant = await exchange(request, smart, client, form);
    check(
      mode === "backend" || grant.patient === patient,
      "Unexpected launch patient.",
    );
    const endpoints = [];
    for (const target of targets) {
      const subject = patientFor(target, grant, info, options);
      if (!subject) continue;
      const result = await search(
        request,
        target.url,
        subject,
        grant.access_token,
      );
      const summary = {
        ok: true,
        mode,
        imaging: target.url,
        patient: subject,
        studies: result.length,
      };
      if (patient === info.empty) {
        check(result.length === 0, "Expected an empty search.");
        endpoints.push({ ...summary, empty: true });
        continue;
      }
      check(result.length > 0, "Expected at least one released study.");
      const images = await retrieve(request, result[0], grant.access_token);
      endpoints.push({ ...summary, ...images });
    }
    check(endpoints.length, "No authorized imaging search endpoint.");
    return {
      ...endpoints[0],
      studies: endpoints.reduce((n, e) => n + e.studies, 0),
      endpoints,
    };
  } finally {
    await cleanup(request, base, client.debug_key);
  }
}

// 1. Find the clinical FHIR base, then discover SMART and imaging endpoints.
// GET {base}/info → {clinicalBase, patient, empty?, artPatient?, independentPatient?}
// GET {clinicalBase}/.well-known/smart-configuration → SMART metadata
// A clinical service can support imaging directly or list several services.
async function discover(request, base) {
  step = "sandbox";
  const info = await (await request(base + "/info")).json();
  check(
    info.base === base &&
      ["complete", "external-imaging"].includes(info.mode) &&
      info.clinicalBase === base + "/fhir",
    "Choose a sandbox with the reference clinical service and issuer.",
  );
  step = "discovery";
  const smart = await (
    await request(info.clinicalBase + "/.well-known/smart-configuration")
  ).json();
  const targets = [
    { ...smart, url: info.clinicalBase },
    ...(smart.associated_endpoints ?? []),
  ].filter((e) => e.capabilities?.includes("smart-imaging-access"));
  check(targets.length, "Missing smart-imaging-access capability.");
  check(
    smart.authorization_endpoint === base + "/authorize" &&
      smart.token_endpoint === base + "/token" &&
      smart.registration_endpoint === base + "/register",
    "Expected the reference issuer.",
  );
  for (const t of targets)
    check(
      [info.clinicalBase, info.imagingBase, info.secondaryBase].includes(t.url),
      "Unexpected imaging endpoint.",
    );
  return { info, smart, targets };
}

// 2. POST registration_endpoint with JSON → 201 {client_id, debug_key, private_url}
// Only signed modes send a public JWKS. The private key stays in this process.
async function register(request, smart, mode, redirect_uri) {
  step = "registration";
  const backend = mode === "backend";
  const pair =
    mode === "patient"
      ? null
      : generateKeyPairSync("ec", { namedCurve: "P-256" });
  const kid = random();
  const metadata = {
    client_name: "SMART Imaging example",
    grant_types: [backend ? "client_credentials" : "authorization_code"],
    token_endpoint_auth_method: pair ? "private_key_jwt" : "none",
  };
  if (!backend) metadata.redirect_uris = [redirect_uri];
  if (pair)
    metadata.jwks = {
      keys: [
        {
          ...pair.publicKey.export({ format: "jwk" }),
          kid,
          alg: "ES256",
          use: "sig",
        },
      ],
    };
  const response = await request(
    smart.registration_endpoint,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(metadata),
    },
    201,
  );
  const { client_id, debug_key } = await response.json();
  check(client_id, "Registration did not return a client ID.");
  return {
    client_id,
    debug_key,
    redirect_uri,
    kid,
    privateKey: pair?.privateKey,
  };
}

// 3. User grants only. GET authorization_endpoint with a fresh PKCE challenge.
// The reference issuer offers synthetic accounts via JSON. In a real app the
// browser handles login and returns to redirect_uri with code and state.
async function authorize(request, smart, info, client, patient) {
  const { clinicalBase, sampleAuthorization } = info;
  step = "sample account";
  const { client_id, redirect_uri } = client;
  const state = random(),
    code_verifier = random();
  const query = new URLSearchParams({
    response_type: "code",
    client_id,
    redirect_uri,
    state,
    aud: clinicalBase,
    scope: "launch/patient patient/ImagingStudy.rs",
    code_challenge_method: "S256",
    code_challenge: createHash("sha256")
      .update(code_verifier)
      .digest("base64url"),
  });
  const url = smart.authorization_endpoint;
  check(
    !sampleAuthorization || sampleAuthorization === url,
    "The sandbox and discovery disagree on the sample authorization URL.",
  );
  const picker = await request(url + "?" + query, {
    headers: { Accept: sampleAuthorization ? "application/json" : "text/html" },
  });
  // 200 {request, accounts, expires_in}. Select one ID using the one-time handle.
  const options = sampleAuthorization
    ? await picker.json()
    : await legacyPicker(picker, url);
  check(
    options.request && options.accounts.includes(patient),
    "Account unavailable for this request.",
  );
  const selection = await request(
    url,
    {
      method: "POST",
      body: new URLSearchParams({ request: options.request, patient }),
    },
    303,
  );
  // Inspect the 303 Location locally. This sample has no callback listener.
  const callback = new URL(selection.headers.get("location"));
  const code = callback.searchParams.get("code");
  check(
    callback.origin + callback.pathname === redirect_uri &&
      callback.searchParams.get("state") === state &&
      !callback.searchParams.has("error") &&
      code,
    "Invalid or declined authorization callback.",
  );
  return new URLSearchParams({
    grant_type: "authorization_code",
    code,
    code_verifier,
    redirect_uri,
  });
}

// 4. POST token_endpoint as form data → 200 {access_token, scope, expires_in,
// patient?, authorization_details?}. Both signed modes add a fresh assertion.
// The assertion audience is the exact token URL. The authorization request
// above uses the clinical FHIR base as its audience.
async function exchange(request, smart, client, form) {
  const { client_id, kid, privateKey } = client;
  form.set("client_id", client_id);
  if (privateKey) {
    step = "sign assertion";
    const now = Math.floor(Date.now() / 1000);
    const header = { alg: "ES256", typ: "JWT", kid };
    const claims = {
      iss: client_id,
      sub: client_id,
      aud: smart.token_endpoint,
      iat: now,
      exp: now + 120,
      jti: random(),
    };
    const encode = (obj) =>
      Buffer.from(JSON.stringify(obj)).toString("base64url");
    const input = encode(header) + "." + encode(claims);
    const signature = sign("sha256", Buffer.from(input), {
      key: privateKey,
      dsaEncoding: "ieee-p1363",
    });
    form.set(
      "client_assertion_type",
      "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
    );
    form.set("client_assertion", input + "." + signature.toString("base64url"));
  }
  step = "token";
  const grant = await (
    await request(smart.token_endpoint, { method: "POST", body: form })
  ).json();
  check(grant.access_token, "Token response did not include an access token.");
  return grant;
}

// 5. Choose the patient reference independently for each imaging endpoint.
// In /s/demo this is the absolute clinical Patient URL. In /s/unified it
// is a logical ID. In /s/mixed the second service uses its own patient ID.
function patientFor(target, grant, info, options) {
  step = "patient binding";
  const imaging = target.url;
  const anchor = target.patient_reference_base ?? imaging;
  const prefix = anchor + "/Patient/";
  const valid = (id) =>
    typeof id === "string" &&
    /^[A-Za-z0-9.-]{1,64}$/.test(id) &&
    id !== "." &&
    id !== "..";
  if (options.mode === "backend") {
    if (!grant.scope?.split(/\s+/).includes("system/ImagingStudy.rs")) return;
    // Service grants have no launch patient. Use the operator's approved IDs.
    const independent = imaging !== info.clinicalBase && anchor === imaging;
    const id = independent
      ? (options.independentPatient ?? info.independentPatient)
      : (options.patient ?? info.patient);
    check(valid(id), "Supply the approved patient ID for this server.");
    return anchor === imaging ? id : prefix + id;
  }
  const bindings = (grant.authorization_details ?? []).filter(
    (d) => d.type === "smart_on_fhir" && d.locations?.includes(imaging),
  );
  check(bindings.length <= 1, "Conflicting patient bindings.");
  const local =
    imaging === info.clinicalBase && !grant.authorization_details?.length;
  if (!bindings.length && !local) return;
  const binding = bindings[0] ?? grant;
  const scope = binding.scope ?? grant.scope;
  if (!scope?.split(/\s+/).includes("patient/ImagingStudy.rs")) return;
  const subject = binding.patient;
  check(
    (subject?.startsWith(prefix) && valid(subject.slice(prefix.length))) ||
      (anchor === imaging && valid(subject)),
    "Patient binding does not match the advertised namespace.",
  );
  return subject;
}

// 6. GET {imaging}/ImagingStudy?patient=...&_include=ImagingStudy:endpoint
// → 200 searchset Bundle. Resolve each study's endpoint reference on its own
// page before following the next link. Only matches count toward the total.
async function search(request, imaging, patient, token) {
  step = "study search";
  const query = new URLSearchParams({
    patient,
    _include: "ImagingStudy:endpoint",
  });
  let url = imaging + "/ImagingStudy?" + query;
  const results = [],
    seen = new Set();
  while (url) {
    check(!seen.has(url) && seen.size < 100, "Invalid pagination sequence.");
    seen.add(url);
    const response = await request(url, {
      headers: { Authorization: "Bearer " + token },
    });
    const bundle = await response.json();
    check(
      bundle.resourceType === "Bundle",
      "Expected an ImagingStudy search Bundle.",
    );
    const entries = bundle.entry ?? [];
    for (const { resource: study } of entries) {
      if (study?.resourceType !== "ImagingStudy") continue;
      const reference = study.endpoint?.[0]?.reference;
      const endpoint = entries.find(
        (e) => reference && e.fullUrl === reference,
      )?.resource;
      check(
        endpoint?.connectionType?.code === "dicom-wado-rs" && endpoint.address,
        "Missing WADO-RS Endpoint.",
      );
      results.push({ study, address: endpoint.address });
    }
    url = bundle.link?.find((link) => link.relation === "next")?.url;
  }
  return results;
}

// 7. GET study, series and instance. Keep the full Endpoint.address prefix
// opaque. Use the DICOM Study Instance UID from identifier, not the FHIR id.
// Each response is a multipart body with one Part 10 file per instance.
async function retrieve(request, { study, address }, token) {
  step = "resolve Endpoint";
  const uid = study.identifier
    .find((i) => i.system === "urn:dicom:uid")
    ?.value.replace(/^urn:oid:/, "");
  const first = study.series?.[0];
  check(
    uid && first?.uid && first.instance?.[0]?.uid,
    "Missing study, series or instance UID.",
  );
  const studyPath = "/studies/" + uid;
  const seriesPath = studyPath + "/series/" + first.uid;
  const instancePath = seriesPath + "/instances/" + first.instance[0].uid;
  async function download(label, path, expected) {
    step = "retrieve " + label;
    const response = await request(address + path, {
      headers: {
        Authorization: "Bearer " + token,
        Accept: 'multipart/related; type="application/dicom"',
      },
    });
    return countFiles(response, expected);
  }
  return {
    study: await download("study", studyPath, study.numberOfInstances),
    series: await download("series", seriesPath, first.numberOfInstances),
    instance: await download("instance", instancePath, 1),
  };
}

// 8. Sandbox only. DELETE {base}/registration uses the developer key issued
// for this temporary client. The access token is for FHIR and DICOMweb.
async function cleanup(request, base, key) {
  if (!key) return;
  try {
    await request(base + "/registration", {
      method: "DELETE",
      headers: { Authorization: "Bearer " + key },
    });
  } catch {
    console.error("Could not remove the temporary test registration.");
  }
}

// Helpers for the reference sandbox and command line.
const usage =
  "node imaging-check.mjs --base http://127.0.0.1:4210/s/demo --mode patient|confidential|backend [--patient sam-example] [--independentPatient ris-987]";
const random = () => randomBytes(32).toString("base64url");
class Problem extends Error {}
function check(condition, message) {
  if (!condition) throw new Problem(message);
}

let step = "arguments";
async function main() {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      base: { type: "string", default: "http://127.0.0.1:4210/s/demo" },
      mode: { type: "string", default: "patient" },
      patient: { type: "string" },
      independentPatient: { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (values.help) return { usage };
  const mode = values.mode;
  check(
    mode === "patient" || mode === "confidential" || mode === "backend",
    usage,
  );
  return run(values);
}
function checkedBase(base) {
  const u = new URL(base);
  check(
    ((["127.0.0.1", "[::1]"].includes(u.hostname) && u.protocol === "http:") ||
      u.origin === "https://imaging.argo.run" ||
      u.origin === "https://smart-imaging-reference.exe.xyz") &&
      !u.username &&
      !u.password &&
      !u.hash &&
      !u.search &&
      /^\/s\/[\w-]+\/?$/.test(u.pathname),
    "Use the hosted or loopback URL of a reference sandbox, e.g. http://127.0.0.1:4210/s/demo.",
  );
  return u.href.replace(/\/$/, "");
}
function referenceHTTP(base) {
  const u = new URL(base);
  return async function request(url, init = {}, expected = 200) {
    const target = new URL(url);
    check(
      target.origin === u.origin &&
        target.pathname.startsWith("/s/") &&
        !target.username &&
        !target.password,
      "Refusing to leave this reference sandbox.",
    );
    const res = await fetch(target, {
      ...init,
      redirect: "manual",
      signal: AbortSignal.timeout(15000),
    });
    check(
      res.status === expected,
      `HTTP ${res.status}. ${res.status === 403 ? "Check the selected patient's permissions." : res.status === 404 ? "Check the sandbox URL and availability." : "Check the configuration for this step."}`,
    );
    return res;
  };
}
async function legacyPicker(response, url) {
  // The earlier reference release served only the HTML test account picker.
  const html = await response.text();
  check(
    html.includes('action="' + url + '"'),
    "Expected the reference account picker.",
  );
  return {
    request: html.match(/name="request" value="([\w-]+)"/)?.[1],
    accounts: Array.from(
      html.matchAll(/data-patient="([\w.-]+)"/g),
      (m) => m[1],
    ),
  };
}

// A lightweight check of the sandbox’s multipart framing and DICM markers.
async function countFiles(response, expected) {
  const boundary = response.headers
    .get("content-type")
    ?.match(/boundary="?([^";\s]+)/i)?.[1];
  check(boundary, "Missing multipart boundary.");
  const bytes = Buffer.from(await response.arrayBuffer());
  const delimiter = Buffer.from("--" + boundary);
  let count = 0,
    offset = 0;
  while (bytes.subarray(offset, offset + delimiter.length).equals(delimiter)) {
    offset += delimiter.length;
    if (bytes.toString("ascii", offset, offset + 2) === "--") break;
    const start = bytes.indexOf("\r\n\r\n", offset);
    check(
      start > offset &&
        /content-type: application\/dicom/i.test(
          bytes.toString("ascii", offset, start),
        ) &&
        bytes.toString("ascii", start + 132, start + 136) === "DICM",
      "Expected DICOM Part 10 files.",
    );
    offset = bytes.indexOf(delimiter, start + 136);
    check(offset > start, "Missing closing boundary.");
    count++;
  }
  check(
    count === expected && count > 0,
    "DICOM part count differs from the reference inventory.",
  );
  return { instances: count, bytes: bytes.byteLength };
}

try {
  console.log(JSON.stringify(await main()));
} catch (e) {
  console.log(
    JSON.stringify({
      ok: false,
      step,
      error:
        e instanceof Problem
          ? e.message
          : step === "arguments"
            ? usage
            : "Check the local server and response format for this step.",
    }),
  );
  process.exitCode = 1;
}
