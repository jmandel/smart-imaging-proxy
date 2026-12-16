import { SlicePrint } from "./art";
export const roles = [
  "external-authorization",
  "external-ehr",
  "external-imaging",
  "archive",
];
const names = ["Authorization", "Clinical FHIR", "Imaging FHIR", "DICOMweb"];
export function modeFor(picked: string[]) {
  if (roles.slice(0, 3).every((r) => picked.includes(r))) return "client";
  return roles.find((r) => picked.includes(r)) || "";
}
export function Selector({
  picked,
  change,
}: {
  picked: string[];
  change: (roles: string[]) => void;
}) {
  const mode = modeFor(picked);
  const [auth, ehr, imaging, archive] = roles.map((r) => picked.includes(r));
  return (
    <section className="picker">
      <div>
        <h2>Plug my services into a sandbox</h2>
        <p>
          Select the roles your team provides. One server can fill several
          roles.
        </p>
        <div className="role-options">
          {roles.map((role, i) => {
            const implied = role === "archive" && imaging;
            const selected = implied || picked.includes(role);
            return (
              <button
                type="button"
                key={role}
                aria-pressed={selected}
                disabled={implied}
                aria-describedby={implied ? "dicomweb-note" : undefined}
                onClick={() =>
                  change(
                    selected
                      ? picked.filter((r) => r !== role)
                      : [...picked, role],
                  )
                }
              >
                <span className="role-box" aria-hidden="true">
                  {selected ? "✓" : ""}
                </span>
                <span>
                  {names[i]}
                  <em>
                    {implied
                      ? "Via Imaging FHIR"
                      : selected
                        ? "Your team"
                        : "Reference"}
                  </em>
                </span>
              </button>
            );
          })}
        </div>
      </div>
      <div className="owners" aria-live="polite">
        <h3>
          {mode === "client"
            ? "Your sandbox is complete"
            : mode
              ? "How the services connect"
              : "Start with the shared sandbox"}
        </h3>
        {!mode ? (
          <p>
            Choose a service to connect above, or try the reference setup with a
            sample patient.
          </p>
        ) : mode === "client" ? (
          <p>
            Use your clinical FHIR base to start the reference client. Publish
            SMART discovery there, register the client with your issuer and try
            a study search against your imaging service.
          </p>
        ) : (
          <ul className="connections">
            <li>
              {ehr ? "Your clinical server" : "Our clinical server"} publishes
              the addresses of {auth ? "your" : "our"} issuer and{" "}
              {imaging ? "your" : "our"} imaging service.
            </li>
            {auth ? (
              <li>
                Register{" "}
                {ehr
                  ? "our imaging server"
                  : imaging
                    ? "our clinical server"
                    : "our FHIR services"}{" "}
                with your issuer to check app tokens.
              </li>
            ) : (
              (ehr || imaging) && (
                <li>
                  Register your service keys with our issuer to check app
                  tokens.
                </li>
              )
            )}
            <li>
              {imaging
                ? "Your imaging service provides DICOMweb retrieval."
                : archive
                  ? "Our imaging service fetches one study from your archive."
                  : "Our imaging service supplies synthetic CT, MRI and X-ray studies."}
            </li>
          </ul>
        )}
        {!mode ? (
          <a className="primary" href="/s/demo">
            Use the shared sandbox →
          </a>
        ) : mode === "client" ? (
          <a className="primary" href="/client">
            Test my server →
          </a>
        ) : null}
      </div>
      {imaging && (
        <p className="picker-note" id="dicomweb-note">
          Each study from your Imaging FHIR server must link to a working
          DICOMweb endpoint. To connect an archive to our imaging server
          instead, deselect Imaging FHIR.
        </p>
      )}
    </section>
  );
}
export function Home() {
  return (
    <>
      <section className="access-hero">
        <div className="entry-points">
          <h1>SMART Imaging Access</h1>
          <p>
            Test discovery, authorization and image retrieval with synthetic CT,
            MRI and X-ray studies.
          </p>
          <a className="entry-link" href="/s/demo">
            <strong>
              Connect my app <span aria-hidden="true">→</span>
            </strong>
            <span>
              Register a client and retrieve studies from the shared sandbox.
            </span>
          </a>
          <a className="entry-link" href="/client">
            <strong>
              Test my server <span aria-hidden="true">→</span>
            </strong>
            <span>
              Enter your clinical FHIR base in the reference client and inspect
              each API request.
            </span>
          </a>
        </div>
        <SlicePrint />
      </section>
      <aside className="components">
        <div>
          <h2>Building one part of a sandbox?</h2>
          <p>
            Bring your authorization server, clinical FHIR server, imaging
            server or DICOMweb archive. We’ll supply the other services.
          </p>
        </div>
        <a href="/setup">Connect a component →</a>
      </aside>
    </>
  );
}
