import { presets } from "./presets";
import { OperatorRegistrations } from "./inventory";
import { Admin } from "./admin";
import { Footer } from "./footer";
import { Edition, AccountMark } from "./art";
import { save as remember } from "./saved";
import { Interop } from "./interop";
import { Instructions, ServiceFields, Reading } from "./setup";
import { Copy, request, Developer, OperatorActivity } from "./developer";
import { Home, Selector, modeFor, roles } from "./home";
import { Header } from "./header";
import { createRoot } from "react-dom/client";
import { useState, useEffect, type FormEvent } from "react";
import { create } from "zustand";

const missing = !!document.querySelector("#root>main");
const { pathname, search } = location;
const query = new URLSearchParams(search);
const fragment = new URLSearchParams(
  pathname === "/admin" ? "" : location.hash.slice(1),
);
const id = query.get("id");
const suggestedName = query.get("name")?.trim().slice(0, 100);
const credential = fragment.get("key");
const debug = fragment.get("debug");
if (debug) window.history.replaceState(null, "", pathname + search);
const useApp = create(() => ({
  busy: false,
  error: "",
}));
async function task(fn: () => Promise<void>) {
  useApp.setState({ busy: true, error: "" });
  try {
    await fn();
  } catch (e) {
    useApp.setState({
      error: e instanceof Error ? e.message : "Please try again.",
    });
  } finally {
    useApp.setState({ busy: false });
  }
}
const clients = {
  patient: {
    name: "Public app",
    hint: "Browser and mobile apps use authorization code with PKCE (S256) and no client secret.",
  },
  confidential: {
    name: "Confidential app",
    hint: "Use authorization code with PKCE (S256). Your server authenticates with private_key_jwt at the token endpoint.",
  },
  backend: {
    name: "Backend service",
    hint: "Use client_credentials with private_key_jwt for access without a user.",
  },
};
type Method = keyof typeof clients;

function Client({ data: initial }: { data: any }) {
  const [d, setData] = useState(initial);
  const [layouts] = useState(
    () => new Map([[pathname.replace(/\/$/, ""), initial]]),
  );
  const current = new URL(d.base).pathname.split("/")[2];
  const { busy, error } = useApp();
  const methods: Method[] = d.clientTypes ?? Object.keys(clients);
  const [method, setMethod] = useState<Method>(
    () => methods.find((m) => m === query.get("mode")) ?? methods[0],
  );
  const [secret, setSecret] = useState(debug);
  const [byURL, useURL] = useState(false);
  const backend = method === "backend";
  const signed = method !== "patient";

  useEffect(() => {
    if (!initial.topology) return;
    function restore() {
      const layout = layouts.get(location.pathname.replace(/\/$/, ""));
      if (secret || useApp.getState().busy || !layout) return location.reload();
      useApp.setState({ error: "" });
      setData(layout);
    }
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, [initial, layouts, secret]);
  function chooseLayout(path: string) {
    if (busy || path === new URL(d.base).pathname) return;
    task(async () => {
      const layout = layouts.get(path) ?? (await request(path + "/info"));
      layouts.set(path, layout);
      history.pushState(null, "", path);
      setData(layout);
    });
  }
  if (secret)
    return (
      <Developer base={d.base} clinicalBase={d.clinicalBase} secret={secret} />
    );
  const registrationBody = (
    name: string,
    redirect: string,
    jwks?: unknown,
  ) => ({
    client_name: name,
    grant_types: [backend ? "client_credentials" : "authorization_code"],
    token_endpoint_auth_method: signed ? "private_key_jwt" : "none",
    redirect_uris: backend ? undefined : [redirect],
    ...(signed
      ? byURL
        ? {
            jwks_uri:
              typeof jwks === "string"
                ? jwks
                : "https://app.example.org/jwks.json",
          }
        : { jwks }
      : {}),
  });
  const register = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(e.currentTarget));
    task(async () => {
      let jwks;
      if (signed && byURL) jwks = String(v.jwks_uri).trim();
      else if (signed) {
        try {
          jwks = JSON.parse(String(v.keys));
        } catch {
          throw Error("Paste a public JWKS as JSON.");
        }
        if (
          !Array.isArray(jwks?.keys) ||
          !jwks.keys.length ||
          jwks.keys.some((key: any) => !key?.kid || key.d || key.k)
        ) {
          throw Error(
            "Supply only public keys, each with a key ID (kid). Keep private keys on your server.",
          );
        }
      }
      const result = await request(
        d.registration,
        "POST",
        registrationBody(String(v.name), String(v.redirect), jwks),
      );
      if (result.debug_key)
        remember({
          kind: "client",
          id: result.client_id,
          name: String(v.name || "Client"),
          method: clients[method].name,
          base: d.base,
          clinicalBase: d.clinicalBase,
          secret: result.debug_key,
        });
      setSecret(result.debug_key);
    });
  };
  const args = new URLSearchParams({
    iss: d.clinicalBase,
    mode: method,
    ...(backend ? { patient: d.patient } : {}),
  });
  if (backend && d.independentPatient)
    args.set("independentPatient", d.independentPatient);
  if (d.mode === "external-authorization") args.set("client_id", "");
  else if (method === "patient") args.set("client_id", "viewer");
  const clientUrl = "/client?" + args;
  return (
    <>
      <small>
        {d.topology ? "Shared test environment" : "Sandbox for app developers"}
      </small>
      <h1>{d.name}</h1>

      {d.topology && (
        <section className="layouts" aria-label="Test environments">
          <div className="row">
            <h2>Test environments</h2>
            <span>Register your app separately in each sandbox.</span>
          </div>
          <div className="layout-choices">
            {Object.entries(presets).map(([id, [label]]) => (
              <a
                key={id}
                href={"/s/" + id}
                aria-current={id === current ? "page" : undefined}
                onClick={(e) => {
                  if (
                    e.metaKey ||
                    e.ctrlKey ||
                    e.altKey ||
                    e.shiftKey ||
                    e.button !== 0
                  )
                    return;
                  e.preventDefault();
                  chooseLayout(e.currentTarget.pathname);
                }}
              >
                {label}
              </a>
            ))}
          </div>
          <p aria-live="polite">{presets[current]?.[1]}</p>
        </section>
      )}
      <section className="card discovery">
        <div className="row">
          <h2>Clinical FHIR base</h2>
          <a
            target="_blank"
            rel="noreferrer"
            href={d.clinicalBase + "/.well-known/smart-configuration"}
          >
            SMART configuration ↗
          </a>
        </div>
        <Copy key={d.clinicalBase} value={d.clinicalBase} />
        <p className="hint">Use this URL to start SMART discovery.</p>
      </section>
      <a className="mobile-trial" href={clientUrl}>
        Try the reference client →
      </a>
      <div className="workspace">
        <div>
          <section className="card">
            <h2>{backend ? "Register a service" : "Register an app"}</h2>
            <div className="row switch" role="group" aria-label="Access method">
              {methods.map((key) => (
                <button
                  key={key}
                  disabled={busy}
                  aria-pressed={key === method}
                  onClick={() => {
                    setMethod(key);
                    useApp.setState({ error: "" });
                  }}
                >
                  {clients[key].name}
                </button>
              ))}
            </div>
            <p className="hint method-help">
              {clients[method].hint}{" "}
              <a
                target="_blank"
                rel="noreferrer"
                href={
                  "https://hl7.org/fhir/smart-app-launch/" +
                  (backend ? "backend-services.html" : "app-launch.html")
                }
              >
                Spec · {backend ? "Backend Services" : "SMART App Launch"} ↗
              </a>
            </p>
            {d.mode === "external-authorization" ? (
              <p>
                {d.registrationGuide ? (
                  <a
                    href={d.registrationGuide}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Operator’s registration instructions ↗
                  </a>
                ) : !d.registration ? (
                  "Ask the operator for a client ID."
                ) : null}{" "}
                {d.registration && (
                  <>
                    Send dynamic registrations by POST to{" "}
                    <code>{d.registration}</code>.
                  </>
                )}
              </p>
            ) : (
              <>
                <details className="dynreg">
                  <summary>Dynamic registration via API</summary>
                  <p>
                    This form uses the same API for public apps, confidential
                    apps and backend services. Send a JSON POST to the{" "}
                    <code>registration_endpoint</code> in SMART discovery.
                  </p>
                  <Copy value={d.registration} />
                  <p>
                    Example for{" "}
                    {backend
                      ? "a backend service"
                      : signed
                        ? "a confidential app"
                        : "a public app"}
                    .{" "}
                    {signed &&
                      (byURL
                        ? "Use your public JWKS URL. "
                        : "Replace the example key with your public JWK. ")}
                    {!backend && "Use your app’s redirect URL."}
                  </p>
                  <Copy
                    value={JSON.stringify(
                      registrationBody(
                        "My imaging app",
                        "http://localhost:3000/callback",
                        {
                          keys: [
                            {
                              kty: "EC",
                              crv: "P-256",
                              kid: "key-1",
                              x: "<public x>",
                              y: "<public y>",
                            },
                          ],
                        },
                      ),
                      null,
                      2,
                    )}
                  />
                  <p>
                    The response includes your <code>client_id</code> and a
                    private <code>debug_key</code> for request activity and test
                    conditions.
                  </p>
                  <a href="/guides/client.txt" target="_blank" rel="noreferrer">
                    API guide ↗
                  </a>
                </details>
                <form onSubmit={register}>
                  <label>
                    App name
                    <input
                      name="name"
                      defaultValue={suggestedName || "My imaging app"}
                      required
                    />
                  </label>
                  {!backend && (
                    <label>
                      Redirect URL{" "}
                      <span className="field-format">HTTPS or loopback</span>
                      <input
                        required
                        type="url"
                        name="redirect"
                        placeholder="http://localhost:3000/callback"
                      />
                    </label>
                  )}
                  {signed && (
                    <div>
                      <div
                        className="switch"
                        role="group"
                        aria-label="Public signing keys"
                      >
                        {[false, true].map((url) => (
                          <button
                            key={String(url)}
                            type="button"
                            aria-pressed={byURL === url}
                            onClick={() => useURL(url)}
                          >
                            {url ? "JWKS URL" : "Paste JWKS"}
                          </button>
                        ))}
                      </div>
                      {byURL ? (
                        <label>
                          Public JWKS URL
                          <input
                            type="url"
                            name="jwks_uri"
                            required
                            placeholder="https://app.example.org/jwks.json"
                          />
                          <span className="hint">
                            We read this public HTTPS address at registration
                            and each time you request a token. Rotate keys at
                            the same URL.
                          </span>
                        </label>
                      ) : (
                        <label>
                          Public JWKS
                          <textarea
                            required
                            name="keys"
                            placeholder='{"keys":[…]}'
                          />
                          <span className="hint">
                            Keep your private key on your server.
                          </span>
                        </label>
                      )}
                      <p className="hint">
                        Use ES256, ES384 or RS384 with a distinct key ID for
                        each signing key.
                      </p>
                    </div>
                  )}
                  <button className="primary" disabled={busy}>
                    Get client ID
                  </button>
                </form>
              </>
            )}
            {error && <p role="alert">{error}</p>}
            <p className="hint registration-scopes">
              Scopes to request
              <code>
                {backend
                  ? "system/ImagingStudy.rs"
                  : "launch/patient patient/ImagingStudy.rs"}
              </code>
            </p>
          </section>
        </div>
        <aside>
          <section className="card">
            <h2>
              {d.artPatient || (d.empty && !backend)
                ? "Sample patients"
                : "Sample patient"}
            </h2>
            <div className="account">
              <AccountMark kind="patient" />
              <b>
                {d.mode === "complete" && "Sam · "}
                {d.patient}
              </b>
              <span>
                {d.expected ||
                  (d.mode === "complete" ? "CT, MRI and chest X-ray" : "") ||
                  d.studies
                    .map(
                      (s: any) =>
                        s.description.replace(/^SYNTHETIC: /i, "") +
                        " · " +
                        s.instances +
                        " images",
                    )
                    .join(" / ") ||
                  "One mapped study"}
              </span>
            </div>
            {d.artPatient && (
              <div className="account">
                <AccountMark kind="art" />
                <b>Art · {d.artPatient}</b>
                <span>CT, MR, X‑ray and RGB patterns</span>
              </div>
            )}
            {d.empty && !backend && (
              <div className="account empty">
                <AccountMark kind="empty" />
                <b>
                  {d.mode === "complete" && "Robin · "}
                  {d.empty}
                </b>
                <span>Optional test · No studies</span>
              </div>
            )}
            {!backend && d.mode === "complete" && (
              <div className="account">
                <AccountMark kind="guardian" />
                <b>Sam’s guardian · sam-guardian</b>
                <span>
                  Request <code>openid fhirUser</code> for access to Sam’s CT
                  only.
                </span>
              </div>
            )}
            <a className="primary" href={clientUrl}>
              Open reference client →
            </a>
            {d.mode === "complete" && (
              <p className="hint">
                Try this flow without registering your own app. Follow each
                request and inspect the images.
              </p>
            )}
            <details>
              <summary>Example search after authorization</summary>
              <h3>{d.patient}</h3>
              <Copy value={d.search} />
              {d.artSearch && (
                <>
                  <h3>{d.artPatient}</h3>
                  <Copy value={d.artSearch} />
                </>
              )}
              {!backend && d.empty && (
                <>
                  <h3>{d.empty}</h3>
                  <Copy value={d.emptySearch} />
                </>
              )}
              {d.secondaryBase && <h3>Second server · {d.patient}</h3>}
              {d.secondaryBase && (
                <Copy
                  value={
                    d.secondaryBase +
                    "/ImagingStudy?patient=ris-987&_include=ImagingStudy:endpoint"
                  }
                />
              )}
              <p>
                Use the grant to find studies. To retrieve images, append the
                study path to the full address of its included Endpoint.
              </p>
            </details>
          </section>
        </aside>
      </div>
      <Reading />
    </>
  );
}
const api = "/api/sandboxes" + (id ? "/" + id : "");
function Setup({ data: d }: { data?: any }) {
  const [same, unify] = useState(
    !!d?.clinicalBase && d.clinicalBase === d.imagingBase,
  );
  const [picked, change] = useState<string[]>(() => {
    if (d)
      return roles.filter(
        (r) =>
          r === d.mode ||
          (r === "external-ehr" && d.clinicalBase) ||
          (r === "external-imaging" && d.imagingBase) ||
          (r === "archive" && d.archiveBase),
      );
    const initial = (query.get("services") || query.get("mode") || "").split(
      ",",
    );
    return roles.filter((r) => initial.includes(r));
  });
  const mode = d?.mode || modeFor(picked);
  const { busy } = useApp();
  const save = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const v: any = Object.fromEntries(new FormData(e.currentTarget));
    if (!mode || mode === "client") return;
    task(async () => {
      if (v.inspectionKeys) {
        try {
          const parsed = JSON.parse(v.inspectionKeys);
          if (
            !Array.isArray(parsed.keys) ||
            !parsed.keys.length ||
            parsed.keys.some(
              (k: any) =>
                !k?.kid ||
                ["d", "p", "q", "dp", "dq", "qi", "oth", "k"].some(
                  (x) => x in k,
                ),
            )
          )
            throw Error();
          v.inspectionKeys = parsed;
        } catch {
          throw Error(
            "Use a JSON object with a keys array containing public signing keys.",
          );
        }
      } else if ("inspectionKeys" in v) v.inspectionKeys = null;
      const result = await request(
        api,
        d ? "PUT" : "POST",
        { ...v, mode, allowDraft: true, enabled: !d || !!v.enabled },
        credential,
      );
      const sid = d ? id! : result.id;
      const base = location.origin + "/s/" + sid;
      remember({
        kind: "sandbox",
        id: sid,
        name: String(v.name),
        base,
        clinicalBase: v.clinicalBase || base + "/fhir",
        secret: d ? credential! : result.key,
      });
      if (d) location.reload();
      else location.assign("/manage?id=" + result.id + "#key=" + result.key);
    });
  };
  return (
    <>
      <small>{d ? "Private operator settings" : "Server setup"}</small>
      <h1>{d ? d.name : "Offer a sandbox"}</h1>
      {!d && <Selector same={same} picked={picked} change={change} />}
      {d && <Instructions d={d} api={api} operatorKey={credential} />}
      {d && credential && (
        <>
          <OperatorRegistrations
            url={api + "/registrations"}
            secret={credential}
          />
          <OperatorActivity url={api + "/activity"} secret={credential} />
        </>
      )}
      <section hidden={!mode || mode === "client"} className="card setup-form">
        <h2>{d ? "Edit settings" : "Connect your services"}</h2>
        {!d && (
          <p>
            Enter your test endpoints. We’ll generate the settings and sample
            requests for this combination of services.
          </p>
        )}
        <form onSubmit={save}>
          <label>
            Sandbox name {mode === "complete" && "(optional)"}
            <input
              name="name"
              required={mode !== "complete"}
              defaultValue={
                d?.name || (!d && suggestedName) || "My imaging sandbox"
              }
              placeholder="My sandbox"
              onFocus={(e) => {
                if (!d && e.target.value === "My imaging sandbox")
                  e.target.select();
              }}
            />
          </label>
          <ServiceFields same={same} unify={unify} d={d} picked={picked} />
          {d && (
            <>
              <label>
                <input
                  name="enabled"
                  type="checkbox"
                  disabled={!d.enabled && !!d.pendingOrigins.length}
                  defaultChecked={d.enabled}
                />{" "}
                Enable testing
              </label>
              <p>
                Turn off testing to disable the public setup page and endpoints.
                You can still edit this sandbox.
              </p>
              <p>
                App registrations and diagnostics stay available. Changing a
                connection resets active sessions and image links. Editing only
                the name or instructions leaves them intact.
              </p>
            </>
          )}
          <button type="submit" disabled={busy} className="primary">
            {d
              ? "Save settings"
              : picked.includes("external-ehr")
                ? "Create sandbox and generate configuration"
                : "Create sandbox"}
          </button>
        </form>
        {picked.length > 0 && <Reading picked={picked} />}
      </section>
    </>
  );
}
function App() {
  const [data, set] = useState<any>();
  const { error, busy } = useApp();
  useEffect(() => {
    if (error)
      document
        .querySelector("[role=alert]")
        ?.scrollIntoView({ block: "nearest" });
  }, [error]);
  const url =
    pathname === "/manage"
      ? api
      : pathname.startsWith("/s/")
        ? pathname.replace(/\/$/, "") + "/info"
        : "";
  useEffect(() => {
    if (url && !missing)
      task(async () => {
        const result = await request(url, "GET", undefined, credential);
        if (pathname === "/manage" && id && credential)
          remember({
            kind: "sandbox",
            id,
            name: result.name,
            base: result.base,
            clinicalBase: result.setup.clinicalBase,
            secret: credential,
          });
        set(result);
      });
  }, []);
  return (
    <>
      <Header />
      <main className="wrap">
        {missing ? (
          <>
            <h1>Page unavailable</h1>
            <p>This link may be out of date or the sandbox may be disabled.</p>
            <a href="/">Return to SMART Imaging Access →</a>
          </>
        ) : url && !data ? (
          busy ? (
            "Loading…"
          ) : null
        ) : pathname === "/admin" ? (
          <Admin />
        ) : pathname === "/interop" ? (
          <Interop />
        ) : pathname === "/" ? (
          <Home />
        ) : pathname.startsWith("/s/") ? (
          <Client data={data} />
        ) : (
          <Setup data={data} />
        )}
        {error && !(pathname.startsWith("/s/") && data) && (
          <div role="alert">{error}</div>
        )}
      </main>
      <Footer />
    </>
  );
}
createRoot(document.getElementById("root")!).render(
  <Edition>
    <App />
  </Edition>,
);
