import type { Connection } from "./connections";
// Persist only links issued by this installation, never the OAuth session.
export type Entry = {
  kind: "client" | "sandbox";
  id: string;
  name: string;
  base: string;
  clinicalBase: string;
  method?: string;
  secret: string;
};
const prefix = "smart-imaging.saved.v1.";
const key = (e: Pick<Entry, "kind" | "id">) => prefix + e.kind + "." + e.id;
function valid(e: Entry) {
  return (
    e &&
    ["client", "sandbox"].includes(e.kind) &&
    typeof e.id === "string" &&
    typeof e.secret === "string" &&
    typeof e.base === "string" &&
    typeof e.clinicalBase === "string" &&
    /^[\w-]+$/.test(e.id) &&
    /^[\w-]+$/.test(e.secret) &&
    typeof e.name === "string" &&
    e.base.startsWith(location.origin + "/s/") &&
    /^\/s\/[\w-]+$/.test(e.base.slice(location.origin.length)) &&
    (e.kind !== "sandbox" || e.base === location.origin + "/s/" + e.id)
  );
}
export function privateLink(e: Entry) {
  return e.kind === "client"
    ? e.base + "#debug=" + e.secret
    : location.origin + "/manage?id=" + e.id + "#key=" + e.secret;
}
export function activityURL(link: string, requestId?: string) {
  const url = new URL(link, location.href);
  if (url.origin === location.origin) {
    url.searchParams.set("activity", "1");
    if (requestId) {
      const fragment = new URLSearchParams(url.hash.slice(1));
      fragment.set("request", requestId);
      url.hash = fragment.toString();
    }
  }
  return url.href;
}
export function handoff(entries: Entry[], connections: Connection[] = []) {
  return JSON.stringify(
    {
      origin: location.origin,
      connections,
      setups: entries.map((e) => ({
        kind: e.kind,
        name: e.name,
        id: e.id,
        method: e.method,
        sandbox: e.base,
        clinicalBase: e.clinicalBase,
        privateURL: privateLink(e),
      })),
    },
    null,
    2,
  );
}
export function entries() {
  const result: Entry[] = [];
  for (const k of Object.keys(localStorage))
    if (k.startsWith(prefix)) {
      try {
        const e = JSON.parse(localStorage.getItem(k)!);
        if (valid(e) && key(e) === k) result.push(e);
      } catch {}
    }
  return result;
}
export function savedClient(id: string) {
  try {
    return entries().find((e) => e.kind === "client" && e.id === id);
  } catch {
    return undefined;
  }
}
export function save(e: Entry, remove = false) {
  try {
    if (!valid(e)) throw Error();
    if (remove) localStorage.removeItem(key(e));
    else localStorage.setItem(key(e), JSON.stringify(e));
    window.dispatchEvent(new Event("saved-change"));
  } catch {
    window.dispatchEvent(new Event("saved-error"));
  }
}
