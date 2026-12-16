import { test, expect } from "bun:test";
import { resolvePatient } from "../ui/viewer-patient";
const iss = "https://clinical.example/fhir";
const imaging = "https://images.example/fhir";
const anchor = { iss, imaging, patientBase: iss + "/" };
const local = { iss, imaging: iss };
const patient = iss + "/Patient/abc";
const scope = "patient/ImagingStudy.rs";
const grant = (patient?: string) => ({
  patient: "abc",
  authorization_details: [
    { type: "smart_on_fhir", locations: [iss], patient: "abc" },
    { type: "smart_on_fhir", locations: [imaging + "/"], patient, scope },
  ],
});
test("external imaging uses an explicit absolute patient binding", () => {
  expect(resolvePatient(anchor, grant(patient))).toEqual({ patient, scope });
  for (const value of [
    undefined,
    "abc",
    "Patient/abc",
    imaging + "/Patient/abc",
    patient + "/other",
  ])
    expect(() => resolvePatient(anchor, grant(value))).toThrow();
  expect(() => resolvePatient(anchor, { patient: "abc" })).toThrow();
});
test("unified and independent patient namespaces", () => {
  expect(resolvePatient(local, { patient: "abc" }).patient).toBe("abc");
  expect(resolvePatient({ iss, imaging }, grant("xyz")).patient).toBe("xyz");
  expect(() => resolvePatient({ iss, imaging }, grant())).toThrow();
});
test("backend searches use the selected ID under the advertised base", () => {
  expect(resolvePatient(anchor, {}, "abc").patient).toBe(patient);
  expect(resolvePatient(local, {}, "abc").patient).toBe("abc");
});
import { authorizedSearches, discoverImaging } from "../ui/viewer-patient";
const ris = "https://ris.example/fhir";
const capabilities = ["smart-imaging-access"];
const mixed = discoverImaging(iss, {
  associated_endpoints: [
    { url: imaging, capabilities, patient_reference_base: iss },
    { url: ris, capabilities },
  ],
});
test("mixed discovery keeps endpoint-local bindings and skips ungranted locations", () => {
  const authorization = grant(patient);
  expect(authorizedSearches(mixed, authorization)).toEqual([
    { imaging, patient, scope },
  ]);
  authorization.authorization_details.push({
    type: "smart_on_fhir",
    locations: [ris],
    patient: "ris-987",
    scope,
  });
  expect(authorizedSearches(mixed, authorization)).toEqual([
    { imaging, patient, scope },
    { imaging: ris, patient: "ris-987", scope },
  ]);
});
test("backend cannot infer independent ID from clinical ID", () => {
  expect(() => authorizedSearches(mixed, {}, { patient: "abc" })).toThrow();
  expect(
    authorizedSearches(
      mixed,
      {},
      { patient: "abc", independentPatient: "ris-987" },
    ).map((t) => t.patient),
  ).toEqual([patient, "ris-987"]);
});
test("top-level imaging defaults to local ID", () => {
  const unified = discoverImaging(iss, { capabilities });
  expect(authorizedSearches(unified, { patient: "abc" })[0].patient).toBe(
    "abc",
  );
});
