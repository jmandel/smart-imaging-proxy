// Keep report snapshots portable. Only a check name goes into the fragment.
export function checkLink(title: string, app = false) {
  const name = title
    .replace(/^Search \d+$/, "Patient search")
    .replace(/ · HTTP \d+$/, "")
    .replace(
      /^(Absolute URL|Relative reference|Logical ID) · (patient search|study UID search)$/,
      "$2",
    );
  return (
    "/conformance#" +
    (app ? "app-" : "") +
    name.toLowerCase().replace(/[^a-z0-9]+/g, "-")
  );
}
