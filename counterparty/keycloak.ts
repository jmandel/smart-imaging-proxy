// Loopback lab only. The two local sample accounts are the only identities
// this adapter maps. A real issuer and resource servers agree on this policy.

import type { Peer } from "./types";
import { claims } from "./issuer";
const realm = "http://127.0.0.1:8093/realms/imaging";
const oidc = realm.replace(":8093/", ":8092/") + "/protocol/openid-connect";
const secrets = () => Bun.file(".local/kc-signed/test.json").json();
export const authorization = oidc + "/auth";
export async function signIn(params: URLSearchParams, patient: string) {
  const form = await fetch(authorization + "?" + params, {
    redirect: "manual",
  });
  const html = await form.text();
  const action = html
    .match(/<form[^>]*action="([^"]+)"/)?.[1]
    ?.replaceAll("&amp;", "&");
  if (!action || !action.startsWith(realm + "/login-actions/"))
    throw Error("Expected Keycloak test login, got HTTP " + form.status);
  const cookie = form.headers
    .getSetCookie()
    .map((v) => v.split(";")[0])
    .join("; ");
  const result = await fetch(action.replace(":8093/", ":8092/"), {
    method: "POST",
    headers: { cookie },
    body: new URLSearchParams({
      username: patient,
      password: (await secrets()).password,
    }),
    redirect: "manual",
  });
  if (result.status !== 302 && result.status !== 303)
    throw Error("Keycloak test login incomplete HTTP " + result.status);
  return result;
}
export async function inspectKeycloak(token: string, cfg: Peer) {
  const response = await fetch(oidc + "/token/introspect", {
    method: "POST",
    body: new URLSearchParams({
      token,
      client_id: "trial-inspector",
      client_secret: (await secrets()).secret,
    }),
    redirect: "error",
  });
  if (!response.ok)
    throw Error("Keycloak introspection HTTP " + response.status);
  const data = await response.json();
  if (
    data.active !== true ||
    data.iss !== realm ||
    !Number.isFinite(data.exp) ||
    data.exp <= Date.now() / 1000
  )
    return { active: false };
  if (
    data.client_id === "trial-backend" &&
    String(data.scope).split(" ").includes("system/ImagingStudy.rs") &&
    !data.test_patient
  ) {
    return {
      active: true,
      iss: cfg.issuer,
      aud: [...new Set([cfg.clinical, cfg.imaging])],
      scope: "system/ImagingStudy.rs",
      client_id: data.client_id,
      exp: data.exp,
    };
  }
  const patient = data.test_patient;
  const scopes = String(data.scope).split(" ");
  if (
    !["trial-app", "trial-confidential"].includes(data.client_id) ||
    !["sam-example", "robin-example"].includes(patient) ||
    !["launch/patient", "patient/Patient.r", "patient/ImagingStudy.rs"].every(
      (scope) => scopes.includes(scope),
    ) ||
    data.exp <= Date.now() / 1000
  )
    return { active: false };
  return claims(cfg, {
    patient,
    scope: data.scope,
    client: data.client_id,
    expires: data.exp,
  });
}
export async function exchange(p: URLSearchParams, cfg: Peer) {
  const backend = p.get("grant_type") === "client_credentials";
  const res = await fetch(oidc + "/token", {
    method: "POST",
    body: p,
    redirect: "error",
  });
  if (!res.ok)
    return Response.json({ error: "invalid_grant" }, { status: 400 });
  const { access_token, expires_in } = await res.json();
  const proof = await inspectKeycloak(access_token, cfg);
  if (!proof.active || backend === "patient" in proof)
    return Response.json({ error: "invalid_patient_grant" }, { status: 403 });
  return Response.json({
    access_token,
    expires_in,
    token_type: "Bearer",
    scope: proof.scope,
    ...("patient" in proof
      ? {
          patient: proof.patient,
          authorization_details: proof.authorization_details,
        }
      : {}),
  });
}
