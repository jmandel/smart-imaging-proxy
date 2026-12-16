import { activityURL } from "./saved";
import { Footer } from "./footer";
import { Edition, SlicePrint } from "./art";
import type { Algorithm } from "./client-key";
import { Header } from "./header";
import { createRoot } from "react-dom/client";
import { useState, useEffect, useRef } from "react";
import {
  useViewer,
  set,
  recalled,
  demo,
  preset,
  defaultScope,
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
      <p>
        Already registered? Use the client ID above. Otherwise register with the
        sandbox operator or use the advertised registration endpoint.
      </p>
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
      <button
        type="button"
        disabled={busy || !metadata || !scope.trim()}
        id="register"
        onClick={() => task(registerOnly)}
      >
        Register dynamically
      </button>
      <p>
        The client reads SMART discovery and sends the registration JSON if the
        server offers registration. Check the returned ID before connecting.
      </p>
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
    </section>
  );
}
function Connection() {
  const {
    expanded,
    iss,
    backend,
    signed,
    alg,
    client,
    patient,
    independentPatient,
    busy,
    connected,
    debugLink,
    error,
  } = useViewer();
  const [configuring, configure] = useState(!preset(iss) && !client);
  const builtIn = preset(iss);
  const changeBase = (value: string) => {
    const local = preset(value);
    set({
      iss: value,
      client: recalled(value, backend, signed, alg),
      scope: defaultScope(value, backend),
      override: "",
      debugLink: "",
      patient: local ? "sam-example" : "",
      independentPatient:
        local && /\/(independent|mixed)\//.test(value) ? "ris-987" : "",
      error: "",
    });
    configure(!local);
  };
  return (
    <details
      className="card connection"
      id="connection"
      open={expanded}
      onToggle={(e) => set({ expanded: e.currentTarget.open })}
    >
      <summary>
        {connected ? "Connection settings" : "Connect to a sandbox"}
      </summary>
      <form
        id="form"
        onSubmit={(e) => {
          e.preventDefault();
          task(connect);
        }}
      >
        <div className="row client-target">
          <b>{builtIn ? "Reference sandbox" : "Your sandbox"}</b>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              changeBase(builtIn ? "" : demo);
              document.querySelector<HTMLInputElement>("#iss")?.focus();
            }}
          >
            {builtIn ? "Use another server" : "Use shared sandbox"}
          </button>
        </div>
        <label>
          Clinical FHIR base URL
          <input
            id="iss"
            type="url"
            required
            spellCheck={false}
            value={iss}
            placeholder="https://ehr.example.org/fhir"
            disabled={busy}
            onChange={(e) => changeBase(e.target.value)}
          />
        </label>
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
                signed: s,
                client: recalled(iss, b, s, alg),
                scope: defaultScope(iss, b),
                error: "",
                debugLink: "",
              });
              configure(!builtIn);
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
              ? "Use the authorization code flow with PKCE. The app signs the token request with its private key."
              : "Use the authorization code flow with PKCE. No signing key is needed."}
        </p>
        {backend &&
          (iss === demo ? (
            <label>
              Sample patient
              <select
                value={patient}
                onChange={(e) => set({ patient: e.target.value })}
              >
                <option value="sam-example">
                  Sam · CT, MRI and chest X-rays
                </option>
                <option value="art-example">
                  Art · Geometric test patterns
                </option>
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
        <label>
          Client ID
          <input
            id="client"
            disabled={busy}
            spellCheck={false}
            placeholder="Enter your ID or register below"
            value={client}
            onChange={(e) => set({ client: e.target.value, debugLink: "" })}
          />
        </label>
        {builtIn && !signed && client === "viewer" && (
          <p className="mode-note">
            Already registered. Choose a sample account when you connect. The
            client searches for the patient in the authorization grant.
          </p>
        )}
        {debugLink && (
          <a href={activityURL(debugLink)} target="_blank" rel="noreferrer">
            Open private activity and test conditions ↗
          </a>
        )}
        <button className="primary" id="connect" disabled={busy}>
          {busy
            ? "Working…"
            : client.trim()
              ? "Connect"
              : "Register and connect"}
        </button>
        <details
          id="additional"
          open={configuring}
          onToggle={(e) => configure(e.currentTarget.open)}
        >
          <summary>
            Client setup ·{" "}
            {backend
              ? "public key and scopes"
              : signed
                ? "redirect URI, public key and scopes"
                : "redirect URI and scopes"}
          </summary>
          {configuring && <Setup />}
        </details>
        <p className="mode-note">
          If a request goes to another service, confirm where the client will
          send it. This check applies to this connection.{" "}
          <a
            href={spec + "app-token-handling"}
            target="_blank"
            rel="noreferrer"
          >
            Spec · How tokens cross servers ↗
          </a>
        </p>
        {error && <a href="#error">See connection error ↓</a>}
      </form>
    </details>
  );
}
function Calls() {
  const { calls, debugLink } = useViewer();
  if (!calls.length) return null;
  return (
    <section className="card calls">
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
function Viewer() {
  const idle = useViewer((s) => !s.steps.length && !s.error && !s.busy);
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
            <aside className="preview">
              <SlicePrint />
              <h2>Follow the API calls</h2>
              <p>
                See which services answered, inspect the granted access and
                search for studies. Preview a retrieved image or download the
                DICOM file.
              </p>
              <a href={spec + "discovery-app"} target="_blank" rel="noreferrer">
                Spec · SMART Imaging workflow ↗
              </a>
            </aside>
          )}
        </div>
        <div className="board" hidden={idle}>
          <Progress />
          <Images />
        </div>
        <Calls />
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
