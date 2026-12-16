import { localDocument, externalDocument } from "../src/discovery";
import { useState } from "react";
import { Copy, request } from "./developer";
import { roles } from "./home";

const ig = "https://build.fhir.org/ig/argonautproject/smart-imaging/en/";
export function Reading({ picked = roles }: { picked?: string[] }) {
  const [auth, ehr, imaging, archive] = roles.map((r) => picked.includes(r));
  const refs = [
    ehr && ["SMART discovery", "discovery-app"],
    (auth || ehr || imaging) && [
      "Patient references",
      "specification.html#patient-references",
    ],
    (auth || ehr || imaging) && ["Token validation", "cooperating-servers"],
    imaging && ["Study search", "finding-studies-app"],
    (imaging || archive) && ["Image retrieval", "retrieving-images-app"],
  ].filter(Boolean) as string[][];
  return (
    <aside className="reading">
      <strong>Background · SMART Imaging Access specification</strong>
      <div className="row">
        {refs.map(([name, link]) => (
          <a
            key={link}
            target="_blank"
            rel="noreferrer"
            href={
              ig + (link.includes("#") ? link : "specification.html#" + link)
            }
          >
            {name} ↗
          </a>
        ))}
      </div>
    </aside>
  );
}
function Snippet({ label, data }: { label: string; data: unknown }) {
  const text = JSON.stringify(data, null, 2);
  return (
    <details className="snippet">
      <summary>{label}</summary>
      <Copy value={text} />
    </details>
  );
}
function Publish({ base, data }: { base: string; data: any }) {
  const url = base + "/.well-known/smart-configuration";
  const [result, set] = useState("");
  async function check() {
    set("Checking…");
    try {
      const res = await fetch(url, {
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
        referrerPolicy: "no-referrer",
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok)
        return set(
          "Discovery returned HTTP " +
            res.status +
            ". Check the path and allow anonymous GET.",
        );
      const actual = await res.json();
      const missing = [
        "issuer",
        "authorization_endpoint",
        "token_endpoint",
        "introspection_endpoint",
        "registration_endpoint",
        "patient_reference_base",
      ].filter((k) => data[k] && actual[k] !== data[k]);
      const has = (src: any, cap: string) =>
        Array.isArray(src?.capabilities) && src.capabilities.includes(cap);
      if (
        has(data, "smart-imaging-access") &&
        !has(actual, "smart-imaging-access")
      )
        missing.push("capabilities");
      for (const e of data.associated_endpoints) {
        const a = actual.associated_endpoints?.find(
          (x: any) => x.url === e.url,
        );
        if (
          !a ||
          a.patient_reference_base !== e.patient_reference_base ||
          (has(e, "smart-imaging-access") && !has(a, "smart-imaging-access"))
        )
          missing.push("associated_endpoints for " + e.url);
      }
      set(
        missing.length
          ? "Check these values against the sample — " + missing.join(", ")
          : "Issuer, endpoints and patient reference base match this setup.",
      );
    } catch {
      set(
        "Couldn’t read discovery. Check HTTPS, CORS, the URL and JSON. You can also open the URL directly.",
      );
    }
  }
  return (
    <div className="publish">
      <p>
        Serve JSON at this exact path. Keep the FHIR base path. Allow public GET
        and browser access from <code>{location.origin}</code>.
      </p>
      <Copy value={url} />
      <p>
        Merge the endpoint and patient mappings into your SMART metadata.
        Advertise only the grants, scopes and capabilities you actually support.
      </p>
      <Snippet label="SMART configuration JSON" data={data} />
      <a
        download="smart-configuration.json"
        href={
          "data:application/json;charset=utf-8," +
          encodeURIComponent(JSON.stringify(data, null, 2))
        }
      >
        Download JSON ↓
      </a>
      <div className="row">
        <button type="button" onClick={check}>
          Check published discovery
        </button>
        <a href={url} target="_blank" rel="noreferrer">
          Open your endpoint ↗
        </a>
      </div>
      {result && <p role="status">{result}</p>}
    </div>
  );
}
export function Instructions({
  d,
  api,
  operatorKey,
}: {
  d: any;
  api: string;
  operatorKey: string | null;
}) {
  const [checking, setChecking] = useState(false);
  const [archiveStatus, setArchiveStatus] = useState("");
  async function checkArchive() {
    setChecking(true);
    setArchiveStatus("");
    try {
      const { series, instances } = await request(
        api + "/check-archive",
        "POST",
        {},
        operatorKey,
      );
      setArchiveStatus(
        "Metadata verified. Found " +
          series +
          " series and " +
          instances +
          (instances === 1 ? " instance." : " instances.") +
          " Use the reference client to test image retrieval.",
      );
    } catch (error) {
      setArchiveStatus(
        error instanceof Error
          ? error.message
          : "Could not check study metadata.",
      );
    } finally {
      setChecking(false);
    }
  }

  const { clinicalBase: C, imagingBase: I, search, emptySearch } = d.setup;
  const auth = !!d.issuer,
    ehr = !!d.clinicalBase,
    imaging = !!d.imagingBase,
    archive = !!d.archiveBase;
  const patient = C + "/Patient/" + d.patient;
  const doc = d.discovery.clinical;
  const scope = "patient/ImagingStudy.rs";
  const both = C === I;
  const service = [!ehr && "clinical FHIR", !imaging && "imaging FHIR"]
    .filter(Boolean)
    .join(" and ");
  const grant = {
    active: true,
    iss: doc.issuer,
    aud: [...new Set([C, I])],
    exp: Math.floor(Date.now() / 1000) + 3600,
    client_id: "sample-app",
    scope: "launch/patient patient/Patient.r " + scope,
    patient: d.patient,
    authorization_details: [
      { type: "smart_on_fhir", locations: [C], patient: d.patient },
      ...(both
        ? []
        : [{ type: "smart_on_fhir", locations: [I], patient, scope }]),
    ],
  };
  const params = new URLSearchParams({
    iss: C,
    patient: d.patient,
    mode: d.setup.clientTypes?.[0] || "patient",
    client_id: auth ? "" : "viewer",
  });
  return (
    <>
      <section className="card handoff">
        <h2>{d.enabled ? "Connect your services" : "Sandbox disabled"}</h2>
        <p>
          This browser keeps this page in Saved setups. Anyone with the link can
          change your setup.
        </p>
        <div className="row shortcuts">
          {d.enabled && (
            <a href={"/client?" + params} target="_blank" rel="noreferrer">
              Test with the reference client ↗
            </a>
          )}
          <button
            type="button"
            onClick={() => {
              const el = document.querySelector<HTMLDetailsElement>(".ops");
              if (el) {
                el.open = true;
                el.scrollIntoView();
              }
            }}
          >
            View sandbox activity
          </button>
          <button
            type="button"
            onClick={() =>
              document.querySelector(".setup-form")?.scrollIntoView()
            }
          >
            Edit settings
          </button>
        </div>
        {!!d.pendingOrigins.length && (
          <div className="notice">
            <strong>Waiting for host approval</strong>
            <p>
              {["imaging.argo.run", "smart-imaging-reference.exe.xyz"].includes(
                location.hostname,
              ) ? (
                <>
                  Ask the reference host{" "}
                  <a
                    href="https://github.com/jmandel"
                    target="_blank"
                    rel="noreferrer"
                  >
                    @jmandel ↗
                  </a>{" "}
                  to approve the following origins. Send only this list.
                </>
              ) : (
                <>
                  Have the administrator of <code>{location.host}</code> add
                  these origins to <code>TRUSTED_ORIGINS</code> and restart the
                  service.
                </>
              )}{" "}
              Keep keys and this page private. Reload after approval, then
              select Enable testing in Edit settings and save.
            </p>
            <Copy value={d.pendingOrigins.join(",")} />
          </div>
        )}
        <div className="plan">
          {ehr && (
            <section>
              <h3>
                {both
                  ? "Publish discovery for your combined FHIR server"
                  : "Publish discovery on your clinical server"}
              </h3>
              <Publish base={C} data={doc} />
              <h4>Sample Patient records to serve</h4>
              {[d.patient, d.empty].filter(Boolean).map((id, i) => (
                <div key={id}>
                  <Copy value={C + "/Patient/" + id} />
                  <Snippet
                    label={
                      i ? "Patient without studies" : "Patient with studies"
                    }
                    data={{
                      resourceType: "Patient",
                      id,
                      name: [
                        { given: [i ? "Robin" : "Sam"], family: "Example" },
                      ],
                    }}
                  />
                </div>
              ))}
              <p>
                Require a valid grant with <code>patient/Patient.r</code> for a
                Patient read. Reject requests for another patient. Image search
                alone won’t exercise this read.
              </p>
            </section>
          )}
          {auth && (
            <section>
              <h3>Register the reference {service} service</h3>
              <p>
                Allow this Backend Services client to request{" "}
                <code>system/introspect</code> with a signed ES256 assertion.
                This registration is separate from the app that reads images.
              </p>
              <Copy value={d.introspectionId} />
              <Snippet
                label="Public signing keys (JWKS) to register with your authorization server"
                data={d.inspectionKeys}
              />
              <p>
                The reference server requests its own access token at{" "}
                <code>{d.tokenUrl}</code>. It uses that token in the
                Authorization header when it sends the app’s token to{" "}
                <code>{d.introspectionUrl}</code> for validation.
              </p>
              {d.userApps !== "none" && (
                <>
                  {" "}
                  <p>
                    Accept <code>{C}</code> as the app’s launch audience. Return
                    the patient ID and endpoint bindings in the app token
                    response. Include both FHIR audiences in introspection. Use
                    the registered client ID and a current expiry.
                  </p>
                  <Snippet
                    label="Example patient introspection response"
                    data={grant}
                  />
                </>
              )}
              <p>
                {d.systemClient ? (
                  <>
                    For backend access, issue{" "}
                    <code>system/ImagingStudy.rs</code> to{" "}
                    <code>{d.systemClient}</code> without patient or user
                    claims.
                  </>
                ) : (
                  "The reference services accept patient grants only until you add a backend app ID."
                )}
              </p>
              {imaging && (
                <p>
                  Your imaging server checks app tokens with your authorization
                  server directly. Give it its own credentials.
                </p>
              )}
              {ehr && (
                <p>
                  Configure your clinical server to check tokens with your
                  authorization server before returning a Patient record.
                </p>
              )}
            </section>
          )}
          {!auth && (imaging || ehr) && (
            <section>
              <h3>Check app tokens with the reference authorization server</h3>
              <p>
                {d.inspectionKeys?.keys.length
                  ? "Your server’s public signing keys are registered."
                  : "Add your server’s public signing keys in Edit settings before checking tokens."}{" "}
                {ehr &&
                  imaging &&
                  !both &&
                  "Both services use this client ID. Give each signing key a unique kid."}
              </p>
              <p>
                Use client ID <code>{d.introspectionId}</code>. POST form data
                with <code>grant_type=client_credentials</code>,{" "}
                <code>scope=system/introspect</code> and a private_key_jwt
                assertion. Set iss and sub to the client ID and aud to this
                token URL.
              </p>
              <Copy value={doc.token_endpoint} />
              <p>
                Use the returned access token in the Authorization header as{" "}
                <code>Bearer &lt;service token&gt;</code>. POST{" "}
                <code>token=&lt;app token&gt;</code> as form data to
              </p>
              <Copy value={doc.introspection_endpoint} />
              <p>
                Check active, issuer, expiry, target audience, patient and
                required scopes. Apply your own release policy. This is the
                reference sandbox’s agreement.
              </p>
              <Snippet
                label="Example patient introspection response"
                data={grant}
              />
            </section>
          )}
          {imaging && (
            <section>
              <h3>Serve study searches and images</h3>
              {!both && <Publish base={I} data={d.discovery.imaging} />}
              <p>
                Set ImagingStudy.subject.reference to the patient URL below.{" "}
                {both
                  ? "Search by local patient ID."
                  : "Use the same absolute URL in search and the grant."}
              </p>
              <Copy value={patient} />
              <p>
                Return a searchset Bundle with each study and its included
                DICOMweb Endpoint. Use the full retrieval URL, preserve any
                study context and enforce access again on retrieval.
              </p>
              <p>
                Connect your archive directly to your imaging server. The
                reference services won’t access the archive.
              </p>
              <Samples />
            </section>
          )}
          {archive && (
            <section>
              <h3>Check access to your archive</h3>
              <p>
                The gateway maps <code>{patient}</code> to one study. It reads
                metadata as application/dicom+json from
              </p>
              <Copy
                value={d.archiveBase + "/studies/" + d.study + "/metadata"}
              />
              <p>
                Support multipart WADO-RS GET for the study, series and
                instances in Explicit VR Little Endian.{" "}
                {d.hasCredential
                  ? "The reference imaging server sends your saved archive token."
                  : "We’ll call the archive without credentials."}{" "}
                The app’s token never goes to your archive.
              </p>
              {!d.pendingOrigins.length && (
                <>
                  <button
                    type="button"
                    disabled={checking}
                    onClick={checkArchive}
                  >
                    {checking ? "Checking metadata…" : "Check archive"}
                  </button>
                  <p role="status">
                    {archiveStatus ||
                      "Checks the saved study’s metadata without downloading images."}
                  </p>
                </>
              )}
            </section>
          )}
          <section>
            <h3>
              {d.enabled
                ? "Test before sharing"
                : "Tests to run after enabling the sandbox"}
            </h3>
            {auth && (
              <p>
                Register the app separately with your authorization server.{" "}
                {d.userApps === "none" ? (
                  "Copy the public key from Client setup and enter the approved backend client ID."
                ) : (
                  <>
                    Use PKCE S256 and register the exact redirect URI below. For
                    a confidential app, also register the public key from Client
                    setup.
                  </>
                )}
              </p>
            )}
            {auth && d.userApps !== "none" && (
              <Copy value={location.origin + "/viewer"} />
            )}
            <p>Start the app at this clinical FHIR base</p>
            <Copy value={C} />
            <p>
              With a grant for <strong>{d.patient}</strong>, expect{" "}
              {d.expected ||
                (archive
                  ? "the mapped study"
                  : imaging
                    ? "your sample study"
                    : "CT, MRI and X-ray studies")}
              .
            </p>
            <Copy value={search} />
            {d.empty && d.userApps !== "none" && (
              <>
                <p>
                  Optional test — authorize again as <strong>{d.empty}</strong>.
                  Expect an empty search result.
                </p>
                <Copy value={emptySearch} />
              </>
            )}
            {d.enabled && (
              <a
                className="primary"
                href={"/client?" + params}
                target="_blank"
                rel="noreferrer"
              >
                Try the reference client ↗
              </a>
            )}
          </section>
        </div>
      </section>
      {d.enabled && (
        <section className="card">
          <h2>Setup link for app developers</h2>
          <p>
            {location.protocol === "https:"
              ? "Share this public URL after testing."
              : "This URL works locally. Use a reachable test deployment before listing it."}
          </p>
          <Copy value={d.base} />
          <a href={d.base} target="_blank" rel="noreferrer">
            Preview app setup ↗
          </a>
        </section>
      )}
    </>
  );
}
export function Samples() {
  return (
    <details>
      <summary>Use our synthetic CT sample</summary>
      <p>
        Import this instance into your archive. Replace example addresses and
        patient references in the sample response.
      </p>
      <div className="row">
        <a href="/examples/instance.dcm" download>
          Download DICOM
        </a>
        <a href="/examples/metadata.json" target="_blank" rel="noreferrer">
          Metadata ↗
        </a>
        <a href="/examples/search.json" target="_blank" rel="noreferrer">
          FHIR search example ↗
        </a>
      </div>
    </details>
  );
}
export function ServiceFields({ d, picked }: { d?: any; picked: string[] }) {
  const [auth, ehr, imaging, archive] = roles.map((r) => picked.includes(r));
  const [archiveBase, setArchiveBase] = useState<string>(d?.archiveBase || "");
  const [archiveAuth, setArchiveAuth] = useState(
    d?.hasCredential ? "bearer" : "none",
  );
  const [token, setToken] = useState("");
  const keepToken =
    !!d?.hasCredential &&
    archiveBase.trim().replace(/\/+$/, "") === d.archiveBase;
  const [images, setImages] = useState(d?.imagingBase || "");
  const [backendId, setBackendId] = useState(d?.systemClient || "");
  const [base, setBase] = useState(d?.clinicalBase || "");
  const [same, unify] = useState(
    !!d?.clinicalBase && d.clinicalBase === d.imagingBase,
  );
  const [userApps, setUserApps] = useState(d?.userApps || "both");
  const [issuer, setIssuer] = useState(d?.issuer || "");
  const [overrides, setOverrides] = useState<Record<string, string>>(
    d
      ? {
          authorizationUrl: d.authorizationUrl,
          tokenUrl: d.tokenUrl,
          introspectionUrl: d.introspectionUrl,
        }
      : {},
  );
  const [registration, setRegistration] = useState(d?.registration || "");
  const [importStatus, setImportStatus] = useState("");
  function importMetadata(text: string) {
    try {
      const config = JSON.parse(text);
      const mapped: Record<string, string> = {};
      for (const [key, field] of Object.entries({
        authorizationUrl: "authorization_endpoint",
        tokenUrl: "token_endpoint",
        introspectionUrl: "introspection_endpoint",
        issuer: "issuer",
        registration: "registration_endpoint",
      })) {
        if (!config[field]) continue;
        const u = new URL(config[field]);
        if (
          !["http:", "https:"].includes(u.protocol) ||
          u.username ||
          u.password ||
          u.search ||
          u.hash
        )
          throw Error();
        mapped[key] = config[field];
      }
      if (!Object.keys(mapped).length) throw Error();
      if (mapped.issuer) setIssuer(mapped.issuer);
      if (mapped.registration) setRegistration(mapped.registration);
      setOverrides({ ...overrides, ...mapped });
      setImportStatus(
        "Imported " +
          Object.keys(mapped).length +
          " URLs. Review all fields before saving. Missing values keep their previous or suggested paths.",
      );
    } catch {
      setImportStatus(
        "Use a public SMART configuration JSON document with endpoint URLs. No changes made.",
      );
    }
  }
  const [sample, setSample] = useState(false);
  const [uid, setUid] = useState(d?.study || "");
  const [keys, setKeys] = useState(
    !auth && d?.inspectionKeys?.keys?.length
      ? JSON.stringify(d.inspectionKeys)
      : "",
  );
  const [message, say] = useState("");
  const [suggestion, suggest] = useState("");
  const endpoint = (key: string, label: string, path: string) => (
    <label>
      {label}
      <input
        name={key}
        type="url"
        required
        disabled={!auth}
        value={
          overrides[key] ??
          (issuer ? issuer.replace(/\/+$/, "") + "/" + path : "")
        }
        placeholder={"https://auth.example.org/" + path}
        onChange={(e) => setOverrides({ ...overrides, [key]: e.target.value })}
      />
    </label>
  );
  const root = d?.base || location.origin + "/s/{sandbox-id}";
  const clinical =
    base.trim().replace(/\/+$/, "") || "https://ehr.example.org/fhir";
  const authRoot =
    issuer.trim().replace(/\/+$/, "") || "https://auth.example.org";
  const draft = localDocument({
    base: root,
    patientBase: clinical,
    imagingBase: imaging
      ? same
        ? clinical
        : images.trim().replace(/\/+$/, "") ||
          "https://imaging.example.org/fhir"
      : root + "/imaging/fhir",
  })!;
  const preview = auth
    ? externalDocument(draft, {
        issuer: authRoot,
        userApps,
        systemClient: backendId.trim() || undefined,
        registration: registration.trim() || undefined,
        authorizationUrl:
          userApps === "none"
            ? undefined
            : (overrides.authorizationUrl ?? authRoot + "/authorize"),
        tokenUrl: overrides.tokenUrl ?? authRoot + "/token",
        introspectionUrl:
          overrides.introspectionUrl ?? authRoot + "/introspect",
      })
    : draft;
  async function sampleStudy() {
    try {
      const info = await (await fetch("/examples/metadata.json")).json();
      suggest(info[0]["0020000D"].Value[0]);
      setSample(true);
    } catch {
      say("Couldn’t load sample metadata. Try again or enter your study UID.");
    }
  }
  return (
    <>
      <section hidden={!ehr}>
        <h3>Clinical FHIR</h3>
        <p>
          Enter the base where you serve Patient records. We’ll generate SMART
          discovery JSON and test records for your server.
        </p>
        <label>
          Clinical FHIR base
          <input
            required
            disabled={!ehr}
            name="clinicalBase"
            type="url"
            value={base}
            onChange={(e) => setBase(e.target.value)}
            placeholder="https://ehr.example.org/fhir"
          />
        </label>
        {ehr && (
          <div className="discovery-preview">
            <p>
              Serve this JSON at{" "}
              <code>{clinical}/.well-known/smart-configuration</code>
            </p>
            <details>
              <summary>Preview SMART configuration</summary>
              <p>
                This preview updates as you edit.{" "}
                {d
                  ? "Save your changes for the final document."
                  : "Create the sandbox to replace {sandbox-id} and download the final JSON."}{" "}
                Example domains stand in for missing URLs.
              </p>
              <pre>{JSON.stringify(preview, null, 2)}</pre>
            </details>
          </div>
        )}
      </section>
      <section hidden={!imaging}>
        <h3>Imaging FHIR</h3>
        <p>
          Your server answers ImagingStudy searches and supplies protected
          DICOMweb retrieval URLs.{" "}
          {archive
            ? "Connect your selected archive directly to this server."
            : "Use your existing archive or import the sample."}
        </p>
        {ehr && (
          <label>
            <input
              type="checkbox"
              checked={same}
              onChange={(e) => unify(e.target.checked)}
            />{" "}
            Use the clinical FHIR base for imaging too
          </label>
        )}
        <label hidden={ehr && same}>
          Imaging FHIR base
          <input
            name="imagingBase"
            type="url"
            required
            disabled={!imaging || (ehr && same)}
            value={images}
            onChange={(e) => setImages(e.target.value)}
            placeholder="https://images.example.org/fhir"
          />
        </label>
        {ehr && same && imaging && (
          <input name="imagingBase" type="hidden" value={base} />
        )}
        <label>
          What should testers find? (optional)
          <input
            name="expected"
            disabled={!imaging}
            defaultValue={d?.expected}
            placeholder="One chest CT with two series"
          />
        </label>
        {imaging && <Samples />}
      </section>
      <section hidden={!auth}>
        <h3>Authorization</h3>
        <p>
          Enter your authorization server’s issuer URL. We’ll suggest endpoint
          URLs for you to check. You’ll get a public key to register for{" "}
          {ehr
            ? "reference imaging"
            : imaging
              ? "reference clinical FHIR"
              : "both reference FHIR services"}
          .
        </p>
        <details>
          <summary>Fill from existing SMART configuration</summary>
          <p>
            Paste your public discovery document to import endpoint URLs in this
            browser.
          </p>
          <textarea
            aria-label="Public SMART configuration"
            placeholder='{"issuer":"https://auth.example.org","token_endpoint":"…"}'
            onChange={(e) => importMetadata(e.target.value)}
          />
          <p role="status">{importStatus}</p>
        </details>
        <label>
          Issuer URL (the exact value of the iss claim)
          <input
            type="url"
            name="issuer"
            disabled={!auth}
            required
            value={issuer}
            placeholder="https://auth.example.org"
            onChange={(e) => setIssuer(e.target.value)}
          />
        </label>
        <label>
          Supported apps
          <select
            name="userApps"
            disabled={!auth}
            value={userApps}
            onChange={(e) => setUserApps(e.target.value)}
          >
            <option value="both">Public and confidential</option>
            <option value="public">Public apps only</option>
            <option value="confidential">Confidential apps only</option>
            <option value="none">Backend Services only</option>
          </select>
        </label>
        {userApps !== "none" && (
          <p className="hint">
            User-facing apps use PKCE.
            {userApps !== "public" &&
              " Confidential apps also sign token requests."}
          </p>
        )}
        {userApps !== "none" &&
          endpoint("authorizationUrl", "Authorization endpoint", "authorize")}
        {endpoint("tokenUrl", "Token endpoint", "token")}
        {endpoint("introspectionUrl", "Introspection endpoint", "introspect")}
        <button type="button" onClick={() => setOverrides({})}>
          Use suggested paths
        </button>
        <details
          open={
            userApps === "none" ||
            !!registration ||
            !!d?.registrationGuide ||
            !!d?.systemClient
          }
        >
          <summary>App registration and service IDs</summary>
          <label>
            Dynamic registration endpoint (leave blank for manual registration)
            <input
              name="registration"
              type="url"
              disabled={!auth}
              value={registration}
              onChange={(e) => setRegistration(e.target.value)}
              placeholder="https://auth.example.org/register"
            />
          </label>
          <label>
            Public registration instructions (optional)
            <input
              name="registrationGuide"
              type="url"
              disabled={!auth}
              defaultValue={d?.registrationGuide}
              placeholder="https://developers.example.org/register"
            />
          </label>
          <label>
            Client ID for reference FHIR token checks
            <input
              disabled={!auth}
              name="introspectionId"
              defaultValue={d?.introspectionId || "imaging"}
            />
          </label>
          <label>
            Approved backend app ID{" "}
            {userApps !== "none" && "(leave blank for patient access only)"}
            <input
              name="systemClient"
              required={auth && userApps === "none"}
              disabled={!auth}
              value={backendId}
              onChange={(e) => setBackendId(e.target.value)}
              placeholder="e.g. archive-export"
            />
          </label>
        </details>
      </section>
      <section hidden={auth || (!ehr && !imaging)}>
        <h3>Check app tokens</h3>
        <p>
          Our authorization server needs your service’s public signing keys for
          introspection. You can add them after creating the sandbox.
        </p>
        <details open={!!d && !auth && (ehr || imaging)}>
          <summary>Register service keys</summary>
          <label>
            Service client ID
            <input
              disabled={auth || (!ehr && !imaging)}
              name="introspectionId"
              defaultValue={d?.introspectionId || "imaging"}
            />
          </label>
          <label>
            Public JWKS
            <input
              type="file"
              accept=".json,application/json"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (f) setKeys(await f.text());
              }}
            />
          </label>
          <textarea
            aria-label="Public JWKS JSON"
            name="inspectionKeys"
            value={keys}
            disabled={auth || (!ehr && !imaging)}
            onChange={(e) => setKeys(e.target.value)}
            placeholder='{"keys":[{"kty":"EC","kid":"service-1","crv":"P-256","x":"…","y":"…"}]}'
          />
          <p>
            Use ES256, ES384 or RS384. Keep private keys on your server.{" "}
            {ehr &&
              imaging &&
              "Use distinct key IDs for both services in the same set."}
          </p>
        </details>
      </section>
      <section hidden={!archive || imaging}>
        <h3>DICOMweb archive</h3>
        <p>
          Reference imaging will request metadata and files for one study. Use
          synthetic data only.
        </p>
        <label>
          DICOMweb base
          <input
            name="archiveBase"
            type="url"
            disabled={!archive || imaging}
            required
            value={archiveBase}
            onChange={(e) => {
              setArchiveBase(e.target.value);
              setToken("");
            }}
            placeholder="https://pacs.example.org/dicomweb"
          />
        </label>
        <label>
          Study source
          <select
            value={sample ? "sample" : "own"}
            onChange={(e) =>
              e.target.value === "sample" ? sampleStudy() : setSample(false)
            }
          >
            <option value="own">A study in my archive</option>
            <option value="sample">Import the sample CT</option>
          </select>
        </label>
        {sample && (
          <p>
            <a className="primary" href="/examples/instance.dcm" download>
              Download sample CT (.dcm) ↓
            </a>{" "}
            Import it with its original identifiers.
          </p>
        )}
        <label>
          Study Instance UID
          <input
            name="study"
            required
            disabled={!archive || imaging}
            readOnly={sample}
            value={sample ? suggestion : uid}
            onChange={(e) => setUid(e.target.value)}
            placeholder="DICOM tag (0020,000D)"
          />
        </label>
        <label>
          How should the reference imaging server authenticate to your archive?
          <select
            name="archiveAuth"
            disabled={!archive || imaging}
            value={archiveAuth}
            onChange={(e) => {
              setArchiveAuth(e.target.value);
              setToken("");
            }}
          >
            <option value="none">No authentication</option>
            <option value="bearer">Bearer token</option>
          </select>
        </label>
        {archiveAuth === "bearer" ? (
          <>
            <p>
              Use a read-only test token limited to this synthetic study. The
              reference server stores it and sends it to the archive URL above.
              Anyone who obtains it can use its permissions. Check the URL
              before saving.
            </p>
            <label>
              Archive access token
              <input
                type="password"
                name="credential"
                autoComplete="off"
                disabled={!archive || imaging}
                required={!keepToken}
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder={
                  keepToken
                    ? "Leave blank to keep the saved token"
                    : "Paste the token with or without Bearer"
                }
              />
            </label>
            <p>
              {d?.hasCredential &&
                !keepToken &&
                "Enter a new token for this archive URL. "}
              The reference server cannot refresh this token. Replace it here
              when it expires.
            </p>
          </>
        ) : (
          <p>
            Use this for an archive that accepts requests without credentials.
            {d?.hasCredential && " Saving removes the stored token."}
          </p>
        )}
        <details>
          <summary>Archive requirements and limits</summary>
          <p>
            Serve study metadata as application/dicom+json and study, series and
            instance downloads as multipart DICOM in Explicit VR Little Endian.
            Each request must finish within 30 seconds. The reference server
            accepts up to 16 MiB of metadata and 128 MiB per image retrieval.
            Use direct URLs without redirects.
          </p>
        </details>
      </section>
      {(auth || ehr || imaging || archive) && (
        <>
          <label>
            Sample patient ID with studies
            <input
              name="patient"
              required
              defaultValue={d?.patient || "sam-example"}
            />
          </label>
          <p className="hint">
            Use the ID from your clinical FHIR server, or keep{" "}
            <code>sam-example</code> to use the sample record.
          </p>
          {auth && userApps === "none" ? (
            <input type="hidden" name="empty" value="" />
          ) : (
            <details open={!!d?.empty}>
              <summary>Test an empty search (optional)</summary>
              <label>
                Second patient ID
                <input
                  name="empty"
                  defaultValue={d?.empty || ""}
                  placeholder="e.g. robin-example"
                />
              </label>
              <p className="hint">
                Only add a second patient if you want to test a successful
                search that returns no studies. Leave blank to skip it.
              </p>
            </details>
          )}
        </>
      )}
      {message && <p role="alert">{message}</p>}
      {(auth || (archive && !imaging)) && (
        <p className="notice">
          Only approved servers can receive requests from this sandbox. Save now
          to get a private setup page with your configuration and any origins
          that need approval. Testing stays off until approval.
        </p>
      )}
    </>
  );
}
