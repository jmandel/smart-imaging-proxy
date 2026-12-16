import { lookup } from "node:dns/promises";
import { get } from "node:https";
import ipaddr from "ipaddr.js";
import { importJWK, type JWK } from "jose";
import { signingAlgorithm } from "./introspection";

export async function verificationKeys(set: { keys: JWK[] }) {
  if (!Array.isArray(set?.keys) || !set.keys.length || set.keys.length > 8)
    throw Error();
  const result = new Map<string, { alg: string; key: CryptoKey }>();
  for (const jwk of set.keys) {
    if (
      !jwk ||
      typeof jwk.kid !== "string" ||
      !jwk.kid.trim() ||
      result.has(jwk.kid) ||
      ["d", "k", "p", "q", "dp", "dq", "qi", "oth"].some(
        (field) => field in jwk,
      )
    )
      throw Error();
    const alg = signingAlgorithm(jwk);
    const key = await importJWK(jwk, alg);
    if (
      key instanceof Uint8Array ||
      key.type !== "public" ||
      !key.usages.includes("verify")
    )
      throw Error();
    result.set(jwk.kid, { alg, key });
  }
  return result;
}

let inFlight = 0;
async function remoteSet(url: URL) {
  if (
    url.protocol !== "https:" ||
    url.port ||
    url.hostname.startsWith("[") ||
    inFlight >= 24
  )
    throw Error();
  inFlight++;
  try {
    const signal = AbortSignal.timeout(5000);
    const answers = await Promise.race([
      lookup(url.hostname, { all: true }),
      new Promise<never>((_, reject) =>
        signal.addEventListener("abort", () => reject(Error()), { once: true }),
      ),
    ]);
    // Connect to the validated address itself, retaining the TLS name and HTTP host.
    const address = answers
      .filter((a) => ipaddr.parse(a.address).range() === "unicast")
      .sort((a, b) => a.family - b.family)[0]?.address;
    if (!address) throw Error();
    return await new Promise<{ keys: JWK[] }>((resolve, reject) => {
      const request = get(
        {
          hostname: address,
          servername: url.hostname,
          agent: false,
          signal,
          path: url.pathname + url.search,
          headers: {
            Host: url.host,
            Accept: "application/jwk-set+json, application/json",
          },
        },
        (res) => {
          res.on("error", reject);
          if (res.statusCode !== 200) {
            res.destroy();
            reject(Error());
            return;
          }
          const chunks: Buffer[] = [];
          let length = 0;
          res.on("data", (chunk: Buffer) => {
            length += chunk.length;
            if (length > 65536) {
              res.destroy();
              reject(Error());
              return;
            }
            chunks.push(chunk);
          });
          res.on("end", () => {
            try {
              resolve(JSON.parse(Buffer.concat(chunks).toString()));
            } catch {
              reject(Error());
            }
          });
        },
      );
      request.on("error", reject);
    });
  } finally {
    inFlight--;
  }
}

export async function urlKeys(
  uri: string,
  base: string,
  readKeys?: import("./types").Config["clientKeys"],
) {
  if (typeof uri !== "string" || uri.length > 2048 || uri.includes("#"))
    throw Error();
  const url = new URL(uri);
  if (url.username || url.password) throw Error();
  if (
    url.origin === new URL(base).origin &&
    readKeys &&
    url.pathname.startsWith("/client/jwks")
  )
    return verificationKeys(await readKeys(url.pathname));
  // An explicitly configured test origin can serve rotating fixture keys locally.
  if (
    !process.env.PUBLIC_ORIGIN &&
    url.protocol === "http:" &&
    ["localhost", "127.0.0.1"].includes(url.hostname) &&
    process.env.TRUSTED_ORIGINS?.split(",").includes(url.origin)
  ) {
    const r = await fetch(url, {
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) throw Error();
    return verificationKeys(await r.json());
  }
  return verificationKeys(await remoteSet(url));
}
