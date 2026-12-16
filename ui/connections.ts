import type { Algorithm } from "./client-key";

export type Settings = {
  identity?: string;
  useKeyURL?: boolean;
  iss: string;
  client: string;
  signed: boolean;
  backend: boolean;
  alg: Algorithm;
  scope: string;
  override: string;
  patient: string;
  independentPatient: string;
};
export type Connection = Settings & { id: string; name: string };
const prefix = "smart-imaging.connection.v1.";
export const method = (c: Settings) =>
  c.backend ? "Backend Services" : c.signed ? "Confidential app" : "Public app";
export const registrationKey = (
  iss: string,
  backend: boolean,
  signed: boolean,
  alg: Algorithm,
  identity = "shared",
) =>
  (signed ? "signed-" + identity + "-" : "registered-") +
  JSON.stringify([iss.replace(/\/+$/, ""), backend, signed, signed ? alg : ""]);
// Never serialize the whole viewer state or OAuth transaction.
function fields(c: Settings): Settings {
  return {
    identity: c.identity || "shared",
    useKeyURL: !!c.useKeyURL,
    iss: c.iss.trim().replace(/\/+$/, ""),
    client: c.client.trim(),
    backend: c.backend,
    signed: c.signed,
    alg: c.alg,
    scope: c.scope,
    override: c.override.trim(),
    patient: c.backend ? c.patient : "",
    independentPatient: c.backend ? c.independentPatient : "",
  };
}
export function connections() {
  const list: Connection[] = [];
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith(prefix)) continue;
    try {
      const c = JSON.parse(localStorage.getItem(key)!);
      if (
        key === prefix + c.id &&
        /^[a-f0-9-]{36}$/.test(c.id) &&
        typeof c.name === "string" &&
        URL.canParse(c.iss) &&
        ["RS384", "ES384", "ES256"].includes(c.alg)
      )
        list.push({ ...fields(c), id: c.id, name: c.name });
    } catch {}
  }
  return list;
}
export function connection(id: string | null) {
  try {
    return id ? connections().find((c) => c.id === id) : undefined;
  } catch {
    return undefined;
  }
}
export function saveConnection(
  settings: Settings,
  name = "",
  id = "",
  automatic = false,
) {
  const values = fields(settings);
  const existing = automatic
    ? connections().find(
        (c) => JSON.stringify(fields(c)) === JSON.stringify(values),
      )
    : undefined;
  const item: Connection = {
    ...values,
    id: id || existing?.id || crypto.randomUUID(),
    name: name.trim() || existing?.name || new URL(values.iss).host,
  };
  localStorage.setItem(prefix + item.id, JSON.stringify(item));
  window.dispatchEvent(new Event("saved-change"));
  return item;
}
export function forgetConnection(c: Connection) {
  localStorage.removeItem(prefix + c.id);
  const key = registrationKey(c.iss, c.backend, c.signed, c.alg, c.identity);
  if (
    localStorage.getItem(key) === c.client &&
    !connections().some(
      (other) =>
        other.client === c.client &&
        registrationKey(
          other.iss,
          other.backend,
          other.signed,
          other.alg,
          other.identity,
        ) === key,
    )
  )
    localStorage.removeItem(key);
  window.dispatchEvent(new Event("saved-change"));
}
