export async function api(
  path: string,
  body?: unknown,
  secret = "",
  method = body ? "POST" : "GET",
) {
  const response = await fetch(path, {
    method,
    redirect: "error",
    cache: "no-store",
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(secret ? { Authorization: "Bearer " + secret } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const value = await response.json();
  if (!response.ok)
    throw Object.assign(Error(value.error || "Could not load this setup."), {
      status: response.status,
    });
  return value;
}
export type Link = {
  kind: "identity" | "submission";
  name: string;
  id: string;
  secret: string;
};
const prefix = "smart-imaging.private.";
export function links(): Link[] {
  return Object.keys(localStorage)
    .filter((k) => k.startsWith(prefix))
    .flatMap((k) => {
      try {
        return [JSON.parse(localStorage.getItem(k)!)];
      } catch {
        return [];
      }
    });
}
export const owner = (id: string) =>
  links().find((l) => l.id === id)?.secret || "";
export function saveLink(link: Link) {
  localStorage.setItem(prefix + link.id, JSON.stringify(link));
  window.dispatchEvent(new Event("saved-change"));
}
export function forgetLink(id: string) {
  localStorage.removeItem(prefix + id);
  window.dispatchEvent(new Event("saved-change"));
}
export const manage = (link: Link) =>
  location.origin +
  "/client?" +
  link.kind +
  "=" +
  link.id +
  "#key=" +
  link.secret;
export const identityURL = (id: string) => "/api/identities/" + id;
export const sharedPath = location.pathname.match(/^\/c\/([\w-]+)$/)?.[1];
const q = new URLSearchParams(location.search),
  hash = new URLSearchParams(location.hash.slice(1));
function param(field: string) {
  const id = q.get(field);
  return location.pathname === "/client" && id && /^[\w-]{16}$/.test(id)
    ? id
    : null;
}
export const review = param("preview");
export const setupId = param("submission");
export const selectedIdentity = param("identity");
if ((setupId || selectedIdentity) && hash.get("key")) {
  const id = (setupId || selectedIdentity)!;
  if (/^[\w-]{16}$/.test(id))
    saveLink({
      kind: setupId ? "submission" : "identity",
      id,
      secret: hash.get("key")!,
      name:
        links().find((l) => l.id === id)?.name ||
        (setupId
          ? "Connection submission"
          : "Dedicated client " + id.slice(0, 6)),
    });
  history.replaceState(null, "", location.pathname + location.search);
}
if (review && hash.get("ticket")) {
  sessionStorage.setItem("review-" + review, hash.get("ticket")!);
  history.replaceState(null, "", location.pathname + location.search);
}
export const reviewKey = (id: string) =>
  sessionStorage.getItem("review-" + id) || "";
