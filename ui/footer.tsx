import { Drawing, Redraw, Emblem } from "./art";
const ig = "https://build.fhir.org/ig/argonautproject/smart-imaging/en/";
const columns = [
  {
    title: "Start testing",
    links: [
      ["Connect an app", "/s/demo"],
      ["Test a server", "/client"],
      ["Set up services", "/setup"],
      ["Integration results", "/interop"],
    ],
  },
  {
    title: "Sample environments",
    links: [
      ["Clinical patient references", "/s/demo"],
      ["One FHIR base", "/s/unified"],
      ["Separate patient IDs", "/s/independent"],
      ["Multiple imaging servers", "/s/mixed"],
    ],
  },
  {
    title: "Developer resources",
    links: [
      ["Agent guide · llms.txt", "/llms.txt"],
      ["Sample DICOM file ↓", "/examples/instance.dcm"],
      ["DICOM metadata", "/examples/metadata.json"],
      ["FHIR search example", "/examples/search.json"],
    ],
  },
  {
    title: "Specifications",
    links: [
      ["SMART Imaging Access", ig + "specification.html"],
      ["Study identifiers", ig + "identifiers.html"],
      [
        "SMART App Launch",
        "https://hl7.org/fhir/smart-app-launch/app-launch.html",
      ],
      [
        "SMART Backend Services",
        "https://hl7.org/fhir/smart-app-launch/backend-services.html",
      ],
    ],
  },
];
export function Footer() {
  return (
    <footer className="site-footer">
      <div className="wrap">
        <div className="footer-heading">
          <a className="brand" href="/">
            <Emblem />
            SMART Imaging Access
          </a>
          <button
            type="button"
            className="to-top"
            onClick={() => {
              window.scrollTo(0, 0);
              document
                .querySelector<HTMLAnchorElement>("header .brand")
                ?.focus({ preventScroll: true });
            }}
          >
            Back to top ↑
          </button>
        </div>
        <div className="footer-links">
          {columns.map(({ title, links }) => (
            <section key={title}>
              <h2>{title}</h2>
              {links.map(([name, url]) => {
                const outside = url.startsWith("https:");
                return (
                  <a
                    key={url}
                    href={url}
                    download={url.endsWith(".dcm") || undefined}
                    target={outside ? "_blank" : undefined}
                    rel={outside ? "noreferrer" : undefined}
                  >
                    {name}
                    {outside && "\u00a0↗"}
                  </a>
                );
              })}
            </section>
          ))}
        </div>
        <div className="print-band">
          <Drawing />
        </div>
        <div className="footer-note">
          <span>Reference environment · Synthetic data only</span>
          <Redraw />
        </div>
      </div>
    </footer>
  );
}
