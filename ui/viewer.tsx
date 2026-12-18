import {
  progressText,
  type Retrieval as RetrievalState,
} from "./retrieval-progress";
import { Copy, Exchange, StudyDetails, ClinicalReport } from "./study-details";
import { StudyLabel, StudyPicker } from "./study-picker";
import { Featured, IdentityTools, Share, Submission } from "./sharing";
import {
  review,
  reviewKey,
  sharedPath,
  selectedIdentity,
  setupId,
  api,
} from "./library";
import { expectedRefusal } from "./transfer";
import { connections, method } from "./connections";
import { ServerReport } from "./server-report";
import { connectionReport } from "./connection-report";
import { activityURL } from "./saved";
import { Footer } from "./footer";
import { Edition, SlicePrint } from "./art";
import type { Algorithm } from "./client-key";
import { Header } from "./header";
import { createRoot } from "react-dom/client";
import { useState, useEffect, useLayoutEffect, useRef } from "react";
import {
  useViewer,
  runChecks,
  hasCachedSeries,
  set,
  recalled,
  demo,
  preset,
  defaultScope,
  rememberConnection,
  checkSetup,
  clinicalBase,
  startWithPicker,
  switchServer,
  registerOnly,
  registrationDetails,
  redirect,
  task,
  connect,
  search,
  retrieve,
  cancelRetrieval,
  retrievePreviewOnly,
  previewStudy,
  loadSeries,
  get,
  select,
  display,
  setWindowLevel,
  labels,
} from "./viewer-store";

const ig = "https://build.fhir.org/ig/argonautproject/smart-imaging/en/";
const spec = ig + "specification.html#";
const smart = "https://hl7.org/fhir/smart-app-launch/";
function Setup() {
  const { iss, backend, signed, alg, scope, busy, override, useKeyURL } =
    useViewer();
  const { identity, sharedId } = useViewer();
  const [revision, bump] = useState(0);
  const [ring, showRing] = useState<any>();
  const [metadata, update] = useState<any>();
  useEffect(() => {
    let current = true;
    update(undefined);
    if (!URL.canParse(iss)) return;
    const delay = setTimeout(() => {
      registrationDetails()
        .then((v) => {
          if (current) {
            update(v.metadata);
            showRing(v.ring);
            if (identity !== "shared" && v.ring) {
              const active = v.ring.keys.find((k: any) =>
                v.ring.active.includes(k.kid),
              );
              if (active && active.alg !== alg) set({ alg: active.alg });
            }
          }
        })
        .catch((e) => {
          if (current) set({ error: e.message });
        });
    }, 200);
    return () => {
      current = false;
      clearTimeout(delay);
    };
  }, [iss, backend, signed, alg, scope, identity, revision]);
  const keyURL = ring && location.origin + ring.url;
  const registration =
    keyURL && useKeyURL
      ? { ...metadata, jwks: undefined, jwks_uri: keyURL }
      : metadata;
  const keys = metadata?.jwks && JSON.stringify(metadata.jwks, null, 2);
  return (
    <section className="setupdetail">
      <label>
        Requested scopes
        <textarea
          className="scope-list"
          rows={backend ? 1 : 4}
          spellCheck={false}
          disabled={busy}
          required
          value={scope}
          onChange={(e) => set({ scope: e.target.value })}
        />
      </label>
      <p>
        <a target="_blank" rel="noreferrer" href={spec + "imaging-permissions"}>
          Spec · Imaging permissions ↗
        </a>
      </p>
      {!backend && (
        <>
          <b>Exact redirect URI</b>
          <div className="copy">
            <code id="redirect">{redirect}</code>
            <Copy value={redirect} label="Copy URI" />
          </div>
          <p>
            Register <code>authorization_code</code>, response type{" "}
            <code>code</code> and PKCE S256.{" "}
            {signed
              ? "The client also signs the token request."
              : "Set token endpoint authentication to none. No client secret is used."}{" "}
            <a
              href={smart + "app-launch.html"}
              target="_blank"
              rel="noreferrer"
            >
              Spec · SMART launch ↗
            </a>
          </p>
        </>
      )}
      {signed && (
        <>
          {backend && (
            <p>
              Use <code>client_credentials</code> and agree on permitted test
              patients with the operator.{" "}
              <a
                href={smart + "backend-services.html"}
                target="_blank"
                rel="noreferrer"
              >
                Spec · Backend Services ↗
              </a>
            </p>
          )}
          <label>
            Signing algorithm
            <select
              disabled={busy || identity !== "shared"}
              id="alg"
              value={alg}
              onChange={(e) =>
                set({
                  alg: e.target.value as Algorithm,
                  client: recalled(
                    iss,
                    backend,
                    signed,
                    e.target.value as Algorithm,
                  ),
                  debugLink: "",
                })
              }
            >
              <option>RS384</option>
              <option>ES384</option>
              <option>ES256</option>
            </select>
          </label>
          <p>
            Register <code>private_key_jwt</code> and the public key set below.{" "}
            The reference service signs client assertions. Your browser
            exchanges them directly with the token endpoint.{" "}
            {identity === "shared" && (
              <strong>
                Anyone can use the shared identity. Register it only for
                synthetic test access.
              </strong>
            )}{" "}
            <a
              target="_blank"
              rel="noreferrer"
              href={smart + "client-confidential-asymmetric.html"}
            >
              Spec · public key set ↗
            </a>
          </p>
          {keys ? (
            <>
              {!sharedId && (
                <IdentityTools
                  id={identity}
                  alg={alg}
                  choose={(id, next) => {
                    set({
                      identity: id,
                      alg: next as Algorithm,
                      useKeyURL: true,
                      ...(id !== identity
                        ? { client: "", profileId: "", debugLink: "" }
                        : {}),
                    });
                    bump((n) => n + 1);
                  }}
                />
              )}
              <textarea
                id="jwks"
                aria-label="Public JWKS"
                value={keys}
                rows={6}
                readOnly
              />
              <div className="row">
                <Copy value={keys} label="Copy JWKS" />
                <a
                  download="jwks.json"
                  href={
                    "data:application/json;charset=utf-8," +
                    encodeURIComponent(keys)
                  }
                >
                  Save JWKS
                </a>
              </div>
              <label>
                Public JWKS URL
                <input
                  readOnly
                  value={keyURL}
                  onFocus={(e) => e.currentTarget.select()}
                />
              </label>
              <Copy value={keyURL} label="Copy JWKS URL" />
              <p className="hint">
                The URL stays the same across browsers and key changes.
                {location.protocol === "http:" &&
                  " Local URLs work only where this server is reachable."}
              </p>
              <label>
                Signing keys for dynamic registration and JSON
                <select
                  disabled={busy}
                  value={useKeyURL ? "url" : "inline"}
                  onChange={(e) => set({ useKeyURL: e.target.value === "url" })}
                >
                  <option value="inline">Include public keys (jwks)</option>
                  <option value="url">Use public URL (jwks_uri)</option>
                </select>
              </label>
            </>
          ) : (
            <p>Enter a clinical FHIR base to prepare a key.</p>
          )}
        </>
      )}
      {metadata && (
        <details>
          <summary>Registration JSON</summary>
          <pre>{JSON.stringify(registration, null, 2)}</pre>
          <Copy
            value={JSON.stringify(registration, null, 2)}
            label="Copy JSON"
          />
        </details>
      )}
      <details>
        <summary>Use a specific imaging server</summary>
        <label>
          Imaging FHIR base
          <input
            type="url"
            id="override"
            disabled={busy}
            value={override}
            onChange={(e) => set({ override: e.target.value })}
          />
        </label>
        <p>
          Leave this empty to search all advertised imaging services. Set it
          only to test a particular service.{" "}
          <a target="_blank" rel="noreferrer" href={spec + "discovery-app"}>
            Spec · SMART discovery ↗
          </a>
        </p>
      </details>
      <p>
        If a request goes to a different origin, confirm the destination for
        this connection.{" "}
        <a target="_blank" rel="noreferrer" href={spec + "app-token-handling"}>
          Spec · How tokens cross servers ↗
        </a>
      </p>
    </section>
  );
}
function ServerPicker({
  cancel,
  choose,
}: {
  cancel: () => void;
  choose: (base: string) => void;
}) {
  const iss = useViewer((s) => s.iss);
  const [base, edit] = useState(preset(iss) ? "" : iss);
  const [problem, fail] = useState("");
  const [saved] = useState(() => {
    try {
      return connections();
    } catch {
      return [];
    }
  });
  return (
    <div className="server-picker">
      <div className="row client-target">
        <h2>Choose a server</h2>
        <button type="button" onClick={cancel}>
          Cancel
        </button>
      </div>
      <button
        type="button"
        className="server-choice"
        onClick={() => choose(demo)}
      >
        Reference sandbox<span>Built-in sample patients</span>
      </button>
      <Featured />
      {saved.length > 0 && (
        <>
          <b>Saved connections</b>
          {saved.map((c) => (
            <a
              className="server-choice"
              href={"/client?connection=" + c.id}
              key={c.id}
            >
              {c.name}
              <span>
                {method(c)} · {c.iss}
              </span>
            </a>
          ))}
        </>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          try {
            choose(clinicalBase(base.trim()));
          } catch {
            fail(
              "Enter an HTTPS or loopback FHIR base without credentials, a query or a fragment.",
            );
          }
        }}
      >
        <label>
          Clinical FHIR base URL
          <input
            autoFocus
            required
            type="url"
            id="iss"
            placeholder="https://ehr.example.org/fhir"
            spellCheck={false}
            value={base}
            onChange={(e) => {
              edit(e.target.value);
              fail("");
            }}
          />
        </label>
        {problem && <p role="alert">{problem}</p>}
        <button className="primary" id="choose-server">
          Continue to client setup →
        </button>
      </form>
    </div>
  );
}

function ConnectionName() {
  const { profileName, iss, connectionMode } = useViewer();
  return (
    <>
      {profileName || (preset(iss) ? "Reference sandbox" : "External server")} ·{" "}
      {connectionMode}
    </>
  );
}

function Connection() {
  const {
    scope,
    iss,
    backend,
    signed,
    alg,
    client,
    patient,
    independentPatient,
    busy,
    connected,
    connectionMode,
    override,
    debugLink,
    error,
  } = useViewer();
  const settings = useViewer();
  const { profileName, profileId, saveStatus, identity, sharedId } = settings;
  const authorizing = useViewer((s) => s.authorizing);
  const [configuring, configure] = useState(!!selectedIdentity);
  const [picking, pick] = useState(startWithPicker);
  const [editing, edit] = useState<(() => void) | null>(null);
  useEffect(() => {
    if (!connected) edit(null);
  }, [connected]);
  const [dynamic, dyn] = useState(false);
  const builtIn = preset(iss);
  const changeBase = (value: string) => {
    pick(false);
    if (value === iss) return;
    switchServer();
    dyn(false);
    const local = preset(value);
    set({
      iss: value,
      sharedId: "",
      preview: false,
      identity: "shared",
      saveStatus: "",
      profileName: "",
      profileId: "",
      backend,
      signed,
      alg,
      client: recalled(value, backend, signed, alg),
      scope: defaultScope(value, backend),
      override: "",
      debugLink: "",
      patient: local ? "sam-example" : "",
      independentPatient:
        local && /\/(independent|mixed)\//.test(value) ? "ris-987" : "",
      error: "",
    });
    configure(false);
  };
  const step = picking ? 0 : connected && !editing ? 2 : 1;
  return (
    <section
      className={"card connection" + (step === 2 ? " established" : "")}
      id="connection"
      aria-label="Server connection"
    >
      <ol className="connection-steps" aria-label="Connection progress">
        {["Server", "Client setup", connected ? "Connected" : "Connect"].map(
          (label, i) => (
            <li
              key={i}
              aria-current={i === step ? "step" : undefined}
              className={i < step ? "complete" : ""}
            >
              <span aria-hidden="true">
                {i < step || step === 2 ? "✓" : i + 1}
              </span>
              {label}
            </li>
          ),
        )}
      </ol>
      {settings.preview && (
        <p role="status">
          <strong>Organizer preview</strong> · Connecting sends requests to the
          listed server. This preview does not publish the connection.
        </p>
      )}
      {sharedId && (
        <p>
          {backend
            ? "Anyone with an approved link can request backend access. "
            : ""}
          The organizer and submitter can see operation names, response statuses
          and flow IDs.
        </p>
      )}
      {step === 2 &&
        !sharedId &&
        (!builtIn || override.trim()) &&
        (!signed || identity === "shared") && (
          <Share settings={settings} key={[client, iss, profileId].join()} />
        )}
      {step === 2 ? (
        <div className="row client-target">
          <div>
            <b>
              <ConnectionName />
            </b>
            <code className="selected-server">{iss}</code>
          </div>
          <button
            type="button"
            id="edit-connection"
            disabled={busy}
            onClick={() => {
              const snapshot = {
                iss,
                identity,
                useKeyURL: settings.useKeyURL,
                profileName,
                profileId,
                saveStatus,
                client,
                signed,
                alg,
                scope,
                backend,
                patient,
                independentPatient,
                override,
                debugLink,
              };
              edit(() => () => set(snapshot));
            }}
          >
            Edit connection
          </button>
        </div>
      ) : picking ? (
        <ServerPicker cancel={() => pick(false)} choose={changeBase} />
      ) : (
        <form
          id="form"
          aria-busy={!!authorizing}
          onSubmit={(e) => {
            e.preventDefault();
            if (!dynamic && (builtIn || client.trim())) task(connect);
          }}
        >
          <div className="row client-target">
            <h2>{editing ? "Edit connection" : "Connect to a server"}</h2>
            {editing && (
              <button
                type="button"
                id="cancel-edit"
                onClick={() => {
                  editing();
                  edit(null);
                  dyn(false);
                  configure(false);
                }}
              >
                Cancel
              </button>
            )}
          </div>
          <div className="server-summary">
            <div>
              <b>
                {builtIn
                  ? profileName || "Reference sandbox"
                  : profileName || "External server"}
              </b>
              <code>{iss}</code>
            </div>
            <button
              type="button"
              id="change-server"
              disabled={busy}
              onClick={() => pick(true)}
            >
              Change server
            </button>
          </div>
          <label>
            Access method
            <select
              id="mode"
              value={backend ? "backend" : signed ? "confidential" : "patient"}
              disabled={busy}
              onChange={(e) => {
                const b = e.target.value === "backend",
                  s = e.target.value !== "patient";
                set({
                  backend: b,
                  profileId: "",
                  profileName: "",
                  saveStatus: "",
                  signed: s,
                  client: recalled(iss, b, s, alg, identity),
                  scope: defaultScope(iss, b),
                  error: "",
                  debugLink: "",
                });
                configure(false);
                dyn(false);
              }}
            >
              <option value="patient">Public app</option>
              <option value="confidential">Confidential app</option>
              <option value="backend">Backend Services</option>
            </select>
          </label>
          <p className="mode-note">
            {backend
              ? "Use client credentials with a signed token request. No sign-in is needed."
              : signed
                ? "Use authorization code with PKCE. The client signs the token request with its private key."
                : "Use authorization code with PKCE. No signing key required."}
          </p>
          {signed && identity === "shared" && (
            <p className="mode-note">
              The shared reference client is available to everyone. Use
              synthetic test access only.
            </p>
          )}
          {backend &&
            (iss === demo ? (
              <label>
                Sample patient
                <select
                  value={patient}
                  onChange={(e) => set({ patient: e.target.value })}
                >
                  <option value="sam-example">Sam · CT, MRI, X-ray</option>
                  <option value="art-example">Art · Test patterns</option>
                </select>
              </label>
            ) : builtIn ? (
              <p className="mode-note">Using Sam’s approved sample records.</p>
            ) : (
              <>
                <label>
                  Approved patient ID
                  <input
                    required
                    id="patient"
                    disabled={busy}
                    value={patient}
                    onChange={(e) => set({ patient: e.target.value })}
                  />
                </label>
                <details>
                  <summary>
                    Does the imaging service assign its own patient ID?
                  </summary>
                  <label>
                    Imaging patient ID
                    <input
                      id="independentPatient"
                      disabled={busy}
                      value={independentPatient}
                      onChange={(e) =>
                        set({ independentPatient: e.target.value })
                      }
                    />
                  </label>
                  <a
                    target="_blank"
                    rel="noreferrer"
                    href={ig + "specification.html#patient-references"}
                  >
                    Spec · Patient references ↗
                  </a>
                </details>
              </>
            ))}
          {!builtIn && (
            <div
              className="registration-choice"
              role="group"
              aria-label="Client registration"
            >
              <button
                type="button"
                disabled={busy}
                aria-pressed={!dynamic}
                onClick={() => dyn(false)}
              >
                Enter client ID
              </button>
              <button
                type="button"
                disabled={busy}
                aria-pressed={dynamic}
                onClick={() => dyn(true)}
              >
                Dynamic registration
              </button>
            </div>
          )}
          {!dynamic && (
            <label>
              Client ID
              <input
                id="client"
                required={!builtIn}
                disabled={busy}
                spellCheck={false}
                placeholder={
                  builtIn ? "Auto-register if blank" : "Enter your client ID"
                }
                value={client}
                onChange={(e) => set({ client: e.target.value, debugLink: "" })}
              />
            </label>
          )}
          {!builtIn && !dynamic && !client && (
            <p className="mode-note">
              Need an ID? Give the server operator the registration details
              below.
            </p>
          )}
          {dynamic && (
            <p className="mode-note">
              Requires a registration endpoint in SMART discovery. You’ll review
              the assigned client ID before connecting.
            </p>
          )}
          <details
            id="additional"
            open={configuring}
            onToggle={(e) => configure(e.currentTarget.open)}
          >
            <summary>Registration details</summary>
            {configuring && <Setup />}
          </details>

          {dynamic ? (
            <button
              type="button"
              id="register"
              className="primary"
              disabled={busy || !scope.trim()}
              onClick={() =>
                task(async () => {
                  await registerOnly();
                  dyn(false);
                  configure(false);
                })
              }
            >
              {busy ? "Registering…" : "Register client dynamically"}
            </button>
          ) : (
            <button
              className="primary"
              id="connect"
              disabled={busy || (!builtIn && !client.trim())}
            >
              {authorizing === "register" || (builtIn && !client.trim())
                ? "Register dynamically and connect"
                : "Connect"}
            </button>
          )}
          {debugLink && (
            <a href={activityURL(debugLink)} target="_blank" rel="noreferrer">
              Open private activity and test conditions ↗
            </a>
          )}
          <div className="client-tools">
            <button
              type="button"
              id="check-setup"
              disabled={busy || !iss.trim()}
              onClick={() => task(checkSetup)}
            >
              Check discovery only
            </button>
            {!builtIn && !sharedId && (
              <details
                className="save-connection"
                key={profileId}
                open={!!profileName && !profileId}
              >
                <summary>
                  {profileId ? "Edit saved connection" : "Save connection"}
                </summary>
                <label>
                  Connection name
                  <input
                    value={profileName}
                    disabled={busy}
                    placeholder="Defaults to server name"
                    onChange={(e) =>
                      set({ profileName: e.target.value, saveStatus: "" })
                    }
                  />
                </label>
                <button
                  type="button"
                  disabled={busy || !iss.trim()}
                  onClick={() => rememberConnection()}
                >
                  {profileId ? "Update connection" : "Save in this browser"}
                </button>
                <p className="hint">
                  This browser saves connections after registration or
                  authorization. Reopen them from Change server.
                </p>
              </details>
            )}
            {saveStatus && <span role="status">{saveStatus}</span>}
          </div>
          {error && <a href="#error">See connection error ↓</a>}
        </form>
      )}
    </section>
  );
}
function Calls() {
  const { calls, debugLink } = useViewer();
  if (!calls.length) return null;
  return (
    <section className="card calls" id="requests">
      <h2>API requests</h2>
      <p>
        Expand a request to inspect what the app sent and received. Match its ID
        to private activity when available. The browser handles sign-in
        separately.
      </p>
      {debugLink && (
        <a href={activityURL(debugLink)} target="_blank" rel="noreferrer">
          Open private activity and test conditions ↗
        </a>
      )}
      {calls.map((c, i) => (
        <details
          className="call"
          id={"exchange-" + i}
          key={c.requestId || c.at + i}
        >
          <summary>
            <strong
              data-ok={
                expectedRefusal(c.status, c.operation) ||
                (c.status >= 200 && c.status < 300)
              }
            >
              {c.status || "Failed"}
            </strong>
            <span>
              {c.method} · {c.operation}
              {expectedRefusal(c.status, c.operation) && " · Expected refusal"}
              {c.attempt > 1 && " · Attempt " + c.attempt}
              <br />
              <code>{c.origin}</code>
            </span>
            <span>{c.ms} ms</span>
          </summary>
          <div className="exchange">
            <p>
              {c.at} · {c.ms} ms to response headers
            </p>
            {c.requestId && (
              <div>
                Request ID <code>{c.requestId}</code>
                <div className="row">
                  <Copy label="Copy ID" value={c.requestId} />
                  {debugLink &&
                    c.origin === location.origin &&
                    c.operation !== "Client registration" &&
                    c.operation !== "SMART discovery" && (
                      <a
                        href={activityURL(debugLink, c.requestId)}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Find in request activity ↗
                      </a>
                    )}
                </div>
              </div>
            )}
            <h3>Request</h3>
            <pre>
              {c.method} {c.request.url}
            </pre>
            {c.request.params.length > 0 && (
              <>
                <h4>Query parameters</h4>
                <pre>
                  {c.request.params.map(([k, v]) => k + " = " + v).join("\n")}
                </pre>
              </>
            )}
            {c.request.headers.length > 0 && (
              <>
                <h4>Request headers</h4>
                <pre>
                  {c.request.headers.map(([k, v]) => k + ": " + v).join("\n")}
                </pre>
              </>
            )}
            {c.request.body && (
              <>
                <h4>Request body</h4>
                <pre>{c.request.body}</pre>
              </>
            )}
            <h3>Response {c.status || "unavailable"}</h3>
            {!!c.response.headers.length && (
              <>
                <h4>Response headers</h4>
                <pre>
                  {c.response.headers.map(([k, v]) => k + ": " + v).join("\n")}
                </pre>
              </>
            )}
            {c.response.body && (
              <>
                <h4>Response body</h4>
                <pre>{c.response.body}</pre>
              </>
            )}
            <p>
              Only app-set and browser-visible headers are available.
              Credentials, signed paths and sensitive fields are masked. Binary
              files are summarized.
            </p>
          </div>
        </details>
      ))}
    </section>
  );
}
function retrievalStatus(r: RetrievalState) {
  return ["Retrieving " + r.label + "…", progressText(r)]
    .filter(Boolean)
    .join(" ");
}
function Progress() {
  const viewer = useViewer();
  const { steps, status } = viewer.displayedWorkflow ?? viewer;
  const {
    error,
    busy,
    retry,
    connected,
    grantContext,
    calls,
    iss,
    tokenEndpoint,
    usedOverride,
    coverage,
  } = viewer;
  const details = steps.map(({ detail, active }, i) => {
    if (active || !connected) return detail;
    if (i === 0)
      return (
        grantContext.length +
        (grantContext.length === 1 ? " imaging server" : " imaging servers")
      );
    if (i === 1) return "Access granted";
    if (i === 3) return detail.split(" · ")[0];
    return detail;
  });
  return (
    <section className="card steps">
      <ol id="steps" aria-label="API workflow">
        {labels.map((name, i) => (
          <li
            key={name}
            className={[
              steps[i] ? (steps[i].active ? "active" : "done") : "",
              i === 4 && viewer.retrieval.active ? "fetching" : "",
            ]
              .join(" ")
              .trim()}
          >
            <div>
              {name}
              {i !== 5 && (
                <a
                  className="step-spec"
                  target="_blank"
                  rel="noreferrer"
                  href={
                    spec +
                    [
                      "discovery-app",
                      "imaging-permissions",
                      "finding-studies-app",
                      "retrieving-images-app",
                      "retrieving-images-app",
                    ][i]
                  }
                >
                  Spec ↗
                </a>
              )}
              <small title={steps[i]?.detail}>{details[i]}</small>
            </div>
          </li>
        ))}
      </ol>
      <div className="session" id="session-actions">
        <p id="status" role="status">
          {viewer.retrieval.active ? retrievalStatus(viewer.retrieval) : status}
        </p>
        {calls.length > 0 && (
          <a className="inspector-link" href="#requests">
            Inspect API requests ({calls.length}) ↓
          </a>
        )}
        <button
          id="search"
          hidden={!connected}
          disabled={busy}
          onClick={() => task(search)}
        >
          Search again
        </button>
        <button
          id="reset"
          hidden={!connected}
          disabled={busy}
          onClick={() => location.replace("/client")}
        >
          Disconnect
        </button>
        {grantContext.length > 0 && (
          <details className="inspection">
            <summary>Discovery &amp; granted access</summary>
            <p>
              Clinical FHIR · {iss}
              <br />
              Token endpoint · {tokenEndpoint}
            </p>
            {grantContext.map((g) => (
              <p key={g.imaging}>
                {usedOverride
                  ? "Manual override"
                  : g.imaging === iss.replace(/\/+$/, "")
                    ? "Shared FHIR base"
                    : "Associated imaging server"}{" "}
                · {g.imaging}
                <br />
                {g.imaging === g.patientBase
                  ? "Local patient IDs"
                  : "Patient references point to"}{" "}
                · {g.patientBase || g.imaging}
                <br />
                Patient · {g.patient}
                <br />
                Scopes · {g.scope || "See token response"}
              </p>
            ))}
            {["SMART discovery", "Token exchange"].map((operation) => (
              <div key={operation}>
                {operation}{" "}
                <Exchange
                  id={calls.findLast((c) => c.operation === operation)?.traceId}
                />
              </div>
            ))}
          </details>
        )}
      </div>
      {coverage
        .filter((row) => row.result !== "Passed")
        .map((row) => (
          <p className="coverage-alert" role="alert" key={row.source}>
            <strong>{row.source} · Check coverage</strong>
            <br />
            {row.detail} <Exchange id={row.requestId} />
          </p>
        ))}
      <div id="error" role="alert" hidden={!error}>
        {error}
      </div>
      {retry && (
        <button id="retry" disabled={busy} onClick={() => task(retry)}>
          Retry
        </button>
      )}
    </section>
  );
}
function Workspace() {
  const {
    studies,
    study,
    series,
    busy,
    checking,
    retrieval,
    loadedStudy,
    pixels,
    partial,
    parts,
    frame,
    loadedSeries,
    previewOnly,
    cancelled,
  } = useViewer();
  const selected = studies[+study];
  const options = selected?.resource.series || [];
  const blocked = busy && !retrieval.active && !checking;
  const same = loadedStudy === study;
  const active =
    retrieval.active && series !== ""
      ? +series
      : !same
        ? -1
        : options.findIndex(
            (g) =>
              (previewOnly || loadedSeries.includes(g.uid)) &&
              g.uid === parts[frame]?.header?.series,
          );
  const multiple = options.length > 1;
  const retrievingCurrent = retrieval.active && retrieval.targetStudy === study;
  const retrievingWholeStudy = retrievingCurrent && retrieval.kind === "study";
  const complete =
    same &&
    options.length > 0 &&
    options.every(
      (g) => loadedSeries.includes(g.uid) || hasCachedSeries(study, g.uid),
    );
  if (!selected) return null;
  const resume = !retrieval.active && (cancelled || (same && previewOnly));
  const resumeIndex = series !== "" ? +series : Math.max(0, active);
  return (
    <div className="board">
      <StudyPicker
        studies={studies}
        index={Number(study)}
        busy={blocked}
        loading={retrieval.active}
        ready={same && !!pixels}
        onSelect={(i) => {
          void previewStudy(String(i));
        }}
      />

      <div className="stage">
        <section className="card studies" aria-label="Study viewer">
          <div id="controls">
            <StudyLabel result={selected} index={+study} multiple={false} />
            {studies.some((s) => s.wrongPatient) && (
              <p role="alert">
                A study has a missing or unexpected patient reference. Its
                images are blocked and excluded from retrieval checks.
              </p>
            )}
            {same && partial && <p role="alert">{partial}</p>}
            {selected.retrievable && options.length === 1 && (
              <div className="single-series">
                {options[0].description?.replace(/^SYNTHETIC: /i, "") ||
                  "Series 1"}
              </div>
            )}
            {selected.retrievable && (multiple || resume) && (
              <div className="load-images">
                {multiple && (
                  <select
                    id="series-switcher"
                    aria-label="Series to display"
                    disabled={blocked}
                    value={active}
                    onChange={(e) => {
                      const i = +e.target.value;
                      void loadSeries(i);
                    }}
                  >
                    {active < 0 && (
                      <option value={-1} disabled>
                        Choose series
                      </option>
                    )}
                    {options.map((g, i) => (
                      <option
                        key={g.uid}
                        value={i}
                        disabled={
                          !g.uid ||
                          !(
                            selected.endpoint(g) ||
                            selected.endpoint(selected.resource)
                          )
                        }
                      >
                        {g.description?.replace(/^SYNTHETIC: /i, "") ||
                          "Series " + (i + 1)}
                        {(g.numberOfInstances ?? g.instance?.length) != null &&
                          " (" +
                            (g.numberOfInstances ?? g.instance?.length) +
                            ")"}
                      </option>
                    ))}
                  </select>
                )}
                {resume && (
                  <>
                    <button
                      type="button"
                      id="load-series"
                      disabled={blocked}
                      onClick={() =>
                        void retrieve({
                          study,
                          series: multiple ? String(resumeIndex) : "",
                          instance: "",
                        })
                      }
                    >
                      Load series
                    </button>
                    {!same &&
                      (options[resumeIndex]?.instance?.length ?? 0) > 1 && (
                        <button
                          type="button"
                          disabled={blocked}
                          onClick={() => void retrievePreviewOnly()}
                        >
                          1 instance
                        </button>
                      )}
                  </>
                )}
                {multiple && !complete && !retrievingWholeStudy && (
                  <button
                    id="whole-study"
                    className={retrievingCurrent ? undefined : "primary"}
                    disabled={blocked}
                    onClick={() =>
                      void retrieve({ study, series: "", instance: "" })
                    }
                  >
                    Retrieve all {options.length} series
                  </button>
                )}
              </div>
            )}
          </div>
          <Images hasSwitcher={multiple} />
        </section>
        <ClinicalReport />
        {!selected.wrongPatient && (
          <StudyDetails
            selected={selected}
            tags={<DicomTags />}
            retrieval={<Retrieval />}
          />
        )}
      </div>
    </div>
  );
}
function Retrieval() {
  const { studies, study, series, instance, encoding, busy } = useViewer();
  const selected = studies[+study];
  const options = selected.resource.series || [];
  const instances = series === "" ? [] : options[+series]?.instance || [];
  return (
    <div className="retrieval">
      <div className="inputs">
        <label>
          Series
          <select
            id="series"
            value={series}
            disabled={busy}
            onChange={(e) => select(e.target.value, "")}
          >
            <option value="">Whole study</option>
            {options.map((s, i) => (
              <option
                key={i}
                value={i}
                disabled={
                  !selected?.endpoint(selected.resource) &&
                  !selected?.endpoint(s)
                }
              >
                {s.description || "Series " + (i + 1)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Instance
          <select
            id="instance"
            value={instance}
            disabled={busy}
            onChange={(e) => select(series, e.target.value)}
          >
            <option value="">
              {series === "" ? "All instances" : "Whole series"}
            </option>
            {instances.map((v, i) => (
              <option key={i} value={i}>
                Instance {v.number ?? i + 1}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="inputs">
        <label>
          Transfer syntax
          <select
            id="encoding"
            value={encoding}
            disabled={busy}
            onChange={(e) => set({ encoding: e.target.value })}
          >
            <option value="">DICOM default</option>
            <option value="1.2.840.10008.1.2.1">
              Explicit VR Little Endian
            </option>
            <option value="1.2.840.10008.1.2.5">RLE Lossless</option>
            <option value="*">Any supported syntax</option>
          </select>
        </label>
        <button
          id="retrieve"
          className="primary"
          disabled={busy}
          onClick={() => void retrieve()}
        >
          Retrieve
        </button>
      </div>
    </div>
  );
}
const ctWindows = [
  { label: "Default", value: undefined },
  { label: "Lung", value: { width: 1500, center: -600 } },
  { label: "Soft tissue", value: { width: 400, center: 40 } },
  { label: "Bone", value: { width: 2000, center: 300 } },
];

function Images({ hasSwitcher }: { hasSwitcher: boolean }) {
  const {
    parts,
    frame,
    pixels,
    message,
    busy,
    retrieval,
    loadedStudy,
    study,
    frameIndex,
    windowInfo,
    windowLevel,
  } = useViewer();
  const current =
    windowInfo?.isMonochrome &&
    windowInfo.defaultWindow &&
    (windowLevel ?? windowInfo.defaultWindow);
  const presets = windowInfo?.modality === "CT" ? ctWindows : [];
  const active = presets.find(
    ({ value }) =>
      value?.width === windowLevel?.width &&
      value?.center === windowLevel?.center,
  );
  const drag = useRef<{
    id: number;
    x: number;
    y: number;
    width: number;
    center: number;
  } | null>(null);
  function endDrag(e: React.PointerEvent<HTMLCanvasElement>) {
    if (drag.current?.id === e.pointerId) drag.current = null;
  }
  const seriesChoices = new Map<string, number>();
  if (!hasSwitcher)
    parts.forEach((p, i) => {
      const uid = p.header?.series;
      if (uid && !seriesChoices.has(uid)) seriesChoices.set(uid, i);
    });
  const canvas = useRef<HTMLCanvasElement>(null);
  const download = useRef<HTMLAnchorElement>(null);
  const part = parts[frame];
  const h = part?.header;
  const syntax = part?.type.match(/transfer-syntax\s*=\s*"?([\d.]+)/i)?.[1];
  const screen = useRef<HTMLDivElement>(null);
  const wheel = useRef({ delta: 0, time: 0 });
  const loading = retrieval.active;
  const stale = loading && loadedStudy !== study;
  const scrollable = (h?.frames ?? 0) > 1 || parts.length > 1;
  useEffect(() => {
    const viewport = screen.current!;
    function scroll(e: WheelEvent) {
      const { parts, frame, frameIndex, busy } = get();
      const frames = parts[frame]?.header?.frames ?? 1;
      const count = frames > 1 ? frames : parts.length;
      if (count < 2 || e.ctrlKey || !e.deltaY) return;
      e.preventDefault();
      if (busy) return;
      const acc = wheel.current;
      if (e.timeStamp - acc.time > 180 || acc.delta * e.deltaY < 0)
        acc.delta = 0;
      acc.time = e.timeStamp;
      acc.delta +=
        e.deltaY * (e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? 240 : 1);
      const steps = Math.max(-2, Math.min(2, Math.trunc(acc.delta / 48)));
      if (!steps) return;
      acc.delta %= 48;
      const current = frames > 1 ? frameIndex : frame;
      const next = Math.max(0, Math.min(count - 1, current + steps));
      if (next !== current) {
        if (frames > 1) display(frame, next);
        else display(next);
      }
    }
    viewport.addEventListener("wheel", scroll, { passive: false });
    return () => viewport.removeEventListener("wheel", scroll);
  }, []);
  useLayoutEffect(() => {
    if (pixels) canvas.current?.getContext("2d")?.putImageData(pixels, 0, 0);
  }, [pixels]);
  useEffect(() => {
    if (!part || !download.current) return;
    const href = URL.createObjectURL(
      new Blob([part.bytes], { type: "application/dicom" }),
    );
    download.current.href = href;
    return () => URL.revokeObjectURL(href);
  }, [part]);
  return (
    <>
      <div
        className={"screen" + (stale ? " stale" : "")}
        ref={screen}
        aria-busy={loading}
      >
        <div className="retrieval-bar" aria-hidden="true">
          <span
            className={retrieval.totalBytes ? undefined : "indeterminate"}
            style={
              retrieval.totalBytes
                ? {
                    width:
                      Math.min(
                        100,
                        (100 * retrieval.loadedBytes) / retrieval.totalBytes,
                      ) + "%",
                  }
                : undefined
            }
          />
        </div>
        <div
          className={
            "loading-image " + (stale ? "progress-card" : "progress-pill")
          }
          aria-hidden={!loading}
        >
          <span className="retrieval-spinner" />
          <strong>Retrieving {retrieval.label}…</strong>
          <span className="progress-bytes">{progressText(retrieval)}</span>
          {loading && (
            <div
              className="progress-actions"
              onPointerDown={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                className="progress-action"
                onClick={cancelRetrieval}
              >
                Cancel
              </button>
              {stale && retrieval.stage && retrieval.stage !== "only" && (
                <button
                  type="button"
                  className="progress-action"
                  onClick={() => void retrievePreviewOnly()}
                >
                  1 instance only
                </button>
              )}
            </div>
          )}
        </div>
        <canvas
          id="image"
          ref={canvas}
          inert={stale}
          className={current ? "windowable" : undefined}
          onPointerDown={(e) => {
            if (
              !current ||
              e.button !== 0 ||
              (e.pointerType !== "mouse" && e.pointerType !== "pen")
            )
              return;
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = {
              id: e.pointerId,
              x: e.clientX,
              y: e.clientY,
              ...current,
            };
          }}
          onPointerMove={(e) => {
            const start = drag.current;
            if (!current || !start || start.id !== e.pointerId) return;
            const sensitivity = Math.max(1, start.width / 250);
            setWindowLevel({
              width: Math.max(
                1,
                Math.round(start.width + (e.clientX - start.x) * sensitivity),
              ),
              center: Math.round(
                start.center + (e.clientY - start.y) * sensitivity,
              ),
            });
          }}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onLostPointerCapture={endDrag}
          onDoubleClick={() => current && setWindowLevel(undefined)}
          width={pixels?.width ?? 0}
          height={pixels?.height ?? 0}
          hidden={!pixels}
        />
        <span id="message" hidden={!!pixels || loading}>
          {message}
        </span>
      </div>
      <div id="browse" hidden={!part} inert={stale}>
        {current && (
          <div
            className="window-bar"
            role="group"
            aria-label="Window and level"
          >
            {presets.map((preset) => (
              <button
                key={preset.label}
                aria-pressed={active === preset}
                onClick={() => setWindowLevel(preset.value)}
              >
                {preset.label}
              </button>
            ))}
            <output>
              W {Math.round(current.width)} · L {Math.round(current.center)}
            </output>
            {windowLevel && !active && (
              <button onClick={() => setWindowLevel(undefined)}>Reset</button>
            )}
            <span>Drag to window · Double-click to reset</span>
          </div>
        )}
        {/* Inert locks native sliders without flashing the disabled track color. */}
        {parts.length > 1 && (
          <input
            aria-label="Browse retrieved images"
            type="range"
            min={0}
            max={parts.length - 1}
            step={1}
            value={frame}
            inert={busy}
            onChange={(e) => display(Number(e.target.value))}
          />
        )}
        {seriesChoices.size > 1 && (
          <label>
            <select
              aria-label="Loaded series"
              disabled={busy}
              id="loaded-series"
              value={h?.series}
              onChange={(e) => display(seriesChoices.get(e.target.value)!)}
            >
              {[...seriesChoices].map(([uid, i]) => (
                <option key={uid} value={uid}>
                  {parts[i].header?.description || parts[i].label}
                </option>
              ))}
            </select>
          </label>
        )}
        {h && h.frames > 1 && (
          <label>
            Frame {frameIndex + 1} of {h.frames}
            <input
              type="range"
              aria-label="Frame within instance"
              min={0}
              max={h.frames - 1}
              inert={busy}
              value={frameIndex}
              onChange={(e) => display(frame, +e.target.value)}
            />
          </label>
        )}
        <div className="frames">
          <button
            aria-label="Previous image"
            disabled={busy || frame === 0}
            onClick={() => display(frame - 1)}
          >
            ←
          </button>
          <label>
            <select
              aria-label="Retrieved image"
              id="frame"
              disabled={busy}
              value={frame}
              onChange={(e) => display(Number(e.target.value))}
            >
              {parts.map((_, i) => (
                <option key={i} value={i}>
                  {parts[i].label || "Image " + (i + 1)}
                </option>
              ))}
            </select>
          </label>
          <button
            aria-label="Next image"
            disabled={busy || frame >= parts.length - 1}
            onClick={() => display(frame + 1)}
          >
            →
          </button>
        </div>
        {scrollable && (
          <span className="wheel-hint">
            Scroll over image to step {h && h.frames > 1 ? "frames" : "slices"}
          </span>
        )}
        <p id="encodingInfo">
          Transfer syntax · {syntax || part?.syntax || "Not declared"}
          {syntax &&
            part?.syntax &&
            part.syntax !== syntax &&
            " · File " + part.syntax}
        </p>
        <a
          id="download"
          ref={download}
          download={"image-" + (frame + 1) + ".dcm"}
        >
          Download DICOM
        </a>
      </div>
    </>
  );
}
function DicomTags() {
  const part = useViewer((s) => s.parts[s.frame]);
  const h = part?.header;
  if (!h) return null;
  return (
    <>
      <dl className="dicom-facts">
        {Object.entries({
          "Study UID (0020,000D)": h.study,
          "Series UID (0020,000E)": h.series,
          "Instance UID (0008,0018)": h.sop,
          "SOP class (0008,0016)": h.sopClass,
          "Study date (0008,0020)": h.date,
          "Accession (0008,0050)": h.accession,
          "Modality (0008,0060)": h.modality,
          "Instance number (0020,0013)": h.number,
          "Position (0020,0032)": h.position?.join(", "),
          "Orientation (0020,0037)": h.orientation?.join(", "),
          "Photometric interpretation (0028,0004)": h.photo,
          "Transfer syntax (0002,0010)": h.syntax,
          "Rows × columns (0028,0010–0011)":
            h.rows && h.columns ? h.rows + " × " + h.columns : undefined,
          "Frames (0028,0008)": h.frames,
          "Pixel spacing in mm (0028,0030)": h.spacing?.join(" × "),
          "Samples per pixel (0028,0002)": h.samples,
          "Planar configuration (0028,0006)":
            h.planar === 0
              ? "0 · Interleaved"
              : h.planar === 1
                ? "1 · Separate planes"
                : h.planar,
          "Bits allocated (0028,0100)": h.bits,
          "Bits stored (0028,0101)": h.stored,
          "High bit (0028,0102)": h.highBit,
          "Pixel representation (0028,0103)":
            h.representation === 0
              ? "0 · Unsigned"
              : h.representation === 1
                ? "1 · Signed"
                : h.representation,
          "Window center (0028,1050)": h.windowCenter,
          "Window width (0028,1051)": h.windowWidth,
          "Rescale slope (0028,1053)": h.slope,
          "Rescale intercept (0028,1052)": h.intercept,
        }).map(
          ([k, v]) =>
            v != null && (
              <div key={k}>
                <dt>
                  {k.slice(0, k.lastIndexOf(" ("))}{" "}
                  <span>{k.slice(k.lastIndexOf("("))}</span>
                </dt>
                <dd>{v}</dd>
              </div>
            ),
        )}
      </dl>
      <Exchange id={part.traceId} />
    </>
  );
}
function SandboxChecks() {
  const [opened, toggle] = useState<boolean>();
  const planned = useViewer((s) => s.planned);
  return (
    <details
      className="workflow-checks"
      onToggle={(e) => toggle(e.currentTarget.open)}
    >
      <summary>
        {planned
          ? "Server conformance report"
          : "Generate server conformance report"}
      </summary>
      {opened !== undefined && <SandboxReport open={opened} />}
    </details>
  );
}
function SandboxReport({ open }: { open: boolean }) {
  const { spot, planned, checking, busy, studies, connected, calls } =
    useViewer();
  const ready = connected && studies.length > 0 && !planned;
  useEffect(() => {
    if (open && ready && !busy) void runChecks();
  }, [open, ready, busy]);
  const sent = spot.reduce(
    (total, r) => total + (r.source === "Requested" ? (r.requests ?? 1) : 0),
    0,
  );
  const reused = spot.filter((r) => r.source === "Reused").length;
  const stopped =
    spot.length < planned ||
    spot.some((r) => r.source === "Skipped" && r.review);
  const data = connectionReport();
  const available = new Set<string | undefined>(calls.map((c) => c.traceId));
  for (const r of data.rows)
    if (!available.has(r.requestId)) delete r.requestId;
  return (
    <ServerReport
      data={data}
      progress={
        checking
          ? {
              text: `Checking ${spot.length + 1} of ${planned} · ${checking}`,
              total: planned,
              value: spot.length,
            }
          : ready
            ? {
                text: busy
                  ? "Waiting for the current request…"
                  : "Preparing checks…",
                value: 0,
                total: 1,
              }
            : undefined
      }
      summary={
        planned
          ? `${stopped ? "Checks stopped" : "Checks complete"} · ${sent} new requests · ${reused} reused. Choose “Search again” for a fresh report.`
          : undefined
      }
      inspect={(id) => {
        const i = calls.findIndex((c) => c.traceId === id);
        const el = document.querySelector<HTMLDetailsElement>("#exchange-" + i);
        if (el) {
          el.open = true;
          el.querySelector("summary")?.focus({ preventScroll: true });
          el.scrollIntoView({ block: "center" });
        }
      }}
    />
  );
}
function MobileSession() {
  const { status, error, displayedWorkflow, retrieval } = useViewer();
  const [open, toggle] = useState(false);
  return (
    <div className="mobile-session">
      <div>
        <b>
          <ConnectionName />
        </b>
        <span>
          {error
            ? "Needs attention"
            : retrieval.active
              ? retrievalStatus(retrieval)
              : (displayedWorkflow?.status ?? status)}
        </span>
      </div>
      <button
        aria-expanded={open}
        aria-controls="connection steps session-actions"
        onClick={() => toggle(!open)}
      >
        Session {open ? "▴" : "▾"}
      </button>
    </div>
  );
}

function Viewer() {
  const [loading, wait] = useState(
    sharedPath || review ? "Loading connection…" : "",
  );
  useEffect(() => {
    const id = sharedPath || review;
    if (!id) return;
    api("/api/connections/" + id, undefined, review ? reviewKey(id) : "")
      .then((r) => {
        const {
          iss,
          client,
          alg,
          backend,
          signed,
          scope,
          override,
          patient,
          independentPatient,
          identity,
          useKeyURL,
        } = r;
        set({
          iss,
          client,
          alg,
          backend,
          signed,
          scope,
          override,
          patient,
          independentPatient,
          identity,
          useKeyURL,
          profileName: r.name,
          sharedId: id,
          preview: !!review,
        });
        wait("");
      })
      .catch(() =>
        wait(
          "Connection unavailable. Request a new preview or check the published link.",
        ),
      );
  }, []);

  const base = useViewer((s) => s.iss);
  const isConnected = useViewer((s) => s.connected);
  const idle = useViewer(
    (s) => !!s.authorizing || (!s.steps.length && !s.error && !s.busy),
  );
  if (loading || setupId)
    return (
      <>
        <Header />
        <main className="wrap viewer">
          {setupId ? <Submission /> : <p role="status">{loading}</p>}
        </main>
      </>
    );
  return (
    <>
      <Header />
      <main
        aria-label="Reference client"
        className={isConnected ? "wrap viewer connected" : "wrap viewer"}
      >
        {!isConnected && (
          <>
            <h1>Reference client</h1>
            <p>
              Exercise the SMART Imaging APIs from discovery to DICOM retrieval.
              Use synthetic data only.
            </p>
          </>
        )}
        {isConnected && <MobileSession />}
        <div className={idle ? "viewer-start" : ""}>
          <Connection />
          {idle && (
            <div className="preview" aria-hidden="true">
              <SlicePrint />
            </div>
          )}
        </div>
        {!idle && (
          <>
            <Progress />
            {!isConnected && <SandboxChecks key={base} />}
            <Workspace />
          </>
        )}
        {isConnected && <SandboxChecks key={base} />}
        {!idle && <Calls />}
      </main>
      <Footer />
    </>
  );
}
createRoot(document.getElementById("root")!).render(
  <Edition>
    <Viewer />
  </Edition>,
);
