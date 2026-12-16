import { connections, method } from "./connections";
import { CheckReport } from "./check-report";
import type { Finding } from "../src/checks";
import { activityURL } from "./saved";
import { Footer } from "./footer";
import { Edition, SlicePrint } from "./art";
import type { Algorithm } from "./client-key";
import { Header } from "./header";
import { createRoot } from "react-dom/client";
import { useState, useEffect, useRef } from "react";
import {
  useViewer,
  runChecks,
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
  registrationMetadata,
  redirect,
  task,
  connect,
  search,
  retrieve,
  select,
  display,
  labels,
} from "./viewer-store";

const ig = "https://build.fhir.org/ig/argonautproject/smart-imaging/en/";
const spec = ig + "specification.html#";
const smart = "https://hl7.org/fhir/smart-app-launch/";
function Copy({ value, label }: { value: string; label: string }) {
  const [copied, show] = useState(false);
  return (
    <button
      type="button"
      className="smallcopy"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          show(true);
          setTimeout(() => show(false), 1800);
        } catch {
          set({ error: "Select and copy the displayed value manually." });
        }
      }}
    >
      {copied ? "Copied" : label}
    </button>
  );
}
function Setup() {
  const { iss, backend, signed, alg, scope, busy, override } = useViewer();
  const [metadata, update] = useState<any>();
  useEffect(() => {
    let current = true;
    update(undefined);
    if (!URL.canParse(iss)) return;
    const delay = setTimeout(() => {
      registrationMetadata()
        .then((v) => {
          if (current) update(v);
        })
        .catch((e) => {
          if (current) set({ error: e.message });
        });
    }, 200);
    return () => {
      current = false;
      clearTimeout(delay);
    };
  }, [iss, backend, signed, alg, scope]);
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
              disabled={busy}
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
            This test client keeps the signing key in this browser for this
            server, access method and algorithm. Clearing site data removes it.{" "}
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
              <p>
                If the operator needs a JWKS URL, host this public file on your
                own HTTPS site.
              </p>
            </>
          ) : (
            <p>Enter a clinical FHIR base to prepare a key.</p>
          )}
        </>
      )}
      {metadata && (
        <details>
          <summary>Registration JSON</summary>
          <pre>{JSON.stringify(metadata, null, 2)}</pre>
          <Copy value={JSON.stringify(metadata, null, 2)} label="Copy JSON" />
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
  const { profileName, profileId, saveStatus } = useViewer();
  const authorizing = useViewer((s) => s.authorizing);
  const [configuring, configure] = useState(false);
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
      className="card connection"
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
              <span aria-hidden="true">{i < step ? "✓" : i + 1}</span>
              {label}
            </li>
          ),
        )}
      </ol>
      {step === 2 ? (
        <div className="row client-target">
          <div>
            <b>
              {profileName ||
                (builtIn ? "Reference sandbox" : "External server")}{" "}
              · {connectionMode}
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
                  ? "Reference sandbox"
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
                  client: recalled(iss, b, s, alg),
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
            {!builtIn && (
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
        <details className="call" key={c.requestId || c.at + i}>
          <summary>
            <strong data-ok={c.status >= 200 && c.status < 300}>
              {c.status || "Failed"}
            </strong>
            <span>
              {c.method} · {c.operation}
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
function Progress() {
  const { steps, status, error, busy, retry, connected } = useViewer();
  return (
    <section className="card steps" data-error={!!error}>
      <h2>API workflow</h2>
      <ol id="steps">
        {labels.map((name, i) => (
          <li
            key={name}
            className={steps[i] ? (steps[i].active ? "active" : "done") : ""}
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
              <small>{steps[i]?.detail}</small>
            </div>
          </li>
        ))}
      </ol>
      <p id="status" role="status">
        {status}
      </p>
      <div id="error" role="alert" hidden={!error}>
        {error}
      </div>
      <button
        id="search"
        hidden={!connected}
        disabled={busy}
        onClick={() => task(search)}
      >
        Search again
      </button>
      {retry && (
        <button id="retry" disabled={busy} onClick={() => task(retry)}>
          Retry
        </button>
      )}
      <button
        id="reset"
        hidden={!connected}
        disabled={busy}
        onClick={() => location.replace("/client")}
      >
        Disconnect
      </button>
    </section>
  );
}
function ClinicalReport() {
  const { reports, reportStatus, studies, study } = useViewer();
  const selected = studies[Number(study)];
  if (reportStatus) return <p>{reportStatus}</p>;
  if (!selected?.uid) return null;
  const report = reports.find((r) =>
    r.imagingStudy?.some(
      (ref) =>
        ref.identifier?.system === "urn:dicom:uid" &&
        ref.identifier.value === "urn:oid:" + selected.uid,
    ),
  );
  if (!report) return null;
  const attachment = report.presentedForm?.find(
    (a) => a.contentType === "text/plain",
  )?.data;
  let text = "";
  if (attachment && attachment.length < 100000) {
    try {
      text = new TextDecoder().decode(
        Uint8Array.from(atob(attachment), (c) => c.charCodeAt(0)),
      );
    } catch {}
  }
  return (
    <details className="clinical-report" key={selected.uid}>
      <summary>Clinical report · {report.conclusion || "View report"}</summary>
      {text ? (
        <p className="report-text">{text}</p>
      ) : (
        <p>Matched by Study Instance UID {selected.uid}</p>
      )}
    </details>
  );
}
function Controls() {
  const { studies, study, series, instance, encoding, busy } = useViewer();
  const selected = studies[Number(study)];
  const multipleServers = studies.some((s) => s.imaging !== studies[0].imaging);
  const options = selected?.resource.series || [];
  const instances =
    series === "" ? [] : options[Number(series)]?.instance || [];
  return (
    <div id="controls" hidden={!studies.length}>
      <label>
        Study
        <select
          id="study"
          value={study}
          disabled={busy}
          onChange={(e) => {
            set({ study: e.target.value, series: "", instance: "" });
            task(retrieve);
          }}
        >
          {studies.map(({ imaging, resource: r }, i) => (
            <option key={i} value={i}>
              {[
                r.description?.replace(/^SYNTHETIC: /, "") ||
                  r.id ||
                  "Study " + (i + 1),
                r.started?.slice(0, 10),
                multipleServers ? new URL(imaging).pathname : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </option>
          ))}
        </select>
      </label>
      {selected && (
        <p className="study-meta">
          {selected.resource.description?.replace(/^SYNTHETIC: /, "") ||
            selected.resource.id}{" "}
          {selected.resource.started?.slice(0, 10)}
          {multipleServers && <code>{selected.imaging}</code>}
        </p>
      )}
      <ClinicalReport />
      <details className="retrieval">
        <summary>Retrieve a series, instance or different encoding</summary>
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
                <option key={i} value={i}>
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
              <option value="*">Any supported syntax</option>
            </select>
          </label>
          <button
            id="retrieve"
            className="primary"
            disabled={busy}
            onClick={() => task(retrieve)}
          >
            Retrieve
          </button>
        </div>
      </details>
    </div>
  );
}
function Images() {
  const {
    parts,
    frame,
    pixels,
    message,
    busy,
    study,
    studies,
    series,
    instance,
  } = useViewer();
  const groups = studies[Number(study)]?.resource.series ?? [];
  const labels = (
    series === "" ? groups : groups.slice(Number(series), Number(series) + 1)
  ).flatMap((g) =>
    (g.instance ?? []).map((i) =>
      [g.description?.replace(/^SYNTHETIC: /, ""), i.number]
        .filter(Boolean)
        .join(" · "),
    ),
  );
  const canvas = useRef<HTMLCanvasElement>(null);
  const download = useRef<HTMLAnchorElement>(null);
  const part = parts[frame];
  const syntax = part?.type.match(/transfer-syntax\s*=\s*"?([\d.]+)/i)?.[1];
  useEffect(() => {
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
    <section className="card studies">
      <h2>Study retrieval</h2>
      <Controls />
      <div className="screen">
        <canvas
          id="image"
          ref={canvas}
          width={pixels?.width ?? 0}
          height={pixels?.height ?? 0}
          hidden={!pixels}
        />
        <span id="message" hidden={!!pixels}>
          {message}
        </span>
      </div>
      <div id="browse" hidden={!part}>
        {parts.length > 1 && (
          <input
            aria-label="Browse retrieved images"
            type="range"
            min={0}
            max={parts.length - 1}
            step={1}
            value={frame}
            disabled={busy}
            onChange={(e) => display(Number(e.target.value))}
          />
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
            Retrieved image
            <select
              id="frame"
              disabled={busy}
              value={frame}
              onChange={(e) => display(Number(e.target.value))}
            >
              {parts.map((_, i) => (
                <option key={i} value={i}>
                  {instance === "" &&
                  labels.length === parts.length &&
                  labels[i]
                    ? labels[i]
                    : "Image " + (i + 1) + " of " + parts.length}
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
          Download DICOM file
        </a>
      </div>
    </section>
  );
}
function SandboxChecks() {
  const [opened, toggle] = useState(false);
  return (
    <details className="workflow-checks" onToggle={() => toggle(true)}>
      <summary>View client-generated server conformance report</summary>
      {opened && <SandboxReport />}
    </details>
  );
}
function Coverage() {
  const { spot, planned, checking, busy } = useViewer();
  const completed = planned > 0 && !checking;
  const reused = spot.filter((s) => s.source === "Reused").length;
  const sent = spot.filter((s) => s.source === "Requested").length;
  const review = spot.filter((s) => s.review).length;
  return (
    <section className="coverage">
      {!completed && !checking && (
        <>
          <p>
            The client reuses earlier responses and tests the remaining
            operations with your search results. It may download a series or
            full study (128 MiB per response limit).
          </p>
          <button
            className="primary"
            type="button"
            disabled={busy}
            onClick={() => void runChecks()}
          >
            Run conformance checks
          </button>
        </>
      )}
      {planned > 0 && (
        <div role="status">
          <strong>
            {checking
              ? `Checking ${spot.length + 1} of ${planned} · ${checking}`
              : spot.length < planned ||
                  spot.some((s) => s.source === "Skipped" && s.review)
                ? "Checks stopped"
                : "Checks complete"}
          </strong>
          {checking && <progress value={spot.length} max={planned} />}
          <div>
            {reused} reused · {sent} new requests ·{" "}
            {spot.length - reused - sent} skipped · {review} to review
          </div>
        </div>
      )}
      {completed && (
        <p className="hint">
          Checks sample the available data. Choose “Search again” to start a
          fresh report.
        </p>
      )}
      <a
        href={ig + "specification.html#retrieving-images-dicomweb-server"}
        target="_blank"
        rel="noreferrer"
      >
        Spec · DICOMweb retrieval ↗
      </a>
    </section>
  );
}
function SandboxReport() {
  const {
    calls,
    connected,
    connectionMode,
    preflight,
    discoveryIssue,
    interrupted,
    usedOverride,
    inventory,
    searchComplete,
    studies,
    reports,
    reportStatus,
    spot,
    parts,
    busy,
    error,
    steps,
  } = useViewer();
  const findings: Finding[] = [];
  const discovery = calls.find((c) => c.operation === "SMART discovery");
  if (discovery || discoveryIssue)
    findings.push({
      title: "Discovery",
      detail:
        (error && discoveryIssue) ||
        (usedOverride
          ? "Manual imaging address used. Discovery of that service remains untested."
          : steps[0]?.active
            ? "Could not complete discovery. Check SMART configuration and advertised imaging services."
            : "Read the SMART configuration and located imaging services."),
      requestId: discovery?.requestId,
      review: !!steps[0]?.active,
    });
  const registration = calls.find((c) => c.operation === "Client registration");
  if (registration && registration.status === 201)
    findings.push({
      title: "Registration",
      detail: "The registration endpoint returned HTTP 201.",
      requestId: registration.requestId,
    });
  if (preflight)
    findings.push({
      title: "Discovery only",
      detail:
        "No registration, sign-in, study search or retrieval was attempted.",
    });
  if (interrupted)
    findings.push({
      title: "Authorization",
      detail:
        "No authorization code received. Token exchange, search and retrieval remain untested.",
    });
  if (connected)
    findings.push({
      title: "Access",
      detail:
        connectionMode + " · received a token with an imaging search grant.",
      requestId: calls.find((c) => c.operation === "Token exchange")?.requestId,
    });
  findings.push(...inventory);
  if (inventory.length && !searchComplete && !busy)
    findings.push({
      title: "Search",
      detail: "Search is incomplete. The total is unknown.",
      review: true,
    });
  if (searchComplete && !studies.length)
    findings.push({
      title: "Retrieval",
      detail:
        "No matches. Use a patient with studies to check image retrieval.",
    });
  const released = studies.filter(
    (s) => s.resource.status !== "entered-in-error",
  );
  if (released.length) {
    const incomplete = released.filter(
      ({ resource: r }) =>
        !r.series?.length ||
        r.series.some(
          (g) =>
            !g.uid ||
            !g.instance?.length ||
            g.instance.some((item) => !item.uid || !item.sopClass?.code),
        ),
    ).length;
    findings.push({
      title: "Released inventory",
      review: !!incomplete,
      detail: incomplete
        ? `${incomplete} studies have incomplete series, instance UIDs or SOP classes. Check the FHIR response before comparing downloads.`
        : `Series, instance UIDs and SOP classes are listed for all ${released.length} released studies.`,
    });
    const absent = released.filter((s) => !s.uid).length;
    const unreachable = released.filter(
      (s) =>
        !s.endpoint(s.resource) &&
        !(
          s.resource.series?.length &&
          s.resource.series.every((r) => s.endpoint(r))
        ),
    ).length;
    findings.push({
      title: "Study links",
      detail:
        absent || unreachable
          ? [
              absent
                ? absent + " missing a study UID. Check urn:dicom:uid."
                : "",
              unreachable
                ? unreachable +
                  " without a usable study or series address. Check included or contained WADO-RS Endpoints."
                : "",
            ].join(" ")
          : "Found study UIDs and WADO-RS addresses for all " +
            released.length +
            " released studies.",
      review: !!(absent || unreachable),
    });
  }
  if (parts.length)
    findings.push({
      title: "Current preview",
      detail:
        "Retrieved " +
        parts.length +
        (parts.length === 1 ? " DICOM object." : " DICOM objects."),
    });
  if (reportStatus)
    findings.push({
      title: "Clinical reports",
      detail:
        "Could not load the optional reports. Check DiagnosticReport permissions.",
      review: true,
    });
  const refs = reports
    .flatMap((r) => (Array.isArray(r.imagingStudy) ? r.imagingStudy : []))
    .filter(
      (r) =>
        r?.identifier?.system === "urn:dicom:uid" &&
        typeof r.identifier.value === "string",
    );
  if (searchComplete && refs.length) {
    const matched = refs.filter((r) =>
      studies.some(
        (s) => s.uid && s.uid === r.identifier?.value?.replace(/^urn:oid:/, ""),
      ),
    ).length;
    findings.push({
      title: "Clinical reports",
      detail:
        matched +
        " of " +
        refs.length +
        " report references match visible study UIDs." +
        (matched < refs.length
          ? " Release policies can limit visibility."
          : ""),
      review: matched < refs.length,
    });
  }
  for (const c of calls
    .filter(
      (c) =>
        !c.operation.startsWith("WADO-RS · ") &&
        !c.operation.startsWith("FHIR · ") &&
        (c.status >= 400 || !c.status || c.status === 206),
    )
    .slice(-5)) {
    const hint =
      (
        {
          401: "Check registration and token validity.",
          403: "Check patient binding and granted permissions.",
          406: "Check the requested transfer syntax.",
          206: "Partial response. Confirm whether all expected images were returned.",
          503: "Service unavailable. Check later attempts.",
        } as Record<number, string>
      )[c.status] || "Inspect this step in API requests.";
    findings.push({
      title: c.operation,
      detail: (c.status ? "HTTP " + c.status : "No response") + " · " + hint,
      review: true,
      requestId: c.requestId,
    });
  }
  if (error && !interrupted && !discoveryIssue)
    findings.push({
      title: "Workflow stopped",
      detail:
        [
          "Check SMART discovery for a token endpoint and an advertised imaging service.",
          "Check client registration, permissions and the patient binding for each authorized imaging server.",
          "Check the ImagingStudy search response and its pagination links. Expected a FHIR Bundle.",
          "Check the study UID and the referenced WADO-RS Endpoint address.",
          "Check the retrieval response, multipart boundaries and transfer syntax.",
          "Check whether the client can decode this DICOM transfer syntax.",
        ][Math.max(0, steps.length - 1)] ||
        "Inspect API requests for the last response.",
      review: true,
    });
  return (
    <>
      <p>
        The reference client checks only the steps it reached. Opening this
        report sends no requests.
      </p>
      <CheckReport
        title="SMART Imaging · Client-generated server conformance report"
        findings={findings}
        extra={spot}
      >
        {connected && released.length > 0 && <Coverage />}
      </CheckReport>
    </>
  );
}

function Viewer() {
  const count = useViewer((s) => s.calls.length);
  const base = useViewer((s) => s.iss);
  const isConnected = useViewer((s) => s.connected);
  const idle = useViewer(
    (s) => !!s.authorizing || (!s.steps.length && !s.error && !s.busy),
  );
  return (
    <>
      <Header />
      <main className="wrap viewer">
        <h1>Reference client</h1>
        <p>
          Exercise the SMART Imaging APIs from discovery to DICOM retrieval. Use
          synthetic data only.
        </p>
        <div className={idle ? "viewer-start" : ""}>
          <Connection />
          {idle && (
            <div className="preview" aria-hidden="true">
              <SlicePrint />
            </div>
          )}
        </div>
        {!idle && count > 0 && (
          <a className="inspector-link" href="#requests">
            Inspect API requests ({count}) ↓
          </a>
        )}
        {!idle && !isConnected && <SandboxChecks key={base} />}
        <div className="board" hidden={idle}>
          <Progress />
          <Images />
        </div>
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
