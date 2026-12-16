import { test, expect } from "bun:test";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import {
  openDiagnostics,
  bindDiagnostics,
  createDiagnostics,
  diagnostics,
  consume,
  record,
  operatorActivity,
} from "../src/diagnostics";
import { auth, getGrant, diagnosticGrant } from "../src/auth";
import type { Config } from "../src/types";
const registration = {
  client_name: "Private app",
  redirect_uris: ["http://localhost/callback"],
  grant_types: ["authorization_code"],
  token_endpoint_auth_method: "none",
};
const call = (
  base: string,
  key: string,
  path = "diagnostics",
  method = "GET",
  body?: unknown,
) =>
  diagnostics(
    new Request(base + "/" + path, {
      method,
      headers: { Authorization: "Bearer " + key },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    base,
  );

test("SQLite console recovery, hashed keys, redaction and 14-day retention after downtime", async () => {
  const dir = mkdtempSync(join(tmpdir(), "smart-diagnostics-")),
    path = join(dir, "state.sqlite"),
    base = "http://localhost:48801/s/test";
  let close = openDiagnostics(path);
  bindDiagnostics(base, close);
  try {
    const key = createDiagnostics(base, "client-a", registration);
    const requestId = randomUUID(),
      grantId = randomUUID();
    for (let n = 0; n < 102; n++)
      record(base, "client-a", {
        method: "GET",
        path:
          base + "/imaging/fhir/ImagingStudy/secret-patient?token=secret-token",
        status: 200,
        ms: n,
        requestId,
        grantId,
        note: "secret-token",
        reason: "secret-token",
        checks: ["token validation", "secret-token"],
        condition: "secret-token",
      });
    let data = await (await call(base, key)).json();
    expect(data.registration).toEqual(registration);
    expect(data.events).toHaveLength(100);
    expect(data.events[0].ms).toBe(2);
    expect(data.events[0]).toMatchObject({
      requestId,
      grantId,
      checks: ["token validation"],
      path: "/imaging/fhir/ImagingStudy/{id}",
    });
    expect(JSON.stringify(data)).not.toContain("secret-");
    await call(base, key, "conditions", "PUT", {
      search: { effect: "503", times: 1 },
    });
    close();
    const sql = new Database(path);
    const stored = sql.query("SELECT digest FROM developer_clients").get() as {
      digest: string;
    };
    expect(stored.digest).not.toBe(key);
    expect(stored.digest).toHaveLength(64);
    sql
      .query("UPDATE developer_events SET at=?")
      .run(Date.now() - 337 * 3600000);
    sql
      .query(
        "UPDATE developer_events SET at=? WHERE id=(SELECT MAX(id) FROM developer_events)",
      )
      .run(Date.now() - 13 * 86400000);
    sql.close();
    expect(readFileSync(path).includes(Buffer.from(key))).toBe(false);
    close = openDiagnostics(path);
    bindDiagnostics(base, close);
    data = await (await call(base, key)).json();
    expect(data.events).toHaveLength(1);
    expect(data.registration).toEqual(registration);
    expect(consume(base, "client-a", "search")).toBe("503");
    expect(consume(base, "client-a", "search")).toBeUndefined();
    expect((await call(base + "2", key)).status).toBe(401);
  } finally {
    close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("parallel memory stores and client conditions remain isolated and expire", async () => {
  const a = "http://localhost:48802/s/demo",
    b = "http://localhost:48803/s/demo";
  const ca = openDiagnostics(":memory:"),
    cb = openDiagnostics(":memory:");
  bindDiagnostics(a, ca);
  bindDiagnostics(b, cb);
  try {
    const ka = createDiagnostics(a, "a", registration),
      kb = createDiagnostics(a, "b", registration),
      kc = createDiagnostics(b, "a", registration);
    expect((await call(b, ka)).status).toBe(401);
    expect(
      (
        await call(a, ka, "conditions", "PUT", {
          search: { effect: "503", times: 1 },
        })
      ).status,
    ).toBe(200);
    expect(consume(a, "b", "search")).toBeUndefined();
    expect(consume(b, "a", "search")).toBeUndefined();
    expect(consume(a, "a", "search")).toBe("503");
    expect(consume(a, "a", "search")).toBeUndefined();
    await call(a, ka, "conditions", "PUT", { retrieval: { effect: "delay" } });
    expect(consume(a, "a", "retrieval")).toBe("delay");
    expect(consume(a, "a", "retrieval")).toBe("delay");
    await call(a, ka, "conditions", "DELETE");
    expect(consume(a, "a", "retrieval")).toBeUndefined();
    for (const bad of [
      { search: { effect: "ok" } },
      { search: { effect: "503", times: 2 } },
      { unknown: {} },
      [],
      { search: { effect: "503", secret: "no" } },
    ])
      expect((await call(a, ka, "conditions", "PUT", bad)).status).toBe(400);
    record(a, "", {
      method: "GET",
      path: "/imaging/fhir/ImagingStudy",
      status: 401,
      ms: 1,
      reason: "Token validation failed",
    });
    expect((await operatorActivity(a).json()).events).toHaveLength(1);
    expect((await (await call(a, kb)).json()).events).toEqual([]);
    ca();
    expect((await call(b, kc)).status).toBe(200);
  } finally {
    ca();
    cb();
  }
});

test("registration restored on restart remains usable and conditions expire after restart", async () => {
  const dir = mkdtempSync(join(tmpdir(), "smart-auth-")),
    path = join(dir, "state.sqlite"),
    base = "http://localhost:48804/s/demo";
  const config: Config = {
    base,
    patient: "sam-example",
    empty: "robin-example",
    patientBase: base + "/fhir",
    imagingBase: base + "/imaging/fhir",
    introspectionId: "imaging",
    inspectionKeys: { keys: [] },
  };
  let close = openDiagnostics(path);
  bindDiagnostics(base, close);
  try {
    const r = await (
      await auth(
        new Request(base + "/register", {
          method: "POST",
          body: JSON.stringify(registration),
        }),
        config,
      )
    ).json();
    await call(base, r.debug_key, "conditions", "PUT", {
      authorization: { effect: "deny" },
    });
    close();
    const sql = new Database(path);
    sql.query("UPDATE developer_clients SET expires=?").run(Date.now() - 1);
    sql.close();
    close = openDiagnostics(path);
    bindDiagnostics(base, close);
    expect(
      (await (await call(base, r.debug_key, "conditions")).json()).conditions,
    ).toEqual({});
    const params = new URLSearchParams({
      client_id: r.client_id,
      redirect_uri: registration.redirect_uris[0],
      response_type: "code",
      aud: base + "/fhir",
      state: "state",
      code_challenge: "v".repeat(43),
      code_challenge_method: "S256",
      scope: "patient/ImagingStudy.rs",
    });
    const response = await auth(
      new Request(base + "/authorize?" + params),
      config,
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("Private app");
  } finally {
    close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("replace and delete a registration without touching its neighbor", async () => {
  const base = "http://localhost:48822/s/demo";
  const old = createDiagnostics(base, "app-a"),
    other = createDiagnostics(base, "app-b");
  const { debug_key } = await (
    await call(base, old, "rotate-key", "POST")
  ).json();
  expect((await call(base, old)).status).toBe(401);
  expect((await call(base, debug_key)).status).toBe(200);
  expect((await call(base, debug_key, "registration", "DELETE")).status).toBe(
    200,
  );
  expect((await call(base, debug_key)).status).toBe(401);
  expect((await call(base, other)).status).toBe(200);
});
