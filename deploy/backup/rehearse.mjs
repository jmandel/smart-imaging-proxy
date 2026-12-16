import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { Database } from "bun:sqlite";
import { readdirSync } from "node:fs";
import { $ } from "bun";

const dir = process.env.BACKUP_DIR;
assert(Bun.which("kubectl") === dir + "/kubectl");
const restored = dir + "/restore.sqlite";
let server;
async function boot(db, port = "0") {
  server = Bun.spawn([process.execPath, "../../src/main.ts"], {
    env: { ...process.env, DB_PATH: db, PORT: port },
    stdout: "pipe",
    stderr: "inherit",
  });
  const { value } = await server.stdout.getReader().read();
  return new URL(new TextDecoder().decode(value).trim().split(" ").at(-1))
    .origin;
}
async function stop() {
  server.kill();
  await server.exited;
}
async function json(url, init) {
  const r = await fetch(url, init);
  assert(r.ok, "HTTP " + r.status);
  return r.json();
}
const post = (body) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});
const bearer = (key) => ({ headers: { Authorization: "Bearer " + key } });
const fragment = (link) => new URL(link).hash.split("=")[1];

try {
  const origin = await boot(process.env.DB_PATH);
  const { base, id, private_url } = await json(
    origin + "/api/sandboxes",
    post({ mode: "complete", name: "Rehearsal" }),
  );
  const redirect_uri = origin + "/viewer";
  const client = await json(
    base + "/register",
    post({
      client_name: "Rehearsal",
      grant_types: ["authorization_code"],
      token_endpoint_auth_method: "none",
      redirect_uris: [redirect_uri],
    }),
  );
  const { client_id } = client;
  const aud = base + "/fhir";
  const search =
    base +
    "/imaging/fhir/ImagingStudy?" +
    new URLSearchParams({ patient: aud + "/Patient/sam-example" });
  async function signIn() {
    const code_verifier = randomBytes(32).toString("base64url");
    const query = new URLSearchParams({
      client_id,
      redirect_uri,
      aud,
      state: "test",
      response_type: "code",
      scope: "launch/patient patient/ImagingStudy.rs",
      code_challenge_method: "S256",
      code_challenge: createHash("sha256")
        .update(code_verifier)
        .digest("base64url"),
    });
    const { request } = await json(base + "/authorize?" + query, {
      headers: { Accept: "application/json" },
    });
    const r = await fetch(base + "/authorize", {
      method: "POST",
      body: new URLSearchParams({ request, patient: "sam-example" }),
      redirect: "manual",
    });
    assert.equal(r.status, 303);
    const code = new URL(r.headers.get("location")).searchParams.get("code");
    const { access_token } = await json(base + "/token", {
      method: "POST",
      body: new URLSearchParams({
        client_id,
        redirect_uri,
        code,
        code_verifier,
        grant_type: "authorization_code",
      }),
    });
    assert.equal((await json(search, bearer(access_token))).total, 4);
    return access_token;
  }
  const token = await signIn();
  await $`bash backup.sh`;
  await stop();
  const file = readdirSync(dir).find((s) => s.endsWith(".sqlite.gpg"));
  await $`gpg --batch --output ${restored} --decrypt ${dir + "/" + file}`;
  const db = new Database(restored, { readonly: true });
  assert.equal(db.query("PRAGMA integrity_check").get().integrity_check, "ok");
  assert.equal(
    db.query("SELECT COUNT(*) AS n FROM developer_events").get().n,
    0,
  );
  for (const { name } of db
    .query(
      "SELECT name FROM sqlite_master WHERE type='table' AND name GLOB 'activity_*'",
    )
    .all()) {
    if (name === "activity_daily_v1" || name === "activity_coverage_v1") {
      assert.ok(db.query("SELECT count(*) AS n FROM " + name).get().n > 0);
      continue;
    }
    assert.equal(db.query("SELECT COUNT(*) AS n FROM " + name).get().n, 0);
  }
  db.close();
  assert.equal(await boot(restored, new URL(origin).port), origin);
  await json(origin + "/api/sandboxes/" + id, bearer(fragment(private_url)));
  await json(base + "/diagnostics", bearer(fragment(client.private_url)));
  assert.equal((await fetch(search, bearer(token))).status, 401);
  await signIn();
  console.log(
    "Restored both private links. The old token expired and fresh sign-in returned four studies with the original client ID.",
  );
} finally {
  if (server && server.exitCode === null) await stop();
}
