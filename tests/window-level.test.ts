import { expect, test } from "bun:test";
import { exportCatalog } from "../src/imaging";
import { decode, decodeWithInfo } from "../ui/viewer-dicom";

test("CT presets re-window cached samples without reading the file again", () => {
  const previous = globalThis.ImageData;
  // Bun has no canvas. Only the RGBA buffer is needed here.
  Object.assign(globalThis, {
    ImageData: class {
      data: Uint8ClampedArray;
      constructor(
        public width: number,
        public height: number,
      ) {
        this.data = new Uint8ClampedArray(width * height * 4);
      }
    },
  });
  try {
    const [ct] = exportCatalog().samReleased;
    const part = {
      bytes: new Uint8Array([...ct.bytes.values()][0]),
      type: "application/dicom",
    };
    const info = decodeWithInfo(part)!;
    expect(info.modality).toBe("CT");
    expect(info.isMonochrome).toBe(true);
    expect(info.defaultWindow).toBeDefined();
    part.bytes.fill(0);
    const results = [
      { width: 1500, center: -600 },
      { width: 400, center: 40 },
      { width: 2000, center: 300 },
    ].map((w) => Bun.hash(decodeWithInfo(part, 0, w)!.pixels.data));
    expect(new Set(results).size).toBe(3);
    expect(decode(part)!.data).toEqual(info.pixels.data);
  } finally {
    if (previous) globalThis.ImageData = previous;
    else Reflect.deleteProperty(globalThis, "ImageData");
  }
});
