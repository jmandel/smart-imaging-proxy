import signedIssuer from "../counterparty/issuer-confidential-results.json";
import backendIssuer from "../counterparty/issuer-backend-results.json";
import signedKC from "../counterparty/keycloak-confidential-results.json";
import backendKC from "../counterparty/keycloak-backend-results.json";
import { useState } from "react";
import publicIssuer from "../counterparty/issuer-results.json";
import publicKC from "../counterparty/keycloak-results.json";
import { roles } from "./home";

export function Interop() {
  const [filter, set] = useState(-1);
  const [mode, choose] = useState(0);
  const keycloakRun = [publicKC, signedKC, backendKC][mode];
  const referenceRun = [publicIssuer, signedIssuer, backendIssuer][mode];
  const rows = keycloakRun.results
    .filter((r) => filter < 0 || r.mask & (1 << filter))
    .sort((a, b) => Number(a.combined) - Number(b.combined) || a.mask - b.mask);
  return (
    <article className="interop">
      <small>Reference sandbox · Integration tests</small>
      <h1>What worked together</h1>
      <p>
        We tested every combination of the four service roles with synthetic
        records. We also tested four setups where one FHIR base served both
        clinical records and imaging studies.
      </p>
      <label>
        Client type
        <select value={mode} onChange={(e) => choose(Number(e.target.value))}>
          <option value={0}>Public app · PKCE</option>
          <option value={1}>
            Confidential app · PKCE and signed assertion
          </option>
          <option value={2}>Backend Services · Client credentials</option>
        </select>
      </label>
      <section className="card">
        <h2>What each test checked</h2>
        {mode === 2 ? (
          <p>
            The backend app signed a client assertion with RS384 and requested
            system/ImagingStudy.rs without a user. The server rejected a
            repeated assertion and denied a Patient read.
          </p>
        ) : (
          <p>
            The{" "}
            {mode === 0
              ? "public app exchanged an authorization code using PKCE"
              : "confidential app exchanged an authorization code using PKCE and an RS384 client assertion"}
            . It read the Patient record. A second patient had an empty study
            list and received HTTP 403 when using the first patient’s image
            link.
          </p>
        )}
        <p>
          The app discovered services, searched for studies, followed the
          included Endpoint and downloaded the first study. The test checked the
          file count and each DICOM study identifier against FHIR. A search for
          an unauthorized patient returned HTTP 403.
        </p>
      </section>
      <h2>Results by service</h2>
      <p>
        Completed{" "}
        {new Date(keycloakRun.at).toISOString().slice(0, 16).replace("T", " ")}{" "}
        UTC on an isolated VM. Each row shows which software handled each role.
        Select a row for details.
      </p>
      <div role="group" className="row" aria-label="Filter by outside service">
        {[
          "All setups",
          "Keycloak",
          "HAPI clinical",
          "HAPI imaging",
          "Orthanc",
        ].map((name, i) => (
          <button
            key={name}
            onClick={() => set(i - 1)}
            aria-pressed={filter === i - 1}
          >
            {name}
          </button>
        ))}
      </div>
      <p role="status">
        {rows.length} of {keycloakRun.results.length} setups
      </p>
      <div className="result-grid result-head">
        <b>Authorization</b>
        <b>Clinical FHIR</b>
        <b>Imaging FHIR</b>
        <b>Image storage</b>
        <b>Result</b>
      </div>
      {rows.map((r) => {
        const [a, c, i, d] = roles.map((_, n) => !!(r.mask & (1 << n)));
        const picked = roles.filter((_, n) => r.mask & (1 << n));
        const other = referenceRun.results.find(
          (t) => t.mask === r.mask && t.combined === r.combined,
        );
        return (
          <details key={r.mask + String(r.combined)}>
            <summary>
              <span className="result-grid">
                {[
                  a ? "Keycloak" : "Reference",
                  c ? "HAPI" : "Reference",
                  i ? "HAPI" : "Reference",
                  d ? "Orthanc" : i ? "Bundled file" : "Reference",
                ].map((v, n) => (
                  <span key={n} className={v === "Reference" ? "" : "partner"}>
                    <small>
                      {
                        ["Authorization", "Clinical", "Imaging", "Storage"][n]
                      }{" "}
                    </small>
                    {v}
                  </span>
                ))}
                <strong>✓ Passed {r.combined && "· Shared FHIR base"}</strong>
              </span>
            </summary>
            <div className="result-detail">
              <p>
                {r.combined
                  ? "One FHIR base"
                  : "Separate clinical and imaging bases"}{" "}
                · {r.count} {r.count === 1 ? "study" : "studies"} found ·{" "}
                {r.files} DICOM {r.files === 1 ? "file" : "files"} verified in
                the first study · {r.ms} ms for the full test.
              </p>
              {a && other && (
                <p>
                  The same setup also passed with a custom test issuer and{" "}
                  {mode === 0
                    ? "dynamic registration"
                    : "a pre-registered signing key"}
                  .
                </p>
              )}
              <a
                href={
                  !r.mask
                    ? "/s/demo"
                    : a && c && i
                      ? "/client"
                      : "/setup?services=" + picked.join(",")
                }
              >
                {!r.mask
                  ? "Open shared sandbox"
                  : a && c && i
                    ? "Test a complete sandbox"
                    : "Set up these roles"}{" "}
                →
              </a>
            </div>
          </details>
        );
      })}
      <section className="card interfaces">
        <h2>Where adapters were needed</h2>
        <h3>Keycloak 26.2.5</h3>
        <p>
          Keycloak handled sign-in and PKCE for user access, verified signed
          client assertions for both confidential apps and Backend Services,
          issued tokens and handled introspection. All three clients were
          pre-registered. A test adapter mapped two synthetic identities to
          patients, limited the backend app to one patient, added SMART endpoint
          permissions and authenticated the FHIR services that checked tokens.
        </p>
        <h3>HAPI FHIR 9.0.0 · R4</h3>
        <p>
          HAPI stored Patient, ImagingStudy and Endpoint resources and answered
          reads and searches. A wrapper published SMART discovery, checked
          access and translated local references into the URLs the client
          needed.
        </p>
        <h3>Orthanc 1.12.2 · DICOMweb 1.16</h3>
        <p>
          Orthanc served a synthetic CT over DICOMweb on a private network
          without archive authentication. When the reference server handled
          imaging it checked study metadata first. When HAPI handled imaging,
          its wrapper fetched the study directly. Without Orthanc, the wrapper
          returned its own sample file.
        </p>
        <p>
          The tests used a scripted client with the reference client’s discovery
          and patient selection logic. Browser CORS across vendors, production
          identity verification and other server versions remain untested.
        </p>
      </section>
    </article>
  );
}
