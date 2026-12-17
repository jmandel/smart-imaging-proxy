import { appReport, exercises, type Exercise } from "../src/checks";
import { CheckReport } from "./check-report";
import { save, savedClient } from "./saved";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
export async function request(
  url: string,
  method = "GET",
  body?: unknown,
  key?: string | null,
) {
  const res = await fetch(url, {
    method,
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(key ? { Authorization: "Bearer " + key } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    redirect: "error",
  });
  const value = res.status === 204 ? {} : await res.json();
  if (res.status === 401 && url.endsWith("/diagnostics"))
    throw Error(
      "This private link has expired or is invalid. Open the latest link for this app, or register again to get a new client ID and link.",
    );
  if (!res.ok)
    throw Error(value.error_description || value.error || "HTTP " + res.status);
  return value;
}
export function Copy({ value }: { value: string }) {
  const [label, set] = useState("Copy");
  return (
    <div className="copy">
      <code>{value}</code>
      <button
        aria-live="polite"
        type="button"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
            set("Copied");
          } catch {
            set("Copy manually");
          }
          setTimeout(() => set("Copy"), 2000);
        }}
      >
        {label}
      </button>
    </div>
  );
}
export type EventRow = {
  client?: string;
  mode?: string;
  operation?: string;
  at: string;
  requestId: string;
  grantId?: string;
  path: string;
  method: string;
  status: number;
  ms: number;
  condition?: string;
  checks?: string[];
  note?: string;
  reason?: string;
};
const effects: Record<string, Record<string, string>> = {
  authorization: { deny: "Deny authorization" },
  token: { short: "60-second access token", reduced: "Search permission only" },
  search: {
    empty: "No matches",
    page: "One study per page",
    incomplete: "Incomplete search · FHIR warning",
    unlisted: "Omit an instance from the FHIR list",
    "503": "503 · Retry after 3 seconds",
    delay: "Delay 2 seconds",
  },
  retrieval: {
    "503": "503 · Retry after 3 seconds",
    "406": "406 · Unsupported format",
    delay: "Delay 2 seconds",
    partial: "206 · Partial transfer",
    expired: "Expired study context",
  },
};
const labels: Record<string, string> = {
  authorization: "User authorization",
  token: "Token exchange",
  search: "Study search",
  retrieval: "Image retrieval",
};
type Rule = { effect: string; times?: number };
type Rules = Record<string, Rule>;
function next(row: EventRow) {
  if (row.status === 401)
    return "Check the audience and reconnect. After a sandbox restart, start authorization again or request a new backend token.";
  if (row.status === 403)
    return "Check the granted scopes, patient reference and study access.";
  if (row.status === 406)
    return "Request multipart/related with application/dicom.";
  if (row.status === 206)
    return "Check the transfer before using these images.";
  if (row.status === 503) return "Wait for Retry-After before trying again.";
  if (row.status >= 400) return "Check the request against the setup guide.";
}
function operation({ path, operation }: EventRow) {
  if (operation === "discovery") return "Discovery";
  if (operation === "registration" || path === "/register")
    return "App registration";
  if (path.includes("openid-configuration")) return "OpenID discovery";
  if (path.includes("smart-configuration")) return "SMART discovery";
  if (path.includes("/authorize")) return "Authorization";
  if (path.includes("/token")) return "Token exchange";
  if (path.includes("/ImagingStudy"))
    return path.includes("/ImagingStudy/{id}")
      ? "Study details"
      : "Study search";
  if (path.includes("/wado") || path.includes("/studies"))
    return path.endsWith("/metadata") ? "Image metadata" : "Image retrieval";
  return (
    path
      .split("/")
      .filter((part) => part && part !== "{id}")
      .at(-1) || "Request"
  );
}
export function ActivityRow({
  row,
  prefix,
  layout = "all",
  actions,
  related,
  onRelated,
}: {
  row: EventRow;
  prefix?: ReactNode;
  layout?: "app" | "sandbox" | "all";
  actions?: ReactNode;
  related?: number;
  onRelated?: () => void;
}) {
  const [stage, effect] = row.condition?.split(".") ?? [];
  const time = new Date(row.at);
  const result = row.condition
    ? "Simulated · " + (effects[stage]?.[effect] || row.condition)
    : row.reason || row.note;
  const status = (
    <span
      className={
        row.status >= 400 || row.status === 206 || !row.status
          ? "issue"
          : "success"
      }
    >
      {row.status || "Unknown"}
    </span>
  );
  const timestamp = time.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  return (
    <details className={"trace" + (prefix ? " compact-trace" : "")}>
      {prefix ? (
        <summary className="trace-grid">
          <time dateTime={row.at} title={time.toLocaleString()}>
            {timestamp}
          </time>
          {status}
          <code>{row.method}</code>
          <strong>{operation(row)}</strong>
          {layout === "all" ? (
            <span className="trace-site">{prefix}</span>
          ) : (
            <code className="trace-site" title={row.grantId}>
              {row.grantId?.replace(/^gr_/, "").slice(0, 8) || "—"}
            </code>
          )}
          {layout === "app" ? (
            <code className="trace-app" title={row.path}>
              {row.path}
            </code>
          ) : (
            <span className="trace-app" title={row.client}>
              {row.client}
            </span>
          )}
          {layout === "app" ? (
            <code className="trace-mode" title={row.requestId}>
              {row.requestId.replace(/^rq_/, "").slice(0, 8)}
            </code>
          ) : (
            <span className="trace-mode">
              {row.mode === row.client ? "—" : row.mode}
            </span>
          )}
          <span
            className={"trace-result" + (row.condition ? " simulated" : "")}
            title={result}
          >
            {result || "—"}
          </span>
          <span className="trace-ms">{row.ms} ms</span>
        </summary>
      ) : (
        <summary>
          {status} <strong>{operation(row)}</strong>
          {row.condition && <b>{result}</b>}
          <time dateTime={row.at}>
            {timestamp} · {row.ms} ms
            {row.client && " · App " + row.client}
            {row.mode &&
              row.mode !== row.client &&
              " · " + (row.mode === "unknown" ? "Unattributed" : row.mode)}
          </time>
          {(row.reason || row.note) && (
            <span className="trace-note">{row.reason || row.note}</span>
          )}
        </summary>
      )}
      <div className="trace-detail">
        <div>
          <code>
            {row.method} {row.path}
          </code>
          {prefix && (
            <p>
              {prefix} · {row.client}
              {row.mode !== row.client ? " · " + row.mode : ""}
            </p>
          )}
          <div className="trace-id">
            Request ID <Copy value={row.requestId} />
          </div>
          {row.grantId && (
            <div className="trace-id">
              Grant ID <Copy value={row.grantId} />
            </div>
          )}
        </div>
        <div>
          {prefix && result && <strong>{result}</strong>}
          {row.checks?.length ? (
            <ul>
              {row.checks.map((check, i) => (
                <li key={i}>{check}</li>
              ))}
            </ul>
          ) : (
            <p>No checks recorded.</p>
          )}
          {next(row) && <p>{next(row)}</p>}
          {actions}
        </div>
      </div>
      {!!related && onRelated && (
        <button type="button" onClick={onRelated}>
          Grant timeline ({related + 1} requests)
        </button>
      )}
    </details>
  );
}

export function ActivityDialog({
  title,
  subtitle,
  close,
  children,
}: {
  title: string;
  subtitle: string;
  close: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="activity-modal"
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        e.currentTarget.close();
        close();
      }}
    >
      <div className="modal-title">
        <div>
          <h3>{title}</h3>
          <span>{subtitle}</span>
        </div>
        <button
          type="button"
          onClick={() => {
            dialog.current?.close();
            close();
          }}
        >
          Close
        </button>
      </div>
      {children}
    </dialog>
  );
}
const activityLink =
  new URLSearchParams(location.search).get("activity") === "1";
// Read this before app.tsx removes the private fragment from the address bar.
const linkedRequest = activityLink
  ? new URLSearchParams(location.hash.slice(1)).get("request") || ""
  : "";
const empty: EventRow[] = [];
function AppChecks({
  events,
  layout,
  onApply,
  disabled,
}: {
  events: EventRow[];
  layout: string;
  onApply: (body: Rules) => void;
  disabled: boolean;
}) {
  const [exercise, choose] = useState<Exercise>("normal");
  const [selection, pick] = useState("");
  const grants = [
    ...new Set(events.map((e) => e.grantId).filter((v): v is string => !!v)),
  ].reverse();
  const grant = selection || grants[0];
  const rows = events.filter((e) => grant && e.grantId === grant);
  const [, instructions, condition] = exercises[exercise];
  const [stage, effect] = condition.split(".");
  return (
    <details className="workflow-checks">
      <summary>Check my app</summary>
      <p>
        Use your app as usual. This report follows one grant in the recent
        activity below. Discovery and requests sent directly to other services
        are invisible here.
      </p>
      <div className="row">
        <label>
          Scenario
          <select
            value={exercise}
            onChange={(e) => choose(e.target.value as Exercise)}
          >
            {Object.entries(exercises).map(([k, [name]]) => (
              <option key={k} value={k}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Grant
          <select value={selection} onChange={(e) => pick(e.target.value)}>
            <option value="">Follow latest grant</option>
            {grants.map((id) => (
              <option key={id} value={id}>
                {new Date(
                  events.find((e) => e.grantId === id)!.at,
                ).toLocaleTimeString()}{" "}
                · {id.slice(0, 8)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p>
        {instructions}{" "}
        {layout === "mixed" &&
          "For Sam, look for CT and MRI from the first server and two X-rays from the second."}
      </p>
      {condition && (
        <>
          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              pick("");
              onApply({ [stage]: { effect, times: 1 } });
            }}
          >
            Simulate once · {effects[stage][effect]}
          </button>
          <p className="hint">
            {disabled
              ? "Check active or unsaved test conditions before starting another simulation."
              : "Affects the next eligible request from this client across all grants. Reset in Test conditions."}
          </p>
        </>
      )}
      {rows.length ? (
        <CheckReport {...appReport(rows, layout, exercise)} />
      ) : (
        <p>
          {selection
            ? "Grant no longer in recent activity. Choose another grant."
            : "Waiting for a token exchange. Connect your app to this sandbox."}
        </p>
      )}
    </details>
  );
}
export function LiveActivity({
  url,
  secret,
  initial = empty,
  chronological = false,
  onClear,
  onConditions,
  appCheck,
}: {
  appCheck?: (rows: EventRow[]) => ReactNode;
  url: string;
  secret: string;
  initial?: EventRow[];
  chronological?: boolean;
  onClear?: () => void;
  onConditions?: (rules: Rules, expiry?: string) => void;
}) {
  const pane = useRef<HTMLDivElement>(null);
  const [rows, setRows] = useState(initial);
  const [waiting, setWaiting] = useState<EventRow[]>();
  const [paused, pause] = useState(false);
  const [updated, setUpdated] = useState<Date>();
  const [retry, setRetry] = useState(false);
  const [expired, expire] = useState(false);
  const [reload, refresh] = useState(0);
  const [query, search] = useState(linkedRequest);
  const [kind, filter] = useState("");
  const [grant, scope] = useState("");
  useEffect(() => {
    if (activityLink) {
      const section = pane.current?.closest<HTMLElement>(".card");
      section?.setAttribute("tabindex", "-1");
      section?.focus({ preventScroll: true });
      section?.scrollIntoView({ block: "start" });
    }
  }, []);
  useEffect(() => {
    setRows(initial);
    setWaiting(undefined);
  }, [initial]);
  useEffect(() => {
    if (expired) return;
    let timer: number | undefined;
    const controller = new AbortController();
    async function update(force = false) {
      try {
        const response = await fetch(url, {
          headers: { Authorization: "Bearer " + secret },
          redirect: "error",
          cache: "no-store",
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(10000),
          ]),
        });
        if (controller.signal.aborted) return;
        if ([401, 403, 404].includes(response.status)) {
          expire(true);
          setRows([]);
          setWaiting(undefined);
          return;
        }
        if (!response.ok) throw Error();
        const data: {
          events: EventRow[];
          conditions?: Rules;
          expiresAt?: string;
        } = await response.json();
        if (controller.signal.aborted) return;
        if (data.conditions) onConditions?.(data.conditions, data.expiresAt);
        const incoming = [
          ...new Map(data.events.map((e) => [e.requestId, e])).values(),
        ];
        const el = pane.current;
        // Keep the current snapshot in place while a reader is inspecting it.
        if (
          !force &&
          el &&
          (el.scrollTop > 0 || el.querySelector("details[open],:focus-within"))
        )
          setWaiting(incoming);
        else {
          setRows(incoming);
          setWaiting(undefined);
        }
        setUpdated(new Date());
        setRetry(false);
      } catch {
        if (controller.signal.aborted) return;
        setRetry(true);
      }
      if (!paused && !controller.signal.aborted)
        timer = window.setTimeout(update, 4000);
    }
    if (!paused || reload) void update(!!reload);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [url, secret, paused, reload, expired, initial, onConditions]);
  if (expired)
    return (
      <p role="alert">
        Live updates stopped. This private link is no longer valid. Open the
        latest link for this setup.
      </p>
    );
  const ids = new Set(rows.map((row) => row.requestId));
  const pending = waiting?.filter((row) => !ids.has(row.requestId)).length || 0;
  const counts = new Map<string, number>();
  for (const row of rows)
    if (row.grantId)
      counts.set(row.grantId, (counts.get(row.grantId) || 0) + 1);
  const filtered = rows.filter(
    (row) =>
      (!kind ||
        (kind === "simulated"
          ? row.condition
          : row.status >= 400 || row.status === 206)) &&
      [
        operation(row),
        row.method,
        row.path,
        row.status,
        row.requestId,
        row.grantId,
        row.condition,
        ...(row.checks || []),
        row.client,
        row.mode,
        row.note,
        row.reason,
      ]
        .join(" ")
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  return (
    <div className="live-activity">
      {appCheck?.(rows)}
      <div className="row">
        <strong>
          {paused
            ? "Paused"
            : retry
              ? "Reconnecting…"
              : updated
                ? "Live"
                : "Connecting…"}
        </strong>
        <button
          type="button"
          onClick={() => {
            refresh(0);
            pause(!paused);
          }}
        >
          {paused ? "Resume" : "Pause"}
        </button>
        <button
          type="button"
          className={pending ? "primary" : undefined}
          onClick={() => {
            if (waiting && pending) {
              setRows(waiting);
              setWaiting(undefined);
              if (pane.current) pane.current.scrollTop = 0;
            }
            refresh((n) => n + 1);
          }}
        >
          {pending ? "Show " + pending + " new" : "Refresh activity"}
        </button>
      </div>
      <p>
        {updated && "Last updated " + updated.toLocaleTimeString() + " · "}Up to
        100 requests from the last 14 days.
      </p>
      {retry && (
        <p role="status">
          Couldn’t refresh activity.{" "}
          {paused ? "Try refreshing manually." : "Retrying automatically."}
        </p>
      )}
      <div className="live-search">
        <input
          type="search"
          aria-label="Search activity"
          placeholder="Request ID, grant ID, operation…"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        <select
          aria-label="Filter requests"
          value={kind}
          onChange={(e) => filter(e.target.value)}
        >
          <option value="">All responses</option>
          <option value="issues">Errors or partial</option>
          <option value="simulated">Simulated</option>
        </select>
      </div>
      {grant && (
        <ActivityDialog
          title="Grant timeline"
          subtitle={grant}
          close={() => scope("")}
        >
          <p>Oldest first · Requests in this activity view</p>
          {rows
            .filter((r) => r.grantId === grant)
            .map((r) => (
              <ActivityRow key={r.requestId} row={r} />
            ))}
        </ActivityDialog>
      )}
      <div className="live-list" ref={pane}>
        {!filtered.length && (updated || paused) && (
          <p>
            {query && query === linkedRequest
              ? "No request with this ID is in the app’s recent activity. It may have expired or reached the server before we could identify the app. Clear the search to see other requests."
              : chronological
                ? "No retained requests for this grant."
                : rows.length
                  ? "No matching requests."
                  : "No requests yet. Try connecting an app."}
          </p>
        )}
        {(chronological ? filtered : filtered.reverse()).map((row) => (
          <ActivityRow
            key={row.requestId}
            row={row}
            related={
              row.grantId && !chronological ? counts.get(row.grantId)! - 1 : 0
            }
            onRelated={() => {
              scope(row.grantId!);
            }}
          />
        ))}
      </div>
      {onClear && !!rows.length && (
        <button type="button" onClick={onClear}>
          Clear history
        </button>
      )}
    </div>
  );
}
export function OperatorActivity({
  url,
  secret,
}: {
  url: string;
  secret: string;
}) {
  const [open, setOpen] = useState(activityLink);
  return (
    <details
      className="card ops"
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>Sandbox activity</summary>
      <p>
        Requests from all apps that reached this sandbox. Some calls, including
        discovery, can arrive before we know which app is calling. Calls made
        directly to external services won’t appear here.
      </p>
      {open && <LiveActivity url={url} secret={secret} />}
    </details>
  );
}
export function Developer({
  base,
  secret,
  clinicalBase,
}: {
  base: string;
  secret: string;
  clinicalBase: string;
}) {
  const [log, setLog] = useState<{
    client_id: string;
    registration: any;
    events: EventRow[];
  }>();
  const [rules, setRules] = useState<Rules>({});
  const [expiry, setExpiry] = useState("");
  const [draft, setDraft] = useState<Rules>();
  const [message, say] = useState("");
  const [error, fail] = useState("");
  const [busy, setBusy] = useState(false);
  const [clock, tick] = useState(Date.now());
  const syncConditions = useCallback((rules: Rules, expiry = "") => {
    setRules(rules);
    setExpiry(expiry);
    tick(Date.now());
  }, []);
  async function action(path = "", method = "GET", body?: Rules) {
    setBusy(true);
    fail("");
    say("");
    const call = (p: string, m = "GET", v?: Rules) =>
      request(base + "/" + p, m, v, secret);
    try {
      if (path) {
        const result = await call(path, method, body);
        if (path === "rotate-key") {
          const saved = log && savedClient(log.client_id);
          if (saved) save({ ...saved, secret: result.debug_key });
          location.replace(base + "#debug=" + result.debug_key);
          location.reload();
          return;
        }
        if (path === "registration") {
          const saved = log && savedClient(log.client_id);
          if (saved) save(saved, true);
          location.replace(base);
          return;
        }
        if (path === "conditions") setDraft(undefined);
        say(
          path === "revoke-all"
            ? "Grants revoked. Authorize again to get a new token."
            : path === "diagnostics"
              ? "Activity cleared."
              : method === "PUT"
                ? "Conditions applied."
                : "Conditions reset.",
        );
      }
      const history = await call("diagnostics");
      if (!path) {
        const r = history.registration;
        save({
          kind: "client",
          id: history.client_id,
          name: r.client_name,
          base,
          clinicalBase,
          secret,
          method: r.grant_types.includes("client_credentials")
            ? "Backend Services"
            : r.token_endpoint_auth_method === "none"
              ? "Public app"
              : "Confidential app",
        });
      }
      setLog(history);
      syncConditions(history.conditions || {}, history.expiresAt);
    } catch (e) {
      fail((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    window.scrollTo(0, 0);
    void action();
    const timer = setInterval(() => tick(Date.now()), 15000);
    return () => clearInterval(timer);
  }, [secret]);
  const remaining = expiry
    ? Math.ceil((Date.parse(expiry) - clock) / 60000)
    : 0;
  const active = expiry && remaining <= 0 ? {} : rules;
  const current = draft ?? active;
  const reg = log?.registration;
  return (
    <div className="developer">
      <a href={base}>← Sandbox setup</a>
      <h1>Developer console</h1>
      {log && (
        <div className="grid">
          <section id="registered" className="card">
            <small>{reg?.client_name}</small>
            <h2>Client ID</h2>
            <Copy value={log.client_id} />
            <details>
              <summary>Registration details</summary>
              <p>
                Grant <code>{reg?.grant_types?.join(", ")}</code>
              </p>
              <p>
                Client authentication{" "}
                <code>{reg?.token_endpoint_auth_method}</code>
              </p>
              {reg?.redirect_uris?.map((url: string) => (
                <Copy key={url} value={url} />
              ))}
              {reg?.jwks && (
                <>
                  <p>Public keys</p>
                  <Copy value={JSON.stringify(reg.jwks)} />
                </>
              )}
            </details>
          </section>
          <section className="card private-link">
            <h2>Private client link</h2>
            <p>
              Find this link under Saved setups in this browser. Anyone with it
              can see requests, change test conditions and revoke grants for
              this app.
            </p>
            <Copy value={base + "#debug=" + secret} />
            <details>
              <summary>Manage access</summary>
              <p>
                Replacing this link immediately disables the old one. Save the
                new link before leaving.
              </p>
              <button
                disabled={busy}
                onClick={() =>
                  confirm(
                    "Replace this private link for everyone who uses it?",
                  ) && action("rotate-key", "POST")
                }
              >
                Replace private link
              </button>
              <p>
                Deleting this registration revokes its grants and removes its
                history and test conditions.
              </p>
              <button
                disabled={busy}
                onClick={() =>
                  confirm("Permanently delete this client registration?") &&
                  action("registration", "DELETE")
                }
              >
                Delete registration
              </button>
            </details>
          </section>
        </div>
      )}
      <div className="console-update">
        {error && <p role="alert">{error}</p>}
        <span role="status">{busy ? "Updating…" : message}</span>
        {!log && error && (
          <button disabled={busy} onClick={() => action()}>
            Retry
          </button>
        )}
      </div>
      {log && (
        <div className="console-body">
          <section className="card activity">
            <h2>Request activity</h2>
            <p>
              Only requests we can match to this app appear here. For anonymous
              discovery or calls directly to other services, check your app’s
              logs. Expand a request to see the checks and redacted route.
            </p>
            <LiveActivity
              url={base + "/diagnostics"}
              secret={secret}
              initial={log.events}
              onConditions={syncConditions}
              appCheck={(rows) => (
                <AppChecks
                  events={rows}
                  layout={new URL(base).pathname.split("/")[2]}
                  disabled={busy || !!draft || Object.keys(active).length > 0}
                  onApply={(body) => void action("conditions", "PUT", body)}
                />
              )}
              onClear={() => {
                if (!busy && confirm("Clear this app’s request history?"))
                  void action("diagnostics", "DELETE");
              }}
            />
          </section>
          <section className="card controls">
            <h2>Test conditions</h2>
            {Object.keys(active).length ? (
              <div className="active">
                <b>Active for up to {remaining} min</b>
                {Object.entries(active).map(([key, r]) => (
                  <p key={key}>
                    {labels[key]} · {effects[key]?.[r.effect]} ·{" "}
                    {r.times === 1 ? "once" : "until reset"}
                  </p>
                ))}
              </div>
            ) : (
              <p>
                No active conditions. Changes affect only this client and expire
                after one hour.
              </p>
            )}
            <form
              onSubmit={(e: FormEvent) => {
                e.preventDefault();
                void action("conditions", "PUT", current);
              }}
            >
              {Object.keys(effects)
                .filter(
                  (key) =>
                    key !== "authorization" ||
                    !reg?.grant_types?.includes("client_credentials"),
                )
                .map((key) => (
                  <div className="control" key={key}>
                    <label>
                      {labels[key]}
                      <select
                        value={current[key]?.effect || ""}
                        onChange={(e) => {
                          const next = { ...current };
                          if (e.target.value)
                            next[key] = { effect: e.target.value, times: 1 };
                          else delete next[key];
                          setDraft(next);
                        }}
                      >
                        <option value="">Normal</option>
                        {Object.entries(effects[key]).map(([value, text]) => (
                          <option key={value} value={value}>
                            {text}
                          </option>
                        ))}
                      </select>
                    </label>
                    {current[key] && (
                      <select
                        aria-label={labels[key] + " duration"}
                        value={current[key].times === 1 ? "once" : "repeat"}
                        onChange={(e) =>
                          setDraft({
                            ...current,
                            [key]: {
                              effect: current[key].effect,
                              times: e.target.value === "once" ? 1 : undefined,
                            },
                          })
                        }
                      >
                        <option value="once">Next eligible request</option>
                        <option value="repeat">
                          Until reset (up to 1 hour)
                        </option>
                      </select>
                    )}
                  </div>
                ))}
              <div className="row">
                <button className="primary" disabled={busy || !draft}>
                  Apply conditions
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => action("conditions", "DELETE")}
                >
                  Reset
                </button>
              </div>
            </form>
            <hr />
            <p>
              Revoking grants invalidates this client’s tokens. Resetting
              conditions cannot undo it.
            </p>
            <button
              disabled={busy}
              onClick={() =>
                confirm(
                  "Revoke all grants for this client? Every session must authorize again.",
                ) && action("revoke-all", "POST")
              }
            >
              Revoke all grants
            </button>
          </section>
        </div>
      )}
    </div>
  );
}
