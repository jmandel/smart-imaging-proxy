import type { Config } from "./types";
import type { Settings } from "./config";
type Bases = Pick<
  Config,
  "patientBase" | "base" | "imagingBase" | "topology" | "secondaryBase"
>;
type Options = Pick<
  Settings,
  | "userApps"
  | "issuer"
  | "systemClient"
  | "authorizationUrl"
  | "tokenUrl"
  | "registration"
  | "introspectionUrl"
>;
export const inspectionScope = "system/introspect";
export const clinical = (c: Bases) => c.patientBase || c.base + "/fhir";
export const clinicalScopes = [
  "patient/Patient.r",
  "patient/Patient.rs",
  "patient/DiagnosticReport.r",
  "patient/DiagnosticReport.rs",
  "patient/ServiceRequest.r",
  "patient/ServiceRequest.rs",
  "patient/RelatedPerson.r",
];
export const patientScope = "patient/ImagingStudy.rs";
export const systemScope = "system/ImagingStudy.rs";
// Derive discovery, token bindings and audiences from the same set of endpoints.
export function endpoints(c: Bases) {
  const root = clinical(c);
  const capabilities = [
    "launch-standalone",
    "sso-openid-connect",
    "client-public",
    "client-confidential-asymmetric",
    "context-standalone-patient",
    "permission-patient",
    "permission-v2",
  ];
  const imaging = "smart-imaging-access";
  const all = [{ url: root, patient_reference_base: root, capabilities }];
  if (c.imagingBase === root) capabilities.push(imaging);
  else
    all.push({
      url: c.imagingBase,
      patient_reference_base:
        c.topology === "independent" ? c.imagingBase : root,
      capabilities: [imaging],
    });
  if (c.topology === "mixed" && c.secondaryBase)
    all.push({
      url: c.secondaryBase,
      patient_reference_base: c.secondaryBase,
      capabilities: [imaging],
    });
  return all;
}

export function localDocument(c: Bases, endpoint = clinical(c)) {
  const all = endpoints(c);
  const own = all.find((e) => e.url === endpoint);
  if (!own) return;

  return {
    issuer: c.base,
    jwks_uri: c.base + "/jwks",
    subject_types_supported: ["public"],
    id_token_signing_alg_values_supported: ["RS256"],
    authorization_endpoint: c.base + "/authorize",
    token_endpoint: c.base + "/token",
    registration_endpoint: c.base + "/register",
    introspection_endpoint: c.base + "/introspect",
    introspection_endpoint_auth_methods_supported: ["private_key_jwt"],
    introspection_endpoint_auth_signing_alg_values_supported: [
      "ES256",
      "ES384",
      "RS384",
    ],
    revocation_endpoint: c.base + "/revoke",
    grant_types_supported: ["authorization_code", "client_credentials"],
    response_types_supported: ["code"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
    token_endpoint_auth_signing_alg_values_supported: [
      "ES256",
      "ES384",
      "RS384",
    ],
    scopes_supported: [
      "launch/patient",
      patientScope,
      ...clinicalScopes,
      "openid",
      "fhirUser",
      systemScope,
      "system/Patient.rs",
      inspectionScope,
    ],
    capabilities: own.capabilities,
    patient_reference_base: own.patient_reference_base,
    associated_endpoints: all.filter((e) => e !== own),
  };
}
export function clientTypes(s: Options) {
  const methods = [];
  if (s.userApps !== "confidential" && s.userApps !== "none")
    methods.push("patient");
  if (s.userApps !== "public" && s.userApps !== "none")
    methods.push("confidential");
  if (!s.issuer || s.systemClient) methods.push("backend");
  return methods;
}
export function externalDocument(
  original: NonNullable<ReturnType<typeof localDocument>>,
  s: Options,
) {
  const methods = clientTypes(s);
  const interactive = s.userApps !== "none";
  const signed = methods.some((m) => m !== "patient");
  const caps = (list: string[]) =>
    list.filter(
      (v) =>
        v === "smart-imaging-access" ||
        (interactive &&
          v !== "sso-openid-connect" &&
          (v !== "client-public" || methods.includes("patient")) &&
          (v !== "client-confidential-asymmetric" ||
            methods.includes("confidential"))),
    );
  return {
    ...original,
    capabilities: caps(original.capabilities),
    associated_endpoints: original.associated_endpoints.map((e: any) => ({
      ...e,
      capabilities: caps(e.capabilities),
    })),
    grant_types_supported: [
      ...(interactive ? ["authorization_code"] : []),
      ...(s.systemClient ? ["client_credentials"] : []),
    ],
    response_types_supported: interactive ? ["code"] : [],
    code_challenge_methods_supported: interactive ? ["S256"] : undefined,
    token_endpoint_auth_methods_supported: [
      ...(methods.includes("patient") ? ["none"] : []),
      ...(signed ? ["private_key_jwt"] : []),
    ],
    token_endpoint_auth_signing_alg_values_supported: undefined,
    id_token_signing_alg_values_supported: undefined,
    subject_types_supported: undefined,
    scopes_supported: [
      ...(interactive
        ? ["launch/patient", "patient/ImagingStudy.rs", "patient/Patient.r"]
        : []),
      ...(s.systemClient ? ["system/ImagingStudy.rs"] : []),
    ],
    issuer: s.issuer,
    authorization_endpoint: s.authorizationUrl,
    token_endpoint: s.tokenUrl,
    introspection_endpoint: s.introspectionUrl,
    registration_endpoint: s.registration,
    jwks_uri: undefined,
    revocation_endpoint: undefined,
    introspection_endpoint_auth_methods_supported: undefined,
    introspection_endpoint_auth_signing_alg_values_supported: undefined,
  };
}
