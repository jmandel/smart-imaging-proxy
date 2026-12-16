import { test, expect } from "bun:test";
import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { start } from "../src/server";
import {
  openDiagnostics,
  bindDiagnostics,
  adminActivity,
  createDiagnostics,
  record,
} from "../src/diagnostics";
import {
  installMetrics,
  measure,
  pruneMetrics,
  snapshot,
  type Activity,
} from "../src/metrics";

const token = randomUUID();
function launch(enabled = true) {
  const saved = process.env.ADMIN_TOKEN;
  try {
    if (enabled) process.env.ADMIN_TOKEN = token;
    else delete process.env.ADMIN_TOKEN;
    return start(0, ":memory:");
  } finally {
    if (saved === undefined) delete process.env.ADMIN_TOKEN;
    else process.env.ADMIN_TOKEN = saved;
  }
}
const headers = { Authorization: "Bearer " + token };
const read = async (origin: string, query = ""): Promise<Activity> => {
  const response = await fetch(origin + "/api/admin/activity" + query, {
    headers,
  });
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  return await response.json();
};

test("organizer routes are opt-in and participant access cannot read the dashboard", async () => {
  const disabled = launch(false),
    active = launch();
  const origin = active.url.origin,
    url = origin + "/api/admin/activity";
  try {
    for (const p of ["/admin", "/api/admin/activity"])
      expect((await fetch(disabled.url.origin + p, { headers })).status).toBe(
        404,
      );
    const page = await fetch(origin + "/admin");
    expect(page.status).toBe(200);
    expect(await page.text()).not.toContain(token);
    const key = createDiagnostics(origin + "/s/demo", "dummy");
    for (const credential of ["", key, "wrong"]) {
      const response = await fetch(url, {
        headers: { Authorization: "Bearer " + credential },
      });
      expect(response.status).toBe(401);
      expect(response.headers.has("Access-Control-Allow-Origin")).toBe(false);
    }
    expect((await fetch(url + "?minutes=120", { headers })).status).toBe(400);
    expect((await fetch(url, { headers, method: "POST" })).status).toBe(405);
    expect(
      (
        await fetch(url, {
          headers: { ...headers, Origin: "https://invalid.example" },
        })
      ).status,
    ).toBe(403);
    expect((await read(origin)).totals.requests).toBe(0);
  } finally {
    await active.stop();
    await disabled.stop();
  }
});

test("organizer counts survive capping and clearing detail. Filters apply before the 500 row limit", async () => {
  const server = launch(),
    origin = server.url.origin,
    base = origin + "/s/demo";
  try {
    const key = createDiagnostics(base, "app-a", {
      client_name: "Bearer secret",
      grant_types: ["authorization_code"],
      token_endpoint_auth_method: "none",
      redirect_uris: [],
    });
    const grantId = randomUUID();
    const event = {
      method: "GET",
      path: "/wado/secret-path/studies/secret-study?token=secret-token",
      status: 200,
      ms: 5,
      grantId,
    };
    for (let i = 0; i < 130; i++) record(base, "app-a", event);
    const first = await read(origin);
    expect(first.events.length).toBe(100);
    expect(first.totals).toMatchObject({
      requests: 130,
      retrievals: 130,
      p95: 5,
      activeApps: 1,
      activeSandboxes: 1,
    });
    expect(JSON.stringify(first)).not.toContain("secret");
    expect(JSON.stringify(first)).not.toContain("app-a");
    for (let i = 0; i < 5; i++) {
      const id = "extra-" + i;
      createDiagnostics(base, id);
      for (let j = 0; j < 100; j++)
        record(base, id, {
          ...event,
          grantId: undefined,
          status: 503,
          condition: "retrieval.503",
        });
    }
    record(base, "", { ...event, grantId: undefined, status: 502, ms: 1000 });
    const all = await read(origin);
    expect(all.events.length).toBe(500);
    const sandboxView = await read(origin, "?focusSandbox=demo");
    expect(sandboxView.events.length).toBe(100);
    expect(sandboxView.totals.requests).toBe(631);
    expect(sandboxView.history).toEqual([]);
    const appView = await read(
      origin,
      "?focusSandbox=demo&focusClient=" + first.apps[0].client,
    );
    expect(appView.apps.length).toBe(1);
    expect(appView.events.length).toBe(100);
    expect(appView.totals.requests).toBe(130);
    expect((await read(origin, "?focusSandbox=other")).totals.requests).toBe(0);
    expect(
      (await read(origin, "?q=" + grantId.slice(0, 18))).events.length,
    ).toBe(100);
    expect((await read(origin, "?q=503%20retrieval.503")).events.length).toBe(
      500,
    );
    const view = async (params: string) =>
      (
        await fetch(
          origin + "/api/admin/activity?view=activity&sandbox=demo&" + params,
          { headers },
        )
      ).json();
    const activity = await view(
      "client=" + first.apps[0].client + "&grantId=" + grantId,
    );
    expect(activity.events.length).toBe(100);
    expect(activity.events.every((e: any) => e.grantId === grantId)).toBe(true);
    expect(activity.apps).toBeUndefined();
    expect((await view("")).events.length).toBe(100);
    expect((await view("client=missing")).events.length).toBe(0);
    expect(all.totals).toMatchObject({
      activeApps: 6,
      activeSandboxes: 1,
      requests: 631,
      errors: 1,
      upstreamErrors: 1,
      simulated: 500,
      unattributed: 1,
    });
    expect(all.facets).toEqual({
      sandboxes: ["demo"],
      conditions: ["retrieval.503"],
      statuses: [200, 502, 503],
    });
    expect((await read(origin, "?grantId=" + grantId)).events.length).toBe(100);
    expect(
      (await read(origin, "?client=" + first.apps[0].client)).events.length,
    ).toBe(100);
    expect((await read(origin, "?metric=upstreamErrors")).events.length).toBe(
      1,
    );
    expect((await read(origin, "?metric=simulated")).events.length).toBe(500);
    const cleared = await fetch(base + "/diagnostics", {
      method: "DELETE",
      headers: { Authorization: "Bearer " + key },
    });
    expect(cleared.status).toBe(200);
    const after = await read(origin, "?metric=retrievals");
    expect(after.totals).toEqual(all.totals);
    expect(after.events).toEqual([]);
  } finally {
    await server.stop();
  }
});

test("real clients generate a single measurement per observed request across all modes", async () => {
  const server = launch(),
    origin = server.url.origin,
    base = origin + "/s/demo";
  try {
    for (const mode of ["patient", "confidential", "backend"]) {
      const child = Bun.spawn(
        [
          process.execPath,
          join(import.meta.dir, "../public/examples/imaging-check.mjs"),
          "--base",
          base,
          "--mode",
          mode,
          ...(mode === "patient" ? ["--patient", "robin-example"] : []),
        ],
        { stdout: "pipe", stderr: "pipe" },
      );
      expect(await child.exited, await new Response(child.stderr).text()).toBe(
        0,
      );
    }
    await fetch(base + "/token", {
      method: "POST",
      body: "client_id=secret-invalid",
    });
    await fetch(base + "/imaging/ImagingStudy?patient=secret-patient");
    const result = await read(origin);
    expect(result.apps.map((a) => a.mode).sort()).toEqual([
      "backend",
      "confidential",
      "public",
    ]);
    // The walkthrough deletes each registration and its detail. Counters remain.
    expect(result.totals.requests).toBe(
      result.events.length +
        result.apps.reduce((sum, a) => sum + a.requests, 0),
    );
    expect(new Set(result.events.map((e) => e.requestId)).size).toBe(
      result.events.length,
    );
    expect(result.totals).toMatchObject({
      activeApps: 3,
      empty: 1,
      errors: 2,
      clientErrors: 2,
    });
    expect(
      result.stages
        .filter((s) => s.operation === "authorization")
        .map((s) => s.success),
    ).toEqual([1, 1]);
    expect(
      result.stages
        .filter((s) => s.operation === "token" && s.mode !== "unknown")
        .map((s) => s.success),
    ).toEqual([1, 1, 1]);
    expect(
      result.events.filter((e) => e.operation === "discovery").length,
    ).toBeGreaterThan(0);
    expect(JSON.stringify(result)).not.toContain("secret-");
  } finally {
    await server.stop();
  }
}, 15000);

test("UTC buckets merge latency histograms and count distinct apps in the rolling window", () => {
  const db = new Database(":memory:"),
    origin = "https://example.org",
    now = Date.parse("2026-12-17T00:07:00Z");
  try {
    db.exec(
      "CREATE TABLE developer_clients(base,client,registration); CREATE TABLE developer_events(id,base,client,event,at)",
    );
    installMetrics(db);
    installMetrics(db);
    for (const ago of [20160, 20159, 2880, 2879, 60, 14, 13, 8, 7, 1, 0]) {
      const at = new Date(now - ago * 60000).toISOString();
      measure(db, origin + "/s/demo", "viewer", undefined, {
        at,
        path: "/imaging/ImagingStudy",
        method: "GET",
        requestId: randomUUID(),
        status: 200,
        ms: ago,
        checks: [],
      });
    }
    db.exec("DROP TABLE activity_daily_v1");
    installMetrics(db);
    pruneMetrics(db, now);
    expect(
      db.query("SELECT SUM(n) AS n FROM activity_counts_v1").get(),
    ).toEqual({ n: 10 });
    const fortnight = snapshot(db, origin, 20160, new URLSearchParams(), now);
    expect(fortnight.totals.requests).toBe(10);
    expect(fortnight.bucketMinutes).toBe(1440);
    expect(fortnight.history.reduce((n, d) => n + d.requests, 0)).toBe(11);
    expect(Object.keys(fortnight.history[0]).sort()).toEqual([
      "day",
      "errors",
      "requests",
      "retrievals",
      "simulated",
    ]);
    installMetrics(db);
    expect(
      snapshot(db, origin, 15, new URLSearchParams(), now).history,
    ).toEqual(fortnight.history);
    const result = snapshot(db, origin, 2880, new URLSearchParams(), now);
    expect(result.totals).toMatchObject({
      requests: 8,
      activeApps: 1,
      p95: 5000,
    });
    expect(result.buckets.at(-1)?.requests).toBe(3);
    expect(result.buckets.reduce((n, b) => n + b.requests, 0)).toBe(8);
    const short = snapshot(db, origin, 15, new URLSearchParams(), now);
    expect(short.buckets.length).toBe(15);
    expect(short.totals).toMatchObject({ requests: 6, p95: 25 });
  } finally {
    db.close();
  }
});

test("reopening the same database preserves coverage, counters and app aliases", async () => {
  const dir = mkdtempSync(join(tmpdir(), "imaging-activity-")),
    path = join(dir, "test.sqlite");
  const origin = "https://imaging.example.org",
    base = origin + "/s/demo";
  const get = async (): Promise<Activity> =>
    adminActivity(origin, new URLSearchParams()).json();
  let close = openDiagnostics(path);
  try {
    bindDiagnostics(origin, close);
    createDiagnostics(base, "client-private");
    record(base, "client-private", {
      method: "GET",
      path: "/imaging/ImagingStudy",
      ms: 100,
      status: 200,
    });
    const before = await get();
    close();
    close = openDiagnostics(path);
    bindDiagnostics(origin, close);
    const after = await get();
    expect(after.coverageStart).toBe(before.coverageStart);
    expect(after.totals.requests).toBe(1);
    expect(after.apps).toEqual(before.apps);
    expect(after.events).toEqual(before.events);
  } finally {
    close();
    rmSync(dir, { recursive: true, force: true });
  }
});
