import { useEffect, useState } from "react";
import type { Activity } from "../src/metrics";
import { ActivityDialog, LiveActivity, ActivityRow } from "./developer";

const metrics = {
  requests: "Requests",
  activeApps: "Active apps",
  activeSandboxes: "Sandboxes",
  retrievals: "Retrievals",
  errors: "Errors",
  p95: "p95 latency",
  simulated: "Simulated",
  unattributed: "Unattributed",
  empty: "Empty searches",
  upstreamErrors: "Upstream errors",
};
type Metric = keyof typeof metrics;
const modes = {
  public: "Public",
  confidential: "Signed",
  backend: "Backend Services",
  unknown: "Unattributed",
};
const steps = {
  discovery: "Discovery",
  authorization: "Authorization",
  token: "Token",
  search: "Study search",
  retrieval: "Retrieval",
  clinical: "Clinical",
  registration: "Registration",
  other: "Other",
};
const utc = (v: string) => v.slice(5, 16).replace("T", " ");
const print = (v: number | null, key: Metric) =>
  v === null ? "—" : v.toLocaleString() + (key === "p95" ? " ms" : "");
type Filters = Record<string, string>;
function Trends({
  data,
  metric,
  bucket,
  choose,
}: {
  data: Activity;
  metric: Metric;
  bucket?: string;
  choose: (key: Metric, bucket?: string) => void;
}) {
  const [expanded, expand] = useState(!sandbox);
  const series = data.buckets;
  const keys: Metric[] = sandbox
    ? [
        "requests",
        client ? "empty" : "activeApps",
        "retrievals",
        "errors",
        "p95",
        "simulated",
      ]
    : [
        "requests",
        "activeApps",
        "activeSandboxes",
        "retrievals",
        "errors",
        "p95",
      ];
  const peak = Math.max(...series.map((b) => b[metric] ?? 0), 0);
  const [focus, point] = useState("");
  const selected = series.find((b) => b.at === (focus || bucket));
  return (
    <>
      <div className="readouts">
        {keys.map((key) => (
          <button
            key={key}
            aria-pressed={metric === key}
            onClick={() => choose(key)}
          >
            {metrics[key]}
            <b>{print(data.totals[key], key)}</b>
          </button>
        ))}
      </div>
      <button
        className="toggle-chart"
        aria-expanded={expanded}
        onClick={() => expand(!expanded)}
      >
        {expanded ? "▾ Hide" : "▸ Show"} {metrics[metric].toLowerCase()} chart
      </button>
      {expanded && (
        <>
          <div className="scale">
            <strong>
              {metrics[metric]} per{" "}
              {data.bucketMinutes === 1
                ? "minute"
                : data.bucketMinutes === 60
                  ? "hour"
                  : "day"}
            </strong>
            <span>
              {selected
                ? utc(selected.at) + " UTC · " + print(selected[metric], metric)
                : "Peak " + print(peak, metric)}
            </span>
          </div>
          <div className="bars">
            {series.map((b) => {
              const label =
                utc(b.at) +
                " UTC · " +
                metrics[metric] +
                " " +
                print(b[metric], metric);
              return (
                <button
                  key={b.at}
                  tabIndex={
                    b.at === (bucket || series[series.length - 1].at) ? 0 : -1
                  }
                  onKeyDown={(e) => {
                    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                      e.preventDefault();
                      const next =
                        e.key === "ArrowRight"
                          ? e.currentTarget.nextElementSibling
                          : e.currentTarget.previousElementSibling;
                      if (next instanceof HTMLElement) next.focus();
                    }
                  }}
                  aria-label={label}
                  aria-pressed={bucket === b.at}
                  onMouseEnter={() => point(b.at)}
                  onMouseLeave={() => point("")}
                  onFocus={() => point(b.at)}
                  onBlur={() => point("")}
                  onClick={() =>
                    choose(metric, bucket === b.at ? undefined : b.at)
                  }
                >
                  <svg
                    viewBox="0 0 10 100"
                    preserveAspectRatio="none"
                    aria-hidden="true"
                  >
                    <rect
                      width="10"
                      height={(100 * (b[metric] ?? 0)) / (peak || 1)}
                      transform="translate(0 100) scale(1 -1)"
                      fill="currentColor"
                    />
                  </svg>
                </button>
              );
            })}
          </div>
          <div className="scale">
            <span>{utc(data.from)}</span>
            <span>{utc(data.asOf)} UTC</span>
          </div>
          <p className="chart-hint">
            {metric === "p95"
              ? "Latency shows the upper bound of the 95th percentile bucket. Requests in that bucket and slower appear below."
              : metric === "activeApps"
                ? "Each registration counts once per sandbox in the selected period."
                : metric === "retrievals"
                  ? "One study can generate several successful DICOM retrieval requests."
                  : metric === "errors"
                    ? "Errors exclude simulations. A denial can be an expected test outcome."
                    : "Select a bar to inspect requests in that interval."}
          </p>
        </>
      )}
    </>
  );
}
function History({ rows }: { rows: Activity["history"] }) {
  const [key, plot] = useState<
    "requests" | "retrievals" | "errors" | "simulated"
  >("requests");
  const [date, hover] = useState("");
  const start = rows.at(-1)?.day;
  if (!start) return null;
  const days = new Map(rows.map((d) => [d.day, d]));
  const first = Date.parse(start);
  const daily = Array.from(
    { length: 1 + Math.floor((Date.parse(rows[0].day) - first) / 86400000) },
    (_, i) => {
      const day = new Date(first + 86400000 * i).toISOString().slice(0, 10);
      return { day, n: days.get(day)?.[key] || 0 };
    },
  );
  const max = Math.max(0, ...daily.map((d) => d.n));
  const total = (field: typeof key) =>
    rows.reduce((sum, d) => sum + d[field], 0).toLocaleString();
  return (
    <details className="history">
      <summary>
        Daily trends · {total("requests")} requests since {start}
      </summary>
      <div className="tools">
        {(["requests", "retrievals", "errors", "simulated"] as const).map(
          (k) => (
            <button key={k} aria-pressed={key === k} onClick={() => plot(k)}>
              {metrics[k]} · {total(k)}
            </button>
          ),
        )}
      </div>
      <div className="scale">
        <strong>{metrics[key]} per day</strong>
        <span>
          {date
            ? date + " · " + (days.get(date)?.[key] || 0).toLocaleString()
            : "Peak " + max.toLocaleString()}
        </span>
      </div>
      <div className="bars">
        {daily.map((d, i) => (
          <button
            key={d.day}
            aria-label={d.day + " · " + d.n + " " + metrics[key]}
            tabIndex={i === daily.length - 1 ? 0 : -1}
            onFocus={() => hover(d.day)}
            onMouseEnter={() => hover(d.day)}
            onClick={() => hover(d.day)}
            onKeyDown={(e) => {
              if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                e.preventDefault();
                const next =
                  e.key === "ArrowLeft"
                    ? e.currentTarget.previousElementSibling
                    : e.currentTarget.nextElementSibling;
                if (next instanceof HTMLElement) next.focus();
              }
            }}
          >
            <svg
              viewBox="0 0 10 100"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              <rect
                width="10"
                height={(d.n * 100) / (max || 1)}
                transform="translate(0 100) scale(1 -1)"
                fill="currentColor"
              />
            </svg>
          </button>
        ))}
      </div>
      <div className="scale">
        <span>{start}</span>
        <span>{rows[0].day} UTC</span>
      </div>
      <p>Only daily totals remain after 14 days.</p>
    </details>
  );
}
type Scope = {
  sandbox: string;
  client?: string;
  grantId?: string;
  name?: string;
};
const pageScope = new URLSearchParams(location.search);
const sandbox = pageScope.get("sandbox") || "";
const client = sandbox ? pageScope.get("client") || "" : "";
const ready = "imaging-activity-ready";
function Timeline({
  scope,
  token,
  close,
}: {
  scope: Scope;
  token: string;
  close: () => void;
}) {
  const params = new URLSearchParams({
    view: "activity",
    sandbox: scope.sandbox,
    grantId: scope.grantId!,
  });
  if (scope.client) params.set("client", scope.client);
  return (
    <ActivityDialog
      title="Grant timeline"
      subtitle={[scope.sandbox, scope.name, scope.grantId]
        .filter(Boolean)
        .join(" · ")}
      close={close}
    >
      <p>Oldest first · Includes steps outside your filters.</p>
      <LiveActivity
        url={"/api/admin/activity?" + params}
        secret={token}
        chronological
      />
    </ActivityDialog>
  );
}
function takeOrganizerKey() {
  const key = new URLSearchParams(location.hash.slice(1)).get("key");
  if (location.hash) history.replaceState(null, "", location.pathname);
  return key?.trim() || "";
}
export function Admin() {
  const [token, signIn] = useState(takeOrganizerKey);
  useEffect(() => {
    const open = () => {
      const key = takeOrganizerKey();
      if (key) {
        show(undefined);
        signIn(key);
        reload((n) => n + 1);
      }
    };
    window.addEventListener("hashchange", open);
    return () => window.removeEventListener("hashchange", open);
  }, []);
  // One handoff to a newly opened tab. Never persist the key or put it in the link.
  useEffect(() => {
    const parent = window.opener;
    if (!parent || token || !sandbox) return;
    const receive = (e: MessageEvent) => {
      if (
        e.origin !== location.origin ||
        e.source !== parent ||
        typeof e.data?.organizerKey !== "string"
      )
        return;
      window.removeEventListener("message", receive);
      window.opener = null;
      signIn(e.data.organizerKey);
    };
    window.addEventListener("message", receive);
    parent.postMessage(ready, location.origin);
    return () => window.removeEventListener("message", receive);
  }, [token]);
  const [minutes, windowSize] = useState(sandbox ? 20160 : 15);
  const [order, sort] = useState<"latest" | "earliest" | "slowest">("latest");
  const [metric, select] = useState<Metric>("requests");
  const [filters, filter] = useState<Filters>({});
  const [data, show] = useState<Activity>();
  const [message, notify] = useState("");
  const [paused, pause] = useState(false);
  const [scope, openScope] = useState<Scope>();
  const [tab, browse] = useState("Requests");
  const [text, search] = useState("");
  const [term, match] = useState("");
  useEffect(() => {
    const id = setTimeout(() => match(text.trim()), 200);
    return () => clearTimeout(id);
  }, [text]);
  const [limit, more] = useState(30);
  const [advanced, showFilters] = useState(false);
  const [refresh, reload] = useState(0);
  const params = new URLSearchParams({ minutes: String(minutes) });
  if (sandbox) params.set("focusSandbox", sandbox);
  if (client) params.set("focusClient", client);
  if (metric !== "requests" && metric !== "activeSandboxes")
    params.set("metric", metric);
  for (const [k, v] of Object.entries(filters)) if (v) params.set(k, v);
  if (term && tab === "Requests") params.set("q", term);
  const query = params.toString();
  useEffect(() => more(30), [query, tab]);
  const [loaded, mark] = useState("");
  function drill(target: Scope) {
    const url = new URL("/admin", location.origin);
    url.searchParams.set("sandbox", target.sandbox);
    if (target.client) url.searchParams.set("client", target.client);
    const child = window.open(url.href, "_blank");
    if (!child) {
      notify("Allow new tabs to open activity.");
      return;
    }
    const clear = () => {
      window.removeEventListener("message", handoff);
      clearTimeout(timer);
    };
    const handoff = (e: MessageEvent) => {
      if (
        e.origin !== location.origin ||
        e.source !== child ||
        e.data !== ready
      )
        return;
      clear();
      if (!child.closed && child.location.href === url.href)
        child.postMessage({ organizerKey: token }, location.origin);
    };
    const timer = setTimeout(clear, 15000);
    window.addEventListener("message", handoff);
  }
  function logout() {
    signIn("");
    show(undefined);
    filter({});
    select("requests");
    mark("");
    notify("");
    pause(false);
    openScope(undefined);
    search("");
    browse("Requests");
  }
  useEffect(() => {
    if (!token) return;
    const ctrl = new AbortController();
    let timer: number;
    async function poll(live = false) {
      try {
        const response = await fetch("/api/admin/activity?" + query, {
          headers: { Authorization: "Bearer " + token },
          cache: "no-store",
          redirect: "error",
          signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(12000)]),
        });
        if (ctrl.signal.aborted) return;
        if ([401, 403, 404].includes(response.status)) {
          logout();
          notify("Organizer access is unavailable. Check your key.");
          return;
        }
        if (!response.ok) throw Error();
        const next: Activity = await response.json();
        if (ctrl.signal.aborted) return;
        if (
          !live ||
          !document.querySelector(
            ".explorer .trace[open],.activity-modal[open]",
          )
        ) {
          show(next);
          mark(query);
        }
        notify("");
      } catch {
        if (!ctrl.signal.aborted)
          notify(
            paused ? "Couldn’t refresh." : "Connection interrupted. Retrying…",
          );
      }
      if (!paused && !ctrl.signal.aborted)
        timer = window.setTimeout(() => poll(true), 5000);
    }
    void poll();
    return () => {
      ctrl.abort();
      clearTimeout(timer);
    };
  }, [token, query, paused, refresh]);
  function choose(key: Metric, bucket = "") {
    select(key);
    browse(
      bucket || sandbox
        ? "Requests"
        : key === "activeApps"
          ? "Apps"
          : key === "activeSandboxes"
            ? "Sandboxes"
            : "Requests",
    );
    filter((prev) => ({ ...prev, bucket }));
  }
  function reset() {
    filter({});
    search("");
    match("");
    select("requests");
    sort("latest");
    more(30);
  }
  function inspect(next: Filters) {
    reset();
    browse("Requests");
    filter(next);
  }
  const title = client
    ? data?.apps.find((a) => a.client === client)?.name || client
    : sandbox || "Sandbox activity";
  useEffect(() => {
    document.title = title + " · SMART Imaging";
  }, [title]);
  const status = message && <p role="alert">{message}</p>;
  if (!token)
    return (
      <form
        className="organizer"
        method="post"
        onSubmit={(e) => {
          e.preventDefault();
          signIn(String(new FormData(e.currentTarget).get("access")).trim());
          notify("");
        }}
      >
        <h1>Sandbox activity</h1>
        <p>
          Read-only access for organizers. Closing or refreshing this tab signs
          you out.
        </p>
        <label>
          Organizer key
          <input name="access" required type="password" autoComplete="off" />
        </label>
        <button className="primary">View activity</button>
        {status}
      </form>
    );
  if (!data)
    return (
      <div>
        {status || "Loading activity…"}{" "}
        <button onClick={logout}>Sign out</button>
      </div>
    );
  const t = data.totals;
  const options = (
    key: string,
    label: string,
    items: Record<string, string>,
  ) => (
    <label>
      {label}
      <select
        value={filters[key] || ""}
        onChange={(e) =>
          filter({
            ...filters,
            [key]: e.target.value,
            ...(key === "sandbox" ? { client: "" } : {}),
          })
        }
      >
        <option value="">All</option>
        {Object.entries(items).map(([v, l]) => (
          <option value={v} key={v}>
            {l}
          </option>
        ))}
      </select>
    </label>
  );
  const list = (values: (string | number)[]) =>
    Object.fromEntries(values.map((v) => [v, String(v)]));
  const events = loaded === query ? [...data.events] : [];
  if (order === "earliest") events.reverse();
  if (order === "slowest") events.sort((a, b) => b.ms - a.ms);
  const current = data.apps.find((a) => a.client === client);
  const names = term.toLowerCase().split(/\s+/);
  const apps = data.apps.filter((a) =>
    names.every((word) =>
      [a.name, a.sandbox, a.client, modes[a.mode]]
        .join(" ")
        .toLowerCase()
        .includes(word),
    ),
  );
  const sandboxes = [
    ...new Set([...data.facets.sandboxes, ...data.apps.map((a) => a.sandbox)]),
  ].sort();
  const visibleBoxes = sandboxes.filter(
    (s) =>
      s.toLowerCase().includes(term.toLowerCase()) ||
      apps.some((a) => a.sandbox === s),
  );
  return (
    <div className={"organizer" + (sandbox ? " scoped" : "")}>
      <div className="tools admin-title">
        <div>
          <small>
            {client
              ? "App activity"
              : sandbox
                ? "Sandbox activity"
                : "Organizer"}{" "}
            · Read only
          </small>
          <h1>{title}</h1>
        </div>
        {client && (
          <button onClick={() => drill({ sandbox })}>{sandbox} ↗</button>
        )}
        {current && (
          <span>
            {modes[current.mode]} · {current.client.slice(0, 6)}
          </span>
        )}
        <button onClick={() => pause(!paused)}>
          {paused ? "Resume" : "Pause"}
        </button>
        <button onClick={() => reload(refresh + 1)}>Refresh</button>
        <button onClick={logout}>Sign out</button>
      </div>
      {status}
      <div className="tools">
        {[15, 60, 1440, 2880, 20160].map((n) => (
          <button
            key={n}
            aria-pressed={minutes === n}
            onClick={() => {
              if (n !== minutes) {
                windowSize(n);
                filter((prev) => ({ ...prev, bucket: "" }));
              }
            }}
          >
            {n === 15 ? "15 min" : n === 20160 ? "14 days" : n / 60 + " h"}
          </button>
        ))}
        <small>
          {paused ? "Paused" : "Updated"} {data.asOf.slice(11, 19)} UTC ·
          Counting since {utc(data.coverageStart)} UTC
        </small>
      </div>
      <Trends {...{ data, metric, choose }} bucket={filters.bucket} />
      <div className="tools minor-metrics">
        {(["simulated", "empty", "unattributed", "upstreamErrors"] as const)
          .filter(
            (k) =>
              !sandbox ||
              (k !== "simulated" && (!client || k === "upstreamErrors")),
          )
          .map((k) => (
            <button
              key={k}
              aria-pressed={metric === k}
              onClick={() => choose(k)}
            >
              {metrics[k]} · {t[k]}
            </button>
          ))}
        <small>
          Other errors · {t.clientErrors} 4xx · {t.serverErrors} 5xx
        </small>
      </div>
      {!sandbox && <History rows={data.history} />}
      <details className="stages">
        <summary>Successful requests by access method</summary>
        <p>
          Successful requests observed here. Apps may cache discovery or call
          external services directly.
        </p>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Access</th>
                {Object.values(steps)
                  .slice(0, 5)
                  .map((l) => (
                    <th key={l}>{l}</th>
                  ))}
              </tr>
            </thead>
            <tbody>
              {Object.entries(modes).map(([key, label]) => (
                <tr key={key}>
                  <th>{label}</th>
                  {Object.keys(steps)
                    .slice(0, 5)
                    .map((op) => {
                      const stage = data.stages.find(
                        (s) => s.mode === key && s.operation === op,
                      );
                      return (
                        <td key={op}>
                          {op === "authorization" && key === "backend" ? (
                            "—"
                          ) : (
                            <button
                              disabled={!stage}
                              onClick={() =>
                                inspect({ mode: key, operation: op })
                              }
                            >
                              {stage?.success || 0}
                              {stage?.empty
                                ? " (" + stage.empty + " empty)"
                                : ""}
                            </button>
                          )}
                        </td>
                      );
                    })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
      <section className="explorer">
        {!sandbox ? (
          <div className="tools browse">
            {["Requests", "Sandboxes", "Apps"].map((k) => (
              <button
                key={k}
                aria-pressed={tab === k}
                onClick={() => {
                  if (tab === k) return;
                  search("");
                  match("");
                  browse(k);
                }}
              >
                {k}
                {k === "Apps"
                  ? " · " + data.apps.length
                  : k === "Sandboxes"
                    ? " · " + sandboxes.length
                    : ""}
              </button>
            ))}
          </div>
        ) : (
          <div className="scope-note">
            <strong>Request activity</strong> · Latest 100 requests visible to
            the {client ? "app developer" : "sandbox operator"} in this period.
            Charts count all requests in scope.
          </div>
        )}
        <div className="tools lookup">
          <input
            type="search"
            aria-label="Search activity"
            placeholder={
              tab === "Requests"
                ? "Request or grant ID, app, sandbox, status, path…"
                : "Search by sandbox or app"
            }
            value={text}
            onChange={(e) => search(e.target.value)}
          />
          {minutes !== 20160 && (
            <button
              onClick={() => {
                windowSize(20160);
                filter((prev) => ({ ...prev, bucket: "" }));
              }}
            >
              Search 14 days
            </button>
          )}
          {tab === "Requests" && (
            <button
              className="show-filters"
              aria-expanded={advanced}
              onClick={() => showFilters(!advanced)}
            >
              {advanced ? "Hide filters" : "Filters & sort"}
            </button>
          )}
          <button onClick={reset}>Clear filters</button>
        </div>
        {tab === "Sandboxes" ? (
          <div className="roster">
            {visibleBoxes.map((s) => {
              const group = data.apps.filter((a) => a.sandbox === s);
              return (
                <button key={s} onClick={() => drill({ sandbox: s })}>
                  <strong>{s} ↗</strong>
                  <span>
                    {group.length} active {group.length === 1 ? "app" : "apps"}
                  </span>
                  <span>
                    {group
                      .slice(0, 3)
                      .map((a) => a.name)
                      .join(", ")}
                    {group.length > 3 ? " +" + (group.length - 3) : ""}
                  </span>
                </button>
              );
            })}
            {!visibleBoxes.length && <p>No matching sandboxes.</p>}
          </div>
        ) : tab === "Apps" ? (
          <div className="roster">
            {apps.map((a) => (
              <button
                key={a.client}
                onClick={() =>
                  drill({
                    sandbox: a.sandbox,
                    client: a.client,
                    name: a.name,
                  })
                }
              >
                <strong>{a.name} ↗</strong>
                <span>
                  {a.sandbox} · {modes[a.mode]} · {a.client.slice(0, 6)}
                </span>
                <span>
                  {a.requests} requests · {a.errors} errors
                </span>
                <span>Last seen {utc(a.lastAt)} UTC</span>
                {a.lastSuccess && (
                  <span>Last success · {steps[a.lastSuccess]}</span>
                )}
              </button>
            ))}
            {!apps.length && <p>No matching apps.</p>}
          </div>
        ) : (
          <>
            <div className={"facets" + (advanced ? " expanded" : "")}>
              {!sandbox &&
                options("sandbox", "Sandbox", list(data.facets.sandboxes))}
              {!client &&
                options(
                  "client",
                  "Registration",
                  Object.fromEntries(
                    data.apps
                      .filter(
                        (a) =>
                          !filters.sandbox || a.sandbox === filters.sandbox,
                      )
                      .map((a) => [
                        a.client,
                        a.name + " · " + a.client.slice(0, 6),
                      ]),
                  ),
                )}
              {!client && options("mode", "Access", modes)}
              {options("operation", "Operation", steps)}
              {options("status", "HTTP status", list(data.facets.statuses))}
              {options("condition", "Simulation", list(data.facets.conditions))}
              <label>
                Sort by
                <select
                  value={order}
                  onChange={(e) => sort(e.target.value as typeof order)}
                >
                  <option value="latest">Newest first</option>
                  <option value="earliest">Oldest first</option>
                  <option value="slowest">Slowest first</option>
                </select>
              </label>
            </div>
            <div className="tools query-summary">
              {metric !== "requests" && (
                <button onClick={() => select("requests")}>
                  {metrics[metric]} ×
                </button>
              )}
              {filters.bucket && (
                <button onClick={() => filter({ ...filters, bucket: "" })}>
                  {utc(filters.bucket)} UTC ×
                </button>
              )}
              <span role="status">
                {loaded !== query
                  ? "Updating…"
                  : events.length === 500
                    ? "Latest 500 matches"
                    : events.length + " matching requests"}
              </span>
            </div>
            {loaded === query && !events.length && (
              <p>
                No matching retained requests. Each registration keeps up to 100
                requests for 14 days.
              </p>
            )}
            {!!events.length && (
              <div className="trace-head trace-grid" aria-hidden="true">
                {[
                  "Time · local",
                  "Status",
                  "Method",
                  "Operation",
                  sandbox ? "Grant" : "Sandbox",
                  client ? "Path" : "App",
                  client ? "Request" : "Access",
                  "Result",
                  "Duration",
                ].map((label) => (
                  <span key={label}>{label}</span>
                ))}
              </div>
            )}
            {events.slice(0, limit).map((e) => {
              const app = {
                sandbox: e.sandbox,
                client: e.client,
                name: e.name,
              };
              return (
                <ActivityRow
                  key={e.requestId}
                  row={{
                    ...e,
                    client: e.name || "Unattributed",
                    mode: modes[e.mode],
                  }}
                  layout={client ? "app" : sandbox ? "sandbox" : "all"}
                  prefix={e.sandbox}
                  actions={
                    <div className="tools trace-actions">
                      {e.grantId && (
                        <button
                          onClick={() =>
                            openScope({ ...app, grantId: e.grantId })
                          }
                        >
                          Grant timeline
                        </button>
                      )}
                      {e.client && !client && (
                        <button onClick={() => drill(app)}>
                          App activity ↗
                        </button>
                      )}
                      {(!sandbox || client) && (
                        <button onClick={() => drill({ sandbox: e.sandbox })}>
                          Sandbox activity ↗
                        </button>
                      )}
                    </div>
                  }
                />
              );
            })}
            {events.length > limit && (
              <button onClick={() => more(limit + 30)}>
                Show more requests
              </button>
            )}
          </>
        )}
      </section>

      {scope && (
        <Timeline
          scope={scope}
          token={token}
          close={() => openScope(undefined)}
        />
      )}
    </div>
  );
}
