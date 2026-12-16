// Isolated loopback demonstration. All registrations disappear when this process exits.
import { start } from "../src/server";
delete process.env.PUBLIC_ORIGIN;
delete process.env.TRUSTED_ORIGINS;
const key = crypto.randomUUID();
process.env.ADMIN_TOKEN = key;
const port = Number(process.env.DEMO_PORT || 4250);
const server = start(port, ":memory:");
const root = server.url.origin;
const post = async (path: string, body: object) => {
  const r = await fetch(root + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw Error("Demo setup failed at " + path);
  return r.json();
};
const custom = await post("/api/sandboxes", { name: "Northside Imaging" });
await post("/s/" + custom.id + "/register", {
  client_name: "Northside patient portal",
  redirect_uris: [root + "/client"],
});
await post("/api/sandboxes", { name: "Archive staging", enabled: false });
for (const backend of [false, true]) {
  const base = backend ? "/s/mixed" : "/s/demo";
  const { client_id } = await post(base + "/register", {
    client_name: "Reference client",
    grant_types: [backend ? "client_credentials" : "authorization_code"],
    token_endpoint_auth_method: backend ? "private_key_jwt" : "none",
    ...(backend
      ? { jwks_uri: root + "/client/jwks" }
      : { redirect_uris: [root + "/viewer"] }),
  });
  const submission = await post("/api/connections", {
    name: backend
      ? "Two imaging servers · Backend Services"
      : "Patient access · Reference sandbox",
    iss: root + base + "/fhir",
    client: client_id,
    alg: "RS384",
    identity: "shared",
    signed: backend,
    backend,
    useKeyURL: backend,
    scope: backend
      ? "system/ImagingStudy.rs"
      : "launch/patient patient/ImagingStudy.rs",
    patient: "sam-example",
    independentPatient: "ris-987",
    tokenEndpoint: root + base + "/token",
  });
  if (backend && process.argv.includes("--unpublished")) {
    for (const [version, state] of [
      [1, "approved"],
      [2, "removed"],
    ]) {
      const response = await fetch(root + "/api/admin/connections", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + key,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ id: submission.id, version, state }),
      });
      if (!response.ok) throw Error("Could not prepare unpublished example.");
    }
  }
}
Bun.serve({
  hostname: "127.0.0.1",
  port: port + 1,
  fetch(req) {
    if (req.headers.get("host") !== "127.0.0.1:" + (port + 1))
      return new Response("", { status: 421 });
    return new Response(null, {
      status: 302,
      headers: {
        "Cache-Control": "no-store",
        Location: root + "/admin#key=" + key,
      },
    });
  },
});
console.log("Local connections demo on http://127.0.0.1:" + (port + 1) + "/");
