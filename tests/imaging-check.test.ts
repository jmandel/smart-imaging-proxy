import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { start } from "../src/server";

test("served client is the readable walkthrough and runs independently", async () => {
  const server = start(0, ":memory:");
  const cwd = await mkdtemp(join(tmpdir(), "imaging-check-"));
  const origin = server.url.origin;
  try {
    const response = await fetch(origin + "/examples/imaging-check.mjs");
    expect(response.headers.get("Content-Type")).toContain("text/javascript");
    const source = await response.text();
    expect(source).toBe(
      await Bun.file(
        join(import.meta.dir, "../public/examples/imaging-check.mjs"),
      ).text(),
    );
    expect(source.match(/^\/\/ [1-8]\. /gm)).toHaveLength(8);
    await Bun.write(join(cwd, "imaging-check.mjs"), source);

    for (const runtime of [process.execPath, Bun.which("node")]) {
      if (!runtime) continue;
      async function run(preset: string, mode: string, ...extra: string[]) {
        const child = Bun.spawn({
          cwd,
          cmd: [
            runtime!,
            "imaging-check.mjs",
            "--base",
            origin + "/s/" + preset,
            "--mode",
            mode,
            ...extra,
          ],
          stdout: "pipe",
          stderr: "pipe",
        });
        const output = await new Response(child.stdout).text();
        const errors = await new Response(child.stderr).text();
        expect(await child.exited, errors + output).toBe(0);
        expect(errors).toBe("");
        return JSON.parse(output);
      }
      for (const mode of ["patient", "confidential", "backend"]) {
        expect(await run("demo", mode)).toMatchObject({
          ok: true,
          mode,
          studies: 5,
          study: { instances: 42 },
          series: { instances: 31 },
          instance: { instances: 1 },
        });
      }
      expect(
        await run("demo", "patient", "--patient", "robin-example"),
      ).toMatchObject({ empty: true, studies: 0 });
      expect(
        await run("demo", "backend", "--patient", "art-example"),
      ).toMatchObject({ studies: 4, study: { instances: 96 } });
      expect((await run("mixed", "backend")).endpoints).toHaveLength(2);
      expect((await run("unified", "patient")).patient).toBe("sam-example");
      expect((await run("independent", "patient")).patient).toBe("ris-987");
    }
  } finally {
    await server.stop();
    await rm(cwd, { recursive: true, force: true });
  }
}, 30000);
