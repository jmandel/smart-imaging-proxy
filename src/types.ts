export interface Config {
  clientKeys?: (path: string) => Promise<{ keys: import("jose").JWK[] }>;
  diagnosticBase?: string;
  explain?: (reason: string) => void;
  base: string;
  imagingBase: string;
  patient: string;
  patientBase?: string;
  alternate?: boolean;
  contextSecret?: string;
  issuer?: string;
  artPatient?: string;
  varied?: boolean;
  topology?: "unified" | "anchored" | "independent" | "mixed";
  secondaryBase?: string;
  independentPatient?: string;
  guardian?: string;
  empty?: string;
  introspectionId: string;
  inspectionKeys: { keys: JsonWebKey[] };
  archive?: {
    base: string;
    study: string;
    credential?: string;
    trace?: (value: string) => void;
  };
}
export interface Grant {
  grantId?: string;
  scope: string;
  patient?: string;
  client_id: string;
  fhirUser?: string;
  exp: number;
}
