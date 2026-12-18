import {
  previewIndex,
  cancellationStatus,
  cacheableStack,
  ByteCache,
  type Retrieval,
} from "./retrieval-progress";
import type { StudyMetadata } from "./study-label";
import {
  resolveEndpoint,
  searchCoverage,
  discoveryChecks,
  grantChecks,
  fhirChecks,
  type Row,
} from "./payload-checks";
import {
  runRetrievalChecks,
  digest,
  planChecks,
  compareInventory,
  type CheckContext,
  type Evidence,
  type CheckFinding,
} from "./retrieval-checks";
import { connection, saveConnection, registrationKey } from "./connections";
import type { Finding } from "../src/checks";
import { orderImages } from "./image-identity";
import { patientMatches, type ReportRef } from "./clinical-links";
import { studyLabel } from "./study-label";
import { read as readLimited } from "./retrieval-checks";
import { save, savedClient, privateLink } from "./saved";
import { evidenceKey, variants } from "./transfer";
import { inspectRequest, inspectResponse } from "./inspect";
import type { Algorithm } from "./client-key";
import {
  api,
  owner,
  identityURL,
  sharedPath,
  review,
  reviewKey,
  selectedIdentity,
  setupId,
} from "./library";
import {
  discoverImaging,
  authorizedSearches,
  type Target,
} from "./viewer-patient";
import { create } from "zustand";
import {
  multipart,
  decodeWithInfo,
  type DecodedInfo,
  type WindowLevel,
  type Part,
} from "./viewer-dicom";
type Coding = { code?: string; display?: string; system?: string };
type Concept = { text?: string; coding?: Coding[] };
type Reference = { reference?: string; display?: string };
type Link = { endpoint?: { reference: string }[] };
type Endpoint = {
  resourceType: string;
  id: string;
  connectionType?: Coding;
  status?: string;
  name?: string;
  payloadType?: Concept[];
  payloadMimeType?: string[];
  code?: Concept;
  performedDateTime?: string;
  address?: string;
};
type Instance = { number?: number; uid: string; sopClass?: { code?: string } };
type Series = Link & {
  numberOfInstances?: number;
  modality?: Coding;
  bodySite?: Coding;
  laterality?: Coding;
  description?: string;
  uid: string;
  instance?: Instance[];
};
type Study = Link &
  Omit<StudyMetadata, "series" | "identifier"> & {
    meta?: { lastUpdated?: string };
    status?: string;
    subject?: { reference?: string };
    id: string;
    identifier?: {
      system: string;
      value: string;
      type?: { coding?: { code?: string }[] };
    }[];
    procedureReference?: Reference;
    reasonCode?: Concept[];
    reasonReference?: Reference[];
    location?: Reference;
    referrer?: Reference;
    interpreter?: Reference[];
    basedOn?: Reference[];
    contained?: Endpoint[];
    series?: Series[];
  };
export type Report = {
  identifier?: Study["identifier"];
  imagingStudy?: ReportRef[];
  traceId?: string;
  code?: Concept;
  issued?: string;
  performer?: Reference[];
  resultsInterpreter?: Reference[];
  effectiveDateTime?: string;
  status?: string;
  presentedForm?: { contentType: string; data?: string }[];
  conclusion?: string;
};
type Call = {
  traceId: string;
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
  profileId: string;
  profileName: string;
  identity: string;
  sharedId: string;
  preview: boolean;
  flow: string;
  useKeyURL: boolean;
  calls?: Call[];
  discoveryRows?: Row[];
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
type Workflow = {
  steps: { detail: string; active: boolean }[];
  status: string;
};
export const redirect = location.origin + "/viewer";
const query = new URLSearchParams(location.search);
export const demo = location.origin + "/s/demo/fhir";
const encoder = new TextEncoder(),
  backend = !!selectedIdentity || query.get("mode") === "backend";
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
  /^\/(demo|unified|independent|mixed|varied)\/fhir\/?$/.test(
    value.slice(location.origin.length + 2),
  );
export const defaultClient = (iss: string, signed: boolean) =>
  !signed && preset(iss) ? "viewer" : "";
export const defaultScope = (iss: string, backend: boolean) =>
  backend
    ? "system/ImagingStudy.rs"
    : (preset(iss) ? "openid fhirUser patient/DiagnosticReport.rs " : "") +
      "launch/patient patient/ImagingStudy.rs";
export const recalled = (
  iss: string,
  backend: boolean,
  signed: boolean,
  alg: Algorithm,
  identity = "shared",
) =>
  localStorage.getItem(registrationKey(iss, backend, signed, alg, identity)) ||
  defaultClient(iss, signed);
const signed = backend || query.get("mode") === "confidential";
const profileKey = query.get("connection") || query.get("duplicate");
const profile = connection(profileKey);
export const startWithPicker =
  query.get("choose") === "1" &&
  !profileKey &&
  !query.has("iss") &&
  !query.has("code") &&
  !query.has("error");
const initial = {
  profileId: query.has("duplicate") ? "" : profile?.id || "",
  profileName: profile
    ? (query.has("duplicate") ? "Copy of " : "") + profile.name
    : "",
  saveStatus:
    profileKey && !profile ? "Connection unavailable in this browser." : "",
  discoveryIssue: "",
  preflight: false,
  interrupted: false,
  spot: [] as CheckFinding[],
  checking: "",
  planned: 0,
  inventory: [] as Finding[],
  coverage: [] as Row[],
  discoveryRows: [] as Row[],
  grantRows: [] as Row[],
  pages: [] as Row[],
  searchComplete: false,
  usedOverride: false,
  connectionMode: "",
  reports: [] as Report[],
  grantContext: [] as {
    imaging: string;
    patient: string;
    scope?: string;
    patientBase?: string;
  }[],
  reportMismatchTrace: undefined as string | undefined,
  reportMismatches: 0,
  partial: "",
  frameIndex: 0,
  previewOnly: false,
  cancelled: false,
  loadedStudy: "",
  retrieval: {
    active: false,
    kind: "study",
    label: "",
    targetStudy: "",
    loadedBytes: 0,
  } as Retrieval,
  loadedSeries: [] as string[],
  reportStatus: "",
  debugLink: "",
  iss,
  backend,
  signed,
  identity: profile?.identity || selectedIdentity || "shared",
  sharedId: "",
  preview: false,
  tokenEndpoint: "",
  useKeyURL: profile?.useKeyURL || !!selectedIdentity,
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
  authorizing: "",
  connected: false,
  steps: [] as Workflow["steps"],
  displayedWorkflow: undefined as Workflow | undefined,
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
  windowLevel: undefined as WindowLevel | undefined,
  windowInfo: undefined as
    | Pick<DecodedInfo, "defaultWindow" | "modality" | "isMonochrome">
    | undefined,
  pixels: undefined as ImageData | undefined,
  message: "No study loaded",
  ...(profile
    ? {
        iss: profile.iss,
        client: profile.client,
        alg: profile.alg,
        backend: profile.backend,
        signed: profile.signed,
        scope: profile.scope,
        override: profile.override,
        patient: profile.patient,
        independentPatient: profile.independentPatient,
      }
    : {}),
};
export const useViewer = create<typeof initial>(() => initial);
export const { getState: get, setState: set } = useViewer;
let searches: ReturnType<typeof authorizedSearches> = [];
let credentials: Credentials,
  token: string | undefined,
  clinicalDiscovery: CheckContext["clinicalDiscovery"],
  clinicalPatient: CheckContext["clinicalPatient"];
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
      authorizing: "",
      retry: token ? fn : null,
    });
  } finally {
    // location.assign returns before the browser leaves this page.
    if (!get().authorizing) set({ busy: get().retrieval.active });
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
  if (
    credentials &&
    (credentials.sharedId || credentials.identity !== "shared")
  ) {
    const c = credentials;
    void api(
      identityURL(c.identity) + "/events",
      {
        connection: c.sharedId,
        flow: c.flow,
        status: event.status,
        operation: [
          "SMART discovery",
          "Client registration",
          "Token exchange",
          "ImagingStudy search",
          "DICOM retrieval",
        ].includes(event.operation)
          ? event.operation
          : "Other request",
      },
      c.preview ? reviewKey(c.sharedId) : owner(c.identity),
    ).catch(() => {});
  }
  set((s) => ({ calls: [...s.calls.slice(-99), event] }));
}
export function clinicalBase(value: string) {
  const base = url(value);
  if (base.search) fail("Use the clinical FHIR base without query parameters.");
  return base.href.replace(/\/+$/, "");
}

const traces = new WeakMap<Response, string>();
async function capture(
  u: string,
  options: RequestInit,
  operation: string,
  retryCount: number,
) {
  const method = options.method || "GET";
  const at = new Date().toISOString();
  const started = performance.now();
  const traceId = crypto.randomUUID();
  let response: Response | undefined;
  try {
    response = await fetch(u, {
      ...options,
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      signal: options.signal
        ? AbortSignal.any([options.signal, AbortSignal.timeout(60000)])
        : AbortSignal.timeout(60000),
    });
  } finally {
    options.signal?.throwIfAborted();
    if (response) traces.set(response, traceId);
    const ms = Math.round(performance.now() - started);
    const preview = await inspectResponse(response);
    options.signal?.throwIfAborted();
    if (
      operation === "DICOM retrieval" &&
      response &&
      !response.ok &&
      response.status !== 406
    ) {
      evidence.set(u, {
        requestId: traceId,
        status: response.status,
        review: true,
        detail:
          "The preview request failed. Inspect the server response in API requests.",
      });
    }
    logCall({
      traceId,
      at,
      attempt: retryCount + 1,
      request: inspectRequest(
        u,
        options,
        operation === "DICOM retrieval" || operation.startsWith("WADO-RS · "),
      ),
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
  return response;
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
  const response = await capture(u, options, operation, retryCount);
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
    options.signal?.throwIfAborted();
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
export async function registrationDetails() {
  const { backend, signed, identity, scope } = get();
  const ring = signed ? await api(identityURL(identity)) : null;
  return {
    ring,
    metadata: {
      client_name: "SMART Imaging reference client",
      grant_types: [backend ? "client_credentials" : "authorization_code"],
      ...(backend
        ? {}
        : { response_types: ["code"], redirect_uris: [redirect] }),
      token_endpoint_auth_method: signed ? "private_key_jwt" : "none",
      scope: scope.trim().replace(/\s+/g, " "),
      ...(ring ? { jwks: { keys: ring.keys } } : {}),
    },
  };
}
export async function registrationMetadata() {
  const { ring, metadata } = await registrationDetails();
  return ring && get().useKeyURL
    ? { ...metadata, jwks: undefined, jwks_uri: location.origin + ring.url }
    : metadata;
}
async function assertion(client: string, endpoint: string) {
  const { identity, alg, sharedId, preview, flow } = credentials;
  const result = await api(
    identityURL(identity) + "/sign",
    { client, endpoint, alg, connection: sharedId, flow },
    preview ? reviewKey(sharedId) : owner(identity),
  );
  return result.assertion as string;
}
export function rememberConnection(automatic = false) {
  const current = get();
  if (current.preview || current.sharedId) return;
  try {
    const iss = clinicalBase(current.iss);
    if (preset(iss)) return;
    const override = current.override ? clinicalBase(current.override) : "";
    const saved = saveConnection(
      { ...current, iss, override },
      current.profileName,
      current.profileId,
      automatic && !current.profileName,
    );
    set({
      profileId: saved.id,
      profileName: saved.name,
      saveStatus: "Saved in this browser.",
    });
  } catch {
    set({
      saveStatus: "Couldn’t save. Check the FHIR URLs and browser storage.",
    });
  }
}
export async function checkSetup() {
  await discover();
  set({
    preflight: true,
    status: "Discovery complete. No sign-in or registration attempted.",
  });
}
async function discover() {
  resetRetrieval();
  evidence.clear();
  token = undefined;
  set({
    studies: [],
    discoveryIssue: "",
    discoveryRows: [],
    grantRows: [],
    preflight: false,
    interrupted: false,
    connected: false,
    calls: [],
    steps: [],
    inventory: [],
    coverage: [],
    pages: [],
    planned: 0,
    spot: [],
    searchComplete: false,
    usedOverride: !!get().override,
    connectionMode: "",
    grantContext: [],
    reportMismatches: 0,
    reportMismatchTrace: undefined,
    reports: [],
    reportStatus: "",
  });
  clearImages();
  progress(0, "Reading SMART configuration…", true);
  set({
    discoveryIssue:
      "Enter an HTTPS or loopback clinical FHIR base without a query or fragment.",
  });
  const iss = clinicalBase(get().iss);
  const backend = get().backend;
  if (get().signed && get().identity !== "shared") {
    const r = await api(identityURL(get().identity));
    set({ alg: r.keys.find((k: any) => r.active.includes(k.kid)).alg });
  }
  const { signed, alg, scope } = get();
  credentials = {
    identity: signed ? get().identity : "shared",
    sharedId: get().sharedId,
    preview: get().preview,
    useKeyURL: get().useKeyURL,
    flow: crypto.randomUUID(),
    profileId: get().profileId,
    profileName: get().profileName,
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
  set({
    discoveryIssue:
      "Could not read SMART configuration. Check the FHIR base, browser access and JSON response.",
  });
  const config = await (
    await request(iss + "/.well-known/smart-configuration")
  ).json();
  clinicalDiscovery = config;
  clinicalPatient = undefined;
  credentials.discoveryRows = discoveryChecks(config, backend, signed, alg);
  set({ discoveryRows: credentials.discoveryRows });
  for (const field of backend
    ? ["token_endpoint"]
    : ["token_endpoint", "authorization_endpoint"]) {
    set({
      discoveryIssue:
        "SMART configuration needs a valid " +
        field +
        " for this access method.",
    });
    if (typeof config?.[field] !== "string") fail(get().discoveryIssue);
    url(config[field]);
  }
  set({
    discoveryIssue:
      "Check the smart-imaging-access capability and associated_endpoints in SMART discovery.",
  });
  credentials.targets = discoverImaging(iss, config, credentials.override);
  for (const t of credentials.targets) url(t.imaging);
  credentials.endpoint = url(config.token_endpoint).href;
  credentials.detail =
    (credentials.override ? "Manual imaging override · " : "Imaging · ") +
    credentials.targets.map((t) => t.imaging).join(" · ");
  set({ discoveryIssue: "" });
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
      "This server does not advertise dynamic registration. Use the registration details to register with the operator, then enter the assigned client ID.",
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
  if (!preset(credentials.iss)) {
    rememberConnection(true);
    credentials.profileId = get().profileId;
    credentials.profileName = get().profileName;
  }
}
export async function registerOnly() {
  const config = await discover();
  progress(1, "Registering the client…", true);
  await registerClient(config);
  progress(1, "Registration complete. Authorization has not started.");
  set({
    status: "Registered. Check the assigned client ID, then connect.",
  });
}
export function switchServer() {
  resetRetrieval();
  evidence.clear();
  token = undefined;
  searches = [];
  set(initial);
}
export async function connect() {
  if (!get().backend)
    set({ authorizing: get().client.trim() ? "connect" : "register" });
  if (!get().client.trim() && !preset(get().iss))
    fail("Enter your client ID or choose dynamic registration.");
  const config = await discover();
  progress(1, "Preparing authorization…", true);
  const { iss, backend, scope: patientScope, signed, alg } = credentials;
  if (signed) {
    const supported = config.token_endpoint_auth_signing_alg_values_supported;
    if (Array.isArray(supported) && !supported.includes(alg))
      fail(
        "This server advertises " +
          supported.join(", ") +
          ". Choose a supported signing algorithm under Registration details and register its public key.",
      );
  }
  if (!credentials.client && preset(iss)) await registerClient(config);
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
  history.replaceState({ pending: state }, "", "/client");
  location.assign(auth.href);
}
async function resume(pending?: string) {
  progress(1, "Checking authorization…", true);
  const name = "viewer-" + (pending || query.get("state"));
  credentials = JSON.parse(sessionStorage.getItem(name) || "null");
  sessionStorage.removeItem(name);
  if (!credentials || Date.now() - (credentials.time ?? 0) > 600000)
    fail("This sign-in session is missing or expired. Connect again.");
  set({
    iss: credentials.iss,
    backend: credentials.backend,
    identity: credentials.identity,
    sharedId: credentials.sharedId,
    preview: credentials.preview,
    useKeyURL: credentials.useKeyURL,
    profileId: credentials.profileId || "",
    profileName: credentials.profileName || "",
    client: credentials.client,
    debugLink: historyLink(credentials.client),
    override: credentials.override,
    usedOverride: !!credentials.override,
    signed: credentials.signed,
    alg: credentials.alg,
    scope: credentials.scope,
    calls: credentials.calls || [],
    discoveryRows: credentials.discoveryRows ?? [],
    patient: credentials.patient,
    independentPatient: credentials.independentPatient,
  });
  progress(0, credentials.detail);
  if (pending || query.has("error")) {
    set({ interrupted: true });
    progress(
      1,
      pending
        ? "Returned before sign-in completed."
        : "Authorization ended without a code.",
      true,
    );
    fail(
      pending
        ? "No sign-in response received. You can review the partial report or connect again."
        : "Authorization ended without a code. Check the account, requested scopes and registration.",
    );
  }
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
  const tokenResponse = await request(credentials.endpoint, {
    method: "POST",
    body: new URLSearchParams(params),
  });
  const grant = await tokenResponse.json();
  set({
    grantRows: grantChecks(
      grant,
      tokenResponse,
      credentials.targets,
      credentials.backend,
    ),
  });
  if (!grant.access_token)
    fail("The token response did not include an access token.");
  searches = authorizedSearches(
    credentials.targets,
    grant,
    credentials.backend ? credentials : undefined,
  );
  const expected = credentials.backend ? "system" : "patient";
  const read = searches.every((s) =>
    s.scope
      ?.split(/\s+/)
      .some(
        (v) =>
          v.startsWith(expected + "/") &&
          /\/(ImagingStudy|\*)\.(read|c?ru?d?s?)$/.test(v),
      ),
  );
  set((s) => ({
    grantRows: [
      ...s.grantRows,
      {
        area: "Authorization",
        title: "Granted imaging access",
        result: read ? "Passed" : "Unverified",
        detail: read
          ? "The returned scopes cover imaging search and read access for this flow."
          : "The response did not confirm both search and retrieval permissions. Check the granted scopes and endpoint bindings.",
        source: "Token exchange",
        level: "Check",
      },
    ],
  }));
  progress(
    1,
    searches
      .map(
        (s) => (s.scope || params.scope || "Scope omitted") + " · " + s.patient,
      )
      .join(" / "),
  );
  token = grant.access_token;
  if (!preset(credentials.iss)) rememberConnection(true);
  if (
    !credentials.sharedId &&
    credentials.client &&
    credentials.client !== "viewer"
  ) {
    localStorage.setItem(
      registrationKey(
        credentials.iss,
        credentials.backend,
        credentials.signed,
        credentials.alg,
        credentials.identity,
      ),
      credentials.client,
    );
  }
  set({
    connected: true,
    tokenEndpoint: credentials.endpoint,
    grantContext: searches.map((s) => ({
      ...s,
      patientBase: credentials.targets.find((t) => t.imaging === s.imaging)
        ?.patientBase,
    })),
    reportMismatches: 0,
    reportMismatchTrace: undefined,
    reports: [],
    reportStatus: "",
    connectionMode: credentials.backend
      ? "Backend Services"
      : credentials.signed
        ? "Confidential app"
        : "Public app",
  });
  if (
    !credentials.backend &&
    grant.patient &&
    (grant.scope ?? credentials.scope)
      .split(" ")
      .some((s: string) =>
        ["patient/Patient.r", "patient/Patient.rs", "patient/*.rs"].includes(s),
      )
  ) {
    try {
      const clinical = credentials.iss.replace(/\/+$/, "");
      const res: Response = await request(
        clinical + "/Patient/" + encodeURIComponent(grant.patient),
        { headers: authorize() },
      );
      const patient = await res.json();
      if (patient?.resourceType === "Patient") {
        const mrnId = (
          Array.isArray(patient.identifier) ? patient.identifier : []
        ).find(
          (i: any) =>
            typeof i?.value === "string" &&
            i.value &&
            i.type?.coding?.some((c: any) => c?.code === "MR"),
        );
        clinicalPatient = {
          mrnSystem: mrnId?.system,
          mrn: mrnId?.value,
          birthDate: patient.birthDate,
          gender: patient.gender,
        };
      }
    } catch {
      clinicalPatient = undefined;
    }
  }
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
      const clinical = credentials.iss.replace(/\/+$/, "");
      let next: string | undefined =
        clinical +
        "/DiagnosticReport?" +
        new URLSearchParams({ patient: grant.patient });
      const visited = new Set<string>();
      const reports: Report[] = [];
      let mismatches = 0,
        incompleteReports = false;
      while (next && visited.size < 50 && !visited.has(next)) {
        visited.add(next);
        const res: Response = await request(next, { headers: authorize() });
        const bundle = await res.json();
        if (bundle.resourceType !== "Bundle") throw Error();
        for (const { resource: r } of bundle.entry ?? []) {
          if (
            r?.resourceType === "OperationOutcome" &&
            r.issue?.some((i: { code: string }) => i.code === "incomplete")
          )
            incompleteReports = true;
          if (
            r?.resourceType !== "DiagnosticReport" ||
            ["cancelled", "entered-in-error"].includes(r.status)
          )
            continue;
          if (
            !patientMatches(
              r.subject?.reference,
              clinical + "/Patient/" + grant.patient,
              clinical,
            )
          ) {
            mismatches++;
            set({ reportMismatchTrace: get().calls.at(-1)?.traceId });
            continue;
          }
          reports.push({ ...r, traceId: get().calls.at(-1)?.traceId });
        }
        const link: string | undefined = bundle.link?.find(
          (l: { relation: string }) => l.relation === "next",
        )?.url;
        next = link ? new URL(link, next).href : undefined;
        set({ reports: [...reports], reportMismatches: mismatches });
      }
      if (next || incompleteReports)
        set({ reportStatus: "Some report pages could not be checked." });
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
  patient: string,
  resource: Study,
  bundle: { entry: { fullUrl?: string; resource?: Endpoint }[] },
  expected: string,
  fullUrl?: string,
  traceId?: string,
) {
  const uid = resource.identifier
    ?.find((id) => id.system === "urn:dicom:uid")
    ?.value?.replace(/^urn:oid:/, "");
  function resolve(ref: string) {
    return resolveEndpoint(ref, resource, bundle.entry, imaging) as
      Endpoint | undefined;
  }
  function chosenReference(source: Link) {
    for (const ref of source?.endpoint ?? []) {
      const target = ref.reference;
      if (!target) continue;
      const linked = resolve(target);
      if (
        linked?.resourceType === "Endpoint" &&
        linked.connectionType?.code === "dicom-wado-rs" &&
        linked.address
      )
        return target;
    }
  }
  function endpoint(source: Link) {
    const ref = chosenReference(source);
    return ref ? resolve(ref)?.address : undefined;
  }
  const wrongPatient = !patientMatches(
    resource.subject?.reference,
    expected,
    imaging,
  );
  const retrievable =
    !!uid &&
    !wrongPatient &&
    resource.status !== "entered-in-error" &&
    !!(endpoint(resource) || resource.series?.some((g) => endpoint(g)));
  return {
    imaging,
    patient,
    resource,
    uid,
    endpoint,
    resolve,
    chosenReference,
    retrievable,
    wrongPatient,
    fullUrl,
    traceId,
  };
}
export async function search() {
  resetRetrieval();
  evidence.clear();
  clearImages();
  set({
    studies: [],
    study: "0",
    series: "",
    instance: "",
    planned: 0,
    spot: [],
    inventory: [],
    coverage: [],
    pages: [],
    searchComplete: false,
  });
  progress(2, "Searching for studies…", true);
  const studies: ReturnType<typeof imagingStudy>[] = [];
  let incomplete = false;
  const totals: string[] = [];
  for (const { imaging, patient } of searches) {
    const before = studies.length;
    const visited = new Set<string>(),
      studyIds = new Set<string>();
    const totalsSeen = new Set<number>();
    let outcomeTrace: string | undefined,
      repeated = false;
    let pages = 0,
      wrongType = false,
      wrongSubject = false;
    const expectedPatient =
      patient.startsWith("http://") || patient.startsWith("https://")
        ? patient
        : imaging + "/Patient/" + patient;
    progress(2, "Searching " + imaging, true);
    let next: string | null =
      imaging +
      "/ImagingStudy?" +
      new URLSearchParams({
        patient,
        _include: "ImagingStudy:endpoint",
      });
    for (let page = 0; next && page < 50; page++) {
      if (visited.has(next)) break;
      visited.add(next);
      const response: Response = await request(next, { headers: authorize() });
      const bundle = await response.json();
      const rows = fhirChecks(
        bundle,
        response.headers.get("content-type") || "",
        expectedPatient,
        page + 1,
        totals.length + 1,
        imaging,
      );
      set((s) => ({
        pages: [
          ...s.pages,
          ...rows.map((r) => ({ ...r, requestId: s.calls.at(-1)?.traceId })),
        ],
      }));
      if (bundle.resourceType !== "Bundle")
        fail("Expected a FHIR search Bundle.");
      pages++;
      if (Number.isSafeInteger(bundle.total) && bundle.total >= 0)
        totalsSeen.add(bundle.total);
      wrongType ||= bundle.type !== "searchset";
      for (const { resource: r, fullUrl } of bundle.entry ?? []) {
        if (r?.resourceType === "ImagingStudy") {
          const match = imagingStudy(
            imaging,
            patient,
            r,
            bundle,
            expectedPatient,
            fullUrl,
            get().calls.at(-1)?.traceId,
          );
          wrongSubject ||= match.wrongPatient;
          if (match.uid) {
            if (studyIds.has(match.uid)) repeated = true;
            studyIds.add(match.uid);
          }
          studies.push(match);
        }
        if (
          r?.resourceType === "OperationOutcome" &&
          r.issue?.some((i: { code: string }) => i.code === "incomplete")
        )
          outcomeTrace = get().calls.at(-1)?.traceId;
      }
      const link: string | undefined = bundle.link?.find(
        (l: { relation: string }) => l.relation === "next",
      )?.url;
      next = link ? new URL(link, next).href : null;
    }
    const count = studies.length - before;
    const coverage = searchCoverage(
      {
        count,
        totals: [...totalsSeen],
        reported: !!outcomeTrace,
        repeated,
        continuation: next
          ? visited.has(next)
            ? "cycle"
            : "limit"
          : undefined,
      },
      totals.length + 1,
    );
    incomplete ||= coverage.result !== "Passed";
    set((s) => ({
      coverage: [
        ...s.coverage,
        { ...coverage, requestId: outcomeTrace ?? s.calls.at(-1)?.traceId },
      ],
    }));
    const issues = [
      wrongType ? "Expected a searchset Bundle." : "",
      wrongSubject
        ? "A study subject differs from the requested patient. Check the patient namespace."
        : "",
    ].filter(Boolean);
    set((s) => ({
      inventory: [
        ...s.inventory,
        {
          title: "Search " + (s.inventory.length + 1),
          detail:
            studies.length -
            before +
            (studies.length - before === 1 ? " study on " : " studies on ") +
            pages +
            (pages === 1 ? " page · " : " pages · ") +
            (patient.includes("/") ? "patient URL" : "local patient ID") +
            ". " +
            issues.join(" "),
          review: !!issues.length,
          requestId: s.calls.at(-1)?.traceId,
        },
      ],
    }));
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
  set({ searchComplete: !incomplete });
  if (!studies.length) {
    const message = incomplete
      ? "Incomplete search. Try again later."
      : "No studies for this sample patient.";
    set({ message, status: message });
    return;
  }
  const first = studies.findIndex((s) => s.retrievable);
  set({ studies, study: String(Math.max(0, first)) });
  await previewStudy();
}
type RetrievalTarget = Pick<typeof initial, "study" | "series" | "instance">;

export async function previewStudy(study = get().study) {
  const selected = get().studies[+study];
  if (!selected) return;
  const groups = selected.resource.series ?? [];
  const i = groups.findIndex(
    (g) =>
      g.uid && (selected.endpoint(g) || selected.endpoint(selected.resource)),
  );
  await retrieve({
    study,
    series: groups.length > 1 && i >= 0 ? String(i) : "",
    instance: "",
  });
}

export async function loadSeries(index: number) {
  const { study } = get();
  await retrieve({ study, series: String(index), instance: "" });
}

export function select(series: string, instance: string) {
  set({ series, instance, error: "", retry: null });
  if (!get().pixels) progress(3, "Select Retrieve to load these images.", true);
}
function studyPath(
  base: string | undefined,
  uid: string,
  s?: Series,
  i?: Instance,
) {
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

const evidence = new Map<string, Evidence>();
function targets() {
  return get()
    .studies.filter((s) => !s.wrongPatient)
    .map(({ imaging, patient, uid, resource, endpoint, retrievable }) => {
      // Withdrawn studies remain search matches, never retrieval targets.
      if (!retrievable)
        return {
          imaging,
          patient,
          uid,
          lastUpdated: resource.meta?.lastUpdated,
          groups: [],
        };
      function address(base?: string) {
        if (!base || !uid) return;
        try {
          return studyPath(base, uid);
        } catch {
          return;
        }
      }
      const root = endpoint(resource);
      const acsn = resource.identifier?.find?.(
        (id) => id?.value && id.type?.coding?.some?.((c) => c?.code === "ACSN"),
      );
      return {
        imaging,
        patient,
        uid,
        lastUpdated: resource.meta?.lastUpdated,
        root: address(root),
        accession: acsn?.value ?? studyLabel(resource, 0).accession,
        accessionSystem: acsn?.system,
        started: resource.started,
        groups: (resource.series ?? []).map((group) => ({
          ...group,
          address: address(endpoint(group) || root),
        })),
      };
    });
}
function checkContext(): CheckContext | undefined {
  if (!credentials?.iss) return;
  const endpoints = get().grantContext;
  if (!endpoints.length) return;
  return {
    iss: credentials.iss,
    clinicalDiscovery,
    endpoints,
    clinicalPatient,
  };
}
export function plannedChecks() {
  return planChecks(targets(), evidence, undefined, checkContext()).map(
    (c) => ({
      title: c.title,
      area: c.area,
      recommended: c.recommended,
      skip: c.skip,
      fhir: c.accept === "application/fhir+json",
      pagination: !!c.paging,
      variant: c.variant,
      prior: c.address
        ? evidence.get(
            c.variant ? evidenceKey(c.address, c.accept!) : c.address,
          )
        : undefined,
      sample: c.sample,
    }),
  );
}
export function fileChecks() {
  return [...new Set(evidence.values())].flatMap((x) =>
    x.metrics ? [x.metrics] : [],
  );
}
export async function runChecks() {
  if (get().busy || get().planned) return;
  const plan = planChecks(targets(), evidence, undefined, checkContext());
  set({ busy: true, planned: plan.length, spot: [], checking: "Planning" });
  try {
    await runRetrievalChecks(
      plan,
      evidence,
      async (address, accept, title) => {
        const isDiscovery = address.endsWith(
          "/.well-known/smart-configuration",
        );
        const target = isDiscovery
          ? url(address).href
          : trusted(address, "your access token");
        const operation =
          (isDiscovery
            ? "Discovery · "
            : accept === "application/fhir+json"
              ? "FHIR · "
              : "WADO-RS · ") + title;
        const response = await capture(
          target,
          {
            headers: isDiscovery
              ? { Accept: accept }
              : { ...authorize(), Accept: accept },
          },
          operation,
          0,
        );
        return { response, traceId: traces.get(response)! };
      },
      (spot, checking) => set({ spot, checking }),
    );
  } catch {
    set((s) => ({
      spot: [
        ...s.spot,
        {
          title: s.checking,
          source: "Skipped",
          review: true,
          detail:
            "Checks stopped. Check the address, destination approval and network access. Remaining operations are untested.",
        },
      ],
    }));
  } finally {
    set({ busy: get().retrieval.active, checking: "" });
  }
}

// Retain only the verdict, never the payload or token. Reading headers here
// also covers parts beyond the preview's 100-object display limit.
async function rememberRetrieval(
  accept: string,
  address: string,
  response: Response,
  bytes: Uint8Array<ArrayBuffer>,
  objects: Part[],
  index: number,
  { study, series, instance }: RetrievalTarget,
  signal: AbortSignal,
) {
  const { studies } = get();
  const { resource, endpoint, uid } = studies[+study];
  if (!uid) return;
  const groups = resource.series ?? [];
  const group =
    series !== ""
      ? groups[+series]
      : !endpoint(resource)
        ? groups.filter((g) => endpoint(g))[index]
        : undefined;
  const expected = group
    ? [
        instance !== ""
          ? {
              ...group,
              instance: group.instance?.slice(+instance, +instance + 1),
            }
          : group,
      ]
    : groups;
  const status = response.status,
    requestId = traces.get(response);
  try {
    const result: Evidence = {
      accepted: accept,
      status,
      requestId,
      ...(status === 200
        ? compareInventory(
            bytes,
            response.headers.get("content-type") || "",
            uid,
            expected,
            objects,
            {
              accession: studyLabel(resource, 0).accession,
              started: resource.started,
            },
          )
        : {
            review: true,
            detail:
              "Incomplete response. The preview cannot confirm the full inventory.",
          }),
    };
    if (
      instance !== "" &&
      status === 200 &&
      !result.review &&
      (accept === variants.compressed || accept === variants.native)
    )
      result.digest = await digest(objects[0].bytes);
    if (signal.aborted) return;
    evidence.set(address, result);
    if (instance !== "") evidence.set(evidenceKey(address, accept), result);
  } catch {
    if (signal.aborted) return;
    evidence.set(address, {
      status,
      requestId,
      review: true,
      detail: "Unable to read one or more DICOM headers.",
    });
  }
}

function paths(target: RetrievalTarget) {
  const { uid, resource, endpoint } = get().studies[+target.study];
  if (!uid) fail("Study identifier missing. Check urn:dicom:uid.");
  const root = endpoint(resource);
  const series =
    target.series === "" ? undefined : resource.series?.[Number(target.series)];
  if (series)
    return [
      studyPath(
        endpoint(series) || root,
        uid,
        series,
        target.instance === ""
          ? undefined
          : series.instance?.[Number(target.instance)],
      ),
    ];
  if (root) return [studyPath(root, uid)];
  if (!resource.series?.length)
    fail("The study has neither a retrieval endpoint nor any series.");
  return resource.series
    .filter((s) => endpoint(s))
    .map((s) => studyPath(endpoint(s), uid, s));
}
type Stack = Pick<
  typeof initial,
  "parts" | "loadedSeries" | "partial" | "encoding"
> & { detail: string };
const cache = new ByteCache<Stack>();
let generation = 0;
let controller: AbortController | undefined;
function resetRetrieval() {
  generation++;
  controller?.abort();
  controller = undefined;
  cache.clear();
  set({ retrieval: initial.retrieval, displayedWorkflow: undefined });
}

function previewTarget({ study, series }: RetrievalTarget) {
  const groups = get().studies[+study].resource.series ?? [];
  const index = series !== "" ? +series : groups.length === 1 ? 0 : -1;
  const group = groups[index];
  const mid = previewIndex(group?.instance?.length ?? 0);
  if (mid === undefined || !group.uid || !group.instance?.[mid]?.uid) return;
  return { study, series: String(index), instance: String(mid) };
}

export function hasCachedSeries(studyIndex: string, seriesUid: string) {
  const { studies, encoding } = get();
  const selected = studies[+studyIndex];
  if (!selected?.retrievable || !selected.uid) return false;
  const whole = cache.get(
    JSON.stringify([selected.imaging, selected.uid, "*", encoding]),
  );
  if (whole?.loadedSeries.includes(seriesUid)) return true;
  return Boolean(
    cache.get(
      JSON.stringify([selected.imaging, selected.uid, seriesUid, encoding]),
    ),
  );
}

export function cancelRetrieval() {
  const {
    retrieval,
    study,
    loadedStudy,
    parts,
    studies,
    previewOnly,
    checking,
    displayedWorkflow,
    steps,
  } = get();
  if (!retrieval.active) return;
  generation++;
  controller?.abort();
  controller = undefined;
  const visible = loadedStudy === study && parts.length > 0;
  const group = studies[+study].resource.series?.find(
    (g) => g.uid === parts[0]?.header?.series,
  );
  if (!visible) clearImages();
  set({
    cancelled: true,
    retrieval: initial.retrieval,
    busy: !!checking,
    error: "",
    retry: null,
    displayedWorkflow: undefined,
    steps:
      visible && displayedWorkflow
        ? displayedWorkflow.steps
        : steps.filter((step) => !step.active),
    status: cancellationStatus(
      visible,
      previewOnly ? group?.instance?.length : undefined,
    ),
  });
}

export function retrievePreviewOnly() {
  const { study, series, retrieval } = get();
  // Keep the small request already underway and opt out of the full download.
  if (retrieval.stage === "preview") {
    set({ retrieval: { ...retrieval, stage: "only" } });
    return;
  }
  return retrieve({ study, series, instance: "" }, true);
}

export async function retrieve(
  { study, series, instance }: RetrievalTarget = get(),
  onlyPreview = false,
) {
  const target = { study, series, instance };
  const preview = instance === "" ? previewTarget(target) : undefined;
  if (onlyPreview && !preview) return;
  const id = ++generation;
  controller?.abort();
  controller = new AbortController();
  const { signal } = controller;
  const { studies, encoding, steps, status, displayedWorkflow } = get();
  const selected = studies[+study];
  const group = series === "" ? undefined : selected.resource.series?.[+series];
  const key = (uid: string) =>
    JSON.stringify([selected.imaging, selected.uid, uid, encoding]);
  const whole =
    selected.retrievable && instance === "" ? cache.get(key("*")) : undefined;
  const cached = onlyPreview
    ? undefined
    : whole && (!group || whole.loadedSeries.includes(group.uid))
      ? whole
      : selected.retrievable && group && instance === ""
        ? cache.get(key(group.uid))
        : undefined;
  const title = studyLabel(selected.resource, +study).title;
  const description =
    group?.description?.replace(/^SYNTHETIC: /i, "") ||
    "Series " + (+series + 1);
  const label = group
    ? description.startsWith(title + " / ")
      ? description
      : title + " / " + description
    : study === get().loadedStudy
      ? "whole study"
      : title;
  const retrieval: Retrieval = {
    active: true,
    kind: instance !== "" ? "custom" : group ? "series" : "study",
    targetStudy: study,
    stage: preview ? (onlyPreview ? "only" : "preview") : undefined,
    label,
    loadedBytes: 0,
  };
  try {
    set({
      ...target,
      cancelled: false,
      error: "",
      retry: null,
      busy: !cached || !!get().checking,
      retrieval: cached ? initial.retrieval : retrieval,
      displayedWorkflow:
        displayedWorkflow ??
        (steps.length === labels.length && steps.every((step) => !step.active)
          ? { steps, status }
          : undefined),
    });
    if (cached) {
      progress(3, "From memory");
      openStack(target, cached, group?.uid);
      return;
    }
    const cacheKey = key(group?.uid ?? "*");
    const current = get();
    const header = current.parts[0]?.header;
    const previewGroup = preview && selected.resource.series?.[+preview.series];
    const alreadyVisible =
      preview &&
      current.previewOnly &&
      current.loadedStudy === study &&
      header?.series === previewGroup?.uid &&
      header?.sop === previewGroup?.instance?.[+preview.instance]?.uid;
    if (preview && selected.retrievable && !alreadyVisible) {
      try {
        await fetchImages(preview, signal, cacheKey, target);
      } catch (error) {
        // Instance-level WADO may be unsupported. Only the full request is required.
        if (signal.aborted) throw error;
        onlyPreview = get().retrieval.stage === "only";
        if (onlyPreview) throw error;
      }
      signal.throwIfAborted();
      if (get().retrieval.stage === "only") return;
    }
    if (onlyPreview) return;
    if (preview) set({ retrieval: { ...retrieval, stage: "full" } });
    await fetchImages(target, signal, cacheKey);
  } catch (error) {
    if (id !== generation) return;
    if (study !== get().loadedStudy) clearImages();
    set({
      error:
        error instanceof Error && !(error instanceof TypeError)
          ? error.message
          : "Could not reach the service. Check the address and browser access settings.",
      status: "Retrieval stopped",
      retry: () => retrieve(target, onlyPreview),
    });
  } finally {
    if (id === generation) {
      controller = undefined;
      set({
        retrieval: initial.retrieval,
        displayedWorkflow: undefined,
        busy: !!get().checking,
      });
    }
  }
}

async function fetchImages(
  target: RetrievalTarget,
  signal: AbortSignal,
  cacheKey: string,
  previewFor?: RetrievalTarget,
) {
  const selected = get().studies[+target.study];
  if (selected && !selected.retrievable) {
    clearImages();
    set(target);
    const message = selected.wrongPatient
      ? "Patient reference missing or different. Image retrieval blocked."
      : !selected.uid
        ? "No study UID. Image retrieval blocked."
        : selected.resource.status === "entered-in-error"
          ? "This study is marked entered in error."
          : "Study metadata is available without an image retrieval link.";
    set({ message, status: message });
    return;
  }
  progress(3, "Resolving image addresses…", true);
  const urls = paths(target);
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
  const found: Part[] = [];
  let remaining = 128 * 1024 * 1024;
  const { series, instance } = target;
  const groups = selected.resource.series ?? [];
  const group = series === "" ? undefined : groups[+series];
  const item = instance === "" ? undefined : group?.instance?.[+instance];
  const warnings = new Set<string>();
  if (
    !group &&
    !selected.endpoint(selected.resource) &&
    urls.length < groups.length
  )
    warnings.add("Some series have no retrieval endpoint.");
  let partial = false;
  let downloaded = 0,
    lastUpdate = -Infinity;
  for (const [index, u] of urls.entries()) {
    const response = await request(u, {
      signal,
      headers: { ...authorize(), Accept: accept },
    });
    partial ||= response.status === 206;
    signal.throwIfAborted();
    const traceId = traces.get(response);
    const length = Number(response.headers.get("Content-Length"));
    const totalBytes =
      urls.length === 1 &&
      length > 0 &&
      !response.headers.has("Content-Encoding")
        ? length
        : undefined;
    if (totalBytes) set({ retrieval: { ...get().retrieval, totalBytes } });
    let bytes: Uint8Array<ArrayBuffer> | undefined;
    let objects: Part[];
    try {
      bytes = await readLimited(response, remaining, (size) => {
        signal.throwIfAborted();
        const now = performance.now();
        if (now - lastUpdate < 70 && size !== totalBytes) return;
        lastUpdate = now;
        set({
          retrieval: { ...get().retrieval, loadedBytes: downloaded + size },
        });
      });
      signal.throwIfAborted();
      if (!bytes)
        fail(
          "This download exceeded 128 MiB. Select a smaller series or an instance.",
        );
      downloaded += bytes.length;
      remaining -= bytes.length;
      objects = multipart(bytes, response.headers.get("content-type") || "");
    } catch (error) {
      if (!signal.aborted)
        evidence.set(u, {
          requestId: traceId,
          status: response.status,
          review: true,
          detail: "The preview could not read a complete multipart response.",
        });
      throw error;
    }
    await rememberRetrieval(
      accept,
      u,
      response,
      bytes,
      objects,
      index,
      target,
      signal,
    );
    signal.throwIfAborted();
    const inventory = evidence.get(u)?.metrics;
    if (
      inventory &&
      (inventory.extra || inventory.missing || inventory.duplicates)
    )
      warnings.add(
        "The downloaded files differ from the FHIR instance list. See Instance inventory in the server conformance report.",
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
      calls: s.calls.map((call) =>
        call.traceId === traceId
          ? { ...call, response: { ...call.response, body: info } }
          : call,
      ),
    }));
    for (const part of objects) found.push({ ...part, traceId });
  }
  if (!found.length) fail("No DICOM objects returned.");
  if (previewFor && found.length !== 1) fail("Expected one preview instance.");
  const parts = orderImages(
    found,
    selected.uid!,
    groups,
    group?.uid,
    item?.uid,
  );
  const expected = item
    ? 1
    : group
      ? group.instance?.length
      : (selected.resource.numberOfInstances ??
        groups.reduce((n, g) => n + (g.instance?.length || 0), 0));
  if (partial)
    warnings.add("The server returned a partial response (HTTP 206).");
  if (expected && expected !== parts.length)
    warnings.add(
      "Received " + parts.length + " of " + expected + " expected instances.",
    );
  // Only reuse complete stacks, never a custom single-instance response.
  const received = new Map<string, Set<string>>();
  for (const { header } of parts) {
    const uid = header!.series!;
    if (!received.has(uid)) received.set(uid, new Set());
    received.get(uid)!.add(header!.sop!);
  }
  const loadedSeries = groups
    .filter((g) => {
      const ids = received.get(g.uid);
      return (
        ids &&
        !item &&
        !partial &&
        ids.size >= (g.numberOfInstances ?? 0) &&
        (g.instance ?? []).every((i) => ids.has(i.uid))
      );
    })
    .map((g) => g.uid);
  const stack: Stack = {
    parts,
    loadedSeries,
    encoding: syntax,
    partial: [...warnings].join(" "),
    detail:
      parts.length +
      " DICOM object" +
      (parts.length === 1 ? "" : "s") +
      (partial ? " · Partial response" : ""),
  };
  // Parts are subarrays retaining the full multipart buffers.
  if (cacheableStack(instance, partial, warnings.size))
    cache.put(cacheKey, stack, downloaded);
  openStack(previewFor ?? target, stack, group?.uid, !!previewFor);
}

function openStack(
  target: RetrievalTarget,
  result: Stack,
  seriesUid?: string,
  previewOnly = false,
) {
  const { detail, ...images } = result;
  const stack = {
    ...target,
    ...images,
    previewOnly,
    loadedStudy: target.study,
  };
  const { parts } = stack;
  progress(4, detail);
  const uid = seriesUid ?? parts[0].header?.series;
  const start = parts.findIndex((p) => p.header?.series === uid);
  const end = parts.findLastIndex((p) => p.header?.series === uid);
  const current = get();
  const sop =
    current.previewOnly && current.loadedStudy === target.study
      ? current.parts[0]?.header?.sop
      : undefined;
  const match = sop
    ? parts.findIndex(
        (p) =>
          p.header?.sop === sop &&
          (!seriesUid || p.header.series === seriesUid),
      )
    : -1;
  const middle =
    match >= 0 ? match : Math.max(0, Math.floor((start + end) / 2));
  const preview = decodeWithInfo(parts[middle], 0, activeWindow(parts[middle]));
  if (previewOnly && !preview) fail("Instance preview unavailable.");
  if (preview) showImage(middle, 0, preview, stack);
  else {
    for (const [i, p] of parts.entries()) {
      if (i === middle) continue;
      const alt = decodeWithInfo(p, 0, activeWindow(p));
      if (alt) {
        showImage(i, 0, alt, stack);
        return;
      }
    }
    showImage(0, 0, undefined, stack);
  }
}
function activeWindow(part: Part) {
  const { parts, frame, windowLevel } = get();
  const current = parts[frame]?.header;
  if (
    current?.series &&
    current.series === part.header?.series &&
    current.study === part.header.study
  )
    return windowLevel;
}

export function setWindowLevel(next: WindowLevel | undefined) {
  const { parts, frame, frameIndex, windowInfo } = get();
  if (!windowInfo?.isMonochrome) return;
  const info = decodeWithInfo(parts[frame], frameIndex, next);
  if (info) set({ windowLevel: next, pixels: info.pixels });
}

export function display(frame: number, frameIndex = 0) {
  const part = get().parts[frame];
  showImage(
    frame,
    frameIndex,
    decodeWithInfo(part, frameIndex, activeWindow(part)),
  );
}

function showImage(
  frame: number,
  frameIndex: number,
  info: DecodedInfo | undefined,
  stack?: RetrievalTarget &
    Pick<typeof initial, "parts" | "loadedSeries" | "partial">,
) {
  const data = info?.pixels;
  const part = (stack?.parts ?? get().parts)[frame];
  progress(
    5,
    data ? data.width + " × " + data.height + " pixels" : "Preview unavailable",
    !data,
  );
  set({
    ...stack,
    frame,
    windowLevel: activeWindow(part),
    windowInfo: info && {
      defaultWindow: info.defaultWindow,
      modality: info.modality,
      isMonochrome: info.isMonochrome,
    },
    pixels: data,
    frameIndex,
    status: data ? "Image opened." : "File retrieved. Preview unavailable.",
    message: data
      ? ""
      : "File retrieved. Preview supports unsigned 16-bit grayscale and 8-bit RGB in Explicit VR Little Endian, plus single-frame RLE.",
  });
}
function clearImages() {
  set({
    parts: [],
    previewOnly: false,
    cancelled: false,
    loadedStudy: "",
    windowInfo: undefined,
    windowLevel: undefined,
    pixels: undefined,
    frame: 0,
    frameIndex: 0,
    loadedSeries: [],
    partial: "",
    message: "No study loaded",
  });
}
function restoreAttempt() {
  const pending = history.state?.pending;
  history.replaceState(null, "", "/client");
  if (pending && sessionStorage.getItem("viewer-" + pending))
    void task(() => resume(pending));
}
if (query.has("code") || query.has("error")) {
  history.replaceState(null, "", "/client");
  void task(resume);
} else if (!sharedPath && !review && !setupId && !selectedIdentity)
  restoreAttempt();
window.addEventListener("pageshow", (e) => {
  if (e.persisted && history.state?.pending) {
    set({ busy: false, authorizing: "" });
    restoreAttempt();
  }
});
