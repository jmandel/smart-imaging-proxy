import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Config, Grant } from "./types";

const ephemeralKey = randomBytes(32);
const lifetime = 300;

// The service reconstructs the signed claims from its own configuration and
// the independently verified grant. Only the expiry and MAC travel in the URL.
function signature(c: Config, g: Grant, study: string, expiry: number) {
  const key = createHmac("sha256", c.contextSecret || ephemeralKey)
    .update("smart-imaging:wado:v1:" + c.base)
    .digest();
  const claims = {
    expiry,
    study,
    issuer: c.issuer ?? c.base,
    audience: c.base + "/wado",
    imaging: c.imagingBase,
    source: c.archive?.base,
    patient: (c.patientBase || c.imagingBase) + "/Patient/" + c.patient,
    client: g.client_id,
    launchPatient: g.patient,
    fhirUser: g.fhirUser,
    scopes: [...new Set(g.scope.split(/\s+/).filter(Boolean))].sort(),
  };
  return createHmac("sha256", key)
    .update(JSON.stringify(claims))
    .digest("base64url");
}

export function studyContext(
  c: Config,
  g: Grant,
  study: string,
  now = Date.now(),
) {
  const expiry = Math.floor(now / 1000) + lifetime;
  return expiry + "." + signature(c, g, study, expiry);
}

export function validContext(
  value: string,
  c: Config,
  g: Grant,
  study: string,
) {
  const parts = /^([1-9]\d{9})\.([A-Za-z0-9_-]{43})$/.exec(value);
  if (!parts || Number(parts[1]) <= Date.now() / 1000) return false;
  return timingSafeEqual(
    Buffer.from(parts[2]),
    Buffer.from(signature(c, g, study, Number(parts[1]))),
  );
}
