import { save, savedClient } from "./saved";
import { useEffect, useState, type FormEvent } from "react";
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
      "This private history link expired or is invalid. Register again to get a new client ID and link.",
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
type EventRow = {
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
    return "Get a fresh access token and verify its audience.";
  if (row.status === 403)
    return "Check the granted scopes, patient reference and study access.";
  if (row.status === 406)
    return "Request multipart/related with application/dicom.";
  if (row.status === 206)
    return "Check the transfer before using these images.";
  if (row.status === 503) return "Wait for Retry-After before trying again.";
  if (row.status >= 400) return "Check the request against the setup guide.";
}
function Events({ events }: { events: EventRow[] }) {
  const groups = new Map<string, EventRow[]>();
  for (const event of [...events].reverse()) {
    const id = event.grantId || "";
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id)!.push(event);
  }
  return (
    <>
      {!events.length && (
        <p>No requests yet. Connect your app, then refresh activity.</p>
      )}
      {[...groups].map(([grant, rows]) => (
        <section key={grant} className="grant">
          <h3>{grant ? "Grant " + grant : "Requests without a grant ID"}</h3>
          {rows.map((row) => (
            <details key={row.requestId} className="trace">
              <summary>
                <span
                  className={
                    row.status >= 400 || row.status === 206
                      ? "issue"
                      : "success"
                  }
                >
                  {row.status || "Unknown"}
                </span>{" "}
                <code>
                  {row.method} {row.path}
                </code>{" "}
                {row.condition && <b>Test · {row.condition} </b>}
                <time dateTime={row.at}>
                  {new Date(row.at).toLocaleString()} · {row.ms} ms
                </time>
              </summary>
              <p>
                Request ID <code>{row.requestId || "Unavailable"}</code>
              </p>
              {row.note && <p>{row.note}</p>}
              {row.reason && <p>{row.reason}</p>}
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
            </details>
          ))}
        </section>
      ))}
    </>
  );
}
export function OperatorActivity({
  url,
  secret,
}: {
  url: string;
  secret: string;
}) {
  const [events, set] = useState<EventRow[]>();
  const [error, fail] = useState("");
  async function load() {
    fail("");
    try {
      set((await request(url, "GET", undefined, secret)).events);
    } catch (e) {
      fail((e as Error).message);
    }
  }
  return (
    <details
      className="card ops"
      onToggle={(e) => {
        if (e.currentTarget.open && !events) void load();
      }}
    >
      <summary>Sandbox activity</summary>
      <p>
        Redacted requests across this sandbox. Only operators can see this view.
      </p>
      <button onClick={load}>Refresh activity</button>
      {error && <p role="alert">{error}</p>}
      {events && <Events events={events} />}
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
      const [history, state] = await Promise.all([
        call("diagnostics"),
        call("conditions"),
      ]);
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
      setRules(state.conditions || {});
      setExpiry(state.expiresAt || "");
      tick(Date.now());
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
        <button disabled={busy} onClick={() => action()}>
          Refresh activity
        </button>
      </div>
      {log && (
        <div className="console-body">
          <section className="card activity">
            <h2>Request activity</h2>
            <p>
              Expand a request to see its checks. Private values are hidden.
            </p>
            <Events events={log.events} />
            {!!log.events.length && (
              <button
                disabled={busy}
                onClick={() =>
                  confirm("Clear this app’s request history?") &&
                  action("diagnostics", "DELETE")
                }
              >
                Clear history
              </button>
            )}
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
