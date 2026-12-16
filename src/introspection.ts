import { importJWK, SignJWT, type JWK } from "jose";

export const assertionType =
  "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";

export function signingAlgorithm(jwk: JWK) {
  const alg =
    jwk.kty === "EC" && jwk.crv === "P-256"
      ? "ES256"
      : jwk.kty === "EC" && jwk.crv === "P-384"
        ? "ES384"
        : jwk.kty === "RSA"
          ? "RS384"
          : undefined;
  if (!alg || (jwk.alg && jwk.alg !== alg) || (jwk.use && jwk.use !== "sig"))
    throw new Error("Expected an ES256, ES384 or RS384 signing key.");
  return alg;
}

// The caller establishes trust in the destination and validates the returned grant.
export async function inspect(
  token: string,
  url: string,
  clientId: string,
  privateKey: JsonWebKey,
  tokenUrl?: string,
  send: (url: string, options: RequestInit) => Promise<Response> = (
    url,
    options,
  ) => fetch(url, options),
): Promise<any> {
  const jwk = privateKey as JWK;
  if (!clientId || !jwk?.kid || !jwk.d)
    throw new Error(
      "Configure the imaging client's ID and private signing key with a kid.",
    );
  const alg = signingAlgorithm(jwk);
  const key = await importJWK(jwk, alg);
  const assertion = await new SignJWT({})
    .setProtectedHeader({ alg, kid: jwk.kid, typ: "JWT" })
    .setIssuer(clientId)
    .setSubject(clientId)
    .setAudience(tokenUrl || url)
    .setIssuedAt()
    .setExpirationTime("2m")
    .setJti(crypto.randomUUID())
    .sign(key);
  const credentials = {
    client_id: clientId,
    client_assertion_type: assertionType,
    client_assertion: assertion,
  };
  const options = {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(4000),
  } as const;
  const headers = new Headers({ Accept: "application/json" });
  const body = new URLSearchParams({ token });
  if (tokenUrl) {
    const result = await send(tokenUrl, {
      ...options,
      headers,
      body: new URLSearchParams({
        ...credentials,
        grant_type: "client_credentials",
        scope: "system/introspect",
      }),
    });
    if (!result.ok)
      throw new Error(
        "Introspection client authentication returned HTTP " + result.status,
      );
    const grant = await result.json();
    if (
      !grant.access_token ||
      grant.token_type?.toLowerCase() !== "bearer" ||
      (grant.scope && !grant.scope.split(" ").includes("system/introspect"))
    )
      throw new Error("Introspection access was not granted.");
    headers.set("Authorization", "Bearer " + grant.access_token);
  } else
    for (const [name, value] of Object.entries(credentials))
      body.set(name, value);
  const response = await send(url, { ...options, headers, body });
  if (!response.ok)
    throw new Error("Introspection returned HTTP " + response.status);
  return response.json();
}
