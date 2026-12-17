export type ReportRef = {
  identifier?: { system?: string; value?: string };
  reference?: string;
};
type Result = {
  uid?: string;
  imaging: string;
  resource: { id?: string };
  fullUrl?: string;
  wrongPatient?: boolean;
};
export function reportMatch(ref: ReportRef, s: Result, clinical: string) {
  if (s.wrongPatient) return false;
  const identifier =
    ref.identifier?.system === "urn:dicom:uid"
      ? ref.identifier.value
      : undefined;
  const reference = ref.reference;
  if (identifier && identifier !== "urn:oid:" + s.uid) return false;
  if (!reference) return !!identifier;
  if (reference === s.fullUrl && /^https?:/.test(reference)) return true;
  try {
    const target = new URL(reference, clinical.replace(/\/+$/, "") + "/");
    return (
      !!s.resource.id &&
      target.href.replace(/\/_history\/[^/]+$/, "") ===
        s.imaging.replace(/\/+$/, "") + "/ImagingStudy/" + s.resource.id
    );
  } catch {
    return false;
  }
}
export function patientMatches(
  reference: unknown,
  expected: string,
  base: string,
) {
  if (typeof reference !== "string") return false;
  return (
    (reference.startsWith("Patient/")
      ? base.replace(/\/+$/, "") + "/" + reference
      : reference) === expected
  );
}
