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
