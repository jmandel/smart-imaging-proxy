// Coordinates are DICOM LPS millimetres. See scripts/render_samples.py.
import { readFileSync } from "node:fs";
export function size(modality: string) {
  return modality === "MR" ? 320 : modality === "CT" ? 380 : 1024;
}
export function position(modality: string, series: number, n: number) {
  if (modality === "CT")
    return series === 1 ? (n - 16) * 9 : (n - 6) * 10 + 0.5;
  return (n - 11) * 7;
}
const cache = new Map<string, Buffer>();
export function phantom(
  modality: string,
  series: number,
  n: number,
  accession: string,
) {
  const name =
    modality === "CT"
      ? series === 1
        ? "lung"
        : "coronal"
      : modality === "MR"
        ? "T" + series
        : accession === "SYNSAM2025"
          ? "effusion"
          : "normal";
  let stack = cache.get(name);
  if (!stack) {
    stack = readFileSync(
      new URL("../data/pixels/" + name + ".raw", import.meta.url),
    );
    cache.set(name, stack);
  }
  const stride = 2 * size(modality) ** 2;
  if (n < 1 || n * stride > stack.length)
    throw Error("Missing sample plane in " + name);
  return stack.subarray((n - 1) * stride, n * stride);
}
