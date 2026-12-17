import { connectionKey, connectionHash } from "../src/connection-match";
import { rememberOrganizer } from "./organizer-session";
import { InventorySearch } from "./inventory";
import { useState, useEffect } from "react";
import {
  api,
  links,
  saveLink,
  forgetLink,
  owner,
  identityURL,
  manage,
  setupId,
  selectedIdentity,
} from "./library";
import { method } from "./connections";

export function Featured() {
  const [list, show] = useState<any[]>([]);
  useEffect(() => {
    api("/api/connections")
      .then(show)
      .catch(() => {});
  }, []);
  return list.length ? (
    <>
      <b>Featured connections</b>
      {list.map((r) => (
        <a key={r.id} className="server-choice" href={"/c/" + r.id}>
          {r.name}
          <span>
            {method(r)} · {r.iss}
          </span>
        </a>
      ))}
    </>
  ) : null;
}
function Details({ r }: { r: any }) {
  return (
    <dl className="share-fields">
      {Object.entries({
        "Clinical FHIR": r.iss,
        Access: method(r),
        "Client ID": r.client,
        "Token endpoint": r.tokenEndpoint,
        Identity: r.signed
          ? r.identity +
            " · " +
            r.alg +
            " · " +
            (r.useKeyURL ? "JWKS URL" : "inline keys")
          : "",
        Scopes: r.scope,
        "Test patient": r.backend ? r.patient : "",
        "Imaging patient": r.backend ? r.independentPatient : "",
        "Imaging override": r.override,
      }).map(([label, v]) =>
        v ? (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{String(v)}</dd>
          </div>
        ) : null,
      )}
    </dl>
  );
}
function Activity({ events = [] }: { events?: any[] }) {
  const [query, filter] = useState("");
  return (
    <details>
      <summary>Recent activity ({events.length})</summary>
      <input
        aria-label="Filter activity"
        placeholder="Connection, identity or flow ID"
        value={query}
        onChange={(e) => filter(e.target.value)}
      />
      {events
        .filter((e) => Object.values(e).join(" ").includes(query))
        .map((e, i) => (
          <div className="share-event" key={i}>
            <time>{new Date(e.at).toLocaleString()}</time>
            <b>
              {e.action} · {e.status}
            </b>
            <code>
              {e.identity} {e.connection} {e.flow}
            </code>
          </div>
        ))}
    </details>
  );
}
const statuses: Record<string, string> = {
  pending: "Pending",
  featured: "Featured",
  approved: "Published",
  removed: "Unpublished",
  declined: "Declined",
};
export function AdminConnections({
  token,
  refresh,
}: {
  token: string;
  refresh: number;
}) {
  const [data, show] = useState<any>(),
    [problem, fail] = useState(""),
    [busy, lock] = useState(false);
  const load = () =>
    api("/api/admin/connections", undefined, token)
      .then(show)
      .catch((e) => fail(e.message));
  useEffect(() => {
    void load();
  }, [token, refresh]);
  async function act(r: any, state: string) {
    const tab =
      state === "preview" ? window.open("about:blank", "_blank") : null;
    if (tab) rememberOrganizer("", tab);
    fail("");
    lock(true);
    try {
      if (state === "preview" && !tab)
        throw Error("Allow a new tab to open the preview.");
      const result = await api(
        "/api/admin/connections",
        { id: r.id, state, version: r.version },
        token,
      );
      if (tab) {
        tab.opener = null;
        tab.location.replace(
          "/client?preview=" + r.id + "#ticket=" + result.key,
        );
      } else await load();
    } catch (e: any) {
      tab?.close();
      fail(e.message);
    } finally {
      lock(false);
    }
  }
  const [filter, select] = useState("");
  const list: any[] = data?.connections || [];
  const [query, search] = useState("");
  const words = query.trim().toLowerCase().split(/\s+/);
  const matches = list.filter((r) => {
    const text = [r.name, r.iss, r.id, r.client, method(r)]
      .join(" ")
      .toLowerCase();
    return words.every((w) => text.includes(w));
  });
  const count = (status: string) =>
    matches.filter((r) => r.state === status).length;
  const visible = Object.keys(statuses)
    .filter((state) => !filter || state === filter)
    .flatMap((state) => matches.filter((r) => r.state === state));
  if (!data)
    return problem ? (
      <p role="alert">{problem}</p>
    ) : (
      <p>Loading connections…</p>
    );
  return (
    <section className="inventory admin-connections">
      <InventorySearch
        label="Search connections"
        placeholder="Search connections, servers or client IDs"
        query={query}
        search={search}
        shown={visible.length}
        total={list.length}
        noun="connections"
      />
      <div
        className="tools status-filter"
        role="group"
        aria-label="Filter connections by status"
      >
        <button aria-pressed={!filter} onClick={() => select("")}>
          All {matches.length}
        </button>
        {Object.entries(statuses).map(([state, label]) => (
          <button
            key={state}
            aria-pressed={filter === state}
            onClick={() => select(state)}
          >
            {label} {count(state)}
          </button>
        ))}
      </div>
      <details className="publication-help">
        <summary>How publishing works</summary>
        <p>
          Approval creates a link anyone can use to open these settings in the
          shared reference client. Feature a published connection to add it to
          the server picker. Unpublishing disables the link and removes it from
          the picker.
        </p>
      </details>
      {problem && <p role="alert">{problem}</p>}
      {visible.map((r) => {
        const state = r.state,
          live = state === "approved" || state === "featured";
        return (
          <article key={r.id}>
            <div className="tools">
              <h2>{r.name}</h2>
              <strong data-status={state}>{statuses[state]}</strong>
            </div>
            <div className="connection-base">
              {method(r)} · {r.iss}
            </div>
            <details>
              <summary>Registration details</summary>
              <Details r={r} />
              <code>{r.id}</code> · revision {r.version} ·{" "}
              {new Date(r.updated).toLocaleString()}
            </details>
            {r.backend && !live && state !== "declined" && (
              <p>
                Anyone with the link can request backend access without signing
                in. Confirm this is a synthetic sandbox.
              </p>
            )}
            <div className="tools connection-actions">
              {live ? (
                <>
                  <a href={"/c/" + r.id} target="_blank" rel="noreferrer">
                    Open connection ↗
                  </a>
                  <button
                    disabled={busy}
                    onClick={() =>
                      act(r, state === "featured" ? "approved" : "featured")
                    }
                  >
                    {state === "featured" ? "Unfeature" : "Feature"}
                  </button>
                  <button disabled={busy} onClick={() => act(r, "removed")}>
                    Unpublish
                  </button>
                </>
              ) : (
                <>
                  <button disabled={busy} onClick={() => act(r, "preview")}>
                    Try in reference client ↗
                  </button>
                  {state === "declined" ? (
                    <button disabled={busy} onClick={() => act(r, "pending")}>
                      Reopen for review
                    </button>
                  ) : (
                    <button
                      disabled={busy}
                      className="primary"
                      onClick={() => act(r, "approved")}
                    >
                      {state === "removed" ? "Republish" : "Approve"}
                    </button>
                  )}
                  {state === "pending" && (
                    <button disabled={busy} onClick={() => act(r, "declined")}>
                      Decline
                    </button>
                  )}
                </>
              )}
            </div>
          </article>
        );
      })}
      {data && !visible.length && (
        <p>
          {filter || query ? "No matching connections." : "No connections yet."}
        </p>
      )}
      <Activity events={data?.events} />
    </section>
  );
}
export function IdentityTools({
  id,
  alg,
  choose,
}: {
  id: string;
  alg: string;
  choose: (id: string, alg: string) => void;
}) {
  const [ring, show] = useState<any>(),
    [problem, fail] = useState(""),
    [busy, lock] = useState(false),
    [next, select] = useState(alg);
  const load = () =>
    api(identityURL(id), undefined, owner(id))
      .then(show)
      .catch((e) => fail(e.message));
  useEffect(() => {
    show(undefined);
    void load();
  }, [id]);
  async function change(action: string) {
    lock(true);
    fail("");
    try {
      const data =
        action === "create"
          ? await api("/api/identities", { alg })
          : await api(
              identityURL(id) + "/rotate",
              { action, alg: next, version: ring.version },
              owner(id),
            );
      if (data.owner)
        saveLink({
          kind: "identity",
          id: data.id,
          secret: data.owner,
          name: "Test client " + data.id.slice(0, 6),
        });
      choose(
        data.id,
        data.keys.find((k: any) => data.active.includes(k.kid)).alg,
      );
      if (!data.owner) await load();
    } catch (e: any) {
      fail(e.message);
    } finally {
      lock(false);
    }
  }
  const options = links().filter((l) => l.kind === "identity");
  return (
    <details className="sharing" open={!!selectedIdentity || id !== "shared"}>
      <summary>
        {id === "shared"
          ? "Optional · test key rotation"
          : "Dedicated client · " + id}
      </summary>
      {options.length > 0 && (
        <label>
          Client identity
          <select
            value={id}
            onChange={async (e) => {
              const key = e.target.value;
              const v = await api(identityURL(key));
              choose(
                key,
                v.keys.find((k: any) => v.active.includes(k.kid)).alg,
              );
            }}
          >
            <option value="shared">Shared reference client</option>
            {options.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {id === "shared" ? (
        <>
          <p>
            Dedicated clients are private. Create one to test key rotation. This
            clears the current client ID. Register the new JWKS URL once.
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() => change("create")}
          >
            Create dedicated client
          </button>
        </>
      ) : ring && owner(id) ? (
        <>
          <p>
            Register this identity by URL. Publish a second key, switch signing,
            then reconnect to test the new key before retiring the old one.
          </p>
          {ring.keys.map((k: any) => (
            <p key={k.kid}>
              <b>
                {ring.active.includes(k.kid) ? "Signing" : "Published"} ·{" "}
                {k.alg}
              </b>{" "}
              <code>{k.kid}</code>
            </p>
          ))}
          {ring.keys.length === 1 ? (
            <>
              <label>
                Next algorithm
                <select value={next} onChange={(e) => select(e.target.value)}>
                  {["RS384", "ES384", "ES256"].map((a) => (
                    <option key={a}>{a}</option>
                  ))}
                </select>
              </label>
              <button
                disabled={busy}
                type="button"
                onClick={() => change("publish")}
              >
                Publish new key
              </button>
            </>
          ) : (
            <div className="row">
              <button
                disabled={busy}
                type="button"
                onClick={() => change("switch")}
              >
                Switch signing key
              </button>
              <button
                disabled={busy}
                type="button"
                onClick={() => {
                  if (
                    confirm("Remove the non-signing key from the public set?")
                  )
                    void change("retire");
                }}
              >
                Retire inactive key
              </button>
            </div>
          )}
          <p>Private management link saved in Saved setups.</p>
          <Activity events={ring.events} />
        </>
      ) : null}
      {problem && <p role="alert">{problem}</p>}
    </details>
  );
}
export function Share({ settings: r }: { settings: any }) {
  const [name, rename] = useState(r.profileName || new URL(r.iss).host),
    [sent, show] = useState<any>(),
    [problem, fail] = useState(""),
    [busy, lock] = useState(false);
  const key = connectionKey(r);
  const [available, allow] = useState("");
  useEffect(() => {
    let generation = 0;
    async function refresh() {
      const current = ++generation;
      try {
        const { submitted } = await api("/api/connections/match", {
          hash: await connectionHash(key),
        });
        if (current === generation) allow(submitted === false ? key : "");
      } catch {
        if (current === generation) allow("");
      }
    }
    void refresh();
    window.addEventListener("focus", refresh);
    window.addEventListener("storage", refresh);
    return () => {
      generation++;
      window.removeEventListener("focus", refresh);
      window.removeEventListener("storage", refresh);
    };
  }, [key]);
  if (sent)
    return (
      <p role="status">
        Submitted for review. <a href={manage(sent)}>Track in Saved setups</a>
      </p>
    );
  if (available !== key) return null;
  async function submit() {
    lock(true);
    try {
      const {
        iss,
        signed,
        backend,
        client,
        alg,
        useKeyURL,
        scope,
        override,
        patient,
        independentPatient,
        tokenEndpoint,
        identity,
      } = r;
      const result = await api("/api/connections", {
        name,
        iss,
        signed,
        backend,
        client,
        alg,
        useKeyURL,
        scope,
        override,
        patient: backend ? patient : "",
        independentPatient: backend ? independentPatient : "",
        tokenEndpoint,
        identity: signed ? identity : "shared",
      });
      const item = {
        kind: "submission" as const,
        id: result.id,
        name,
        secret: result.owner,
      };
      saveLink(item);
      show(item);
    } catch (e: any) {
      if (e.status === 409) allow("");
      else fail(e.message);
    } finally {
      lock(false);
    }
  }
  return (
    <details className="sharing">
      <summary>Share connection</summary>
      <p>
        Submit these settings for organizer approval. After approval, anyone
        with the link can use this registration. Use only synthetic data and
        public URLs.
      </p>
      {r.backend && (
        <p>
          <strong>Backend access requires no user sign-in.</strong>
        </p>
      )}
      <label>
        Connection name
        <input
          required
          maxLength={120}
          value={name}
          onChange={(e) => rename(e.target.value)}
        />
      </label>
      <Details r={r} />
      <p>
        No tokens, private keys or request bodies are shared. The organizer and
        submitter can see operation names, status codes and flow IDs.
      </p>
      <button type="button" disabled={busy || !name.trim()} onClick={submit}>
        Submit for approval
      </button>
      {problem && <p role="alert">{problem}</p>}
    </details>
  );
}
export function LibraryLinks() {
  const [list, show] = useState(links);
  useEffect(() => {
    const load = () => show(links());
    window.addEventListener("saved-change", load);
    return () => window.removeEventListener("saved-change", load);
  }, []);
  return list.length ? (
    <>
      <h3>Dedicated clients and submissions</h3>
      {list.map((l) => (
        <section key={l.id}>
          <a href={manage(l)}>{l.name} →</a>{" "}
          <button onClick={() => navigator.clipboard.writeText(manage(l))}>
            Copy private link
          </button>{" "}
          <button onClick={() => forgetLink(l.id)}>Forget</button>
        </section>
      ))}
    </>
  ) : null;
}
export function Submission() {
  const [r, show] = useState<any>(),
    [message, say] = useState("");
  const path = "/api/connections/" + setupId;
  useEffect(() => {
    api(path, undefined, owner(setupId!))
      .then(show)
      .catch((e) => say(e.message));
  }, []);
  async function change(remove = false) {
    try {
      if (
        !confirm(
          remove
            ? "Withdraw this connection and disable the link?"
            : "Resubmit for review? The public link will be disabled until approved.",
        )
      )
        return;
      const result = await api(
        path,
        remove ? undefined : r,
        owner(setupId!),
        remove ? "DELETE" : "PUT",
      );
      if (remove) {
        forgetLink(r.id);
        show(null);
        say("Connection withdrawn.");
      } else show({ ...result, events: r.events });
    } catch (e: any) {
      say(e.message);
    }
  }
  return (
    <section className="card sharing">
      <h2>Connection submission</h2>
      <p role="status">{message}</p>
      {r && (
        <>
          <b>
            {statuses[r.state]} · revision {r.version}
          </b>
          {["approved", "featured"].includes(r.state) && (
            <p>
              <a href={"/c/" + r.id}>
                {location.origin}/c/{r.id}
              </a>
            </p>
          )}
          <Details r={r} />
          <details>
            <summary>Edit settings</summary>
            {Object.entries({
              name: "Name",
              iss: "Clinical FHIR base",
              client: "Client ID",
              scope: "Requested scopes",
              ...(r.signed ? { tokenEndpoint: "Token endpoint" } : {}),
              ...(r.backend
                ? {
                    patient: "Sample patient",
                    independentPatient: "Imaging patient",
                  }
                : {}),
              override: "Imaging override",
            }).map(([key, label]) => (
              <label key={key}>
                {label}
                <input
                  value={r[key]}
                  onChange={(e) => show({ ...r, [key]: e.target.value })}
                />
              </label>
            ))}
            <button onClick={() => change()}>Resubmit for approval</button>
          </details>
          <Activity events={r.events} />
          <button onClick={() => change(true)}>Withdraw</button>
        </>
      )}
    </section>
  );
}
