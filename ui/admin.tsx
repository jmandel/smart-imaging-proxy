import { useEffect, useState } from "react";
import type { Activity } from "../src/metrics";
import { ActivityRow } from "./developer";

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
  const series = data.buckets;
  const peak = Math.max(...series.map((b) => b[metric] ?? 0), 0);
  const [focus, point] = useState("");
  const selected = series.find((b) => b.at === (focus || bucket));
  return (
    <>
      <div className="readouts">
        {(Object.keys(metrics) as Metric[]).slice(0, 6).map((key) => (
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
              onClick={() => choose(metric, bucket === b.at ? undefined : b.at)}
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
      <p>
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
  );
}
function History({ rows }: { rows: Activity["history"] }) {
  const sum = rows.reduce(
    (a, d) => ({
      requests: a.requests + d.requests,
      retrievals: a.retrievals + d.retrievals,
      errors: a.errors + d.errors,
      simulated: a.simulated + d.simulated,
    }),
    { requests: 0, retrievals: 0, errors: 0, simulated: 0 },
  );
  const cells = (row: typeof sum) => (
    <>
      {[row.requests, row.retrievals, row.errors, row.simulated].map((v, i) => (
        <td key={i}>{v.toLocaleString()}</td>
      ))}
    </>
  );
  return (
    <details className="history">
      <summary>
        All time · {sum.requests.toLocaleString()} requests ·{" "}
        {sum.retrievals.toLocaleString()} successful retrievals
      </summary>
      <p>
        Daily totals since counting began. Only anonymous totals remain after 14
        days. Days with no requests are omitted.
      </p>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              {[
                "Date · UTC",
                "Requests",
                "Retrievals",
                "Errors",
                "Simulated",
              ].map((k) => (
                <th key={k}>{k}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr>
              <th>All time</th>
              {cells(sum)}
            </tr>
            {rows.map((d) => (
              <tr key={d.day}>
                <th>{d.day}</th>
                {cells(d)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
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
  const [minutes, windowSize] = useState(15);
  const [metric, select] = useState<Metric>("requests");
  const [filters, filter] = useState<Filters>({});
  const [data, show] = useState<Activity>();
  const [message, notify] = useState("");
  const [paused, pause] = useState(false);
  const [present, presentMode] = useState(false);
  const [refresh, reload] = useState(0);
  const params = new URLSearchParams({ minutes: String(minutes) });
  if (metric !== "requests" && metric !== "activeSandboxes")
    params.set("metric", metric);
  for (const [k, v] of Object.entries(filters)) if (v) params.set(k, v);
  const query = params.toString();
  const [loaded, mark] = useState("");
  function logout() {
    signIn("");
    show(undefined);
    filter({});
    select("requests");
    mark("");
    notify("");
    pause(false);
    presentMode(false);
  }
  useEffect(() => {
    if (!token) return;
    const ctrl = new AbortController();
    let timer: number;
    async function poll() {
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
        show(next);
        mark(query);
        notify("");
      } catch {
        if (!ctrl.signal.aborted)
          notify(
            paused ? "Couldn’t refresh." : "Connection interrupted. Retrying…",
          );
      }
      if (!paused && !ctrl.signal.aborted)
        timer = window.setTimeout(poll, 5000);
    }
    void poll();
    return () => {
      ctrl.abort();
      clearTimeout(timer);
    };
  }, [token, query, paused, refresh]);
  function choose(key: Metric, bucket = "") {
    select(key);
    filter({ bucket });
  }
  function inspect(next: Filters) {
    select("requests");
    filter(next);
    document.querySelector<HTMLElement>("#requests")?.focus();
  }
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
  const events = loaded === query ? data.events : [];
  const counts = new Map<string, number>();
  for (const e of events)
    if (e.grantId) counts.set(e.grantId, 1 + (counts.get(e.grantId) || 0));
  return (
    <div className="organizer">
      <div className="tools">
        <b>Organizer · Read only</b>
        <button onClick={() => pause(!paused)}>
          {paused ? "Resume" : "Pause"}
        </button>
        <button onClick={() => reload(refresh + 1)}>Refresh</button>
        <button
          aria-pressed={present}
          onClick={() => {
            presentMode(!present);
            filter({});
          }}
        >
          {present ? "Exit presentation" : "Present totals"}
        </button>
        <button onClick={logout}>Sign out</button>
      </div>
      <h1>Sandbox activity</h1>
      {present && (
        <p>Presentation mode hides registrations and individual requests.</p>
      )}
      {status}
      <div className="tools">
        {[15, 60, 1440, 2880, 20160].map((n) => (
          <button
            key={n}
            aria-pressed={minutes === n}
            onClick={() => {
              if (n !== minutes) {
                windowSize(n);
                filter({});
                show(undefined);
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
      <div className="tools">
        {(
          ["simulated", "empty", "unattributed", "upstreamErrors"] as const
        ).map((k) => (
          <button key={k} aria-pressed={metric === k} onClick={() => choose(k)}>
            {metrics[k]} · {t[k]}
          </button>
        ))}
        <small>
          Other errors · {t.clientErrors} 4xx · {t.serverErrors} 5xx
        </small>
      </div>
      <History rows={data.history} />
      <h2>Where apps get to</h2>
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
                            disabled={!stage || present}
                            onClick={() =>
                              inspect({ mode: key, operation: op })
                            }
                          >
                            {stage?.success || 0}
                            {stage?.empty ? " (" + stage.empty + " empty)" : ""}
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
      {!present && (
        <>
          <details className="apps">
            <summary>Registrations seen ({data.apps.length})</summary>
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    {[
                      "Registration",
                      "Sandbox",
                      "Access",
                      "Last seen · UTC",
                      "Last success",
                      "Errors",
                    ].map((l) => (
                      <th key={l}>{l}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.apps.map((a) => (
                    <tr key={a.client}>
                      <td>
                        <button
                          onClick={() =>
                            inspect({ client: a.client, sandbox: a.sandbox })
                          }
                        >
                          {a.name} · {a.client.slice(0, 6)}
                        </button>
                      </td>
                      <td>
                        <button onClick={() => inspect({ sandbox: a.sandbox })}>
                          {a.sandbox}
                        </button>
                      </td>
                      <td>{modes[a.mode]}</td>
                      <td>{utc(a.lastAt)}</td>
                      <td>{a.lastSuccess ? steps[a.lastSuccess] : "—"}</td>
                      <td>{a.errors}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
          <h2 id="requests" tabIndex={-1}>
            Recent requests
          </h2>
          <div className="tools">
            <strong>
              {metrics[metric]}{" "}
              {filters.bucket && "· " + utc(filters.bucket) + " UTC"}{" "}
              {filters.grantId && "· Same grant"}
            </strong>
            <button onClick={() => choose("requests")}>Clear filters</button>
          </div>
          <div className="facets">
            {options("sandbox", "Sandbox", list(data.facets.sandboxes))}
            {options(
              "client",
              "Registration",
              Object.fromEntries(
                data.apps
                  .filter(
                    (a) => !filters.sandbox || a.sandbox === filters.sandbox,
                  )
                  .map((a) => [
                    a.client,
                    a.name + " · " + a.client.slice(0, 6),
                  ]),
              ),
            )}
            {options("mode", "Access", modes)}
            {options("operation", "Operation", steps)}
            {options("status", "HTTP status", list(data.facets.statuses))}
            {options("condition", "Simulation", list(data.facets.conditions))}
            <label>
              Request ID
              <input
                type="search"
                value={filters.requestId || ""}
                placeholder="Exact ID"
                onChange={(e) =>
                  filter({ ...filters, requestId: e.target.value.trim() })
                }
              />
            </label>
          </div>
          <p>
            Up to 500 matching requests from retained activity. Cleared and
            expired details drop out of this list. Counts above stay intact.
          </p>
          {loaded !== query
            ? "Updating…"
            : !events.length
              ? "No matching requests."
              : events.map((e) => (
                  <ActivityRow
                    key={e.requestId}
                    row={{
                      ...e,
                      client: e.name || "Unattributed",
                      mode: modes[e.mode],
                    }}
                    prefix={
                      <span>
                        {e.sandbox} · {e.name || "Unattributed"}
                        {e.client ? " · " + modes[e.mode] : ""} /{" "}
                      </span>
                    }
                    related={
                      e.grantId && !filters.grantId
                        ? counts.get(e.grantId)! - 1
                        : 0
                    }
                    onRelated={() => inspect({ grantId: e.grantId! })}
                  />
                ))}
        </>
      )}
    </div>
  );
}
