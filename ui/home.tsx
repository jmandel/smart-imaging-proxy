import { Routes } from "./routes";
import { RoleMark, SlicePrint } from "./art";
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
  same,
}: {
  picked: string[];
  same: boolean;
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
        <div className="service-tree">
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
                  <RoleMark index={i} />
                  <span className="role-label">
                    {names[i]}
                    <span>
                      {
                        [
                          "Issue access tokens",
                          "Publish SMART discovery",
                          "Find studies and link to images",
                          imaging
                            ? "Serve images at the linked URL"
                            : archive
                              ? "Supply images to reference imaging"
                              : "Serve DICOM images",
                        ][i]
                      }
                    </span>
                  </span>
                  <span className="role-box" aria-hidden="true">
                    {selected ? "✓" : ""}
                  </span>
                  <em>
                    {implied
                      ? "Via Imaging FHIR"
                      : selected
                        ? "Your team"
                        : "Reference"}
                  </em>
                </button>
              );
            })}
          </div>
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
        <Routes {...{ auth, ehr, imaging, archive, same }} />
        <p>
          {mode === "client"
            ? "Start at your clinical FHIR base and register the reference client with your authorization server."
            : !mode
              ? "Choose the roles you provide to see which requests will reach you."
              : auth
                ? "Register " +
                  (ehr
                    ? "our imaging service"
                    : imaging
                      ? "our clinical service"
                      : "our FHIR services") +
                  " with your authorization server to check app tokens."
                : ehr || imaging
                  ? "Your FHIR " +
                    (ehr && imaging && !same
                      ? "services check"
                      : "service checks") +
                    " app tokens with our authorization server."
                  : null}
        </p>
        {imaging ? (
          <p>
            Apps retrieve images directly from the DICOMweb links you publish in
            ImagingStudy.
          </p>
        ) : archive ? (
          <p>
            Our gateway checks the app’s token and fetches images from your
            archive using the access you configure below.
          </p>
        ) : null}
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
          Your imaging service supplies the DICOMweb links. To supply only the
          archive, clear Imaging FHIR and select DICOMweb.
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
