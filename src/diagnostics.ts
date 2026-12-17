import { appReport, reportText, exercises, type Exercise } from "./checks";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  identity,
  installMetrics,
  historyMinutes,
  pruneMetrics,
  measure,
  snapshot,
} from "./metrics";
import { Database } from "bun:sqlite";

export type Registration = {
  client_name: string;
  redirect_uris: string[];
  grant_types: string[];
  token_endpoint_auth_method: string;
  jwks?: { keys: JsonWebKey[] };
  jwks_uri?: string;
};
type Stage = "authorization" | "token" | "search" | "retrieval";
type Condition = { effect: string; times?: 1 };
type Conditions = Partial<Record<Stage, Condition>>;
type Event = {
  method: string;
  path: string;
  status: number;
  ms: number;
  requestId?: string;
  grantId?: string;
  note?: string;
  reason?: string;
  checks?: string[];
  condition?: string;
};
type Row = {
  client: string;
  registration: string;
  conditions: string;
  expires: number;
};
const digest = (secret: string) =>
  createHash("sha256").update(secret).digest("hex");
function database(path: string) {
  const db = new Database(path, { create: true });
  db.exec(`CREATE TABLE IF NOT EXISTS developer_clients (base TEXT NOT NULL, client TEXT NOT NULL, digest TEXT NOT NULL, registration TEXT NOT NULL, conditions TEXT NOT NULL DEFAULT '{}', expires INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(base,client));
    CREATE TABLE IF NOT EXISTS developer_events (id INTEGER PRIMARY KEY AUTOINCREMENT, base TEXT NOT NULL, client TEXT NOT NULL, at INTEGER NOT NULL, event TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS developer_event_owner ON developer_events(base,client,at);`);
  const columns = db.query("pragma table_info(developer_clients)").all() as {
    name: string;
  }[];
  for (const column of ["created", "last_seen"])
    if (!columns.some((c) => c.name === column))
      db.exec(
        "alter table developer_clients add column " + column + " integer",
      );
  db.query("DELETE FROM developer_events WHERE at < ?").run(
    Date.now() - historyMinutes * 60000,
  );
  installMetrics(db);
  pruneMetrics(db);
  return db;
}
const fallback = database(":memory:");
const owners = new Map<string, Database>();
const handles = new Map<() => void, Database>();
const resetters = new Set<(base: string) => void>();
const revokers = new Set<
  (base: string, client: string, remove?: boolean) => void
>();
export function onAuthReset(fn: (base: string) => void) {
  resetters.add(fn);
}
export function onClientRevoke(
  fn: (base: string, client: string, remove?: boolean) => void,
) {
  revokers.add(fn);
}
export function openDiagnostics(path: string): () => void {
  const db = database(path);
  const timer = setInterval(() => {
    prune(db);
    pruneMetrics(db);
  }, 60000);
  timer.unref();
  const close = () => {
    clearInterval(timer);
    for (const [origin, value] of owners)
      if (value === db) {
        for (const fn of resetters) fn(origin);
        owners.delete(origin);
      }
    if (handles.delete(close)) db.close();
  };
  handles.set(close, db);
  return close;
}
export function bindDiagnostics(origin: string, close: () => void) {
  const db = handles.get(close);
  if (!db) throw Error("Unknown diagnostics handle");
  owners.set(new URL(origin).origin, db);
}
const storage = (base: string) => owners.get(new URL(base).origin) ?? fallback;
const defaults: Registration = {
  client_name: "Test app",
  redirect_uris: [],
  grant_types: ["authorization_code"],
  token_endpoint_auth_method: "none",
};
export function createDiagnostics(
  base: string,
  client: string,
  registration = defaults,
) {
  const secret = randomBytes(32).toString("base64url");
  storage(base)
    .query(
      "INSERT INTO developer_clients(base,client,digest,registration,created) VALUES(?,?,?,?,?)",
    )
    .run(
      base,
      client,
      digest(secret),
      JSON.stringify(registration),
      Date.now(),
    );
  return secret;
}
export function publicAddress(value: string) {
  try {
    const u = new URL(value);
    return u.origin + u.pathname;
  } catch {
    return "Unavailable";
  }
}
export function registrationInventory(base: string) {
  const rows = storage(base)
    .query(
      "select client,registration,created,coalesce(last_seen,case when created is null then (select max(at) from developer_events e where e.base=d.base and e.client=d.client) end) as last_seen from developer_clients d where base=? order by created desc",
    )
    .all(base) as {
    client: string;
    registration: string;
    created: number | null;
    last_seen: number | null;
  }[];
  return [
    {
      ...identity(base, "viewer"),
      name: "Reference client",
      builtin: true,
      created: null,
      lastSeen: null,
      redirects: ["/client", "/viewer"].map((p) => new URL(p, base).href),
      keys: "",
    },
    ...rows.map((row) => {
      const r: Registration = JSON.parse(row.registration);
      return {
        ...identity(base, row.client, r),
        name: r.client_name,
        builtin: false,
        created: row.created,
        lastSeen: row.last_seen,
        redirects: r.redirect_uris.map(publicAddress),
        keys: r.jwks_uri
          ? publicAddress(r.jwks_uri)
          : r.jwks
            ? "Inline JWKS"
            : "",
      };
    }),
  ];
}
export function registrations(
  base: string,
): { client: string; registration: Registration }[] {
  return (
    storage(base)
      .query("SELECT client,registration FROM developer_clients WHERE base=?")
      .all(base) as Row[]
  ).map((row) => ({
    client: row.client,
    registration: JSON.parse(row.registration),
  }));
}
export function clearDiagnostics(base: string) {
  const db = storage(base);
  db.transaction(() => {
    db.query("DELETE FROM developer_events WHERE base=?").run(base);
    db.query("DELETE FROM developer_clients WHERE base=?").run(base);
  })();
}
const effects: Record<Stage, string[]> = {
  authorization: ["deny"],
  token: ["short", "reduced"],
  search: ["empty", "page", "incomplete", "unlisted", "503", "delay"],
  retrieval: ["503", "406", "delay", "partial", "expired"],
};
export function consume(
  base: string,
  client: string,
  stage: Stage,
): string | undefined {
  const db = storage(base);
  return db.transaction(() => {
    const row = db
      .query(
        "SELECT conditions,expires FROM developer_clients WHERE base=? AND client=?",
      )
      .get(base, client) as Row | null;
    if (!row || row.expires <= Date.now()) return;
    const conditions: Conditions = JSON.parse(row.conditions);
    const selected = conditions[stage];
    if (selected?.times === 1) {
      delete conditions[stage];
      db.query(
        "UPDATE developer_clients SET conditions=? WHERE base=? AND client=?",
      ).run(JSON.stringify(conditions), base, client);
    }
    return selected?.effect;
  })();
}
const routes = new Set(
  ".well-known smart-configuration openid-configuration authorize token register revoke revoke-all fhir imaging ris clinical secondary alternate Patient RelatedPerson DiagnosticReport ImagingStudy Endpoint wado studies series instances metadata frames rendered _search".split(
    " ",
  ),
);
const trustedNotes = new Set([
  "Authorization code",
  "Authorization code with PKCE",
  "Backend Services",
]);
// Only fixed vocabulary may reach storage; arbitrary upstream messages are never retained.
const trustedChecks = new Set([
  "Absolute patient URL",
  "Local patient reference",
  "Missing or repeated patient",
  "Followed next link",
  "Endpoint include requested",
  "Identifier search",
  "Update filter",
  "Next page available",
  "Clinical access token validated",
  "Active token · expected issuer and audience",
  "Backend grant · approved service",
  "Authorized patient binding · independent ID",
  "Authorized patient binding · local ID",
  "Authorized patient binding · clinical URL",
  "token",
  "patient",
  "policy",
  "archive",
  "context",
  "signature",
  "audience",
  "scope",
  "pkce",
  "assertion",
  "registration",
  "token validation",
  "patient mapping",
  "archive retrieval",
  "not observed",
  "authorized",
  "denied",
  "passed",
  "failed",
  "missing evidence",
]);
const trustedReasons = new Set([
  "Could not validate the app token. Check the inspection client, keys and service endpoints.",
  "Test condition applied.",
  "Missing, expired or unrecognized grant. Obtain a fresh token and check its audience.",
  "Check the granted scope, patient and allowed study.",
  "Request a supported DICOM transfer syntax.",
  "Archive verification failed. Check the study mapping and upstream files.",
  "Study context and read permission verified.",
  "Simulated expired study context.",
  "Unrecognized patient reference.",
  "Invalid or expired search continuation.",
  "Missing study context prefix.",
  "Invalid or expired study context.",
  "Study outside archive configuration.",
  "Study unavailable under release policy.",
  "Patient outside grant context.",
  "Missing ImagingStudy search scope.",
  "Missing ImagingStudy read scope.",
  "Token validation failed",
  "Patient mapping failed",
  "Policy denied access",
  "Archive retrieval failed",
  "Authorization declined",
  "Authorization denied by test condition",
  "Short-lived token",
  "Search-only grant",
  "Simulated failure",
  "Simulated empty search",
  "Simulated partial transfer",
  "Simulated delay",
  "Missing evidence",
]);
function route(path: string) {
  return (
    "/" +
    path
      .split(/[?#]/, 1)[0]
      .replace(/^https?:\/\/[^/]+/, "")
      .replace(/^\/s\/[^/]+/, "")
      .split("/")
      .filter(Boolean)
      .slice(0, 16)
      .map((s) => (routes.has(s) ? s : "{id}"))
      .join("/")
  );
}
const safeId = (id?: string) =>
  id &&
  /^(?:rq_)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    id,
  )
    ? id
    : undefined;
function prune(db: Database) {
  db.query("DELETE FROM developer_events WHERE at < ?").run(
    Date.now() - historyMinutes * 60000,
  );
}
export function adminActivity(origin: string, params: URLSearchParams) {
  const minutes = Number(params.get("minutes") ?? 15);
  if (![15, 60, 1440, 2880, historyMinutes].includes(minutes))
    return json({ error: "invalid_window" }, 400);
  if (params.get("view") === "activity") {
    const sandbox = params.get("sandbox");
    if (!sandbox) return json({ error: "missing_sandbox" }, 400);
    const db = storage(origin),
      base = origin + "/s/" + sandbox;
    const alias = params.get("client"),
      grant = params.get("grantId");
    let client: string | undefined;
    if (alias) {
      // Resolve the public alias within this sandbox only. Never send a client ID.
      const candidates = db
        .query("SELECT DISTINCT client FROM developer_events WHERE base=?")
        .all(base) as { client: string }[];
      client = candidates.find(
        (row) => identity(base, row.client).client === alias,
      )?.client;
      if (!client) return json({ events: [] });
    }
    const rows = events(db, base, client);
    return json({
      events: grant ? rows.filter((e) => e.grantId === grant) : rows,
    });
  }
  return json(snapshot(storage(origin), origin, minutes, params));
}
export function record(
  base: string,
  client: string,
  event: Event,
  delivery: "both" | "detail" | "metrics" = "both",
  now = Date.now(),
): void {
  const db = storage(base);
  const row =
    client && client !== "viewer"
      ? (db
          .query(
            "SELECT registration FROM developer_clients WHERE base=? AND client=?",
          )
          .get(base, client) as { registration: string } | null)
      : null;
  if (client && client !== "viewer" && !row) return;
  const registration = row ? JSON.parse(row.registration) : undefined;
  const value = {
    ...identity(base, client, registration),
    requestId: safeId(event.requestId) ?? randomUUID(),
    ...(safeId(event.grantId) ? { grantId: event.grantId } : {}),
    at: new Date(now).toISOString(),
    method: /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(event.method)
      ? event.method
      : "OTHER",
    path: route(event.path),
    status:
      Number.isInteger(event.status) &&
      event.status >= 100 &&
      event.status <= 599
        ? event.status
        : 0,
    ms: Number.isFinite(event.ms) ? Math.max(0, Math.round(event.ms)) : 0,
    ...(event.note && trustedNotes.has(event.note) ? { note: event.note } : {}),
    ...(event.reason &&
    (trustedReasons.has(event.reason) ||
      /^\d{1,6} matching (study|studies) on this page\.$/.test(event.reason))
      ? { note: event.reason }
      : {}),
    checks: (event.checks ?? [])
      .filter(
        (c) =>
          trustedChecks.has(c) ||
          /^(Service token|Token introspection|Archive metadata|Archive retrieval) · ([1-5][0-9]{2}|unreachable) · [0-9]{1,9} ms$/.test(
            c,
          ),
      )
      .slice(0, 16),
    ...(event.condition &&
    Object.entries(effects)
      .flatMap(([stage, values]) =>
        values.map((effect) => stage + "." + effect),
      )
      .includes(event.condition)
      ? { condition: event.condition }
      : {}),
  };
  db.transaction(() => {
    if (row && event.path !== "/register")
      db.query(
        "update developer_clients set last_seen=? where base=? and client=?",
      ).run(now, base, client);
    if (delivery !== "detail") measure(db, base, client, registration, value);
    if (delivery === "metrics") return;
    prune(db);
    db.query(
      "INSERT INTO developer_events(base,client,at,event) VALUES(?,?,?,?)",
    ).run(base, client, now, JSON.stringify(value));
    db.query(
      "DELETE FROM developer_events WHERE base=? AND client=? AND id NOT IN (SELECT id FROM developer_events WHERE base=? AND client=? ORDER BY id DESC LIMIT 100)",
    ).run(base, client, base, client);
  })();
}
const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
function events(db: Database, base: string, client?: string) {
  prune(db);
  const rows = client
    ? db
        .query(
          "SELECT event FROM developer_events WHERE base=? AND client=? ORDER BY id",
        )
        .all(base, client)
    : db
        .query(
          "SELECT event FROM developer_events WHERE base=? ORDER BY id DESC LIMIT 100",
        )
        .all(base)
        .reverse();
  return (rows as { event: string }[]).map((r) => JSON.parse(r.event));
}
export function operatorActivity(base: string): Response {
  return json({ events: events(storage(base), base) });
}
export async function diagnostics(
  req: Request,
  base: string,
): Promise<Response> {
  const db = storage(base);
  const key = req.headers
    .get("authorization")
    ?.match(/^Bearer ([\w-]{43})$/i)?.[1];
  const row = key
    ? (db
        .query(
          "SELECT client,registration,conditions,expires FROM developer_clients WHERE base=? AND digest=?",
        )
        .get(base, digest(key)) as Row | null)
    : null;
  if (!row) return json({ error: "invalid_token" }, 401);
  const path = new URL(req.url).pathname.split("/").pop();
  if (path === "rotate-key" && req.method === "POST") {
    const secret = randomBytes(32).toString("base64url");
    db.query(
      "UPDATE developer_clients SET digest=? WHERE base=? AND client=?",
    ).run(digest(secret), base, row.client);
    return json({ debug_key: secret });
  }
  if (path === "registration" && req.method === "DELETE") {
    db.transaction(() => {
      db.query("DELETE FROM developer_events WHERE base=? AND client=?").run(
        base,
        row.client,
      );
      db.query("DELETE FROM developer_clients WHERE base=? AND client=?").run(
        base,
        row.client,
      );
    })();
    for (const fn of revokers) fn(base, row.client, true);
    return json({ deleted: true });
  }
  if (path === "diagnostics") {
    if (!["GET", "DELETE"].includes(req.method))
      return json({ error: "method_not_allowed" }, 405);
    if (req.method === "DELETE")
      db.query("DELETE FROM developer_events WHERE base=? AND client=?").run(
        base,
        row.client,
      );
    const history = events(db, base, row.client);
    const query = new URL(req.url).searchParams;
    const scenario = query.get("report");
    if (req.method === "GET" && scenario !== null) {
      if (!Object.hasOwn(exercises, scenario))
        return json({ error: "unknown_scenario" }, 400);
      const grantId =
        query.get("grantId") ?? history.findLast((e) => e.grantId)?.grantId;
      const rows = history.filter((e) => grantId && e.grantId === grantId);
      if (!rows.length)
        return json({
          grantId: null,
          report: "No matching grant in recent activity.",
        });
      const { title, findings } = appReport(
        rows,
        new URL(base).pathname.split("/")[2],
        scenario as Exercise,
      );
      return json({ grantId, report: reportText(title, findings) });
    }
    return json({
      client_id: row.client,
      registration: JSON.parse(row.registration),
      ...(row.expires > Date.now()
        ? {
            conditions: JSON.parse(row.conditions),
            expiresAt: new Date(row.expires).toISOString(),
          }
        : { conditions: {} }),
      events: history,
    });
  }
  if (path === "revoke-all" && req.method === "POST") {
    for (const fn of revokers) fn(base, row.client);
    return json({ revoked: true });
  }
  if (path === "conditions") {
    const result = () => {
      const latest = db
        .query(
          "SELECT conditions,expires FROM developer_clients WHERE base=? AND client=?",
        )
        .get(base, row.client) as Row;
      return json(
        latest.expires > Date.now()
          ? {
              conditions: JSON.parse(latest.conditions),
              expiresAt: new Date(latest.expires).toISOString(),
            }
          : { conditions: {} },
      );
    };
    if (req.method === "GET") return result();
    if (req.method === "DELETE") {
      db.query(
        "UPDATE developer_clients SET conditions='{}',expires=0 WHERE base=? AND client=?",
      ).run(base, row.client);
      return result();
    }
    if (req.method === "PUT")
      return req
        .json()
        .then((body) => {
          if (!body || typeof body !== "object" || Array.isArray(body))
            return json({ error: "invalid_conditions" }, 400);
          for (const [stage, value] of Object.entries(body)) {
            const v = value as Condition;
            if (
              !(stage in effects) ||
              !v ||
              typeof v !== "object" ||
              Array.isArray(v) ||
              Object.keys(v).some((k) => !["effect", "times"].includes(k)) ||
              !effects[stage as Stage].includes(v.effect) ||
              (v.times !== undefined && v.times !== 1)
            )
              return json({ error: "invalid_conditions" }, 400);
          }
          db.query(
            "UPDATE developer_clients SET conditions=?,expires=? WHERE base=? AND client=?",
          ).run(JSON.stringify(body), Date.now() + 3600000, base, row.client);
          return result();
        })
        .catch(() => json({ error: "invalid_conditions" }, 400));
    return json({ error: "method_not_allowed" }, 405);
  }
  return json({ error: "not_found" }, 404);
}
