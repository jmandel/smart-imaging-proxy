import { links, manage } from "./library";
import { LibraryLinks } from "./sharing";
import {
  connections,
  forgetConnection,
  method,
  type Connection,
} from "./connections";
import { Emblem } from "./art";
import { useEffect } from "react";
const routes = [
  ["/s/demo", "Sandbox"],
  ["/client", "Client"],
  ["/setup", "Server setup"],
  ["/llms.txt", "llms.txt"],
];
export function Header() {
  const path = location.pathname === "/viewer" ? "/client" : location.pathname;
  const active = path.startsWith("/s/")
    ? "/s/demo"
    : path === "/manage"
      ? "/setup"
      : path;
  useEffect(() => {
    document.title =
      (path === "/admin"
        ? "Sandbox activity"
        : routes.find(([url]) => url === active)?.[1] ||
          "Reference environment") + " · SMART Imaging";
  }, [active]);
  return (
    <header id="top" className="wrap">
      <a className="brand" href="/">
        <Emblem /> SMART Imaging
      </a>
      <nav aria-label="Main">
        {routes.map(([url, name]) => (
          <a
            key={url}
            aria-current={url === active ? "page" : undefined}
            href={url}
          >
            {name}
          </a>
        ))}
      </nav>
      <div className="header-tools">
        {path !== "/admin" && <Saved />}
        <select
          data-appearance=""
          aria-label="Color theme"
          title="Color theme"
          defaultValue={document.documentElement.dataset.theme || "system"}
        >
          <option value="system">◐ Auto</option>
          <option value="light">☀ Light</option>
          <option value="dark">☾ Dark</option>
        </select>
      </div>
    </header>
  );
}
import { useRef, useState } from "react";
import {
  activityURL,
  entries,
  handoff,
  privateLink,
  save,
  type Entry,
} from "./saved";
function Saved() {
  const modal = useRef<HTMLDialogElement>(null);
  const [open, toggle] = useState(false);
  const [extra, countExtra] = useState(0);
  const [profiles, showProfiles] = useState<Connection[]>([]);
  const [items, set] = useState<Entry[]>([]);
  const [error, fail] = useState(false);
  const [status, say] = useState("");
  const [manual, show] = useState("");
  useEffect(() => {
    const failed = () => fail(true);
    const refresh = () => {
      try {
        set(entries());
        countExtra(links().length);
        showProfiles(connections());
        show("");
        say("");
      } catch {
        failed();
      }
    };
    refresh();
    window.addEventListener("storage", refresh);
    window.addEventListener("saved-change", refresh);
    window.addEventListener("saved-error", failed);
    return () => {
      window.removeEventListener("storage", refresh);
      window.removeEventListener("saved-change", refresh);
      window.removeEventListener("saved-error", failed);
    };
  }, []);
  async function copy(list: Entry[], saved: Connection[] = [], all = false) {
    const additional = all
      ? links().map((l) => ({
          kind: l.kind,
          name: l.name,
          privateURL: manage(l),
        }))
      : [];
    const text = additional.length
      ? JSON.stringify(
          { ...JSON.parse(handoff(list, saved)), management: additional },
          null,
          2,
        )
      : handoff(list, saved);
    try {
      await navigator.clipboard.writeText(text);
      show("");
      say(
        "Copied " +
          (list.length + saved.length + additional.length) +
          " setup" +
          (list.length + saved.length + additional.length === 1 ? "" : "s") +
          ".",
      );
    } catch {
      show(text);
      say("Select the private JSON below and copy it manually.");
    }
  }
  return (
    <>
      <button
        className="saved-trigger"
        onClick={() => {
          toggle(true);
          modal.current?.showModal();
        }}
      >
        Saved<span className="saved-label"> setups</span>{" "}
        {items.length + profiles.length + extra || ""}
      </button>
      {error && (
        <small role="alert">
          Browser storage unavailable. Bookmark private links yourself.
        </small>
      )}
      <dialog
        aria-labelledby="saved-title"
        ref={modal}
        className="saved"
        onClose={() => {
          toggle(false);
          show("");
          say("");
        }}
      >
        <div className="row">
          <h2 id="saved-title">Saved setups</h2>
          <button autoFocus onClick={() => modal.current?.close()}>
            Close
          </button>
        </div>
        <p>
          Connections and private setup links are saved in this browser profile.
          Anyone using it can open them.
        </p>
        {open && <LibraryLinks />}
        {open && items.length + profiles.length + extra > 0 && (
          <>
            <p>
              <strong>Only share with a trusted agent.</strong>{" "}
              {items.length > 0 && (
                <>
                  Client links allow changes to test conditions and registration
                  deletion. Sandbox links allow configuration changes.
                  Forgetting a link removes this browser’s copy and leaves the
                  registration active.
                </>
              )}
            </p>
            <button
              className="primary"
              onClick={() => copy(items, profiles, true)}
            >
              Copy all for agent ({items.length + profiles.length + extra})
            </button>
            <span role="status">{status}</span>
            {manual && (
              <textarea
                readOnly
                aria-label="Private agent handoff"
                value={manual}
                onFocus={(e) => e.target.select()}
              />
            )}
            {profiles.length > 0 && (
              <>
                <h3>Saved connections</h3>
                {profiles.map((c) => (
                  <section key={c.id}>
                    <small>{method(c)}</small>
                    <h3>
                      <a href={"/client?connection=" + c.id}>{c.name} →</a>
                    </h3>
                    <code>{c.iss}</code>
                    <div className="row">
                      <a href={"/client?connection=" + c.id}>Open and edit</a>
                      <a href={"/client?duplicate=" + c.id}>Duplicate</a>
                      <button onClick={() => copy([], [c])}>
                        Copy for agent
                      </button>
                      <button
                        onClick={() => {
                          if (
                            confirm(
                              "Forget this connection on this browser? The server registration and signing key will remain.",
                            )
                          )
                            forgetConnection(c);
                        }}
                      >
                        Forget
                      </button>
                    </div>
                  </section>
                ))}
              </>
            )}
            {items.length > 0 && profiles.length > 0 && (
              <h3>Private setup links</h3>
            )}
            {items.map((e) => (
              <section key={e.kind + e.id}>
                <small>
                  {e.kind === "sandbox"
                    ? "Sandbox settings"
                    : "Client · " + e.method}{" "}
                  · {e.base.split("/").pop()}
                </small>
                <h3>
                  <a
                    href={privateLink(e)}
                    onClick={(ev) => {
                      if (
                        !ev.ctrlKey &&
                        !ev.metaKey &&
                        !ev.shiftKey &&
                        new URL(privateLink(e)).pathname ===
                          location.pathname &&
                        new URL(privateLink(e)).search === location.search
                      ) {
                        ev.preventDefault();
                        location.assign(privateLink(e));
                        location.reload();
                      }
                    }}
                  >
                    {e.name} →
                  </a>
                </h3>
                {e.kind === "client" && <code>{e.id}</code>}
                <div className="row">
                  <a
                    href={activityURL(privateLink(e))}
                    target="_blank"
                    rel="noreferrer"
                  >
                    View activity ↗
                  </a>
                  <span>
                    {e.kind === "client"
                      ? "This app only"
                      : "All apps in this sandbox"}
                  </span>
                </div>
                <div className="row">
                  <button onClick={() => copy([e])}>Copy for agent</button>
                  <button
                    onClick={() => {
                      if (confirm("Forget this private link on this browser?"))
                        save(e, true);
                    }}
                  >
                    Forget
                  </button>
                </div>
              </section>
            ))}
          </>
        )}
      </dialog>
    </>
  );
}
