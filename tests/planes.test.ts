import { expect, test } from "bun:test";
import { parseDicom } from "dicom-parser";
import catalog from "../data/studies.json";
import { syntheticInstance, type SyntheticStudy } from "../src/fixtures";

function planes(modality: string, series: number) {
  const study = catalog.find(
    (s) => s.series[0].modality === modality,
  ) as SyntheticStudy;
  const stack = study.series[series - 1];
  return Array.from({ length: stack.instances }, (_, i) => {
    const bytes = syntheticInstance(study, stack, i + 1);
    const file = parseDicom(bytes);
    const width = file.uint16("x00280011")!;
    const offset = file.elements.x7fe00010.dataOffset;
    const spacing = file.floatString("x00280030")!;
    const position = file.string("x00200032")!.split("\\").map(Number);
    return {
      position,
      spacing,
      row: (r: number) =>
        bytes.subarray(offset + r * width * 2, offset + (r + 1) * width * 2),
    };
  });
}
test("CT reformats agree at every crossing in patient coordinates", () => {
  const axial = planes("CT", 1);
  const coronal = planes("CT", 2);
  for (const a of axial)
    for (const c of coronal) {
      const y = (c.position[1] - a.position[1]) / a.spacing;
      const z = (c.position[2] - a.position[2]) / c.spacing;
      expect(a.row(y).length).toBeGreaterThan(0);
      expect(a.row(y)).toEqual(c.row(z));
    }
});
test("MRI contrasts cover identical positions with distinct signals", () => {
  const t1 = planes("MR", 1),
    t2 = planes("MR", 2);
  expect(t1.length).toBe(t2.length);
  t1.forEach((slice, i) => {
    expect(slice.position).toEqual(t2[i].position);
    expect(slice.row(160)).not.toEqual(t2[i].row(160));
  });
});
