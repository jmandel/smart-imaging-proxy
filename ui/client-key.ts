// IndexedDB stores the non-exportable signing CryptoKey across the OAuth round trip.
// Each clinical base, client type and algorithm gets its own key.
export type Algorithm = "RS384" | "ES256" | "ES384";
type Pair = {
  privateKey: CryptoKey;
  kid: string;
  jwks: { keys: JsonWebKey[] };
};
const cache = new Map<string, Promise<Pair>>();
function result<T>(r: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function load(name: string, alg: Algorithm) {
  const open = indexedDB.open("smart-imaging-test-keys", 1);
  open.onupgradeneeded = () => open.result.createObjectStore("keys");
  const db = await result(open);
  try {
    const read = () =>
      result<Pair | undefined>(
        db.transaction("keys").objectStore("keys").get(name),
      );
    const existing = await read();
    if (existing) return existing;
    const pair = (await crypto.subtle.generateKey(
      alg === "RS384"
        ? {
            name: "RSASSA-PKCS1-v1_5",
            hash: "SHA-384",
            modulusLength: 2048,
            publicExponent: new Uint8Array([1, 0, 1]),
          }
        : { name: "ECDSA", namedCurve: alg === "ES256" ? "P-256" : "P-384" },
      false,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const kid = crypto.randomUUID(),
      key = {
        ...(await crypto.subtle.exportKey("jwk", pair.publicKey)),
        kid,
        alg,
        use: "sig",
      };
    const record = { privateKey: pair.privateKey, kid, jwks: { keys: [key] } };
    try {
      await result(
        db
          .transaction("keys", "readwrite")
          .objectStore("keys")
          .add(record, name),
      );
    } catch (e) {
      const concurrent = await read();
      if (concurrent) return concurrent;
      throw e;
    }
    return record;
  } finally {
    db.close();
  }
}
export function signingKey(iss: string, backend: boolean, alg: Algorithm) {
  const name = JSON.stringify([iss.replace(/\/+$/, ""), backend, alg]);
  if (!cache.has(name))
    cache.set(
      name,
      load(name, alg).catch(() => {
        cache.delete(name);
        throw Error(
          "Allow browser storage on this site so the signing key survives authorization.",
        );
      }),
    );
  return cache.get(name)!;
}
