import { test, expect, afterEach } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { start } from "../src/server";
import { mockArchive } from "./mock-archive";

const servers: ReturnType<typeof start>[] = [];
const previous = process.env.TRUSTED_ORIGINS;
function local() {
  const server = start(0, ":memory:");
  servers.push(server);
  return server.url.origin;
}
afterEach(async () => {
  if (previous === undefined) delete process.env.TRUSTED_ORIGINS;
  else process.env.TRUSTED_ORIGINS = previous;
  for (const server of servers.splice(0)) await server.stop();
});

function send(
  url: string,
  body?: object,
  key?: string,
  method = body ? "POST" : "GET",
) {
  const headers = new Headers();
  if (key) headers.set("authorization", "Bearer " + key);
  if (body) headers.set("content-type", "application/json");
  return fetch(url, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    redirect: "manual",
  });
}
async function json(res: Promise<Response>, status = 200) {
  const response = await res;
  expect(response.status).toBe(status);
  return response.json();
}
function create(origin: string, settings: object) {
  return json(send(origin + "/api/sandboxes", settings), 201);
}
async function login(
  base: string,
  patient = "sam-example",
  clinicalBase = base + "/fhir",
  extraScope = "",
) {
  const redirect_uri = new URL("/viewer", base).href;
  const { client_id, debug_key } = await json(
    send(base + "/register", {
      client_name: "Test app",
      grant_types: ["authorization_code"],
      token_endpoint_auth_method: "none",
      redirect_uris: [redirect_uri],
    }),
    201,
  );
  const code_verifier = randomBytes(32).toString("base64url");
  const params = new URLSearchParams({
    redirect_uri,
    client_id,
    aud: clinicalBase,
    state: "sample",
    response_type: "code",
    scope: (
      "openid fhirUser launch/patient patient/ImagingStudy.rs " + extraScope
    ).trim(),
    code_challenge: createHash("sha256")
      .update(code_verifier)
      .digest("base64url"),
    code_challenge_method: "S256",
  });
  const page = await (await send(base + "/authorize?" + params)).text();
  const request = page.match(/name="request" value="([^"]+)"/)![1];
  const auth = await fetch(base + "/authorize", {
    method: "POST",
    body: new URLSearchParams({ request, patient }),
    redirect: "manual",
  });
  expect(auth.status).toBe(303);
  const code = new URL(auth.headers.get("location")!).searchParams.get("code")!;
  const grant = await json(
    fetch(base + "/token", {
      method: "POST",
      body: new URLSearchParams({
        client_id,
        redirect_uri,
        code,
        code_verifier,
        grant_type: "authorization_code",
      }),
    }),
  );
  expect(grant.access_token).toBeTruthy();
  return { token: grant.access_token, debug_key, client_id };
}
function search(imaging: string, patient: string, token: string) {
  return send(
    imaging +
      "/ImagingStudy?" +
      new URLSearchParams({ patient, _include: "ImagingStudy:endpoint" }),
    undefined,
    token,
  );
}
async function retrieve(bundle: any, token: string, expected = 1) {
  expect(bundle.total).toBe(expected);
  const [study, endpoint] = bundle.entry.map((item: any) => item.resource);
  const uid = study.identifier
    .find((i: any) => i.system === "urn:dicom:uid")
    .value.slice(8);
  const path = endpoint.address + "/studies/" + uid;
  const res = await send(path, undefined, token);
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toContain("multipart/related");
  expect(Buffer.from(await res.arrayBuffer()).includes("DICM")).toBe(true);
  return path;
}

test("archive adapter limits study release and isolates upstream credentials", async () => {
  const origin = local();
  const credential = "archive-private-bearer";
  const archive = mockArchive(credential);
  try {
    const settings = {
      mode: "archive",
      archiveBase: archive.base,
      credential,
      study: archive.study,
    };
    process.env.TRUSTED_ORIGINS = "";
    expect((await send(origin + "/api/sandboxes", settings)).status).toBe(400);
    process.env.TRUSTED_ORIGINS = new URL(archive.base).origin;
    const { base } = await create(origin, settings);
    const info = await (await send(base + "/info")).text();
    expect(info).not.toContain(credential);
    expect(info).not.toContain(archive.base);
    const { token } = await login(base);
    const patient = base + "/fhir/Patient/sam-example";
    const imaging = base + "/imaging/fhir";
    expect((await search(imaging, patient, "bad")).status).toBe(401);
    expect(archive.requests).toHaveLength(0);
    const bundle = await json(search(imaging, patient, token));
    expect(bundle.entry[0].resource.description).toBe("Archive CT");
    const path = await retrieve(bundle, token);
    expect(path).toEndWith("/studies/" + archive.study);
    expect(archive.requests.length).toBeGreaterThan(1);
    for (const r of archive.requests)
      expect(r.headers.get("authorization")).toBe("Bearer " + credential);
    const count = archive.requests.length;
    expect(
      (await send(path.replace(archive.study, "1.2.3"), undefined, token))
        .status,
    ).toBe(403);
    process.env.TRUSTED_ORIGINS = "";
    expect((await send(path, undefined, token)).ok).toBe(false);
    expect(archive.requests).toHaveLength(count);
  } finally {
    archive.stop();
  }
});

test("independent authorization and imaging servers exchange introspection credentials and enforce revocation", async () => {
  const originA = local(),
    originB = local();
  process.env.TRUSTED_ORIGINS = [originA, originB].join(",");
  const a = await create(originA, {
    mode: "external-imaging",
    imagingBase: originB + "/s/placeholder/imaging/fhir",
  });
  const b = await create(originB, {
    mode: "external-authorization",
    clinicalBase: a.base + "/fhir",
    issuer: a.base,
    authorizationUrl: a.base + "/authorize",
    tokenUrl: a.base + "/token",
    introspectionUrl: a.base + "/introspect",
    registration: a.base + "/register",
  });
  const adminB = originB + "/api/sandboxes/" + b.id;
  expect((await send(adminB, undefined, a.key)).status).toBe(403);
  const config = await json(send(adminB, undefined, b.key));
  expect(config.inspectionKeys.keys[0].d).toBeUndefined();
  expect(config.privateKey).toBeUndefined();
  expect(config.contextSecret).toBeUndefined();
  const imagingBase = b.base + "/imaging/fhir";
  await json(
    send(
      originA + "/api/sandboxes/" + a.id,
      { imagingBase, inspectionKeys: config.inspectionKeys },
      a.key,
      "PUT",
    ),
  );
  const clinical = await json(
    send(a.base + "/fhir/.well-known/smart-configuration"),
  );
  expect(clinical.associated_endpoints[0].url).toBe(imagingBase);
  const { token } = await login(a.base);
  const patient = a.base + "/fhir/Patient/sam-example";
  expect((await search(imagingBase, "sam-example", token)).status).toBe(403);
  const path = await retrieve(
    await json(search(imagingBase, patient, token)),
    token,
    5,
  );
  expect(path).toStartWith(b.base + "/wado/");
  expect(
    (
      await fetch(a.base + "/revoke", {
        method: "POST",
        body: new URLSearchParams({ token }),
      })
    ).ok,
  ).toBe(true);
  expect((await send(path, undefined, token)).status).toBe(401);
});

test("guardian can retrieve CT but cannot see or reuse the patient's signed XR address", async () => {
  const base = local() + "/s/mixed";
  const guardian = await login(base, "sam-guardian");
  const patient = await login(base);
  const ct = base + "/imaging/fhir";
  const ris = base + "/ris/imaging/fhir";
  await retrieve(
    await json(search(ct, base + "/fhir/Patient/sam-example", guardian.token)),
    guardian.token,
  );
  const path = await retrieve(
    await json(search(ris, "ris-987", patient.token)),
    patient.token,
    2,
  );
  expect((await json(search(ris, "ris-987", guardian.token))).total).toBe(0);
  expect((await send(path, undefined, guardian.token)).status).toBe(403);
});

test("diagnostics are isolated by sandbox and client and omit credentials, patient and signed paths", async () => {
  const origin = local(),
    base = origin + "/s/demo";
  const a = await login(base),
    b = await login(base);
  const endpoint = base + "/diagnostics";
  const path = await retrieve(
    await json(
      search(
        base + "/imaging/fhir",
        base + "/fhir/Patient/sam-example",
        a.token,
      ),
    ),
    a.token,
    5,
  );
  expect((await send(endpoint, undefined, a.token)).status).toBe(401);
  expect(
    (await send(origin + "/s/mixed/diagnostics", undefined, a.debug_key))
      .status,
  ).toBe(401);
  expect((await send(path, undefined, a.debug_key)).status).toBe(401);
  const first = await json(send(endpoint, undefined, a.debug_key));
  const second = await json(send(endpoint, undefined, b.debug_key));
  expect(first.client_id).toBe(a.client_id);
  expect(second.client_id).toBe(b.client_id);
  const paths = (log: any) => log.events.map((e: any) => e.path);
  expect(paths(first)).toContain("/imaging/fhir/ImagingStudy");
  expect(paths(first)).toContain("/wado/{id}/studies/{id}");
  expect(paths(second)).not.toContain("/imaging/fhir/ImagingStudy");
  for (const secret of [
    a.token,
    a.debug_key,
    "sam-example",
    path.split("/wado/")[1].split("/")[0],
    path.split("/studies/")[1],
  ])
    expect(JSON.stringify(first)).not.toContain(secret);
  await send(endpoint, undefined, a.debug_key, "DELETE");
  expect(
    (await json(send(endpoint, undefined, a.debug_key))).events,
  ).toHaveLength(0);
  expect((await json(send(endpoint, undefined, b.debug_key))).events).toEqual(
    second.events,
  );
});

test("independent EHR hosts the clinical patient and advertises the reference issuer", async () => {
  const origin = local();
  let base = "";
  const ehr = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      if (new URL(req.url).pathname === "/fhir/.well-known/smart-configuration")
        return fetch(base + "/.well-known/openid-configuration");
      return new Response(null, { status: 404 });
    },
  });
  try {
    const clinicalBase = ehr.url.origin + "/fhir";
    const created = await create(origin, {
      mode: "external-ehr",
      clinicalBase,
    });
    base = created.base;
    const configuration = await json(
      send(clinicalBase + "/.well-known/smart-configuration"),
    );
    expect(configuration.issuer).toBe(base);
    const target = configuration.associated_endpoints[0];
    expect(target.patient_reference_base).toBe(clinicalBase);
    const { token } = await login(base, "sam-example", clinicalBase);
    const patient = clinicalBase + "/Patient/sam-example";
    const bundle = await json(search(target.url, patient, token));
    expect(bundle.entry[0].resource.subject.reference).toBe(patient);
    await retrieve(bundle, token, 5);
    expect(
      (await search(target.url, base + "/fhir/Patient/sam-example", token))
        .status,
    ).toBe(403);
    expect(
      (await send(base + "/fhir/Patient/sam-example", undefined, token)).status,
    ).toBe(404);
  } finally {
    await ehr.stop(true);
  }
});
test("clinical reads require separate scopes and refer to the same patient and imaging study", async () => {
  const base = local() + "/s/demo";
  const patient = base + "/fhir/Patient/sam-example";
  const { token } = await login(
    base,
    "sam-guardian",
    base + "/fhir",
    "patient/Patient.r patient/RelatedPerson.r patient/DiagnosticReport.rs",
  );
  const guardian = await json(
    send(base + "/fhir/RelatedPerson/sam-guardian", undefined, token),
  );
  expect(guardian.active).toBe(true);
  expect(guardian.patient.reference).toBe("Patient/sam-example");
  expect((await json(send(patient, undefined, token))).id).toBe("sam-example");
  const report = (
    await json(
      send(
        base + "/fhir/DiagnosticReport?patient=sam-example",
        undefined,
        token,
      ),
    )
  ).entry[0].resource;
  const study = (await json(search(base + "/imaging/fhir", patient, token)))
    .entry[0].resource;
  expect(report.imagingStudy[0].identifier).toEqual(study.identifier[0]);
  const limited = await login(base);
  expect((await send(patient, undefined, limited.token)).status).toBe(403);
});

test("account-specific URLs lead to empty, allowed and denied results for all presets", async () => {
  const origin = local();
  for (const id of ["demo", "unified", "independent", "mixed"]) {
    const base = origin + "/s/" + id;
    const { search, emptySearch } = await json(send(base + "/info"));
    const { token } = await login(base);
    expect((await json(send(search, undefined, token))).total).toBe(
      id === "mixed" ? 3 : 5,
    );
    expect((await send(emptySearch, undefined, token)).status).toBe(403);
    const other = await login(base, "robin-example");
    expect((await json(send(emptySearch, undefined, other.token))).total).toBe(
      0,
    );
    expect((await send(search, undefined, other.token)).status).toBe(403);
  }
});
test("published participant files agree and are separate from protected sandbox studies", async () => {
  const origin = local();
  const docs = await (await send(origin + "/llms.txt")).text();
  const paths = [
    "/examples/instance.dcm",
    "/examples/metadata.json",
    "/examples/search.json",
  ];
  for (const path of paths) expect(docs).toContain(origin + path);
  const file = new Uint8Array(
    await (await send(origin + paths[0])).arrayBuffer(),
  );
  const parser = (await import("dicom-parser")).default;
  const data = parser.parseDicom(file);
  const [row] = await json(send(origin + paths[1]));
  for (const tag of [
    "0020000D",
    "0020000E",
    "00080018",
    "00080016",
    "00100020",
  ])
    expect(data.string("x" + tag.toLowerCase())).toBe(row[tag].Value[0]);
  const { entry } = await json(send(origin + paths[2]));
  const study = entry[0].resource;
  expect(study.endpoint[0].reference).toBe(entry[1].fullUrl);
  expect(study.identifier[0].value).toBe("urn:oid:" + row["0020000D"].Value[0]);
  expect(study.series[0].instance[0].uid).toBe(row["00080018"].Value[0]);
  const { studies } = await json(send(origin + "/s/demo/info"));
  expect(studies[0].uid).not.toBe(row["0020000D"].Value[0]);
});

test("reports in a complete sandbox reference all and only the caller's released studies", async () => {
  const origin = local();
  const { base } = await create(origin, { mode: "complete" });
  for (const [account, total] of [
    ["sam-example", 5],
    ["sam-guardian", 1],
  ] as const) {
    const { token } = await login(
      base,
      account,
      base + "/fhir",
      "patient/DiagnosticReport.rs",
    );
    const studies = await json(
      search(base + "/imaging/fhir", base + "/fhir/Patient/sam-example", token),
    );
    const reports = await json(
      send(
        base + "/fhir/DiagnosticReport?patient=sam-example",
        undefined,
        token,
      ),
    );
    expect(studies.total).toBe(total);
    expect(reports.total).toBe(total);
    for (const [i, item] of reports.entry.entries()) {
      expect(item.resource.imagingStudy[0].identifier).toEqual(
        studies.entry[2 * i].resource.identifier[0],
      );
      const accession = studies.entry[2 * i].resource.identifier[1];
      expect(item.resource.identifier[0]).toEqual(accession);
      expect(item.resource.effectiveDateTime).toBe(
        studies.entry[2 * i].resource.started,
      );
      const reportText = Buffer.from(
        item.resource.presentedForm[0].data,
        "base64",
      ).toString();
      expect(reportText).toContain(accession.value);
      expect(reportText).toContain(item.resource.conclusion);
      const match = await json(
        send(
          base +
            "/fhir/DiagnosticReport?" +
            new URLSearchParams({
              identifier: accession.system + "|" + accession.value,
            }),
          undefined,
          token,
        ),
      );
      expect(match.total).toBe(
        accession.value === "SYNSAM2024" && total > 1 ? 2 : 1,
      );
      expect(
        match.entry.some((e: any) => e.resource.id === item.resource.id),
      ).toBe(true);
      expect(await json(send(item.fullUrl, undefined, token))).toEqual(
        item.resource,
      );
    }
    if (total === 1)
      expect(
        (await send(base + "/fhir/DiagnosticReport/sample-2", undefined, token))
          .status,
      ).toBe(404);
  }
});

test("archive check is private, long tokens can be rotated or removed, and edits preserve client registrations", async () => {
  const origin = local(),
    secret = "test." + "a".repeat(1200),
    a = mockArchive(secret);
  try {
    process.env.TRUSTED_ORIGINS = new URL(a.base).origin;
    const { id, key, base } = await create(origin, {
      mode: "archive",
      archiveBase: a.base,
      study: a.study,
      archiveAuth: "bearer",
      credential: "Bearer " + secret,
    });
    const admin = origin + "/api/sandboxes/" + id,
      verify = admin + "/check-archive";
    expect((await send(verify, {})).status).toBe(403);
    expect(a.requests).toHaveLength(0);
    const counts = await json(send(verify, {}, key));
    expect(counts.instances).toBeGreaterThan(0);
    expect(a.requests.at(-1)?.headers.get("Authorization")).toBe(
      "Bearer " + secret,
    );
    const { token, debug_key } = await login(base);
    const imaging = base + "/imaging/fhir",
      patient = base + "/fhir/Patient/sam-example";
    const url = await retrieve(
      await json(search(imaging, patient, token)),
      token,
    );
    const rename = await json(
      send(
        admin,
        { name: "New name", archiveAuth: "bearer", credential: "" },
        key,
        "PUT",
      ),
    );
    expect(rename.hasCredential).toBe(true);
    expect(JSON.stringify(rename)).not.toContain(secret);
    expect((await send(url, undefined, token)).status).toBe(200);
    expect(
      (
        await send(
          admin,
          { archiveAuth: "bearer", archiveBase: a.base + "/other" },
          key,
          "PUT",
        )
      ).status,
    ).toBe(400);
    expect(
      (await json(send(admin, { archiveAuth: "none" }, key, "PUT")))
        .hasCredential,
    ).toBe(false);
    expect((await search(imaging, patient, token)).status).toBe(401);
    const history = await json(
      send(base + "/diagnostics", undefined, debug_key),
    );
    expect(history.events.length).toBeGreaterThan(0);
    const failed = await send(verify, {}, key);
    expect(failed.status).toBe(502);
    expect(await failed.text()).toContain("HTTP 401");
    expect(a.requests.at(-1)?.headers.has("authorization")).toBe(false);
    await json(
      send(admin, { archiveAuth: "bearer", credential: secret }, key, "PUT"),
    );
    expect((await send(verify, {}, key)).status).toBe(200);
  } finally {
    a.stop();
  }
});
test("external issuers advertise only configured app types", async () => {
  const origin = local(),
    issuer = origin + "/issuer";
  const body = {
    mode: "external-authorization",
    issuer,
    tokenUrl: issuer + "/token",
    introspectionUrl: issuer + "/introspect",
  };
  for (const userApps of ["public", "confidential", "both", "none"]) {
    const backend = userApps === "none";
    const { base } = await create(origin, {
      ...body,
      userApps,
      ...(backend
        ? { systemClient: "approved" }
        : { authorizationUrl: issuer + "/authorize" }),
    });
    const doc = await json(
      send(base + "/fhir/.well-known/smart-configuration"),
    );
    expect(doc.grant_types_supported).toEqual([
      backend ? "client_credentials" : "authorization_code",
    ]);
    expect(!!doc.authorization_endpoint).toBe(!backend);
    expect(doc.token_endpoint_auth_methods_supported.includes("none")).toBe(
      userApps === "public" || userApps === "both",
    );
    expect(
      doc.token_endpoint_auth_methods_supported.includes("private_key_jwt"),
    ).toBe(userApps !== "public");
    expect(doc.capabilities).not.toContain("sso-openid-connect");
  }
});

test("external patient setup defaults to one record and can opt in and out of an empty search", async () => {
  const origin = local();
  const clinicalBase = origin + "/ehr";
  const { base, id, key } = await create(origin, {
    mode: "external-ehr",
    clinicalBase,
    patient: "case-1",
  });
  const api = origin + "/api/sandboxes/" + id;
  const info = () => json(send(base + "/info"));
  const guide = () => send(base + "/llms.txt").then((r) => r.text());
  expect(await info()).not.toHaveProperty("empty");
  expect(await info()).not.toHaveProperty("emptySearch");
  expect(await guide()).not.toMatch(/robin-example|undefined|empty-result/);
  const one = await login(base, "case-1", clinicalBase);
  expect(
    (await json(send((await info()).search, undefined, one.token))).total,
  ).toBe(5);
  await json(send(api, { empty: "case-2" }, key, "PUT"));
  expect(await guide()).toContain("case-2");
  const two = await login(base, "case-2", clinicalBase);
  expect(
    (await json(send((await info()).emptySearch, undefined, two.token))).total,
  ).toBe(0);
  await json(send(api, { empty: "" }, key, "PUT"));
  expect(await info()).not.toHaveProperty("emptySearch");
  expect(await guide()).not.toContain("case-2");
});

test("agent index links only to served guides and public presets", async () => {
  const origin = local();
  const root = await (await send(origin + "/llms.txt")).text();
  const full = await (await send(origin + "/llms-full.txt")).text();
  expect(root.length).toBeLessThan(4000);
  expect(full).not.toMatch(/\$ORIGIN|bun run probe|\/s\/art\b/);
  const paths = [...root.matchAll(/\/guides\/[a-z-]+\.txt/g)];
  expect(paths.length).toBeGreaterThanOrEqual(7);
  for (const [path] of paths) {
    const res = await send(origin + path);
    expect(res.status).toBe(200);
    expect(full).toContain(await res.text());
  }
  const base = await create(origin, { mode: "complete", name: "Unlisted" });
  const presets = await json(send(origin + "/api/presets"));
  expect(presets.map((s: any) => s.id)).toEqual([
    "demo",
    "unified",
    "independent",
    "mixed",
    "varied",
  ]);
  expect(JSON.stringify(presets)).not.toContain(base.id);
  for (const item of presets) {
    const info = await json(send(item.info));
    expect(info.clinicalBase).toBe(item.clinicalBase);
    expect(await (await send(item.guide)).text()).toContain(info.search);
  }
});
test("operator can compare submitted public discovery documents for both roles without a fetch", async () => {
  const origin = local(),
    { id, key } = await create(origin, {
      mode: "external-ehr",
      clinicalBase: "https://ehr.example/fhir",
    });
  const api = origin + "/api/sandboxes/" + id;
  const { discovery } = await json(send(api, undefined, key));
  const url = api + "/check-discovery";
  for (const role of ["clinical", "imaging"]) {
    const document = discovery[role];
    expect((await send(url, { role, document })).status).toBe(403);
    expect((await json(send(url, { role, document }, key))).matches).toBe(true);
    const check = await json(
      send(
        url,
        {
          role,
          document: { ...document, issuer: "https://elsewhere.example" },
        },
        key,
      ),
    );
    expect(check.matches).toBe(false);
    expect(check.mismatches).toEqual(["issuer"]);
  }
  expect(
    (await send(url, { role: "clinical", document: null }, key)).status,
  ).toBe(400);
});
test("one demo registration can select different synthetic patients over JSON", async () => {
  const base = local() + "/s/demo";
  const info = await json(send(base + "/info"));
  const redirect_uri = "http://localhost:3000/callback";
  const { client_id } = await json(
    send(base + "/register", { redirect_uris: [redirect_uri] }),
    201,
  );
  async function choose(patient: string) {
    const code_verifier = randomBytes(32).toString("base64url");
    const state = randomBytes(24).toString("hex");
    const query = new URLSearchParams({
      client_id,
      redirect_uri,
      state,
      response_type: "code",
      aud: info.clinicalBase,
      scope:
        "launch/patient patient/ImagingStudy.rs patient/Patient.r patient/DiagnosticReport.rs",
      code_challenge_method: "S256",
      code_challenge: createHash("sha256")
        .update(code_verifier)
        .digest("base64url"),
    });
    const picker = await json(
      fetch(info.sampleAuthorization + "?" + query, {
        headers: { Accept: "application/json" },
      }),
    );
    expect(picker.accounts).toEqual([
      "sam-example",
      "art-example",
      "robin-example",
    ]);
    const post = () =>
      fetch(info.sampleAuthorization, {
        method: "POST",
        body: new URLSearchParams({ patient, request: picker.request }),
        redirect: "manual",
      });
    const r = await post();
    expect(r.status).toBe(303);
    const callback = new URL(r.headers.get("location")!);
    expect(callback.searchParams.get("state")).toBe(state);
    expect((await post()).status).toBe(400);
    const grant = await json(
      fetch(base + "/token", {
        method: "POST",
        body: new URLSearchParams({
          client_id,
          code_verifier,
          redirect_uri,
          grant_type: "authorization_code",
          code: callback.searchParams.get("code")!,
        }),
      }),
    );
    expect(grant.patient).toBe(patient);
    return grant.access_token;
  }
  const art = await choose(info.artPatient),
    sam = await choose(info.patient);
  const record = await json(
    send(info.clinicalBase + "/Patient/art-example", undefined, art),
  );
  expect(record.name[0].given).toEqual(["Art"]);
  for (const [url, token, other, expectedTotal] of [
    [info.artSearch, art, sam, 4],
    [info.search, sam, art, 5],
  ] as const) {
    const bundle = await json(send(url, undefined, token));
    const path = await retrieve(bundle, token, expectedTotal);
    expect((await send(url, undefined, other)).status).toBe(403);
    expect((await send(path, undefined, other)).status).toBe(403);
    const report = (
      await json(
        send(info.clinicalBase + "/DiagnosticReport", undefined, token),
      )
    ).entry[0].resource;
    expect(report.imagingStudy[0].identifier.value).toBe(
      bundle.entry[0].resource.identifier[0].value,
    );
    expect(
      (
        await send(
          info.clinicalBase + "/DiagnosticReport/" + report.id,
          undefined,
          other,
        )
      ).ok,
    ).toBe(false);
  }
});
