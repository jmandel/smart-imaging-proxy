// Only settings that affect the connection. Never include names, credentials,
// browser storage keys, grant context or the selected user account.
type Settings = {
  iss: string;
  client: string;
  backend?: boolean;
  signed?: boolean;
  scope: string;
  alg?: string;
  useKeyURL?: boolean;
  tokenEndpoint?: string;
  override?: string;
  patient?: string;
  independentPatient?: string;
};
function address(value?: string) {
  if (!value) return "";
  try {
    return new URL(value).href;
  } catch {
    return value.trim();
  }
}
export function connectionKey(r: Settings) {
  const signed = !!(r.signed || r.backend);
  return JSON.stringify([
    address(r.iss).replace(/\/+$/, ""),
    r.client.trim(),
    [...new Set(r.scope.trim().split(/\s+/))].sort(),
    address(r.override).replace(/\/+$/, ""),
    signed ? [r.alg, !!r.useKeyURL, address(r.tokenEndpoint)] : null,
    r.backend ? [r.patient?.trim(), r.independentPatient?.trim() || ""] : null,
  ]);
}
export async function connectionHash(key: string) {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(key),
  );
  return Array.from(new Uint8Array(hash), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
