// Logical IDs belong to the FHIR base that assigned them. Only backend
// callers may supply an operator-selected patient ID for a remote base.
type Context = { patient?: string; scope?: string };
type Grant = Context & {
  authorization_details?: (Context & { type: string; locations: string[] })[];
};
const base = (s: string) => s.replace(/\/+$/, "");
const validId = (s: string) =>
  /^[a-zA-Z0-9.-]{1,64}$/.test(s) && s !== "." && s !== "..";

export function resolvePatient(
  target: { iss: string; imaging: string; patientBase?: string },
  grant: Grant,
  backendId?: string,
) {
  const imaging = base(target.imaging);
  const anchor = base(target.patientBase ?? imaging);
  const anchored = imaging !== anchor;
  const prefix = anchor + "/Patient/";
  if (backendId !== undefined) {
    if (!validId(backendId))
      throw new Error("Provide a sample patient ID for the imaging service.");
    return {
      patient: anchored ? prefix + backendId : backendId,
      scope: grant.scope,
    };
  }
  const entries =
    grant.authorization_details?.filter(
      (d) =>
        d.type === "smart_on_fhir" &&
        d.locations?.some((l) => base(l) === imaging),
    ) ?? [];
  if (entries.length > 1)
    throw new Error(
      "The token supplied conflicting grants for this imaging endpoint.",
    );
  const binding = entries[0];
  const local = base(target.iss) === imaging;
  if (!binding && (!local || grant.authorization_details?.length))
    throw new Error(
      "No authorization_details binding for this imaging endpoint. Check the authorization server’s patient grant.",
    );
  const patient =
    binding?.patient ?? (local && !anchored ? grant.patient : undefined);
  if (!patient)
    throw new Error(
      "No patient context for this endpoint. Check launch/patient and authorization_details.",
    );
  if (
    !(patient.startsWith(prefix) && validId(patient.slice(prefix.length))) &&
    (anchored || !validId(patient))
  )
    throw new Error(
      "The authorized patient does not match the advertised Patient namespace. Check patient_reference_base and authorization_details.",
    );
  return { patient, scope: binding?.scope ?? grant.scope };
}

export type Target = { iss: string; imaging: string; patientBase?: string };
type Discovery = {
  capabilities?: string[];
  patient_reference_base?: string;
  associated_endpoints?: (Discovery & { url: string })[];
};
export function discoverImaging(
  iss: string,
  meta: Discovery,
  override?: string,
): Target[] {
  const services = [
    { ...meta, url: iss },
    ...(meta.associated_endpoints ?? []),
  ];
  const selected = override
    ? [
        services.find((e) => base(e.url) === base(override)) ?? {
          url: override,
        },
      ]
    : services.filter((e) => e.capabilities?.includes("smart-imaging-access"));
  const targets = new Map<string, Target>();
  for (const e of selected) {
    const imaging = base(e.url);
    targets.set(imaging, {
      iss: base(iss),
      imaging,
      patientBase: base(e.patient_reference_base ?? imaging),
    });
  }
  if (!targets.size)
    throw new Error(
      "Discovery did not advertise smart-imaging-access. Check associated_endpoints or try the imaging override.",
    );
  return [...targets.values()];
}

export function authorizedSearches(
  targets: Target[],
  grant: Grant,
  backend?: { patient: string; independentPatient?: string },
) {
  const result = [];
  for (const target of targets) {
    const { imaging, patientBase, iss } = target;
    if (
      !backend &&
      grant.authorization_details?.length &&
      !grant.authorization_details.some(
        (d) =>
          d.type === "smart_on_fhir" &&
          d.locations?.some((l) => base(l) === imaging),
      )
    )
      continue;
    const localNamespace = imaging !== iss && patientBase === imaging;
    if (backend && localNamespace && !backend.independentPatient)
      throw new Error(
        "Enter the independent imaging server’s own patient ID in the connection settings.",
      );
    const context = resolvePatient(
      target,
      grant,
      backend &&
        (localNamespace ? backend.independentPatient : backend.patient),
    );
    if (
      context.scope &&
      !context.scope
        .split(/\s+/)
        .some((s) =>
          /^(patient|system)\/(ImagingStudy|\*)\.(read|[crud]*s)$/.test(s),
        )
    )
      continue;
    result.push({ imaging, ...context });
  }
  if (!result.length)
    throw new Error(
      "No authorized imaging search endpoint. Check granted permissions and patient bindings.",
    );
  return result;
}
