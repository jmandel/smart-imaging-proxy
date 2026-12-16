import { sandboxTitle } from "./presets";
import { useEffect, useState } from "react";
import { request } from "./developer";
import type { registrationInventory } from "../src/diagnostics";
type Apps = ReturnType<typeof registrationInventory>;
type Box = {
  id: string;
  name: string;
  enabled: boolean;
  created: number | null;
  builtin: boolean;
  externalAuth: boolean;
  topology?: string;
  services: Record<string, string>;
  registrations: Apps;
};
type Drill = (target: {
  sandbox: string;
  client?: string;
  name?: string;
}) => void;
const modes = {
  backend: "Backend Services",
  confidential: "Confidential",
  public: "Public",
  unknown: "Unknown",
};
const date = (value: number) => new Date(value).toLocaleString();
function Registrations({
  apps,
  open,
}: {
  apps: Apps | null;
  open?: (app: Apps[number]) => void;
}) {
  const [limit, show] = useState(25);
  if (!apps)
    return (
      <p>
        The external authorization server manages this sandbox’s registrations.
      </p>
    );
  return (
    <div className="registration-list">
      {apps.slice(0, limit).map((a) => (
        <div key={a.client}>
          <div>
            {open ? (
              <button onClick={() => open(a)}>{a.name} ↗</button>
            ) : (
              <strong>{a.name}</strong>
            )}
            <small>
              {modes[a.mode]} · <code>{a.client}</code>
            </small>
          </div>
          <div>
            <span>
              {a.builtin
                ? "Built in"
                : a.created
                  ? "Registered " + date(a.created)
                  : "Registration date unavailable"}
            </span>
            {!a.builtin && (
              <small>
                {a.lastSeen
                  ? "Last activity " + date(a.lastSeen)
                  : a.created
                    ? "No recorded use"
                    : "Last use unknown"}
              </small>
            )}
          </div>
          <details>
            <summary>Registration details</summary>
            {a.redirects.map((r, i) => (
              <div key={i}>
                Redirect · <code>{r}</code>
              </div>
            ))}
            {a.keys && (
              <div>
                Signing keys · <code>{a.keys}</code>
              </div>
            )}
          </details>
        </div>
      ))}
      {apps.length > limit && (
        <button onClick={() => show(limit + 25)}>
          Show more registrations ({apps.length - limit} remaining)
        </button>
      )}
    </div>
  );
}
export function OperatorRegistrations({
  url,
  secret,
}: {
  url: string;
  secret: string;
}) {
  const [apps, set] = useState<Apps | null>(),
    [error, fail] = useState("");
  function load() {
    fail("");
    request(url, "GET", undefined, secret)
      .then(set)
      .catch((e) => fail(e.message));
  }
  return (
    <details
      className="panel"
      onToggle={(e) => {
        if (e.currentTarget.open) load();
      }}
    >
      <summary>App registrations</summary>
      {error ? (
        <p role="alert">{error}</p>
      ) : apps === undefined ? (
        <p>Loading…</p>
      ) : (
        <Registrations apps={apps} />
      )}
    </details>
  );
}
export function InventorySearch({
  label,
  placeholder,
  query,
  search,
  shown,
  total,
  noun,
}: {
  label: string;
  placeholder: string;
  query: string;
  search: (value: string) => void;
  shown: number;
  total: number;
  noun: string;
}) {
  return (
    <div className="tools inventory-search">
      <input
        aria-label={label}
        type="search"
        placeholder={placeholder}
        value={query}
        onChange={(e) => search(e.target.value)}
      />
      <span role="status">
        {shown} of {total} {noun}
      </span>
    </div>
  );
}
export function SandboxInventory({
  token,
  refresh,
  drill,
}: {
  token: string;
  refresh: number;
  drill: Drill;
}) {
  const [boxes, set] = useState<Box[]>(),
    [error, fail] = useState(""),
    [query, search] = useState("");
  useEffect(() => {
    let active = true;
    fail("");
    request("/api/admin/sandboxes", "GET", undefined, token)
      .then((v) => {
        if (active) set(v);
      })
      .catch((e) => {
        if (active) fail(e.message);
      });
    return () => {
      active = false;
    };
  }, [token, refresh]);
  if (error) return <p role="alert">{error}</p>;
  if (!boxes) return <p>Loading sandboxes…</p>;
  const words = query.toLowerCase().trim().split(/\s+/);
  const visible = boxes.flatMap((b) => {
    const title = (b.builtin && sandboxTitle(b.id)) || b.name;
    const terms = [
      title,
      b.id,
      b.name,
      b.topology,
      b.enabled ? "enabled" : "disabled",
      ...Object.values(b.services),
    ]
      .join(" ")
      .toLowerCase();
    const missing = words.filter((w) => !terms.includes(w));
    const apps = b.registrations.filter((a) =>
      missing.every((w) =>
        [a.name, a.client, modes[a.mode], a.keys, ...a.redirects]
          .join(" ")
          .toLowerCase()
          .includes(w),
      ),
    );
    return !missing.length || apps.length ? [{ ...b, title, apps }] : [];
  });
  return (
    <section className="inventory">
      <InventorySearch
        label="Search sandboxes and registrations"
        placeholder="Search sandboxes, apps or addresses"
        query={query}
        search={search}
        shown={visible.length}
        total={boxes.length}
        noun="sandboxes"
      />
      {visible.map((b) => (
        <article key={b.id}>
          <div className="tools">
            <h2>
              {b.title} · <code>{b.id}</code>
            </h2>
            <strong>{b.enabled ? "Enabled" : "Disabled"}</strong>
            <button onClick={() => drill({ sandbox: b.id })}>
              Sandbox activity ↗
            </button>
            {b.enabled && (
              <a href={"/s/" + b.id} target="_blank" rel="noreferrer">
                Public setup ↗
              </a>
            )}
          </div>
          <details>
            <summary>
              Services ·{" "}
              {b.builtin
                ? "Built in"
                : b.created
                  ? "Created " + date(b.created)
                  : "Custom sandbox"}
            </summary>
            {Object.entries(b.services).map(([role, address]) => (
              <div key={role}>
                {role} · <code>{address}</code>
              </div>
            ))}
          </details>
          <h3>
            App registrations{" "}
            {b.externalAuth
              ? ""
              : "· " +
                (b.apps.length === b.registrations.length
                  ? b.apps.length
                  : b.apps.length + " of " + b.registrations.length)}
          </h3>
          <Registrations
            apps={b.externalAuth ? null : b.apps}
            open={(a) =>
              drill({ sandbox: b.id, client: a.client, name: a.name })
            }
          />
        </article>
      ))}
    </section>
  );
}
