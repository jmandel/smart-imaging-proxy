import { expect, test } from "bun:test";
import { studyLabel } from "../ui/study-label";
import { studyPreview } from "../ui/inspect";

test("Study labels preserve the local date, use typed accessions and distinguish instances from images", () => {
  const r = {
    description: "SYNTHETIC: Left knee",
    started: "2026-07-01T23:30:00-07:00",
    procedureCode: [{ text: "Fallback" }],
    modality: [{ code: "MR" }, { code: "MR" }, { code: "OT" }],
    numberOfSeries: 2,
    numberOfInstances: 1,
    identifier: [
      { value: "untyped" },
      { type: { coding: [{ code: "ACSN" }] }, value: "A123" },
    ],
    subject: { reference: "Patient/123" },
    contained: [{ address: "https://test.example/private" }],
  };
  expect(studyLabel(r, 0)).toEqual({
    title: "Left knee",
    date: "Jul 1, 2026",
    modalities: ["MR", "OT"],
    metadata: "2 series · 1 instance",
    accession: "A123",
  });
  const preview = studyPreview(r);
  expect(preview).toContain("A123");
  expect(preview).not.toMatch(/untyped|Patient\/123|private/);
});
test("Sparse studies use procedure, series or ordinal without assuming totals", () => {
  const series = [
    { description: "PA", modality: { code: "CR" } },
    { description: "Lateral", modality: { code: "CR" } },
  ];
  expect(
    studyLabel(
      { series, procedureCode: [{ coding: [{ display: "Chest X-ray" }] }] },
      0,
    ).title,
  ).toBe("Chest X-ray");
  expect(studyLabel({ series }, 0)).toMatchObject({
    title: "PA / Lateral",
    modalities: ["CR"],
    metadata: "",
  });
  expect(studyLabel({}, 4).title).toBe("Study 5");
});
