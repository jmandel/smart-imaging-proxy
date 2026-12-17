export const MRN_SYSTEM = "https://imaging.argo.run/mrn";
export const MRN_LOCAL_NAMESPACE = "SMART_IMAGING_DEMO";
export const ACCESSION_SYSTEM = "https://imaging.argo.run/accession";
export const ACCESSION_LOCAL_NAMESPACE = "SMART_IMAGING_DEMO";
export const TIMEZONE_OFFSET = "-0500";

export type PatientRole = "sam" | "art" | "robin";

export interface PatientProfile {
  role: PatientRole;
  family: string;
  given: string[];
  dicomName: string;
  mrn: string;
  birthDate: string;
  gender: "male" | "female" | "other" | "unknown";
  dicomSex: string;
}

export const PATIENT_PROFILES: Record<PatientRole, PatientProfile> = {
  sam: {
    role: "sam",
    family: "Example",
    given: ["Sam"],
    dicomName: "Example^Sam",
    mrn: "SEXAMPLE01",
    birthDate: "1985-01-01",
    gender: "other",
    dicomSex: "O",
  },
  art: {
    role: "art",
    family: "Example",
    given: ["Art"],
    dicomName: "Example^Art",
    mrn: "AEXAMPLE01",
    birthDate: "1990-06-07",
    gender: "other",
    dicomSex: "O",
  },
  robin: {
    role: "robin",
    family: "Example",
    given: ["Robin"],
    dicomName: "Example^Robin",
    mrn: "REXAMPLE01",
    birthDate: "1988-04-12",
    gender: "other",
    dicomSex: "O",
  },
};

export function patientRoleFor(
  id: string,
  ids: { patient: string; artPatient?: string; empty?: string },
): PatientRole {
  if (id === ids.patient) return "sam";
  if (ids.artPatient && id === ids.artPatient) return "art";
  return "robin";
}

export function patientResource(id: string, role: PatientRole) {
  const profile = PATIENT_PROFILES[role];
  return {
    resourceType: "Patient",
    id,
    active: true,
    identifier: [
      {
        type: {
          coding: [
            {
              system: "http://terminology.hl7.org/CodeSystem/v2-0203",
              code: "MR",
              display: "Medical Record Number",
            },
          ],
        },
        system: MRN_SYSTEM,
        value: profile.mrn,
      },
    ],
    name: [
      {
        family: profile.family,
        given: [...profile.given],
      },
    ],
    gender: profile.gender,
    birthDate: profile.birthDate,
  };
}

export function matchesIdentifierQuery(
  identifiers: { system?: string; value?: string }[] | undefined,
  queries: string[],
): boolean {
  return queries.every((query) =>
    identifiers?.some((i) =>
      query
        .split(",")
        .some(
          (token) =>
            token === i.value ||
            (!!i.system && token === i.system + "|" + i.value),
        ),
    ),
  );
}
