import { RoleMark } from "./art";

// Rows are requests, not machines. Only the gateway makes a second hop.
export function Routes({
  auth,
  ehr,
  imaging,
  archive,
  same,
}: Record<string, boolean>) {
  const proxy = archive && !imaging;
  const shared = ehr && imaging && same;
  const rows = [
    ["Discover", 1, ehr, "Clinical FHIR"],
    ["Get token", 0, auth, "Authorization"],
    ["Find studies", 2, imaging, "Imaging FHIR"],
    ["Get images", 3, imaging, "DICOMweb"],
  ] as const;
  return (
    <div className="route-map">
      <div className="route-head">
        <strong>App request</strong>
        <strong>Reference</strong>
        <strong>Your team</strong>
      </div>
      {rows.map(([verb, i, team, name]) => {
        const gateway = i === 3 && proxy;
        return (
          <div
            key={verb}
            className={
              "route-row " +
              (team ? "team " : "") +
              (gateway ? "gateway " : "") +
              (shared && (i === 1 || i === 2) ? "shared" : "")
            }
            role="img"
            aria-label={
              verb +
              " → " +
              (gateway
                ? "reference gateway → your archive"
                : (team ? "your " : "reference ") +
                  name +
                  (shared && (i === 1 || i === 2)
                    ? " on the shared FHIR base"
                    : ""))
            }
          >
            <span>{verb}</span>
            <div className="route-track">
              <div className="route-end">
                {gateway ? <b>Gateway</b> : <RoleMark index={i} />}
              </div>
              {gateway && (
                <div className="route-end">
                  <RoleMark index={3} />
                </div>
              )}
            </div>
          </div>
        );
      })}
      {shared && (
        <small>Discovery and study search share your FHIR base.</small>
      )}
    </div>
  );
}

// The preset comparison follows the FHIR bases advertised by SMART discovery.
// The query examples use Sam's patient context.
export function SearchRoute({ id }: { id: string }) {
  const destinations =
    id === "mixed"
      ? ["Clinical patient URL", "ris-987"]
      : [
          id === "unified"
            ? "sam-example"
            : id === "independent"
              ? "ris-987"
              : "Clinical patient URL",
        ];
  return (
    <span className="search-route">
      {id !== "unified" && (
        <span>
          <RoleMark index={1} />
          Clinical FHIR
        </span>
      )}
      <span className="branches">
        {destinations.map((value, i) => (
          <span key={value}>
            {id === "unified" ? (
              <RoleMark index={1} />
            ) : (
              <span aria-hidden="true">→</span>
            )}
            <RoleMark index={2} />
            <span>
              {id === "unified"
                ? "Shared FHIR"
                : destinations.length === 1
                  ? "Imaging FHIR"
                  : "Imaging " + (i + 1)}
              <code>patient={value}</code>
            </span>
          </span>
        ))}
      </span>
    </span>
  );
}
