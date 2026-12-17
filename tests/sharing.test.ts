import { connectionHash, connectionKey } from "../src/connection-match";
import { test, expect } from "bun:test";
import { start } from "../src/server";
import { decodeProtectedHeader } from "jose";
import { assertionType } from "../src/introspection";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
test("review links, approvals, revisions and stable reference identity", async () => {
  const previous = process.env.ADMIN_TOKEN;
  const admin = crypto.randomUUID();
  process.env.ADMIN_TOKEN = admin;
  const dir = mkdtempSync(tmpdir() + "/ref-test-");
  let server = start(0, dir + "/db");
  try {
    const root = server.url.origin;
    const call = async (
      path: string,
      data?: any,
      secret = "",
      status = 200,
      method = data ? "POST" : "GET",
    ) => {
      const r = await fetch(server.url.origin + path, {
        method,
        body: data ? JSON.stringify(data) : undefined,
        headers: {
          Authorization: "Bearer " + secret,
          "Content-Type": "application/json",
        },
      });
      expect(r.status, path).toBe(status);
      return r.json();
    };
    const shared = await call("/client/jwks");
    expect(shared.keys.length).toBe(3);
    const identity = await call("/api/identities", { alg: "ES256" }, "", 201);
    const path = "/api/identities/" + identity.id;
    const jwks_uri = root + identity.url;
    const s = "/s/demo";
    const { client_id: privateId } = await call(
      s + "/register",
      {
        jwks_uri,
        grant_types: ["client_credentials"],
        token_endpoint_auth_method: "private_key_jwt",
      },
      "",
      201,
    );
    const { client_id } = await call(
      s + "/register",
      {
        client_name: "Unused backend",
        jwks_uri: root + "/client/jwks",
        grant_types: ["client_credentials"],
        token_endpoint_auth_method: "private_key_jwt",
      },
      "",
      201,
    );
    const inventory = "/api/admin/sandboxes";
    await call(inventory, undefined, "", 401);
    const boxes = await call(inventory, undefined, admin);
    expect(boxes.length).toBe(5);
    const unused = boxes
      .find((b: any) => b.id === "demo")
      .registrations.find((a: any) => a.name === "Unused backend");
    expect(unused.lastSeen).toBeNull();
    expect(unused.created).toBeGreaterThan(0);
    expect(JSON.stringify(boxes)).not.toContain(client_id);
    expect(boxes.find((b: any) => b.id === "mixed").registrations.length).toBe(
      1,
    );
    const custom = await call(
      "/api/sandboxes",
      { name: "PACS test", mode: "complete" },
      "",
      201,
    );
    const disabled = await call(
      "/api/sandboxes",
      { name: "Inactive sandbox", enabled: false },
      "",
      201,
    );
    const operator = "/api/sandboxes/" + custom.id + "/registrations";
    await call(operator, undefined, disabled.key, 403);
    const registered = await call(
      "/s/" + custom.id + "/register",
      {
        client_name: "Example reader",
        redirect_uris: ["https://app.example.org/callback?hidden=redact-me"],
      },
      "",
      201,
    );
    const apps = await call(operator, undefined, custom.key);
    expect(apps.map((r: any) => r.name)).toEqual([
      "Reference client",
      "Example reader",
    ]);
    const updated = await call(inventory, undefined, admin);
    expect(updated.find((b: any) => b.id === disabled.id).enabled).toBe(false);
    expect(updated.find((b: any) => b.id === custom.id).registrations).toEqual(
      apps,
    );
    for (const value of [
      custom.key,
      registered.debug_key,
      registered.client_id,
      "redact-me",
      "contextSecret",
      "privateKey",
    ])
      expect(JSON.stringify(updated)).not.toContain(value);
    const traffic = await call(
      "/api/admin/activity?focusSandbox=demo&focusClient=" + unused.client,
      undefined,
      admin,
    );
    expect(
      traffic.events.some(
        (e: any) => e.path === "/register" && e.client === unused.client,
      ),
    ).toBe(true);
    const endpoint = root + s + "/token";
    const draft = {
      identity: "shared",
      name: "Test site",
      iss: root + s + "/fhir",
      tokenEndpoint: endpoint,
      alg: "ES256",
      backend: true,
      scope: "system/ImagingStudy.rs",
      patient: "sam-example",
      client: client_id,
      secret: "never publish",
      useKeyURL: true,
    };
    await call(
      "/api/connections",
      {
        ...draft,
        identity: identity.id,
        identityKey: identity.owner,
        client: privateId,
      },
      "",
      403,
    );
    const match = async (data: typeof draft) =>
      call("/api/connections/match", {
        hash: await connectionHash(connectionKey(data)),
      });
    expect(await match(draft)).toEqual({ submitted: false });
    const submit = () =>
      fetch(root + "/api/connections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draft),
      });
    const attempts = await Promise.all([submit(), submit()]);
    expect(attempts.map((r) => r.status).sort()).toEqual([201, 409]);
    const submitted = await attempts.find((r) => r.ok)!.json();
    const same = {
      ...draft,
      name: "Renamed",
      iss: draft.iss + "/",
      scope: "  " + draft.scope + "  ",
    };
    expect(await match(same)).toEqual({ submitted: true });
    expect(await match({ ...draft, patient: "other" })).toEqual({
      submitted: false,
    });
    await call("/api/connections", same, "", 409);
    const url = "/api/connections/" + submitted.id;
    const review = "/api/admin/connections";
    const decide = (state: string, version: number, status = 200) =>
      call(review, { state, id: submitted.id, version }, admin, status);
    await call(url, undefined, "", 404);
    await call(review, undefined, "", 401);
    expect((await fetch(root + "/c/" + submitted.id)).status).toBe(404);
    const ticket = await decide("preview", 1);
    const preview = await call(url, undefined, ticket.key);
    expect(preview.state).toBe("pending");
    expect(preview.secret).toBeUndefined();
    expect(preview.owner).toBeUndefined();
    expect(preview.identityKey).toBeUndefined();
    const sharedPath = "/api/identities/shared/sign";
    const signing = {
      alg: "ES256",
      client: client_id,
      endpoint,
      connection: submitted.id,
    };
    await call(sharedPath, signing, "", 403);
    const token = async (secret = "", dedicated = false) => {
      const { assertion } = dedicated
        ? await call(
            path + "/sign",
            { client: privateId, endpoint },
            identity.owner,
          )
        : await call(sharedPath, signing, secret);
      const r = await fetch(endpoint, {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "client_credentials",
          client_assertion_type: assertionType,
          client_assertion: assertion,
          scope: draft.scope,
        }),
      });
      expect(r.status).toBe(200);
      return decodeProtectedHeader(assertion).kid;
    };
    const first = await token(ticket.key);
    await call(url, undefined, "", 404);
    await decide("approved", 1);
    expect(await match(draft)).toEqual({ submitted: true });
    expect((await call("/api/connections")).length).toBe(0);
    expect(await token()).toBe(first);
    await call(sharedPath, { ...signing, client: "another" }, "", 403);
    await decide("featured", 2);
    expect((await call("/api/connections"))[0].id).toBe(submitted.id);
    const rotate = (action: string, version: number) =>
      call(path + "/rotate", { action, version, alg: "ES256" }, identity.owner);
    await call(
      path + "/rotate",
      { action: "publish", version: 1, alg: "ES256" },
      submitted.owner,
      403,
    );
    const original = await token("", true);
    await rotate("publish", 1);
    expect((await call(identity.url)).keys.length).toBe(2);
    expect(await token()).toBe(first);
    await rotate("switch", 2);
    const second = await token("", true);
    expect(second).not.toBe(original);
    await rotate("retire", 3);
    expect((await call(identity.url)).keys.map((k: any) => k.kid)).toEqual([
      second,
    ]);
    await decide("removed", 3);
    await call(url, undefined, "", 404);
    expect(await call("/api/connections")).toEqual([]);
    await decide("featured", 4, 409);
    await decide("approved", 4);
    expect((await call(url)).id).toBe(submitted.id);
    expect(await call("/api/connections")).toEqual([]);
    expect(await token()).toBe(first);
    await call(url, { ...draft, version: 5 }, submitted.owner, 200, "PUT");
    await call(url, undefined, ticket.key, 404);
    await decide("approved", 1, 409);
    await decide("declined", 6);
    await call(url, undefined, "", 404);
    expect((await call(url, undefined, submitted.owner)).state).toBe(
      "declined",
    );
    await decide("approved", 7, 409);
    await decide("pending", 7);
    await call(url, undefined, "", 404);
    await decide("declined", 8);
    await server.stop();
    server = start(0, dir + "/db");
    expect(await call("/client/jwks")).toEqual(shared);
    expect((await call(identity.url)).keys[0].kid).toBe(second);
    expect(await match(draft)).toEqual({ submitted: true });
    await call(url, undefined, submitted.owner, 200, "DELETE");
    expect(await match(draft)).toEqual({ submitted: false });
    await call(url, undefined, submitted.owner, 404);
  } finally {
    await server.stop();
    rmSync(dir, { recursive: true, force: true });
    if (previous === undefined) delete process.env.ADMIN_TOKEN;
    else process.env.ADMIN_TOKEN = previous;
  }
});

test("public sharing key ignores scope order, name and unused signing fields", () => {
  const pub = {
    iss: "https://example.org/fhir",
    scope: "launch/patient patient/ImagingStudy.rs",
    client: "viewer",
    alg: "RS384",
  };
  expect(connectionKey(pub)).toBe(
    connectionKey({
      ...pub,
      scope: "patient/ImagingStudy.rs launch/patient",
      alg: "ES256",
      patient: "sam",
    }),
  );
  expect(connectionKey(pub)).not.toBe(connectionKey({ ...pub, signed: true }));
  expect(connectionKey(pub)).not.toBe(
    connectionKey({ ...pub, client: "second" }),
  );
  expect(connectionKey(pub)).not.toBe(
    connectionKey({ ...pub, scope: "launch/patient" }),
  );
});
