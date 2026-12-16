import { createHash } from "node:crypto";
import type { Database } from "bun:sqlite";
import type { Registration } from "./diagnostics";

const minute = 60000;
export const historyMinutes = 14 * 1440;
type Day = {
  day: string;
  requests: number;
  retrievals: number;
  errors: number;
  simulated: number;
};

const iso = (at: number) => new Date(at).toISOString();
const latencyBounds = [
  1, 5, 10, 25, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 30000, 60000,
  120000, 300000, 3600000,
];
export function installMetrics(db: Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS activity_coverage_v1(id INTEGER PRIMARY KEY, started INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS activity_counts_v1(
   minute INTEGER, sandbox TEXT, client TEXT, mode TEXT, operation TEXT, outcome TEXT,
   simulated INTEGER, latency INTEGER, n INTEGER NOT NULL, lastAt INTEGER NOT NULL,
   PRIMARY KEY(minute,sandbox,client,mode,operation,outcome,simulated,latency)
 ) WITHOUT ROWID;
 CREATE TABLE IF NOT EXISTS activity_daily_v1(
   day TEXT PRIMARY KEY, requests INTEGER, retrievals INTEGER, errors INTEGER, simulated INTEGER
 ) WITHOUT ROWID;
 CREATE INDEX IF NOT EXISTS developer_event_age ON developer_events(at);`);
  // Seed once from measurements available at upgrade, before pruning.
  if (!db.query("SELECT 1 FROM activity_daily_v1 LIMIT 1").get())
    db.exec(`INSERT INTO activity_daily_v1
   SELECT date(minute*60,'unixepoch'),sum(n),
   sum(CASE WHEN operation='retrieval' AND outcome='success' THEN n ELSE 0 END),
   sum(CASE WHEN simulated=0 AND outcome IN ('client','server','upstream') THEN n ELSE 0 END),
   sum(n*simulated) FROM activity_counts_v1 GROUP BY 1`);
  db.query("INSERT OR IGNORE INTO activity_coverage_v1 VALUES(1,?)").run(
    Date.now(),
  );
}
export function pruneMetrics(db: Database, now = Date.now()) {
  db.query("DELETE FROM activity_counts_v1 WHERE minute < ?").run(
    Math.floor(now / minute) - historyMinutes + 1,
  );
}
const alias = (base: string, id: string) =>
  id
    ? createHash("sha256")
        .update(base + "/" + id)
        .digest("hex")
        .slice(0, 16)
    : "";
type Mode = "unknown" | "public" | "confidential" | "backend";
type Operation =
  | "discovery"
  | "authorization"
  | "token"
  | "search"
  | "retrieval"
  | "clinical"
  | "registration"
  | "other";
type Detail = {
  at: string;
  method: string;
  path: string;
  status: number;
  ms: number;
  requestId: string;
  grantId?: string;
  note?: string;
  condition?: string;
  checks: string[];
};
function classify(path: string, method: string): Operation {
  if (
    path.endsWith("/smart-configuration") ||
    path.endsWith("/openid-configuration")
  )
    return "discovery";
  if (path === "/authorize" && method === "POST") return "authorization";
  if (path === "/token") return "token";
  if (path === "/register") return "registration";
  if (path.endsWith("/ImagingStudy") || path.endsWith("/ImagingStudy/_search"))
    return "search";
  if (path.includes("/wado/") && !path.endsWith("/metadata"))
    return "retrieval";
  if (path.startsWith("/fhir/")) return "clinical";
  return "other";
}
function describe(e: Detail) {
  const operation = classify(e.path, e.method);
  const success =
    (e.status >= 200 && e.status < 300) ||
    (operation === "authorization" &&
      e.status === 303 &&
      e.note === "Authorization code");
  const empty =
    success &&
    operation === "search" &&
    (!!e.note?.startsWith("0 matching ") ||
      e.condition === "search.empty" ||
      e.note === "Simulated empty search");
  const upstream =
    e.status >= 400 &&
    !e.condition &&
    (e.status === 502 ||
      e.checks.some((c) => / · (?:[45]\d\d|unreachable) · /.test(c)) ||
      e.note?.startsWith("Could not validate the app token.") === true);
  return { operation, success, empty, upstream };
}
export function identity(
  base: string,
  id: string,
  registration?: Registration,
) {
  const client = alias(base, id);
  const mode: Mode = !id
    ? "unknown"
    : registration?.grant_types.includes("client_credentials")
      ? "backend"
      : registration?.token_endpoint_auth_method === "private_key_jwt"
        ? "confidential"
        : "public";
  return { client, mode };
}
// Called only with the same redacted detail that is safe for private activity.
export function measure(
  db: Database,
  base: string,
  id: string,
  registration: Registration | undefined,
  e: Detail,
) {
  const sandbox = new URL(base).pathname.split("/")[2] || "";
  const { client, mode } = identity(base, id, registration);
  const { operation, success, empty, upstream } = describe(e);
  const outcome = upstream
    ? "upstream"
    : e.status >= 500
      ? "server"
      : e.status >= 400
        ? "client"
        : empty
          ? "empty"
          : success
            ? "success"
            : "other";
  const at = Date.parse(e.at);
  // Same write transaction as the minute bucket. No identifiers survive pruning.
  db.query(
    `INSERT INTO activity_daily_v1 VALUES(?,1,?,?,?)
  ON CONFLICT(day) DO UPDATE SET requests=requests+1,
  retrievals=retrievals+excluded.retrievals, errors=errors+excluded.errors,
  simulated=simulated+excluded.simulated`,
  ).run(
    e.at.slice(0, 10),
    Number(operation === "retrieval" && success),
    Number(!e.condition && e.status >= 400),
    Number(!!e.condition),
  );
  db.query(
    `INSERT INTO activity_counts_v1 VALUES(?,?,?,?,?,?,?,?,1,?)
 ON CONFLICT DO UPDATE SET n=n+1,lastAt=max(lastAt,excluded.lastAt)`,
  ).run(
    Math.floor(at / minute),
    sandbox,
    client,
    mode,
    operation,
    outcome,
    Number(!!e.condition),
    latencyBounds.find((v) => e.ms <= v) ?? Math.max(e.ms, 3600000),
    at,
  );
}
type Row = {
  minute: number;
  sandbox: string;
  client: string;
  mode: Mode;
  operation: Operation;
  outcome: string;
  simulated: number;
  latency: number;
  n: number;
  lastAt: number;
};
const success = (r: Row) => r.outcome === "success" || r.outcome === "empty";
const error = (r: Row) =>
  !r.simulated && ["client", "server", "upstream"].includes(r.outcome);
function accumulator() {
  const apps = new Set<string>(),
    sandboxes = new Set<string>(),
    histogram = new Map<number, number>();
  const counts = {
    requests: 0,
    retrievals: 0,
    errors: 0,
    simulated: 0,
    clientErrors: 0,
    serverErrors: 0,
    upstreamErrors: 0,
    unattributed: 0,
    empty: 0,
  };
  return {
    add(r: Row) {
      counts.requests += r.n;
      if (r.client) apps.add(r.client);
      else counts.unattributed += r.n;
      sandboxes.add(r.sandbox);
      if (r.operation === "retrieval" && success(r)) counts.retrievals += r.n;
      if (r.outcome === "empty") counts.empty += r.n;
      if (r.simulated) counts.simulated += r.n;
      if (error(r)) {
        counts.errors += r.n;
        if (r.outcome === "client") counts.clientErrors += r.n;
        else if (r.outcome === "server") counts.serverErrors += r.n;
        else counts.upstreamErrors += r.n;
      }
      histogram.set(r.latency, (histogram.get(r.latency) || 0) + r.n);
    },
    finish() {
      let p95: number | null = null,
        cumulative = 0;
      for (const [ms, count] of [...histogram].sort((a, b) => a[0] - b[0])) {
        cumulative += count;
        if (cumulative >= counts.requests * 0.95) {
          p95 = ms;
          break;
        }
      }
      return {
        ...counts,
        activeApps: apps.size,
        activeSandboxes: sandboxes.size,
        p95,
      };
    },
  };
}
type App = {
  sandbox: string;
  client: string;
  name: string;
  mode: Mode;
  lastAt: string;
  lastSuccess: Operation | null;
  requests: number;
  errors: number;
};
type Stage = {
  mode: Mode;
  operation: Operation;
  requests: number;
  success: number;
  empty: number;
};
type Entry = Detail &
  Pick<App, "sandbox" | "client" | "name" | "mode"> & {
    operation: Operation;
    success: boolean;
    empty: boolean;
    upstream: boolean;
  };
export function snapshot(
  db: Database,
  origin: string,
  minutes: number,
  params: URLSearchParams,
  now = Date.now(),
) {
  const focusSandbox = params.get("focusSandbox");
  const focusClient = focusSandbox ? params.get("focusClient") : null;
  const start = Math.floor(now / minute) - minutes + 1,
    bucketMinutes = minutes <= 60 ? 1 : minutes <= 2880 ? 60 : 1440;
  const bucketIndex = (m: number) => Math.floor(m / bucketMinutes);
  const series = Array.from(
    { length: bucketIndex(start + minutes - 1) - bucketIndex(start) + 1 },
    accumulator,
  );
  const totals = accumulator(),
    stages = new Map<string, Stage>(),
    apps = new Map<string, App>(),
    latest = new Map<string, number>();
  const coverage = db
    .query("SELECT started FROM activity_coverage_v1 WHERE id=1")
    .get() as { started: number };
  const names = new Map<string, string>();
  for (const row of db
    .query("SELECT base,client,registration FROM developer_clients")
    .iterate() as Iterable<{
    base: string;
    client: string;
    registration: string;
  }>) {
    if (!row.base.startsWith(origin + "/s/")) continue;
    const label = JSON.parse(row.registration).client_name;
    if (
      typeof label === "string" &&
      /^[a-zA-Z][a-zA-Z0-9 .()-]{0,47}$/.test(label) &&
      !/[a-z0-9]{16}|password|bearer|secret|token/i.test(label)
    )
      names.set(alias(row.base, row.client), label);
  }
  for (const r of db
    .query("SELECT * FROM activity_counts_v1 WHERE minute BETWEEN ? AND ?")
    .iterate(start, start + minutes - 1) as Iterable<Row>) {
    if (focusSandbox && r.sandbox !== focusSandbox) continue;
    if (focusClient && r.client !== focusClient) continue;
    totals.add(r);
    series[bucketIndex(r.minute) - bucketIndex(start)].add(r);
    const key = r.mode + "/" + r.operation;
    const stage = stages.get(key) ?? {
      mode: r.mode,
      operation: r.operation,
      requests: 0,
      success: 0,
      empty: 0,
    };
    stage.requests += r.n;
    if (success(r)) stage.success += r.n;
    if (r.outcome === "empty") stage.empty += r.n;
    stages.set(key, stage);
    if (!r.client) continue;
    const name =
      names.get(r.client) ??
      (alias(origin + "/s/" + r.sandbox, "viewer") === r.client
        ? "Reference client"
        : r.client);
    const app: App = apps.get(r.client) ?? {
      sandbox: r.sandbox,
      client: r.client,
      name,
      mode: r.mode,
      lastAt: iso(r.lastAt),
      lastSuccess: null,
      requests: 0,
      errors: 0,
    };
    app.requests += r.n;
    if (error(r)) app.errors += r.n;
    if (success(r) && r.lastAt >= (latest.get(r.client) ?? 0)) {
      latest.set(r.client, r.lastAt);
      app.lastSuccess = r.operation;
    }
    if (iso(r.lastAt) > app.lastAt) app.lastAt = iso(r.lastAt);
    apps.set(r.client, app);
  }
  const events: Entry[] = [];
  let retained = 0;
  const finished = totals.finish();
  const buckets = series.map((b, i) => ({
    at: iso((bucketIndex(start) + i) * bucketMinutes * minute),
    ...b.finish(),
  }));
  const bucket = params.get("bucket");
  const p95 = bucket ? buckets.find((b) => b.at === bucket)?.p95 : finished.p95;
  const metric = params.get("metric");
  const sandboxes = new Set<string>(),
    conditions = new Set<string>(),
    statuses = new Set<number>();
  const terms = (params.get("q") || "")
    .trim()
    .toLowerCase()
    .slice(0, 240)
    .split(/\s+/)
    .filter(Boolean);
  const filters = [
    "sandbox",
    "client",
    "mode",
    "operation",
    "status",
    "condition",
    "requestId",
    "grantId",
  ] as const;
  for (const row of db
    .query(
      "SELECT base,client,event FROM developer_events WHERE at BETWEEN ? AND ? ORDER BY id DESC",
    )
    .iterate(Math.max(start * minute, coverage.started), now) as Iterable<{
    base: string;
    client: string;
    event: string;
  }>) {
    if (!row.base.startsWith(origin + "/s/")) continue;
    const sandbox = row.base.slice(origin.length + 3);
    if (focusSandbox && sandbox !== focusSandbox) continue;
    const client = alias(row.base, row.client);
    if (focusClient && client !== focusClient) continue;
    // Owner consoles show the newest 100 rows, then filter within that set.
    if (focusSandbox && retained++ >= 100) break;
    const e: Detail = JSON.parse(row.event);
    sandboxes.add(sandbox);
    if (e.condition) conditions.add(e.condition);
    statuses.add(e.status);
    if (events.length === 500) continue;
    const app = apps.get(client);
    const entry: Entry = {
      ...e,
      sandbox,
      client,
      name: app?.name ?? client,
      mode: app?.mode ?? "unknown",
      ...describe(e),
    };
    if (
      bucket &&
      bucket !==
        iso(bucketIndex(Date.parse(e.at) / minute) * bucketMinutes * minute)
    )
      continue;
    if (metric === "activeApps" && !client) continue;
    if (metric === "unattributed" && client) continue;
    if (metric === "errors" && (e.status < 400 || e.condition)) continue;
    if (
      metric === "retrievals" &&
      !(entry.operation === "retrieval" && entry.success)
    )
      continue;
    if (
      metric === "p95" &&
      (latencyBounds.find((v) => e.ms <= v) ?? e.ms) < (p95 ?? 0)
    )
      continue;
    if (metric === "simulated" && !e.condition) continue;
    if (metric === "empty" && !entry.empty) continue;
    if (metric === "upstreamErrors" && !entry.upstream) continue;
    if (
      filters.some(
        (k) => params.has(k) && params.get(k) !== String(entry[k] ?? ""),
      )
    )
      continue;
    if (terms.length) {
      const fields = [
        entry.requestId,
        entry.grantId,
        entry.name,
        entry.sandbox,
        entry.client,
        entry.mode,
        entry.operation,
        entry.status,
        entry.method,
        entry.path,
        entry.note,
        entry.condition,
        ...entry.checks,
      ]
        .join(" ")
        .toLowerCase();
      if (!terms.every((term) => fields.includes(term))) continue;
    }
    events.push(entry);
  }
  return {
    history: focusSandbox
      ? []
      : (db
          .query("SELECT * FROM activity_daily_v1 ORDER BY day DESC")
          .all() as Day[]),
    asOf: iso(now),
    coverageStart: iso(coverage.started),
    from: iso(start * minute),
    minutes,
    bucketMinutes,
    totals: finished,
    buckets,
    facets: {
      sandboxes: [...sandboxes].sort(),
      conditions: [...conditions].sort(),
      statuses: [...statuses].sort((a, b) => a - b),
    },
    stages: [...stages.values()],
    apps: [...apps.values()].sort((a, b) => b.lastAt.localeCompare(a.lastAt)),
    events,
  };
}
export type Activity = ReturnType<typeof snapshot>;
