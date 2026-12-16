import artCards from "./art-cards.json";
import { save, savedClient, privateLink } from "./saved";
import { inspectRequest, inspectResponse } from "./inspect";
import { signingKey, type Algorithm } from "./client-key";
import {
  discoverImaging,
  authorizedSearches,
  type Target,
} from "./viewer-patient";
import { create } from "zustand";
import { multipart, decode, type Part } from "./viewer-dicom";
type Link = { endpoint?: { reference: string }[] };
type Endpoint = {
  resourceType: string;
  id: string;
  connectionType?: { code: string };
  address?: string;
};
type Instance = { number?: number; uid: string };
type Series = Link & {
  description?: string;
  uid: string;
  instance?: Instance[];
};
type Study = Link & {
  id: string;
  description?: string;
  started?: string;
  identifier?: { system: string; value: string }[];
  contained?: Endpoint[];
  series?: Series[];
};
type Report = {
  imagingStudy?: { identifier?: { system: string; value: string } }[];
  presentedForm?: { contentType: string; data?: string }[];
  conclusion?: string;
};
type Call = {
  request: ReturnType<typeof inspectRequest>;
  response: Awaited<ReturnType<typeof inspectResponse>>;
  at: string;
  attempt: number;

  requestId?: string;
  method: string;
  operation: string;
  origin: string;
  status: number;
  ms: number;
};
type Credentials = {
  signed: boolean;
  alg: Algorithm;
  scope: string;
  kid?: string;
  calls?: Call[];
  iss: string;
  backend: boolean;
  allowed: string[];
  patient: string;
  client: string;
  override: string;
  targets: Target[];
  independentPatient: string;
  endpoint: string;
  detail: string;
  verifier?: string;
  time?: number;
};
type Action = () => Promise<void>;
export const redirect = location.origin + "/viewer";
const query = new URLSearchParams(location.search);
export const demo = location.origin + "/s/demo/fhir";
const encoder = new TextEncoder(),
  backend = query.get("mode") === "backend";
const b64 = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll("=", "")
    .replaceAll("+", "-")
    .replaceAll("/", "_");
const random = () => b64(crypto.getRandomValues(new Uint8Array(32)));
export const labels = [
  "Discover",
  "Authorize",
  "Search",
  "Locate",
  "Retrieve",
  "Open",
];

const iss = query.get("iss") || demo;
export const preset = (value: string) =>
  value.startsWith(location.origin + "/s/") &&
  /^\/(demo|unified|independent|mixed)\/fhir\/?$/.test(
    value.slice(location.origin.length + 2),
  );
export const defaultClient = (iss: string, signed: boolean) =>
  !signed && preset(iss) ? "viewer" : "";
export const defaultScope = (iss: string, backend: boolean) =>
  backend
    ? "system/ImagingStudy.rs"
    : (preset(iss) ? "openid fhirUser patient/DiagnosticReport.rs " : "") +
      "launch/patient patient/ImagingStudy.rs";
export const registrationKey = (
  iss: string,
  backend: boolean,
  signed: boolean,
  alg: Algorithm,
) =>
  "registered-" +
  JSON.stringify([iss.replace(/\/+$/, ""), backend, signed, signed ? alg : ""]);
export const recalled = (
  iss: string,
  backend: boolean,
  signed: boolean,
  alg: Algorithm,
) =>
  localStorage.getItem(registrationKey(iss, backend, signed, alg)) ||
  defaultClient(iss, signed);
const signed = backend || query.get("mode") === "confidential";
const initial = {
  reports: [] as Report[],
  reportStatus: "",
  debugLink: "",
  iss,
  backend,
  signed,
  alg: "RS384" as Algorithm,
  scope: defaultScope(iss, backend),
  calls: [] as Call[],
  client:
    signed && query.get("client_id") === "viewer"
      ? ""
      : (query.get("client_id") ?? recalled(iss, backend, signed, "RS384")),
  independentPatient:
    query.get("independentPatient") ||
    (preset(iss) && /\/(mixed|independent)\//.test(iss) ? "ris-987" : ""),
  patient: query.get("patient") || (preset(iss) ? "sam-example" : ""),
  override: "",
  busy: false,
  connected: false,
  expanded: true,
  steps: [] as { detail: string; active: boolean }[],
  status: "Choose Connect to try a sample study.",
  error: "",
  retry: null as Action | null,
  study: "0",
  series: "",
  instance: "",
  frame: 0,
  encoding: "",
  studies: [] as ReturnType<typeof imagingStudy>[],
  parts: [] as Part[],
  pixels: undefined as ImageData | undefined,
  message: "No study loaded",
};
export const useViewer = create<typeof initial>(() => initial);
export const { getState: get, setState: set } = useViewer;
let searches: ReturnType<typeof authorizedSearches> = [];
let credentials: Credentials, token: string | undefined;
function progress(n: number, detail: string, active = false) {
  set((state) => ({
    steps: [...state.steps.slice(0, n), { detail, active }],
    ...(active ? { status: detail } : {}),
  }));
}
function fail(message: string): never {
  throw new Error(message);
}
export async function task(fn: Action) {
  if (get().busy) return;
  set({ busy: true, error: "", retry: null });
  try {
    await fn();
  } catch (e) {
    const error =
      e instanceof Error && !(e instanceof TypeError)
        ? e.message
        : "Could not reach the service. Check the address and browser access settings.";
    set({
      status: labels[Math.max(0, get().steps.length - 1)] + " stopped",
      error,
      expanded: !token || error.includes("401"),
      retry: token ? fn : null,
    });
  } finally {
    set({ busy: false });
  }
}
function url(value: string) {
  const u = new URL(value);
  if (
    u.username ||
    u.password ||
    u.hash ||
    !(
      u.protocol === "https:" ||
      (u.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname))
    )
  )
    fail("Use HTTPS or a local development URL.");
  return u;
}
function trusted(value: string, what: string) {
  const u = url(value);
  const key = what + " " + u.origin;
  if (
    u.origin !== uOrigin(credentials.iss) &&
    !credentials.allowed.includes(key)
  ) {
    if (
      !confirm(
        "Send " +
          what +
          " to " +
          u.origin +
          "?\n\nYour starting server is " +
          uOrigin(credentials.iss) +
          ". This request goes to a different service. Continue only if you recognize it as part of this sandbox. Approval applies to this connection.",
      )
    )
      fail(
        "Request cancelled. Check the service with the sandbox operator before trying again.",
      );
    credentials.allowed.push(key);
  }
  return u.href;
}
function logCall(event: Call) {
  set((s) => ({ calls: [...s.calls.slice(-99), event] }));
}
async function request(
  target: string,
  options: RequestInit = {},
  retryCount = 0,
): Promise<Response> {
  const method = options.method || "GET";
  const registration = method === "POST" && typeof options.body === "string";
  const bearer = new Headers(options.headers).has("authorization");
  const operation = registration
    ? "Client registration"
    : method === "POST"
      ? "Token exchange"
      : bearer
        ? new Headers(options.headers).has("Accept")
          ? "DICOM retrieval"
          : target.includes("/DiagnosticReport?")
            ? "Clinical reports"
            : "ImagingStudy search"
        : "SMART discovery";
  const u = trusted(
    target,
    registration
      ? "public client registration details"
      : bearer
        ? "your access token"
        : method === "POST"
          ? "the token request"
          : "the discovery request",
  );
  const at = new Date().toISOString();
  const started = performance.now();
  let response: Response | undefined;
  try {
    response = await fetch(u, {
      ...options,
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(60000),
    });
  } finally {
    const ms = Math.round(performance.now() - started);
    const preview = await inspectResponse(response);
    logCall({
      at,
      attempt: retryCount + 1,
      request: inspectRequest(u, options, operation === "DICOM retrieval"),
      response: preview,
      requestId: response?.headers
        .get("X-Request-ID")
        ?.match(/^rq_[a-zA-Z0-9-]+$/)?.[0],
      method,
      operation,
      origin: uOrigin(u),
      status: response?.status || 0,
      ms,
    });
  }
  if (response.ok) return response;
  const delay = response.headers.get("Retry-After");
  if (
    response.status === 503 &&
    delay &&
    /^\d+$/.test(delay) &&
    Number(delay) <= 30 &&
    retryCount < 2 &&
    !options.method
  ) {
    set({ status: "Retrying in " + delay + " seconds." });
    await new Promise((resolve) => setTimeout(resolve, Number(delay) * 1000));
    return request(u, options, retryCount + 1);
  }
  const reason =
    (
      {
        400: "Check grant type, redirect URL, requested permissions and parameters.",
        401: "Verify the client registration or reconnect for a new token.",
        403: "The server denied access. Check the patient ID and permissions.",
        404: "Check the base URL and the path prefix supplied by the server.",
        406:
          "Requested " +
          (get().encoding || "the DICOM default") +
          ". Try Any supported syntax.",
        503:
          "Temporarily unavailable. Retry " +
          (delay && /^\d+$/.test(delay)
            ? "after " + delay + " seconds."
            : "later."),
      } as Record<number, string>
    )[response.status] || "Check the sandbox's setup instructions.";
  fail(uOrigin(u) + " returned " + response.status + ". " + reason);
}
const uOrigin = (u: string) => new URL(u).origin;
export async function registrationMetadata() {
  const { backend, signed, iss, alg, scope } = get();
  return {
    client_name: "SMART Imaging reference client",
    grant_types: [backend ? "client_credentials" : "authorization_code"],
    ...(backend ? {} : { response_types: ["code"], redirect_uris: [redirect] }),
    token_endpoint_auth_method: signed ? "private_key_jwt" : "none",
    scope: scope.trim().replace(/\s+/g, " "),
    ...(signed ? { jwks: (await signingKey(iss, backend, alg)).jwks } : {}),
  };
}
async function assertion(client: string, endpoint: string) {
  const { alg, iss, backend } = credentials;
  const { kid, privateKey } = await signingKey(iss, backend, alg);
  if (credentials.kid && kid !== credentials.kid)
    fail(
      "The signing key changed. Register the current public key and try again.",
    );
  const now = Math.floor(Date.now() / 1000);
  const payload = [
    { alg, kid, typ: "JWT" },
    {
      iss: client,
      sub: client,
      aud: endpoint,
      jti: random(),
      iat: now,
      exp: now + 240,
    },
  ]
    .map((o) => b64(encoder.encode(JSON.stringify(o))))
    .join(".");
  const sig = await crypto.subtle.sign(
    alg === "RS384"
      ? { name: "RSASSA-PKCS1-v1_5" }
      : { name: "ECDSA", hash: alg === "ES384" ? "SHA-384" : "SHA-256" },
    privateKey,
    encoder.encode(payload),
  );
  return payload + "." + b64(sig);
}
async function discover() {
  token = undefined;
  set({ studies: [], connected: false, calls: [], steps: [] });
  clearImages();
  set({ expanded: false });
  progress(0, "Reading SMART configuration…", true);
  const iss = url(get().iss).href.replace(/\/+$/, "");
  if (new URL(iss).search)
    fail("Use the clinical FHIR base without query parameters.");
  const backend = get().backend;
  const { signed, alg, scope } = get();
  credentials = {
    iss,
    backend,
    signed,
    alg,
    scope: scope.trim().replace(/\s+/g, " "),
    allowed: [],
    patient: get().patient,
    client: get().client.trim(),
    override: get().override,
    targets: [],
    independentPatient: get().independentPatient,
    endpoint: "",
    detail: "",
  };
  const config = await (
    await request(iss + "/.well-known/smart-configuration")
  ).json();
  credentials.targets = discoverImaging(iss, config, credentials.override);
  for (const t of credentials.targets) url(t.imaging);
  credentials.endpoint = url(config.token_endpoint).href;
  credentials.detail =
    (credentials.override ? "Manual imaging override · " : "Imaging · ") +
    credentials.targets.map((t) => t.imaging).join(" · ");
  progress(0, credentials.detail);
  return config;
}
function historyLink(id: string) {
  const e = savedClient(id);
  return e ? privateLink(e) : "";
}
async function registerClient(config: any) {
  if (!config.registration_endpoint)
    fail(
      "No registration endpoint was advertised. Open Client setup, register with the operator and enter the assigned client ID.",
    );
  const response = await request(config.registration_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(await registrationMetadata()),
  });
  const registration = await response.json();
  if (typeof registration.client_id !== "string" || !registration.client_id)
    fail("Registration returned no client ID.");
  credentials.client = registration.client_id;
  const registrationURL = new URL(config.registration_endpoint);
  const link =
    registrationURL.origin === location.origin &&
    /^\/s\/[\w-]+\/register$/.test(registrationURL.pathname) &&
    registration.debug_key
      ? registrationURL.href.replace(/\/register$/, "") +
        "#debug=" +
        registration.debug_key
      : "";
  if (link)
    save({
      kind: "client",
      id: credentials.client,
      name: "Reference client",
      method: credentials.backend
        ? "Backend Services"
        : credentials.signed
          ? "Confidential app"
          : "Public app",
      base: link.split("#")[0],
      clinicalBase: credentials.iss,
      secret: registration.debug_key,
    });
  set({ client: credentials.client, debugLink: link });
}
export async function registerOnly() {
  const config = await discover();
  await registerClient(config);
  set({
    expanded: true,
    status: "Registered. Check the assigned client ID, then connect.",
  });
}
export async function connect() {
  const config = await discover();
  progress(1, "Preparing authorization…", true);
  const { iss, backend, scope: patientScope, signed, alg } = credentials;
  if (signed) {
    const supported = config.token_endpoint_auth_signing_alg_values_supported;
    if (Array.isArray(supported) && !supported.includes(alg))
      fail(
        "This server advertises " +
          supported.join(", ") +
          ". Choose a supported signing algorithm in Client setup and register its public key.",
      );
    credentials.kid = (await signingKey(iss, backend, alg)).kid;
  }
  if (!credentials.client) await registerClient(config);
  const client = credentials.client;
  if (backend) {
    return exchange({
      grant_type: "client_credentials",
      client_id: client,
      scope: credentials.scope,
      client_assertion_type:
        "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
      client_assertion: await assertion(client, credentials.endpoint),
    });
  }
  const auth = new URL(
    trusted(config.authorization_endpoint, "the authorization request"),
  );
  const state = random(),
    verifier = random();
  const params = {
    state,
    client_id: client,
    response_type: "code",
    redirect_uri: redirect,
    aud: iss,
    scope: patientScope,
    code_challenge_method: "S256",
    code_challenge: b64(
      await crypto.subtle.digest("SHA-256", encoder.encode(verifier)),
    ),
  };
  for (const [k, v] of Object.entries(params)) auth.searchParams.set(k, v);
  sessionStorage.setItem(
    "viewer-" + state,
    JSON.stringify({
      ...credentials,
      calls: get().calls,
      verifier,
      time: Date.now(),
    }),
  );
  location.assign(auth.href);
}
async function resume() {
  progress(1, "Checking authorization…", true);
  const name = "viewer-" + query.get("state");
  credentials = JSON.parse(sessionStorage.getItem(name) || "null");
  sessionStorage.removeItem(name);
  if (!credentials || Date.now() - (credentials.time ?? 0) > 600000)
    fail("This sign-in session is missing or expired. Connect again.");
  set({
    iss: credentials.iss,
    client: credentials.client,
    debugLink: historyLink(credentials.client),
    override: credentials.override,
    signed: credentials.signed,
    alg: credentials.alg,
    scope: credentials.scope,
    calls: credentials.calls || [],
    patient: credentials.patient,
    independentPatient: credentials.independentPatient,
  });
  set({ expanded: false });
  progress(0, credentials.detail);
  progress(1, "Exchanging the authorization code…", true);
  if (!query.get("code"))
    fail(
      "The sandbox did not grant access. Check the account or try another client.",
    );
  await exchange({
    grant_type: "authorization_code",
    code: query.get("code")!,
    code_verifier: credentials.verifier!,
    ...(credentials.signed
      ? {
          client_assertion_type:
            "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
          client_assertion: await assertion(
            credentials.client,
            credentials.endpoint,
          ),
        }
      : {}),
    client_id: credentials.client,
    redirect_uri: redirect,
  });
}
async function exchange(params: Record<string, string>) {
  const grant = await (
    await request(credentials.endpoint, {
      method: "POST",
      body: new URLSearchParams(params),
    })
  ).json();
  if (!grant.access_token)
    fail("The token response did not include an access token.");
  searches = authorizedSearches(
    credentials.targets,
    grant,
    credentials.backend ? credentials : undefined,
  );
  progress(
    1,
    searches
      .map(
        (s) => (s.scope || params.scope || "Scope omitted") + " · " + s.patient,
      )
      .join(" / "),
  );
  token = grant.access_token;
  if (credentials.client && credentials.client !== "viewer") {
    localStorage.setItem(
      registrationKey(
        credentials.iss,
        credentials.backend,
        credentials.signed,
        credentials.alg,
      ),
      credentials.client,
    );
  }
  set({ connected: true, reports: [], reportStatus: "" });
  if (
    !credentials.backend &&
    grant.patient &&
    (grant.scope ?? credentials.scope)
      .split(" ")
      .some((s: string) =>
        ["patient/DiagnosticReport.rs", "patient/*.rs"].includes(s),
      )
  ) {
    try {
      const res = await request(
        credentials.iss.replace(/\/+$/, "") +
          "/DiagnosticReport?" +
          new URLSearchParams({ patient: grant.patient }),
        { headers: authorize() },
      );
      const bundle = await res.json();
      const reports = (bundle.entry ?? [])
        .map((e: any) => e.resource)
        .filter((r: any) => r?.resourceType === "DiagnosticReport");
      set({ reports });
    } catch {
      set({
        reportStatus:
          "Couldn’t load clinical reports. See API requests for details.",
      });
    }
  }
  return search();
}
const authorize = () => ({ Authorization: "Bearer " + token });
function imagingStudy(
  imaging: string,
  resource: Study,
  bundle: { entry: { fullUrl?: string; resource?: Endpoint }[] },
) {
  const uid = resource.identifier
    ?.find((id) => id.system === "urn:dicom:uid")
    ?.value?.replace(/^urn:oid:/, "");
  function endpoint(source: Link) {
    for (const ref of source?.endpoint ?? []) {
      const target = ref.reference;
      if (!target) continue;
      const linked = target.startsWith("#")
        ? resource.contained?.find((e) => e.id === target.slice(1))
        : bundle.entry.find(
            (e) =>
              e.fullUrl === target ||
              e.fullUrl === new URL(target, imaging + "/").href ||
              target === "Endpoint/" + e.resource?.id,
          )?.resource;
      if (
        linked?.resourceType === "Endpoint" &&
        linked.connectionType?.code === "dicom-wado-rs" &&
        linked.address
      )
        return linked.address;
    }
  }
  return { imaging, resource, uid, endpoint };
}
export async function search() {
  clearImages();
  set({ studies: [], study: "0", series: "", instance: "" });
  progress(2, "Searching for studies…", true);
  const studies: ReturnType<typeof imagingStudy>[] = [];
  let incomplete = false;
  const totals: string[] = [];
  for (const { imaging, patient } of searches) {
    const before = studies.length;
    progress(2, "Searching " + imaging, true);
    let next: string | null =
      imaging +
      "/ImagingStudy?" +
      new URLSearchParams({
        patient,
        _include: "ImagingStudy:endpoint",
      });
    for (let page = 0; next && page < 50; page++) {
      const bundle = await (
        await request(next, { headers: authorize() })
      ).json();
      if (bundle.resourceType !== "Bundle")
        fail("Expected a FHIR search Bundle.");
      for (const { resource: r } of bundle.entry ?? []) {
        if (r?.resourceType === "ImagingStudy")
          studies.push(imagingStudy(imaging, r, bundle));
        if (
          r?.resourceType === "OperationOutcome" &&
          r.issue?.some((i: { code: string }) => i.code === "incomplete")
        )
          incomplete = true;
      }
      const link: string | undefined = bundle.link?.find(
        (l: { relation: string }) => l.relation === "next",
      )?.url;
      next = link ? new URL(link, next).href : null;
    }
    incomplete ||= !!next;
    totals.push(imaging + " · " + (studies.length - before));
  }
  progress(
    2,
    studies.length +
      " " +
      (studies.length === 1 ? "study" : "studies") +
      (incomplete ? " · Incomplete search" : "") +
      (totals.length > 1 ? " · " + totals.join(" / ") : ""),
  );
  if (!studies.length) {
    const message = incomplete
      ? "Incomplete search. Try again later."
      : "No studies for this sample patient.";
    set({ message, status: message });
    return;
  }
  set({ studies });
  await retrieve();
}
export function select(series: string, instance: string) {
  clearImages();
  set({ series, instance, error: "", retry: null });
  progress(3, "Select Retrieve to load these images.", true);
}
function paths() {
  const { uid, resource, endpoint } = get().studies[Number(get().study)];
  if (!uid) fail("Study identifier missing. Check urn:dicom:uid.");
  const root = endpoint(resource);
  function path(base: string | undefined, s?: Series, i?: Instance) {
    if (!base)
      fail(
        "No WADO-RS Endpoint found. Check the included and contained resources.",
      );
    const u = url(base);
    if (u.search)
      fail("This client requires a retrieval base without query parameters.");
    return (
      u.href.replace(/\/+$/, "") +
      "/studies/" +
      encodeURIComponent(uid!) +
      (s ? "/series/" + encodeURIComponent(s.uid) : "") +
      (i ? "/instances/" + encodeURIComponent(i.uid) : "")
    );
  }
  const series =
    get().series === "" ? undefined : resource.series?.[Number(get().series)];
  if (series)
    return [
      path(
        endpoint(series) || root,
        series,
        get().instance === ""
          ? undefined
          : series.instance?.[Number(get().instance)],
      ),
    ];
  if (root) return [path(root)];
  if (!resource.series?.length)
    fail("The study has neither a retrieval endpoint nor any series.");
  return resource.series.map((s) => path(endpoint(s), s));
}
export async function retrieve() {
  clearImages();
  progress(3, "Resolving image addresses…", true);
  const urls = paths();
  progress(
    3,
    urls.length +
      " request" +
      (urls.length === 1 ? "" : "s") +
      " · " +
      uOrigin(urls[0]),
  );
  progress(4, "Retrieving DICOM images…", true);
  const syntax = get().encoding;
  const accept =
    'multipart/related; type="application/dicom"' +
    (syntax ? "; transfer-syntax=" + syntax : "");
  const found = [];
  let partial = false;
  for (const u of urls) {
    const response = await request(u, {
      headers: { ...authorize(), Accept: accept },
    });
    partial ||= response.status === 206;
    const bytes = new Uint8Array(await response.arrayBuffer());
    const objects = multipart(
      bytes,
      response.headers.get("content-type") || "",
    );
    const info = [
      bytes.byteLength.toLocaleString() +
        " bytes · " +
        objects.length +
        " DICOM objects",
      ...objects
        .slice(0, 100)
        .map(
          (part, i) =>
            i +
            1 +
            ". " +
            part.bytes.length.toLocaleString() +
            " bytes · " +
            part.type.slice(0, 160),
        ),
      ...(objects.length > 100 ? ["Showing the first 100 parts."] : []),
    ].join("\n");
    set((s) => ({
      calls: s.calls.map((call, i) =>
        i === s.calls.length - 1
          ? { ...call, response: { ...call.response, body: info } }
          : call,
      ),
    }));
    for (const part of objects) found.push(part);
  }
  if (!found.length) fail("No DICOM objects returned.");
  const parts = found;
  set({ parts });
  progress(
    4,
    parts.length +
      " DICOM object" +
      (parts.length === 1 ? "" : "s") +
      (partial ? " · Partial response" : ""),
  );

  // Start built-in stacks on a representative slice, retaining WADO order.
  const { study, studies, series, instance } = get();
  const stack = studies[Number(study)]?.resource.series?.[Number(series || 0)];
  const preview: Record<string, number> = {
    ...Object.fromEntries(
      artCards.flatMap((a) => a.labels.map((label) => [label, a.depth])),
    ),
    "SYNTHETIC: Axial lung": 20,
    "SYNTHETIC: Coronal chest": 8,
    "SYNTHETIC: Axial T1": 11,
    "SYNTHETIC: Axial T2": 11,
  };
  const index = preview[stack?.description || ""] ?? 0;
  const first =
    instance === "" && parts[index] && decode(parts[index])
      ? index
      : parts.findIndex((part) => !!decode(part));
  display(Math.max(0, first));
}
export function display(frame: number) {
  const data = decode(get().parts[frame]);
  progress(
    5,
    data ? data.width + " × " + data.height + " pixels" : "Preview unavailable",
    !data,
  );
  set({
    frame,
    pixels: data,
    status: data ? "Image opened." : "File retrieved. Preview unavailable.",
    message: data
      ? ""
      : "Downloaded. Preview supports uncompressed 16-bit unsigned MONOCHROME2 sample images.",
  });
}
function clearImages() {
  set({ parts: [], pixels: undefined, frame: 0, message: "No study loaded" });
}
history.replaceState(null, "", "/client");
if (query.has("code") || query.has("error")) task(resume);
