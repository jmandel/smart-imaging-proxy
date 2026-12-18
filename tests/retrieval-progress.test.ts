import { expect, test } from "bun:test";
import {
  ByteCache,
  previewIndex,
  cancellationStatus,
  cacheableStack,
  progressText,
  type Retrieval,
} from "../ui/retrieval-progress";
import { read } from "../ui/retrieval-checks";

test("retrieval cache evicts by byte size and recent access", () => {
  const cache = new ByteCache<number>(10);
  cache.put("a", 1, 6);
  cache.put("b", 2, 4);
  expect(cache.get("a")).toBe(1);
  cache.put("c", 3, 4);
  expect(cache.get("b")).toBeUndefined();
  cache.put("a", 4, 1);
  cache.put("d", 5, 5);
  cache.put("oversize", 6, 11);
  expect(cache.get("oversize")).toBeUndefined();
  expect(cache.get("c")).toBe(3);
  expect(cache.get("a")).toBe(4);
  cache.clear();
  expect(cache.get("a")).toBeUndefined();
});

test("streaming progress counts accepted bytes across chunks and respects the limit", async () => {
  function response() {
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2]));
          controller.enqueue(new Uint8Array([3]));
          controller.close();
        },
      }),
    );
  }
  const sizes: number[] = [];
  expect(await read(response(), 3, (n) => sizes.push(n))).toEqual(
    new Uint8Array([1, 2, 3]),
  );
  expect(sizes).toEqual([2, 3]);
  expect(await read(response(), 2, (n) => sizes.push(n))).toBeUndefined();
  expect(sizes).toEqual([2, 3, 2]);
});

test("retrieval readout handles unknown and known content lengths", () => {
  const retrieval: Retrieval = {
    active: true,
    kind: "series",
    label: "T1",
    targetStudy: "1",
    loadedBytes: 0,
  };
  expect(progressText(retrieval)).toBe("");
  retrieval.loadedBytes = 1400000;
  expect(progressText(retrieval)).toBe("1.4 MB");
  retrieval.totalBytes = 3300000;
  expect(progressText(retrieval)).toBe("42% · 1.4 / 3.3 MB");
});

test("progressive retrieval previews the lower middle only for stacks", () => {
  expect([0, 1, 2, 3, 64, 96].map(previewIndex)).toEqual([
    undefined,
    undefined,
    0,
    1,
    31,
    47,
  ]);
});

test("cancellation distinguishes empty, preview and loaded screens", () => {
  expect(cancellationStatus(false, 96)).toBe("Retrieval cancelled.");
  expect(cancellationStatus(true, 96)).toBe(
    "Cancelled — showing 1 of 96 instances",
  );
  expect(cancellationStatus(true)).toBe("Cancelled — showing loaded series");
});

test("instance previews and incomplete responses cannot replace a cached stack", () => {
  const cache = new ByteCache<number>();
  function store(
    instance: string,
    count: number,
    partial = false,
    warnings = 0,
  ) {
    if (cacheableStack(instance, partial, warnings))
      cache.put("series", count, count);
  }
  store("0", 1);
  expect(cache.get("series")).toBeUndefined();
  store("", 96);
  store("47", 1);
  store("", 40, true);
  store("", 95, false, 1);
  expect(cache.get("series")).toBe(96);
});
