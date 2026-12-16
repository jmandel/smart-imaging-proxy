import { discoverImaging, authorizedSearches } from "../ui/viewer-patient";
// A local smoke test using the same public interfaces as an independent app.
import { parseArgs } from "node:util";
import { createHash, randomBytes } from "node:crypto";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

const usage =
  "bun run probe --base http://127.0.0.1:4210/s/demo --mode patient|backend [--patient sam-example] [--independentPatient ris-987]";
const random = () => randomBytes(32).toString("base64url");
class Problem extends Error {}
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Problem(message);
}

let step = "arguments";
async function probe() {
  const { values } = parseArgs({
    args: Bun.argv.slice(2),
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
  check(mode === "patient" || mode === "backend", usage);
  const u = new URL(values.base!);
  check(
    ((["127.0.0.1", "[::1]"].includes(u.hostname) && u.protocol === "http:") ||
      u.origin === "https://smart-imaging-reference.exe.xyz") &&
      !u.username &&
      !u.password &&
      !u.hash &&
      !u.search &&
      /^\/s\/[\w-]+\/?$/.test(u.pathname),
    "Use the hosted or loopback URL of a reference sandbox, e.g. http://127.0.0.1:4210/s/demo.",
  );
  const base = u.href.replace(/\/$/, "");
  async function request(url: string, init: RequestInit = {}, expected = 200) {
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
  }
  step = "sandbox";
  const info = await (await request(base + "/info")).json();
  check(
    info.base === base &&
      ["complete", "external-imaging"].includes(info.mode) &&
      info.clinicalBase === base + "/fhir",
    "Choose a reference sandbox with a local authorization server.",
  );
  const patient = values.patient ?? info.patient;
  check(
    patient === info.patient || (mode === "patient" && patient === info.empty),
    "Select a sample ID listed in /info. Backend access is restricted to the account with studies.",
  );
  step = "discovery";
  const meta = await (
    await request(info.clinicalBase + "/.well-known/smart-configuration")
  ).json();
  const targets = discoverImaging(info.clinicalBase, meta);
  check(
    targets.every(
      ({ imaging }) =>
        [
          base + "/fhir",
          base + "/imaging/fhir",
          base + "/ris/imaging/fhir",
        ].includes(imaging) ||
        (info.mode === "external-imaging" &&
          imaging === info.imagingBase &&
          imaging.startsWith(u.origin + "/s/") &&
          /^\/s\/[\w-]+\/(ris\/)?imaging\/fhir$/.test(
            imaging.slice(u.origin.length),
          )),
    ) &&
      meta.token_endpoint === base + "/token" &&
      meta.registration_endpoint === base + "/register" &&
      meta.authorization_endpoint === base + "/authorize",
    "Expected the reference SMART Imaging reference endpoints.",
  );
  const redirect_uri = u.origin + "/probe-callback";
  const kid = random();
  const pair = mode === "backend" ? await generateKeyPair("ES256") : null;
  const registration = pair
    ? {
        grant_types: ["client_credentials"],
        token_endpoint_auth_method: "private_key_jwt",
        jwks: {
          keys: [
            {
              ...(await exportJWK(pair.publicKey)),
              kid,
              alg: "ES256",
              use: "sig",
            },
          ],
        },
      }
    : {
        grant_types: ["authorization_code"],
        token_endpoint_auth_method: "none",
        redirect_uris: [redirect_uri],
      };
  step = "registration";
  const { client_id } = await (
    await request(
      meta.registration_endpoint,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...registration,
          client_name: "Local imaging probe",
        }),
      },
      201,
    )
  ).json();
  check(client_id, "Registration did not return a client ID.");
  const params = new URLSearchParams({ client_id });
  if (pair) {
    step = "sign assertion";
    const jwt = await new SignJWT({})
      .setProtectedHeader({ alg: "ES256", kid, typ: "JWT" })
      .setIssuer(client_id)
      .setSubject(client_id)
      .setAudience(meta.token_endpoint)
      .setIssuedAt()
      .setExpirationTime("2m")
      .setJti(random())
      .sign(pair.privateKey);
    params.set("grant_type", "client_credentials");
    params.set("scope", "system/ImagingStudy.rs");
    params.set(
      "client_assertion_type",
      "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
    );
    params.set("client_assertion", jwt);
  } else {
    step = "sample account";
    const verifier = random(),
      state = random();
    const query = new URLSearchParams({
      client_id,
      redirect_uri,
      response_type: "code",
      state,
      aud: info.clinicalBase,
      scope: "launch/patient patient/ImagingStudy.rs",
      code_challenge_method: "S256",
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    });
    const html = await (
      await request(meta.authorization_endpoint + "?" + query)
    ).text();
    const handle = html.match(/name="request" value="([\w-]+)"/)?.[1];
    check(
      handle &&
        html.includes('action="' + meta.authorization_endpoint + '"') &&
        html.includes('data-patient="' + patient + '"') &&
        html.includes("SMART IMAGING · TEST DATA"),
      "Expected the reference sample-account picker. No credentials were submitted.",
    );
    const selection = await request(
      meta.authorization_endpoint,
      {
        method: "POST",
        body: new URLSearchParams({ request: handle, patient }),
      },
      303,
    );
    const callback = new URL(selection.headers.get("location")!);
    const code = callback.searchParams.get("code");
    check(
      callback.origin + callback.pathname === redirect_uri &&
        callback.searchParams.get("state") === state &&
        code,
      "Invalid authorization callback.",
    );
    params.set("grant_type", "authorization_code");
    params.set("code", code);
    params.set("code_verifier", verifier);
    params.set("redirect_uri", redirect_uri);
  }
  step = "token";
  const grant = await (
    await request(meta.token_endpoint, { method: "POST", body: params })
  ).json();
  check(
    grant.access_token && (pair || grant.patient === patient),
    "Missing token or unexpected patient.",
  );
  step = "patient binding";
  const searches = authorizedSearches(
    targets,
    grant,
    pair
      ? {
          patient,
          independentPatient:
            values.independentPatient ?? info.independentPatient,
        }
      : undefined,
  );
  const authorization = "Bearer " + grant.access_token;
  const endpoints = [];
  for (const binding of searches) endpoints.push(await probeTarget(binding));
  return {
    ...endpoints[0],
    studies: endpoints.reduce((n, e) => n + e.studies, 0),
    endpoints,
  };
  async function probeTarget(binding: { imaging: string; patient: string }) {
    const { imaging } = binding;
    step = "study search";
    const query = new URLSearchParams({
      patient: binding.patient,
      _include: "ImagingStudy:endpoint",
    });
    const bundle = await (
      await request(imaging + "/ImagingStudy?" + query, {
        headers: { authorization },
      })
    ).json();
    check(
      bundle.resourceType === "Bundle",
      "Expected an ImagingStudy search Bundle.",
    );
    const entries = bundle.entry ?? [];
    const studies = entries.filter(
      (e: any) => e.resource?.resourceType === "ImagingStudy",
    );
    const result = {
      ok: true,
      mode,
      imaging,
      patient: binding.patient,
      studies: studies.length,
    };
    if (patient === info.empty) {
      check(studies.length === 0, "Expected no studies for the empty account.");
      return { ...result, empty: true };
    }
    check(studies.length, "Expected at least one released study.");
    step = "resolve Endpoint";
    const study = studies[0].resource;
    const endpoint = entries.find(
      (e: any) => e.fullUrl === study.endpoint?.[0]?.reference,
    )?.resource;
    const wado = imaging.replace(/\/(imaging\/)?fhir$/, "") + "/wado/";
    check(
      endpoint?.connectionType?.code === "dicom-wado-rs" &&
        typeof endpoint.address === "string" &&
        endpoint.address.startsWith(wado) &&
        /^\d{10}\.[A-Za-z0-9_-]{43}$/.test(endpoint.address.slice(wado.length)),
      "Expected a same-origin WADO-RS Endpoint with a signed study context.",
    );
    const uid = study.identifier
      .find((i: any) => i.system === "urn:dicom:uid")
      ?.value.replace(/^urn:oid:/, "");
    const first = study.series?.[0];
    check(
      uid && first?.uid && first.instance?.[0]?.uid,
      "Missing study, series or instance UID.",
    );
    async function download(label: string, path: string, expected: number) {
      step = "retrieve " + label;
      const response = await request(endpoint.address + path, {
        headers: {
          authorization,
          Accept: 'multipart/related; type="application/dicom"',
        },
      });
      const boundary = response.headers
        .get("content-type")
        ?.match(/boundary="?([^";\s]+)/i)?.[1];
      check(boundary, "Missing multipart boundary.");
      const bytes = Buffer.from(await response.arrayBuffer());
      const delimiter = Buffer.from("--" + boundary);
      let count = 0,
        offset = 0;
      while (
        bytes.subarray(offset, offset + delimiter.length).equals(delimiter)
      ) {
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
    const studyPath = "/studies/" + uid;
    const seriesPath = studyPath + "/series/" + first.uid;
    return {
      ...result,
      study: await download("study", studyPath, study.numberOfInstances),
      series: await download("series", seriesPath, first.numberOfInstances),
      instance: await download(
        "instance",
        seriesPath + "/instances/" + first.instance[0].uid,
        1,
      ),
    };
  }
}
try {
  console.log(JSON.stringify(await probe()));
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
