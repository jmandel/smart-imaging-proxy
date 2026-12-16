import { parseDicom } from "dicom-parser";
import type { Part } from "./viewer-dicom";
export function compareInstance(
  parts: Part[],
  study: string,
  series: string,
  instance: string,
) {
  if (parts.length !== 1)
    return (
      "Expected one DICOM file for an instance request. Received " +
      parts.length +
      "."
    );
  try {
    const data = parseDicom(parts[0].bytes, { untilTag: "x7fe00010" });
    for (const [label, tag, expected] of [
      ["Study Instance", "x0020000d", study],
      ["Series Instance", "x0020000e", series],
      ["SOP Instance", "x00080018", instance],
    ]) {
      if (data.string(tag) !== expected)
        return (
          label +
          " UID is missing or differs from ImagingStudy. Check the archive mapping."
        );
    }
  } catch {
    return "Could not read the DICOM header. Check the file and transfer syntax.";
  }
}
