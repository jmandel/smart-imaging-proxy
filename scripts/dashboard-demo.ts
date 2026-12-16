// Run locally with bun scripts/dashboard-demo.ts. No fixtures or credentials
// are read from the real sandbox. Starting again regenerates the timeline.
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { start } from "../src/server";
import { identity, measure, pruneMetrics } from "../src/metrics";

const folder = mkdtempSync(join(tmpdir(), "imaging-demo-"));
const file = join(folder, "activity.sqlite");
delete process.env.PUBLIC_ORIGIN;
delete process.env.TRUSTED_ORIGINS;
const key = crypto.randomUUID();
process.env.ADMIN_TOKEN = key;
const app = start(0, file);
const db = new Database(file);
const minute = 60000,
  day = 1440 * minute;
const now = Date.now();
const startAt = now - 35 * day;
let seed = 65072;
const random = () =>
  (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
const pick = <T>(items: T[]) => items[Math.floor(random() * items.length)];
const apps = [
  ["demo", "Pocket Images", "public"],
  ["demo", "Filmstrip", "public"],
  ["unified", "Northstar Portal", "confidential"],
  ["mixed", "Relay Export", "backend"],
  ["independent", "Iris Archive", "backend"],
  ["demo", "Radiology Desk", "confidential"],
  ["mixed", "Scan Wallet", "public"],
  ["unified", "Night Shift Sync", "backend"],
  ["independent", "Vista Health", "confidential"],
  ["demo", "Cobalt Reader", "public"],
  ["mixed", "Lumen Mobile", "public"],
  ["unified", "Study Bridge", "backend"],
].map(([sandbox, name, mode], i) => {
  const base = app.url.origin + "/s/" + sandbox,
    id = "demo-app-" + i;
  const registration = {
    client_name: name,
    grant_types: [
      mode === "backend" ? "client_credentials" : "authorization_code",
    ],
    redirect_uris: [],
    token_endpoint_auth_method: mode === "public" ? "none" : "private_key_jwt",
  };
  db.query(
    "INSERT INTO developer_clients(base,client,digest,registration) VALUES(?,?,?,?)",
  ).run(base, id, crypto.randomUUID(), JSON.stringify(registration));
  return { base, id, registration, mode };
});
const insert = db.query(
  "INSERT INTO developer_events(base,client,at,event) VALUES(?,?,?,?)",
);
function session(time: number, appIndex: number, incident = false) {
  const { base, id, mode, registration } = apps[appIndex];
  const grantId = "gr_" + crypto.randomUUID();
  const slow = incident || random() < 0.025;
  const send = (
    path: string,
    status: number,
    checks: string[],
    note?: string,
    condition?: string,
    anonymous = false,
  ) => {
    const ms = Math.round(
      (path.includes("wado") ? 35 : 6) *
        (1 + random() ** 3 * 9) *
        (slow ? 6 : 1),
    );
    const e = {
      ...identity(
        base,
        anonymous ? "" : id,
        anonymous ? undefined : registration,
      ),
      at: new Date(time).toISOString(),
      requestId: "rq_" + crypto.randomUUID(),
      method: ["/token", "/authorize"].includes(path) ? "POST" : "GET",
      path,
      status,
      ms,
      checks,
      note,
      condition,
      grantId: anonymous ? undefined : grantId,
    };
    measure(
      db,
      base,
      anonymous ? "" : id,
      anonymous ? undefined : registration,
      e,
    );
    if (time >= now - 14 * day)
      insert.run(base, anonymous ? "" : id, time, JSON.stringify(e));
    time += ms + Math.floor(random() * 130);
  };
  if (random() < 0.7)
    send(
      "/fhir/.well-known/smart-configuration",
      200,
      [],
      undefined,
      undefined,
      true,
    );
  if (mode !== "backend") {
    if (random() < 0.025)
      return send(
        "/authorize",
        303,
        ["registration"],
        "Authorization denied by test condition",
        "authorization.deny",
      );
    send("/authorize", 303, ["registration", "pkce"], "Authorization code");
  }
  const checks =
    mode === "backend"
      ? ["registration", "assertion"]
      : mode === "public"
        ? ["registration", "pkce"]
        : ["registration", "pkce", "assertion"];
  if (random() < 0.045)
    return send("/token", 401, checks, "Token validation failed");
  send("/token", 200, checks);
  const search = "/imaging/fhir/ImagingStudy";
  const studyChecks = ["token validation", "patient mapping", "policy"];
  if (random() < 0.045)
    return send(search, 403, studyChecks, "Missing ImagingStudy search scope.");
  if (random() < 0.1)
    return send(
      search,
      200,
      studyChecks,
      "0 matching studies on this page.",
      random() < 0.6 ? "search.empty" : undefined,
    );
  send(search, 200, studyChecks, "4 matching studies on this page.");
  const n = mode === "backend" ? pick([2, 4, 7, 13]) : pick([1, 1, 2, 3, 5]);
  const path = "/wado/{id}/studies/{id}";
  for (let i = 0; i < n; i++) {
    if ((incident && i === 0) || random() < 0.016)
      return send(
        path,
        502,
        ["token validation", "context", "Archive retrieval · 503 · 870 ms"],
        "Archive retrieval failed",
      );
    if (random() < 0.025)
      return send(
        path,
        503,
        ["token validation"],
        "Simulated failure",
        "retrieval.503",
      );
    send(
      path,
      200,
      ["token validation", "context", "scope", "archive retrieval"],
      "Study context and read permission verified.",
    );
  }
}
const cap = () =>
  db.exec(
    `DELETE FROM developer_events WHERE id IN (SELECT id FROM (SELECT id,row_number() OVER (PARTITION BY base,client ORDER BY at DESC) AS position FROM developer_events) WHERE position>100)`,
  );
db.transaction(() => {
  db.query("UPDATE activity_coverage_v1 SET started=?").run(startAt);
  for (let t = startAt; t < now - minute; t += minute) {
    const date = new Date(t),
      hour = date.getUTCHours() + date.getUTCMinutes() / 60;
    const age = (now - t) / minute;
    const weekend = [0, 6].includes(date.getUTCDay());
    const peak = Math.exp(-((hour - 17) ** 2) / 10);
    const traffic =
      age < 60
        ? 1.2 + 3.7 * Math.exp(-((age - 7) ** 2) / 10)
        : (0.03 + 0.38 * peak) *
          (weekend ? 0.16 : 1) *
          (0.65 + 0.45 * Math.cos(date.getUTCDate() * 2.1));
    for (let i = 0; i < Math.floor(traffic + random()); i++) {
      const outage = age > 5 && age < 9 && i === 0;
      session(
        t + i * 5200,
        outage ? 3 : Math.floor(random() * apps.length),
        outage,
      );
    }
  }
  pruneMetrics(db, now);
  cap();
  // Keep detail insertion order consistent with the timestamps.
  db.exec(
    "CREATE TEMP TABLE sorted AS SELECT base,client,at,event FROM developer_events ORDER BY at; DELETE FROM developer_events; INSERT INTO developer_events(base,client,at,event) SELECT * FROM sorted; DROP TABLE sorted;",
  );
})();
const tick = db.transaction(() => {
  const incident = Math.floor((Date.now() - now) / 17000) % 36 === 18;
  session(
    Date.now() - 20000,
    incident ? 3 : Math.floor(random() * apps.length),
    incident,
  );
  cap();
});
tick();
setInterval(tick, 17000);

// Only expose the read-only preview and static resources. Keep its ephemeral
// key internal. The banner reopens the dashboard after sign-out.
const preview = Bun.serve({
  hostname: "127.0.0.1",
  port: Number(process.env.DEMO_PORT || 4248),
  async fetch(req): Promise<Response> {
    const url = new URL(req.url);
    if (req.method !== "GET" || url.origin !== preview.url.origin)
      return new Response("", { status: 403 });
    if (url.pathname === "/")
      return Response.redirect(preview.url.origin + "/admin#key=preview");
    if (
      ![
        "/admin",
        "/api/admin/activity",
        "/api/admin/sandboxes",
        "/api/admin/connections",
        "/app.js",
        "/style.css",
        "/console.css",
        "/theme.js",
        "/icon.svg",
      ].includes(url.pathname)
    )
      return new Response("", { status: 404 });
    if (url.pathname === "/console.css") {
      const css = await fetch(app.url.origin + "/console.css");
      return new Response(
        (await css.text()) +
          "\n#top nav, .site-footer{display:none}.preview-note{padding-block:.65rem;background:var(--tint);font-size:.92rem}.preview-note a{float:right}",
        { headers: { "Content-Type": "text/css" } },
      );
    }
    const response = await fetch(app.url.origin + url.pathname + url.search, {
      headers:
        req.headers.get("authorization") === "Bearer preview"
          ? { Authorization: "Bearer " + key }
          : {},
    });
    if (url.pathname !== "/admin") return response;
    const headers = new Headers(response.headers);
    headers.delete("content-length");
    return new Response(
      (await response.text()).replace(
        "<body>",
        '<body><div class="preview-note"><div class="wrap"><a href="/">Reopen dashboard</a>Local demo · Synthetic traffic</div></div>',
      ),
      { headers },
    );
  },
});
console.log(
  "Synthetic organizer preview",
  preview.url.origin,
  db.query("SELECT sum(requests) AS requests FROM activity_daily_v1").get(),
);
process.on("exit", () => {
  db.close();
  rmSync(folder, { recursive: true, force: true });
});
for (const sig of ["SIGINT", "SIGTERM"] as const)
  process.on(sig, () => process.exit());
